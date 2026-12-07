import { describe, expect, it } from "vitest";
import { DEFAULT_UI_FONT, DEFAULT_UI_FONT_SIZE, LARS1_UI_FONT_SCALE, sanitizeUiFont, sanitizeUiFontSize, uiFontScale, uiFontSizeScale } from "../../src/lib/uiFont";

describe("uiFontScale (v1.07)", () => {
  it("giver 20 % kun til Lars 1", () => {
    expect(DEFAULT_UI_FONT).toBe("lars1");
    expect(LARS1_UI_FONT_SCALE).toBe(1.2);
    expect(uiFontScale("lars1")).toBe(1.2);
    expect(uiFontScale("segoe")).toBe(1);
    expect(uiFontScale("arial")).toBe(1);
    expect(uiFontScale("verdana")).toBe(1);
  });

  it("sanitizeUiFont falder tilbage til Lars 1", () => {
    expect(sanitizeUiFont("lars1")).toBe("lars1");
    expect(sanitizeUiFont("nej")).toBe("lars1");
    expect(sanitizeUiFont(undefined)).toBe("lars1");
  });
});

describe("uiFontSizeScale (v1.07)", () => {
  it("har Normal som standard og fornuftige trin", () => {
    expect(DEFAULT_UI_FONT_SIZE).toBe("normal");
    expect(uiFontSizeScale("small")).toBe(0.85);
    expect(uiFontSizeScale("normal")).toBe(1);
    expect(uiFontSizeScale("large")).toBe(1.2);
    expect(uiFontSizeScale("xlarge")).toBe(1.4);
  });

  it("sanitizeUiFontSize falder tilbage til Normal", () => {
    expect(sanitizeUiFontSize("large")).toBe("large");
    expect(sanitizeUiFontSize("nej")).toBe("normal");
    expect(sanitizeUiFontSize(undefined)).toBe("normal");
  });

  it("Lars 1-korrektionen ligger oven i brugerens størrelse", () => {
    expect(uiFontScale("lars1") * uiFontSizeScale("normal")).toBeCloseTo(1.2);
    expect(uiFontScale("lars1") * uiFontSizeScale("xlarge")).toBeCloseTo(1.68);
    expect(uiFontScale("arial") * uiFontSizeScale("xlarge")).toBeCloseTo(1.4);
  });
});
