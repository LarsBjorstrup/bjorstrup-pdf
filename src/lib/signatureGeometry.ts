// Pure viewport <-> PDF user-space geometry, mirroring pdf.js PageViewport (unit-tested).

export type Matrix = readonly [number, number, number, number, number, number];
export type Point = readonly [number, number];
export type PdfRect = [number, number, number, number];
export type ViewRotation = 0 | 90 | 180 | 270;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ViewportLike {
  viewBox: readonly number[];
  rotation: number;
  scale: number;
  transform: readonly number[];
  width: number;
  height: number;
}

const ROTATE: Readonly<Record<ViewRotation, readonly [number, number, number, number]>> = {
  0: [1, 0, 0, -1],
  90: [0, 1, 1, 0],
  180: [-1, 0, 0, 1],
  270: [0, -1, -1, 0],
};

export function normalizeRotation(rotation: number): ViewRotation {
  const r = ((rotation % 360) + 360) % 360;
  if (r === 0 || r === 90 || r === 180 || r === 270) return r;
  throw new RangeError(`Rotation must be a multiple of 90, got ${rotation}`);
}

export function applyTransform(p: Point, m: readonly number[]): [number, number] {
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = m;
  return [a * p[0] + c * p[1] + e, b * p[0] + d * p[1] + f];
}

export function inverseTransform(m: readonly number[]): Matrix {
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = m;
  const det = a * d - b * c;
  if (!det) throw new RangeError("Matrix is not invertible");
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

export function applyInverseTransform(p: Point, m: readonly number[]): [number, number] {
  return applyTransform(p, inverseTransform(m));
}

/** Same math as pdf.js PageViewport (offsetX/offsetY 0, dontFlip false). */
export function createViewportLike(viewBox: readonly number[], scale: number, rotation: number): ViewportLike {
  const rot = normalizeRotation(rotation);
  const [rotateA, rotateB, rotateC, rotateD] = ROTATE[rot];
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = viewBox;
  const centerX = (x0 + x1) / 2;
  const centerY = (y0 + y1) / 2;
  let offsetCanvasX: number;
  let offsetCanvasY: number;
  let width: number;
  let height: number;
  if (rotateA === 0) {
    offsetCanvasX = Math.abs(centerY - y0) * scale;
    offsetCanvasY = Math.abs(centerX - x0) * scale;
    width = (y1 - y0) * scale;
    height = (x1 - x0) * scale;
  } else {
    offsetCanvasX = Math.abs(centerX - x0) * scale;
    offsetCanvasY = Math.abs(centerY - y0) * scale;
    width = (x1 - x0) * scale;
    height = (y1 - y0) * scale;
  }
  const transform = [
    rotateA * scale,
    rotateB * scale,
    rotateC * scale,
    rotateD * scale,
    offsetCanvasX - rotateA * scale * centerX - rotateC * scale * centerY,
    offsetCanvasY - rotateB * scale * centerX - rotateD * scale * centerY,
  ];
  return { viewBox: [x0, y0, x1, y1], rotation: rot, scale, transform, width, height };
}

export function normalizeRect(rect: readonly number[]): PdfRect {
  const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = rect;
  return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
}

/** Viewport CSS px box -> PDF user-space rect (includes CropBox origin and rotation). */
export function viewportBoxToPdfRect(vp: ViewportLike, box: Box): PdfRect {
  const p1 = applyInverseTransform([box.x, box.y], vp.transform);
  const p2 = applyInverseTransform([box.x + box.width, box.y + box.height], vp.transform);
  return normalizeRect([p1[0], p1[1], p2[0], p2[1]]);
}

export function pdfRectToViewportBox(vp: ViewportLike, rect: readonly number[]): Box {
  const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = rect;
  const a = applyTransform([x1, y1], vp.transform);
  const b = applyTransform([x2, y2], vp.transform);
  return {
    x: Math.min(a[0], b[0]),
    y: Math.min(a[1], b[1]),
    width: Math.abs(b[0] - a[0]),
    height: Math.abs(b[1] - a[1]),
  };
}

/** Largest box with the given aspect (width/height) fitting box ∩ max size, centered in box. */
export function fitBoxInto(box: Box, maxWidth: number, maxHeight: number, aspect: number): Box {
  const w = Math.max(0, Math.min(box.width, maxWidth));
  const h = Math.max(0, Math.min(box.height, maxHeight));
  let width = w;
  let height = h;
  if (Number.isFinite(aspect) && aspect > 0 && w > 0 && h > 0) {
    if (w / h > aspect) width = h * aspect;
    else height = w / aspect;
  }
  return { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height };
}

/** Keeps a box inside [0,areaWidth]x[0,areaHeight], shrinking it if needed. */
export function clampBox(box: Box, areaWidth: number, areaHeight: number): Box {
  const width = Math.min(Math.max(box.width, 0), areaWidth);
  const height = Math.min(Math.max(box.height, 0), areaHeight);
  return {
    x: Math.min(Math.max(box.x, 0), areaWidth - width),
    y: Math.min(Math.max(box.y, 0), areaHeight - height),
    width,
    height,
  };
}
