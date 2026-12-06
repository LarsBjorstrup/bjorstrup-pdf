// Pure RGBA image operations for signature capture (unit-tested; DOM ImageData compatible).

export interface ImageLike {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export type Rgb = readonly [number, number, number];

export interface RemoveBackgroundOptions {
  /** 0..255: pixels at or above this luminance become transparent. */
  threshold: number;
  /** 0..64: width of the linear alpha ramp below the threshold. */
  softness: number;
  /** Ink color; "original" keeps the source color. Default #1a1a1a. */
  inkColor?: Rgb | "original";
}

export interface TrimBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TrimResult {
  image: ImageLike;
  box: TrimBox;
}

export const DEFAULT_INK: Rgb = [0x1a, 0x1a, 0x1a];

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

export function createImage(width: number, height: number): ImageLike {
  return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

function copyImage(img: ImageLike): ImageLike {
  return { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) };
}

function luminance(d: Uint8ClampedArray, i: number): number {
  return Math.round(0.299 * (d[i] ?? 0) + 0.587 * (d[i + 1] ?? 0) + 0.114 * (d[i + 2] ?? 0));
}

export function toGrayscale(img: ImageLike): ImageLike {
  const out = copyImage(img);
  const d = out.data;
  for (let i = 0; i < d.length; i += 4) {
    const l = luminance(d, i);
    d[i] = l;
    d[i + 1] = l;
    d[i + 2] = l;
  }
  return out;
}

/** contrast in -100..100 (0 = unchanged). */
export function applyContrast(img: ImageLike, contrast: number): ImageLike {
  const c = clamp(contrast, -100, 100) * 2.55;
  const factor = (259 * (c + 255)) / (255 * (259 - c));
  const out = copyImage(img);
  const d = out.data;
  for (let i = 0; i < d.length; i += 4) {
    for (let k = 0; k < 3; k += 1) d[i + k] = factor * ((d[i + k] ?? 0) - 128) + 128;
  }
  return out;
}

/** Alpha from darkness: ink opaque, paper transparent. */
export function removeBackground(img: ImageLike, options: RemoveBackgroundOptions): ImageLike {
  const threshold = clamp(options.threshold, 0, 255);
  const softness = clamp(options.softness, 0, 64);
  const ink = options.inkColor ?? DEFAULT_INK;
  const out = copyImage(img);
  const d = out.data;
  for (let i = 0; i < d.length; i += 4) {
    const l = luminance(d, i);
    let alpha: number;
    if (l >= threshold) alpha = 0;
    else if (l <= threshold - softness) alpha = 255;
    else alpha = (255 * (threshold - l)) / softness;
    d[i + 3] = alpha * ((d[i + 3] ?? 255) / 255);
    if (ink !== "original") {
      d[i] = ink[0];
      d[i + 1] = ink[1];
      d[i + 2] = ink[2];
    }
  }
  return out;
}

export function hasInk(img: ImageLike, alphaThreshold = 8): boolean {
  for (let i = 3; i < img.data.length; i += 4) {
    if ((img.data[i] ?? 0) > alphaThreshold) return true;
  }
  return false;
}

export function crop(img: ImageLike, box: TrimBox): ImageLike {
  const out = createImage(box.width, box.height);
  for (let r = 0; r < box.height; r += 1) {
    const start = ((box.y + r) * img.width + box.x) * 4;
    out.data.set(img.data.subarray(start, start + box.width * 4), r * box.width * 4);
  }
  return out;
}

/** Crops to pixels with alpha > alphaThreshold plus padding; null when there is no ink. */
export function autoTrim(img: ImageLike, options: { alphaThreshold?: number; padding?: number } = {}): TrimResult | null {
  const alphaThreshold = options.alphaThreshold ?? 8;
  const pad = Math.max(0, Math.floor(options.padding ?? 4));
  let minX = img.width;
  let minY = img.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < img.height; y += 1) {
    for (let x = 0; x < img.width; x += 1) {
      if ((img.data[(y * img.width + x) * 4 + 3] ?? 0) > alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return null;
  const x = Math.max(0, minX - pad);
  const y = Math.max(0, minY - pad);
  const box: TrimBox = {
    x,
    y,
    width: Math.min(img.width, maxX + 1 + pad) - x,
    height: Math.min(img.height, maxY + 1 + pad) - y,
  };
  return { image: crop(img, box), box };
}

export function flipHorizontal(img: ImageLike): ImageLike {
  const out = createImage(img.width, img.height);
  for (let y = 0; y < img.height; y += 1) {
    for (let x = 0; x < img.width; x += 1) {
      const si = (y * img.width + x) * 4;
      out.data.set(img.data.subarray(si, si + 4), (y * img.width + (img.width - 1 - x)) * 4);
    }
  }
  return out;
}

export function rotate90(img: ImageLike, clockwise = true): ImageLike {
  const out = createImage(img.height, img.width);
  for (let y = 0; y < img.height; y += 1) {
    for (let x = 0; x < img.width; x += 1) {
      const dx = clockwise ? img.height - 1 - y : y;
      const dy = clockwise ? x : img.width - 1 - x;
      const si = (y * img.width + x) * 4;
      out.data.set(img.data.subarray(si, si + 4), (dy * out.width + dx) * 4);
    }
  }
  return out;
}
