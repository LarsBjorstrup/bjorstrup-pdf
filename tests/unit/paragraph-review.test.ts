// v1.19: rigtige PDFium-roundtrips for afsnitsredigering (ombrydning, skub, spalter, tabel, fortryd, bundmargen).
import { describe, expect, it, vi } from "vitest";
import { findBlock, type FlowObject } from "../../src/edit/worker/reflow";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { init } from "@embedpdf/pdfium";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { PdfiumEngine, type PdfiumModule } from "../../src/edit/worker/pdfiumDoc";
import { EditWorkerError, type ObjInfo } from "../../src/edit/protocol";

const require = createRequire(import.meta.url);
let cached: PdfiumEngine | null = null;
async function engine(): Promise<PdfiumEngine> {
  if (cached) return cached;
  const wasmBinary = readFileSync(require.resolve("@embedpdf/pdfium/pdfium.wasm"));
  const m = await init({ wasmBinary } as never);
  (m as unknown as { PDFiumExt_Init(): void }).PDFiumExt_Init();
  cached = new PdfiumEngine(m as unknown as PdfiumModule);
  return cached;
}

interface Ctx { page: PDFPage; font: PDFFont; bold: PDFFont }
async function makePdf(draw: (c: Ctx) => void): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  draw({ page, font, bold });
  return doc.save({ useObjectStreams: false });
}
const put = (c: Ctx, lines: string[], x: number, y: number, size = 11, font = c.font): void =>
  lines.forEach((l, i) => c.page.drawText(l, { x, y: y - i * size * 1.3, size, font, color: rgb(0, 0, 0) }));

const P1 = [
  "Dette er det første afsnit i dokumentet, og det handler om, hvordan",
  "tekst skal kunne redigeres uden at resten af siden bliver ødelagt.",
  "Når en sætning bliver længere, skal de følgende linjer flytte med",
  "ned, så intet ligger oven i noget andet.",
];

const texts = (objs: ObjInfo[]): ObjInfo[] => objs.filter((o) => o.type === "text");
const find = (objs: ObjInfo[], start: string): ObjInfo => {
  const o = texts(objs).find((x) => (x.text ?? "").startsWith(start));
  if (!o) throw new Error("findes ikke: " + start + " i " + texts(objs).map((x) => x.text).join(" | "));
  return o;
};
/** Læserækkefølge: ovenfra og ned, fra venstre. */
const reading = (objs: ObjInfo[]): string =>
  texts(objs)
    .sort((a, b) => Math.round(b.matrix![5]) - Math.round(a.matrix![5]) || a.matrix![4] - b.matrix![4])
    .map((o) => o.text!.trim())
    .join(" ")
    .replace(/\s+/g, " ");
function overlaps(objs: ObjInfo[]): string[] {
  const t = texts(objs);
  const out: string[] = [];
  for (let i = 0; i < t.length; i++)
    for (let j = i + 1; j < t.length; j++) {
      const a = t[i]!.bounds;
      const b = t[j]!.bounds;
      if (Math.min(a[2], b[2]) - Math.max(a[0], b[0]) > 0.6 && Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > 0.6)
        out.push(t[i]!.text + " <> " + t[j]!.text);
    }
  return out;
}
const snapshot = (objs: ObjInfo[]): string[] =>
  texts(objs).map((o) => `${o.text}@${o.matrix![4].toFixed(2)},${o.matrix![5].toFixed(2)}`).sort();

