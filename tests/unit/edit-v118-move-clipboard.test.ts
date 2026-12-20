// v1.18: Enhedstests for PdfiumEngine.extractObject + EditController cross-page move og copy/cut/paste (billede & tekst inkl. æøå ÆØÅ, undo/redo, FPDF_NO_INCREMENTAL).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { init } from "@embedpdf/pdfium";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { PdfiumEngine, type PdfiumModule } from "../../src/edit/worker/pdfiumDoc";
import { EditController, type EditHost } from "../../src/edit/EditController";
import type { EditClient } from "../../src/edit/rpc";
import type { Bounds, ExtractedObject, ObjInfo, ProbeResult, Tx, TxResult } from "../../src/edit/protocol";

const require = createRequire(import.meta.url);
let cachedEngine: PdfiumEngine | null = null;

async function engine(): Promise<PdfiumEngine> {
  if (cachedEngine) return cachedEngine;
  const wasmBinary = readFileSync(require.resolve("@embedpdf/pdfium/pdfium.wasm"));
  const m = await init({ wasmBinary } as never);
  (m as unknown as { PDFiumExt_Init(): void }).PDFiumExt_Init();
  cachedEngine = new PdfiumEngine(m as unknown as PdfiumModule);
  return cachedEngine;
}

async function makeTwoPagePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p1 = doc.addPage([595, 842]);
  p1.drawText("Side 1: dansk tekst æøå ÆØÅ", { x: 72, y: 740, size: 16, font, color: rgb(0.1, 0.2, 0.5) });
  const p2 = doc.addPage([595, 842]);
  p2.drawText("Side 2: destination", { x: 72, y: 740, size: 16, font, color: rgb(0.1, 0.1, 0.1) });
  return doc.save({ useObjectStreams: false });
}

function makeSolidRgba(w: number, h: number, r: number, g: number, b: number, a = 255): Uint8Array {
  const out = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = a;
  }
  return out;
}

function makeInProcessClient(e: PdfiumEngine): EditClient {
  return {
    isDead: false,
    init: () => Promise.resolve(),
    probe: (bytes: Uint8Array, pw?: string): Promise<ProbeResult> => Promise.resolve(e.probe(bytes, pw)),
    open: (bytes: Uint8Array, pw?: string): Promise<string> => Promise.resolve(e.open(bytes, pw)),
    listPage: (sid: string, page: number): Promise<ObjInfo[]> => Promise.resolve(e.listPage(sid, page)),
    apply: <T extends Tx>(sid: string, tx: T): Promise<TxResult<T>> => Promise.resolve(e.apply(sid, tx) as TxResult<T>),
    extractObject: (sid: string, id: string): Promise<ExtractedObject> => Promise.resolve(e.extractObject(sid, id)),
    discardDetached: (sid: string, tokens: readonly string[]): Promise<void> => {
      e.discardDetached(sid, tokens);
      return Promise.resolve();
    },
    getViewerBytes: (sid: string): Promise<Uint8Array> => Promise.resolve(new Uint8Array(e.save(sid))),
    rewrite: (bytes: Uint8Array, pw?: string): Promise<Uint8Array> => Promise.resolve(new Uint8Array(e.rewrite(bytes, pw))),
    close: (sid: string): Promise<void> => {
      e.close(sid);
      return Promise.resolve();
    },
    dispose: () => undefined,
  } as unknown as EditClient;
}

function makeHost(initialBytes: Uint8Array, pages = 2) {
  let latestBytes = initialBytes;
  const toasts: string[] = [];
  const host: EditHost = {
    getBaselineBytes: () => Promise.resolve(latestBytes.slice()),
    password: () => undefined,
    pageCount: () => pages,
    getPageView: () => null,
    reload: (bytes) => {
      latestBytes = bytes.slice();
      return Promise.resolve();
    },
    contentVersion: () => 0,
    setAnnotationEditing: () => Promise.resolve(),
    settleAnnotations: () => Promise.resolve(),
    getAnnotationRects: () => Promise.resolve([] as Bounds[]),
    onPageRendered: () => () => undefined,
    markContentDirty: () => undefined,
    toast: (msg) => {
      toasts.push(msg);
    },
    setStatus: () => undefined,
  };
  return { host, toasts, getLatest: () => latestBytes };
}

