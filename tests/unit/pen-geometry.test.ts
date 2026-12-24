import { describe, expect, it } from "vitest";
import {
  buildOutline,
  mergeOutlines,
  outlineBounds,
  pointInOutline,
  pointerPressure,
  transformOutline,
  type Outline,
  type PenPoint,
  type PenStyle,
} from "../../src/pen/strokeGeometry";
import { fillOutlineSoft, hexToRgb, outlineToPdfPath, rasterizeHard } from "../../src/pen/render";

type Pt = readonly [number, number];

interface Poly {
  pts: number[];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const STYLES: readonly PenStyle[] = ["flat", "taper"];
const RGB = [10, 20, 30] as const;

function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function polyline(corners: readonly Pt[], spacing: number): PenPoint[] {
  const pts: PenPoint[] = [];
  for (let i = 0; i + 1 < corners.length; i++) {
    const a = corners[i];
    const b = corners[i + 1];
    if (!a || !b) continue;
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / spacing));
    for (let j = i === 0 ? 0 : 1; j <= n; j++) {
      const t = j / n;
      pts.push({ x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t });
    }
  }
  return pts;
}

function messyStroke(seed: number, count: number): PenPoint[] {
  const rnd = lcg(seed);
  const pts: PenPoint[] = [];
  for (let i = 0; i < count; i++) {
    const p = { x: 5 + rnd() * 85, y: 5 + rnd() * 55, p: 0.5 + rnd() };
    pts.push(p);
    if (i % 7 === 0) pts.push({ ...p }); // exact duplicates
  }
  return pts;
}

function lemniscate(): PenPoint[] {
  const pts: PenPoint[] = [];
  for (let i = 0; i <= 120; i++) {
    const t = (i / 120) * Math.PI * 2;
    pts.push({ x: 85 + 60 * Math.sin(t), y: 45 + 30 * Math.sin(t) * Math.cos(t) });
  }
  return pts;
}

function area(poly: readonly number[]): number {
  const n = poly.length >> 1;
  let a = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    a += (poly[2 * i] ?? 0) * (poly[2 * j + 1] ?? 0) - (poly[2 * j] ?? 0) * (poly[2 * i + 1] ?? 0);
  }
  return a / 2;
}

function raster(o: Outline, w: number, h: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4);
  rasterizeHard(buf, w, h, o, RGB);
  return buf;
}

function alphaAt(buf: Uint8ClampedArray, w: number, x: number, y: number): number {
  return buf[(y * w + x) * 4 + 3] ?? 0;
}

function inkedCount(buf: Uint8ClampedArray): number {
  let n = 0;
  for (let i = 3; i < buf.length; i += 4) if (buf[i] === 255) n++;
  return n;
}

function components8(buf: Uint8ClampedArray, w: number, h: number): number {
  const seen = new Uint8Array(w * h);
  let count = 0;
  for (let i = 0; i < w * h; i++) {
    if (seen[i] || buf[i * 4 + 3] !== 255) continue;
    count++;
    seen[i] = 1;
    const stack = [i];
    while (stack.length > 0) {
      const c = stack.pop() ?? 0;
      const cx = c % w;
      const cy = (c - cx) / w;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const ni = ny * w + nx;
          if (seen[ni] || buf[ni * 4 + 3] !== 255) continue;
          seen[ni] = 1;
          stack.push(ni);
        }
      }
    }
  }
  return count;
}

function withBounds(pts: number[]): Poly {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i + 1 < pts.length; i += 2) {
    const x = pts[i] ?? 0;
    const y = pts[i + 1] ?? 0;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { pts, minX, minY, maxX, maxY };
}