/** PDF med indlejret TrueType-skrift (CID), som Word-eksporter laver det – bygget med PDFium selv. */
async function embeddedFontPdf(lines: string[]): Promise<{ pdf: Uint8Array }> {
  const wasmBinary = readFileSync(require.resolve("@embedpdf/pdfium/pdfium.wasm"));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- rå wasm-kald i testopsætningen
  const m = (await init({ wasmBinary } as never)) as any;
  m.PDFiumExt_Init();
  const x = m.pdfium.wasmExports;
  const heap = (): Uint8Array => new Uint8Array((m.pdfium.HEAPU8 ?? x.memory).buffer);
  const ttf = readFileSync(new URL("../../src/assets/fonts/Lars1-Regular.ttf", import.meta.url));
  const blank = await (await PDFDocument.create()).save();
  void blank;
  const doc = m.FPDF_CreateNewDocument();
  const page = m.FPDFPage_New(doc, 0, 595, 842);
  const fp = x.malloc(ttf.length);
  heap().set(ttf, fp);
  const font = m.FPDFText_LoadFont(doc, fp, ttf.length, 2, true);
  lines.forEach((line, i) => {
    const o = m.FPDFPageObj_CreateTextObj(doc, font, 14);
    const t = x.malloc((line.length + 1) * 2);
    const dv = new DataView(heap().buffer);
    for (let k = 0; k <= line.length; k++) dv.setUint16(t + 2 * k, line.charCodeAt(k) || 0, true);
    m.FPDFText_SetText(o, t);
    m.FPDFPageObj_Transform(o, 1, 0, 0, 1, 72, 700 - i * 19);
    m.FPDFPage_InsertObject(page, o);
    x.free(t);
  });
  m.FPDFPage_GenerateContent(page);
  const w = m.PDFiumExt_OpenFileWriter();
  m.FPDF_SaveAsCopy(doc, w, 2);
  const size = m.PDFiumExt_GetFileWriterSize(w);
  const out = x.malloc(size);
  m.PDFiumExt_GetFileWriterData(w, out, size);
  return { pdf: heap().slice(out, out + size) };
}

async function withDoc<T>(bytes: Uint8Array, fn: (e: PdfiumEngine, sid: string) => T): Promise<T> {
  const e = await engine();
  const sid = e.open(bytes.slice());
  try {
    return fn(e, sid);
  } finally {
    e.close(sid);
  }
}
/** Gem (FPDF_NO_INCREMENTAL), genåbn og list siden. */
function roundtrip(e: PdfiumEngine, sid: string): { bytes: Uint8Array; objs: ObjInfo[] } {
  const bytes = new Uint8Array(e.rewrite(new Uint8Array(e.save(sid))));
  const s2 = e.open(bytes.slice());
  const objs = e.listPage(s2, 0);
  e.close(s2);
  return { bytes, objs };
}

