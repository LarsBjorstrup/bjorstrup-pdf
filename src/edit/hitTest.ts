import type { Bounds, ObjInfo } from "./protocol";

/** Objects covering more than this share of the page only win when nothing else is hit. */
export const BACKGROUND_FRACTION = 0.95;
const TOLERANCE_PT = 1;

export function boundsContain(b: Bounds, x: number, y: number, tol = 0): boolean {
  return (
    x >= Math.min(b[0], b[2]) - tol &&
    x <= Math.max(b[0], b[2]) + tol &&
    y >= Math.min(b[1], b[3]) - tol &&
    y <= Math.max(b[1], b[3]) + tol
  );
}

export function boundsArea(b: Bounds): number {
  return Math.abs(b[2] - b[0]) * Math.abs(b[3] - b[1]);
}

export function isBackground(o: ObjInfo, pageArea: number): boolean {
  return pageArea > 0 && boundsArea(o.bounds) > BACKGROUND_FRACTION * pageArea;
}

export function hitTest(objs: ObjInfo[], x: number, y: number, pageArea: number): ObjInfo | null {
  let best: ObjInfo | null = null;
  let background: ObjInfo | null = null;
  for (const o of objs) {
    if (!boundsContain(o.bounds, x, y, TOLERANCE_PT)) continue;
    if (isBackground(o, pageArea)) {
      if (!background || o.z > background.z) background = o;
    } else if (!best || o.z > best.z) {
      best = o;
    }
  }
  return best ?? background;
}
