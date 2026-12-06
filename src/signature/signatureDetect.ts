// Signature target detection for the current page: unsigned form fields and text labels (no OCR).
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { normalizeRect } from "../lib/signatureGeometry";
import type { PdfRect } from "../lib/signatureGeometry";

export type SuggestionSource = "field" | "label";

export interface SignatureSuggestion {
  /** PDF user space. */
  rect: PdfRect;
  source: SuggestionSource;
  label: string;
}

export interface DetectionResult {
  suggestions: SignatureSuggestion[];
  /** A signed signature field was found on this page. */
  hasDigitalSignature: boolean;
}

export const LABEL_PATTERN = /signature|sign here|underskrift|signatur|unterschrift/i;
const MAX_SUGGESTIONS = 4;
const LABEL_BOX = { width: 170, height: 46, gap: 8, minWidth: 48, minHeight: 16 };
const MAX_SCAN_BYTES = 256 * 1024 * 1024;
const SCAN_CHUNK = 4 * 1024 * 1024;
const SIGNATURE_MARKER = "/ByteRange";

interface AnnotationLike {
  fieldType?: unknown;
  fieldValue?: unknown;
  fieldName?: unknown;
  rect?: unknown;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException("Aborted", "AbortError");
}

function isRect(v: unknown): v is number[] {
  return Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === "number" && Number.isFinite(n));
}

function overlaps(a: PdfRect, b: PdfRect): boolean {
  return a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
}

function intersect(rect: PdfRect, view: PdfRect): PdfRect | null {
  const r: PdfRect = [Math.max(rect[0], view[0]), Math.max(rect[1], view[1]), Math.min(rect[2], view[2]), Math.min(rect[3], view[3])];
  return r[2] - r[0] >= LABEL_BOX.minWidth && r[3] - r[1] >= LABEL_BOX.minHeight ? r : null;
}

/** Box right of the label, or above it when there is no room on the right. */
function boxForLabel(x: number, y: number, width: number, height: number, view: PdfRect): PdfRect | null {
  const { gap, width: w, height: h } = LABEL_BOX;
  const right: PdfRect = [x + width + gap, y - 6, x + width + gap + w, y - 6 + h];
  if (right[0] + LABEL_BOX.minWidth <= view[2]) return intersect(right, view);
  return intersect([x, y + height + 4, x + w, y + height + 4 + h], view);
}

/** Current-page detection; cancellable. */
export async function detectSignatureTargets(page: PDFPageProxy, signal: AbortSignal): Promise<DetectionResult> {
  throwIfAborted(signal);
  const annotations = (await page.getAnnotations({ intent: "display" })) as AnnotationLike[];
  throwIfAborted(signal);
  const view = normalizeRect(page.view);
  const fields: SignatureSuggestion[] = [];
  let hasDigitalSignature = false;
  for (const a of annotations) {
    if (a.fieldType !== "Sig" || !isRect(a.rect)) continue;
    if (a.fieldValue) {
      hasDigitalSignature = true;
      continue;
    }
    const name = typeof a.fieldName === "string" && a.fieldName ? a.fieldName : "Signature field";
    fields.push({ rect: normalizeRect(a.rect), source: "field", label: name });
  }

  const content = await page.getTextContent();
  throwIfAborted(signal);
  const labels: SignatureSuggestion[] = [];
  for (const item of content.items) {
    if (!("str" in item) || !LABEL_PATTERN.test(item.str)) continue;
    const transform = item.transform as number[];
    const rect = boxForLabel(transform[4] ?? 0, transform[5] ?? 0, item.width, item.height, view);
    if (!rect || fields.some((f) => overlaps(f.rect, rect)) || labels.some((l) => overlaps(l.rect, rect))) continue;
    labels.push({ rect, source: "label", label: item.str.trim().slice(0, 40) });
  }
  return { suggestions: [...fields, ...labels].slice(0, MAX_SUGGESTIONS), hasDigitalSignature };
}

const scanCache = new WeakMap<PDFDocumentProxy, Promise<boolean>>();

async function scanForSignatures(doc: PDFDocumentProxy): Promise<boolean> {
  const { length } = await doc.getDownloadInfo();
  if (length > MAX_SCAN_BYTES) return false;
  const bytes = await doc.getData();
  const decoder = new TextDecoder("latin1");
  for (let i = 0; i < bytes.length; i += SCAN_CHUNK) {
    const start = Math.max(0, i - SIGNATURE_MARKER.length);
    if (decoder.decode(bytes.subarray(start, Math.min(bytes.length, i + SCAN_CHUNK))).includes(SIGNATURE_MARKER)) return true;
    await new Promise((r) => setTimeout(r, 0));
  }
  return false;
}

/**
 * Whole-document heuristic: signed signature dictionaries carry /ByteRange. pdf.js does not
 * expose signature values, so the raw bytes are scanned once per document (cached).
 */
export function documentHasDigitalSignature(doc: PDFDocumentProxy): Promise<boolean> {
  let pending = scanCache.get(doc);
  if (!pending) {
    pending = scanForSignatures(doc).catch(() => false);
    scanCache.set(doc, pending);
  }
  return pending;
}
