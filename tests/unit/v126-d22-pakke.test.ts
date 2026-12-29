// v1.26 (D22, RED-108): licensmeddelelser, ingen kildekort og ingen personlige stier i pakken.
import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8").replace(/\r\n/g, "\n");
const notices = read("THIRD-PARTY-NOTICES.md");

async function bundle(testBuild: boolean): Promise<{ code: string; sourcemap: unknown }> {
  const mod = (await import(/* @vite-ignore */ new URL("../../scripts/build-electron.mjs", import.meta.url).href)) as { electronBuildOptions(o: { testBuild: boolean }): Record<string, unknown> };
  const opts = mod.electronBuildOptions({ testBuild });
  const r = await build({ ...opts, write: false, logLevel: "silent" });
  return { code: r.outputFiles.map((f) => f.text).join("\n"), sourcemap: opts.sourcemap };
}

describe("D22 THIRD-PARTY-NOTICES", () => {
  it("følger med pakkerne", () => {
    for (const y of ["electron-builder.yml", "electron-builder.test.yml"]) expect(read(y)).toMatch(/extraFiles:\s*\n\s*- from: THIRD-PARTY-NOTICES\.md\s*\n\s*to: THIRD-PARTY-NOTICES\.txt/);
  });
  it("er færdig og indeholder de faktiske licenstekster", () => {
    expect(notices).not.toMatch(/completed in L5/);
    const files = ["@embedpdf/pdfium/LICENSE", "@embedpdf/pdfium/LICENSE.pdfium", "pdfjs-dist/LICENSE", "react/LICENSE", "electron-updater/LICENSE", "electron/LICENSE"];
    for (const d of ["cmaps", "iccs", "standard_fonts", "wasm"]) for (const f of readdirSync(path.join(root, "node_modules/pdfjs-dist", d))) if (/^LICENSE/.test(f)) files.push("pdfjs-dist/" + d + "/" + f);
    for (const f of files) expect(notices.includes(read("node_modules/" + f).trim()), f).toBe(true);
  });
  it("nævner delene inde i pdfium.wasm og ingen AGPL", () => {
    for (const n of ["FreeType", "zlib", "libjpeg-turbo", "libpng", "ICU", "Abseil", "Little CMS", "OpenJPEG", "Anti-Grain Geometry", "fast_float", "Liberation Sans"]) expect(notices).toContain("\n## " + n);
    expect(notices).not.toMatch(/^License:.*AGPL/m);
  });
  it("er ajour med afhængighederne", () => {
    expect(existsSync(path.join(root, "scripts/make-notices.mjs"))).toBe(true);
    const r = spawnSync(process.execPath, ["scripts/make-notices.mjs", "--check"], { cwd: root, encoding: "utf8" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });
});

describe("pakkens indhold", () => {
  it("udelader .map-filer", async () => {
    expect(read("electron-builder.yml")).toContain('"!**/*.map"');
    expect((await bundle(false)).sourcemap).toBe(false);
  });
  it("produktet har ingen personlige stier, men testbygningen beholder sine", async () => {
    expect((await bundle(false)).code).not.toMatch(/GoogleDrev|Users\\+Lars|\/workspace\//);
    expect((await bundle(true)).code).toContain("GoogleDrev");
  });
});
