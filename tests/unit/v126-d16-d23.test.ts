import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { init } from "@embedpdf/pdfium";
import { PDFDocument, PDFHexString, PDFName, PDFString, StandardFonts, rgb } from "pdf-lib";
import { PdfiumEngine, type PdfiumModule } from "../../src/edit/worker/pdfiumDoc";
import { evaluateEntry } from "../../src/edit/entryRules";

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

function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(new URL(`../fixtures/${name}`, import.meta.url)));
}

const latin1 = (buf: ArrayBuffer): string => Buffer.from(buf).toString("latin1");

// ---------- D16 ----------

type SigKind = "empty" | "signed" | "byteRange";

/** Signaturfelter bygget som i fixture-generatoren, eventuelt med en /V-signaturordbog. */
async function sigDoc(kinds: SigKind[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText("Signature test", { x: 60, y: 780, size: 20, font });
  const ctx = doc.context;
  const annots = ctx.obj([]);
  page.node.set(PDFName.of("Annots"), annots);
  kinds.forEach((kind, i) => {
    const y = 600 - i * 80;
    page.drawRectangle({ x: 130, y, width: 220, height: 50, borderColor: rgb(0.6, 0.6, 0.6), borderWidth: 0.5 });
    const widget = ctx.obj({
      Type: "Annot",
      Subtype: "Widget",
      FT: "Sig",
      T: PDFString.of(`Signature${i + 1}`),
      Rect: [130, y, 350, y + 50],
      F: 4,
      P: page.ref,
    });
    if (kind === "signed") {
      const v = ctx.obj({
        Type: "Sig",
        Filter: "Adobe.PPKLite",
        SubFilter: "adbe.pkcs7.detached",
        ByteRange: [0, 10, 20, 30],
        Contents: PDFHexString.of(`3082${"00".repeat(30)}`),
      });
      widget.set(PDFName.of("V"), ctx.register(v));
    } else if (kind === "byteRange") {
      widget.set(PDFName.of("V"), ctx.register(ctx.obj({ ByteRange: [0, 10, 20, 30] })));
    }
    const ref = ctx.register(widget);
    annots.push(ref);
    doc.getForm().acroForm.addField(ref);
  });
  return doc.save();
}

describe("D16: kun signaturfelter med en signatur tæller", () => {
  it("tomt signaturfelt (form-signature.pdf) giver 0 og må redigeres", async () => {
    const p = (await engine()).probe(fixture("form-signature.pdf"));
    expect(p.signatures).toBe(0);
    expect(evaluateEntry(p).allow).toBe(true);
  });

  it("ægte signatur (04-signeret.pdf) giver 1 og afvises", async () => {
    const p = (await engine()).probe(fixture("korpus/04-signeret.pdf"));
    expect(p.signatures).toBe(1);
    expect(evaluateEntry(p).allow).toBe(false);
  });

  it("ét tomt og ét signeret felt giver 1", async () => {
    const p = (await engine()).probe(await sigDoc(["empty", "signed"]));
    expect(p.signatures).toBe(1);
    expect(evaluateEntry(p).allow).toBe(false);
  });

  it("to signerede felter giver 2", async () => {
    expect((await engine()).probe(await sigDoc(["signed", "signed"])).signatures).toBe(2);
  });

  it("/V med kun /ByteRange tæller som signeret", async () => {
    expect((await engine()).probe(await sigDoc(["byteRange"])).signatures).toBe(1);
  });

  it("signatur på et underfelt (/Kids) tæller stadig som signeret", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([595, 842]);
    const ctx = doc.context;
    const parent = ctx.obj({ FT: "Sig", T: PDFString.of("Parent") });
    const parentRef = ctx.register(parent);
    const v = ctx.register(ctx.obj({ Type: "Sig", SubFilter: "adbe.pkcs7.detached", ByteRange: [0, 10, 20, 30], Contents: PDFHexString.of("308200") }));
    const kid = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Widget", T: PDFString.of("Kid"), Parent: parentRef, V: v, Rect: [100, 600, 300, 650], F: 4, P: page.ref }));
    parent.set(PDFName.of("Kids"), ctx.obj([kid]));
    page.node.set(PDFName.of("Annots"), ctx.obj([kid]));
    doc.getForm().acroForm.addField(parentRef);
    const bytes = await doc.save({ useObjectStreams: false });
    expect((await engine()).probe(bytes).signatures).toBe(1);
    const escaped = Buffer.from(Buffer.from(bytes).toString("latin1").replace("/ByteRange", "/Byte#52ange").replace("/SubFilter", "/Sub#46ilter"), "latin1");
    expect((await engine()).probe(new Uint8Array(escaped)).signatures).toBe(1);
  });
});