function parsePdfPath(path: string): Poly[] {
  const polys: Poly[] = [];
  let cur: number[] = [];
  for (const line of path.split("\n")) {
    if (line === "") continue;
    const tokens = line.split(" ");
    const op = tokens[tokens.length - 1];
    const n = tokens.slice(0, -1).map(Number);
    if (op === "m") {
      cur = [n[0] ?? 0, n[1] ?? 0];
    } else if (op === "l") {
      cur.push(n[0] ?? 0, n[1] ?? 0);
    } else if (op === "c") {
      const x0 = cur[cur.length - 2] ?? 0;
      const y0 = cur[cur.length - 1] ?? 0;
      const [x1 = 0, y1 = 0, x2 = 0, y2 = 0, x3 = 0, y3 = 0] = n;
      for (let i = 1; i <= 8; i++) {
        const t = i / 8;
        const mt = 1 - t;
        const a = mt * mt * mt;
        const b = 3 * mt * mt * t;
        const c = 3 * mt * t * t;
        const d = t * t * t;
        cur.push(a * x0 + b * x1 + c * x2 + d * x3, a * y0 + b * y1 + c * y2 + d * y3);
      }
    } else if (op === "h") {
      polys.push(withBounds(cur));
      cur = [];
    }
  }
  return polys;
}

function winding(polys: readonly Poly[], x: number, y: number): number {
  let wn = 0;
  for (const poly of polys) {
    if (x < poly.minX || x > poly.maxX || y < poly.minY || y > poly.maxY) continue;
    const p = poly.pts;
    const n = p.length >> 1;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const x0 = p[2 * i] ?? 0;
      const y0 = p[2 * i + 1] ?? 0;
      const x1 = p[2 * j] ?? 0;
      const y1 = p[2 * j + 1] ?? 0;
      const side = (x1 - x0) * (y - y0) - (x - x0) * (y1 - y0);
      if (y0 <= y) {
        if (y1 > y && side > 0) wn++;
      } else if (y1 <= y && side < 0) {
        wn--;
      }
    }
  }
  return wn;
}

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const ex = bx - ax;
  const ey = by - ay;
  const len2 = ex * ex + ey * ey;
  const t = len2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * ex + (py - ay) * ey) / len2)) : 0;
  return Math.hypot(px - (ax + ex * t), py - (ay + ey * t));
}

/** Inside some single piece by at least `margin`. */
function insideDeep(o: Outline, x: number, y: number, margin: number): boolean {
  for (const c of o.circles) if (Math.hypot(x - c.x, y - c.y) <= c.r - margin) return true;
  for (const q of o.quads) {
    if (!pointInOutline({ circles: [], quads: [q] }, x, y)) continue;
    let d = Infinity;
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      d = Math.min(d, segDist(x, y, q[2 * i] ?? 0, q[2 * i + 1] ?? 0, q[2 * j] ?? 0, q[2 * j + 1] ?? 0));
    }
    if (d >= margin) return true;
  }
  return false;
}

const HOLE_CASES: readonly (readonly [string, PenPoint[]])[] = [
  ["dense 180-degree reversal", polyline([[10, 40], [150, 40], [30, 40]], 2)],
  ["sparse 180-degree reversal", polyline([[10, 40], [150, 40], [30, 40]], 1000)],
  [
    "reversal with duplicates",
    [
      { x: 20, y: 20 },
      { x: 20, y: 20 },
      { x: 100, y: 30 },
      { x: 100, y: 30 },
      { x: 99, y: 30.4 },
      { x: 100, y: 30 },
      { x: 20, y: 20 },
      { x: 20, y: 20 },
      { x: 60, y: 60 },
      { x: 60, y: 60 },
    ],
  ],
  ["sharp zigzag", polyline([[10, 10], [40, 80], [70, 10], [100, 80], [130, 10], [160, 80]], 1000)],
  ["self-intersecting figure eight", lemniscate()],
  ["vertical reversal with diagonal return", polyline([[80, 5], [80, 85], [82, 10], [20, 60]], 3)],
];

