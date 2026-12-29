// v1.23: små, faste rettelser i pdf.js til pennestreger (vektor-udseende og «antialiasing fra»).
// Køres efter npm install og før hvert byg. Idempotent; fejler højt, hvis pdf.js har ændret sig.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const build = path.join(root, "node_modules", "pdfjs-dist", "build");
const MARK = "/* bj-pen */";

/** [anchor, replacement]; hver anchor skal forekomme præcis `count` gange. */
const PATCHES = {
  "pdf.mjs": [
    // Editoren bærer pennedata med gennem fortryd/gentag, kopiering og gemning.
    [
      "      bitmapId: this.#bitmapId,\n      isSvg: this.#isSvg\n    });\n    this.addComment(serialized);",
      "      bitmapId: this.#bitmapId,\n      isSvg: this.#isSvg\n    });\n    if (this.bjInk) serialized.bjInk = this.bjInk; " + MARK + "\n    this.addComment(serialized);",
    ],
    [
      "    editor.#isSvg = isSvg;\n    const [parentWidth, parentHeight] = editor.pageDimensions;",
      "    if (data.bjInk) editor.bjInk = data.bjInk; " + MARK + "\n    editor.#isSvg = isSvg;\n    const [parentWidth, parentHeight] = editor.pageDimensions;",
    ],
    [
      "    const bitmap = this.#isSvg ? this.#bitmap : this.#scaleBitmap(scaledWidth, scaledHeight);\n    const ctx = canvas.getContext(\"2d\");",
      "    const bjHard = this.bjInk?.aa === false && this.#bitmap && this.#bitmap.width <= 4 * scaledWidth; " + MARK + "\n    const bitmap = this.#isSvg || bjHard ? this.#bitmap : this.#scaleBitmap(scaledWidth, scaledHeight);\n    const ctx = canvas.getContext(\"2d\");\n    if (bjHard) ctx.imageSmoothingEnabled = false;\n    canvas.style.imageRendering = bjHard ? \"pixelated\" : \"\";",
    ],
    // Gemte «hårde» billeder tegnes nærmeste-nabo (ingen forskalering, ingen udjævning).
    [
      "    const scaled = this._scaleImage(imgToPaint, getCurrentTransformInverse(ctx));\n    ctx.imageSmoothingEnabled = getImageSmoothingEnabled(getCurrentTransform(ctx), imgData.interpolate, this.pixelRatio);",
      "    const bjHard = imgData.interpolate === \"BjHard\" && Math.hypot(...getCurrentTransformInverse(ctx).slice(0, 2)) <= 4; " + MARK + "\n    const scaled = bjHard ? { img: imgToPaint, paintWidth: width, paintHeight: height, tmpCanvas: null } : this._scaleImage(imgToPaint, getCurrentTransformInverse(ctx));\n    ctx.imageSmoothingEnabled = !bjHard && getImageSmoothingEnabled(getCurrentTransform(ctx), imgData.interpolate, this.pixelRatio);",
    ],
  ],
  "pdf.worker.mjs": [
    [
      "    this.interpolate = dict.get(\"I\", \"Interpolate\");",
      "    this.interpolate = dict.get(\"BjHard\") === true ? \"BjHard\" : dict.get(\"I\", \"Interpolate\"); " + MARK,
    ],
    // Udjævnede pennestreger skrives som ægte vektorer i stedet for et billede.
    [
      "    if (annotation.isSignature) {\n      return this.#createNewAppearanceStreamForDrawing(annotation, xref);\n    }",
      "    if (annotation.bjInk?.aa) { " + MARK + `
      const { w, h, rgb, path } = annotation.bjInk;
      if (!(w > 0 && h > 0 && Number.isFinite(w + h)) || rgb?.length !== 3 || !rgb.every(c => Number.isInteger(c) && c >= 0 && c <= 255) || !/^[0-9.mlch \\n-]*$/.test(path)) {
        throw new Error("Invalid pen stroke data");
      }
      const content = \`q \${rgb.map(c => numberToString(c / 255)).join(" ")} rg\\n\${path}\\nf Q\`;
      const dict = new Dict(xref);
      dict.set("FormType", 1);
      dict.setIfName("Subtype", "Form");
      dict.setIfName("Type", "XObject");
      dict.set("BBox", [0, 0, w, h]);
      dict.set("Length", content.length);
      if (annotation.rotation) {
        dict.set("Matrix", getRotationMatrix(annotation.rotation, w, h));
      }
      return new StringStream(content, dict);
    }
    if (annotation.isSignature) {
      return this.#createNewAppearanceStreamForDrawing(annotation, xref);
    }`,
    ],
    // Gem.
    [
      "          const image = isOffscreenCanvasSupported ? await imagePromises?.get(annotation.bitmapId) : null;\n          if (image?.imageStream) {",
      "          const image = isOffscreenCanvasSupported && !annotation.bjInk?.aa ? await imagePromises?.get(annotation.bitmapId) : null; " + MARK + "\n          if (image?.imageStream) {\n            if (annotation.bjInk) image.imageStream = bjSolidImage(image.imageStream, annotation.bjInk.rgb, xref);",
    ],
    // Hårde streger gemmes som ensfarvet Flate-billede (+ pdf.js' alfamaske) i stedet for JPEG.
    [
      "class StampAnnotation extends MarkupAnnotation {",
      "function bjSolidImage(source, rgb, xref) { " + MARK + `
  const width = source.dict.get("Width");
  const height = source.dict.get("Height");
  const data = new Uint8Array(width * height * 3);
  for (let i = 0; i < data.length; i += 3) data.set(rgb, i);
  const dict = new Dict(xref);
  dict.setIfName("Type", "XObject");
  dict.setIfName("Subtype", "Image");
  dict.setIfName("ColorSpace", "DeviceRGB");
  dict.set("Width", width);
  dict.set("Height", height);
  dict.set("BitsPerComponent", 8);
  dict.set("BjHard", true);
  return new Stream(data, 0, data.length, dict);
}
class StampAnnotation extends MarkupAnnotation {`,
    ],
    // Udjævnede streger er vektorer: deres billede skal ikke JPEG-kodes.
    [
      "    for (const {\n      bitmapId,\n      bitmap\n    } of annotations) {\n      if (!bitmap) {",
      "    for (const {\n      bitmapId,\n      bitmap,\n      bjInk\n    } of annotations) {\n      if (!bitmap || bjInk?.aa) { " + MARK,
    ],
    // v1.27 (D17): XFA uden datasets fik gemning til at fejle. Rør kun XFA-data, når der er formulardata at skrive.
    [
      "      const xfa = acroForm instanceof Dict && acroForm.get(\"XFA\") || null;",
      "      const bjXfa = isPureXfa || changes.values().some(c => c.xfa); " + MARK + "\n      const xfa = bjXfa && acroForm instanceof Dict && acroForm.get(\"XFA\") || null;",
    ],
    // Udskrift via pdf.js.
    [
      "            const imageRef = imageRenderStream || new JpegStream(imageStream, imageStream.length);",
      "            const imageRef = imageRenderStream || new JpegStream(imageStream, imageStream.length);\n            if (annotation.bjInk && !annotation.bjInk.aa) imageRef.dict.set(\"BjHard\", true); " + MARK,
    ],
  ],
};

