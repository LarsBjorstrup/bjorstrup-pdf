import { describe, expect, it } from "vitest";
import {
  KEY_STEP,
  KEY_STEP_LARGE,
  LIBRARY_SPLIT,
  MIN_CONTENT_WIDTH,
  SIDEBAR_SPLIT,
  clamp,
  clampWidth,
  collapseThreshold,
  dragState,
  keyboardStep,
  maxWidthFor,
  reopenWidth,
  sanitizeStoredOpen,
  sanitizeStoredWidth,
  toggleState,
  widthFromPointer,
} from "../../src/lib/splitter";

describe("skillelinje: grænser (v1.12)", () => {
  it("clamp og clampWidth", () => {
    expect(clamp(50, 100, 200)).toBe(100);
    expect(clamp(250, 100, 200)).toBe(200);
    expect(clamp(150, 100, 200)).toBe(150);
    expect(clamp(150, 100, 80)).toBe(100); // max under min: min vinder
    expect(clampWidth(150.6, 100, 200)).toBe(151);
    expect(clampWidth(Number.NaN, 100, 200)).toBe(100);
  });

  it("maxWidthFor følger vinduet og efterlader mindst 320 px til visningen", () => {
    expect(maxWidthFor(1600, SIDEBAR_SPLIT)).toBe(520); // v1.24: loft 520 px
    expect(maxWidthFor(1000, SIDEBAR_SPLIT)).toBe(500); // v1.24: halvdelen af vinduet
    expect(maxWidthFor(560, SIDEBAR_SPLIT)).toBe(240); // 560 - 320
    expect(maxWidthFor(400, SIDEBAR_SPLIT)).toBe(80); // 400 - 320 (v1.24: min er 60)
    expect(maxWidthFor(2000, LIBRARY_SPLIT)).toBe(560);
    expect(maxWidthFor(800, LIBRARY_SPLIT)).toBe(440);
    expect(maxWidthFor(1000, SIDEBAR_SPLIT, MIN_CONTENT_WIDTH + 340)).toBe(340);
    expect(maxWidthFor(Number.NaN, SIDEBAR_SPLIT)).toBe(SIDEBAR_SPLIT.min);
  });
});

describe("skillelinje: træk og sammenfoldning", () => {
  it("tærsklen er halvdelen af mindstebredden", () => {
    expect(collapseThreshold(140)).toBe(70);
    expect(widthFromPointer(69, 140, 480)).toBeNull();
    expect(widthFromPointer(70, 140, 480)).toBe(140);
    expect(widthFromPointer(100, 140, 480)).toBe(140);
    expect(widthFromPointer(300, 140, 480)).toBe(300);
    expect(widthFromPointer(900, 140, 480)).toBe(480);
    expect(widthFromPointer(Number.NaN, 140, 480)).toBeNull();
  });

  it("sammenfoldet bevarer den sidste åbne bredde; genåbning ved max(min, markør)", () => {
    expect(dragState(10, 260, 140, 480)).toEqual({ open: false, width: 260 });
    expect(dragState(90, 260, 140, 480)).toEqual({ open: true, width: 140 });
    expect(dragState(250, 260, 140, 480)).toEqual({ open: true, width: 250 });
  });

  it("reopenWidth og toggleState", () => {
    expect(reopenWidth(260, 140, 480)).toBe(260);
    expect(reopenWidth(600, 140, 480)).toBe(480);
    expect(reopenWidth(20, 140, 480)).toBe(140);
    expect(toggleState({ open: true, width: 200 }, 140, 480)).toEqual({ open: false, width: 200 });
    expect(toggleState({ open: false, width: 200 }, 140, 480)).toEqual({ open: true, width: 200 });
  });
});

