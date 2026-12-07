import { describe, expect, it } from "vitest";
import { isSpaceKey, panScroll, spacePanAllowed, type SpaceKeyContext } from "../../src/viewer/spacePan";

const base: SpaceKeyContext = {
  key: " ", code: "Space", ctrlKey: false, altKey: false, metaKey: false, isComposing: false,
  docOpen: true, textEntry: false, inDialog: false, inViewer: true,
};

describe("Ø7 mellemrum = flyt", () => {
  it("genkender mellemrum", () => {
    expect(isSpaceKey({ key: " ", code: "Space" })).toBe(true);
    expect(isSpaceKey({ key: " ", code: "" })).toBe(true);
    expect(isSpaceKey({ key: "a", code: "KeyA" })).toBe(false);
  });
  it("starter i dokumentvisningen med åbent dokument", () => {
    expect(spacePanAllowed(base)).toBe(true);
  });
  it("starter ikke i tekstfelt, søgefelt, contentEditable eller dialog", () => {
    expect(spacePanAllowed({ ...base, textEntry: true })).toBe(false);
    expect(spacePanAllowed({ ...base, inDialog: true })).toBe(false);
  });
  it("starter ikke uden dokument, uden for visningen, med modifikator eller under IME", () => {
    expect(spacePanAllowed({ ...base, docOpen: false })).toBe(false);
    expect(spacePanAllowed({ ...base, inViewer: false })).toBe(false);
    expect(spacePanAllowed({ ...base, ctrlKey: true })).toBe(false);
    expect(spacePanAllowed({ ...base, altKey: true })).toBe(false);
    expect(spacePanAllowed({ ...base, metaKey: true })).toBe(false);
    expect(spacePanAllowed({ ...base, isComposing: true })).toBe(false);
    expect(spacePanAllowed({ ...base, key: "a", code: "KeyA" })).toBe(false);
  });
  it("træk flytter modsat musen og holdes inden for grænserne", () => {
    expect(panScroll({ left: 100, top: 200 }, { dx: 30, dy: -50 }, { left: 500, top: 1000 })).toEqual({ left: 70, top: 250 });
    expect(panScroll({ left: 10, top: 10 }, { dx: 100, dy: 100 }, { left: 500, top: 1000 })).toEqual({ left: 0, top: 0 });
    expect(panScroll({ left: 490, top: 990 }, { dx: -100, dy: -100 }, { left: 500, top: 1000 })).toEqual({ left: 500, top: 1000 });
    expect(panScroll({ left: 0, top: 0 }, { dx: -100, dy: -100 }, { left: -5, top: 0 })).toEqual({ left: 0, top: 0 });
  });
});
