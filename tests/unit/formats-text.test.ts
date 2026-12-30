import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { decode, detectEncoding, ENCODINGS, looksBinary } from "../../modules/text/src/encoding";
import { escapeHtml, fontSizePt, limit, MAX_SEGMENT, normalize, pageSizeFor, toHtml } from "../../modules/text/src/layout";

const DA = "Rødgrød med fløde på Ærø. Blåbær, ÆBLEGRØD og ÅL.";
const latin = (s: string): Buffer => Buffer.from(s, "latin1");
const be = (s: string): Buffer => Buffer.from(s, "utf16le").swap16();

describe("text encoding detection", () => {
  it.each<[string, Uint8Array, string]>([
    ["ascii", Buffer.from("hello"), "utf-8"],
    ["utf-8", Buffer.from(DA), "utf-8"],
    ["utf-8 bom", Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(DA)]), "utf-8"],
    ["utf-16le bom", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(DA, "utf16le")]), "utf-16le"],
    ["utf-16be bom", Buffer.concat([Buffer.from([0xfe, 0xff]), be(DA)]), "utf-16be"],
    ["utf-16le", Buffer.from(DA, "utf16le"), "utf-16le"],
    ["utf-16be", be(DA), "utf-16be"],
    ["windows-1252", latin(DA), "windows-1252"],
  ])("%s", (_n, bytes, enc) => {
    expect(detectEncoding(bytes)).toBe(enc);
    if (_n !== "ascii") expect(decode(bytes, enc)).toBe(DA);
  });
  it("short and edge cases", () => {
    expect(detectEncoding(latin("på"))).toBe("windows-1252");
    expect(detectEncoding(latin("blå"))).toBe("windows-1252");
    expect(detectEncoding(Buffer.from("blå"))).toBe("utf-8");
    expect(decode(Buffer.from([0x80, 0x93, 0x94]), "windows-1252")).toBe("€“”");
    const cutUtf8 = Buffer.from("æøå").subarray(0, 5);
    expect(detectEncoding(cutUtf8, true)).toBe("utf-8");
    expect(detectEncoding(Buffer.concat([Buffer.from(DA.repeat(10)), Buffer.from([0xff])]))).toBe("utf-8");
  });
  it("old DOS Danish files", () => {
    const dos = Buffer.from([0x52, 0x9b, 0x64, 0x20, 0x67, 0x72, 0x9b, 0x64, 0x20, 0x70, 0x86, 0x20, 0x92, 0x72, 0x9b]);
    expect(detectEncoding(dos)).toBe("ibm850");
    expect(decode(dos, "ibm850")).toBe("Rød grød på Ærø");
    expect(decode(dos, "ibm865")).toBe("Rød grød på Ærø");
    expect(detectEncoding(Buffer.from("It\x92s Peter\x92s \x91book\x92", "latin1"))).toBe("windows-1252");
    for (const e of ["ibm850", "ibm865"]) expect(decode(Uint8Array.from({ length: 128 }, (_, i) => i + 128), e)).toHaveLength(128);
  });
  it("every offered encoding decodes and matches the manifest", () => {
    const m = JSON.parse(readFileSync("modules/text/module.json", "utf8"));
    expect(m.options[0].choices.slice(1)).toEqual(ENCODINGS);
    for (const e of ENCODINGS) expect(() => decode(Buffer.from("abc "), e.value)).not.toThrow();
  });
  it("binary content", () => {
    expect(looksBinary(decode(Uint8Array.from({ length: 500 }, (_, i) => (i * 37) % 256), "windows-1252"))).toBe(true);
    expect(looksBinary(DA + "\r\n\t\f\u001a")).toBe(false);
  });
});

describe("text layout", () => {
  it("normalizes line ends and control characters", () => {
    expect(normalize("a\r\nb\rc\u001b[31md\u0000")).toBe("a\nb\ncd");
  });
  it("escapes markup", () => {
    expect(escapeHtml("<script>&")).toBe("&lt;script&gt;&amp;");
    expect(toHtml("<img src=x>", { title: "<t>", font: "mono", landscape: false })).not.toContain("<img");
  });
  it("limits size at line ends", () => {
    expect(limit("aaaa\nbbbb\ncccc", 11)).toMatchObject({ text: "aaaa\nbbbb\n", shortened: true, lineCount: 2, lastLineCut: false });
    expect(limit("a\nb\nc\nd", 100, 2)).toMatchObject({ text: "a\nb", shortened: true, lineCount: 2, lastLineCut: false });
    expect(limit("a\nb\n", 100, 2).shortened).toBe(false);
  });
  it("splits very long lines without losing text", () => {
    const html = toHtml("x".repeat(MAX_SEGMENT * 3), { title: "t", font: "mono", landscape: false });
    expect(html.match(/x+/g)!.every((s) => s.length <= MAX_SEGMENT)).toBe(true);
    expect(html.match(/x{100,}/g)!.join("")).toHaveLength(MAX_SEGMENT * 3);
  });
  it("page breaks, font size and paper", () => {
    expect(toHtml("a\fb", { title: "t", font: "sans", landscape: false })).toContain('class="pb"');
    expect(fontSizePt(["short"], false)).toBe(10);
    expect(fontSizePt(["x".repeat(300)], false)).toBe(8);
    expect(pageSizeFor("da-DK")).toBe("A4");
    expect(pageSizeFor("en-US")).toBe("Letter");
  });
});
