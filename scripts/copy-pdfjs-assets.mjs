// Copies the pdf.js runtime assets (CMaps, standard fonts, wasm decoders, ICC profiles)
// into public/pdfjs so they are served locally from the app origin.
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "node_modules", "pdfjs-dist");
const target = path.join(root, "public", "pdfjs");

if (!existsSync(source)) {
  console.error("pdfjs-dist is not installed. Run npm install first.");
  process.exit(1);
}

mkdirSync(target, { recursive: true });
for (const dir of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
  const from = path.join(source, dir);
  const to = path.join(target, dir);
  if (!existsSync(from)) {
    console.warn(`pdfjs-dist has no ${dir}/ directory; skipping.`);
    continue;
  }
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true });
  console.log(`Copied pdfjs-dist/${dir} -> public/pdfjs/${dir}`);
}

// PDFium wasm for the content-editing worker, served locally from public/pdfium.
const pdfiumWasm = path.join(root, "node_modules", "@embedpdf", "pdfium", "dist", "pdfium.wasm");
const pdfiumTarget = path.join(root, "public", "pdfium");
if (!existsSync(pdfiumWasm)) {
  console.error("@embedpdf/pdfium is not installed (dist/pdfium.wasm missing). Run npm install first.");
  process.exit(1);
}
mkdirSync(pdfiumTarget, { recursive: true });
copyFileSync(pdfiumWasm, path.join(pdfiumTarget, "pdfium.wasm"));
console.log("Copied @embedpdf/pdfium/dist/pdfium.wasm -> public/pdfium/pdfium.wasm");
