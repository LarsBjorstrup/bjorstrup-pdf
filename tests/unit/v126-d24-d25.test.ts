// v1.26 gentest 1: D24 (signaturer i hele felthierarkiet) og D25 (seed value er ikke en signatur).
import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { init } from "@embedpdf/pdfium";
import { PDFDocument } from "pdf-lib";
import { PdfiumEngine, type PdfiumModule } from "../../src/edit/worker/pdfiumDoc";
import { evaluateEntry } from "../../src/edit/entryRules";
import { SIG, SIG_NOBR, WIDGET as W, appendUpdate, childSigned, seedValue, sigPdf } from "../sigFixtures";

const require = createRequire(import.meta.url);
let cached: PdfiumEngine | null = null;
async function engine(): Promise<PdfiumEngine> {
  if (cached) return cached;
  const m = await init({ wasmBinary: readFileSync(require.resolve("@embedpdf/pdfium/pdfium.wasm")) } as never);
  cached = new PdfiumEngine(m as unknown as PdfiumModule);
  return cached;
}
const count = async (b: Uint8Array) => (await engine()).probe(b).signatures;
const objStm = async (b: Uint8Array) => (await PDFDocument.load(b)).save({ useObjectStreams: true });
const top = (extra: string, objs: Record<number, string> = {}) => sigPdf({ fields: "6 0 R", annots: "6 0 R", objs: { 6: `<< /FT /Sig /T (S1) ${extra}${W}>>`, ...objs } });
const kid = (extra: string, objs: Record<number, string> = {}) => sigPdf({ fields: "6 0 R", annots: "8 0 R", objs: { 6: "<< /T (G) /Kids [8 0 R] >>", 8: `<< /FT /Sig /T (S1) /Parent 6 0 R ${extra}${W}>>`, ...objs } });

