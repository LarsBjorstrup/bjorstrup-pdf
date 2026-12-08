import { describe, expect, it } from "vitest";
import { PixelsPerInch } from "pdfjs-dist";
import { isSameScaleEvent } from "../../src/viewer/r10Fix";

describe("R10 årsag B: «scalechanging» uden skalaskift (v1.10)", () => {
  const u = PixelsPerInch.PDF_TO_CSS_UNITS;
  it("genkender samme skala (tilpas bredde 1,2164 sendt igen)", () => {
    const ui = { viewParameters: { realScale: 1.2163865546218489 * u } };
    expect(isSameScaleEvent(ui, 1.2163865546218489)).toBe(true);
  });
  it("et rigtigt skalaskift er ikke samme skala", () => {
    const ui = { viewParameters: { realScale: 1 * u } };
    expect(isSameScaleEvent(ui, 1.2163865546218489)).toBe(false);
    expect(isSameScaleEvent(ui, 1.01)).toBe(false);
  });
  it("uden kendt skala behandles det som et skalaskift", () => {
    expect(isSameScaleEvent({}, 1.2)).toBe(false);
    expect(isSameScaleEvent({ viewParameters: { realScale: u } }, Number.NaN)).toBe(false);
  });
});
