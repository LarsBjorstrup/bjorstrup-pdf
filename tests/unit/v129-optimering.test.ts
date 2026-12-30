import { describe, expect, it } from "vitest";
import { inRect, inkNear, sameRect, type InkMaskLike } from "../../src/viewer/annotationHit";
import { fitImageRect } from "../../src/edit/EditController";

describe("v1.29 annotationHit helpers", () => {
  it("checks point inclusion with slack", () => {
    expect(inRect([10, 20, 30, 40], 10, 20, 0)).toBe(true);
    expect(inRect([10, 20, 30, 40], 8, 20, 2)).toBe(true);
    expect(inRect([10, 20, 30, 40], 7.9, 20, 2)).toBe(false);
    expect(inRect([10, 20, 30, 40], 32, 42, 2)).toBe(true);
    expect(inRect([10, 20, 30, 40], 32.1, 42, 2)).toBe(false);
  });

  it("compares rectangles within tolerance", () => {
    expect(sameRect([1, 2, 3, 4], [1.005, 1.995, 3, 4])).toBe(true);
    expect(sameRect([1, 2, 3, 4], [1.02, 2, 3, 4])).toBe(false);
  });

  it("detects ink pixels near point and clamps bounds safely", () => {
    const ink = new Uint8Array(20 * 20);
    ink[5 * 20 + 7] = 1;
    const mask: InkMaskLike = { width: 20, height: 20, ink, vp: { transform: [1, 0, 0, 1, 0, 0], scale: 1 } };
    const id = (_m: readonly number[], x: number, y: number): [number, number] => [x, y];
    expect(inkNear(mask, 7, 5, 2, id)).toBe(true);
    expect(inkNear(mask, 10, 5, 2, id)).toBe(true);
    expect(inkNear(mask, 19, 19, 2, id)).toBe(false);
    expect(inkNear(mask, -5, -5, 2, id)).toBe(false);
  });
});

describe("v1.29 fitImageRect", () => {
  it("scales large images to fit within 65% of page and centers them", () => {
    const r = fitImageRect(2000, 1000, [0, 0, 600, 800]);
    expect(r.drawWidth).toBeCloseTo(390, 5);
    expect(r.drawHeight).toBeCloseTo(195, 5);
    expect(r.x).toBeCloseTo((600 - 390) / 2, 5);
    expect(r.y).toBeCloseTo((800 - 195) / 2, 5);
  });

  it("boosts tiny images to at least 48pt on the longest side", () => {
    const r = fitImageRect(16, 8, [0, 0, 600, 800]);
    expect(r.drawWidth).toBeCloseTo(48, 5);
    expect(r.drawHeight).toBeCloseTo(24, 5);
  });
});
