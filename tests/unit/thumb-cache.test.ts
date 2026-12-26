// v1.24: miniaturecachen og loftet over lærredets pixelareal.
import { describe, expect, it } from "vitest";
import { ThumbCache } from "../../src/lib/thumbLayout";
import { MAX_RENDER_PIXELS, capRenderWidth } from "../../src/lib/thumbLayout";

function fakeCanvas(w: number, h: number, connected = false): HTMLCanvasElement {
  return { width: w, height: h, isConnected: connected } as unknown as HTMLCanvasElement;
}

describe("ThumbCache (v1.24)", () => {
  it("smider de ældste ikke-viste lærreder ud, når byteloftet overskrides", () => {
    const c = new ThumbCache(100, 1000);
    const a = fakeCanvas(10, 10); // 400 byte
    const b = fakeCanvas(10, 10);
    const d = fakeCanvas(10, 10);
    c.set(1, { canvas: a, width: 10, dpr: 1 });
    c.set(2, { canvas: b, width: 10, dpr: 1 });
    c.set(3, { canvas: d, width: 10, dpr: 1 });
    expect(c.get(1)).toBeUndefined();
    expect(a.width).toBe(0);
    expect(c.get(2)).toBeDefined();
    expect(c.get(3)).toBeDefined();
  });

  it("smider aldrig det netop indsatte eller viste lærreder ud", () => {
    const c = new ThumbCache(100, 500);
    const shown1 = fakeCanvas(10, 10, true);
    const shown2 = fakeCanvas(10, 10, true);
    c.set(1, { canvas: shown1, width: 10, dpr: 1 });
    c.set(2, { canvas: shown2, width: 10, dpr: 1 });
    const fresh = fakeCanvas(10, 10, false); // endnu ikke sat ind i DOM'en
    c.set(3, { canvas: fresh, width: 10, dpr: 1 });
    expect(fresh.width).toBe(10);
    expect(shown1.width).toBe(10);
    expect(c.get(3)?.canvas).toBe(fresh);
    expect(c.size).toBe(3);
  });

  it("overholder også antalsloftet", () => {
    const c = new ThumbCache(2, 1e9);
    c.set(1, { canvas: fakeCanvas(1, 1), width: 1, dpr: 1 });
    c.set(2, { canvas: fakeCanvas(1, 1), width: 1, dpr: 1 });
    c.set(3, { canvas: fakeCanvas(1, 1), width: 1, dpr: 1 });
    expect(c.size).toBe(2);
    expect(c.get(1)).toBeUndefined();
  });
});

describe("capRenderWidth (v1.24)", () => {
  it("ændrer ikke normale sider", () => {
    expect(capRenderWidth(480, 842 / 595, 2)).toBe(480);
  });
  it("begrænser meget høje sider", () => {
    const w = capRenderWidth(640, 20, 2);
    expect(w).toBeLessThan(640);
    expect(w * 2 * w * 20 * 2).toBeLessThanOrEqual(MAX_RENDER_PIXELS * 1.001);
  });
});

describe("D1: loft over lærredets pixelareal ved ekstreme sideformater", () => {
  it("bruger sidens eget forhold 1:50, så lærredet holder sig under 4 mio. pixel", () => {
    const dpr = 1;
    const w = capRenderWidth(477, 50, dpr);
    const h = w * 50;
    expect(w * dpr * h * dpr).toBeLessThanOrEqual(MAX_RENDER_PIXELS * 1.001);
    // Med det klemte forhold 1:20 blev lærredet ca. 447 × 22350 px (ca. 10 mio. pixel).
    const clamped = capRenderWidth(477, 20, dpr);
    expect(clamped * clamped * 50).toBeGreaterThan(MAX_RENDER_PIXELS);
  });
  it("begrænser også meget brede sider (50:1)", () => {
    const w = capRenderWidth(477, 1 / 50, 2);
    expect(w).toBeGreaterThan(0);
    expect(w * 2 * w * (1 / 50) * 2).toBeLessThanOrEqual(MAX_RENDER_PIXELS * 1.001);
  });
});
