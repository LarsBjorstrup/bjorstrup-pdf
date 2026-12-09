import { describe, expect, it } from "vitest";
import { DEFAULT_UI_FONT, DEFAULT_UI_FONT_SIZE, UI_FONT_SIZES, sanitizeUiFont, sanitizeUiFontSize } from "../../src/lib/uiFont";

describe("skrifttype", () => {
  it("sanitizeUiFont falder tilbage til Lars 1", () => {
    expect(DEFAULT_UI_FONT).toBe("lars1");
    expect(sanitizeUiFont("lars1")).toBe("lars1");
    expect(sanitizeUiFont("nej")).toBe("lars1");
    expect(sanitizeUiFont(undefined)).toBe("lars1");
  });
});

describe("skriftstørrelse i px (v1.11)", () => {
  it("valgene er heltal i px, og 20 px er standard", () => {
    expect(UI_FONT_SIZES).toEqual([14, 16, 18, 20, 22, 24]);
    expect(DEFAULT_UI_FONT_SIZE).toBe(20);
    for (const px of UI_FONT_SIZES) expect(Number.isInteger(px)).toBe(true);
  });

  it("sanitizeUiFontSize tager gyldige px, oversætter gamle navne og falder ellers tilbage til 20", () => {
    expect(sanitizeUiFontSize(14)).toBe(14);
    expect(sanitizeUiFontSize(24)).toBe(24);
    expect(sanitizeUiFontSize(15)).toBe(20);
    expect(sanitizeUiFontSize("20")).toBe(20);
    expect(sanitizeUiFontSize(undefined)).toBe(20);
    expect(sanitizeUiFontSize("small")).toBe(16);
    expect(sanitizeUiFontSize("normal")).toBe(20);
    expect(sanitizeUiFontSize("large")).toBe(22);
    expect(sanitizeUiFontSize("xlarge")).toBe(24);
    expect(sanitizeUiFontSize("toString")).toBe(20);
  });
});
