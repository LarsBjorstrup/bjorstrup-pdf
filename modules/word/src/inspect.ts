// Looks at the container of a Word file before LibreOffice sees it, so damaged and
// password-protected files get a clear message and unrelated content is never guessed at.

export type WordKind = "ooxml" | "binary" | "legacy" | "rtf" | "encrypted" | "corrupt" | "toolarge" | "other";
const MAX_UNPACKED = 2 * 1024 * 1024 * 1024;
const MAX_ENTRIES = 20000;

const CFB = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const END = 0xfffffffa;

interface CfbEntry { name: string; type: number; start: number; size: number }

/** Minimal reader for the Compound File Binary container used by .doc and encrypted .docx. */
export class Cfb {
  private readonly v: DataView;
  private readonly sector: number;
  private readonly fat: number[] = [];
  readonly entries: CfbEntry[] = [];

  constructor(private readonly b: Uint8Array) {
    if (b.length < 512) throw new Error("short");
    this.v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const shift = this.v.getUint16(30, true);
    if (shift !== 9 && shift !== 12) throw new Error("sector");
    this.sector = 1 << shift;
    const maxSectors = Math.ceil(b.length / this.sector);
    const fatSectors: number[] = [];
    for (let i = 0; i < 109; i++) {
      const s = this.v.getUint32(76 + i * 4, true);
      if (s < END) fatSectors.push(s);
    }
    let difat = this.v.getUint32(68, true);
    for (let guard = 0; difat < END && guard < maxSectors && fatSectors.length < maxSectors; guard++) {
      const off = this.offset(difat);
      const per = this.sector / 4 - 1;
      for (let i = 0; i < per; i++) {
        const s = this.v.getUint32(off + i * 4, true);
        if (s < END) fatSectors.push(s);
      }
      difat = this.v.getUint32(off + per * 4, true);
    }
    for (const s of fatSectors.slice(0, maxSectors)) {
      const off = (s + 1) * this.sector;
      for (let i = 0; i < this.sector && off + i + 4 <= b.length; i += 4) this.fat.push(this.v.getUint32(off + i, true));
    }
    const dir = this.chain(this.v.getUint32(48, true), 4 * 1024 * 1024);
    const dv = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
    for (let o = 0; o + 128 <= dir.length; o += 128) {
      const len = dv.getUint16(o + 64, true);
      const type = dir[o + 66]!;
      if (!type || len < 2 || len > 64) continue;
      const name = Buffer.from(dir.buffer, dir.byteOffset + o, len - 2).toString("utf16le");
      this.entries.push({ name, type, start: dv.getUint32(o + 116, true), size: dv.getUint32(o + 120, true) });
    }
  }

  private offset(s: number): number {
    const off = (s + 1) * this.sector;
    if (off + this.sector > this.b.length) throw new Error("range");
    return off;
  }

  private chain(start: number, max: number): Uint8Array {
    const parts: Uint8Array[] = [];
    let total = 0;
    for (let s = start; s < END && total < max && parts.length <= this.fat.length; s = this.fat[s] ?? 0xfffffffe) {
      const off = (s + 1) * this.sector;
      if (off >= this.b.length) break;
      parts.push(this.b.subarray(off, off + this.sector));
      total += this.sector;
    }
    return Buffer.concat(parts);
  }

  find(name: string): CfbEntry | undefined {
    return this.entries.find((e) => e.type === 2 && e.name === name);
  }

  /** First bytes of a stream. */
  head(e: CfbEntry, n: number): Uint8Array {
    if (e.size >= 4096) return this.chain(e.start, n).subarray(0, n);
    const root = this.entries.find((x) => x.type === 5);
    if (!root) return new Uint8Array();
    const mini = this.chain(root.start, (e.start + 1) * 64);
    return mini.subarray(e.start * 64, e.start * 64 + Math.min(n, 64));
  }
}

