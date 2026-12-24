import { continuesStrip, outlineBounds, transformOutline, type Outline } from "./strokeGeometry";

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Quad8 = [number, number, number, number, number, number, number, number];
type SpanWriter = (row: number, xLeft: number, xRight: number) => void;

interface SpanAcc {
  l: number;
  r: number;
}

/**
 * Consecutive strips that continue each other (continuesStrip), as one closed polygon: `lower`
 * then `upper`. The shared chords cancel, so at any point the winding number of the polygon is
 * the number of its (convex, positive) strips covering that point: one subpath per run paints
 * exactly the union of its strips.
 */
interface StripRun {
  /** p1 of the first strip, then p2 of every strip: one side, from the start chord to the end chord. */
  lower: number[];
  /** p3 of the last strip back to p3 of the first, then p0 of the first: the other side, backwards. */
  upper: number[];
  count: number;
}

/** Cubic Bezier control distance for a quarter circle of radius 1. */
const KAPPA = 0.5522847498307936;
/** Any disk of radius >= sqrt(1/2) contains a pixel center, so thin strokes stay continuous. */
const HARD_MIN_RADIUS = 0.71;
/** Below this, 2-decimal rounding could distort a circle's orientation. */
const PDF_MIN_RADIUS = 0.02;
/** Keeps numbers out of exponent notation. */
const PDF_MAX_COORD = 1e9;
/** Douglas–Peucker tolerance for the sides of a strip run, in page units (pt). */
const PDF_SIMPLIFY_TOLERANCE = 0.05;
const EPS = 1e-9;

/** Soft preview: all subpaths in one path, one nonzero fill (no alpha build-up on overlaps). */
export function fillOutlineSoft(ctx: Ctx2D, o: Outline, color: string): void {
  if (o.circles.length === 0 && o.quads.length === 0) return;
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const c of o.circles) {
    if (c.joint || !(c.r > 0) || !Number.isFinite(c.r)) continue;
    ctx.moveTo(c.x + c.r, c.y);
    // anticlockwise=false: increasing angle, same orientation as the quads.
    ctx.arc(c.x, c.y, c.r, 0, Math.PI * 2, false);
    ctx.closePath();
  }
  for (const run of stripRuns(o.quads)) {
    const poly = run.lower.concat(run.upper);
    ctx.moveTo(poly[0] ?? 0, poly[1] ?? 0);
    for (let i = 2; i + 1 < poly.length; i += 2) ctx.lineTo(poly[i] ?? 0, poly[i + 1] ?? 0);
    ctx.closePath();
  }
  ctx.fill("nonzero");
  ctx.restore();
}

/**
 * Hard raster: a pixel is inked iff its center lies inside the union. Writes
 * rgb + alpha 255 for covered pixels and leaves all other pixels untouched.
 * Radii below HARD_MIN_RADIUS are clamped so sub-pixel strokes stay a
 * continuous 1px line (joint circles that small are drawn too: they close the
 * gaps between the widened quads). Quads must be convex (as produced by buildOutline).
 */
export function rasterizeHard(
  mask: Uint8ClampedArray,
  width: number,
  height: number,
  o: Outline,
  rgb: readonly [number, number, number],
): void {
  const w = Math.floor(width);
  const h = Math.floor(height);
  if (!(w > 0 && h > 0)) return;
  if (mask.length < w * h * 4) throw new RangeError("rasterizeHard: mask is smaller than width * height * 4");
  const [r, g, b] = rgb;

  const span: SpanWriter = (row, xLeft, xRight) => {
    const c0 = Math.max(0, Math.ceil(xLeft - 0.5));
    const c1 = Math.min(w - 1, Math.floor(xRight - 0.5));
    for (let c = c0; c <= c1; c++) {
      const i = (row * w + c) * 4;
      mask[i] = r;
      mask[i + 1] = g;
      mask[i + 2] = b;
      mask[i + 3] = 255;
    }
  };

  for (const c of o.circles) {
    if (c.joint && c.r >= HARD_MIN_RADIUS) continue;
    rasterCircle(c.x, c.y, Math.max(c.r, HARD_MIN_RADIUS), h, span);
  }
  for (const q of o.quads) {
    const hq = hardQuad(q);
    if (hq) rasterConvexQuad(hq, h, span);
  }
}

/**
 * Hard preview into canvas pixels: reads back only the bounding box, rasterizes
 * and writes it back, so previously drawn pixels are preserved. The outline must
 * be in device pixel coordinates (getImageData ignores the context transform).
 */