describe("Bjorstrup-PDF v1.18: cross-page move & clipboard", () => {
  it("extractObject aflæser RGBA-pixels fra billede og tekst/farve/størrelse fra tekstobjekt inkl. æøå ÆØÅ", async () => {
    const e = await engine();
    const pdf = await makeTwoPagePdf();
    const sid = e.open(pdf);
    try {
      const rgba = makeSolidRgba(16, 12, 220, 40, 60, 255);
      const added = e.addImage(sid, 0, 16, 12, rgba, 100, 300, 80, 60);
      const imgId = added.changed[0]!.id;

      const extImg = e.extractObject(sid, imgId);
      expect(extImg.type).toBe("image");
      if (extImg.type === "image") {
        expect(extImg.width).toBe(16);
        expect(extImg.height).toBe(12);
        expect(extImg.rgba.length).toBe(16 * 12 * 4);
        // Rød pixel bevaret korrekt (BGRA <-> RGBA)
        expect(extImg.rgba[0]).toBeGreaterThan(200);
        expect(extImg.rgba[1]).toBeLessThan(60);
        expect(extImg.rgba[2]).toBeLessThan(80);
      }

      const p1Objs = e.listPage(sid, 0);
      const txtObj = p1Objs.find((o) => o.type === "text")!;
      const extTxt = e.extractObject(sid, txtObj.id);
      expect(extTxt.type).toBe("text");
      if (extTxt.type === "text") {
        expect(extTxt.text).toBe("Side 1: dansk tekst æøå ÆØÅ");
        expect(extTxt.fontSize).toBeCloseTo(16, 0);
      }
    } finally {
      e.close(sid);
    }
  });

  it("flytter et billede atomisk fra side 1 til side 2 med fuld Fortryd/Gentag og ren FPDF_NO_INCREMENTAL-gemning", async () => {
    const e = await engine();
    const pdf = await makeTwoPagePdf();
    const { host, getLatest } = makeHost(pdf, 2);
    const ctrl = new EditController(host, () => makeInProcessClient(e));
    try {
      expect((await ctrl.enter()).ok).toBe(true);
      const rgba = makeSolidRgba(24, 24, 30, 140, 210, 255);
      const imgId = await ctrl.addImage(1, 24, 24, rgba, { x: 80, y: 400, drawWidth: 96, drawHeight: 72 });
      expect(imgId).toBeTruthy();

      // Flyt fra side 1 til side 2
      const movedId = await ctrl.moveSelectedToPage(2, 150, 320);
      expect(movedId).toBeTruthy();
      expect(ctrl.state().selectedId).toBe(movedId);

      // Side 1 har ingen billeder; side 2 har billedet med bevaret størrelse på den nye position
      const p1After = await ctrl.listObjects(1);
      const p2After = await ctrl.listObjects(2);
      expect(p1After.filter((o) => o.type === "image")).toHaveLength(0);
      const p2Img = p2After.find((o) => o.id === movedId)!;
      expect(p2Img).toBeTruthy();
      expect(p2Img.type).toBe("image");
      expect(p2Img.bounds[0]).toBeCloseTo(150, 0);
      expect(p2Img.bounds[1]).toBeCloseTo(320, 0);
      expect(p2Img.bounds[2] - p2Img.bounds[0]).toBeCloseTo(96, 0);
      expect(p2Img.bounds[3] - p2Img.bounds[1]).toBeCloseTo(72, 0);

      // Fortryd -> tilbage på side 1 i ét trin
      expect(await ctrl.undo()).toBe(true);
      expect((await ctrl.listObjects(1)).filter((o) => o.type === "image")).toHaveLength(1);
      expect((await ctrl.listObjects(2)).filter((o) => o.type === "image")).toHaveLength(0);

      // Gentag -> tilbage på side 2
      expect(await ctrl.redo()).toBe(true);
      expect((await ctrl.listObjects(1)).filter((o) => o.type === "image")).toHaveLength(0);
      expect((await ctrl.listObjects(2)).filter((o) => o.type === "image")).toHaveLength(1);

      // Ren gemning (FPDF_NO_INCREMENTAL) og genåbning i ny session
      await ctrl.waitIdle();
      const reloadedBytes = new Uint8Array(e.rewrite(getLatest()));
      const verifySid = e.open(reloadedBytes);
      try {
        expect(e.listPage(verifySid, 0).filter((o) => o.type === "image")).toHaveLength(0);
        expect(e.listPage(verifySid, 1).filter((o) => o.type === "image")).toHaveLength(1);
      } finally {
        e.close(verifySid);
      }
    } finally {
      ctrl.dispose();
    }
  });

  it("copy, cut og paste virker for både billede og tekst (æøå ÆØÅ) på samme side og på tværs af sider", async () => {
    const e = await engine();
    const pdf = await makeTwoPagePdf();
    const { host, toasts } = makeHost(pdf, 2);
    const ctrl = new EditController(host, () => makeInProcessClient(e));
    try {
      expect((await ctrl.enter()).ok).toBe(true);

      // 1. Kopiér + indsæt billede på samme side og på side 2
      const rgba = makeSolidRgba(16, 16, 10, 180, 90, 255);
      const img1 = await ctrl.addImage(1, 16, 16, rgba, { x: 100, y: 500, drawWidth: 64, drawHeight: 64 });
      expect(img1).toBeTruthy();
      expect(await ctrl.copySelected()).toBe(true);
      expect(toasts).toContain("Kopieret");

      const imgSamePage = await ctrl.pasteAtPage(1);
      expect(imgSamePage).toBeTruthy();
      expect(imgSamePage).not.toBe(img1);
      expect((await ctrl.listObjects(1)).filter((o) => o.type === "image")).toHaveLength(2);

      // Indsæt kopi på side 2
      const imgPage2 = await ctrl.pasteAtPage(2);
      expect(imgPage2).toBeTruthy();
      expect((await ctrl.listObjects(2)).filter((o) => o.type === "image")).toHaveLength(1);

      // 2. Klip (Ctrl+X) billede fra side 2 og sæt ind på side 1
      expect(await ctrl.cutSelected()).toBe(true);
      expect((await ctrl.listObjects(2)).filter((o) => o.type === "image")).toHaveLength(0);
      const pastedBack = await ctrl.pasteAtPage(1);
      expect(pastedBack).toBeTruthy();
      expect((await ctrl.listObjects(1)).filter((o) => o.type === "image")).toHaveLength(3);

      // 3. Kopiér og klip tekstobjekt med æøå ÆØÅ fra side 1 til side 2
      const p1Objs = await ctrl.listObjects(1);
      const srcTxt = p1Objs.find((o) => o.type === "text" && o.text?.includes("æøå"))!;
      await ctrl.selectAt(1, (srcTxt.bounds[0] + srcTxt.bounds[2]) / 2, (srcTxt.bounds[1] + srcTxt.bounds[3]) / 2);
      expect(await ctrl.cutSelected()).toBe(true);
      expect((await ctrl.listObjects(1)).some((o) => o.text?.includes("æøå"))).toBe(false);

      const pastedTxtId = await ctrl.pasteAtPage(2);
      expect(pastedTxtId).toBeTruthy();
      const p2Objs = await ctrl.listObjects(2);
      expect(p2Objs.some((o) => o.id === pastedTxtId && o.text === "Side 1: dansk tekst æøå ÆØÅ")).toBe(true);

      // Fortryd paste -> væk fra side 2; Fortryd cut -> tilbage på side 1
      expect(await ctrl.undo()).toBe(true);
      expect((await ctrl.listObjects(2)).some((o) => o.text?.includes("æøå"))).toBe(false);
      expect(await ctrl.undo()).toBe(true);
      expect((await ctrl.listObjects(1)).some((o) => o.text?.includes("æøå"))).toBe(true);
    } finally {
      ctrl.dispose();
    }
  });

  it("flytter et tekstobjekt med æøå ÆØÅ atomisk fra side 1 til side 2 med Fortryd/Gentag", async () => {
    const e = await engine();
    const pdf = await makeTwoPagePdf();
    const { host, getLatest } = makeHost(pdf, 2);
    const ctrl = new EditController(host, () => makeInProcessClient(e));
    try {
      expect((await ctrl.enter()).ok).toBe(true);
      const p1 = await ctrl.listObjects(1);
      const txt = p1.find((o) => o.type === "text" && o.text?.includes("æøå"))!;
      await ctrl.selectAt(1, (txt.bounds[0] + txt.bounds[2]) / 2, (txt.bounds[1] + txt.bounds[3]) / 2);

      const movedId = await ctrl.moveSelectedToPage(2, 120, 500);
      expect(movedId).toBeTruthy();
      expect((await ctrl.listObjects(1)).some((o) => o.text?.includes("æøå"))).toBe(false);
      expect((await ctrl.listObjects(2)).some((o) => o.id === movedId && o.text === "Side 1: dansk tekst æøå ÆØÅ")).toBe(true);

      expect(await ctrl.undo()).toBe(true);
      expect((await ctrl.listObjects(1)).some((o) => o.text?.includes("æøå"))).toBe(true);
      expect((await ctrl.listObjects(2)).some((o) => o.text?.includes("æøå"))).toBe(false);

      expect(await ctrl.redo()).toBe(true);
      await ctrl.waitIdle();
      const rewritten = new Uint8Array(e.rewrite(getLatest()));
      const sid = e.open(rewritten);
      try {
        expect(e.listPage(sid, 0).some((o) => o.text?.includes("æøå"))).toBe(false);
        expect(e.listPage(sid, 1).some((o) => o.text === "Side 1: dansk tekst æøå ÆØÅ")).toBe(true);
      } finally {
        e.close(sid);
      }
    } finally {
      ctrl.dispose();
    }
  });
});
