// v1.27 (D17, L-356): annotering på beskyttede og signerede PDF'er, som kun gemmes som ny fil.
import { describe, expect, it } from "vitest";
import { linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { init } from "@embedpdf/pdfium";
import { PdfiumEngine, type PdfiumModule } from "../../src/edit/worker/pdfiumDoc";
import { EditController, type EditHost } from "../../src/edit/EditController";
import type { EditClient } from "../../src/edit/rpc";
import type { ProbeResult } from "../../src/edit/protocol";
import { evaluateEntry } from "../../src/edit/entryRules";
import {
  SIGNATURE_GONE, SIGNATURE_LOST, afterCopyText, classifyProbe, classifySignals, copyConsequences, copyName, entryNotice,
  hasByteRangeName, isCopyOnly, mayBeProtected, startsWith, type DocSignals, type OutputFacts,
} from "../../src/edit/docPolicy";
import { isSameFile } from "../../electron/files";
import { validateSaveRequest } from "../../electron/validate";
import { childSigned, seedValue } from "../sigFixtures";

const base: ProbeResult = { pages: 1, signatures: 0, encrypted: false, secRev: 0, userPerm: 0xffffffff, ownerUnlocked: false, tagged: false, formType: 0 };
const none: DocSignals = { encrypted: false, passwordRequired: false, xfa: false, sigFlag: false, form: false, byteRange: false };
const facts: OutputFacts = { changed: true, incremental: true, passwordRequired: false, encrypted: false };
const fixture = (n: string) => new Uint8Array(readFileSync(fileURLToPath(new URL("../fixtures/" + n, import.meta.url))));

const cases: [string, Partial<ProbeResult>, object][] = [
  ["signeret", { signatures: 1 }, { signed: true }],
  ["XFA 2", { formType: 2 }, { xfa: true }],
  ["XFA 3", { formType: 3 }, { xfa: true }],
  ["begrænset", { encrypted: true, userPerm: 0xfffffff4 }, { encrypted: true, restricted: true, annotRestricted: false }],
  ["uden annoteringsret", { encrypted: true, userPerm: 0xffffffd4 }, { restricted: true, annotRestricted: true }],
  ["krypteret", { encrypted: true }, { encrypted: true, restricted: false }],
  ["ejer låst op", { encrypted: true, userPerm: 0xfffffff4, ownerUnlocked: true }, { encrypted: true, restricted: false }],
  ["alt på én gang", { signatures: 2, formType: 3, encrypted: true }, { signed: true, xfa: true, encrypted: true }],
];

describe("D17: klassifikation", () => {
  it.each(cases)("%s giver kun ny fil", (_n, p, want) => {
    const probe = { ...base, ...p };
    expect(evaluateEntry(probe).allow).toBe(false);
    const c = classifyProbe(probe, false);
    expect(c).toMatchObject(want);
    expect(isCopyOnly(c)).toBe(true);
    expect(entryNotice(c!)).toMatch(/saved as a new file/);
  });
  it("almindelige og taggede PDF'er er uændrede", () => {
    expect(classifyProbe(base, false)).toBeNull();
    expect(classifyProbe({ ...base, tagged: true, formType: 1 }, false)).toBeNull();
    expect(mayBeProtected(none)).toBe(false);
    expect(isCopyOnly(classifySignals({ ...none, form: true }))).toBe(false);
  });
  it("uden motor tæller ethvert tegn på beskyttelse", () => {
    expect(classifySignals({ ...none, byteRange: true }).signed).toBe(true);
    expect(isCopyOnly(classifySignals({ ...none, passwordRequired: true }))).toBe(true);
  });
});

describe("D17: beskeder", () => {
  const signed = classifyProbe({ ...base, signatures: 1 }, false)!;
  const locked = classifyProbe({ ...base, encrypted: true }, true)!;
  const owner = classifyProbe({ ...base, encrypted: true, userPerm: 0xffffffd4 }, false)!;
  it("signatur", () => {
    expect(copyConsequences(signed, facts)).toEqual([SIGNATURE_LOST]);
    expect(copyConsequences(signed, { ...facts, incremental: false })).toEqual([SIGNATURE_GONE]);
    expect(afterCopyText(signed, facts)).toMatch(/not valid/);
    expect(afterCopyText(signed, { ...facts, changed: false })).toBeNull();
  });
  it("beskyttelse følger det målte resultat", () => {
    const kept = { ...facts, passwordRequired: true, encrypted: true };
    expect(copyConsequences(locked, kept)[0]).toMatch(/still be password-protected/);
    expect(copyConsequences(locked, facts)[0]).toMatch(/NOT be password-protected/);
    expect(afterCopyText(locked, kept)).toBe("The written file is still password-protected with the same password.");
    expect(afterCopyText(locked, facts)).toBe("Note: the written file is not password-protected.");
    expect(copyConsequences(owner, { ...facts, encrypted: true })).toHaveLength(2);
    expect(afterCopyText(owner, facts)).toMatch(/not protected/);
  });
  it("hjælpere", () => {
    expect(copyName("A.PDF")).toBe("A (annotated).pdf");
    expect(startsWith(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2]))).toBe(true);
    expect(startsWith(new Uint8Array([1, 9, 3]), new Uint8Array([1, 2]))).toBe(false);
    expect(startsWith(new Uint8Array([1]), new Uint8Array([1, 2]))).toBe(false);
    const big = new Uint8Array(103).fill(7);
    expect(startsWith(big, big.slice(0, 101))).toBe(true);
    expect(startsWith(big, big.slice(0, 101).fill(8, 50, 51))).toBe(false);
    expect(startsWith(big, big.slice(0, 101).fill(8, 100))).toBe(false);
    expect(hasByteRangeName(childSigned())).toBe(true);
    expect(hasByteRangeName(seedValue())).toBe(false);
  });
});