export function fillOutlineHard(ctx: Ctx2D, o: Outline, color: string, width: number, height: number): void {
  const b = outlineBounds(o);
  if (!b) return;
  const pad = HARD_MIN_RADIUS + 1;
  const x0 = Math.max(0, Math.floor(b.x - pad));
  const y0 = Math.max(0, Math.floor(b.y - pad));
  const x1 = Math.min(Math.floor(width), Math.ceil(b.x + b.w + pad));
  const y1 = Math.min(Math.floor(height), Math.ceil(b.y + b.h + pad));
  if (!(x1 > x0 && y1 > y0)) return;
  const img = ctx.getImageData(x0, y0, x1 - x0, y1 - y0);
  rasterizeHard(img.data, img.width, img.height, transformOutline(o, 1, -x0, -y0), hexToRgb(color));
  ctx.putImageData(img, x0, y0);
}

/**
 * Path operators (m/l/c/h) in a y-up space (y' = height - y); the caller appends
 * the single nonzero "f". After the flip every subpath has negative shoelace
 * area. Joint circles are skipped, and every run of continuing strips is one
 * polygon whose two sides are simplified (Douglas–Peucker, `tolerance` in the
 * outline's units), so the size follows the shape of the stroke, not its sample
 * count. A lone quad whose rounded coordinates would break the orientation is
 * dropped (a sub-0.01 sliver already covered by the neighbouring circles).
 */
export function outlineToPdfPath(o: Outline, height: number, tolerance = PDF_SIMPLIFY_TOLERANCE): string {
  if (!Number.isFinite(height)) return "";
  const out: string[] = [];
  const fx = (x: number): string => formatHundredths(hundredths(x));
  const fy = (y: number): string => formatHundredths(hundredths(height - y));

  for (const { x, y, r, joint } of o.circles) {
    if (joint || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(r) || r < PDF_MIN_RADIUS) continue;
    const k = r * KAPPA;
    // Same increasing-angle direction as the canvas arc, then flipped.
    out.push(`${fx(x + r)} ${fy(y)} m`);
    out.push(`${fx(x + r)} ${fy(y + k)} ${fx(x + k)} ${fy(y + r)} ${fx(x)} ${fy(y + r)} c`);
    out.push(`${fx(x - k)} ${fy(y + r)} ${fx(x - r)} ${fy(y + k)} ${fx(x - r)} ${fy(y)} c`);
    out.push(`${fx(x - r)} ${fy(y - k)} ${fx(x - k)} ${fy(y - r)} ${fx(x)} ${fy(y - r)} c`);
    out.push(`${fx(x + k)} ${fy(y - r)} ${fx(x + r)} ${fy(y - k)} ${fx(x + r)} ${fy(y)} c`);
    out.push("h");
  }

  for (const run of stripRuns(o.quads)) {
    const raw = run.count > 1 ? simplify(run.lower, tolerance).concat(simplify(run.upper, tolerance)) : run.lower.concat(run.upper);
    const p = raw.map((v, i) => hundredths(i % 2 === 0 ? v : height - v));
    let poly: number[];
    if (run.count === 1) {
      const [x0 = 0, y0 = 0, x1 = 0, y1 = 0, x2 = 0, y2 = 0, x3 = 0, y3 = 0] = p;
      if (!isConvexNegative([x0, y0, x1, y1, x2, y2, x3, y3])) continue;
      poly = p;
    } else {
      poly = dropRepeats(p);
      if (poly.length < 6 || !(doubleArea(poly) < 0)) continue;
    }
    const s = poly.map(formatHundredths);
    out.push(`${s[0] ?? "0"} ${s[1] ?? "0"} m`);
    for (let i = 2; i + 1 < s.length; i += 2) out.push(`${s[i] ?? "0"} ${s[i + 1] ?? "0"} l`);
    out.push("h");
  }

  return out.length > 0 ? `${out.join("\n")}\n` : "";
}

