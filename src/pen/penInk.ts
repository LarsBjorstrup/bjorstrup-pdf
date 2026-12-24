// v1.23: fra pennestreg til det, der gemmes: et billede (visning) + data til PDF'en (vektor eller hårde pixels).
import { fillOutlineSoft, hexToRgb, outlineToPdfPath, rasterizeHard } from "./render";
import { outlineBounds, transformOutline, type Outline } from "./strokeGeometry";

/** Følger stemplet i pdf.js (se scripts/patch-pdfjs.mjs). */
export interface PenInk {
  aa: boolean;
  /** Billedets mål i pixels (= formularens BBox). */
  w: number;
  h: number;
  rgb: [number, number, number];
  /** PDF-operatorer i billedets koordinater, y opad. Tom for hårde streger (billedet gemmes, i ren farve). */
  path: string;
}

/** Pixels pr. pt i det gemte billede. */
export const INK_PIXELS_PER_PT = 4;
const MAX_INK_PIXELS = 4_000_000;
const PAD_PT = 1;

export function isPenInk(v: unknown): v is PenInk {
  const o = v as Partial<PenInk> | null | undefined;
  const size = (n: unknown): boolean => typeof n === "number" && Number.isFinite(n) && n > 0;
  return !!o && typeof o.aa === "boolean" && size(o.w) && size(o.h) && typeof o.path === "string" && Array.isArray(o.rgb) && o.rgb.length === 3
    && o.rgb.every((c) => Number.isInteger(c) && c >= 0 && c <= 255);
}

export function makeInk(outline: Outline, width: number, height: number, color: string, antialias: boolean): PenInk {
  return { aa: antialias, w: width, h: height, rgb: hexToRgb(color), path: antialias ? outlineToPdfPath(outline, height) : "" };
}

/** Tegner omridset (i billedets pixels) på et tomt lærred. */
export function renderInkCanvas(outline: Outline, width: number, height: number, color: string, antialias: boolean): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: !antialias });
  if (!ctx) throw new Error("Canvas is unavailable.");
  if (antialias) fillOutlineSoft(ctx, outline, color);
  else {
    const image = ctx.createImageData(width, height);
    rasterizeHard(image.data, width, height, outline, hexToRgb(color));
    ctx.putImageData(image, 0, 0);
  }
  return canvas;
}

export interface PageStroke {
  /** Billedets placering på siden, i pt i visningens retning. */
  box: { x: number; y: number; width: number; height: number };
  dataUrl: string;
  ink: PenInk;
}

/** Omridset er i pt i visningens koordinater; siden er page.width × page.height pt, og billedet klippes til den. */
export function strokeToStamp(outline: Outline, color: string, antialias: boolean, page?: { width: number; height: number }): PageStroke | null {
  const bounds = outlineBounds(outline);
  if (!bounds) return null;
  const x = Math.max(0, bounds.x - PAD_PT);
  const y = Math.max(0, bounds.y - PAD_PT);
  const rawW = Math.min(page?.width ?? Infinity, bounds.x + bounds.w + PAD_PT) - x;
  const rawH = Math.min(page?.height ?? Infinity, bounds.y + bounds.h + PAD_PT) - y;
  if (!(rawW > 0 && rawH > 0)) return null;
  const scale = Math.min(INK_PIXELS_PER_PT, Math.sqrt(MAX_INK_PIXELS / (rawW * rawH)));
  const width = Math.max(1, Math.ceil(rawW * scale));
  const height = Math.max(1, Math.ceil(rawH * scale));
  const local = transformOutline(outline, scale, -x * scale, -y * scale);
  return {
    box: { x, y, width: width / scale, height: height / scale },
    dataUrl: renderInkCanvas(local, width, height, color, antialias).toDataURL("image/png"),
    ink: makeInk(local, width, height, color, antialias),
  };
}
