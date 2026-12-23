// v1.20: Esters fund D1 (falske mellemrum i tal), D2 (ensartet skrift) og D4 (bundmargen) med den rigtige PDFium-motor.
import { describe, expect, it } from "vitest";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { init } from "@embedpdf/pdfium";
import { PDFDocument, PDFOperator, PDFOperatorNames, StandardFonts, setFontAndSize, setTextMatrix } from "pdf-lib";
import { PdfiumEngine, type PdfiumModule } from "../../src/edit/worker/pdfiumDoc";
import type { ObjInfo } from "../../src/edit/protocol";

const require = createRequire(import.meta.url);
const OUT = process.env.BJPDF_TESTPDF_DIR;
let cached: PdfiumEngine | null = null;
async function engine(): Promise<PdfiumEngine> {
  if (cached) return cached;
  const m = await init({ wasmBinary: readFileSync(require.resolve("@embedpdf/pdfium/pdfium.wasm")) } as never);
  cached = new PdfiumEngine(m as unknown as PdfiumModule);
  return cached;
}
const libre = (): Uint8Array => new Uint8Array(readFileSync(new URL("../fixtures/v119/libreoffice.pdf", import.meta.url)));
const keep = (name: string, bytes: Uint8Array): void => {
  if (!OUT) return;
  mkdirSync(OUT, { recursive: true });
  writeFileSync(`${OUT}/${name}.pdf`, bytes);
};

const ESTER = "Beløb 12.500 kr. pr. 1. januar 2011 og 10 procent";
const HARD = [
  ESTER,
  "111 1111 1,5 11,11 0,1 100.000 1.000.111",
  "Tlf. +45 11 11 11 11 eller 71101010, dato 11.11.2011 kl. 11.10",
  "i l I . , il li Il 1l (1) 1/1 1:1 ilIl|!;'",
  "AVAV To Wa Yo P. T. LT fjord ffi",
];

async function page(font: StandardFonts, lines: string[], y = 700, size = 11): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const p = doc.addPage([595, 842]);
  const f = await doc.embedFont(font);
  lines.forEach((t, i) => p.drawText(t, { x: 72, y: y - i * 90, size, font: f }));
  return doc.save({ useObjectStreams: false });
}
const texts = (e: PdfiumEngine, sid: string): ObjInfo[] => e.listPage(sid, 0).filter((o) => o.type === "text" && o.text!.trim() !== "");
const find = (e: PdfiumEngine, sid: string, start: string): ObjInfo => texts(e, sid).find((o) => o.text!.startsWith(start))!;
const edit = (e: PdfiumEngine, sid: string, id: string, text: string) => e.apply(sid, { op: "editParagraph", id, text }) as { changed: ObjInfo[]; selectId: string };
const reopen = (e: PdfiumEngine, sid: string): { sid: string; bytes: Uint8Array } => {
  const bytes = new Uint8Array(e.rewrite(new Uint8Array(e.save(sid))));
  return { sid: e.open(bytes.slice()), bytes };
};

describe("D1: ingen falske mellemrum i tal", () => {
  const fonts = [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.TimesRoman, StandardFonts.TimesRomanItalic, StandardFonts.Courier];
  for (const font of fonts) {
    for (const size of [8, 11, 24]) {
      it(`${font} ${size} pt: teksten læses præcis, også efter omskrivning og genåbning`, async () => {
        const e = await engine();
        const sid = e.open(await page(font, HARD, 700, size));
        for (const line of HARD) {
          const o = find(e, sid, line.slice(0, 4));
          expect(e.blockAt(sid, o.id)!.text).toBe(line);
          edit(e, sid, o.id, "Nyt: " + line);
        }
        const r = reopen(e, sid);
        for (const line of HARD) expect(e.blockAt(r.sid, find(e, r.sid, "Nyt: " + line.slice(0, 4)).id)!.text).toBe("Nyt: " + line);
        e.close(r.sid);
        e.close(sid);
      });
    }
  }

  it("Helvetica: Esters linje bevares, og den gemte fil har ingen falske mellemrum", async () => {
    const e = await engine();
    const pdf = await page(StandardFonts.Helvetica, [ESTER]);
    const sid = e.open(pdf.slice());
    const o = find(e, sid, "Beløb");
    // Som i appen: feltet får teksten fra blockAt, og den skrives tilbage.
    edit(e, sid, o.id, "Nyt: " + e.blockAt(sid, o.id)!.text);
    const r = reopen(e, sid);
    expect(texts(e, r.sid).map((x) => x.text).join("")).toBe("Nyt: " + ESTER);
    keep("D1-helvetica-foer", pdf);
    keep("D1-helvetica-efter", r.bytes);
    e.close(r.sid);
    e.close(sid);
  });
});

