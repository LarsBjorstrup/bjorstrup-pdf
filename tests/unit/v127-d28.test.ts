import { describe, expect, it } from "vitest";
import { largestRoom, placePopup, TOOLBAR_GAP as G, type Box } from "../../src/viewer/toolbarAvoid";

const b = (left: number, top: number, w: number, h: number): Box => ({ left, top, right: left + w, bottom: top + h });
const hit = (p: Box, q: Box): boolean => p.left < q.right && p.right > q.left && p.top < q.bottom && p.bottom > q.top;
const within = (p: Box, q: Box): boolean => p.left >= q.left - 0.5 && p.right <= q.right + 0.5 && p.top >= q.top - 0.5 && p.bottom <= q.bottom + 0.5;
function placed(pop: Box, anchor: Box, obs: Box[], bounds: Box, keep: Box[] = []): Box {
  const d = placePopup(pop, anchor, obs, bounds, keep);
  return b(pop.left + d.x, pop.top + d.y, pop.right - pop.left, pop.bottom - pop.top);
}

describe("D28: menuer og popups fra dokumentet holdes synlige (v1.27)", () => {
  const view = b(0, 0, 1000, 800);
  const pill = b(300, 730, 400, 50);

  it("bliver på den naturlige plads, når den er fri", () => {
    expect(placePopup(b(400, 300, 40, 160), b(400, 260, 80, 34), [pill], view)).toEqual({ x: 0, y: 0 });
  });
  it("åbner over ankeret, når pillen er i vejen", () => {
    const r = placed(b(400, 640, 40, 160), b(400, 600, 80, 34), [pill], view);
    expect(r.bottom).toBe(600 - G);
  });
  it("bliver, hvor den er, når ankeret er rullet ud af syne", () => {
    expect(placePopup(b(400, 900, 40, 160), b(400, 860, 80, 34), [pill], view)).toEqual({ x: 0, y: 0 });
  });
  it("finder en fri plads overalt i flere vinduesstørrelser", () => {
    for (const [w, h] of [[1400, 900], [1024, 650], [800, 550], [640, 370]]) {
      const v = b(0, 0, w, h);
      const obs = [b(w / 2 - 200, h - 70, 400, 50), b(w / 2 - 120, h - 130, 240, 40)];
      if (w <= 900) obs.push(b(0, 0, 168, h));
      for (let x = -20; x < w; x += 37) for (let y = -10; y < h; y += 29) {
        const a = b(x, y, 80, 34);
        const r = placed(b(x, y + 38, 40, 170), a, obs, v);
        expect(within(r, v) && !obs.some((o) => hit(r, o)), w + "x" + h + " ved " + x + "," + y).toBe(true);
      }
    }
  });
  it("holder notens ikon frit", () => {
    const icon = b(980, 700, 20, 20);
    const r = placed(b(1005, 700, 200, 120), icon, [pill], view, [icon]);
    expect(within(r, view)).toBe(true);
    expect(hit(r, icon)).toBe(false);
  });
  it("finder den største frie flade til en for stor note", () => {
    const r = largestRoom([pill, b(0, 0, 168, 800)], view);
    expect(r).toEqual({ left: 168 + G, top: 0, right: 1000, bottom: 730 - G });
  });
});
