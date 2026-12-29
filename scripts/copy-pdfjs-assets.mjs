// Copies the pdf.js runtime assets (CMaps, standard fonts, wasm decoders, ICC profiles)
// into public/pdfjs so they are served locally from the app origin.
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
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

// v1.27 (D29): ikonerne til noter og vedhæftninger hentes af pdf.js under kørslen. De øvrige billeder i
// web/images bruges kun gennem pdf_viewer.css, og dem tager Vite med.
const images = path.join(source, "web", "images");
const icons = path.join(target, "images");
rmSync(icons, { recursive: true, force: true });
mkdirSync(icons, { recursive: true });
for (const f of readdirSync(images).filter((n) => /^annotation-.*\.svg$/.test(n))) copyFileSync(path.join(images, f), path.join(icons, f));
console.log("Copied pdfjs-dist/web/images/annotation-*.svg -> public/pdfjs/images");

// v1.13 (RED-107): pdfium.wasm kopieres ikke længere hertil; Vite udsender den én gang som asset (EditController).
