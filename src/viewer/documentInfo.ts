import type { PDFDocumentProxy } from "pdfjs-dist";

export interface DocumentInfo {
  pageCount: number;
  pdfVersion: string | null;
  title: string | null;
  author: string | null;
  subject: string | null;
  creator: string | null;
  producer: string | null;
  created: Date | null;
  modified: Date | null;
  encrypted: boolean;
  pageWidthPt: number;
  pageHeightPt: number;
}

export function parsePdfDate(s: string | null): Date | null {
  const m = s && /^(?:D:)?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Zz+-])?(\d{2})?'?(\d{2})?/.exec(s);
  if (!m) return null;
  const n = (i: number, d: number): number => (m[i] ? Number(m[i]) : d);
  let utc = Date.UTC(n(1, 0), n(2, 1) - 1, n(3, 1), n(4, 0), n(5, 0), n(6, 0));
  if (m[7] === "+" || m[7] === "-") utc -= (m[7] === "+" ? 1 : -1) * (n(8, 0) * 60 + n(9, 0)) * 60_000;
  return Number.isNaN(utc) ? null : new Date(utc);
}

export async function readDocumentInfo(doc: PDFDocumentProxy, currentPageNumber: number, encryptedDoc: boolean): Promise<DocumentInfo> {
  const { info } = await doc.getMetadata();
  const rec = (info ?? {}) as Record<string, unknown>;
  const str = (k: string): string | null => (typeof rec[k] === "string" && rec[k] ? (rec[k] as string) : null);
  const page = await doc.getPage(Math.max(1, currentPageNumber));
  const [x1, y1, x2, y2] = page.view;
  const swap = page.rotate % 180 !== 0;
  const w = Math.abs(x2 - x1);
  const h = Math.abs(y2 - y1);
  return {
    pageCount: doc.numPages,
    pdfVersion: str("PDFFormatVersion"),
    title: str("Title"),
    author: str("Author"),
    subject: str("Subject"),
    creator: str("Creator"),
    producer: str("Producer"),
    created: parsePdfDate(str("CreationDate")),
    modified: parsePdfDate(str("ModDate")),
    encrypted: encryptedDoc || rec.IsEncrypted === true,
    pageWidthPt: swap ? h : w,
    pageHeightPt: swap ? w : h,
  };
}
