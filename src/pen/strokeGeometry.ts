/**
 * Stroke geometry shared by the live canvas preview, the hard (aliased) rasterizer,
 * the stored stamp bitmap and the vector PDF appearance stream.
 *
 * A stroke is a row of samples (center + radius). Between two consecutive samples lies a
 * "strip": a convex quad whose two ends are diameters of the sample circles. Where the stroke
 * bends gently, neighbouring strips share their end chord (along the bisector of the two
 * directions), so the circle there is covered and marked `joint` (it is not drawn). At the ends,
 * at sharp turns and around degenerate strips the circle is drawn and closes every gap.
 * Every piece has the same orientation: positive shoelace area in the input coordinate space,
 * which is the direction of increasing angle for circles. A single nonzero fill therefore paints
 * exactly the union, with no holes at reversals, self intersections or duplicate points.
 */

export type PenStyle = "flat" | "taper";

export interface PenPoint {
  x: number;
  y: number;
  /** Pressure factor 0..1 (default 1). Only "taper" uses it; "flat" is the same width all the way. */
  p?: number;
}

export interface Circle {
  x: number;
  y: number;
  r: number;
  /** Covered by the two strips that meet here; not drawn, not part of the union. */
  joint?: true;
}

export interface Outline {
  circles: Circle[];
  /** Each quad is [x0, y0, x1, y1, x2, y2, x3, y3]: convex, positive orientation; [p0, p1] and [p2, p3] are the end chords. */
  quads: number[][];
}

export interface OutlineOptions {
  /** The pen is still down: the start taper depends on the distance from the start only (P3-12). */
  open?: boolean;
}

interface Sample {
  x: number;
  y: number;
  p: number;
}

/** Points closer than this many diameters to the previous kept point are dropped. */
const DEDUPE_FRACTION = 0.1;
/** Target sample spacing, in diameters. */
const STEP_FRACTION = 0.25;
/** Sample budget: base + per input point, so the work stays O(n). */
const MAX_SAMPLES_BASE = 4000;
const MAX_SAMPLES_PER_POINT = 2;
/** Tapered strokes get at least this many segments so short marks still taper. */
const MIN_TAPER_SEGMENTS = 12;
const TAPER_LENGTH_FRACTION = 0.45;
const TAPER_LENGTH_DIAMETERS = 8;
const TIP_FRACTION = 0.1;
const MIN_TIP_RADIUS = 0.2;
/** Turns sharper than ~78 degrees between long segments are kept as corners. */
const CORNER_COS = 0.2;
const CORNER_MIN_SEGMENT_DIAMETERS = 0.75;
/** Strips share their end chord where the direction turns by less than ~8 degrees. */
const SMOOTH_TURN_COS = 0.99;
const EPS = 1e-9;
/** Lightest pen pressure as a fraction of the full size (the old 0.35..1.65 range, normalized to max 1). */
const MIN_PRESSURE_FACTOR = 0.35 / 1.65;

/**
 * Pressure rule shared by the page pen and the signature pad: only pointerType "pen" gives
 * pressure; mouse and touch (which often report 1.0 or noise) draw at the chosen size. Full
 * pressure is exactly the chosen size. Undefined means "no pressure" (factor 1).
 */
export function pointerPressure(pointerType: string, pressure: number): number | undefined {
  if (pointerType !== "pen" || !Number.isFinite(pressure) || !(pressure > 0)) return undefined;
  return MIN_PRESSURE_FACTOR + (1 - MIN_PRESSURE_FACTOR) * Math.min(1, pressure);
}

/**
 * Builds the stroke outline. `size` is the pen diameter in the same units as the points
 * (page units for PDF strokes, pad units for the signature pad). Deterministic.
 */
export function buildOutline(points: readonly PenPoint[], size: number, style: PenStyle, options: OutlineOptions = {}): Outline {
  const outline: Outline = { circles: [], quads: [] };
  if (!Number.isFinite(size) || size <= 0) return outline;

  const pts = dedupe(points, size * DEDUPE_FRACTION);
  const first = pts[0];
  if (first === undefined) return outline;
  const pen = penShape(size, style, options.open === true);
  if (pts.length === 1) {
    outline.circles.push({ x: first.x, y: first.y, r: dotRadius(pen, first.p) });
    return outline;
  }

  const length = polylineLength(pts);
  let step = size * STEP_FRACTION;
  if (!options.open) {
    step = Math.max(step, length / (MAX_SAMPLES_BASE + MAX_SAMPLES_PER_POINT * pts.length));
    if (style === "taper") step = Math.min(step, length / MIN_TAPER_SEGMENTS);
  }
  const samples = smoothAndFlatten(pts, Math.max(step, EPS), size * CORNER_MIN_SEGMENT_DIAMETERS);
  const along = cumulative(samples);
  const total = along[along.length - 1] ?? 0;
  const radii = samples.map((s, i) => radiusAt(pen, along[i] ?? 0, total, s.p));
  appendPieces(outline, samples, radii, 0, samples.length);
  return outline;
}

