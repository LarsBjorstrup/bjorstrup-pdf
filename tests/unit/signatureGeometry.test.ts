import { describe, it, expect } from "vitest";
import {
  applyInverseTransform,
  applyTransform,
  clampBox,
  createViewportLike,
  fitBoxInto,
  inverseTransform,
  normalizeRotation,
  pdfRectToViewportBox,
  viewportBoxToPdfRect,
} from "../../src/lib/signatureGeometry";

function expectClose(actual: readonly number[], expected: readonly number[]): void {
  expect(actual.length).toBe(expected.length);
  expected.forEach((v, i) => expect(actual[i]).toBeCloseTo(v, 6));
}

const VIEWBOXES = [
  [0, 0, 595, 842],
  [100, 150, 595, 842],
];

describe("createViewportLike", () => {
  it("matches pdf.js dimensions and normalizes rotation", () => {
    const vp = createViewportLike([100, 150, 595, 842], 1.5, 90);
    expect(vp.width).toBeCloseTo(1038);
    expect(vp.height).toBeCloseTo(742.5);
    expect(createViewportLike([0, 0, 10, 20], 1, -90).rotation).toBe(270);
    expect(() => normalizeRotation(45)).toThrow(RangeError);
  });

  it("rotation 0 transform equals pdf.js values", () => {
    expectClose(createViewportLike([100, 150, 595, 842], 1, 0).transform, [1, 0, 0, -1, -100, 842]);
  });

  it("maps viewport corners to the expected PDF corners", () => {
    const [x0, y0, x1, y1] = [100, 150, 595, 842];
    const cases: Array<[number, [number, number], [number, number]]> = [
      [0, [x0, y1], [x1, y0]],
      [90, [x0, y0], [x1, y1]],
      [180, [x1, y0], [x0, y1]],
      [270, [x1, y1], [x0, y0]],
    ];
    for (const [rot, topLeft, bottomRight] of cases) {
      const vp = createViewportLike([x0, y0, x1, y1], 1.5, rot);
      expectClose(applyInverseTransform([0, 0], vp.transform), topLeft);
      expectClose(applyInverseTransform([vp.width, vp.height], vp.transform), bottomRight);
    }
  });
});

describe("viewportBoxToPdfRect", () => {
  it("known case: top-left of a cropped page", () => {
    const vp = createViewportLike([100, 150, 595, 842], 1, 0);
    expectClose(viewportBoxToPdfRect(vp, { x: 0, y: 0, width: 10, height: 10 }), [100, 832, 110, 842]);
  });

  it("known case: rotation 90", () => {
    const vp = createViewportLike([100, 150, 595, 842], 1, 90);
    expectClose(viewportBoxToPdfRect(vp, { x: 0, y: 0, width: 10, height: 10 }), [100, 150, 110, 160]);
  });

  it("round-trips for all rotations, crop boxes and scales", () => {
    const box = { x: 30, y: 40, width: 120, height: 50 };
    for (const viewBox of VIEWBOXES) {
      for (const scale of [1, 1.5]) {
        for (const rot of [0, 90, 180, 270]) {
          const vp = createViewportLike(viewBox, scale, rot);
          const rect = viewportBoxToPdfRect(vp, box);
          expect(rect[0]).toBeLessThan(rect[2]);
          expect(rect[1]).toBeLessThan(rect[3]);
          expect(rect[0]).toBeGreaterThanOrEqual((viewBox[0] ?? 0) - 1e-9);
          expect(rect[1]).toBeGreaterThanOrEqual((viewBox[1] ?? 0) - 1e-9);
          const back = pdfRectToViewportBox(vp, rect);
          expectClose([back.x, back.y, back.width, back.height], [box.x, box.y, box.width, box.height]);
          const isQuarter = rot === 90 || rot === 270;
          expect(rect[2] - rect[0]).toBeCloseTo((isQuarter ? box.height : box.width) / scale, 6);
        }
      }
    }
  });
});

describe("matrix helpers", () => {
  it("inverse undoes the transform", () => {
    const m = createViewportLike([100, 150, 595, 842], 1.5, 270).transform;
    const p = applyTransform([123, 456], m);
    expectClose(applyTransform(p, inverseTransform(m)), [123, 456]);
    expect(() => inverseTransform([0, 0, 0, 0, 0, 0])).toThrow();
  });
});

describe("fitBoxInto / clampBox", () => {
  it("fits by aspect and centers inside the box", () => {
    expectClose(Object.values(fitBoxInto({ x: 0, y: 0, width: 200, height: 50 }, 1000, 1000, 2)), [50, 0, 100, 50]);
    expectClose(Object.values(fitBoxInto({ x: 10, y: 10, width: 100, height: 100 }, 80, 1000, 4)), [20, 50, 80, 20]);
  });

  it("falls back to the limited box for invalid aspect", () => {
    expectClose(Object.values(fitBoxInto({ x: 0, y: 0, width: 100, height: 40 }, 50, 50, 0)), [25, 0, 50, 40]);
  });

  it("clamps into the area", () => {
    expect(clampBox({ x: -5, y: 90, width: 20, height: 20 }, 100, 100)).toEqual({ x: 0, y: 80, width: 20, height: 20 });
    expect(clampBox({ x: 5, y: 5, width: 200, height: 20 }, 100, 100)).toEqual({ x: 0, y: 5, width: 100, height: 20 });
  });
});
