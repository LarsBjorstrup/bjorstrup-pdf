import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { convert } from "../../modules/text/src/index";
import { limit, MAX_CHARS, MAX_LINES } from "../../modules/text/src/layout";

let tmp = "";
beforeAll(() => { tmp = mkdtempSync(path.join(os.tmpdir(), "d32-")); });
afterAll(() => { if (tmp) rmSync(tmp, { recursive: true, force: true }); });

async function run(content: string) {
  const input = path.join(tmp, "input.txt");
  writeFileSync(input, content);
  let html = "";
  const result = await convert(
    { inputPath: input, fileName: "input.txt", extension: "txt", formatId: "text", workDir: tmp, moduleDir: tmp, engineDir: null, options: { encoding: "utf-8" }, locale: "da-DK" },
    {
      run: async () => { throw new Error("not used"); },
      renderHtml: async (h) => { html = readFileSync(h, "utf8"); },
    },
  );
  return { notice: result.notice, html };
}

// Reconstruct the rendered text from the pre blocks.
function renderedLines(html: string): string[] {
  const body = html.slice(html.indexOf("<body>") + 6, html.lastIndexOf("</body>"));
  const blocks = [...body.matchAll(/<pre>\n([\s\S]*?)\n<\/pre>/g)].map((m) => m[1]!);
  return blocks.join("\n").split("\n");
}