/** Accepts #rgb, #rgba, #rrggbb, #rrggbbaa (alpha ignored), "#" optional. Invalid input is black. */
export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]+)$/i.exec(hex.trim());
  let s = m?.[1] ?? "";
  if (s.length === 3 || s.length === 4) {
    s = s
      .slice(0, 3)
      .split("")
      .map((ch) => ch + ch)
      .join("");
  } else if (s.length === 6 || s.length === 8) {
    s = s.slice(0, 6);
  } else {
    return [0, 0, 0];
  }
  const n = parseInt(s, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Groups the quads into runs; non-finite quads are skipped and end the current run. */
function stripRuns(quads: readonly (readonly number[])[]): StripRun[] {
  const runs: StripRun[] = [];
  let lower: number[] = [];
  let upper: number[] = [];
  let count = 0;
  let prev: readonly number[] | null = null;
  const flush = (): void => {
    if (count > 0) runs.push({ lower, upper: reversePairs(upper), count });
    lower = [];
    upper = [];
    count = 0;
  };
  for (const q of quads) {
    const [x0 = NaN, y0 = NaN, x1 = NaN, y1 = NaN, x2 = NaN, y2 = NaN, x3 = NaN, y3 = NaN] = q;
    if (![x0, y0, x1, y1, x2, y2, x3, y3].every(Number.isFinite)) {
      flush();
      prev = null;
      continue;
    }
    if (prev === null || !continuesStrip(prev, q)) {
      flush();
      lower.push(x1, y1);
      upper.push(x0, y0);
    }
    lower.push(x2, y2);
    upper.push(x3, y3);
    count++;
    prev = q;
  }
  flush();
  return runs;
}

function reversePairs(v: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = v.length - 2; i >= 0; i -= 2) out.push(v[i] ?? 0, v[i + 1] ?? 0);
  return out;
}

/** Douglas–Peucker: keeps the first and last point and every point needed to stay within `tolerance`. */
function simplify(v: readonly number[], tolerance: number): number[] {
  const n = v.length >> 1;
  if (n <= 2 || !Number.isFinite(tolerance) || !(tolerance > 0)) return v.slice();
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const tol2 = tolerance * tolerance;
  const stack = [0, n - 1];
  while (stack.length >= 2) {
    const j = stack.pop() ?? 0;
    const i = stack.pop() ?? 0;
    const ax = v[2 * i] ?? 0;
    const ay = v[2 * i + 1] ?? 0;
    const bx = v[2 * j] ?? 0;
    const by = v[2 * j + 1] ?? 0;
    let worst = -1;
    let worst2 = tol2;
    for (let k = i + 1; k < j; k++) {
      const d2 = segmentDistance2(v[2 * k] ?? 0, v[2 * k + 1] ?? 0, ax, ay, bx, by);
      if (d2 > worst2) {
        worst2 = d2;
        worst = k;
      }
    }
    if (worst >= 0) {
      keep[worst] = 1;
      stack.push(i, worst, worst, j);
    }
  }
  const out: number[] = [];
  for (let k = 0; k < n; k++) if (keep[k] === 1) out.push(v[2 * k] ?? 0, v[2 * k + 1] ?? 0);
  return out;
}

function segmentDistance2(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const ex = bx - ax;
  const ey = by - ay;
  const len2 = ex * ex + ey * ey;
  const t = len2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * ex + (py - ay) * ey) / len2)) : 0;
  const dx = px - (ax + ex * t);
  const dy = py - (ay + ey * t);
  return dx * dx + dy * dy;
}

/** Drops points equal to their predecessor, including trailing points equal to the first. */
function dropRepeats(p: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < p.length; i += 2) {
    const x = p[i] ?? 0;
    const y = p[i + 1] ?? 0;
    const n = out.length;
    if (n >= 2 && out[n - 2] === x && out[n - 1] === y) continue;
    out.push(x, y);
  }
  while (out.length >= 4 && out[0] === out[out.length - 2] && out[1] === out[out.length - 1]) out.length -= 2;
  return out;
}

function doubleArea(p: readonly number[]): number {
  const n = p.length >> 1;
  let a = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    a += (p[2 * i] ?? 0) * (p[2 * j + 1] ?? 0) - (p[2 * j] ?? 0) * (p[2 * i + 1] ?? 0);
  }
  return a;
}

function rasterCircle(cx: number, cy: number, r: number, h: number, span: SpanWriter): void {
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(r)) return;
  const r0 = Math.max(0, Math.ceil(cy - r - 0.5));
  const r1 = Math.min(h - 1, Math.floor(cy + r - 0.5));
  const rr = r * r;
  for (let row = r0; row <= r1; row++) {
    const dy = row + 0.5 - cy;
    const d2 = rr - dy * dy;
    if (d2 < 0) continue;
    const hw = Math.sqrt(d2);
    span(row, cx - hw, cx + hw);
  }
}

/**
 * Returns the quad to rasterize, with a chord thinner than HARD_MIN_RADIUS widened
 * to that half-width. A chord that is wide enough is kept exactly, so it still
 * matches the neighbouring strip (joint circles of that size are not drawn).
 * Assumes buildOutline's layout: [p0, p1] is the chord on the first circle and
 * [p2, p3] the chord on the second.
 */
