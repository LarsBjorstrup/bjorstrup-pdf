import { describe, it, expect } from "vitest";
import { constrainBounds, overlapArea, type Rect } from "../../electron/boundsCore";

const primary: Rect = { x: 0, y: 0, width: 1920, height: 1040 };
const second: Rect = { x: 1920, y: 0, width: 1920, height: 1040 };
const min = { width: 640, height: 420 };

describe("overlapArea", () => {
  it("computes intersection area", () => {
    expect(overlapArea({ x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 5, width: 10, height: 10 })).toBe(25);
    expect(overlapArea({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 10, height: 10 })).toBe(0);
  });
});

describe("constrainBounds", () => {
  it("centers never-positioned windows on the primary display", () => {
    expect(constrainBounds({ x: null, y: null, width: 1200, height: 800 }, [primary], primary, min)).toEqual({ x: 360, y: 120, width: 1200, height: 800 });
  });

  it("keeps a window on a secondary display", () => {
    expect(constrainBounds({ x: 2000, y: 100, width: 1200, height: 800 }, [primary, second], primary, min)).toEqual({ x: 2000, y: 100, width: 1200, height: 800 });
  });

  it("recenters when the display is gone or overlap is under 50%", () => {
    expect(constrainBounds({ x: 2000, y: 100, width: 1200, height: 800 }, [primary], primary, min)).toEqual({ x: 360, y: 120, width: 1200, height: 800 });
    expect(constrainBounds({ x: 1800, y: 100, width: 1200, height: 800 }, [primary], primary, min)).toEqual({ x: 360, y: 120, width: 1200, height: 800 });
  });

  it("pulls a mostly visible window fully inside the work area", () => {
    expect(constrainBounds({ x: 1000, y: 100, width: 1200, height: 800 }, [primary], primary, min)).toEqual({ x: 720, y: 100, width: 1200, height: 800 });
  });

  it("clamps size to the work area and the minimum", () => {
    expect(constrainBounds({ x: 0, y: 0, width: 3000, height: 2000 }, [primary], primary, min)).toEqual({ x: 0, y: 0, width: 1920, height: 1040 });
    expect(constrainBounds({ x: 100, y: 100, width: 100, height: 100 }, [primary], primary, min)).toEqual({ x: 100, y: 100, width: 640, height: 420 });
  });

  it("handles an empty display list", () => {
    expect(constrainBounds({ x: 5, y: 5, width: 1200, height: 800 }, [], primary, min)).toEqual({ x: 360, y: 120, width: 1200, height: 800 });
  });
});