/** The ZIP central directory, or null when the archive is damaged. */
export function zipDirectory(b: Uint8Array): { names: string[]; unpacked: number; count: number } | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
    if (v.getUint32(i, true) !== 0x06054b50) continue;
    const count = v.getUint16(i + 10, true);
    let o = v.getUint32(i + 16, true);
    let entries = count;
    const names: string[] = [];
    let unpacked = 0;
    if (count === 0xffff || o === 0xffffffff) {
      // ZIP64: the real values are in the ZIP64 end record, found through its locator just before.
      const loc = i - 20;
      if (loc < 0 || v.getUint32(loc, true) !== 0x07064b50) return null;
      const z = Number(v.getBigUint64(loc + 8, true));
      if (z < 0 || z + 56 > b.length || v.getUint32(z, true) !== 0x06064b50) return null;
      entries = Number(v.getBigUint64(z + 32, true));
      o = Number(v.getBigUint64(z + 48, true));
    }
    if (entries > MAX_ENTRIES) return { names, unpacked, count: entries };
    for (let k = 0; k < entries; k++) {
      if (o + 46 > b.length || v.getUint32(o, true) !== 0x02014b50) return null;
      const len = v.getUint16(o + 28, true);
      let size = v.getUint32(o + 24, true);
      if (size === 0xffffffff) {
        // ZIP64 extra field 0x0001: uncompressed size first, then compressed size if that was a marker.
        let e = o + 46 + len;
        const end = Math.min(b.length, e + v.getUint16(o + 30, true));
        size = -1;
        while (e + 4 <= end) {
          const id = v.getUint16(e, true);
          const n = v.getUint16(e + 2, true);
          if (id === 0x0001 && e + 12 <= end) { size = Number(v.getBigUint64(e + 4, true)); break; }
          e += 4 + n;
        }
        if (size < 0) return null;
      }
      unpacked += size;
      names.push(Buffer.from(b.buffer, b.byteOffset + o + 46, Math.min(len, b.length - o - 46)).toString("utf8"));
      o += 46 + len + v.getUint16(o + 30, true) + v.getUint16(o + 32, true);
    }
    return { names, unpacked, count: entries };
  }
  return null;
}

export function inspectWord(b: Uint8Array): WordKind {
  if (b[0] === 0x50 && b[1] === 0x4b) {
    const dir = zipDirectory(b);
    if (!dir) return "corrupt";
    if (dir.count > MAX_ENTRIES || dir.unpacked > MAX_UNPACKED) return "toolarge";
    const names = dir.names.map((n) => n.toLowerCase().replace(/\\/g, "/"));
    if (!names.includes("[content_types].xml")) return "other";
    // Spreadsheets and presentations share the container.
    if (!names.some((n) => n.startsWith("word/")) && names.some((n) => n.startsWith("xl/") || n.startsWith("ppt/"))) return "other";
    return "ooxml";
  }
  if (CFB.every((c, i) => b[i] === c)) {
    let cfb: Cfb;
    try {
      cfb = new Cfb(b);
    } catch {
      return "corrupt";
    }
    if (cfb.find("EncryptedPackage") || cfb.find("EncryptionInfo")) return "encrypted";
    const word = cfb.find("WordDocument");
    if (!word) return cfb.entries.length > 1 ? "other" : "corrupt";
    const fib = cfb.head(word, 12);
    if (fib.length < 12) return "corrupt";
    // FIB base: bit 8 of the flags word at offset 10 is fEncrypted.
    if (fib[11]! & 0x01) return "encrypted";
    return fib[0] === 0xec && fib[1] === 0xa5 ? "binary" : "legacy";
  }
  const head = Buffer.from(b.subarray(0, 8)).toString("latin1");
  // Some programs save RTF under a .doc name.
  if (head.startsWith("{\\rtf")) return "rtf";
  // Word for DOS and Word 2.
  if ((b[0] === 0xdb && b[1] === 0xa5) || (b[0] === 0x31 && b[1] === 0xbe)) return "legacy";
  return "other";
}
