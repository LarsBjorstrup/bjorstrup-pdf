import { describe, it, expect } from "vitest";
import {
  applyContrast,
  autoTrim,
  createImage,
  flipHorizontal,
  hasInk,
  removeBackground,
  rotate90,
  toGrayscale,
  type ImageLike,
} from "../../src/lib/signatureImage";

function fromPixels(width: number, height: number, pixels: number[][]): ImageLike {
  return { width, height, data: new Uint8ClampedArray(pixels.flat()) };
}

function px(img: ImageLike, x: number, y: number): number[] {
  const i = (y * img.width + x) * 4;
  return Array.from(img.data.subarray(i, i + 4));
}

describe("toGrayscale / applyContrast", () => {
  it("converts to luminance, keeps alpha and does not mutate input", () => {
    const img = fromPixels(1, 1, [[255, 0, 0, 200]]);
    expect(px(toGrayscale(img), 0, 0)).toEqual([76, 76, 76, 200]);
    expect(px(img, 0, 0)).toEqual([255, 0, 0, 200]);
  });

  it("contrast 0 is identity, 100 saturates, -100 flattens", () => {
    const img = fromPixels(2, 1, [
      [200, 200, 200, 255],
      [50, 50, 50, 255],
    ]);
    expect(Array.from(applyContrast(img, 0).data)).toEqual(Array.from(img.data));
    const hi = applyContrast(img, 100);
    expect(px(hi, 0, 0)).toEqual([255, 255, 255, 255]);
    expect(px(hi, 1, 0)).toEqual([0, 0, 0, 255]);
    expect(px(applyContrast(img, -100), 0, 0)).toEqual([128, 128, 128, 255]);
  });
});

describe("removeBackground", () => {
  it("makes paper transparent and ink opaque #1a1a1a", () => {
    const img = fromPixels(2, 1, [
      [255, 255, 255, 255],
      [0, 0, 0, 255],
    ]);
    const out = removeBackground(img, { threshold: 200, softness: 0 });
    expect(px(out, 0, 0)[3]).toBe(0);
    expect(px(out, 1, 0)).toEqual([26, 26, 26, 255]);
  });

  it("hard threshold without softness", () => {
    const img = fromPixels(2, 1, [
      [127, 127, 127, 255],
      [128, 128, 128, 255],
    ]);
    const out = removeBackground(img, { threshold: 128, softness: 0 });
    expect(px(out, 0, 0)[3]).toBe(255);
    expect(px(out, 1, 0)[3]).toBe(0);
  });

  it("linear ramp across softness", () => {
    const img = fromPixels(3, 1, [
      [128, 128, 128, 255],
      [96, 96, 96, 255],
      [160, 160, 160, 255],
    ]);
    const out = removeBackground(img, { threshold: 160, softness: 64 });
    const mid = px(out, 0, 0)[3] ?? -1;
    expect(mid).toBeGreaterThanOrEqual(127);
    expect(mid).toBeLessThanOrEqual(128);
    expect(px(out, 1, 0)[3]).toBe(255);
    expect(px(out, 2, 0)[3]).toBe(0);
  });

  it("supports custom/original ink color and respects source alpha", () => {
    const img = fromPixels(2, 1, [
      [10, 20, 90, 255],
      [0, 0, 0, 0],
    ]);
    expect(px(removeBackground(img, { threshold: 200, softness: 0, inkColor: "original" }), 0, 0)).toEqual([10, 20, 90, 255]);
    const blue = removeBackground(img, { threshold: 200, softness: 0, inkColor: [0, 0, 255] });
    expect(px(blue, 0, 0)).toEqual([0, 0, 255, 255]);
    expect(px(blue, 1, 0)[3]).toBe(0);
  });
});

describe("autoTrim / hasInk", () => {
  function withInk(points: Array<[number, number, number]>): ImageLike {
    const img = createImage(10, 10);
    for (const [x, y, a] of points) img.data.set([0, 0, 0, a], (y * 10 + x) * 4);
    return img;
  }

  it("crops to ink plus padding", () => {
    const res = autoTrim(withInk([[4, 5, 255]]), { padding: 1 });
    expect(res?.box).toEqual({ x: 3, y: 4, width: 3, height: 3 });
    expect(res?.image.width).toBe(3);
    expect(res && px(res.image, 1, 1)).toEqual([0, 0, 0, 255]);
  });

  it("clamps padding at edges with default padding 4", () => {
    expect(autoTrim(withInk([[0, 0, 255]]))?.box).toEqual({ x: 0, y: 0, width: 5, height: 5 });
  });

  it("returns null without ink and ignores faint alpha", () => {
    expect(autoTrim(createImage(5, 5))).toBeNull();
    const faint = withInk([[2, 2, 8]]);
    expect(autoTrim(faint)).toBeNull();
    expect(hasInk(faint)).toBe(false);
    expect(hasInk(withInk([[2, 2, 9]]))).toBe(true);
  });
});

describe("flipHorizontal / rotate90", () => {
  const A = [1, 2, 3, 255];
  const B = [4, 5, 6, 255];

  it("flips horizontally", () => {
    const out = flipHorizontal(fromPixels(2, 1, [A, B]));
    expect(px(out, 0, 0)).toEqual(B);
    expect(px(out, 1, 0)).toEqual(A);
  });

  it("rotates clockwise and counter-clockwise", () => {
    const img = fromPixels(2, 1, [A, B]);
    const cw = rotate90(img);
    expect([cw.width, cw.height]).toEqual([1, 2]);
    expect(px(cw, 0, 0)).toEqual(A);
    expect(px(cw, 0, 1)).toEqual(B);
    const ccw = rotate90(img, false);
    expect(px(ccw, 0, 0)).toEqual(B);
    expect(px(ccw, 0, 1)).toEqual(A);
  });

  it("four rotations are the identity", () => {
    const img = createImage(3, 2);
    for (let i = 0; i < img.data.length; i += 1) img.data[i] = (i * 37) % 256;
    let r = img;
    for (let k = 0; k < 4; k += 1) r = rotate90(r);
    expect([r.width, r.height]).toEqual([3, 2]);
    expect(Array.from(r.data)).toEqual(Array.from(img.data));
  });
});