// ---------- D23 ----------

/** Uafhængig læsning af den sidste klassiske xref-tabel: /Size og højeste 'n'-objekt. */
function xrefFacts(buf: ArrayBuffer): { size: number; highestInUse: number } {
  const s = latin1(buf);
  const sx = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(s);
  if (!sx) throw new Error("ingen startxref");
  const off = Number(sx[1]);
  if (!s.startsWith("xref", off)) throw new Error("ikke en klassisk xref-tabel");
  const end = s.indexOf("trailer", off);
  let next = -1;
  let highestInUse = -1;
  for (const line of s.slice(off + 4, end).split(/\r\n|\r|\n/)) {
    const t = line.trim();
    if (!t) continue;
    const head = /^(\d+) (\d+)$/.exec(t);
    if (head) {
      next = Number(head[1]);
      continue;
    }
    const entry = /^\d{10} \d{5} ([nf])$/.exec(t);
    if (!entry) throw new Error(`uventet xref-linje: ${t}`);
    if (entry[1] === "n") highestInUse = Math.max(highestInUse, next);
    next++;
  }
  const size = /\/Size\s+(\d+)/.exec(s.slice(end));
  if (!size) throw new Error("ingen /Size");
  return { size: Number(size[1]), highestInUse };
}

const hasQpdf = spawnSync("qpdf", ["--version"]).status === 0;

