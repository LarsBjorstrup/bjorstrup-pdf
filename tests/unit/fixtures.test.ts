import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../fixtures");

describe("F3: fixtures er byte-identiske", () => {
  it("sha256.txt matcher de genererede PDF-filer", () => {
    const lines = readFileSync(path.join(dir, "sha256.txt"), "utf8").trim().split("\n");
    expect(lines.length).toBeGreaterThanOrEqual(5);
    for (const line of lines) {
      const [sum, name] = line.split(/\s+/);
      const actual = createHash("sha256").update(readFileSync(path.join(dir, name))).digest("hex");
      expect(actual, name).toBe(sum);
    }
  });
});