describe("skillelinje: tastatur", () => {
  const s = { open: true, width: 200 };

  it("pile ±16 (Shift ±64) inden for grænserne", () => {
    expect(keyboardStep(s, "ArrowRight", false, 140, 480)).toEqual({ open: true, width: 200 + KEY_STEP });
    expect(keyboardStep(s, "ArrowLeft", false, 140, 480)).toEqual({ open: true, width: 184 });
    expect(keyboardStep(s, "ArrowRight", true, 140, 480)).toEqual({ open: true, width: 200 + KEY_STEP_LARGE });
    expect(keyboardStep(s, "ArrowLeft", true, 140, 480)).toEqual({ open: true, width: 140 });
    expect(keyboardStep({ open: true, width: 470 }, "ArrowRight", false, 140, 480)).toEqual({ open: true, width: 480 });
  });

  it("Home folder sammen, End = max, Enter skifter, mellemrum genåbner", () => {
    const closed = { open: false, width: 200 };
    expect(keyboardStep(s, "Home", false, 140, 480)).toEqual({ open: false, width: 200 });
    expect(keyboardStep(s, "End", false, 140, 480)).toEqual({ open: true, width: 480 });
    expect(keyboardStep(s, "Enter", false, 140, 480)).toEqual({ open: false, width: 200 });
    expect(keyboardStep(closed, "Enter", false, 140, 480)).toEqual({ open: true, width: 200 });
    expect(keyboardStep(closed, " ", false, 140, 480)).toEqual({ open: true, width: 200 });
    expect(keyboardStep(s, " ", false, 140, 480)).toEqual(s);
    expect(keyboardStep(closed, "ArrowRight", false, 140, 480)).toEqual({ open: true, width: 140 });
    expect(keyboardStep(closed, "ArrowLeft", false, 140, 480)).toEqual(closed);
  });

  it("andre taster håndteres ikke (globale genveje virker videre)", () => {
    expect(keyboardStep(s, "b", false, 140, 480)).toBeNull();
    expect(keyboardStep(s, "PageDown", false, 140, 480)).toBeNull();
    expect(keyboardStep(s, "Escape", false, 140, 480)).toBeNull();
  });
});

describe("skillelinje: gemte værdier", () => {
  it("sanitizeStoredWidth tager kun endelige tal inden for grænserne", () => {
    expect(sanitizeStoredWidth(260, SIDEBAR_SPLIT)).toBe(260);
    expect(sanitizeStoredWidth(260.4, SIDEBAR_SPLIT)).toBe(260);
    expect(sanitizeStoredWidth(100, SIDEBAR_SPLIT)).toBe(100); // v1.24: 100 px er nu en gyldig bredde
    expect(sanitizeStoredWidth(40, SIDEBAR_SPLIT)).toBe(SIDEBAR_SPLIT.fallback);
    expect(sanitizeStoredWidth(9000, SIDEBAR_SPLIT)).toBe(SIDEBAR_SPLIT.fallback);
    expect(sanitizeStoredWidth(Number.NaN, SIDEBAR_SPLIT)).toBe(SIDEBAR_SPLIT.fallback);
    expect(sanitizeStoredWidth(Number.POSITIVE_INFINITY, SIDEBAR_SPLIT)).toBe(SIDEBAR_SPLIT.fallback);
    expect(sanitizeStoredWidth("260", SIDEBAR_SPLIT)).toBe(SIDEBAR_SPLIT.fallback);
    expect(sanitizeStoredWidth(null, LIBRARY_SPLIT)).toBe(LIBRARY_SPLIT.fallback);
    expect(sanitizeStoredWidth(500, LIBRARY_SPLIT)).toBe(500);
    expect(SIDEBAR_SPLIT.fallback).toBe(184);
  });

  it("sanitizeStoredOpen: kun booleans, ellers åben", () => {
    expect(sanitizeStoredOpen(false)).toBe(false);
    expect(sanitizeStoredOpen(true)).toBe(true);
    expect(sanitizeStoredOpen("false")).toBe(true);
    expect(sanitizeStoredOpen(undefined)).toBe(true);
  });
});