describe("D2 + D1: LibreOffice 08 efter fallback til Helvetica", () => {
  it("hele afsnittet får samme skrift og linjeafstand, og tallene har ingen falske mellemrum – også efter endnu en rettelse", async () => {
    const e = await engine();
    const sid = e.open(libre());
    const o = find(e, sid, "Projektet");
    const before = e.blockAt(sid, o.id)!;
    expect(before.text).toContain("12.500 kr.");
    // «Ø», «Æ», «q», «7» findes ikke i den indlejrede delskrift.
    // Rettelsen står i tredje linje: i v1.19 blev de to første linjer stående i Carlito.
    const added = before.text.replace("rykke", "rykke (" + ESTER + ", QXZ 789 Æ Ø)");
    const res = edit(e, sid, o.id, added);
    const r = reopen(e, sid);
    keep("D2-libreoffice-foer", libre());
    keep("D2-libreoffice-efter", r.bytes);
    const first = texts(e, r.sid).find((x) => x.text!.startsWith("Projektet"))!;
    const block = e.blockAt(r.sid, first.id)!;
    expect(block.text).toBe(added);
    expect(block.fontName).toMatch(/^Helvetica/);
    const inBlock = texts(e, r.sid).filter((x) => x.bounds[1] > block.box[1] - 3 && x.bounds[3] < block.box[3] + 6);
    expect(inBlock.length).toBeGreaterThanOrEqual(block.lines.length);
    expect(inBlock.map((x) => x.fontName!).filter((n) => !/^Helvetica/.test(n))).toEqual([]);
    const bases = [...new Set(inBlock.map((x) => Math.round(x.matrix![5] * 100) / 100))].sort((a, b) => b - a);
    expect(bases.length).toBe(block.lines.length);
    const gaps = bases.slice(1).map((y, i) => bases[i]! - y);
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(0.1);
    // Anden rettelse i det nu omskrevne afsnit.
    edit(e, r.sid, first.id, block.text.replace("Når en", "Og når 1 111 en"));
    const r2 = reopen(e, r.sid);
    const again = e.blockAt(r2.sid, texts(e, r2.sid).find((x) => x.text!.startsWith("Projektet"))!.id)!;
    expect(again.text).toBe(added.replace("Når en", "Og når 1 111 en"));
    expect(res.selectId).toBeTruthy();
    e.close(r2.sid);
    e.close(r.sid);
    e.close(sid);
  });
});