function setup(probe: ProbeResult | Error, signals: DocSignals | Error = none) {
  const calls: string[] = [];
  const client = {
    isDead: false,
    init: async () => undefined,
    probe: async () => { calls.push("probe"); if (probe instanceof Error) throw probe; return probe; },
    open: async () => { calls.push("open"); return "s1"; },
    close: async () => undefined,
    rewrite: async () => { calls.push("rewrite"); return new Uint8Array([0]); },
    dispose: () => undefined,
  };
  const bytes = new Uint8Array([37, 80, 68, 70]);
  const host: EditHost = {
    getBaselineBytes: async () => bytes, loadedBytes: async () => bytes, docSignals: async () => { if (signals instanceof Error) throw signals; return signals; },
    password: () => undefined, pageCount: () => 1, getPageView: () => null,
    reload: async () => { calls.push("reload"); }, contentVersion: () => 0,
    setAnnotationEditing: async (on) => { calls.push("annot:" + String(on)); }, settleAnnotations: async () => undefined,
    hasPendingAnnotations: () => true, getAnnotationRects: async () => [], onPageRendered: () => () => undefined,
    markContentDirty: () => { calls.push("dirty"); }, toast: () => undefined, setStatus: () => undefined,
  };
  return { calls, bytes, ctl: new EditController(host, () => client as unknown as EditClient) };
}

describe("D17: EditController", () => {
  it("indholdet kan ikke ændres, og filen skrives ikke om", async () => {
    const { ctl, calls, bytes } = setup({ ...base, signatures: 1 });
    expect((await ctl.enter()).ok).toBe(true);
    await ctl.resumeFromAnnotations();
    ctl.setInsertMode("addText");
    expect(ctl.state()).toMatchObject({ active: true, paused: true, insertMode: "select" });
    expect(await ctl.selectAt(1, 1, 1)).toBeNull();
    expect(await ctl.addText(1, 1, 1, "x")).toBeNull();
    expect(await ctl.pasteAtPage(1)).toBeNull();
    expect(await ctl.prepareSave(bytes)).toBe(bytes);
    await ctl.exit();
    expect(ctl.state()).toMatchObject({ active: false, paused: false, annotOnly: null });
    expect(await ctl.copyPolicy()).toMatchObject({ signed: true });
    calls.length = 0;
    await ctl.enter();
    expect(calls).toEqual(["annot:true"]);
    await ctl.closeDocument();
    expect(ctl.needsCopyCheck()).toBe(true);
  });
  it("almindelige dokumenter undersøges ikke ved gemning", async () => {
    const { ctl, calls } = setup(base);
    expect(ctl.needsCopyCheck()).toBe(true);
    expect(await ctl.copyPolicy()).toBeNull();
    expect(ctl.needsCopyCheck()).toBe(false);
    expect(calls).toEqual([]);
  });
  it("formular med tomt signaturfelt gemmes som før", async () => {
    const { ctl } = setup({ ...base, formType: 1 }, { ...none, sigFlag: true });
    expect(await ctl.copyPolicy()).toBeNull();
  });
  it("kan dokumentet slet ikke undersøges, afbrydes gemningen", async () => {
    const { ctl } = setup(base, new Error("x"));
    await expect(ctl.copyPolicy()).rejects.toThrow();
  });
  it("et midlertidigt motorudfald låses ikke fast", async () => {
    const { ctl } = setup(new Error("x"), { ...none, form: true });
    await ctl.enter();
    await ctl.exit();
    expect(ctl.needsCopyCheck()).toBe(true);
  });
  it("fejler undersøgelsen, beskyttes en mulig signatur", async () => {
    const { ctl } = setup(new Error("x"), { ...none, byteRange: true });
    expect(await ctl.copyPolicy()).toMatchObject({ signed: true, unknown: true });
    expect((await ctl.enter()).ok).toBe(true);
    expect(ctl.state().annotOnly?.signed).toBe(true);
  });
});

