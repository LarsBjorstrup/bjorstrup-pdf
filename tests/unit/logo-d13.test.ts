// v1.26 (D13): logoet inde i appen skal være det samme som programikonet build/icon.png,
// og build/icon.ico skal være lavet ud fra build/icon.png. Testen er ikke bundet til en bestemt
// farve, så et senere ikon (fx mørkere rød eller gradient) må gerne skiftes, bare samlet.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (p: string) => readFileSync(path.join(ROOT, p), "utf8");

interface Rgba { width: number; height: number; data: Buffer }

/** Lille PNG-læser til 8-bit RGBA uden interlacing (formatet for build/icon.png og posterne i build/icon.ico). */
function decodePng(buf: Buffer): Rgba {
  expect(buf.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  let pos = 8;
  let width = 0, height = 0;
  const idat: Buffer[] = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString("latin1");
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      expect([body[8], body[9], body[12]]).toEqual([8, 6, 0]);
    } else if (type === "IDAT") idat.push(body);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = 4, stride = width * bpp;
  const out = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[y * stride + x - bpp] : 0;
      const b = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= bpp && y > 0 ? out[(y - 1) * stride + x - bpp] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += Math.floor((a + b) / 2);
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * stride + x] = v & 0xff;
    }
  }
  return { width, height, data: out };
}

function icoFrames(buf: Buffer): { size: number; png: Buffer }[] {
  const n = buf.readUInt16LE(4);
  const frames = [];
  for (let i = 0; i < n; i++) {
    const e = 6 + 16 * i;
    const size = buf[e] || 256;
    const len = buf.readUInt32LE(e + 8), off = buf.readUInt32LE(e + 12);
    frames.push({ size, png: buf.subarray(off, off + len) });
  }
  return frames;
}

describe("D13: logoet i appen er programikonet", () => {
  const icon = read("src/components/Icon.tsx");
  const logo = icon.slice(icon.indexOf("export function Logo"));

  it("Logo viser build/icon.png som billede og tegner ikke det gamle hvide ikon med grønt hjørne", () => {
    expect(icon).toMatch(/import\s+\w+\s+from\s+"\.\.\/\.\.\/build\/icon\.png"/);
    expect(logo).toMatch(/<img[\s\S]*className="brand-mark"/);
    expect(logo).toMatch(/draggable=\{false\}/);
    expect(logo).not.toMatch(/<svg/);
    expect(icon.toUpperCase()).not.toContain("#3E7F33");
  });

  it("logoet bruges stadig på startskærmen, i topbjælken og i Om-dialogen", () => {
    for (const f of ["src/components/Library.tsx", "src/components/TitleBar.tsx", "src/components/dialogs/AboutDialog.tsx"]) {
      expect(read(f), f).toMatch(/<Logo\b/);
    }
  });

  it("build/icon.png har gennemsigtig baggrund, så logoet virker i lyst og mørkt tema", () => {
    const img = decodePng(readFileSync(path.join(ROOT, "build/icon.png")));
    expect(img.width).toBe(img.height);
    expect(img.data[3]).toBe(0);
  });

  it("build/icon.ico er lavet ud fra den aktuelle build/icon.png, så programikonet ikke glider fra logoet", () => {
    // scripts/make-icon-ico.py skriver sha256 for begge filer i build/icon-manifest.json.
    // Tjekket sker i Node, så suiten også kan køre på Windows uden Python og Pillow.
    const manifest = JSON.parse(read("build/icon-manifest.json")) as Record<string, string>;
    const sha = (f: string) => createHash("sha256").update(readFileSync(path.join(ROOT, f))).digest("hex");
    expect(sha("build/icon.png"), "build/icon.png er udskiftet uden scripts/make-icon-ico.py").toBe(manifest["icon.png"]);
    expect(sha("build/icon.ico"), "build/icon.ico er udskiftet uden scripts/make-icon-ico.py").toBe(manifest["icon.ico"]);
  });

  it("build/icon.ico har de forventede størrelser som PNG-poster", () => {
    const frames = icoFrames(readFileSync(path.join(ROOT, "build/icon.ico")));
    expect(frames.map((f) => f.size)).toEqual([16, 24, 32, 48, 64, 128, 256]);
    for (const f of frames) expect(f.png.subarray(0, 8).toString("hex"), String(f.size)).toBe("89504e470d0a1a0a");
  });
});
