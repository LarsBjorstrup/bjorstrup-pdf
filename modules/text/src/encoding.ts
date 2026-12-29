// Charset detection and decoding for the plain-text module. No dependencies.

export interface EncodingChoice { value: string; label: string }

export const ENCODINGS: EncodingChoice[] = [
  { value: "utf-8", label: "UTF-8" },
  { value: "windows-1252", label: "Western European (Windows-1252)" },
  { value: "iso-8859-15", label: "Western European (ISO-8859-15)" },
  { value: "utf-16le", label: "UTF-16 LE (Windows “Unicode”)" },
  { value: "utf-16be", label: "UTF-16 BE" },
  { value: "ibm850", label: "DOS Western European (CP850)" },
  { value: "ibm865", label: "DOS Nordic (CP865)" },
  { value: "macintosh", label: "Mac Roman" },
  { value: "windows-1250", label: "Central European (Windows-1250)" },
  { value: "windows-1257", label: "Baltic (Windows-1257)" },
  { value: "windows-1251", label: "Cyrillic (Windows-1251)" },
  { value: "windows-1253", label: "Greek (Windows-1253)" },
  { value: "windows-1254", label: "Turkish (Windows-1254)" },
  { value: "shift_jis", label: "Japanese (Shift JIS)" },
  { value: "gbk", label: "Chinese Simplified (GBK)" },
  { value: "big5", label: "Chinese Traditional (Big5)" },
  { value: "euc-kr", label: "Korean (EUC-KR)" },
];

export const encodingLabel = (value: string): string => ENCODINGS.find((e) => e.value === value)?.label ?? value;

// TextDecoder does not know the DOS code pages, which older Danish files often use.
const DOS: Record<string, string> = {
  ibm850: "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00ad±‗¾¶§÷¸°¨·¹³²■\u00a0",
  ibm865: "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø₧ƒáíóúñÑªº¿⌐¬½¼¡«¤░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0",
};

export function bomOf(b: Uint8Array): { encoding: string; length: number } | null {
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return { encoding: "utf-8", length: 3 };
  if (b[0] === 0xff && b[1] === 0xfe) return { encoding: "utf-16le", length: 2 };
  if (b[0] === 0xfe && b[1] === 0xff) return { encoding: "utf-16be", length: 2 };
  return null;
}

/** UTF-16 without BOM: in Latin text nearly every second byte is zero. */
export function sniffUtf16(b: Uint8Array): "utf-16le" | "utf-16be" | null {
  const n = Math.min(b.length, 65536) & ~1;
  if (n < 4) return null;
  let evenZero = 0;
  let oddZero = 0;
  let bothZero = 0;
  for (let i = 0; i < n; i += 2) {
    if (b[i] === 0 && b[i + 1] === 0) bothZero++;
    else if (b[i] === 0) evenZero++;
    else if (b[i + 1] === 0) oddZero++;
  }
  const pairs = n / 2;
  if (bothZero > pairs * 0.05) return null;
  if (oddZero >= pairs * 0.3 && evenZero <= oddZero * 0.1) return "utf-16le";
  if (evenZero >= pairs * 0.3 && oddZero <= evenZero * 0.1) return "utf-16be";
  return null;
}

/** Counts valid multi-byte UTF-8 sequences and invalid bytes. A sequence cut off at the end is tolerated when truncated. */
export function utf8Stats(b: Uint8Array, truncated = false): { multi: number; invalid: number } {
  let multi = 0;
  let invalid = 0;
  for (let i = 0; i < b.length; i++) {
    const c = b[i]!;
    if (c < 0x80) continue;
    let need: number;
    let lo = 0x80;
    let hi = 0xbf;
    if (c >= 0xc2 && c <= 0xdf) need = 1;
    else if (c >= 0xe0 && c <= 0xef) {
      need = 2;
      if (c === 0xe0) lo = 0xa0;
      if (c === 0xed) hi = 0x9f;
    } else if (c >= 0xf0 && c <= 0xf4) {
      need = 3;
      if (c === 0xf0) lo = 0x90;
      if (c === 0xf4) hi = 0x8f;
    } else {
      invalid++;
      continue;
    }
    let ok = true;
    for (let k = 1; k <= need; k++) {
      const d = b[i + k];
      if (d === undefined) {
        if (truncated) return { multi, invalid };
        ok = false;
        break;
      }
      if (d < lo || d > hi) {
        ok = false;
        break;
      }
      lo = 0x80;
      hi = 0xbf;
    }
    if (ok) {
      multi++;
      i += need;
    } else invalid++;
  }
  return { multi, invalid };
}