describe("v1.19 reviewfund", () => {
  const P2b = ["Andet afsnit står lige nedenunder."];
  const two = () => makePdf((c) => { put(c, P1, 72, 760); put(c, P2b, 72, 690); });
  const LONG = " Her kommer en ekstra og ret lang sætning, som tvinger afsnittet til at vokse med mindst en hel linje.";
  type Res = { changed: ObjInfo[]; detachToken: string; decorKept?: boolean };
  const para = (e: PdfiumEngine, sid: string, start: string, text: (t: string) => string): Res => {
    const id = find(e.listPage(sid, 0), start).id;
    return e.apply(sid, { op: "editParagraph", id, text: text(e.blockAt(sid, id)!.text) }) as Res;
  };
  const code = (fn: () => unknown): string => {
    try { fn(); } catch (err) { return (err as EditWorkerError).code; }
    return "ok";
  };

  it("P1: mislykket tilbagelæsning ruller helt tilbage (ingen halv rettelse)", async () => {
    await withDoc(await two(), (e, sid) => {
      const before = snapshot(e.listPage(sid, 0));
      const spy = vi.spyOn(e as unknown as { textOf: () => string }, "textOf");
      const id = find(e.listPage(sid, 0), "Dette er").id;
      const text = e.blockAt(sid, id)!.text + LONG;
      spy.mockReturnValue("");
      expect(code(() => e.apply(sid, { op: "editParagraph", id, text }))).toBe("invalid_text");
      spy.mockRestore();
      expect(snapshot(e.listPage(sid, 0))).toEqual(before);
      expect(snapshot(roundtrip(e, sid).objs)).toEqual(before);
    });
  });

  it("P1: ét nyt forsøg med standardskrift giver én rettelse, der kan fortrydes", async () => {
    await withDoc(await two(), (e, sid) => {
      const before = snapshot(e.listPage(sid, 0));
      const id = find(e.listPage(sid, 0), "Dette er").id;
      const text = e.blockAt(sid, id)!.text + LONG;
      const spy = vi.spyOn(e as unknown as { textOf: () => string }, "textOf").mockReturnValueOnce("");
      const res = e.apply(sid, { op: "editParagraph", id, text }) as Res;
      spy.mockRestore();
      expect(overlaps(res.changed)).toEqual([]);
      expect(reading(res.changed)).toBe([text, ...P2b].join(" "));
      e.apply(sid, { op: "toggleBlock", detachToken: res.detachToken });
      expect(snapshot(e.listPage(sid, 0))).toEqual(before);
    });
  });

  it("P2: afsnit i en ramme skubber næste afsnit inde i rammen; fuld ramme afvises", async () => {
    const pdf = await makePdf((c) => {
      c.page.drawRectangle({ x: 60, y: 620, width: 420, height: 160, borderWidth: 1, borderColor: rgb(0, 0, 0) });
      put(c, P1, 72, 760);
      put(c, P2b, 72, 690);
    });
    await withDoc(pdf, (e, sid) => {
      const y = find(e.listPage(sid, 0), "Andet").matrix![5];
      const res = para(e, sid, "Dette er", (t) => t + LONG);
      expect(overlaps(res.changed)).toEqual([]);
      expect(find(res.changed, "Andet").matrix![5]).toBeLessThan(y - 10);
      expect(find(res.changed, "Andet").bounds[1]).toBeGreaterThan(620);
      expect(code(() => para(e, sid, "Dette er", (t) => t + LONG.repeat(6)))).toBe("overflow");
    });
  });

  it("P1: bindestreg ved linjeslut forsvinder ikke (orddeling samles, «e-mail» bevares)", async () => {
    const pdf = await makePdf((c) => put(c, ["Skriv til os om alt det, der handler om program-", "mering, eller send os en helt almindelig e-", "mail, så svarer vi dig hurtigt."], 72, 700));
    await withDoc(pdf, (e, sid) => {
      const id = find(e.listPage(sid, 0), "Skriv").id;
      const text = e.blockAt(sid, id)!.text;
      expect(text).toContain("programmering");
      expect(text).toContain("e-mail");
      const res = para(e, sid, "Skriv", (t) => t.replace("Skriv til os", "Ring eller skriv til os"));
      expect(reading(roundtrip(e, sid).objs)).toContain("e-mail");
      expect(overlaps(res.changed)).toEqual([]);
    });
  });

  it("P2: efter skift til standardskrift er afsnittet stadig ét afsnit", async () => {
    const lines = ["dette er en linje med almindelig tekst i afsnittet her", "og den fortsætter på den næste linje uden punktum og", "slutter først på den tredje linje i dette korte afsnit"];
    await withDoc((await embeddedFontPdf(lines)).pdf, (e, sid) => {
      const res = para(e, sid, "dette er", (t) => t.replace("almindelig", "almindelig QZX"));
      expect(overlaps(res.changed)).toEqual([]);
      const first = texts(res.changed).sort((a, b) => b.matrix![5] - a.matrix![5])[0]!;
      const info = e.blockAt(sid, first.id)!;
      expect(info.text).toContain("QZX");
      expect(info.text).toContain("korte afsnit");
    });
  });

  it("P2: dato og tankestreg midt i en sætning er ikke punktopstilling; en rigtig liste er", async () => {
    const pdf = await makePdf((c) => {
      put(c, ["Vi holder lukket hele vejen fra mandag til og med den", "24. december, og derefter åbner vi igen i det nye år."], 72, 700);
      put(c, ["1. Første punkt på listen er her.", "2. Andet punkt på listen er her."], 72, 600);
    });
    await withDoc(pdf, (e, sid) => {
      const objs = e.listPage(sid, 0);
      expect(e.blockAt(sid, find(objs, "Vi holder").id)!.lines.length).toBe(2);
      expect(e.blockAt(sid, find(objs, "1. Første").id)!.lines.length).toBe(1);
    });
  });

  it("P2: korte danske orddelinger samles, og en liste efter indledning uden kolon bliver en liste", async () => {
    const pdf = await makePdf((c) => {
      put(c, ["Vi vil gerne have, at alle deltagere løser deres op-", "gave inden mødet, så vi kan nå igennem det hele."], 72, 700);
      put(c, ["Husk at medbringe følgende ting til turen på lørdag", "- madpakke", "- regntøj"], 72, 600);
    });
    await withDoc(pdf, (e, sid) => {
      const objs = e.listPage(sid, 0);
      expect(e.blockAt(sid, find(objs, "Vi vil").id)!.text).toContain("opgave");
      expect(e.blockAt(sid, find(objs, "Husk at").id)!.text).not.toContain("madpakke");
    });
  });

  it("P2: punkt med løst punkttegn flytter ikke nabospalten", async () => {
    const right = ["Højre spalte har sin egen løbende tekst her", "og må aldrig flytte sig, når venstre punkt", "bliver længere, for den er uafhængig af det."];
    const pdf = await makePdf((c) => {
      put(c, ["•"], 72, 700);
      put(c, ["Kort punkt i venstre"], 86, 700);
      put(c, right, 320, 700);
    });
    await withDoc(pdf, (e, sid) => {
      const ys = (o: ObjInfo[]): number[] => texts(o).filter((x) => x.matrix![4] > 300).map((x) => x.matrix![5]).sort();
      const before = ys(e.listPage(sid, 0));
      const res = para(e, sid, "Kort punkt", (t) => t + " spalte med rigtig mange flere ord end før, så den må ombrydes");
      expect(ys(res.changed)).toEqual(before);
    });
  });

  it("P2: understregning – flerlinjet afvises, enkeltlinje rettes, streger længere nede følger med", async () => {
    const pdf = await makePdf((c) => {
      put(c, P1, 72, 760);
      c.page.drawRectangle({ x: 72, y: 758, width: 80, height: 0.7, color: rgb(0, 0, 1) });
      put(c, ["Understreget overskrift"], 72, 600);
      c.page.drawRectangle({ x: 72, y: 598, width: 100, height: 0.7, color: rgb(0, 0, 0) });
    });
    await withDoc(pdf, (e, sid) => {
      const before = snapshot(e.listPage(sid, 0));
      expect(code(() => para(e, sid, "Dette er", (t) => "Nu " + t))).toBe("overflow");
      expect(snapshot(e.listPage(sid, 0))).toEqual(before);
      expect(para(e, sid, "Understreget", (t) => t + " her").decorKept).toBe(true);
    });
  });
});

describe("v1.19 reviewfund (ren layoutlogik)", () => {
  const obj = (key: number, parts: [string, number][], baseline = 700): FlowObject => {
    const glyphs = parts.flatMap(([s, x]) => [...s].map((c, i) => ({ c, x: x + i * 5, l: x + i * 5, r: x + i * 5 + 4.5 })));
    return { key, kind: "text", upright: true, x: glyphs[0]!.x, baseline, size: 10, style: 0, family: "arial", fontClass: "helvetica", glyphs, box: [glyphs[0]!.x, baseline - 2, glyphs.at(-1)!.r, baseline + 8] };
  };
  it("P2: tabelceller i ét tekstobjekt smeltes ikke sammen til et afsnit", () => {
    const page = { width: 595, height: 842, objects: [obj(0, [["Navn", 72], ["Beløb", 300]])] };
    expect(findBlock(page, 0)).toBeNull();
  });
  it("punkttegn med tabulator i samme objekt kan stadig rettes", () => {
    const page = { width: 595, height: 842, objects: [obj(0, [["•", 72], ["Punkt med tekst", 100]])] };
    expect(findBlock(page, 0)).not.toBeNull();
  });
});
