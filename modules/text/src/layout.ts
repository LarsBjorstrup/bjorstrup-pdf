// Turns decoded text into a self-contained HTML page for printing.

export const MAX_CHARS = 2_000_000;
export const MAX_LINES = 40_000;
/** Very long single lines are cut into separate pieces so layout stays fast. */
export const MAX_SEGMENT = 2_000;
const CHARS_PER_BLOCK = 12_000;

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ESC[c]!);

export function normalize(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    // ANSI colour sequences from logs.
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\u000b/g, "\n")
    .replace(/[\u0000-\u0008\u000e-\u001f\u007f-\u009f]/g, "");
}

/** Cut position at or before max: after a nearby separator, never inside a surrogate pair. */
function cut(s: string, max: number, sep: string): number {
  const at = s.lastIndexOf(sep, max - 1);
  if (at > max * 0.8) return at + 1;
  const c = s.charCodeAt(max - 1);
  return c >= 0xd800 && c <= 0xdbff ? max - 1 : max;
}

export function limit(text: string, maxChars = MAX_CHARS, maxLines = MAX_LINES, partial = false): {
  text: string; shortened: boolean; lines: string[]; lineCount: number; lastLineCut: boolean;
} {
  let end = text.length > maxChars ? cut(text, maxChars, "\n") : text.length;
  let pos = -1;
  let lineLimited = false;
  for (let i = 0; i < maxLines; i++) {
    pos = text.indexOf("\n", pos + 1);
    if (pos < 0 || pos >= end - 1) break;
    if (i === maxLines - 1) {
      end = pos;
      lineLimited = true;
    }
  }
  const shortened = end < text.length;
  const shown = shortened ? text.slice(0, end) : text;

  const lines = shown.length === 0 ? [] : shown.split("\n");
  // At the line limit, the final terminator is excluded, so even a final empty
  // element is a shown line. Otherwise a final line break only ends the last line.
  if (!lineLimited && shown.endsWith("\n")) lines.pop();
  const lastLineCut = shortened
    ? shown.length > 0 && !shown.endsWith("\n") && text[end] !== "\n"
    : partial && shown.length > 0 && !shown.endsWith("\n");
  return { text: shown, shortened, lines, lineCount: lines.length, lastLineCut };
}

function pieces(line: string): string[] {
  if (line.length <= MAX_SEGMENT) return [line];
  const out: string[] = [];
  for (let start = 0; start < line.length; ) {
    const window = line.slice(start, start + MAX_SEGMENT);
    const n = start + MAX_SEGMENT < line.length ? cut(window, MAX_SEGMENT, " ") : window.length;
    out.push(window.slice(0, n));
    start += n;
  }
  return out;
}

/** Wide tabular text gets a slightly smaller font so more columns fit on one line. */
export function fontSizePt(lines: string[], landscape: boolean): number {
  const lengths = lines.slice(0, 5000).filter((l) => l.trim()).map((l) => l.replace(/\t/g, "    ").length).sort((a, b) => a - b);
  const typical = lengths[Math.floor(lengths.length * 0.95)] ?? 0;
  const fit = (landscape ? 740 : 495) / (Math.max(typical, 1) * 0.6);
  return Math.round(Math.min(10, Math.max(8, fit)) * 2) / 2;
}

export function pageSizeFor(locale: string): "A4" | "Letter" {
  return /-(US|CA|MX|PH|CL|CO|VE)$/i.test(locale) ? "Letter" : "A4";
}

export function toHtml(text: string | readonly string[], opts: { title: string; font: "mono" | "sans"; landscape: boolean }): string {
  const lines: string[] = [];
  const source = typeof text === "string" ? text.split("\n") : text;
  for (const line of source) for (const p of pieces(line)) lines.push(p);
  const size = opts.font === "mono" ? fontSizePt(lines, opts.landscape) : 11;
  const family = opts.font === "mono"
    ? 'Consolas, "Cascadia Mono", "DejaVu Sans Mono", "Liberation Mono", "Courier New", monospace'
    : '"Segoe UI", "Noto Sans", "DejaVu Sans", Arial, sans-serif';
  const body: string[] = [];
  let block: string[] = [];
  let chars = 0;
  const flush = (): void => {
    // The leading newline is swallowed by the HTML parser, which keeps an empty first line.
    if (block.length) body.push(`<pre>\n${escapeHtml(block.join("\n"))}\n</pre>`);
    block = [];
    chars = 0;
  };
  for (const line of lines) {
    line.split("\f").forEach((part, i) => {
      if (i > 0) {
        flush();
        body.push('<div class="pb"></div>');
        if (!part) return;
      }
      block.push(part);
      chars += part.length + 1;
      if (chars >= CHARS_PER_BLOCK || block.length >= 400) flush();
    });
  }
  flush();
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(opts.title)}</title><style>
html,body{margin:0;padding:0;background:#fff;color:#1a1a1a}
pre{margin:0;font-family:${family};font-size:${size}pt;line-height:1.4;white-space:pre-wrap;overflow-wrap:anywhere;tab-size:4;font-variant-ligatures:none}
.pb{break-after:page}
</style></head><body>${body.join("") || "<pre> </pre>"}</body></html>`;
}