/**
 * A stroke that is still being drawn. Work per update is proportional to the new points plus
 * the tail that can still change (the last input segments and the end taper), not to the length.
 */
export class LiveStroke {
  /** Every point received, for the final outline at pen-up. */
  readonly points: PenPoint[] = [];
  private readonly pen: PenShape;
  private readonly minDist2: number;
  private readonly step: number;
  private readonly cornerMin: number;
  private readonly kept: Sample[] = [];
  private pending: Sample | null = null;
  /** Flattened samples whose position is final, with their distance from the start. */
  private readonly samples: Sample[] = [];
  private readonly along: number[] = [];
  /** Smoothing segments already flattened into `samples`, and where the next one starts. */
  private segments = 0;
  private segStart: Sample | null = null;
  /** Strip flags of the pieces handed out by takeStable. */
  private readonly strips: boolean[] = [];
  private emitted = 0;

  constructor(readonly size: number, readonly style: PenStyle) {
    this.pen = penShape(size, style, true);
    this.minDist2 = (size * DEDUPE_FRACTION) ** 2;
    this.step = Math.max(size * STEP_FRACTION, EPS);
    this.cornerMin = size * CORNER_MIN_SEGMENT_DIAMETERS;
  }

  add(point: PenPoint): void {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
    this.points.push(point);
    const s: Sample = { x: point.x, y: point.y, p: pressureOf(point.p) };
    const last = this.kept[this.kept.length - 1];
    if (last === undefined || dist2(last, s) >= this.minDist2) {
      this.kept.push(s);
      this.pending = null;
      this.settle();
    } else {
      this.pending = s;
    }
  }

  /** Number of pieces (strips) already handed out by takeStable. */
  get stableCount(): number {
    return this.emitted;
  }

  /** Pieces and circles that will never change again, not returned before. */
  takeStable(): Outline {
    const out: Outline = { circles: [], quads: [] };
    const settled = this.samples.length;
    if (settled === 0) return out;
    // The stroke only gets longer, so this is a lower bound for the final length.
    const total = this.along[settled - 1] ?? 0;
    // Piece k needs samples k..k+2 (the joint normal at k+1) and final radii at k and k+1.
    let count = settled - 2;
    if (this.style === "taper") {
      let radiusFinal = 0;
      while (radiusFinal < settled && total - (this.along[radiusFinal] ?? 0) >= this.pen.taperLength) radiusFinal++;
      count = Math.min(count, radiusFinal - 1);
    }
    if (count <= this.emitted) return out;
    const radii = this.samples.slice(0, count + 1).map((s, i) => radiusAt(this.pen, this.along[i] ?? 0, total, s.p));
    for (let k = this.emitted; k < count; k++) {
      const piece = pieceAt(this.samples, radii, k);
      this.strips[k] = piece.strip;
      if (piece.quad) out.quads.push(piece.quad);
    }
    for (let k = this.emitted; k < count; k++) out.circles.push(circleAt(this.samples, radii, k, this.strips[k - 1] === true, this.strips[k] === true));
    this.emitted = count;
    return out;
  }

  /** Everything from piece `from` to the current end (recomputed on every call). */
  tail(from = this.emitted): Outline {
    const out: Outline = { circles: [], quads: [] };
    const q = this.effective();
    const first = q[0];
    if (first === undefined) return out;
    if (q.length === 1) {
      out.circles.push({ x: first.x, y: first.y, r: dotRadius(this.pen, first.p) });
      return out;
    }
    const samples = this.samples.slice();
    if (samples.length === 0) samples.push(first);
    let start = this.segStart ?? first;
    if (q.length === 2) {
      const end = q[1];
      if (end) lineTo(samples, start, end, this.step);
    } else {
      for (let i = this.segments + 1; i + 1 < q.length; i++) start = flattenSegment(samples, q, i, start, this.step, this.cornerMin);
    }
    const along = this.along.slice();
    for (let i = along.length; i < samples.length; i++) {
      const a = samples[i - 1];
      const b = samples[i];
      along.push((along[i - 1] ?? 0) + (a && b ? Math.sqrt(dist2(a, b)) : 0));
    }
    const total = along[along.length - 1] ?? 0;
    const lo = Math.max(0, Math.min(from, samples.length - 1));
    const radii: number[] = [];
    for (let i = 0; i < samples.length; i++) radii.push(i + 1 < lo ? 0 : radiusAt(this.pen, along[i] ?? 0, total, samples[i]?.p ?? 1));
    appendPieces(out, samples, radii, lo, samples.length, lo > 0 ? this.strips[lo - 1] === true : false);
    return out;
  }