/** Kører qpdf --check, hvis qpdf findes. Ellers springes kun denne kontrol over. */
function qpdfCheck(buf: ArrayBuffer): void {
  if (!hasQpdf) return;
  const dir = mkdtempSync(join(tmpdir(), "d23-"));
  try {
    const file = join(dir, "out.pdf");
    writeFileSync(file, new Uint8Array(buf));
    const r = spawnSync("qpdf", ["--check", file], { encoding: "utf8" });
    expect(`${r.stdout}${r.stderr}`).not.toMatch(/reported number of objects/);
    expect(r.status === 0 || r.status === 3).toBe(true); // 2 = fejl
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ANTAGELSE: sessions-API'et hedder open()/objects(). Tilpas til PdfiumEngine's faktiske navne.
function translateFirstAndSave(e: PdfiumEngine, bytes: Uint8Array): ArrayBuffer {
  const sid = e.open(bytes);
  try {
    const o = e.listPage(sid, 0)[0];
    if (!o) throw new Error("side 0 har ingen objekter");
    e.apply(sid, { op: "translate", id: o.id, dx: 5, dy: 5 });
    return e.save(sid);
  } finally {
    e.close(sid);
  }
}

function expectSizeFixed(out: ArrayBuffer): void {
  const f = xrefFacts(out);
  expect(f.highestInUse).toBeGreaterThan(0);
  expect(f.size).toBe(f.highestInUse + 1);
  qpdfCheck(out);
}

describe("D23: trailer-/Size efter rewrite()", () => {
  it("geometry.pdf: translate + save + rewrite giver /Size = højeste + 1", async () => {
    const e = await engine();
    const saved = translateFirstAndSave(e, fixture("geometry.pdf"));
    expectSizeFixed(e.rewrite(new Uint8Array(saved)));
  });

  it("pdf-lib-dokument med objektstrømme: samme kontrol", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([595, 842]);
    page.drawText("Object streams", { x: 60, y: 780, size: 20, font });
    page.drawRectangle({ x: 60, y: 600, width: 200, height: 100, borderColor: rgb(0, 0, 0), borderWidth: 1 });
    const bytes = await doc.save({ useObjectStreams: true });
    const e = await engine();
    const saved = translateFirstAndSave(e, bytes);
    expectSizeFixed(e.rewrite(new Uint8Array(saved)));
  });
});

const entry = (type: "n" | "f", offset = 17): string =>
  `${String(offset).padStart(10, "0")} ${type === "f" ? "65535" : "00000"} ${type}\r\n`;

/** Syntetisk fil: header, xref-tabel, trailer og en startxref der peger på "xref". */
function synth(table: string, trailer: string): ArrayBuffer {
  const head = "%PDF-1.7\r\n1 0 obj\r\n<<>>\r\nendobj\r\n";
  const text = `${head}xref\r\n${table}trailer\r\n${trailer}\r\nstartxref\r\n${head.length}\r\n%%EOF\r\n`;
  const out = new ArrayBuffer(text.length);
  const view = new Uint8Array(out);
  for (let i = 0; i < text.length; i++) view[i] = text.charCodeAt(i);
  return out;
}

const nine = `0 9\r\n${entry("f", 0)}${entry("n").repeat(8)}`;

describe("D23: fixTrailerSize (ren funktion)", () => {
  it("krymper 10 -> 9 uden at flytte bytes", async () => {
    const { fixTrailerSize } = await import("../../src/edit/worker/xrefSize");
    const input = synth(nine, "<</Root 1 0 R /Size 10>>");
    const out = fixTrailerSize(input);
    expect(out.byteLength).toBe(input.byteLength);
    const s = latin1(out);
    expect(s).toContain("/Size 9 >>");
    expect(s.slice(0, s.indexOf("trailer"))).toBe(latin1(input).slice(0, s.indexOf("trailer")));
    expect(xrefFacts(out)).toEqual({ size: 9, highestInUse: 8 });
  });

  it("retter PDFium's observerede hale (18 -> 17)", async () => {
    const { fixTrailerSize } = await import("../../src/edit/worker/xrefSize");
    const table = `0 2\r\n${entry("f", 0)}${entry("n", 17)}15 2\r\n${entry("n", 1883)}${entry("n", 1927)}`;
    const trailer =
      "<</Info 3 0 R /Root 2 0 R /Size 18/ID[<CCAD742D0F9BE5C2620BAEF6A24268D7><07D9F59E0E61B5F761DCA400B2B450A6>]>>";
    expect(latin1(fixTrailerSize(synth(table, trailer)))).toContain("/Size 17/ID[");
  });

  it("uændret når /Size allerede er korrekt", async () => {
    const { fixTrailerSize } = await import("../../src/edit/worker/xrefSize");
    const input = synth(nine, "<</Root 1 0 R /Size 9>>");
    expect(latin1(fixTrailerSize(input))).toBe(latin1(input));
  });

  it("uændret for /Prev, /XRefStm, afsluttende f-poster og for store referencer", async () => {
    const { fixTrailerSize } = await import("../../src/edit/worker/xrefSize");
    const cases = [
      synth(nine, "<</Root 1 0 R /Size 10 /Prev 5>>"),
      synth(nine, "<</Root 1 0 R /Size 10 /XRefStm 5>>"),
      synth(`${nine}9 1\r\n${entry("f", 0)}`, "<</Root 1 0 R /Size 12>>"),
      synth(nine, "<</Root 1 0 R /Encrypt 9 0 R /Size 10>>"),
      synth(nine, "<</Root 1 0 R /Size 5>>"),
    ];
    for (const input of cases) expect(latin1(fixTrailerSize(input))).toBe(latin1(input));
  });

  it("uændret og kaster ikke for affald", async () => {
    const { fixTrailerSize } = await import("../../src/edit/worker/xrefSize");
    const garbage = new Uint8Array(4096).map((_, i) => (i * 37) & 0xff).buffer;
    expect(latin1(fixTrailerSize(garbage))).toBe(latin1(garbage));
    expect(fixTrailerSize(new ArrayBuffer(0)).byteLength).toBe(0);
    const text = synth("0 x\r\n", "<</Size 3>>");
    expect(latin1(fixTrailerSize(text))).toBe(latin1(text));
  });
});
