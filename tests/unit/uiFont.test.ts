import { describe, expect, it } from "vitest";
import { DEFAULT_UI_FONT, LARS1_UI_FONT_SCALE, sanitizeUiFont, uiFontScale } from "../../src/lib/uiFont";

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