describe("buildOutline radii", () => {
  it("flat keeps a constant radius of size/2", () => {
    const o = buildOutline(polyline([[10, 10], [210, 10]], 2), 8, "flat");
    expect(o.circles.length).toBeGreaterThan(2);
    for (const c of o.circles) expect(c.r).toBeCloseTo(4, 9);
  });

  it("flat ignores pressure: the chosen size all the way", () => {
    const pts = polyline([[10, 10], [110, 10]], 2).map((p, i) => ({ ...p, p: i % 3 === 0 ? 0.2 : 1 }));
    const o = buildOutline(pts, 8, "flat");
    expect(o.circles.length).toBeGreaterThan(2);
    for (const c of o.circles) expect(c.r).toBeCloseTo(4, 9);
    expect(buildOutline([{ x: 5, y: 7, p: 0.1 }], 8, "flat").circles).toEqual([{ x: 5, y: 7, r: 4 }]);
  });

  it("taper never gets wider than the chosen size", () => {
    const pts = polyline([[0, 0], [200, 0]], 2).map((p) => ({ ...p, p: 1.65 }));
    for (const c of buildOutline(pts, 8, "taper").circles) expect(c.r).toBeLessThanOrEqual(4 + 1e-9);
  });

  it("taper has fine ends and a full-radius middle", () => {
    const o = buildOutline(polyline([[0, 0], [400, 0]], 2), 10, "taper");
    const first = o.circles[0];
    const last = o.circles[o.circles.length - 1];
    const max = Math.max(...o.circles.map((c) => c.r));
    expect(first && last).toBeTruthy();
    if (!first || !last) return;
    expect(max).toBeCloseTo(5, 6);
    expect(first.r).toBeLessThan(0.5 * max);
    expect(last.r).toBeLessThan(0.5 * max);
    expect(first.r).toBeGreaterThanOrEqual(0.2);
    expect(first.r).toBeGreaterThanOrEqual(0.05 * 5);
    expect(first.x).toBe(0);
    expect(last.x).toBe(400);
  });

  it("keeps deliberate sharp corners", () => {
    const o = buildOutline(
      [
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 50, y: 50 },
      ],
      4,
      "flat",
    );
    expect(o.circles.some((c) => c.x === 50 && c.y === 0)).toBe(true);
  });
});

describe("dots", () => {
  for (const style of STYLES) {
    it(`a single point is a full circle (${style})`, () => {
      expect(buildOutline([{ x: 5, y: 7 }], 10, style)).toEqual({ circles: [{ x: 5, y: 7, r: 5 }], quads: [] });
    });

    it(`repeated identical points are a dot (${style})`, () => {
      const pts = Array.from({ length: 20 }, () => ({ x: 5, y: 7 }));
      expect(buildOutline(pts, 10, style)).toEqual({ circles: [{ x: 5, y: 7, r: 5 }], quads: [] });
    });
  }

  it("rasterizes a dot of the expected area", () => {
    const buf = raster(buildOutline([{ x: 20, y: 20 }], 20, "flat"), 40, 40);
    expect(Math.abs(inkedCount(buf) - Math.PI * 100)).toBeLessThan(15);
  });
});

describe("short strokes", () => {
  for (const style of STYLES) {
    for (const len of [10, 5, 1]) {
      it(`length ${len} with size 10 stays a visible mark (${style})`, () => {
        const o = buildOutline(polyline([[20, 20], [20 + len, 20]], len / 8), 10, style);
        const radii = o.circles.map((c) => c.r);
        const max = Math.max(...radii);
        expect(max).toBeGreaterThan(0.95 * 5);
        if (style === "taper") {
          expect(o.circles.length).toBeGreaterThanOrEqual(5);
          expect(radii[0] ?? Infinity).toBeLessThan(max);
          expect(radii[radii.length - 1] ?? Infinity).toBeLessThan(max);
        }
        expect(inkedCount(raster(o, 60, 40))).toBeGreaterThan(50);
      });
    }
  }
});

