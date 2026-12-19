// v1.15 (dl2): Enhedstests for PdfiumEngine – stabile id'er, flyt, skalér, slet/gendan, ret tekst, erstat billede, swap, discardDetached, ren gemning uden forældreløse objekter.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { inflateSync } from "node:zlib";
import { init } from "@embedpdf/pdfium";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { PdfiumEngine, type PdfiumModule } from "../../src/edit/worker/pdfiumDoc";
import { EditWorkerError, invertMatrix } from "../../src/edit/protocol";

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

function allText(bytes: Uint8Array): string {
  const raw = Buffer.from(bytes).toString("latin1");
  const parts = [raw];
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length;
    const end = raw.indexOf("endstream", start);
    if (end < 0) break;
    const data = Buffer.from(raw.slice(start, end), "latin1");
    try {
      parts.push(inflateSync(data).toString("latin1"));
    } catch {
      /* not flate */
    }
  }
  return parts.join("\n");
}

async function makeTextPdf(lines: string[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  lines.forEach((line, idx) => {
    page.drawText(line, { x: 72, y: 760 - idx * 30, size: 14, font, color: rgb(0.1, 0.2, 0.3) });
  });
  return doc.save({ useObjectStreams: false });
}

describe("PdfiumEngine v1.15 (delleverance 2)", () => {
  it("bruger stabile objekt-id'er uafhængigt af z-indeks ved slet og gendan", async () => {
    const e = await engine();
    const pdf = await makeTextPdf(["Første linje", "Anden linje", "Tredje linje"]);
    const sid = e.open(pdf);
    try {
      const before = e.listPage(sid, 0);
      expect(before.length).toBe(3);
      expect(before[0].text).toBe("Første linje");
      expect(before[1].text).toBe("Anden linje");
      expect(before[2].text).toBe("Tredje linje");
      const id0 = before[0].id;
      const id2 = before[2].id;

      // Slet det første objekt (z=0): objekt 2 beholder sit stabile id, mens z falder til 1
      const rm = e.remove(sid, id0);
      expect(rm.removedId).toBe(id0);
      expect(rm.detachToken).toBeTruthy();
      const afterRm = e.listPage(sid, 0);
      expect(afterRm.length).toBe(2);
      expect(afterRm.find((o) => o.id === id2)?.z).toBe(1);

      // Gendan det slettede objekt: samme id og z=0
      const rest = e.restore(sid, rm.detachToken);
      expect(rest.changed[0].id).toBe(id0);
      expect(rest.changed[0].text).toBe("Første linje");
      const afterRestore = e.listPage(sid, 0);
      expect(afterRestore.length).toBe(3);
      expect(afterRestore[0].id).toBe(id0);
      expect(afterRestore[2].id).toBe(id2);
    } finally {
      e.close(sid);
    }
  });

  it("retter tekstlinje med danske tegn og kan fortryde/gendanne tabsfrit med swap", async () => {
    const e = await engine();
    const pdf = await makeTextPdf(["Original tekst", "Nabo uændret"]);
    const sid = e.open(pdf);
    try {
      const objs = e.listPage(sid, 0);
      const t0 = objs[0];
      const t1 = objs[1];

      const edited = e.editText(sid, t0.id, "Rettet med æøå ÆØÅ");
      expect(edited.detachToken).toBeTruthy();
      expect(edited.changed[0].id).toBe(t0.id);
      expect(edited.changed[0].text).toBe("Rettet med æøå ÆØÅ");
      expect(edited.changed[0].matrix![5]).toBeCloseTo(t0.matrix![5], 2);

      // Naboobjekt er uændret
      const listAfter = e.listPage(sid, 0);
      expect(listAfter[1].text).toBe("Nabo uændret");
      expect(listAfter[1].bounds).toEqual(t1.bounds);

      // Undo via swap -> original tekst tilbage
      const undone = e.swap(sid, t0.id, edited.detachToken);
      expect(undone.changed[0].text).toBe("Original tekst");
      expect(undone.detachToken).toBeTruthy();

      // Redo via swap -> rettet tekst tilbage
      const redone = e.swap(sid, t0.id, undone.detachToken);
      expect(redone.changed[0].text).toBe("Rettet med æøå ÆØÅ");

      e.discardDetached(sid, [redone.detachToken]);
    } finally {
      e.close(sid);
    }
  });

  it("afviser tom tekst og ugyldige kontroltegn (RED-015)", async () => {
    const e = await engine();
    const pdf = await makeTextPdf(["Hello"]);
    const sid = e.open(pdf);
    try {
      const id = e.listPage(sid, 0)[0].id;
      expect(() => e.editText(sid, id, "")).toThrowError(EditWorkerError);
      expect(() => e.editText(sid, id, "Bad\x00Char")).toThrowError(EditWorkerError);
    } finally {
      e.close(sid);
    }
  });

  it("skalerer et billede omkring et ankerpunkt og kan fortryde eksakt med transform", async () => {
    const e = await engine();
    const pdf = readFileSync("tests/fixtures/korpus/06-billeder-figurer.pdf");
    const sid = e.open(new Uint8Array(pdf));
    try {
      const img = e.listPage(sid, 0).find((o) => o.type === "image");
      expect(img).toBeTruthy();
      const origW = img!.bounds[2] - img!.bounds[0];
      const origH = img!.bounds[3] - img!.bounds[1];
      const ax = img!.bounds[0];
      const ay = img!.bounds[1];

      const scaled = e.scale(sid, img!.id, 1.5, 1.5, ax, ay);
      const newW = scaled.changed[0].bounds[2] - scaled.changed[0].bounds[0];
      const newH = scaled.changed[0].bounds[3] - scaled.changed[0].bounds[1];
      expect(newW).toBeCloseTo(origW * 1.5, 0);
      expect(newH).toBeCloseTo(origH * 1.5, 0);

      // Invers transform gendanner præcis oprindelig størrelse og placering
      const fwd: [number, number, number, number, number, number] = [1.5, 0, 0, 1.5, ax * (1 - 1.5), ay * (1 - 1.5)];
      const inv = invertMatrix(fwd)!;
      const undone = e.transform(sid, img!.id, inv);
      expect(undone.changed[0].bounds[0]).toBeCloseTo(img!.bounds[0], 0);
      expect(undone.changed[0].bounds[2]).toBeCloseTo(img!.bounds[2], 0);
    } finally {
      e.close(sid);
    }
  });

  it("erstatter et billede og kan fortryde med swap", async () => {
    const e = await engine();
    const pdf = readFileSync("tests/fixtures/korpus/06-billeder-figurer.pdf");
    const sid = e.open(new Uint8Array(pdf));
    try {
      const img = e.listPage(sid, 0).find((o) => o.type === "image");
      expect(img).toBeTruthy();
      const rgba = new Uint8Array(4 * 4 * 4);
      for (let i = 0; i < rgba.length; i += 4) {
        rgba[i] = 200; rgba[i + 1] = 40; rgba[i + 2] = 40; rgba[i + 3] = 255;
      }
      const rep = e.replaceImage(sid, img!.id, 4, 4, rgba);
      expect(rep.changed[0].id).toBe(img!.id);
      expect(rep.changed[0].type).toBe("image");
      expect(rep.changed[0].bounds[0]).toBeCloseTo(img!.bounds[0], 0);
      expect(rep.detachToken).toBeTruthy();

      const undone = e.swap(sid, img!.id, rep.detachToken);
      expect(undone.changed[0].type).toBe("image");
      e.discardDetached(sid, [undone.detachToken]);
    } finally {
      e.close(sid);
    }
  });

  it("RED-020 / RED-071: slettet tekstlinje er fysisk væk efter fuld omskrivning (FPDF_NO_INCREMENTAL)", async () => {
    const e = await engine();
    const SECRET = "HEMMELIGTEKST9941";
    const SECRET_HEX = Buffer.from(SECRET, "latin1").toString("hex").toUpperCase();
    const pdf = await makeTextPdf([SECRET, "Behold denne linje"]);
    expect(allText(pdf).toUpperCase()).toContain(SECRET_HEX);

    const sid = e.open(pdf);
    const objs = e.listPage(sid, 0);
    const secretObj = objs.find((o) => o.text?.includes(SECRET));
    expect(secretObj).toBeTruthy();
    const rm = e.remove(sid, secretObj!.id);
    e.discardDetached(sid, [rm.detachToken]);
    const viewer = new Uint8Array(e.save(sid));
    e.close(sid);

    const cleanSaved = new Uint8Array(e.rewrite(viewer));
    const dumped = allText(cleanSaved);
    expect(dumped).not.toContain(SECRET);
    expect(dumped.toUpperCase()).not.toContain(SECRET_HEX);
    const sid2 = e.open(cleanSaved);
    const remaining = e.listPage(sid2, 0).map((o) => o.text);
    e.close(sid2);
    expect(remaining).toEqual(["Behold denne linje"]);
  });

  it("afviser linjeskift, tabulator og tegn uden for WinAnsi (Opus-review F3)", async () => {
    const e = await engine();
    const pdf = await makeTextPdf(["Hello"]);
    const sid = e.open(pdf);
    try {
      const id = e.listPage(sid, 0)[0].id;
      expect(() => e.editText(sid, id, "Linje1\nLinje2")).toThrowError(EditWorkerError);
      expect(() => e.editText(sid, id, "A\tB")).toThrowError(EditWorkerError);
      expect(() => e.editText(sid, id, "Pil → slut")).toThrowError(EditWorkerError);
    } finally {
      e.close(sid);
    }
  });

  it("RED-020 / RED-071 / F2: slettede billeder efterlader ingen forældreløse billedstrømme efter FPDF_NO_INCREMENTAL", async () => {
    const e = await engine();
    const orig = new Uint8Array(readFileSync("tests/fixtures/korpus/06-billeder-figurer.pdf"));
    expect(Buffer.from(orig).toString("latin1")).toMatch(/\/Subtype\s*\/Image/);
    const sid = e.open(orig);
    const imgs = e.listPage(sid, 0).filter((o) => o.type === "image");
    expect(imgs.length).toBeGreaterThan(0);
    for (const im of imgs) {
      const rm = e.remove(sid, im.id);
      e.discardDetached(sid, [rm.detachToken]);
    }
    const viewer = new Uint8Array(e.save(sid));
    e.close(sid);
    const clean = new Uint8Array(e.rewrite(viewer));
    expect(Buffer.from(clean).toString("latin1")).not.toMatch(/\/Subtype\s*\/Image/);
  });

  it("v1.17 addText: indsætter ny tekst med æøå ÆØÅ, understøtter remove/restore (undo/redo) og gemmes permanent", async () => {
    const e = await engine();
    const pdf = await makeTextPdf(["Eksisterende linje"]);
    const sid = e.open(pdf);
    let cleanBytes: Uint8Array;
    try {
      const before = e.listPage(sid, 0).length;
      const added = e.addText(sid, 0, 80, 600, "Ny dansk tekst: æøå ÆØÅ", 18, [35, 75, 110, 255]);
      expect(added.changed).toHaveLength(1);
      const created = added.changed[0]!;
      expect(created.type).toBe("text");
      expect(created.text).toBe("Ny dansk tekst: æøå ÆØÅ");
      expect(e.listPage(sid, 0)).toHaveLength(before + 1);

      // Undo (remove) + Redo (restore)
      const rm = e.remove(sid, created.id);
      expect(e.listPage(sid, 0)).toHaveLength(before);
      e.restore(sid, rm.detachToken);
      const restored = e.listPage(sid, 0).find((o) => o.id === created.id);
      expect(restored?.text).toBe("Ny dansk tekst: æøå ÆØÅ");

      // Validering af ulovlige tegn / tom tekst / ugyldig størrelse
      expect(() => e.addText(sid, 0, 80, 600, "", 16, [0, 0, 0, 255])).toThrowError(EditWorkerError);
      expect(() => e.addText(sid, 0, 80, 600, "Pil → slut", 16, [0, 0, 0, 255])).toThrowError(EditWorkerError);
      expect(() => e.addText(sid, 0, 80, 600, "OK", 0, [0, 0, 0, 255])).toThrowError(EditWorkerError);

      // Gem og omskriv med FPDF_NO_INCREMENTAL
      const saved = new Uint8Array(e.save(sid));
      cleanBytes = new Uint8Array(e.rewrite(saved));
    } finally {
      e.close(sid);
    }

    // Genindlæs og bekræft at den nye tekst er et ægte PDF-tekstobjekt
    const sid2 = e.open(cleanBytes);
    try {
      const texts = e.listPage(sid2, 0).map((o) => o.text);
      expect(texts).toContain("Eksisterende linje");
      expect(texts).toContain("Ny dansk tekst: æøå ÆØÅ");
    } finally {
      e.close(sid2);
    }
  });

  it("v1.17 addImage: indsætter nyt RGBA-billede, understøtter flyt/skaler/remove/restore og gemmes permanent", async () => {
    const e = await engine();
    const pdf = await makeTextPdf(["Side uden billede"]);
    const sid = e.open(pdf);
    let cleanBytes: Uint8Array;
    try {
      const w = 16;
      const h = 12;
      const rgba = new Uint8Array(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        rgba[i * 4] = 45;
        rgba[i * 4 + 1] = 90;
        rgba[i * 4 + 2] = 67;
        rgba[i * 4 + 3] = 255;
      }
      const added = e.addImage(sid, 0, w, h, rgba, 100, 300, 120, 90);
      expect(added.changed).toHaveLength(1);
      const img = added.changed[0]!;
      expect(img.type).toBe("image");
      expect(img.bounds[0]).toBeCloseTo(100, 0);
      expect(img.bounds[1]).toBeCloseTo(300, 0);
      expect(img.bounds[2]).toBeCloseTo(220, 0);
      expect(img.bounds[3]).toBeCloseTo(390, 0);

      // Flyt billedet
      const moved = e.translate(sid, img.id, 25, -15);
      expect(moved.changed[0]!.bounds[0]).toBeCloseTo(125, 0);
      expect(moved.changed[0]!.bounds[1]).toBeCloseTo(285, 0);

      // Undo (remove) + Redo (restore)
      const rm = e.remove(sid, img.id);
      expect(e.listPage(sid, 0).filter((o) => o.type === "image")).toHaveLength(0);
      e.restore(sid, rm.detachToken);
      expect(e.listPage(sid, 0).filter((o) => o.type === "image")).toHaveLength(1);

      // Ugyldigt billedformat afvises
      expect(() => e.addImage(sid, 0, 4, 4, new Uint8Array(10), 0, 0, 50, 50)).toThrowError(EditWorkerError);

      const saved = new Uint8Array(e.save(sid));
      cleanBytes = new Uint8Array(e.rewrite(saved));
    } finally {
      e.close(sid);
    }

    const sid2 = e.open(cleanBytes);
    try {
      const imgs = e.listPage(sid2, 0).filter((o) => o.type === "image");
      expect(imgs).toHaveLength(1);
      expect(imgs[0]!.bounds[0]).toBeCloseTo(125, 0);
      expect(imgs[0]!.bounds[1]).toBeCloseTo(285, 0);
    } finally {
      e.close(sid2);
    }
  });
});