const isAsciiLetter = (c: number | undefined): boolean => c !== undefined && ((c | 0x20) >= 0x61 && (c | 0x20) <= 0x7a);
// æ, ø, å (and capitals) in the DOS code pages sit inside words, where Windows-1252 has symbols or control codes.
const DOS_NORDIC = new Set([0x86, 0x8f, 0x91, 0x92, 0x9b, 0x9d]);

function looksLikeDosNordic(b: Uint8Array): boolean {
  let dos = 0;
  let sure = 0;
  let win = 0;
  let other = 0;
  for (let i = 0; i < b.length; i++) {
    const c = b[i]!;
    if (c < 0x80) continue;
    if (DOS_NORDIC.has(c) && (isAsciiLetter(b[i - 1]) || isAsciiLetter(b[i + 1]))) {
      dos++;
      // 0x91 and 0x92 are also curly quotes in Windows-1252 ("don’t"), so they do not count as proof.
      if (c !== 0x91 && c !== 0x92) sure++;
    }
    else if (c >= 0xc0) win++;
    else other++;
  }
  return sure >= 1 && dos >= 2 && win === 0 && other <= dos;
}

export function detectEncoding(b: Uint8Array, truncated = false): string {
  const bom = bomOf(b);
  if (bom) return bom.encoding;
  const u16 = sniffUtf16(b);
  if (u16) return u16;
  const { multi, invalid } = utf8Stats(b, truncated);
  // A few damaged bytes in an otherwise clear UTF-8 file should not turn every æøå into mojibake.
  if (invalid === 0 || (multi >= 20 && multi >= invalid * 20)) return "utf-8";
  if (looksLikeDosNordic(b)) return "ibm850";
  return "windows-1252";
}

export function decode(b: Uint8Array, encoding: string): string {
  const bom = bomOf(b);
  const body = bom && bom.encoding === encoding ? b.subarray(bom.length) : b;
  const table = DOS[encoding];
  if (table) {
    const parts: string[] = [];
    for (let i = 0; i < body.length; i += 8192) {
      const chunk = body.subarray(i, i + 8192);
      const codes = new Array<number>(chunk.length);
      for (let k = 0; k < chunk.length; k++) {
        const c = chunk[k]!;
        codes[k] = c < 0x80 ? c : table.charCodeAt(c - 0x80);
      }
      parts.push(String.fromCharCode(...codes));
    }
    return parts.join("");
  }
  return new TextDecoder(encoding, { ignoreBOM: true }).decode(body);
}

/** Binary data disguised as .txt: many control characters in the first part. */
export function looksBinary(text: string): boolean {
  const n = Math.min(text.length, 65536);
  if (n === 0) return false;
  let bad = 0;
  for (let i = 0; i < n; i++) {
    const c = text.charCodeAt(i);
    if (c === 0) bad += 4;
    else if ((c < 32 && c !== 9 && c !== 10 && c !== 12 && c !== 13 && c !== 27 && c !== 26 && c !== 11 && c !== 8) || (c >= 0x7f && c < 0xa0)) bad++;
  }
  return bad > Math.max(3, n * 0.1);
}

/** Clearly not text in any encoding: many zero bytes. */
export function isMostlyBinary(text: string): boolean {
  const n = Math.min(text.length, 65536);
  let zeros = 0;
  for (let i = 0; i < n; i++) if (text.charCodeAt(i) === 0) zeros++;
  return zeros > n * 0.05;
}