describe("D17: PDFium", () => {
  const require = createRequire(import.meta.url);
  let eng: Promise<PdfiumEngine> | null = null;
  const engine = () => (eng ??= init({ wasmBinary: readFileSync(require.resolve("@embedpdf/pdfium/pdfium.wasm")) } as never).then((m) => new PdfiumEngine(m as unknown as PdfiumModule)));
  it("klassificerer de krypterede testfiler", async () => {
    const e = await engine();
    expect(classifyProbe(e.probe(fixture("v127/krypteret-aes256.pdf"), "folio-test"), true)).toMatchObject({ encrypted: true, passwordRequired: true, signed: false });
    expect(classifyProbe(e.probe(fixture("v127/krypteret-begraenset.pdf")), false)).toMatchObject({ restricted: true, annotRestricted: true });
    expect(classifyProbe(e.probe(fixture("v127/krypteret-signeret.pdf"), "folio-test"), true)).toMatchObject({ signed: true, encrypted: true });
  });
  it.skipIf(spawnSync("qpdf", ["--version"]).status !== 0)("finder en signatur på et underfelt i en krypteret fil", async () => {
    const d = mkdtempSync(join(tmpdir(), "bj-d17-"));
    try {
      writeFileSync(join(d, "a.pdf"), childSigned());
      spawnSync("qpdf", ["--encrypt", "u", "o", "256", "--", join(d, "a.pdf"), join(d, "b.pdf")]);
      expect((await engine()).probe(new Uint8Array(readFileSync(join(d, "b.pdf"))), "u").signatures).toBeGreaterThan(0);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});

describe("D17: værn om originalen", () => {
  it("genkender samme fil gennem links", async () => {
    const d = mkdtempSync(join(tmpdir(), "bj-d17-"));
    try {
      const a = join(d, "a.pdf");
      writeFileSync(a, "x");
      writeFileSync(join(d, "b.pdf"), "x");
      linkSync(a, join(d, "hard.pdf"));
      symlinkSync(a, join(d, "soft.pdf"));
      expect(await isSameFile(a, a)).toBe(true);
      expect(await isSameFile(join(d, "hard.pdf"), a)).toBe(true);
      expect(await isSameFile(join(d, "soft.pdf"), a)).toBe(true);
      expect(await isSameFile(join(d, "A.pdf"), a, "win32")).toBe(true);
      expect(await isSameFile(join(d, "b.pdf"), a)).toBe(false);
      expect(await isSameFile(join(d, "ny.pdf"), a)).toBe(false);
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
  it("protectPath bevares i valideringen", () => {
    const bytes = new TextEncoder().encode("%PDF-1.7 test");
    const r = { path: "/tmp/b.pdf", bytes, mode: "saveAs", protectPath: "/tmp/a.pdf" };
    expect(validateSaveRequest(r, "linux")?.protectPath).toBe("/tmp/a.pdf");
    expect(validateSaveRequest({ ...r, protectPath: 5 }, "linux")).toBeNull();
    expect(validateSaveRequest({ ...r, mode: "save" }, "linux")).toBeNull();
  });
});