  /** Same rules as dedupe(): the last point is always exact. */
  private effective(): Sample[] {
    const q = this.kept.slice();
    const pending = this.pending;
    const last = q[q.length - 1];
    if (pending && last) {
      if (q.length > 1) q[q.length - 1] = pending;
      else if (dist2(last, pending) > 0) q.push(pending);
    }
    return q;
  }

  /** Flattens the smoothing segments whose three input points can no longer change. */
  private settle(): void {
    const q = this.kept;
    const first = q[0];
    if (first === undefined) return;
    if (this.samples.length === 0) {
      this.samples.push(first);
      this.along.push(0);
      this.segStart = first;
    }
    // Segment i uses q[i-1], q[i] and q[i+1]; the last kept point may still be replaced.
    while (this.segments + 1 <= q.length - 3) {
      const i = this.segments + 1;
      const from = this.samples.length;
      this.segStart = flattenSegment(this.samples, q, i, this.segStart ?? first, this.step, this.cornerMin);
      for (let j = from; j < this.samples.length; j++) {
        const a = this.samples[j - 1];
        const b = this.samples[j];
        this.along.push((this.along[j - 1] ?? 0) + (a && b ? Math.sqrt(dist2(a, b)) : 0));
      }
      this.segments = i;
    }
  }
}

export function outlineBounds(o: Outline): { x: number; y: number; w: number; h: number } | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of o.circles) {
    minX = Math.min(minX, c.x - c.r);
    minY = Math.min(minY, c.y - c.r);
    maxX = Math.max(maxX, c.x + c.r);
    maxY = Math.max(maxY, c.y + c.r);
  }
  for (const q of o.quads) {
    for (let i = 0; i + 1 < q.length; i += 2) {
      const x = q[i];
      const y = q[i + 1];
      if (x === undefined || y === undefined) continue;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }
  if (!(minX <= maxX && minY <= maxY)) return null;
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/**
 * p' = p * scale + (dx, dy). A negative scale is a 180 degree rotation, so the
 * subpath orientation is preserved for any scale.
 */
export function transformOutline(o: Outline, scale: number, dx: number, dy: number): Outline {
  const rs = Math.abs(scale);
  return {
    circles: o.circles.map((c) => ({ ...c, x: c.x * scale + dx, y: c.y * scale + dy, r: c.r * rs })),
    quads: o.quads.map((q) => q.map((v, i) => (i % 2 === 0 ? v * scale + dx : v * scale + dy))),
  };
}

export function mergeOutlines(list: readonly Outline[]): Outline {
  const out: Outline = { circles: [], quads: [] };
  for (const o of list) {
    for (const c of o.circles) out.circles.push({ ...c });
    for (const q of o.quads) out.quads.push(q.slice());
  }
  return out;
}

/** True when strip `b` continues strip `a` (same chord, so they belong to one polygon). */
export function continuesStrip(a: readonly number[], b: readonly number[]): boolean {
  return a[6] === b[0] && a[7] === b[1] && a[4] === b[2] && a[5] === b[3];
}

/** Hit test against the union; `slop` (>= 0) grows every piece by that distance. */
export function pointInOutline(o: Outline, x: number, y: number, slop = 0): boolean {
  const s = Number.isFinite(slop) ? Math.max(0, slop) : 0;
  for (const c of o.circles) {
    if (c.joint) continue;
    const dx = x - c.x;
    const dy = y - c.y;
    const rr = c.r + s;
    if (dx * dx + dy * dy <= rr * rr) return true;
  }
  for (const q of o.quads) {
    if (pointInConvexPolygon(q, x, y)) return true;
    if (s > 0 && distanceToPolygonEdges(q, x, y) <= s) return true;
  }
  return false;
}

interface PenShape {
  half: number;
  tip: number;
  taper: boolean;
  open: boolean;
  /** Full taper length (start taper while drawing, upper bound for the end taper). */
  taperLength: number;
}

function penShape(size: number, style: PenStyle, open: boolean): PenShape {
  const half = size / 2;
  // Fine but visible tip; pens thinner than the minimum tip are not tapered at all.
  const tip = Math.min(half, Math.max(MIN_TIP_RADIUS, TIP_FRACTION * half));
  return { half, tip, taper: style === "taper", open, taperLength: TAPER_LENGTH_DIAMETERS * size };
}

function dotRadius(pen: PenShape, p: number): number {
  return pen.taper ? Math.max(pen.tip, pen.half * p) : pen.half;
}

/**
 * Flat: the chosen size all the way. Taper: thin ends with an ease-out to the full size.
 * The end taper covers min(45% of the length, 8 diameters); the start taper the same, except
 * while drawing, where it is always 8 diameters (so the beginning never changes shape).
 */
function radiusAt(pen: PenShape, d: number, total: number, p: number): number {
  if (!pen.taper) return pen.half;
  const end = Math.min(TAPER_LENGTH_FRACTION * total, pen.taperLength);
  const start = pen.open ? pen.taperLength : end;
  const u = Math.min(1, start > 0 ? d / start : 1, end > 0 ? (total - d) / end : 1);
  // Ease-out: thin tip, zero slope where the full radius is reached.
  const ease = Math.max(0, u) * (2 - Math.max(0, u));
  return Math.max(pen.tip, (pen.tip + (pen.half - pen.tip) * ease) * p);
}

function pressureOf(p: number | undefined): number {
  if (p === undefined || !Number.isFinite(p)) return 1;
  return Math.min(1, Math.max(0, p));
}

function dist2(a: Sample, b: Sample): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  return dx * dx + dy * dy;
}

