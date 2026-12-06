// Pure window-bounds placement (no electron imports; unit-tested).

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StoredBounds {
  x: number | null;
  y: number | null;
  width: number;
  height: number;
}

export interface PlacedBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

export function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

function sizeFor(stored: StoredBounds, area: Rect, min: { width: number; height: number }): { width: number; height: number } {
  return {
    width: Math.round(clamp(stored.width, Math.min(min.width, area.width), area.width)),
    height: Math.round(clamp(stored.height, Math.min(min.height, area.height), area.height)),
  };
}

function centeredIn(stored: StoredBounds, area: Rect, min: { width: number; height: number }): PlacedBounds {
  const size = sizeFor(stored, area, min);
  return {
    x: Math.round(area.x + (area.width - size.width) / 2),
    y: Math.round(area.y + (area.height - size.height) / 2),
    ...size,
  };
}

/**
 * Places a remembered window on the currently available displays. The window is kept on
 * the display it overlaps most when that overlap covers at least half of the window;
 * otherwise (monitor unplugged, never positioned) it is centered on the primary display.
 * Size is clamped to the chosen work area.
 */
export function constrainBounds(
  stored: StoredBounds,
  workAreas: readonly Rect[],
  primary: Rect,
  min: { width: number; height: number },
): PlacedBounds {
  if (stored.x === null || stored.y === null || workAreas.length === 0) return centeredIn(stored, primary, min);
  const rect: Rect = { x: stored.x, y: stored.y, width: stored.width, height: stored.height };
  let best: Rect | null = null;
  let bestArea = 0;
  for (const area of workAreas) {
    const overlap = overlapArea(rect, area);
    if (overlap > bestArea) {
      best = area;
      bestArea = overlap;
    }
  }
  if (!best || bestArea < 0.5 * rect.width * rect.height) return centeredIn(stored, primary, min);
  const size = sizeFor(stored, best, min);
  return {
    x: Math.round(clamp(rect.x, best.x, best.x + best.width - size.width)),
    y: Math.round(clamp(rect.y, best.y, best.y + best.height - size.height)),
    ...size,
  };
}