describe("D32: number of shown lines", () => {
  it.each(["\n", "\r\n", "\r"])("counts characters cut at a line ending %j", async (nl) => {
    const line = "x".repeat(99);
    const atLimit = (line + nl).repeat(20_000);
    const r = await run(atLimit + (line + nl).repeat(10));
    expect(r.notice).toMatch(/Only the first 20,000 lines are shown\.$/);
    const shown = renderedLines(r.html);
    expect(shown.filter((l) => l === line)).toHaveLength(20_000);
    expect(shown.slice(0, 20_000).every((l) => l === line)).toBe(true);
    expect(shown).toHaveLength(20_000);
  }, 30_000);

  it.each(["\n", "\r\n"])("D32: one complete first line before a long remainder %j", async (nl) => {
    const first = "a".repeat(1_700_000);
    const r = await run(first + nl + "b".repeat(400_000) + nl);
    expect(r.notice).toMatch(/Only the first line is shown\.$/);
    expect(r.html.includes("bbb")).toBe(false);
  }, 30_000);

  it.each(["\n", "\r\n"])("does not shorten files exactly at the limits %j", async (nl) => {
    expect((await run("x".repeat(MAX_CHARS - 1) + nl)).notice).toBeUndefined();
    expect((await run("x".repeat(MAX_CHARS))).notice).toBeUndefined();
    expect((await run(("x" + nl).repeat(MAX_LINES))).notice).toBeUndefined();
    expect((await run(("x" + nl).repeat(MAX_LINES - 1) + "x")).notice).toBeUndefined();
  }, 30_000);

  it.each(["\n", "\r\n"])("distinguishes a cut at and before the character limit %j", async (nl) => {
    // The whole first line fits, and the character limit falls just before its line break.
    const before = await run("a".repeat(MAX_CHARS) + nl + "more");
    expect(before.notice).toMatch(/Only the first line is shown\.$/);
    // One character too many: the first line itself is shortened.
    const over = await run("a".repeat(MAX_CHARS + 1) + nl);
    expect(over.notice).toMatch(/Only the first line is shown, shortened\.$/);
  }, 30_000);

  it.each(["\n", "\r\n"])("counts blank lines and partial final lines %j", async (nl) => {
    // Two complete lines, one blank line, then a long unfinished line.
    const content = "first" + nl + nl + "second" + nl + "z".repeat(MAX_CHARS + 10);
    const r = await run(content);
    expect(r.notice).toMatch(/Only the first 4 lines are shown\.$/);

    // Cut immediately before the character limit ends a nearby line.
    const near = "a".repeat(MAX_CHARS - 5) + nl + "bbbbbbbbbb";
    expect((await run(near)).notice).toMatch(/Only the first line is shown\.$/);

    // The character limit falls exactly between the last character and the following line break.
    const exact = "a".repeat(10) + nl + "b".repeat(10) + nl;
    expect(limit(exact.replace(/\r\n/g, "\n"), 21, 100)).toMatchObject({ text: "a".repeat(10) + "\n" + "b".repeat(10), shortened: true, lineCount: 2, lastLineCut: false });
  }, 30_000);

  it.each(["\n", "\r\n", "\r"])("counts line-limit cuts %j", async (nl) => {
    for (const ending of ["", nl]) {
      const base = ("x" + nl).repeat(MAX_LINES - 1) + "x";
      const r = await run(base + nl + "omitted" + ending);
      expect(r.notice).toMatch(/Only the first 40,000 lines are shown\.$/);
      expect(r.html.includes("omitted")).toBe(false);
      expect(renderedLines(r.html)).toHaveLength(40_000);
    }
    // One extra empty line is still an extra line.
    expect((await run(("x" + nl).repeat(MAX_LINES) + nl)).notice).toMatch(/Only the first 40,000 lines are shown\.$/);
    // Leading and internal blank lines count.
    const blanks = nl + ("x" + nl).repeat(MAX_LINES - 2) + nl + "omitted";
    const blankResult = await run(blanks);
    expect(blankResult.notice).toMatch(/Only the first 40,000 lines are shown\.$/);
    expect(renderedLines(blankResult.html)).toHaveLength(40_000);
    expect(renderedLines(blankResult.html)[39_999]).toBe("");
  }, 30_000);

  it("returns the line count from the truncation itself", () => {
    expect(limit("", 20, 3)).toMatchObject({ text: "", shortened: false, lineCount: 0, lastLineCut: false });
    expect(limit("aaaa\nbbbb\ncccc", 10, 100)).toMatchObject({ text: "aaaa\nbbbb\n", shortened: true, lineCount: 2, lastLineCut: false });
    expect(limit("aaaa\nbbbb\ncccc", 11, 100)).toMatchObject({ text: "aaaa\nbbbb\n", shortened: true, lineCount: 2, lastLineCut: false });
    expect(limit("aaaa\nbbbb\ncccc", 12, 100)).toMatchObject({ text: "aaaa\nbbbb\ncc", shortened: true, lineCount: 3, lastLineCut: true });
    expect(limit("aaaa\n\nbbbb\ncccc", 12, 100)).toMatchObject({ text: "aaaa\n\nbbbb\n", shortened: true, lineCount: 3, lastLineCut: false });
    // The last line allowed by the line limit can itself be empty.
    expect(limit("a\n\nb", 100, 2)).toMatchObject({ text: "a\n", lines: ["a", ""], shortened: true, lineCount: 2, lastLineCut: false });
    expect(limit("a\nb\n\nc\nddddddddddddd", 14, 3)).toMatchObject({ lines: ["a", "b", ""], lineCount: 3 });
    expect(limit("a\nb\n", 100, 2)).toMatchObject({ text: "a\nb\n", shortened: false, lineCount: 2, lastLineCut: false });
    expect(limit("a\nb\nc", 100, 2)).toMatchObject({ text: "a\nb", shortened: true, lineCount: 2, lastLineCut: false });
    expect(limit("\nb\nc", 100, 2)).toMatchObject({ text: "\nb", shortened: true, lineCount: 2, lastLineCut: false });
    expect(limit("a\nb\n\n", 100, 2)).toMatchObject({ text: "a\nb", shortened: true, lineCount: 2, lastLineCut: false });
    expect(limit("a\nb\nc\nddddddddddddd", 14, 3)).toMatchObject({ text: "a\nb\nc", shortened: true, lineCount: 3, lastLineCut: false });
    // Both limits exceeded: the earlier cut decides.
    expect(limit("aaaaaaaaa\nbbbbbbbbb\nc\nd", 12, 3)).toMatchObject({ text: "aaaaaaaaa\nbb", shortened: true, lineCount: 2, lastLineCut: true });
  });
});
