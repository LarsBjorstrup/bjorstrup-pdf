import { describe, expect, it } from "vitest";
import { isForeignTextEntry } from "../../src/viewer/textEntry";
import { placeToolbar, toLocal, TOOLBAR_GAP as G, type Box, type Vec } from "../../src/viewer/toolbarAvoid";

const outside = { closest: () => null };
const inLayer = { closest: (s: string) => (s === ".annotationEditorLayer" ? {} : null) };
const input = (type?: string) => ({ tagName: "INPUT", type, ...outside });
const box = (left: number, top: number, right: number, bottom: number): Box => ({ left, top, right, bottom });

function expectVec(v: Vec | null, x: number, y: number): void {
  expect(v).not.toBeNull();
  expect(v?.x).toBeCloseTo(x, 9);
  expect(v?.y).toBeCloseTo(y, 9);
}

describe("D15: appens tekstfelter er fredet for pdf.js (v1.26)", () => {
  it("tekstagtige input-typer, også search, er tekstfelter", () => {
    for (const t of ["text", "search", "password", "url", "email", "tel", "number"]) expect(isForeignTextEntry(input(t)), t).toBe(true);
    expect(isForeignTextEntry(input())).toBe(true);
    expect(isForeignTextEntry(input("SEARCH"))).toBe(true);
  });
  it("range, checkbox, radio, color, file og knapper spærres ikke (Ctrl+Z efter penneskyderen)", () => {
    for (const t of ["range", "checkbox", "radio", "color", "file", "button", "submit", "reset", "image"]) {
      expect(isForeignTextEntry(input(t)), t).toBe(false);
    }
    expect(isForeignTextEntry({ tagName: "BUTTON", ...outside })).toBe(false);
  });
  it("textarea, select og contenteditable er tekstfelter", () => {
    expect(isForeignTextEntry({ tagName: "TEXTAREA", ...outside })).toBe(true);
    expect(isForeignTextEntry({ tagName: "textarea", ...outside })).toBe(true);
    expect(isForeignTextEntry({ tagName: "SELECT", ...outside })).toBe(true);
    expect(isForeignTextEntry({ tagName: "DIV", isContentEditable: true, ...outside })).toBe(true);
    expect(isForeignTextEntry({ tagName: "DIV", isContentEditable: false, ...outside })).toBe(false);
  });
  it("pdf.js' fritekst-editor i .annotationEditorLayer behandles som før", () => {
    expect(isForeignTextEntry({ tagName: "DIV", isContentEditable: true, ...inLayer })).toBe(false);
    expect(isForeignTextEntry({ tagName: "INPUT", type: "search", ...inLayer })).toBe(false);
  });
  it("ikke-elementer er ikke tekstfelter", () => {
    for (const v of [null, undefined, {}, { nodeType: 9 }, "INPUT", 42]) expect(isForeignTextEntry(v)).toBe(false);
  });
});

describe("D19: værktøjslinjen undviger .tool-pill og .toast (v1.26)", () => {
  const bounds = box(0, 0, 800, 600);
  const editor = box(300, 400, 500, 480);
  const bar = box(380, 486, 500, 518); // naturlig: under annotationen, højrestillet, 120 × 32

  it("bliver på den naturlige plads, når den er fri (også med afstand)", () => {
    expect(placeToolbar(bar, editor, [box(0, 500, 100, 548)], bounds)).toEqual({ x: 0, y: 0 });
    expect(placeToolbar(bar, editor, [box(250, 518 + G + 4, 550, 576)], bounds)).toEqual({ x: 0, y: 0 });
    expect(placeToolbar(bar, editor, [], bounds)).toEqual({ x: 0, y: 0 });
  });
  it("flyttes helst over annotationen, også når den kun er for tæt på", () => {
    const want = { x: 0, y: 400 - G - 32 - 486 };
    expect(placeToolbar(bar, editor, [box(250, 500, 550, 548)], bounds)).toEqual(want);
    expect(placeToolbar(bar, editor, [box(250, 518 + G - 3, 550, 569)], bounds)).toEqual(want);
  });
  it("ved siden af (højre), når der ikke er plads over", () => {
    const e = box(300, 20, 500, 100);
    const b = box(380, 106, 500, 138);
    expect(placeToolbar(b, e, [box(250, 120, 550, 168)], bounds)).toEqual({ x: 500 + G - 380, y: 68 - 106 });
  });
  it("til venstre, når højre side er uden for containeren", () => {
    const e = box(650, 20, 790, 100);
    const b = box(670, 106, 790, 138);
    expect(placeToolbar(b, e, [box(600, 120, 800, 168)], bounds)).toEqual({ x: 650 - G - 120 - 670, y: 68 - 106 });
  });
  it("lige over forhindringerne (pille og besked stablet), når der ikke er plads ved annotationen", () => {
    const e = box(0, 10, 800, 300);
    const b = box(680, 306, 800, 338);
    const pill = box(600, 320, 800, 368);
    const toast = box(620, 270, 800, 310);
    const want = { x: 0, y: 270 - G - 32 - 306 };
    expect(placeToolbar(b, e, [pill, toast], bounds)).toEqual(want);
    expect(placeToolbar(b, e, [toast, pill], bounds)).toEqual(want);
  });
  it("bliver, hvor den er, når ingen plads er fri", () => {
    expect(placeToolbar(bar, editor, [box(0, 0, 800, 600)], bounds)).toEqual({ x: 0, y: 0 });
  });
  it("holdes inden for den synlige container", () => {
    const e = box(0, 400, 60, 480);
    const b = box(-60, 486, 60, 518);
    expect(placeToolbar(b, e, [box(0, 500, 300, 548)], bounds)).toEqual({ x: 60, y: 400 - G - 32 - 486 });
  });
});

describe("D19: skærmforskydning til offset parentens koordinater", () => {
  it("uden transformation", () => expectVec(toLocal({ x: 1, y: 0 }, { x: 0, y: 1 }, { x: 10, y: -5 }), 10, -5));
  it("drejet 90°", () => expectVec(toLocal({ x: 0, y: 1 }, { x: -1, y: 0 }, { x: 10, y: 0 }), 0, -10));
  it("drejet 180° og skaleret 2", () => expectVec(toLocal({ x: -2, y: 0 }, { x: 0, y: -2 }, { x: 10, y: 4 }), -5, -2));
  it("udartede akser giver null", () => expect(toLocal({ x: 1, y: 1 }, { x: 2, y: 2 }, { x: 1, y: 0 })).toBeNull());
});