describe("v1.20 review: fallback, TJ-mellemrum, datoer og sidehoved", () => {
  it("er der ikke plads til hele afsnittet i standardskriften, accepteres rettelsen stadig (kun nødvendige linjer)", async () => {
    const e = await engine();
    // Fyld siden næsten op: ved grænsen passer kun den delvise omskrivning (Helvetica bruger en linje mere).
    let mixed = 0;
    for (let words = 1; words <= 30 && !mixed; words++) {
      for (let n = 30; n <= 40 && !mixed; n++) {
        const sid = e.open(libre());
        const o = find(e, sid, "Projektet");
        try {
          const res = edit(e, sid, o.id, e.blockAt(sid, o.id)!.text + " Øst".repeat(words) + "\nx".repeat(n)) as { mixedFont?: boolean };
          if (res.mixedFont) mixed++;
        } catch (err) {
          expect((err as Error).message).toMatch(/bundmargenen/);
        }
        e.close(sid);
      }
    }
    expect(mixed).toBe(1);
  });

  it("ordmellemrum skrevet som TJ-forskydninger og kerning læses rigtigt", async () => {
    const doc = await PDFDocument.create();
    const p = doc.addPage([595, 842]);
    const f = await doc.embedFont(StandardFonts.Helvetica);
    p.drawText(".", { x: 500, y: 100, size: 11, font: f });
    const hex = (t: string) => f.encodeText(t);
    const array = doc.context.obj([hex("Ord"), -222, hex("uden"), -333, hex("mellemrums"), 60, hex("tegn"), -500, hex("12."), -40, hex("500")]);
    p.pushOperators(
      PDFOperator.of(PDFOperatorNames.BeginText),
      setFontAndSize(p.node.newFontDictionary("F9", f.ref), 11),
      setTextMatrix(1, 0, 0, 1, 72, 700),
      PDFOperator.of(PDFOperatorNames.ShowTextAdjusted, [array]),
      PDFOperator.of(PDFOperatorNames.EndText),
    );
    const e = await engine();
    const sid = e.open(await doc.save({ useObjectStreams: false }));
    expect(e.blockAt(sid, find(e, sid, "Ord").id)!.text).toBe("Ord uden mellemrumstegn 12.500");
    e.close(sid);
  });

  it("et løbende sidehoved ophæver ikke bundmargenen", async () => {
    const doc = await PDFDocument.create();
    const p = doc.addPage([595, 842]);
    const f = await doc.embedFont(StandardFonts.Helvetica);
    p.drawText("Sidehoved", { x: 72, y: 812, size: 9, font: f });
    p.drawText("Overskrift", { x: 72, y: 760, size: 11, font: f });
    p.drawText("Dette er et afsnit nederst.", { x: 72, y: 110, size: 11, font: f });
    const e = await engine();
    const sid = e.open(await doc.save({ useObjectStreams: false }));
    const o = find(e, sid, "Dette");
    expect(() => edit(e, sid, o.id, "Dette er et afsnit nederst." + "\nx".repeat(4))).toThrow(/bundmargenen/);
    e.close(sid);
  });
});

describe("D4: bundmargen", () => {
  const P = ["Dette er et afsnit nederst på siden med to linjer tekst, som", "kan vokse nedad, men kun til bundmargenen."];
  async function setup(y: number, footer: boolean, top = 770): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    const p = doc.addPage([595, 842]);
    const f = await doc.embedFont(StandardFonts.Helvetica);
    p.drawText("Overskrift", { x: 72, y: top, size: 11, font: f });
    P.forEach((t, i) => p.drawText(t, { x: 72, y: y - i * 13.2, size: 11, font: f }));
    if (footer) p.drawText("Side 1", { x: 280, y: 30, size: 9, font: f });
    return doc.save({ useObjectStreams: false });
  }
  const grow = async (pdf: Uint8Array, lines: number): Promise<number> => {
    const e = await engine();
    const sid = e.open(pdf);
    const o = find(e, sid, "Dette");
    const t = e.blockAt(sid, o.id)!.text + "\nx".repeat(lines);
    try {
      edit(e, sid, o.id, t);
      return Math.min(...texts(e, sid).filter((x) => !x.text!.startsWith("Side")).map((x) => x.bounds[1]));
    } catch (err) {
      expect((err as Error).message).toMatch(/bundmargenen/);
      return -1;
    } finally {
      e.close(sid);
    }
  };
  for (const footer of [true, false]) {
    it(`stopper ved topmargenens størrelse (${footer ? "med" : "uden"} sidetal)`, async () => {
      // Topmargen ca. 64 pt: teksten må gå ned til ca. 64 pt, ikke til 36 pt.
      let last = 999;
      for (let n = 1; n < 12; n++) {
        const low = await grow(await setup(150, footer), n);
        if (low < 0) break;
        last = low;
      }
      expect(last).toBeGreaterThanOrEqual(60);
      expect(last).toBeLessThan(80);
    });
  }
  it("tekst, der allerede står under margenen, kan stadig rettes uden at blive længere", async () => {
    const e = await engine();
    const sid = e.open(await setup(52, false));
    const o = find(e, sid, "Dette");
    expect(() => edit(e, sid, o.id, e.blockAt(sid, o.id)!.text.replace("vokse", "gro"))).not.toThrow();
    e.close(sid);
  });
});
