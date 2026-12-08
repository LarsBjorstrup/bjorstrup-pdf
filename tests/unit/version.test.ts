import { describe, expect, it } from "vitest";
import { displayVersion } from "../../src/lib/version";
import pkg from "../../package.json";

describe("displayVersion (v1.09)", () => {
  it("viser programversion som Lars' vX.YY", () => {
    expect(displayVersion("1.0.8")).toBe("1.08");
    expect(displayVersion("1.0.9")).toBe("1.09");
    expect(displayVersion("1.0.10")).toBe("1.10");
    expect(displayVersion("2.0.1")).toBe("2.01");
    expect(displayVersion("1.2.3")).toBe("1.2.3");
  });
  it("pakken har version 1.0.10 (vises som 1.10)", () => {
    expect(pkg.version).toBe("1.0.10");
    expect(displayVersion(pkg.version)).toBe("1.10");
  });
});
