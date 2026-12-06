import { describe, expect, it } from "vitest";
import { allowTestHooks, isCompiledTestBuild, testSavePath } from "../../electron/testModeCore";

describe("F2: testkroge i pakket app", () => {
  it("er slået fra når appen er pakket, også med BJPDF_TEST og BJPDF_TEST_SAVE_PATH sat", () => {
    const env = { BJPDF_TEST: "1", BJPDF_TEST_SAVE_PATH: "C:\\Temp\\out.pdf" };
    expect(allowTestHooks(true, env)).toBe(false);
    expect(testSavePath(true, env)).toBeUndefined();
  });

  it("er slået til i upakket app kun når BJPDF_TEST=1", () => {
    expect(allowTestHooks(false, { BJPDF_TEST: "1" })).toBe(true);
    expect(allowTestHooks(false, {})).toBe(false);
    expect(allowTestHooks(false, { BJPDF_TEST: "0" })).toBe(false);
    expect(testSavePath(false, { BJPDF_TEST: "1", BJPDF_TEST_SAVE_PATH: "/tmp/a.pdf" })).toBe("/tmp/a.pdf");
    expect(testSavePath(false, { BJPDF_TEST_SAVE_PATH: "/tmp/a.pdf" })).toBeUndefined();
  });

  it("er slået til i pakket app, når byggeflaget er sat (særskilt testbygning)", () => {
    const env = { BJPDF_TEST_SAVE_PATH: "/tmp/a.pdf" };
    expect(allowTestHooks(true, env, true)).toBe(true);
    expect(testSavePath(true, env, true)).toBe("/tmp/a.pdf");
    expect(isCompiledTestBuild()).toBe(false);
  });
});
