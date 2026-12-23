// v1.19: afsnitsredigering på PDF'er fra LibreOffice (Word-lignende) og Chrome (to spalter, lige margener).
import { expect, it } from "vitest";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { init } from "@embedpdf/pdfium";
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
const load = (n: string): Uint8Array => new Uint8Array(readFileSync(new URL("../fixtures/v119/" + n, import.meta.url)));

async function run(file: string, pick: string, change: (t: string) => string, out: string) {
  const e = await engine();
  const pdf = load(file);
  const sid = e.open(pdf.slice());
  const before = e.listPage(sid, 0);
  const byPick = (s: string, list: ObjInfo[]): ObjInfo => {
    const texts = list.filter((x) => x.type === "text" && x.text!.trim() !== "");
    const direct = texts.find((x) => x.text!.includes(pick));
    // Chrome skriver ét tekstobjekt pr. tegn: find afsnittet i stedet.
    return direct ?? texts.find((x) => x.text!.startsWith(pick[0]!) && e.blockAt(s, x.id)?.text.startsWith(pick))!;
  };
  const o = byPick(sid, before);
  const info = e.blockAt(sid, o.id)!;
  let error = "";
  let changed: ObjInfo[] = before;
  try {
    changed = (e.apply(sid, { op: "editParagraph", id: o.id, text: change(info.text) }) as { changed: ObjInfo[] }).changed;
  } catch (err) {
    error = (err as Error).message;
  }
  const bytes = new Uint8Array(e.rewrite(new Uint8Array(e.save(sid))));
  const s2 = e.open(bytes.slice());
  const after = e.listPage(s2, 0);
  const block = e.blockAt(s2, byPick(s2, after).id)!;
  e.close(s2);
  e.close(sid);
  if (OUT) {
    mkdirSync(OUT, { recursive: true });
    writeFileSync(`${OUT}/${out}-foer.pdf`, pdf);
    writeFileSync(`${OUT}/${out}-efter.pdf`, bytes);
  }
  return { info, block, before, changed, after, error };
}
const LONG = "enklere, hurtigere, mere overskuelig og langt mindre besværlig i hverdagen";
const all = (l: ObjInfo[]) => l.filter((o) => o.type === "text").map((o) => o.text).join("").replace(/\s/g, "");

it("LibreOffice: afsnit gøres længere", async () => {
  const r = await run("libreoffice.pdf", "Projektet", (t) => t.replace("enklere", LONG), "08-libreoffice");
  console.log(JSON.stringify(r.info.text), r.info.align, r.info.lines.length, "->", r.block.lines.length, r.error);
  expect(r.error).toBe("");
  expect(r.block.text).toContain(LONG);
  expect(all(r.after).length).toBeGreaterThan(all(r.before).length);
});
it("LibreOffice: punktopstilling og tabelcelle", async () => {
  const a = await run("libreoffice.pdf", "Andet punkt", (t) => t + " Derudover skal alle afdelinger melde deres behov ind senest i marts måned.", "09-punkt");
  console.log(JSON.stringify(a.info.text), a.info.lines.length, "->", a.block.lines.length, a.error);
  const b = await run("libreoffice.pdf", "Husleje", (t) => t + " for kontoret på Østerbrogade inklusive varme, vand og fælles udgifter for hele året", "10-tabel");
  console.log(JSON.stringify(b.info.text), b.info.lines.length, "->", b.block.lines.length, b.error);
  expect(a.error).toBe("");
  // Cellen har plads: hverken naboceller, kanter eller teksten under tabellen flytter.
  expect(b.error).toBe("");
  const rest = (l: ObjInfo[]) => l.filter((o) => o.type === "path" || (o.text ?? "").includes("Afsluttende") || (o.text ?? "").includes("Forsikring")).map((o) => o.bounds.map((n) => n.toFixed(1)).join()).sort();
  expect(rest(b.after)).toEqual(rest(b.before));
});
it("Chrome: to spalter med lige margener", async () => {
  const r = await run("chrome-spalter.pdf", "Projektet", (t) => t.replace("enklere", LONG), "11-chrome-spalter");
  console.log(JSON.stringify(r.info.text), r.info.align, r.info.lines.length, "->", r.block.lines.length, r.error);
  expect(r.error).toBe("");
});
it("LibreOffice: for meget tekst i en celle afvises uden ændringer", async () => {
  const r = await run("libreoffice.pdf", "Husleje", (t) => t + " og en meget lang forklaring".repeat(12), "12-celle-fuld");
  expect(r.error).toMatch(/cellen/);
  expect(all(r.after)).toBe(all(r.before));
});