// Uden pdfjs-dist (fx npm ci --omit=dev) er der intet at rette.
if (!existsSync(build)) {
  console.log("patch-pdfjs: pdfjs-dist er ikke installeret; springer over.");
  process.exit(0);
}

for (const [file, patches] of Object.entries(PATCHES)) {
  const target = path.join(build, file);
  let text = readFileSync(target, "utf8");
  let changed = 0;
  for (const [anchor, replacement] of patches) {
    if (text.includes(replacement)) continue;
    const found = text.split(anchor).length - 1;
    if (found !== 1) throw new Error(`patch-pdfjs: ${file}: forventede 1 forekomst, fandt ${found}: ${anchor.slice(0, 80)} (geninstallér pdfjs-dist)`);
    text = text.replace(anchor, () => replacement);
    changed++;
  }
  if (changed) {
    writeFileSync(target, text);
    console.log(`patch-pdfjs: rettede ${file}`);
  }
}

// Appen indlæser en minificeret udgave af den rettede worker.
try {
  const { transformSync } = await import("esbuild");
  const worker = readFileSync(path.join(build, "pdf.worker.mjs"), "utf8");
  writeFileSync(path.join(build, "pdf.worker.bj.min.mjs"), transformSync(worker, { minify: true, format: "esm" }).code);
} catch (err) {
  if (err?.code !== "ERR_MODULE_NOT_FOUND") throw err;
  console.log("patch-pdfjs: esbuild er ikke installeret; workeren minificeres ikke.");
}
