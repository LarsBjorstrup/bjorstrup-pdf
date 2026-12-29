// v1.26 (D22, RED-108): laver THIRD-PARTY-NOTICES.md ud fra de faktiske licenstekster i afhængighederne.
// Tekster, som npm-pakkerne ikke selv leverer (dele inde i pdfium.wasm m.m.), ligger uændret i licenses/.
// Brug: node scripts/make-notices.mjs [--check]
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nm = path.join(root, "node_modules");
const OUT = path.join(root, "THIRD-PARTY-NOTICES.md");

const text = (file) => readFileSync(file, "utf8").replace(/\r\n/g, "\n").trim();
const pkg = (dir) => JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));

function findPkg(name, from) {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const cand = path.join(dir, "node_modules", name);
    if (existsSync(path.join(cand, "package.json"))) return cand;
    if (path.dirname(dir) === dir) throw new Error("make-notices: fandt ikke " + name);
  }
}

function copyrightOf(body) {
  const lines = body.split("\n")
    .map((l) => l.replace(/^[\s/*%#-]+/, "").replace(/<br>\s*$/, "").trim())
    .filter((l) => /^(portions of this software are )?(this software is )?copyright\s*(\(c\)|©|\d)/i.test(l) || /^copyright\s*\(c\)/i.test(l) || /^Copyright JS Foundation/.test(l));
  return [...new Set(lines)].slice(0, 3).join("; ");
}

const MIT_BODY = text(path.join(nm, "react", "LICENSE")).split("\n").slice(4).join("\n").trim();
if (!MIT_BODY.startsWith("Permission is hereby granted")) throw new Error("make-notices: uventet MIT-tekst");

const groups = [];
let current;
const group = (title, intro) => { current = { title, intro, items: [] }; groups.push(current); };
function add(name, license, body, copyright, note) {
  if (/AGPL|Affero/i.test(license)) throw new Error("make-notices: AGPL er ikke tilladt: " + name);
  const c = copyright || copyrightOf(body);
  if (!c) throw new Error("make-notices: mangler ophavsret for " + name);
  current.items.push({ name, license, body, copyright: c, note });
}
function addPkg(dir, extra = {}) {
  const p = pkg(dir);
  // Sorteret, så valget er ens på alle filsystemer (LICENSE før LICENSE.pdfium).
  const file = readdirSync(dir).sort().find((f) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(f));
  const name = p.name + " " + p.version;
  if (file) {
    const body = text(path.join(dir, file));
    const author = typeof p.author === "string" ? p.author.replace(/\s*[<(].*$/, "") : p.author?.name;
    const fallback = (author ? author + " (author declared in package.json; no copyright line in the license file)" : "The " + p.name + " contributors (no copyright line in the license file)");
    return add(name, p.license, body, extra.copyright || (p.name === "argparse" ? "Copyright (c) 2001-2020 Python Software Foundation; Copyright (c) 1991-1995 Stichting Mathematisch Centrum Amsterdam" : copyrightOf(body)) || fallback, extra.note);
  }
  if (p.name === "lazy-val" && p.license === "MIT") {
    const c = "Copyright (c) " + p.author;
    return add(name, "MIT", "MIT License\n\n" + c + "\n\n" + MIT_BODY, c,
      "The package declares the MIT license and author " + p.author + " in its package.json but ships no license file. The standard MIT license text is reproduced below.");
  }
  throw new Error("make-notices: ingen licensfil for " + name);
}

const pdfiumDir = findPkg("@embedpdf/pdfium", root);
const pdfjsDir = findPkg("pdfjs-dist", root);

group("PDF engine");
addPkg(pdfiumDir);
add("PDFium", "BSD-3-Clause and Apache-2.0", text(path.join(pdfiumDir, "LICENSE.pdfium")));

const W = (f) => text(path.join(root, "licenses", "pdfium", f));
group("Components inside pdfium.wasm",
  "The @embedpdf/pdfium package does not ship these texts. They are taken unchanged from the sources used to build pdfium.wasm (embedpdf/pdfium commit 73a041a5c1aaffa09ebb64f1981ff501cb91a41c, its pinned dependencies, and Emscripten 3.1.70).");
add("Abseil", "Apache-2.0", W("abseil.txt"), "Copyright 2017 The Abseil Authors.");
add("Anti-Grain Geometry 2.3", "AGG 2.3 license", W("agg.txt"));
add("fast_float", "MIT", W("fast_float.txt"));
add("FreeType", "FTL", W("freetype.txt"), "Copyright (C) 1996-2025 by David Turner, Robert Wilhelm, and Werner Lemberg.",
  "Portions of this software are copyright (C) 1996-2025 The FreeType Project (www.freetype.org). All rights reserved.");
add("ICU", "Unicode-3.0", W("icu.txt"));
add("Little CMS", "MIT", W("lcms.txt"));
add("libjpeg-turbo", "IJG and BSD-3-Clause", W("libjpeg-turbo.md") + "\n\n--- README.ijg ---\n\n" + W("libjpeg-ijg.txt"),
  "Copyright (C)2009-2024 D. R. Commander; copyright (C) 1991-2020, Thomas G. Lane, Guido Vollbeding",
  "This software is based in part on the work of the Independent JPEG Group.");
add("libpng", "libpng-2.0", W("libpng.txt"));
add("OpenJPEG (PDFium)", "BSD-2-Clause", W("openjpeg.txt"));
add("zlib", "Zlib", W("zlib.txt"));
add("Emscripten runtime", "MIT or NCSA", W("emscripten.txt"));
add("musl libc", "MIT", W("musl.txt"));
add("LLVM libc++", "Apache-2.0 WITH LLVM-exception", W("libcxx.txt"), "Copyright (c) The LLVM Project contributors");
add("LLVM libc++abi", "Apache-2.0 WITH LLVM-exception", W("libcxxabi.txt"), "Copyright (c) The LLVM Project contributors");
add("LLVM compiler-rt", "Apache-2.0 WITH LLVM-exception", W("compiler-rt.txt"), "Copyright (c) The LLVM Project contributors");

group("PDF viewer");
addPkg(pdfjsDir, { copyright: "Copyright 2024 Mozilla Foundation", note: "Bjorstrup-PDF applies small modifications to pdf.js for pen strokes." });
const J = (f) => text(path.join(pdfjsDir, f));
const V = (f) => text(path.join(root, "licenses", "pdfjs", f));
const known = {
  "cmaps/LICENSE": ["Adobe CMap resources", "BSD-3-Clause", "Copyright 1990-2009 Adobe Systems Incorporated."],
  "iccs/LICENSE": ["ICC profile CGATS001Compat-v2-micro", "CC0-1.0", "No copyright asserted (CC0 1.0 public domain dedication)"],
  "standard_fonts/LICENSE_FOXIT": ["Foxit standard fonts", "BSD-3-Clause"],
  "standard_fonts/LICENSE_LIBERATION": ["Liberation Sans fonts", "GPL-2.0 with font exceptions", "Copyright © 2007-2011 Red Hat, Inc. All rights reserved.",
    "The font files are distributed unmodified as part of pdfjs-dist. Source: https://github.com/mozilla/pdf.js/tree/master/external/standard_fonts and https://github.com/liberationfonts/liberation-1.7-fonts"],
  "wasm/LICENSE_JBIG2": ["JBIG2 decoder", "BSD-3-Clause"],
  "wasm/LICENSE_PDFJS_JBIG2": ["PDF.js JBIG2 wrapper", "Apache-2.0"],
  "wasm/LICENSE_OPENJPEG": ["OpenJPEG (PDF.js)", "BSD-2-Clause"],
  "wasm/LICENSE_PDFJS_OPENJPEG": ["PDF.js OpenJPEG wrapper", "BSD-2-Clause"],
  "wasm/LICENSE_QCMS": ["qcms", "MIT"],
  "wasm/LICENSE_PDFJS_QCMS": ["PDF.js qcms wrapper", "MIT", "Mozilla Foundation (no copyright line in the license file)"],
  "wasm/LICENSE_QUICKJS": ["QuickJS", "MIT"],
  "wasm/LICENSE_PDFJS_QUICKJS": ["PDF.js QuickJS wrapper", "MIT"],
};
for (const d of ["cmaps", "iccs", "standard_fonts", "wasm"]) {
  for (const f of readdirSync(path.join(pdfjsDir, d)).filter((f) => /^licen[cs]e/i.test(f)).sort()) {
    const k = known[d + "/" + f];
    if (!k) throw new Error("make-notices: ukendt licensfil i pdfjs-dist: " + d + "/" + f);
    add(k[0], k[1], J(d + "/" + f), k[2], k[3]);
  }
}
add("Brotli decoder (bundled in PDF.js)", "MIT", V("brotli.txt"));
add("@fluent/bundle and @fluent/dom (bundled in PDF.js)", "Apache-2.0", V("fluent.txt"), "Mozilla (no copyright line in the license file)");
add("cached-iterable (bundled in PDF.js)", "Apache-2.0", V("fluent.txt"), "Mozilla (author declared in package.json)",
  "The package declares Apache-2.0 but ships no license file. The Apache License 2.0 text is reproduced below.");

group("User interface");
for (const n of ["react", "react-dom", "scheduler"]) addPkg(findPkg(n, root));

group("Updater");
const seen = new Set();
const walk = (dir) => {
  if (seen.has(dir)) return;
  seen.add(dir);
  for (const dep of Object.keys(pkg(dir).dependencies ?? {})) walk(findPkg(dep, dir));
};
walk(findPkg("electron-updater", root));
for (const dir of [...seen].sort((a, b) => pkg(a).name.localeCompare(pkg(b).name, "en"))) addPkg(dir);

group("Runtime");
const el = findPkg("electron", root);
addPkg(el);
add("Chromium and its third-party components", "Various", "The full license texts are in LICENSES.chromium.html in the application folder.", "Copyright The Chromium Authors and contributors");

const all = groups.flatMap((g) => g.items);
for (const dep of Object.keys(pkg(root).dependencies ?? {})) {
  if (!all.some((i) => i.name.startsWith(dep + " "))) throw new Error("make-notices: afhængigheden " + dep + " mangler i oversigten");
}
let out = "# Third-party notices\n\nBjorstrup-PDF includes the following third-party software. License texts are reproduced in their original language.\n\n## Overview\n\n";
out += all.map((i) => "- " + i.name + " (" + i.license + ")").join("\n") + "\n";
for (const g of groups) {
  out += "\n\n# " + g.title + "\n";
  if (g.intro) out += "\n" + g.intro + "\n";
  for (const i of g.items) {
    out += "\n\n## " + i.name + "\n\nLicense: " + i.license + "\nCopyright: " + i.copyright + "\n";
    if (i.note) out += "\n" + i.note + "\n";
    out += "\n~~~~text\n" + i.body + "\n~~~~\n";
  }
}
if (process.argv.includes("--check")) {
  if (!existsSync(OUT) || readFileSync(OUT, "utf8").replace(/\r\n/g, "\n") !== out) {
    console.error("THIRD-PARTY-NOTICES.md er forældet. Kør: node scripts/make-notices.mjs");
    process.exit(1);
  }
  console.log("THIRD-PARTY-NOTICES.md er ajour (" + all.length + " komponenter).");
} else {
  writeFileSync(OUT, out);
  console.log("Skrev THIRD-PARTY-NOTICES.md (" + all.length + " komponenter).");
}
