import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { buildSync } from "esbuild";
import path from "node:path";
import { inside, ModuleHostService, type HostDeps } from "../../electron/modules/host";
import { discoverModules, missingModuleMessage, openFilters, parseManifest, resolveOptions, validateModulePath } from "../../electron/modules/registry";
import { inspectWord } from "../../modules/word/src/inspect";
import { cleanRels, stripExternalLinks } from "../../modules/word/src/links";
import { childEnv } from "../../electron/modules/process";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { findSoffice, HARDENING, profileXml, sofficeArgs } from "../../modules/common/libreoffice";
import { pdfNameFor } from "../../src/shared/formats";
import catalog from "../../modules/catalog.json";
import { findLibreOffice, FORMAT_FIX, installModules, ROOT } from "../formatHelpers";

const tmp = mkdtempSync(path.join(os.tmpdir(), "bjfmt-"));
const PDF = readFileSync(path.join(ROOT, "tests/fixtures/small.pdf"));
const base = { apiVersion: 1, id: "fake", name: "Fake", version: "1", entry: "module.cjs", formats: [{ id: "f", label: "Fake files", extensions: ["fak"] }] };
let html = "";

function fake(dir: string, code: string, extra: object = {}): string {
  mkdirSync(path.join(dir, "fake"), { recursive: true });
  writeFileSync(path.join(dir, "fake/module.json"), JSON.stringify({ ...base, ...extra }));
  writeFileSync(path.join(dir, "fake/module.cjs"), `const fs=require("fs"),path=require("path");const PDF=Buffer.from("${PDF.toString("base64")}","base64");
const ok=(r)=>{const p=path.join(r.workDir,"o.pdf");fs.writeFileSync(p,PDF);return {pdfPath:p};};exports.convert=async(r,h)=>{${code}};`);
  return dir;
}
const host = (modulesDir: string, o: Partial<HostDeps> = {}) => new ModuleHostService({
  modulesDir, workRoot: path.join(tmp, "work"), catalog, installed: true, locale: "da-DK",
  worker: { script: readFileSync(path.join(tmp, "worker.cjs"), "utf8"), eval: true },
  renderHtml: async (h, p) => { html = readFileSync(h, "utf8"); writeFileSync(p, PDF); }, ...o,
});
const input = path.join(tmp, "in.fak");
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

