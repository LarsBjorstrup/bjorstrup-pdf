import { describe, expect, it } from "vitest";
import { hitTest } from "../../src/edit/hitTest";
import type { Bounds, ObjInfo, ObjType } from "../../src/edit/protocol";

const PAGE_AREA = 612 * 792;
const obj = (id: string, z: number, bounds: Bounds, type: ObjType = "path"): ObjInfo => ({ id, page: 0, z, type, bounds, editable: true });

describe("hitTest", () => {
  const bg = obj("bg", 0, [0, 0, 612, 792], "image");
  const a = obj("a", 1, [100, 100, 300, 300]);
  const b = obj("b", 2, [200, 200, 400, 400], "text");

  it("returns the highest z among hits", () => {
    expect(hitTest([b, a, bg], 250, 250, PAGE_AREA)?.id).toBe("b");
    expect(hitTest([a, b, bg], 150, 150, PAGE_AREA)?.id).toBe("a");
  });

  it("uses a 1 pt tolerance", () => {
    expect(hitTest([a], 99.2, 150, PAGE_AREA)?.id).toBe("a");
    expect(hitTest([a], 98.5, 150, PAGE_AREA)).toBeNull();
  });

  it("returns background objects only when nothing else is hit", () => {
    const top = obj("bgTop", 9, [0, 0, 612, 792]);
    expect(hitTest([top, a], 150, 150, PAGE_AREA)?.id).toBe("a");
    expect(hitTest([top, bg, a], 500, 600, PAGE_AREA)?.id).toBe("bgTop");
  });

  it("handles unnormalized bounds and misses", () => {
    expect(hitTest([obj("r", 0, [300, 300, 100, 100])], 150, 150, PAGE_AREA)?.id).toBe("r");
    expect(hitTest([a, b], 500, 50, PAGE_AREA)).toBeNull();
    expect(hitTest([], 1, 1, PAGE_AREA)).toBeNull();
  });

  // v1.14 (A4): objekter uden areal kan ikke vælges.
  it("ignores objects without area (an invisible 0 x 0 text object)", () => {
    const zero: ObjInfo = { id: "z", page: 0, z: 9, type: "text", bounds: [100, 100, 100, 100], editable: true };
    const real: ObjInfo = { id: "r", page: 0, z: 1, type: "text", bounds: [90, 90, 120, 110], editable: true };
    expect(hitTest([zero, real], 100, 100, 10000)?.id).toBe("r");
    expect(hitTest([zero], 100, 100, 10000)).toBeNull();
  });

  it("still selects a thin line (path with height 0)", () => {
    const line: ObjInfo = { id: "l", page: 0, z: 1, type: "path", bounds: [10, 50, 200, 50], editable: true };
    expect(hitTest([line], 100, 50, 10000)?.id).toBe("l");
  });
});
