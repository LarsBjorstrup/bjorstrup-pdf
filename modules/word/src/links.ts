// Removes external relationships (linked images, templates, OLE objects, sub-documents) from the
// private copy of a .docx, so the converter has nothing outside the document to fetch.
// Ordinary hyperlinks stay, because they are only followed when the user clicks them.
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

const MAX_RELS = 8 * 1024 * 1024;

function decodeXml(b: Buffer): string {
  if ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0x3c && b[1] === 0)) return b.toString("utf16le");
  if ((b[0] === 0xfe && b[1] === 0xff) || (b[0] === 0 && b[1] === 0x3c)) return new TextDecoder("utf-16be").decode(b);
  return b.toString("utf8");
}

function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n <= 0x10ffff ? String.fromCodePoint(n) : "";
    }
    return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[e] ?? "";
  });
}

/** Returns cleaned XML, or null when nothing had to change. Throws on XML that cannot be inspected safely. */
export function cleanRels(xml: string): string | null {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("dtd");
  let changed = false;
  const out = xml.replace(/<!--[\s\S]*?-->|<(?:[\w.-]+:)?Relationship\b((?:[^>"']|"[^"]*"|'[^']*')*)>/g, (tag, attrs: string | undefined) => {
    if (attrs === undefined) return tag;
    const a: Record<string, string> = {};
    for (const m of attrs.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) a[m[1]!] = unescapeXml(m[2] ?? m[3] ?? "");
    const target = (a.Target ?? "").trim();
    const external = (a.TargetMode ?? "Internal").trim().toLowerCase() !== "internal" || /^[a-z][a-z0-9+.-]*:|^[\\/]{2}/i.test(target);
    if (!external || /\/relationships\/hyperlink$/.test(a.Type ?? "")) return tag;
    changed = true;
    const id = (a.Id ?? "").replace(/[^\w.:-]/g, "");
    const type = (a.Type ?? "").replace(/[^\w.:/-]/g, "");
    return "<" + tag.slice(1, tag.length - attrs.length - 1).trim() + " Id=\"" + id + "\" Type=\"" + type + "\" Target=\"removed-external-link\"" + (tag.endsWith("/>") ? "/>" : ">");
  });
  if (!changed) return null;
  return out.replace(/^\uFEFF/, "").replace(/^<\?xml[^>]*\?>/, '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
}

/** Returns a copy without external relationships, the same bytes when there are none, or null if unreadable. */
export function stripExternalLinks(b: Buffer): Buffer | null {
  try {
    let eocd = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 65535); i--) {
      if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) return null;
    let count = b.readUInt16LE(eocd + 10);
    let cdStart = b.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdStart === 0xffffffff) {
      // ZIP64: read the real values from the ZIP64 end record.
      const loc = eocd - 20;
      if (loc < 0 || b.readUInt32LE(loc) !== 0x07064b50) return null;
      const z = Number(b.readBigUInt64LE(loc + 8));
      if (z + 56 > b.length || b.readUInt32LE(z) !== 0x06064b50) return null;
      count = Number(b.readBigUInt64LE(z + 32));
      cdStart = Number(b.readBigUInt64LE(z + 48));
      if (count > 0xffff || cdStart > 0xffffffff) return null;
    }
    const locals: Buffer[] = [];
    const centrals: Buffer[] = [];
    let offset = 0;
    let o = cdStart;
    let changed = false;
    for (let k = 0; k < count; k++) {
      const method = b.readUInt16LE(o + 10);
      const csize = b.readUInt32LE(o + 20);
      const nlen = b.readUInt16LE(o + 28);
      const elen = b.readUInt16LE(o + 30);
      const clen = b.readUInt16LE(o + 32);
      let lho = b.readUInt32LE(o + 42);
      let cs = csize;
      if (csize === 0xffffffff || b.readUInt32LE(o + 24) === 0xffffffff || lho === 0xffffffff) {
        // ZIP64 extra field 0x0001 holds the values that are stored as markers, in a fixed order.
        let e = o + 46 + nlen;
        const end = Math.min(b.length, e + elen);
        let done = false;
        while (e + 4 <= end) {
          const id = b.readUInt16LE(e);
          const n = b.readUInt16LE(e + 2);
          if (id === 0x0001) {
            let q = e + 4;
            if (b.readUInt32LE(o + 24) === 0xffffffff) q += 8;
            if (csize === 0xffffffff) { if (q + 8 > e + 4 + n) return null; cs = Number(b.readBigUInt64LE(q)); q += 8; }
            if (lho === 0xffffffff) { if (q + 8 > e + 4 + n) return null; lho = Number(b.readBigUInt64LE(q)); }
            done = true;
            break;
          }
          e += 4 + n;
        }
        if (!done || cs > 0xffffffff || lho > 0xffffffff) return null;
      }
      const name = b.subarray(o + 46, o + 46 + nlen);
      const central = Buffer.from(b.subarray(o, o + 46 + nlen + elen + clen));
      o += central.length;
      if (b.readUInt32LE(lho) !== 0x04034b50) return null;
      const start = lho + 30 + b.readUInt16LE(lho + 26) + b.readUInt16LE(lho + 28);
      let data: Buffer = b.subarray(start, start + cs);
      if (data.length !== cs) return null;
      let crc = central.readUInt32LE(16);
      let usize = central.readUInt32LE(24);
      if (usize === 0xffffffff) {
        // ZIP64 extra field 0x0001 starts with the uncompressed size. The rewritten copy stores it directly.
        let e = o - central.length + 46 + nlen;
        const end = Math.min(b.length, e + elen);
        usize = -1;
        while (e + 4 <= end) {
          const id = b.readUInt16LE(e);
          if (id === 0x0001 && e + 12 <= end) { usize = Number(b.readBigUInt64LE(e + 4)); break; }
          e += 4 + b.readUInt16LE(e + 2);
        }
        if (usize < 0 || usize > 0xffffffff) return null;
      }
      let meth = method;
      if (/\.rels$/i.test(name.toString("utf8"))) {
        if (method !== 0 && method !== 8) return null;
        const raw = method === 8 ? inflateRawSync(data, { maxOutputLength: MAX_RELS }) : data;
        const cleaned = cleanRels(decodeXml(raw));
        if (cleaned !== null) {
          const plain = Buffer.from(cleaned, "utf8");
          data = deflateRawSync(plain);
          crc = crc32(plain);
          usize = plain.length;
          meth = 8;
          changed = true;
        }
      }
      // Rewritten without data descriptors and extra fields.
      const flags = central.readUInt16LE(8) & 0x0800;
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(flags, 6);
      local.writeUInt16LE(meth, 8);
      central.copy(local, 10, 12, 16);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(data.length, 18);
      local.writeUInt32LE(usize, 22);
      local.writeUInt16LE(nlen, 26);
      const c = Buffer.concat([central.subarray(0, 46), name]);
      c.writeUInt16LE(flags, 8);
      c.writeUInt16LE(meth, 10);
      c.writeUInt32LE(crc, 16);
      c.writeUInt32LE(data.length, 20);
      c.writeUInt32LE(usize, 24);
      c.writeUInt16LE(0, 30);
      c.writeUInt16LE(0, 32);
      c.writeUInt32LE(offset, 42);
      locals.push(local, name, data);
      centrals.push(c);
      offset += 30 + nlen + data.length;
    }
    if (!changed) return b;
    const cd = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(count, 8);
    end.writeUInt16LE(count, 10);
    end.writeUInt32LE(cd.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cd, end]);
  } catch {
    return null;
  }
}
