import { describe, it, expect } from "vitest";
import { stampDeserializeRect } from "../../src/viewer/stampRect";

describe("stampDeserializeRect (omregning til pdf.js' deserialize)", () => {
  it("0 og 180 grader: kun origo trækkes fra", () => {
    expect(stampDeserializeRect([250, 300, 400, 350], 0, [100, 150])).toEqual([150, 150, 300, 200]);
    expect(stampDeserializeRect([150, 200, 300, 250], 180)).toEqual([150, 200, 300, 250]);
  });
  it("90 grader: (x1,y1) bevares, udstrækninger byttes", () => {
    expect(stampDeserializeRect([150, 200, 300, 250], 90)).toEqual([150, 200, 200, 350]);
  });
  it("270 grader: (x2,y2) bevares, udstrækninger byttes", () => {
    expect(stampDeserializeRect([250, 300, 400, 350], 270, [100, 150])).toEqual([250, 50, 300, 200]);
  });
});