describe("winding orientation", () => {
  for (const style of STYLES) {
    it(`all quads have positive area and all PDF subpaths share one sign (${style})`, () => {
      const o = buildOutline(messyStroke(3, 60), 6, style);
      expect(o.quads.length).toBeGreaterThan(10);
      for (const q of o.quads) expect(area(q)).toBeGreaterThan(0);
      const polys = parsePdfPath(outlineToPdfPath(o, 100));
      const drawn = o.circles.filter((c) => !c.joint).length;
      expect(drawn).toBeLessThan(o.circles.length);
      expect(polys.length).toBeGreaterThan(drawn);
      expect(polys.length).toBeLessThan(drawn + o.quads.length);
      for (const poly of polys) expect(area(poly.pts)).toBeLessThan(0);
    });
  }

  it("soft fill uses one path, increasing-angle arcs and one nonzero fill", () => {
    const o = buildOutline(messyStroke(5, 30), 6, "taper");
    const calls: string[] = [];
    const arcAnticlockwise: unknown[] = [];
    const ctx = {
      fillStyle: "",
      save: () => calls.push("save"),
      restore: () => calls.push("restore"),
      beginPath: () => calls.push("beginPath"),
      moveTo: () => calls.push("moveTo"),
      lineTo: () => calls.push("lineTo"),
      closePath: () => calls.push("closePath"),
      arc: (...args: unknown[]) => {
        calls.push("arc");
        arcAnticlockwise.push(args[5]);
      },
      fill: (...args: unknown[]) => calls.push(`fill:${String(args[0])}`),
    };
    fillOutlineSoft(ctx as unknown as CanvasRenderingContext2D, o, "#ff0000");
    expect(calls.filter((c) => c === "beginPath")).toHaveLength(1);
    expect(calls.filter((c) => c.startsWith("fill:"))).toEqual(["fill:nonzero"]);
    expect(arcAnticlockwise).toHaveLength(o.circles.filter((c) => !c.joint).length);
    expect(calls.filter((c) => c === "moveTo").length).toBeLessThan(o.circles.length + o.quads.length);
    expect(arcAnticlockwise.every((a) => a === false)).toBe(true);
    expect(ctx.fillStyle).toBe("#ff0000");
  });
});

describe("no holes under nonzero fill", () => {
  for (const [name, pts] of HOLE_CASES) {
    for (const style of STYLES) {
      it(`${name} (${style})`, () => {
        const o = buildOutline(pts, 12, style);
        const height = 100;
        const polys = parsePdfPath(outlineToPdfPath(o, height));
        let deep = 0;
        let failures = 0;
        for (let py = 0; py < 90; py++) {
          for (let px = 0; px < 170; px++) {
            const x = px + 0.5;
            const y = py + 0.5;
            const wn = winding(polys, x, height - y);
            if (insideDeep(o, x, y, 0.5)) {
              deep++;
              if (wn === 0) failures++;
            } else if (!pointInOutline(o, x, y, 0.5) && wn !== 0) {
              failures++;
            }
          }
        }
        expect(deep).toBeGreaterThan(200);
        expect(failures).toBe(0);
      });
    }
  }
});

describe("hard raster", () => {
  it("inks exactly the pixels whose centers are in the union", () => {
    const w = 170;
    const h = 90;
    for (const [, pts] of HOLE_CASES) {
      const o = buildOutline(pts, 12, "flat");
      const buf = raster(o, w, h);
      let mismatches = 0;
      for (let py = 0; py < h; py++) {
        for (let px = 0; px < w; px++) {
          const inside = pointInOutline(o, px + 0.5, py + 0.5);
          if (inside !== pointInOutline(o, px + 0.5, py + 0.5, 1e-6)) continue; // on the boundary
          if ((alphaAt(buf, w, px, py) === 255) !== inside) mismatches++;
        }
      }
      expect(mismatches).toBe(0);
    }
  });

  for (const style of STYLES) {
    it(`writes only alpha 0/255 with the given rgb and preserves other pixels (${style})`, () => {
      const w = 120;
      const h = 80;
      const buf = new Uint8ClampedArray(w * h * 4);
      const preset = ((h - 1) * w + (w - 1)) * 4;
      buf.set([1, 2, 3, 4], preset);
      rasterizeHard(buf, w, h, buildOutline(messyStroke(11, 80), 5, style), RGB);
      let inked = 0;
      for (let i = 0; i < buf.length; i += 4) {
        if (i === preset) continue;
        const a = buf[i + 3];
        expect(a === 0 || a === 255).toBe(true);
        if (a === 255) {
          inked++;
          expect([buf[i], buf[i + 1], buf[i + 2]]).toEqual([...RGB]);
        }
      }
      expect(inked).toBeGreaterThan(100);
      expect(Array.from(buf.subarray(preset, preset + 4))).toEqual([1, 2, 3, 4]);
    });

    it(`sub-pixel strokes stay one continuous line (${style})`, () => {
      const w = 100;
      const h = 40;
      const lines: readonly (readonly [Pt, Pt])[] = [
        [[3.2, 3.7], [96.1, 36.4]],
        [[2.5, 10.2], [97.3, 13.9]],
        [[50.3, 1.2], [55.8, 38.6]],
      ];
      for (const [a, b] of lines) {
        const buf = raster(buildOutline(polyline([a, b], 0.5), 0.3, style), w, h);
        expect(components8(buf, w, h)).toBe(1);
        expect(alphaAt(buf, w, Math.floor(a[0]), Math.floor(a[1]))).toBe(255);
        expect(alphaAt(buf, w, Math.floor(b[0]), Math.floor(b[1]))).toBe(255);
        expect(inkedCount(buf)).toBeGreaterThan(30);
      }
    });
  }

  it("rejects a mask that is too small", () => {
    const o = buildOutline([{ x: 1, y: 1 }], 2, "flat");
    expect(() => rasterizeHard(new Uint8ClampedArray(10), 4, 4, o, RGB)).toThrow(RangeError);
  });
});

