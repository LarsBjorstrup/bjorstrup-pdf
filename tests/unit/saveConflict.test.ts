import { mkdtemp, readFile, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { savePdf } from "../../electron/files";
import { validateSaveRequest } from "../../electron/validate";

const pdf = new TextEncoder().encode("%PDF-1.7\n%%EOF\n");

describe("review-fund 2: mtime-konflikt ved Gem", () => {
  it("validerer expectedMtimeMs kun ved save", () => {
    expect(validateSaveRequest({ path: "/tmp/a.pdf", bytes: pdf, mode: "save", expectedMtimeMs: 123 }, "linux")?.expectedMtimeMs).toBe(123);
    expect(validateSaveRequest({ path: "/tmp/a.pdf", bytes: pdf, mode: "export", expectedMtimeMs: 123 }, "linux")).toBeNull();
    expect(validateSaveRequest({ path: "/tmp/a.pdf", bytes: pdf, mode: "save", expectedMtimeMs: "x" }, "linux")).toBeNull();
  });

  it("afviser at overskrive en fil, der er ændret udefra", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "folio-unit-"));
    const target = path.join(dir, "a.pdf");
    await writeFile(target, "%PDF-1.4 original");
    const old = new Date(Date.now() - 60_000);
    await utimes(target, old, old);
    const r = await savePdf(target, pdf, old.getTime() - 5000);
    expect(r).toMatchObject({ ok: false, error: "conflict" });
    expect(await readFile(target, "latin1")).toBe("%PDF-1.4 original");
    const ok = await savePdf(target, pdf, old.getTime());
    expect(ok.ok).toBe(true);
    expect(ok.ok && typeof ok.mtimeMs).toBe("number");
  });
});
