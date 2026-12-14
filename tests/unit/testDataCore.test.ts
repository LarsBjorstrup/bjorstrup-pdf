import { describe, expect, it } from "vitest";
import { MOVED_PATHS, TEST_DATA_ROOT_DEFAULT, isOnC, testDataPaths, testDataRoot } from "../../electron/testDataCore";

describe("testbygningens data ligger aldrig på C: (v1.13)", () => {
  it("standardroden er under D:\\GoogleDrev\\Grok", () => {
    expect(TEST_DATA_ROOT_DEFAULT.startsWith("D:\\GoogleDrev\\Grok\\")).toBe(true);
    expect(testDataRoot({})).toBe(TEST_DATA_ROOT_DEFAULT);
  });
  it("en C:-sti i miljøvariablen afvises", () => {
    expect(testDataRoot({ BJPDF_TEST_DATA_ROOT: "C:\\Users\\x" })).toBe(TEST_DATA_ROOT_DEFAULT);
    expect(testDataRoot({ BJPDF_TEST_DATA_ROOT: "relativ" })).toBe(TEST_DATA_ROOT_DEFAULT);
    expect(testDataRoot({ BJPDF_TEST_DATA_ROOT: "E:\\Test" })).toBe("E:\\Test");
  });
  it("alle flyttede stier ligger under roden og ikke på C:", () => {
    const p = testDataPaths(TEST_DATA_ROOT_DEFAULT);
    for (const k of MOVED_PATHS) {
      expect(p[k].startsWith(TEST_DATA_ROOT_DEFAULT + "\\")).toBe(true);
      expect(isOnC(p[k])).toBe(false);
    }
  });
});