describe("pdf path", () => {
  it("uses only the allowed characters and at most 2 decimals", () => {
    const path = outlineToPdfPath(buildOutline(messyStroke(9, 50), 3.3337, "taper"), 841.89);
    expect(path.length).toBeGreaterThan(0);
    expect(path).toMatch(/^[0-9 .\-mlch\n]*$/);
    for (const line of path.trimEnd().split("\n")) {
      const tokens = line.split(" ");
      expect(["m", "l", "c", "h"]).toContain(tokens[tokens.length - 1]);
      for (const t of tokens.slice(0, -1)) {
        expect(t).toMatch(/^-?\d+(\.\d{1,2})?$/);
        expect(t).not.toBe("-0");
      }
    }
  });

  it("flips y and writes a circle as four curves", () => {
    const lines = outlineToPdfPath(buildOutline([{ x: 10, y: 20 }], 10, "flat"), 100)
      .trimEnd()
      .split("\n");
    expect(lines[0]).toBe("15 80 m");
    expect(lines[1]).toBe("15 77.24 12.76 75 10 75 c");
    expect(lines.filter((l) => l.endsWith(" c"))).toHaveLength(4);
    expect(lines[5]).toBe("h");
  });

  it("is empty for an empty outline", () => {
    expect(outlineToPdfPath({ circles: [], quads: [] }, 100)).toBe("");
  });
});

function pathLength(pts: readonly PenPoint[]): number {
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (a && b) total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return total;
}

describe("pdf size", () => {
  const wave: PenPoint[] = Array.from({ length: 901 }, (_, i) => {
    const x = 40 + i * 0.5;
    return { x, y: 400 + 40 * Math.sin(x / 30) };
  });
  const line = (len: number): PenPoint[] => Array.from({ length: len + 1 }, (_, i) => ({ x: 40 + i, y: 400 }));

  for (const style of STYLES) {
    it(`a 1 pt pen costs few bytes per pt of a curved stroke (${style})`, () => {
      const length = pathLength(wave);
      expect(length).toBeGreaterThan(500);
      const bytes = outlineToPdfPath(buildOutline(wave, 1, style), 842).length;
      expect(bytes / length).toBeLessThan(25);
    });

    it(`a straight stroke does not grow with its length (${style})`, () => {
      const short = outlineToPdfPath(buildOutline(line(100), 1, style), 842).length;
      const long = outlineToPdfPath(buildOutline(line(500), 1, style), 842).length;
      expect(long - short).toBeLessThan(64);
    });
  }
});

describe("pressure rule", () => {
  it("only a pen gives pressure, and full pressure is the chosen size", () => {
    expect(pointerPressure("mouse", 0.5)).toBeUndefined();
    expect(pointerPressure("touch", 1)).toBeUndefined();
    expect(pointerPressure("pen", 0)).toBeUndefined();
    expect(pointerPressure("pen", NaN)).toBeUndefined();
    expect(pointerPressure("pen", 1)).toBeCloseTo(1, 12);
    expect(pointerPressure("pen", 2)).toBeCloseTo(1, 12);
    const light = pointerPressure("pen", 0.05) ?? 1;
    expect(light).toBeGreaterThan(0);
    expect(light).toBeLessThan(0.5);
  });
});

