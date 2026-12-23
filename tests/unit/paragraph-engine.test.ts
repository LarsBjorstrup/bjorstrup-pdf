// v1.19: rigtige PDFium-roundtrips for afsnitsredigering (ombrydning, skub, spalter, tabel, fortryd, bundmargen).
import { describe, expect, it } from "vitest";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { init } from "@embedpdf/pdfium";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { PdfiumEngine, type PdfiumModule } from "../../src/edit/worker/pdfiumDoc";
import { EditWorkerError, type ObjInfo } from "../../src/edit/protocol";

const require = createRequire(import.meta.url);
const OUT = process.env.BJPDF_TESTPDF_DIR;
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
const P2 = ["Andet afsnit står lige nedenunder og skal skubbes ned, når det", "første afsnit vokser. Æblegrød på Østerbro smager altid godt."];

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
function keep(name: string, before: Uint8Array, after: Uint8Array): void {
  if (!OUT) return;
  mkdirSync(OUT, { recursive: true });
  writeFileSync(`${OUT}/${name}-foer.pdf`, before);
  writeFileSync(`${OUT}/${name}-efter.pdf`, after);
}
const INSERT = "tekst, billeder og figurer i almindelige dokumenter og lange rapporter skal kunne";

describe("v1.19 afsnitsredigering (PDFium)", () => {
  const two = () => makePdf((c) => { put(c, P1, 72, 760); put(c, P2, 72, 760 - 4 * 14.3 - 12); put(c, ["Side 1"], 280, 30); });

  it("længere tekst: ombrydes, følger med og skubber næste afsnit ned uden overlap; gem + genåbn", async () => {
    const pdf = await two();
    await withDoc(pdf, (e, sid) => {
      const objs = e.listPage(sid, 0);
      const info = e.blockAt(sid, find(objs, "tekst skal").id)!;
      expect(info.lines.length).toBe(4);
      expect(info.text).not.toContain("\n");
      const next = info.text.replace("tekst skal kunne", INSERT);
      const res = e.apply(sid, { op: "editParagraph", id: find(objs, "tekst skal").id, text: next }) as { changed: ObjInfo[] };
      expect(overlaps(res.changed)).toEqual([]);
      const rt = roundtrip(e, sid);
      keep("01-laengere", pdf, rt.bytes);
      expect(overlaps(rt.objs)).toEqual([]);
      expect(reading(rt.objs)).toBe([next, ...P2, "Side 1"].join(" ").replace(/\s+/g, " "));
      const added = texts(rt.objs).filter((o) => o.matrix![5] > 100).length;
      expect(added).toBeGreaterThan(6);
      const dy = find(objs, "Andet afsnit").matrix![5] - find(rt.objs, "Andet afsnit").matrix![5];
      expect(dy).toBeGreaterThan(14);
      expect(Math.abs(dy / 14.3 - Math.round(dy / 14.3))).toBeLessThan(0.02);
      expect(find(rt.objs, "Side 1").matrix![5]).toBeCloseTo(30, 2);
      for (const o of texts(rt.objs)) expect(o.bounds[2]).toBeLessThan(find(objs, "Dette er").bounds[2] + 8);
    });
  });

  it("kortere tekst: ord trækkes op, næste afsnit rykker op; fortryd og gentag i ét trin", async () => {
    const pdf = await two();
    await withDoc(pdf, (e, sid) => {
      const objs = e.listPage(sid, 0);
      const id = find(objs, "Dette er").id;
      const info = e.blockAt(sid, id)!;
      const next = info.text.replace(", og det handler om, hvordan tekst skal kunne redigeres uden at resten af siden bliver ødelagt", "");
      const res = e.apply(sid, { op: "editParagraph", id, text: next }) as { changed: ObjInfo[]; detachToken: string };
      expect(overlaps(res.changed)).toEqual([]);
      expect(find(res.changed, "Andet afsnit").matrix![5]).toBeGreaterThan(find(objs, "Andet afsnit").matrix![5] + 10);
      const rt = roundtrip(e, sid);
      keep("02-kortere", pdf, rt.bytes);
      expect(reading(rt.objs)).toBe([next, ...P2, "Side 1"].join(" ").replace(/\s+/g, " "));
      const undone = e.apply(sid, { op: "toggleBlock", detachToken: res.detachToken }) as { changed: ObjInfo[] };
      expect(snapshot(undone.changed)).toEqual(snapshot(objs));
      expect(snapshot(roundtrip(e, sid).objs)).toEqual(snapshot(objs));
      const redone = e.apply(sid, { op: "toggleBlock", detachToken: res.detachToken }) as { changed: ObjInfo[] };
      expect(snapshot(redone.changed)).toEqual(snapshot(res.changed));
      e.discardDetached(sid, [res.detachToken]);
    });
  });

  it("to spalter og tabel: højre side røres ikke", async () => {
    const pdf = await makePdf((c) => {
      put(c, ["Venstre spalte har en tekst, som", "løber over flere korte linjer og", "slutter her."], 60, 760);
      put(c, ["Højre spalte står helt for sig selv", "og må aldrig blive flyttet, når vi", "retter i venstre side."], 320, 760);
      put(c, ["Venstre afsnit nummer to."], 60, 700);
      put(c, ["Højre afsnit nummer to."], 320, 700);
    });
    await withDoc(pdf, (e, sid) => {
      const objs = e.listPage(sid, 0);
      const id = find(objs, "løber over").id;
      const info = e.blockAt(sid, id)!;
      expect(info.text).not.toContain("Højre");
      const res = e.apply(sid, { op: "editParagraph", id, text: info.text.replace("flere", "rigtig mange forskellige og ganske") }) as { changed: ObjInfo[] };
      expect(overlaps(res.changed)).toEqual([]);
      const right = (l: ObjInfo[]) => snapshot(l.filter((o) => o.matrix![4] > 300));
      const rt = roundtrip(e, sid);
      keep("03-to-spalter", pdf, rt.bytes);
      expect(right(rt.objs)).toEqual(right(objs));
      expect(find(rt.objs, "Venstre afsnit").matrix![5]).toBeLessThan(700);
    });
  });

  it("overskrift og enkeltlinje med æøå, fast linjeskift og meget langt ord", async () => {
    const pdf = await makePdf((c) => { put(c, ["Årsrapport"], 72, 780, 18, c.bold); put(c, P2, 72, 740); });
    await withDoc(pdf, (e, sid) => {
      const objs = e.listPage(sid, 0);
      const h = find(objs, "Årsrapport");
      e.apply(sid, { op: "editParagraph", id: h.id, text: "Årsrapport for Østjylland ÆØÅ æøå 2026" });
      let now = e.listPage(sid, 0);
      expect(texts(now).filter((o) => o.matrix![5] > 770).length).toBe(1);
      expect(find(now, "Andet").matrix![5]).toBeCloseTo(740, 2);
      const p = find(now, "Andet");
      const long = "Donaudampfschifffahrtsgesellschaftskapitän".repeat(3);
      const res = e.apply(sid, { op: "editParagraph", id: p.id, text: "Første linje\n" + long + " slut." }) as { changed: ObjInfo[] };
      expect(overlaps(res.changed)).toEqual([]);
      const rt = roundtrip(e, sid);
      keep("04-overskrift-linjeskift", pdf, rt.bytes);
      expect(reading(rt.objs).replace(/ /g, "")).toBe(("Årsrapport for Østjylland ÆØÅ æøå 2026 Første linje " + long + " slut.").replace(/ /g, ""));
      for (const o of texts(rt.objs)) expect(o.bounds[2]).toBeLessThan(595 - 36);
      const firstLine = find(rt.objs, "Første linje");
      expect(firstLine.text!.trim()).toBe("Første linje");
      now = rt.objs;
    });
  });

  it("sidebund: afvises med dansk advarsel og intet ændres", async () => {
    const pdf = await makePdf((c) => { put(c, P1, 72, 120); put(c, ["Side 1"], 280, 30); });
    await withDoc(pdf, (e, sid) => {
      const objs = e.listPage(sid, 0);
      const id = find(objs, "Dette er").id;
      const long = e.blockAt(sid, id)!.text + " " + P1.join(" ").repeat(4);
      expect(() => e.apply(sid, { op: "editParagraph", id, text: long })).toThrow(/bundmargen/);
      expect(snapshot(e.listPage(sid, 0))).toEqual(snapshot(objs));
    });
  });

  it("linje delt i flere tekstobjekter med fed skrift: samles til ét afsnit og fed bevares", async () => {
    const pdf = await makePdf((c) => {
      const x = 72;
      const a = "Denne linje har et ";
      const b = "vigtigt";
      put(c, [a], x, 700);
      put(c, [b], x + c.font.widthOfTextAtSize(a, 11), 700, 11, c.bold);
      put(c, [" ord midt i sætningen og fortsætter"], x + c.font.widthOfTextAtSize(a, 11) + c.bold.widthOfTextAtSize(b, 11), 700);
      put(c, ["på næste linje med mere tekst her."], x, 700 - 14.3);
    });
    await withDoc(pdf, (e, sid) => {
      const objs = e.listPage(sid, 0);
      const id = find(objs, "Denne").id;
      const info = e.blockAt(sid, id)!;
      expect(info.text).toBe("Denne linje har et vigtigt ord midt i sætningen og fortsætter på næste linje med mere tekst her.");
      e.apply(sid, { op: "editParagraph", id, text: info.text.replace("Denne linje", "Denne meget lange og udførlige linje") });
      const rt = roundtrip(e, sid);
      keep("05-fed-skrift", pdf, rt.bytes);
      expect(overlaps(rt.objs)).toEqual([]);
      expect(texts(rt.objs).find((o) => o.text!.includes("vigtigt"))!.fontName).toMatch(/Bold/);
    });
  });

  it("indlejret TrueType-skrift: originalfonten genbruges, når tegnene findes; ellers standardskrift", async () => {
    const { pdf } = await embeddedFontPdf(["Den rå tekst står med en indlejret skrift og har æøå.", "Anden linje i samme afsnit med flere almindelige ord."]);
    await withDoc(pdf, (en, sid) => {
      const objs = en.listPage(sid, 0);
      const original = find(objs, "Den rå").fontName!;
      const id = find(objs, "Den rå").id;
      const info = en.blockAt(sid, id)!;
      const next = info.text.replace("indlejret skrift", "indlejret og almindelige skrift med tekst");
      const res = en.apply(sid, { op: "editParagraph", id, text: next }) as { usedFallbackFont: boolean };
      expect(res.usedFallbackFont).toBe(false);
      const rt = roundtrip(en, sid);
      keep("06-indlejret-skrift", pdf, rt.bytes);
      expect(reading(rt.objs)).toBe(next);
      expect(new Set(texts(rt.objs).map((o) => o.fontName))).toEqual(new Set([original]));
      expect(overlaps(rt.objs)).toEqual([]);
      // Et tegn, skriften ikke beviseligt har: hele stilen skrives med standardskrift i stedet for at miste tegnet.
      const id2 = find(rt.objs, "Den rå").id;
      const s2 = en.open(rt.bytes.slice());
      en.apply(s2, { op: "editParagraph", id: id2, text: next + " Zulu!" });
      const rt2 = roundtrip(en, s2);
      en.close(s2);
      expect(reading(rt2.objs)).toBe(next + " Zulu!");
    });
  });

  it("uliniet tabel: hele rækken nedenunder følger med, kolonnerne forbliver på linje", async () => {
    const pdf = await makePdf((c) => {
      put(c, ["Kort felt"], 72, 700);
      put(c, ["100 kr."], 200, 700);
      put(c, ["Moms"], 72, 682);
      put(c, ["25 kr."], 200, 682);
    });
    await withDoc(pdf, (e, sid) => {
      const objs = e.listPage(sid, 0);
      const id = find(objs, "Kort felt").id;
      e.apply(sid, { op: "editParagraph", id, text: "Kort felt med en meget længere beskrivelse" });
      const rt = roundtrip(e, sid);
      keep("07-tabel", pdf, rt.bytes);
      expect(overlaps(rt.objs)).toEqual([]);
      expect(find(rt.objs, "Moms").matrix![5]).toBeCloseTo(find(rt.objs, "25 kr").matrix![5], 2);
      expect(find(rt.objs, "Moms").matrix![5]).toBeLessThan(682);
      expect(find(rt.objs, "100 kr").matrix![5]).toBeCloseTo(700, 2);
    });
  });

  it("fejlkode er overflow (feltet kan åbnes igen)", async () => {
    const pdf = await makePdf((c) => put(c, P1, 72, 80));
    await withDoc(pdf, (e, sid) => {
      const id = find(e.listPage(sid, 0), "Dette er").id;
      try {
        e.apply(sid, { op: "editParagraph", id, text: P1.join(" ").repeat(5) });
        expect.unreachable();
      } catch (err) {
        expect((err as EditWorkerError).code).toBe("overflow");
      }
    });
  });
});