function midpoint(a: Sample, b: Sample): Sample {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, p: (a.p + b.p) / 2 };
}

function dedupe(points: readonly PenPoint[], minDist: number): Sample[] {
  const out: Sample[] = [];
  const min2 = minDist * minDist;
  let kept: Sample | undefined;
  let final: Sample | undefined;
  for (const pt of points) {
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
    const s: Sample = { x: pt.x, y: pt.y, p: pressureOf(pt.p) };
    final = s;
    if (kept === undefined || dist2(kept, s) >= min2) {
      out.push(s);
      kept = s;
    }
  }
  if (final !== undefined && kept !== undefined && final !== kept) {
    // Keep the last point exact: replace the trailing kept point, or turn a
    // would-be dot into a tiny stroke if the pen actually moved.
    if (out.length > 1) out[out.length - 1] = final;
    else if (dist2(kept, final) > 0) out.push(final);
  }
  return out;
}

function polylineLength(pts: readonly Sample[]): number {
  let total = 0;
  let prev: Sample | undefined;
  for (const p of pts) {
    if (prev) total += Math.hypot(p.x - prev.x, p.y - prev.y);
    prev = p;
  }
  return total;
}

function cumulative(samples: readonly Sample[]): number[] {
  const along: number[] = [];
  let total = 0;
  let prev: Sample | undefined;
  for (const s of samples) {
    if (prev) total += Math.sqrt(dist2(prev, s));
    along.push(total);
    prev = s;
  }
  return along;
}

function isCorner(a: Sample, b: Sample, c: Sample, minSegment: number): boolean {
  const ux = b.x - a.x;
  const uy = b.y - a.y;
  const vx = c.x - b.x;
  const vy = c.y - b.y;
  const lu = Math.hypot(ux, uy);
  const lv = Math.hypot(vx, vy);
  if (lu < minSegment || lv < minSegment) return false;
  return (ux * vx + uy * vy) / (lu * lv) < CORNER_COS;
}

function push(out: Sample[], x: number, y: number, p: number): void {
  const last = out[out.length - 1];
  if (last && last.x === x && last.y === y) return;
  out.push({ x, y, p });
}

function lineTo(out: Sample[], a: Sample, b: Sample, step: number): void {
  const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step));
  for (let j = 1; j < n; j++) {
    const t = j / n;
    push(out, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, a.p + (b.p - a.p) * t);
  }
  push(out, b.x, b.y, b.p);
}

