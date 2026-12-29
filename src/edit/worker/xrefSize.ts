/**
 * D23: Ved fuld omskrivning (FPDF_NO_INCREMENTAL) skriver PDFium en klassisk xref-tabel, hvor
 * trailerens /Size kan være større end højeste objektnummer + 1 (qpdf --check advarer).
 * Funktionen sænker /Size til højeste brugte ('n') objekt + 1, men kun når alt ser præcis ud
 * som forventet. Ellers returneres input uændret.
 *
 * Kun bytes efter xref-tabellen røres. Filens længde bevares, fordi cifre der forsvinder
 * erstattes af mellemrum ("/Size 10" -> "/Size 9 "). Derfor flytter ingen offsets, heller
 * ikke startxref. Kun filens hale og selve tabellen dekodes, aldrig hele filen.
 */

const latin1 = new TextDecoder("latin1");
/** Antal bytes fra filens slutning, hvor den sidste startxref ledes efter. */
const TAIL = 1024;
/** Trailer + startxref efter tabellen er små; mere end dette er uventet. */
const MAX_TRAILER = 64 * 1024;

export function fixTrailerSize(buf: ArrayBuffer): ArrayBuffer {
  try {
    return patchSize(buf) ?? buf;
  } catch {
    // En gemning må aldrig fejle på grund af denne kosmetiske rettelse.
    return buf;
  }
}

/** Returnerer en rettet kopi, eller null når filen skal forblive uændret. */
function patchSize(buf: ArrayBuffer): ArrayBuffer | null {
  const bytes = new Uint8Array(buf);
  const text = (from: number, len: number): string => latin1.decode(bytes.subarray(from, from + len));

  // Sidste startxref. Kun filens hale læses.
  const tailStart = Math.max(0, bytes.length - TAIL);
  const sx = /startxref[ \t\r\n]+(\d+)[ \t\r\n]+%%EOF[ \t\r\n]*$/.exec(text(tailStart, TAIL));
  if (!sx) return null;
  const start = Number(sx[1]);
  if (!Number.isSafeInteger(start) || start >= tailStart + sx.index) return null;

  // Klassisk xref-tabel læses strengt: "xref", ét eller flere afsnit og poster på 20 bytes.
  // En xref-stream ("N 0 obj") fejler allerede her.
  const head = /^xref[ \t]*(?:\r\n|\r|\n)/.exec(text(start, 16));
  if (!head) return null;
  let p = start + head[0].length;
  const entry = /\d{10} \d{5} ([nf])(?: \r| \n|\r\n)/y;
  let sections = 0;
  let maxUsed = -1;
  let maxAny = -1;
  for (;;) {
    const sub = /^(\d{1,10}) (\d{1,10})[ \t]*(?:\r\n|\r|\n)/.exec(text(p, 32));
    if (!sub) break;
    const first = Number(sub[1]);
    const count = Number(sub[2]);
    p += sub[0].length;
    if (count * 20 > bytes.length - p) return null;
    const block = text(p, count * 20);
    for (let k = 0; k < count; k++) {
      entry.lastIndex = k * 20;
      const e = entry.exec(block);
      if (!e) return null;
      if (e[1] === "n") maxUsed = Math.max(maxUsed, first + k);
      maxAny = Math.max(maxAny, first + k);
    }
    p += count * 20;
    sections++;
  }
  // Afsluttende 'f'-poster over højeste 'n'-post: rør ikke.
  if (sections === 0 || maxUsed < 1 || maxAny > maxUsed) return null;

  // Trailer direkte efter tabellen, og det skal være den sidste i filen.
  if (bytes.length - p > MAX_TRAILER) return null;
  const rest = text(p, bytes.length - p);
  const tr = /^[ \t\r\n]*trailer[ \t\r\n]*<<([\s\S]*)>>[ \t\r\n]*startxref[ \t\r\n]+(\d+)[ \t\r\n]+%%EOF[ \t\r\n]*$/.exec(rest);
  if (!tr || Number(tr[2]) !== start) return null;
  const dict = tr[1];
  if (/trailer|xref|endobj|stream|\/(?:Prev|XRefStm)(?![A-Za-z0-9])/.test(dict)) return null;

  // Præcis én direkte /Size.
  const sm = /\/Size[ \t\r\n]+(\d+)(?![\d.]|[ \t\r\n]+\d+[ \t\r\n]+R)/.exec(dict);
  if (!sm || dict.split("/Size").length !== 2) return null;
  const newSize = maxUsed + 1;
  // Kun hvis /Size er for stor. Korrekt eller for lille: rør ikke.
  if (!(Number(sm[1]) > newSize)) return null;

  // /Root er påkrævet. /Root, /Info og /Encrypt skal alle ligge under den nye størrelse.
  let hasRoot = false;
  for (const r of dict.matchAll(/\/(Root|Info|Encrypt)[ \t\r\n]+(\d+)[ \t\r\n]+\d+[ \t\r\n]+R(?![A-Za-z0-9])/g)) {
    if (Number(r[2]) >= newSize) return null;
    if (r[1] === "Root") hasRoot = true;
  }
  if (!hasRoot) return null;

  // Overskriv cifrene på stedet. Overskydende cifre bliver til mellemrum, så længden bevares.
  const digits = String(newSize).padEnd(sm[1].length, " ");
  const at = p + rest.indexOf("<<") + 2 + sm.index + sm[0].length - sm[1].length;
  const out = buf.slice(0);
  const view = new Uint8Array(out);
  for (let i = 0; i < digits.length; i++) view[at + i] = digits.charCodeAt(i);
  return out;
}
