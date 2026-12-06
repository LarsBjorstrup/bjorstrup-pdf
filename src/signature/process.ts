// DOM bridge between canvases/images and the pure signature image operations.
import { applyContrast, autoTrim, flipHorizontal, removeBackground, rotate90 } from "../lib/signatureImage";
import type { ImageLike } from "../lib/signatureImage";

export type QuarterTurn = 0 | 90 | 180 | 270;

export interface ProcessOptions {
  /** Separate ink from paper (imported images and photos). Drawn signatures already carry alpha. */
  removeBackground: boolean;
  /** 0..255 luminance; brighter pixels become transparent.<<<FILE src/signature/process.ts>>>
// DOM bridge between canvases/images and the pure signature image operations.
import { applyContrast, autoTrim, flipHorizontal, removeBackground, rotate90 } from "../lib/signatureImage";
import type { ImageLike } from "../lib/signatureImage";

export type QuarterTurn = 0 | 90 | 180 | 270;

export interface ProcessOptions {
  /** Separate ink from paper (imported images and photos). Drawn signatures already carry alpha. */
  removeBackground: boolean;
  /** 0..255 luminance; brighter pixels become transparent. */
  threshold: number;
  /** -100..100. */
  contrast: number;
  flip: boolean;
  rotate: QuarterTurn;
}

export interface ProcessedSignature {
  /** PNG with alpha channel. */
  dataUrl: string;
  width: number;
  height: number;
}

export const MAX_SOURCE_SIDE = 1600;
const MAX_IMPORT_BYTES = 25 * 1024 * 1024;
const ACCEPTED_TYPES: readonly string[] = ["image/png", "image/jpeg"];

function createCanvas(width: number, height: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas is unavailable.");
  return { canvas, ctx };
}

/** Draws any canvas source into ImageData, scaled down so the longest side is ≤ maxSide. */
export function imageToImageData(source: CanvasImageSource, width: number, height: number, maxSide = MAX_SOURCE_SIDE): ImageData {
  const scale = Math.min(1, maxSide / Math.max(1, width, height));
  const { ctx, canvas } = createCanvas(width * scale, height * scale);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

async function decodeBlob(blob: Blob): Promise<ImageData> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
  } catch {
    throw new Error("The image could not be read. Choose a valid PNG or JPEG file.");
  }
  try {
    return imageToImageData(bitmap, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}

/** Reads a local PNG/JPEG file (never uploaded). */
export async function loadImageFile(file: File): Promise<ImageData> {
  if (!ACCEPTED_TYPES.includes(file.type)) throw new Error("Choose a PNG or JPEG image.");
  if (file.size > MAX_IMPORT_BYTES) throw new Error("The image is larger than 25 MB.");
  return decodeBlob(file);
}

/** Decodes a base64 PNG/JPEG data URL without fetch (CSP-independent). */
export async function loadDataUrl(dataUrl: string): Promise<ImageData> {
  const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
  if (!match) throw new Error("Expected a PNG or JPEG data URL.");
  const binary = atob((match[2] ?? "").replace(/\s/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return decodeBlob(new Blob([bytes], { type: match[1] ?? "image/png" }));
}

export function imageLikeToDataUrl(img: ImageLike): string {
  const { canvas, ctx } = createCanvas(img.width, img.height);
  const out = ctx.createImageData(img.width, img.height);
  out.data.set(img.data);
  ctx.putImageData(out, 0, 0);
  return canvas.toDataURL("image/png");
}

/** Flip/rotate, separate ink from paper, trim margins. Returns null when no ink remains. */
export function processSignature(source: ImageLike, options: ProcessOptions): ProcessedSignature | null {
  let img: ImageLike = source;
  if (options.flip) img = flipHorizontal(img);
  for (let turned = 0; turned < options.rotate; turned += 90) img = rotate90(img);
  if (options.removeBackground) {
    img = removeBackground(applyContrast(img, options.contrast), { threshold: options.threshold, softness: 24 });
  }
  const trimmed = autoTrim(img, { alphaThreshold: 8, padding: 4 });
  if (!trimmed) return null;
  return { dataUrl: imageLikeToDataUrl(trimmed.image), width: trimmed.image.width, height: trimmed.image.height };
}
