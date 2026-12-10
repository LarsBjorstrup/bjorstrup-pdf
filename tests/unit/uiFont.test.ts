import { describe, expect, it } from "vitest";
import { DEFAULT_UI_FONT, DEFAULT_UI_FONT_SIZE, UI_FONT_SIZES, migrateUiFontSize, sanitizeUiFont, sanitizeUiFontSize } from "../../src/lib/uiFont";

describe("skrifttype", () => {
  it("sanitizeUiFont falder tilbage til Lars 1", () => {
    expect(DEFAULT_UI_FONT).toBe("lars1");
    expect(sanitizeUiFont("lars1")).toBe("lars1");
    expect(sanitizeUiFont("nej")).toBe("lars1");
    expect(sanitizeUiFont(undefined)).toBe("lars1");
  });
});

describe("skriftstørrelse i px (v1.11/v1.12)", () => {
  it("valgene er heltal i px, og 18 px er standard (v1.12)", () => {
    expect(UI_FONT_SIZES).toEqual([14, 16, 18, 20, 22, 24]);
    expect(DEFAULT_UI_FONT_SIZE).toBe(18);
    for (const px of UI_FONT_SIZES) expect(Number.isInteger(px)).toBe(true);
  });

  it("sanitizeUiFontSize tager gyldige px, oversætter gamle navne og falder ellers tilbage til 18", () => {
    expect(sanitizeUiFontSize(14)).toBe(14);
    expect(sanitizeUiFontSize(20)).toBe(20);
    expect(sanitizeUiFontSize(24)).toBe(24);
    expect(sanitizeUiFontSize(15)).toBe(18);
    expect(sanitizeUiFontSize("14")).toBe(18);
    expect(sanitizeUiFontSize(undefined)).toBe(18);
    expect(sanitizeUiFontSize("small")).toBe(16);
    expect(sanitizeUiFontSize("normal")).toBe(18);
    expect(sanitizeUiFontSize("large")).toBe(22);
    expect(sanitizeUiFontSize("xlarge")).toBe(24);
    expect(sanitizeUiFontSize("toString")).toBe(18);
  });

  it("migrateUiFontSize: v1.11's standard 20 uden aktivt valg bliver 18", () => {
    expect(migrateUiFontSize(20, false)).toBe(18);
    expect(migrateUiFontSize(20, true)).toBe(20);
    expect(migrateUiFontSize("normal", false)).toBe(18);
    expect(migrateUiFontSize("large", false)).toBe(22);
    expect(migrateUiFontSize("small", false)).toBe(16);
    expect(migrateUiFontSize("xlarge", false)).toBe(24);
    expect(migrateUiFontSize(14, false)).toBe(14);
    expect(migrateUiFontSize(22, false)).toBe(22);
    expect(migrateUiFontSize(15, true)).toBe(18);
    expect(migrateUiFontSize(undefined, false)).toBe(18);
  });
});
