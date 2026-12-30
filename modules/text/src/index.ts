// Plain-text module: detects the encoding and renders the text to PDF through the host.
import { open, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ConvertRequest, ConvertResult, ModuleHost } from "../../contract";
import { fail } from "../../common/fail";
import { decode, detectEncoding, encodingLabel, ENCODINGS, isMostlyBinary, looksBinary } from "./encoding";
import { limit, MAX_CHARS, MAX_LINES, normalize, pageSizeFor, toHtml } from "./layout";

/** Enough bytes for MAX_CHARS characters in any supported encoding. */
const READ_BYTES = MAX_CHARS * 4;

async function readHead(file: string): Promise<{ bytes: Uint8Array; total: number }> {
  const h = await open(file, "r");
  try {
    const { size } = await h.stat();
    const buf = Buffer.alloc(Math.min(size, READ_BYTES));
    let off = 0;
    while (off < buf.length) {
      const { bytesRead } = await h.read(buf, off, buf.length - off, off);
      if (!bytesRead) break;
      off += bytesRead;
    }
    return { bytes: buf.subarray(0, off), total: size };
  } finally {
    await h.close();
  }
}

const mb = (n: number): string => `${(n / 1048576).toFixed(n < 10485760 ? 1 : 0)} MB`;

export async function convert(req: ConvertRequest, host: ModuleHost): Promise<ConvertResult> {
  const { bytes, total } = await readHead(req.inputPath);
  if (bytes.length === 0) fail("empty", "This text file is empty.");
  const partial = total > bytes.length;
  const chosen = req.options.encoding ?? "auto";
  const auto = !ENCODINGS.some((e) => e.value === chosen);
  const encoding = auto ? detectEncoding(bytes, partial) : chosen;
  const decoded = decode(bytes, encoding);
  const odd = auto && looksBinary(decoded);
  if (odd && isMostlyBinary(decoded)) fail("unsupported", "This file does not look like plain text.");

  const clean = normalize(decoded);
  const { lines, shortened, lineCount, lastLineCut: cutLine } = limit(clean, MAX_CHARS, MAX_LINES, partial);
  const landscape = req.options.orientation === "landscape";
  const html = path.join(req.workDir, "text.html");
  const pdfPath = path.join(req.workDir, "text.pdf");
  await writeFile(html, toHtml(lines, { title: req.fileName, font: req.options.font === "sans" ? "sans" : "mono", landscape }));
  await host.renderHtml(html, pdfPath, { pageSize: pageSizeFor(req.locale), landscape, margin: 0.7, pageNumbers: true });

  const result: ConvertResult = { pdfPath, optionNotes: { encoding: auto ? `Detected: ${encodingLabel(encoding)}` : `Using: ${encodingLabel(encoding)}` } };
  if (shortened || partial) {
    result.notice = lineCount === 1
      ? `This text file is very large (${mb(total)}). Only the first line is shown${cutLine ? ", shortened" : ""}.`
      : `This text file is very large (${mb(total)}). Only the first ${lineCount.toLocaleString("en-US")} lines are shown.`;
  } else if (odd) {
    // Shown anyway, so the user can pick the right encoding.
    result.notice = "The encoding of this file could not be recognized. Choose another under More → Text encoding and layout.";
  }
  return result;
}