describe("open strokes", () => {
  it("the start of an open taper stroke does not change while it grows", () => {
    const line = (n: number): PenPoint[] => Array.from({ length: n + 1 }, (_, i) => ({ x: 2 * i, y: 0 }));
    const a = buildOutline(line(100), 10, "taper", { open: true }).circles.filter((c) => c.x < 100);
    const b = buildOutline(line(200), 10, "taper", { open: true }).circles.filter((c) => c.x < 100);
    expect(a.length).toBeGreaterThan(10);
    expect(b).toEqual(a);
    expect(a[0]?.r ?? Infinity).toBeLessThan(1);
  });
});

describe("determinism", () => {
  for (const style of STYLES) {
    it(`same input gives identical output (${style})`, () => {
      const pts = messyStroke(21, 200);
      const a = buildOutline(pts, 4.5, style);
      const b = buildOutline(pts, 4.5, style);
      expect(a).toEqual(b);
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
      expect(outlineToPdfPath(a, 792)).toBe(outlineToPdfPath(b, 792));
    });
  }
});

describe("performance", () => {
  for (const style of STYLES) {
    it(`builds a 10000-point stroke in under 300 ms (${style})`, () => {
      const rnd = lcg(42);
      const pts: PenPoint[] = [];
      for (let i = 0; i < 10000; i++) {
        pts.push({ x: i * 0.5, y: 200 + 80 * Math.sin(i / 90) + (rnd() - 0.5), p: 0.8 + 0.4 * rnd() });
      }
      const t0 = performance.now();
      const o = buildOutline(pts, 4, style);
      const dt = performance.now() - t0;
      expect(dt).toBeLessThan(300);
      expect(o.circles.length).toBeGreaterThan(100);
      expect(o.circles.length).toBeLessThan(40000);
    });
  }
});

describe("outline utilities", () => {
  it("computes bounds", () => {
    expect(outlineBounds({ circles: [], quads: [] })).toBeNull();
    expect(outlineBounds(buildOutline([{ x: 5, y: 5 }], 10, "flat"))).toEqual({ x: 0, y: 0, w: 10, h: 10 });
  });

  it("transforms points and radii", () => {
    const o = transformOutline(buildOutline([{ x: 5, y: 5 }], 10, "flat"), 2, 1, -1);
    expect(o.circles).toEqual([{ x: 11, y: 9, r: 10 }]);
    const flipped = transformOutline(buildOutline(polyline([[0, 0], [20, 5]], 1), 4, "flat"), -1, 0, 0);
    for (const q of flipped.quads) expect(area(q)).toBeGreaterThan(0);
    for (const c of flipped.circles) expect(c.r).toBeGreaterThan(0);
  });

  it("merges outlines without sharing references", () => {
    const a = buildOutline(polyline([[0, 0], [20, 0]], 1), 4, "flat");
    const b = buildOutline([{ x: 50, y: 50 }], 4, "flat");
    const m = mergeOutlines([a, b]);
    expect(m.circles).toHaveLength(a.circles.length + b.circles.length);
    expect(m.quads).toHaveLength(a.quads.length);
    expect(m.circles[0]).not.toBe(a.circles[0]);
  });

  it("hit tests with slop", () => {
    const o = buildOutline(polyline([[0, 0], [100, 0]], 2), 10, "flat");
    expect(pointInOutline(o, 50, 4.9)).toBe(true);
    expect(pointInOutline(o, 50, 6)).toBe(false);
    expect(pointInOutline(o, 50, 6, 1.5)).toBe(true);
  });

  it("parses hex colors", () => {
    expect(hexToRgb("#ff8000")).toEqual([255, 128, 0]);
    expect(hexToRgb("0f0")).toEqual([0, 255, 0]);
    expect(hexToRgb("#11223344")).toEqual([17, 34, 51]);
    expect(hexToRgb("red")).toEqual([0, 0, 0]);
  });
});