function quadTo(out: Sample[], a: Sample, c: Sample, b: Sample, step: number): void {
  const est = Math.hypot(c.x - a.x, c.y - a.y) + Math.hypot(b.x - c.x, b.y - c.y);
  const n = Math.max(1, Math.ceil(est / step));
  for (let j = 1; j < n; j++) {
    const t = j / n;
    const mt = 1 - t;
    const w0 = mt * mt;
    const w1 = 2 * mt * t;
    const w2 = t * t;
    push(out, w0 * a.x + w1 * c.x + w2 * b.x, w0 * a.y + w1 * c.y + w2 * b.y, w0 * a.p + w1 * c.p + w2 * b.p);
  }
  push(out, b.x, b.y, b.p);
}

/**
 * Midpoint quadratic Bezier segment i (1 <= i <= q.length - 2) from `start`, with deliberate
 * sharp corners kept as exact vertices. Returns where the next segment starts.
 */
function flattenSegment(out: Sample[], q: readonly Sample[], i: number, start: Sample, step: number, cornerMin: number): Sample {
  const prev = q[i - 1];
  const cur = q[i];
  const next = q[i + 1];
  if (!prev || !cur || !next) return start;
  const end = i + 2 === q.length ? next : midpoint(cur, next);
  if (isCorner(prev, cur, next, cornerMin)) {
    lineTo(out, start, cur, step);
    lineTo(out, cur, end, step);
  } else {
    quadTo(out, start, cur, end, step);
  }
  return end;
}

/** Smoothed and flattened so consecutive samples are at most about `step` apart (first and last points exact). */
function smoothAndFlatten(q: readonly Sample[], step: number, cornerMinSegment: number): Sample[] {
  const first = q[0];
  if (first === undefined) return [];
  const out: Sample[] = [first];
  if (q.length === 2) {
    const last = q[1];
    if (last) lineTo(out, first, last, step);
    return out;
  }
  let start = first;
  for (let i = 1; i + 1 < q.length; i++) start = flattenSegment(out, q, i, start, step, cornerMinSegment);
  return out;
}

/** Unit direction of segment k (samples k -> k+1); null when it has no length. */
function direction(s: readonly Sample[], k: number): [number, number] | null {
  const a = s[k];
  const b = s[k + 1];
  if (!a || !b) return null;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  return len > EPS ? [dx / len, dy / len] : null;
}

/** Chord direction shared by the strips on both sides of sample k, or null at a turn (or an end). */
function jointNormal(s: readonly Sample[], k: number): [number, number] | null {
  const a = direction(s, k - 1);
  const b = direction(s, k);
  if (!a || !b || a[0] * b[0] + a[1] * b[1] < SMOOTH_TURN_COS) return null;
  const nx = -a[1] - b[1];
  const ny = a[0] + b[0];
  const len = Math.hypot(nx, ny);
  return len > EPS ? [nx / len, ny / len] : null;
}

/** The piece between samples k and k+1: a strip (shares chords with its neighbours) or a tangent quad. */
function pieceAt(s: readonly Sample[], r: readonly number[], k: number): { quad: number[] | null; strip: boolean } {
  const a = s[k];
  const b = s[k + 1];
  const ra = r[k];
  const rb = r[k + 1];
  const u = direction(s, k);
  if (!a || !b || ra === undefined || rb === undefined || !u) return { quad: null, strip: false };
  const own: [number, number] = [-u[1], u[0]];
  const na = jointNormal(s, k) ?? own;
  const nb = jointNormal(s, k + 1) ?? own;
  const strip = [a.x + ra * na[0], a.y + ra * na[1], a.x - ra * na[0], a.y - ra * na[1], b.x - rb * nb[0], b.y - rb * nb[1], b.x + rb * nb[0], b.y + rb * nb[1]];
  if (convexPositive(strip)) return { quad: strip, strip: true };
  return { quad: tangentQuad({ x: a.x, y: a.y, r: ra }, { x: b.x, y: b.y, r: rb }), strip: false };
}

/** Circle k is covered when both neighbouring strips meet in the shared chord at k, away from the ends. */
function circleAt(s: readonly Sample[], r: readonly number[], k: number, stripBefore: boolean, stripAfter: boolean): Circle {
  const c = s[k];
  const circle: Circle = { x: c?.x ?? 0, y: c?.y ?? 0, r: r[k] ?? 0 };
  // Tæt på stregens ender stikker cirklen ud over naboerne (korte streger, aftagende spidser): så tegnes den.
  const clear = (end: Sample | undefined): boolean => !!c && !!end && Math.hypot(c.x - end.x, c.y - end.y) >= circle.r;
  if (stripBefore && stripAfter && clear(s[0]) && clear(s[s.length - 1]) && jointNormal(s, k)) circle.joint = true;
  return circle;
}