const hasQpdf = spawnSync("qpdf", ["--version"]).status === 0;
function qpdf(b: Uint8Array, ...args: string[]): Uint8Array {
  const d = mkdtempSync(join(tmpdir(), "bj-sig-"));
  try {
    writeFileSync(join(d, "a.pdf"), b);
    const r = spawnSync("qpdf", [...args, join(d, "a.pdf"), join(d, "b.pdf")], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(r.stderr);
    return new Uint8Array(readFileSync(join(d, "b.pdf")));
  } finally { rmSync(d, { recursive: true, force: true }); }
}

describe("D24: signaturer findes i hele felthierarkiet", () => {
  it("/FT /Sig kun på underfeltet afvises", async () => {
    const p = (await engine()).probe(childSigned());
    expect(p.signatures).toBe(1);
    expect(evaluateEntry(p).allow).toBe(false);
  });

  const cases: Array<[string, (s: string) => Uint8Array]> = [
    ["underfelt", (s) => childSigned(s)],
    ["tre niveauer uden /Parent", (s) => sigPdf({ fields: "6 0 R", objs: { 6: "<< /T (A) /Kids [8 0 R] >>", 7: s, 8: "<< /T (B) /Kids [9 0 R] >>", 9: "<< /FT /Sig /T (C) /V 7 0 R >>" } })],
    ["arvet /FT to niveauer ned", (s) => sigPdf({ fields: "6 0 R", objs: { 6: "<< /FT /Sig /T (A) /Kids [8 0 R] >>", 7: s, 8: "<< /T (B) /Kids [9 0 R] >>", 9: "<< /T (C) /V 7 0 R >>" } })],
    ["arvet /FT på mellemled", (s) => sigPdf({ fields: "6 0 R", objs: { 6: "<< /T (A) /Kids [8 0 R] >>", 7: s, 8: "<< /FT /Sig /T (B) /Kids [9 0 R] >>", 9: "<< /T (C) /V 7 0 R >>" } })],
    ["/V på forælder, /FT på barn", (s) => sigPdf({ fields: "6 0 R", objs: { 6: "<< /T (A) /V 7 0 R /Kids [8 0 R] >>", 7: s, 8: "<< /FT /Sig /T (B) >>" } })],
    ["delt /V med to børn tæller én gang", (s) => sigPdf({ fields: "6 0 R", annots: "8 0 R 9 0 R", objs: { 6: "<< /FT /Sig /T (A) /V 7 0 R /Kids [8 0 R 9 0 R] >>", 7: s, 8: `<< /Parent 6 0 R${W}>>`, 9: `<< /Parent 6 0 R${W}>>` } })],
    ["direkte /V på underfelt", (s) => kid("/V " + s)],
    ["indirekte /FT og /Kids", (s) => sigPdf({ fields: "6 0 R", objs: { 6: "<< /T (A) /Kids 10 0 R >>", 7: s, 8: "<< /FT 9 0 R /T (B) /V 7 0 R >>", 9: "/Sig", 10: "[8 0 R]" } })],
    ["usynligt felt", (s) => kid("/V 7 0 R", { 7: s, 8: "<< /FT /Sig /T (S1) /Parent 6 0 R /V 7 0 R /Type /Annot /Subtype /Widget /Rect [0 0 0 0] /P 3 0 R >>" })],
    ["felt uden widget", (s) => sigPdf({ fields: "6 0 R", objs: { 6: "<< /T (A) /Kids [8 0 R] >>", 7: s, 8: "<< /FT /Sig /T (B) /V 7 0 R >>" } })],
    ["felt mangler i /Fields", (s) => sigPdf({ annots: "6 0 R", objs: { 6: `<< /FT /Sig /T (S1) /V 7 0 R${W}>>`, 7: s } })],
    ["ingen /AcroForm", (s) => sigPdf({ noForm: true, annots: "6 0 R", objs: { 6: `<< /FT /Sig /T (S1) /V 7 0 R${W}>>`, 7: s } })],
    ["forældreløs widget arver opad", (s) => sigPdf({ annots: "8 0 R", objs: { 6: "<< /FT /Sig /T (A) /V 7 0 R >>", 7: s, 8: `<< /Parent 6 0 R${W}>>` } })],
    ["cyklus i /Kids", (s) => sigPdf({ fields: "6 0 R", objs: { 6: "<< /T (A) /Kids [6 0 R 8 0 R] >>", 7: s, 8: "<< /FT /Sig /T (B) /Parent 6 0 R /V 7 0 R /Kids [6 0 R] >>" } })],
    ["cyklus i /Parent", (s) => sigPdf({ annots: "8 0 R", objs: { 6: "<< /FT /Sig /T (A) /Parent 8 0 R >>", 7: s, 8: `<< /Parent 6 0 R /V 7 0 R${W}>>` } })],
    ["/Perms /DocMDP", (s) => sigPdf({ cat: "/Perms << /DocMDP 7 0 R >>", objs: { 7: s } })],
    ["/Perms /UR3", (s) => sigPdf({ noForm: true, cat: "/Perms << /UR3 7 0 R >>", objs: { 7: s } })],
  ];
  for (const [name, make] of cases) {
    it(name, async () => {
      expect(await count(make(SIG))).toBe(1);
      expect(await count(make(SIG_NOBR))).toBe(1);
    });
  }

  it("to forskellige signaturer i hierarkiet giver 2", async () => {
    expect(await count(sigPdf({ fields: "6 0 R", objs: { 6: "<< /FT /Sig /T (A) /Kids [8 0 R 9 0 R] >>", 7: SIG, 8: "<< /T (B) /V 7 0 R >>", 9: "<< /T (C) /V 10 0 R >>", 10: SIG } }))).toBe(2);
  });
  it("tidsstempel og CAdES", async () => {
    expect(await count(childSigned(SIG.replace("/Type /Sig", "/Type /DocTimeStamp").replace("adbe.pkcs7.detached", "ETSI.RFC3161")))).toBe(1);
    expect(await count(childSigned(SIG.replace("adbe.pkcs7.detached", "ETSI.CAdES.detached")))).toBe(1);
  });
  it("kodede navne", async () => {
    expect(await count(sigPdf({ fields: "6 0 R", objs: { 6: "<< /T (A) /K#69ds [8 0 R] >>", 7: SIG_NOBR, 8: "<< /F#54 /S#69g /T (B) /#56 7 0 R >>" } }))).toBe(1);
  });
  it("felt uden /FT med en signaturordbog", async () => {
    expect(await count(sigPdf({ fields: "6 0 R", objs: { 6: "<< /T (A) /V 7 0 R >>", 7: SIG } }))).toBe(1);
  });
  it("uventet /V på et signaturfelt behandles forsigtigt", async () => {
    expect(await count(kid("/V 7 0 R", { 7: "<< /Ukendt 1 >>" }))).toBe(1);
    expect(await count(kid("/V (noget)"))).toBe(1);
  });
  it("signatur tilføjet i en inkrementel opdatering", async () => {
    expect(await count(appendUpdate(kid(""), { 7: SIG_NOBR, 8: `<< /FT /Sig /T (S1) /Parent 6 0 R /V 7 0 R${W}>>` }))).toBe(1);
  });
  it("objektstrømme og xref-strøm", async () => {
    expect(await count(await objStm(childSigned(SIG_NOBR)))).toBe(1);
    expect(await count(await objStm(childSigned()))).toBe(1);
  });
  it.skipIf(!hasQpdf)("qpdf: lineariseret og objektstrømme", async () => {
    expect(await count(qpdf(childSigned(SIG_NOBR), "--linearize"))).toBe(1);
    expect(await count(qpdf(childSigned(SIG_NOBR), "--object-streams=generate"))).toBe(1);
    expect(await count(qpdf(seedValue(), "--object-streams=generate", "--linearize"))).toBe(0);
  });
  it("ødelagt xref og affald før og efter", async () => {
    const s = Buffer.from(childSigned(SIG_NOBR)).toString("latin1");
    const b = (t: string) => new Uint8Array(Buffer.from(t, "latin1"));
    expect(await count(b(s.replace(/startxref\n\d+/, "startxref\n7")))).toBe(1);
    expect(await count(b("junk\n" + s))).toBe(1);
    expect(await count(b(s + "\n\ntrailing"))).toBe(1);
  });
  it("signaturværdi, der mangler i xref", async () => {
    const s = Buffer.from(childSigned(SIG_NOBR)).toString("latin1");
    const x = s.indexOf("\nxref\n") + 1;
    const entries = s.slice(x).split("\n").slice(2, 11);
    const t = s.slice(0, x) + "xref\n0 7\n" + entries.slice(0, 7).join("\n") + "\n8 1\n" + entries[8] + "\n" + s.slice(s.indexOf("trailer"));
    expect(await count(new Uint8Array(Buffer.from(t, "latin1")))).toBe(1);
  });
  it("løsrevet signaturordbog med /ByteRange tæller af forsigtighed", async () => {
    expect(await count(sigPdf({ objs: { 7: SIG } }))).toBe(1);
  });
});

describe("D25: tomme signaturfelter er ikke signaturer", () => {
  const SV = "<< /Type /SV /Filter /Adobe.PPKLite /SubFilter [/adbe.pkcs7.detached] /Reasons [(Godkendt)] /Ff 2 /MDP << /P 1 >> >>";
  const cases: Array<[string, Uint8Array]> = [
    ["direkte /SV", seedValue()],
    ["indirekte /SV", top("/SV 7 0 R", { 7: SV })],
    ["/SV på underfelt", kid("/SV 7 0 R", { 7: SV })],
    ["/Lock og /DV", top("/Lock << /Type /SigFieldLock /Action /All >> /DV 7 0 R", { 7: "<< /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached >>" })],
    ["/V null", top("/V null")],
    ["/V tom ordbog", top("/V << >>")],
    ["/V henviser til intet", top("/V 40 0 R")],
    ["tomt felt med børn", sigPdf({ fields: "6 0 R", annots: "8 0 R", objs: { 6: "<< /FT /Sig /T (A) /Kids [8 0 R] >>", 8: `<< /Parent 6 0 R${W}>>` } })],
    ["cyklus uden signatur", sigPdf({ fields: "6 0 R", annots: "8 0 R", objs: { 6: "<< /FT /Sig /T (A) /Kids [6 0 R 8 0 R] >>", 8: `<< /Parent 6 0 R /Kids [6 0 R]${W}>>` } })],
    ["andre felter med værdier", sigPdf({ fields: "6 0 R 8 0 R 9 0 R", objs: { 6: "<< /FT /Tx /T (A) /V (tekst) >>", 8: "<< /FT /Btn /T (B) /V /Yes >>", 9: "<< /FT /Ch /T (C) /V [(x)] >>" } })],
    ["tom /Perms", sigPdf({ cat: "/Perms << >>" })],
    ["kun /SigFlags", sigPdf({})],
    ["teksten /ByteRange i en streng", top("/TU (feltet /ByteRange [0 1 2 3])")],
  ];
  for (const [name, b] of cases) it(name, async () => { expect(await count(b)).toBe(0); });

  it("objektstrømme", async () => { expect(await count(await objStm(seedValue()))).toBe(0); });
  it("signatur fjernet i en senere opdatering", async () => {
    expect(await count(appendUpdate(childSigned(), { 8: `<< /FT /Sig /T (S1) /Parent 6 0 R${W}>>`, 7: "<< >>" }))).toBe(0);
  });
  it("ødelagt xref uden signatur", async () => {
    const s = Buffer.from(seedValue()).toString("latin1").replace(/startxref\n\d+/, "startxref\n7");
    expect(await count(new Uint8Array(Buffer.from(s, "latin1")))).toBe(0);
  });
});

describe("øvrige testfiler", () => {
  it("kun den signerede fil i korpus regnes som signeret", async () => {
    const root = fileURLToPath(new URL("../fixtures/", import.meta.url));
    for (const f of readdirSync(root, { recursive: true }) as string[]) {
      if (!f.endsWith(".pdf") || /password|krypteret/.test(f)) continue;
      expect(await count(new Uint8Array(readFileSync(join(root, f)))), f).toBe(/signeret/.test(f) ? 1 : 0);
    }
  });
});