beforeAll(() => {
  execFileSync(process.execPath, ["scripts/build-modules.mjs"], { cwd: ROOT });
  buildSync({ entryPoints: [path.join(ROOT, "electron/modules/worker.ts")], outfile: path.join(tmp, "worker.cjs"), bundle: true, platform: "node", format: "cjs" });
  writeFileSync(input, "data");
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("module registry", () => {
  it("validates manifests", () => {
    expect(parseManifest(base)).not.toBeNull();
    expect(parseManifest({ ...base, apiVersion: 2 })).toBeNull();
    expect(parseManifest({ ...base, entry: "../x.cjs" })).toBeNull();
    expect(parseManifest({ ...base, formats: [{ id: "f", label: "x", extensions: ["pdf"] }] })).toBeNull();
    for (const c of catalog) expect(parseManifest(JSON.parse(readFileSync(path.join(ROOT, "modules", c.id, "module.json"), "utf8")))).not.toBeNull();
  });
  it("validates paths", () => {
    expect(validateModulePath("C:\\a\\b.DOCX", "win32")).toBe("C:\\a\\b.DOCX");
    expect(validateModulePath("C:\\a\\b.pdf", "win32")).toBeNull();
    expect(validateModulePath("b.docx", "win32")).toBeNull();
    expect(validateModulePath("\\\\.\\C:\\b.docx", "win32")).toBeNull();
    expect(validateModulePath("/a/noext", "linux")).toBeNull();
    expect(pdfNameFor("Min.rapport.docx")).toBe("Min.rapport.pdf");
    expect(inside("/w/j", "/w/j/a.pdf")).toBe(true);
    expect(inside("/w/j", "/w/j/../a.pdf")).toBe(false);
  });
  it("skips broken modules and modules without their engine", async () => {
    const d = installModules(path.join(tmp, "m1"), ["text", "word"], null);
    mkdirSync(path.join(d, "junk"));
    writeFileSync(path.join(d, "junk/module.json"), "{");
    const mods = await discoverModules(d);
    expect(mods.map((m) => m.manifest.id)).toEqual(["text"]);
    expect(openFilters(mods)[0]).toEqual({ name: "All supported files", extensions: ["pdf", "txt"] });
    expect(openFilters([])).toEqual([{ name: "PDF documents", extensions: ["pdf"] }]);
    expect(resolveOptions(mods[0]!.manifest, { encoding: "evil", font: "sans", x: "y" })).toEqual({ encoding: "auto", font: "sans", orientation: "portrait" });
    expect(await discoverModules(path.join(tmp, "none"))).toEqual([]);
  });
  it("explains missing modules", () => {
    expect(missingModuleMessage("docx", catalog, true)).toContain("Run the Bjorstrup-PDF setup again");
    expect(missingModuleMessage("docx", catalog, false)).toContain("format-modules");
    expect(missingModuleMessage("xyz", catalog, true)).toBe("Files of type .xyz cannot be opened.");
  });
  it("generated catalog and installer list are current", () => {
    execFileSync(process.execPath, ["scripts/build-modules.mjs", "--check"], { cwd: ROOT });
  });
});

describe("conversion host", () => {
  it("returns a read-only PDF and cleans up", async () => {
    const r = await host(fake(path.join(tmp, "h1"), "return {...ok(r),notice:'hi'}")).convert(input);
    expect(r).toMatchObject({ ok: true, name: "in.pdf", readOnly: true, converted: { sourcePath: input, sourceName: "in.fak", notice: "hi" } });
    expect(readdirSync(path.join(tmp, "work"))).toEqual([]);
  });
  it("maps errors and rejects bad output", async () => {
    const run = (n: string, c: string) => host(fake(path.join(tmp, n), c)).convert(input);
    expect(await run("e1", "throw Object.assign(new Error('Nope'),{code:'protected'})")).toMatchObject({ ok: false, message: "Nope" });
    expect(await run("e2", "throw new Error('secret internals')")).toMatchObject({ ok: false, message: "This file could not be converted to PDF." });
    expect(await run("e3", "return {pdfPath:r.inputPath}")).toMatchObject({ ok: false });
    expect(await run("e4", "const p=path.join(r.workDir,'o.pdf');fs.writeFileSync(p,'garbage');return {pdfPath:p}")).toMatchObject({ ok: false });
    expect(await run("e5", "process.exit(3)")).toMatchObject({ ok: false });
    expect(await host(path.join(tmp, "e1")).convert(path.join(tmp, "gone.fak"))).toMatchObject({ error: "notfound" });
    expect(await host(fake(path.join(tmp, "e6"), "return ok(r)", { maxInputBytes: 2 })).convert(input)).toMatchObject({ ok: false });
  });
  it.skipIf(process.platform === "win32")("timeout and cancel kill the process tree", async () => {
    const pidFile = path.join(tmp, "pid");
    const d = fake(path.join(tmp, "t1"), `await h.run("/bin/sh",["-c","sleep 60 & echo $! > ${pidFile}; wait"]);return ok(r)`);
    const r = await host(d, { timeoutOverrideMs: 800 }).convert(input);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("too long") });
    await new Promise((s) => setTimeout(s, 200));
    expect(alive(Number(readFileSync(pidFile, "utf8")))).toBe(false);
    rmSync(pidFile);
    const h = host(d);
    const job = h.convert(input);
    while (!existsSync(pidFile)) await new Promise((s) => setTimeout(s, 50));
    await new Promise((s) => setTimeout(s, 100));
    h.cancel();
    expect(await job).toMatchObject({ error: "cancelled" });
    await new Promise((s) => setTimeout(s, 200));
    expect(alive(Number(readFileSync(pidFile, "utf8")))).toBe(false);
    expect(readdirSync(path.join(tmp, "work"))).toEqual([]);
  });
  it("ignores relative module folders and explains incompatible modules", async () => {
    const d = fake(path.join(tmp, "rel"), "return ok(r)");
    expect(await discoverModules(path.relative(process.cwd(), d))).toEqual([]);
    const r = await host(fake(path.join(tmp, "v2"), "return ok(r)", { apiVersion: 2 })).convert(input);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("does not match") });
    expect(childEnv({ HTTP_PROXY: "x", SAL_A: "1", KEEP: "k" }, { env: { http_proxy: "y" }, dropEnv: ["SAL_*"] })).toEqual({ KEEP: "k", http_proxy: "y" });
  });
  it("a hanging module is stopped", async () => {
    expect(await host(fake(path.join(tmp, "t2"), "for(;;){}"), { timeoutOverrideMs: 300 }).convert(input)).toMatchObject({ ok: false });
  });
});

describe("text module", () => {
  it("detects, overrides and shortens", async () => {
    const h = host(installModules(path.join(tmp, "tx"), ["text"]));
    const f = path.join(tmp, "a.txt");
    writeFileSync(f, Buffer.from("Blåbærgrød", "latin1"));
    const r = await h.convert(f);
    expect(html).toContain("Blåbærgrød");
    expect(r.ok && r.converted!.options[0]!.note).toContain("Windows-1252");
    await h.convert(f, { encoding: "utf-8" });
    expect(html).not.toContain("Blåbærgrød");
    writeFileSync(f, "linje med tekst\n".repeat(100000));
    const big = await h.convert(f);
    expect(big.ok && big.converted!.notice).toContain("very large");
    writeFileSync(f, "a".repeat(2000001));
    const one = await h.convert(f);
    expect(one.ok && one.converted!.notice).toContain("Only the first line is shown, shortened.");
    writeFileSync(f, "");
    expect(await h.convert(f)).toMatchObject({ ok: false, message: "This text file is empty." });
  });
});