/** Pieces from..to-2 and circles from..to-1; `stripBefore` tells whether piece from-1 was a strip. */
function appendPieces(o: Outline, s: readonly Sample[], r: readonly number[], from: number, to: number, stripBefore = false): void {
  const strips: boolean[] = [];
  for (let k = from; k + 1 < to; k++) {
    const piece = pieceAt(s, r, k);
    strips[k] = piece.strip;
    if (piece.quad) o.quads.push(piece.quad);
  }
  for (let k = from; k < to; k++) {
    const before = k === from ? stripBefore : strips[k - 1] === true;
    o.circles.push(circleAt(s, r, k, before, strips[k] === true));
  }
}

function convexPositive(q: readonly number[]): boolean {
  for (let i = 0; i < 4; i++) {
    const ax = q[2 * i] ?? NaN;
    const ay = q[2 * i + 1] ?? NaN;
    const bx = q[(2 * i + 2) % 8] ?? NaN;
    const by = q[(2 * i + 3) % 8] ?? NaN;
    const cx = q[(2 * i + 4) % 8] ?? NaN;
    const cy = q[(2 * i + 5) % 8] ?? NaN;
    if (!((bx - ax) * (cy - by) - (by - ay) * (cx - bx) > 0)) return false;
  }
  return true;
}

/**
 * Quad between the external common tangents of two circles, ordered so the
 * shoelace area is positive (same direction as increasing-angle circles).
 * Null when one circle contains the other (the circles already cover the hull).
 */
function tangentQuad(a: Circle, b: Circle): number[] | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = Math.hypot(dx, dy);
  if (d <= Math.abs(a.r - b.r) + EPS) return null;
  const ux = dx / d;
  const uy = dy / d;
  const k = (a.r - b.r) / d;
  const h = Math.sqrt(Math.max(0, 1 - k * k));
  // Unit normals of the two tangent lines: k*u +/- h*perp(u), perp(u) = (-uy, ux).
  const pnx = k * ux - h * uy;
  const pny = k * uy + h * ux;
  const mnx = k * ux + h * uy;
  const mny = k * uy - h * ux;
  const q = [
    a.x + a.r * pnx,
    a.y + a.r * pny,
    a.x + a.r * mnx,
    a.y + a.r * mny,
    b.x + b.r * mnx,
    b.y + b.r * mny,
    b.x + b.r * pnx,
    b.y + b.r * pny,
  ];
  return signedArea(q) > 0 ? q : null;
}

function signedArea(poly: readonly number[]): number {
  const n = poly.length >> 1;
  let a = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    a += (poly[2 * i] ?? 0) * (poly[2 * j + 1] ?? 0) - (poly[2 * j] ?? 0) * (poly[2 * i + 1] ?? 0);
  }
  return a / 2;
}

function pointInConvexPolygon(poly: readonly number[], x: number, y: number): boolean {
  const n = poly.length >> 1;
  if (n < 3) return false;
  let pos = false;
  let neg = false;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const x0 = poly[2 * i];
    const y0 = poly[2 * i + 1];
    const x1 = poly[2 * j];
    const y1 = poly[2 * j + 1];
    if (x0 === undefined || y0 === undefined || x1 === undefined || y1 === undefined) return false;
    const cross = (x1 - x0) * (y - y0) - (y1 - y0) * (x - x0);
    if (cross > 0) pos = true;
    else if (cross < 0) neg = true;
    if (pos && neg) return false;
  }
  return true;
}

function distanceToPolygonEdges(poly: readonly number[], x: number, y: number): number {
  const n = poly.length >> 1;
  let best = Infinity;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const x0 = poly[2 * i];
    const y0 = poly[2 * i + 1];
    const x1 = poly[2 * j];
    const y1 = poly[2 * j + 1];
    if (x0 === undefined || y0 === undefined || x1 === undefined || y1 === undefined) continue;
    const ex = x1 - x0;
    const ey = y1 - y0;
    const len2 = ex * ex + ey * ey;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - x0) * ex + (y - y0) * ey) / len2)) : 0;
    best = Math.min(best, Math.hypot(x - (x0 + ex * t), y - (y0 + ey * t)));
  }
  return best;
}
