// v1.27 (D29): alle ressourcer, pdf.js kan bede om under kørslen, følger med appen.
import { describe, expect, it } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ANNOTATION_ICONS, annotationIconSrc, PDF_IMAGES_PATH } from "../../src/viewer/annotationIcons";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (f: string) => readFileSync(path.join(root, f), "utf8");
const lib = "node_modules/pdfjs-dist/";
const viewer = read("src/viewer/ViewerController.ts");

describe("D29: pdf.js' ressourcer", () => {
  it("alle ressourceadresser i getDocument er sat og kopieres", () => {
    const opts = [...read(lib + "build/pdf.mjs").matchAll(/getFactoryUrlProp\(src\.(\w+)\)/g)].map((m) => m[1]!);
    expect(opts.length).toBeGreaterThanOrEqual(4);
    const copy = read("scripts/copy-pdfjs-assets.mjs");
    for (const o of opts) {
      const dir = new RegExp(o + ': "\\./pdfjs/(\\w+)/"').exec(viewer)?.[1];
      expect(dir, o).toBeTruthy();
      expect(copy).toContain('"' + dir + '"');
    }
  });
  it("filerne, pdf.js nævner ved navn, findes", () => {
    const worker = read(lib + "build/pdf.worker.mjs");
    const names = new Set([...worker.matchAll(/["}]([\w-]+\.(?:wasm|pfb|ttf|icc)|[\w-]+_nowasm_fallback\.js)"?`?/g)].map((m) => m[1]!));
    expect(names.size).toBeGreaterThan(15);
    const have = new Set(["wasm", "standard_fonts", "iccs"].flatMap((d) => readdirSync(path.join(root, lib, d))));
    expect([...names].filter((n) => !have.has(n))).toEqual([]);
  });
  it("ikonerne kopieres og bruges af visningen", () => {
    const icons = readdirSync(path.join(root, lib, "web/images")).filter((f) => f.startsWith("annotation-")).map((f) => f.slice(11, -4));
    expect([...ANNOTATION_ICONS].sort()).toEqual(icons.sort());
    expect(read("scripts/copy-pdfjs-assets.mjs")).toContain('"web", "images"');
    expect(viewer).toContain("imageResourcesPath: PDF_IMAGES_PATH");
    // Nye steder, hvor pdf.js selv henter et billede, skal opdages.
    expect(read(lib + "build/pdf.mjs").match(/\.src = [^;]*imageResourcesPath[^;]*/g)).toHaveLength(2);
  });
  it("billeder i pdf.js' stilark findes", () => {
    const urls = [...read(lib + "web/pdf_viewer.css").matchAll(/url\(["']?(images\/[^"')]+)/g)].map((m) => m[1]!);
    expect(urls.length).toBeGreaterThan(10);
    expect(urls.filter((u) => !existsSync(path.join(root, lib, "web", u)))).toEqual([]);
  });
  it("ukendte ikonnavne får standardikonet", () => {
    expect(annotationIconSrc(PDF_IMAGES_PATH + "annotation-key.svg")).toBe(PDF_IMAGES_PATH + "annotation-key.svg");
    expect(annotationIconSrc(PDF_IMAGES_PATH + "annotation-star.svg")).toBe(PDF_IMAGES_PATH + "annotation-note.svg");
  });
});