describe("word module", () => {
  const kind = (n: string) => inspectWord(readFileSync(FORMAT_FIX(n)));
  it("inspects containers", () => {
    expect(kind("rapport.docx")).toBe("ooxml");
    expect(kind("word-sample.docx")).toBe("ooxml");
    expect(kind("rapport.doc")).toBe("binary");
    expect(kind("word-sample.doc")).toBe("binary");
    expect(kind("protected.doc")).toBe("encrypted");
    expect(kind("protected.docx")).toBe("encrypted");
    expect(inspectWord(readFileSync(FORMAT_FIX("rapport.docx")).subarray(0, 5000))).toBe("corrupt");
    expect(inspectWord(readFileSync(FORMAT_FIX("rapport.doc")).subarray(0, 700))).toBe("corrupt");
    expect(inspectWord(Buffer.from("<html>hi</html>"))).toBe("other");
    expect(inspectWord(Buffer.from("{\\rtf1 hi}"))).toBe("rtf");
    // ZIP64 end record: not mistaken for a damaged or too large file.
    expect(kind("zip64.docx")).toBe("ooxml");
    expect(stripExternalLinks(readFileSync(FORMAT_FIX("zip64.docx")))).not.toBeNull();
  });
  it("removes external links but keeps hyperlinks", () => {
    const T = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
    const xml = `<?xml version="1.0"?><Relationships><Relationship Id="r1" Type="${T}image" Target="file://host/a.png" TargetMode="&#69;xternal"/><Relationship Id="r2" Type="${T}hyperlink" Target="https://example.org" TargetMode="External"/><Relationship Id="r3" Type="${T}styles" Target="styles.xml"/></Relationships>`;
    const out = cleanRels(xml)!;
    expect(out).not.toContain("host");
    expect(out).toContain("https://example.org");
    expect(out).toContain("styles.xml");
    expect(cleanRels('<Relationships><Relationship Id="r3" Target="a.xml"/></Relationships>')).toBeNull();
    expect(() => cleanRels("<!DOCTYPE x>")).toThrow();
    const plain = readFileSync(FORMAT_FIX("rapport.docx"));
    expect(stripExternalLinks(plain)).not.toBeNull();
    // Minimal one-entry archive.
    const name = Buffer.from("word/_rels/document.xml.rels");
    const data = deflateRawSync(xml);
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(xml.length, 22); lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(xml.length, 24); ch.writeUInt16LE(name.length, 28);
    const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 10); end.writeUInt32LE(30 + name.length + data.length, 16);
    const z = stripExternalLinks(Buffer.concat([lh, name, data, ch, name, end]))!;
    const body = inflateRawSync(z.subarray(30 + name.length, 30 + name.length + z.readUInt32LE(18))).toString();
    expect(body).toContain("removed-external-link");
  });
  it("hardens LibreOffice", () => {
    const x = profileXml();
    expect(x).toContain('oor:name="DisableMacrosExecution" oor:op="fuse"><value>true');
    expect(x).toContain('oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true');
    expect(HARDENING).toContainEqual(["/org.openoffice.Office.Writer/Content/Update", "Link", "0"]);
    const a = sofficeArgs(path.join(tmp, "Søren p"), tmp, "i.docx", "MS Word 2007 XML");
    expect(a[0]).toMatch(/^-env:UserInstallation=file:\/\/\/.*S%C3%B8ren%20p$/);
    expect(a).toContain("--infilter=MS Word 2007 XML");
    expect(findSoffice(tmp)).toBeNull();
  });
  it.skipIf(!findLibreOffice())("converts real documents and leaves originals alone", async () => {
    const h = host(installModules(path.join(tmp, "wd"), ["word"]));
    for (const n of ["rapport.docx", "rapport.doc", "word-sample.docx", "word-sample.doc"]) {
      const f = path.join(tmp, "Søren & co " + n);
      copyFileSync(FORMAT_FIX(n), f);
      const r = await h.convert(f);
      expect(r.ok, n).toBe(true);
      expect(readFileSync(f).equals(readFileSync(FORMAT_FIX(n)))).toBe(true);
    }
    expect(await h.convert(FORMAT_FIX("protected.docx"))).toMatchObject({ ok: false, message: expect.stringContaining("password-protected") });
    expect(readdirSync(path.join(tmp, "work"))).toEqual([]);
  }, 90000);
});
