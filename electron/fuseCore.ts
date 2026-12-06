// N7 (v1.03): læser Electron-sikringerne (fuses) direkte fra programfilen.
// Bruges kun, når der er givet et fejlfindingsflag, så almindelige starter ikke læser exe'en.
// Kontrolvarianten «STYRBAR» har samme app.asar som produktet; den eneste forskel er, at
// sikringen EnableNodeCliInspectArguments er slået til i dens exe. Det er den, vi læser.
import { closeSync, openSync, readSync } from "node:fs";

export const FUSE_SENTINEL = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX";
/** Placering i sikringsrækken (FuseV1Options). */
export const FUSE_ENABLE_NODE_CLI_INSPECT = 3;

/**
 * Finder sikringsrækken i en buffer. Format: sentinel, 1 byte version (1), 1 byte længde,
 * derefter én byte pr. sikring: '0' = fra, '1' = til, 'r' = fjernet.
 * Returnerer rækken som tekst eller null.
 */
export function parseFuseWire(buf: Uint8Array): string | null {
  const sentinel = Buffer.from(FUSE_SENTINEL, "latin1");
  const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
  const i = b.indexOf(sentinel);
  if (i < 0) return null;
  const at = i + sentinel.length;
  if (at + 2 > b.length) return null;
  const version = b[at];
  const len = b[at + 1];
  if (version !== 1 || at + 2 + len > b.length) return null;
  return b.subarray(at + 2, at + 2 + len).toString("latin1");
}

/** Er sikringen slået til ('1')? Ukendt eller manglende tolkes som fra (sikker retning). */
export function fuseEnabled(wire: string | null, index: number): boolean {
  return !!wire && wire.length > index && wire[index] === "1";
}

/** Læser programfilen i bidder (med overlap) og finder sikringsrækken. Kaster aldrig. */
export function readFuseWireFromFile(file: string, chunkSize = 8 * 1024 * 1024): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(file, "r");
    const overlap = FUSE_SENTINEL.length + 64;
    const buf = Buffer.alloc(chunkSize + overlap);
    let pos = 0;
    let carry = 0;
    for (;;) {
      const n = readSync(fd, buf, carry, chunkSize, pos);
      if (n <= 0) return null;
      const view = buf.subarray(0, carry + n);
      const wire = parseFuseWire(view);
      if (wire !== null) return wire;
      pos += n;
      carry = Math.min(overlap, view.length);
      view.copyWithin(0, view.length - carry);
    }
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignoreres
      }
    }
  }
}