function hardQuad(q: readonly number[]): Quad8 | null {
  if (q.length < 8) return null;
  const [x0 = NaN, y0 = NaN, x1 = NaN, y1 = NaN, x2 = NaN, y2 = NaN, x3 = NaN, y3 = NaN] = q;
  const quad: Quad8 = [x0, y0, x1, y1, x2, y2, x3, y3];
  if (!quad.every(Number.isFinite)) return null;
  const h1 = Math.hypot(x1 - x0, y1 - y0) / 2;
  const h2 = Math.hypot(x3 - x2, y3 - y2) / 2;
  if (h1 >= HARD_MIN_RADIUS && h2 >= HARD_MIN_RADIUS) return quad;

  const m1x = (x0 + x1) / 2;
  const m1y = (y0 + y1) / 2;
  const m2x = (x2 + x3) / 2;
  const m2y = (y2 + y3) / 2;
  const ax = m2x - m1x;
  const ay = m2y - m1y;
  const len = Math.hypot(ax, ay);
  if (len < EPS) return null; // fully covered by the (clamped) circles
  let nx = -ay / len;
  let ny = ax / len;
  if ((x0 - m1x) * nx + (y0 - m1y) * ny < 0) {
    nx = -nx;
    ny = -ny;
  }
  const w = HARD_MIN_RADIUS;
  const keepStart = h1 >= w;
  const keepEnd = h2 >= w;
  return [
    keepStart ? x0 : m1x + nx * w,
    keepStart ? y0 : m1y + ny * w,
    keepStart ? x1 : m1x - nx * w,
    keepStart ? y1 : m1y - ny * w,
    keepEnd ? x2 : m2x - nx * w,
    keepEnd ? y2 : m2y - ny * w,
    keepEnd ? x3 : m2x + nx * w,
    keepEnd ? y3 : m2y + ny * w,
  ];
}

function rasterConvexQuad(q: Quad8, h: number, span: SpanWriter): void {
  const [x0, y0, x1, y1, x2, y2, x3, y3] = q;
  const r0 = Math.max(0, Math.ceil(Math.min(y0, y1, y2, y3) - 0.5));
  const r1 = Math.min(h - 1, Math.floor(Math.max(y0, y1, y2, y3) - 0.5));
  const acc: SpanAcc = { l: Infinity, r: -Infinity };
  for (let row = r0; row <= r1; row++) {
    const yc = row + 0.5;
    acc.l = Infinity;
    acc.r = -Infinity;
    edgeCrossing(yc, x0, y0, x1, y1, acc);
    edgeCrossing(yc, x1, y1, x2, y2, acc);
    edgeCrossing(yc, x2, y2, x3, y3, acc);
    edgeCrossing(yc, x3, y3, x0, y0, acc);
    if (acc.l <= acc.r) span(row, acc.l, acc.r);
  }
}

function edgeCrossing(yc: number, ax: number, ay: number, bx: number, by: number, acc: SpanAcc): void {
  if ((yc < ay && yc < by) || (yc > ay && yc > by)) return;
  if (ay === by) {
    acc.l = Math.min(acc.l, ax, bx);
    acc.r = Math.max(acc.r, ax, bx);
    return;
  }
  const x = ax + ((yc - ay) / (by - ay)) * (bx - ax);
  if (x < acc.l) acc.l = x;
  if (x > acc.r) acc.r = x;
}

/** Value rounded to an integer count of hundredths (-0 normalized to 0). */
function hundredths(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const n = Math.round(Math.min(PDF_MAX_COORD, Math.max(-PDF_MAX_COORD, v)) * 100);
  return n === 0 ? 0 : n;
}

function formatHundredths(n: number): string {
  if (n === 0) return "0";
  const a = Math.abs(n);
  const int = Math.floor(a / 100);
  const frac = a - int * 100;
  let s = String(int);
  if (frac !== 0) s += frac % 10 === 0 ? `.${frac / 10}` : `.${frac < 10 ? "0" : ""}${frac}`;
  return n < 0 ? `-${s}` : s;
}

function turn(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - by) - (by - ay) * (cx - bx);
}

/** Convex with negative (y-up clockwise) orientation; exact on integer hundredths. */
function isConvexNegative(p: Quad8): boolean {
  const [x0, y0, x1, y1, x2, y2, x3, y3] = p;
  if (
    turn(x3, y3, x0, y0, x1, y1) > 0 ||
    turn(x0, y0, x1, y1, x2, y2) > 0 ||
    turn(x1, y1, x2, y2, x3, y3) > 0 ||
    turn(x2, y2, x3, y3, x0, y0) > 0
  ) {
    return false;
  }
  const area2 = x0 * y1 - x1 * y0 + x1 * y2 - x2 * y1 + x2 * y3 - x3 * y2 + x3 * y0 - x0 * y3;
  return area2 < 0;
}
