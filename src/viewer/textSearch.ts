import type { PDFDocumentProxy } from "pdfjs-dist";

export interface SearchResult {
  pageNumber: number;
  before: string;
  match: string;
  after: string;
}

const TEXT_CACHE_PAGES = 300;
const MAX_SEARCH_RESULTS = 500;
const yieldToUi = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** LRU-tekstcache og batch-søgning over siderne i det aktuelle dokument. */
export class TextSearchIndex {
  private readonly cache = new Map<number, string>();

  clear(): void {
    this.cache.clear();
  }

  async pageText(doc: PDFDocumentProxy, pageNumber: number, isCurrentDoc: () => boolean): Promise<string> {
    const cached = this.cache.get(pageNumber);
    if (cached !== undefined) {
      this.cache.delete(pageNumber);
      this.cache.set(pageNumber, cached);
      return cached;
    }
    const content = await (await doc.getPage(pageNumber)).getTextContent();
    let text = "";
    for (const item of content.items) if ("str" in item) text += item.str + (item.hasEOL ? " " : "");
    if (!isCurrentDoc()) return text;
    this.cache.set(pageNumber, text);
    if (this.cache.size > TEXT_CACHE_PAGES) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    return text;
  }

  async searchResults(
    doc: PDFDocumentProxy,
    query: string,
    checkActive: () => void,
    isCurrentDoc: () => boolean,
    onBatch?: (results: SearchResult[]) => void,
  ): Promise<SearchResult[]> {
    const needle = query.trim().toLocaleLowerCase();
    const results: SearchResult[] = [];
    if (!needle) return results;
    for (let p = 1; p <= doc.numPages && results.length < MAX_SEARCH_RESULTS; p++) {
      checkActive();
      const text = await this.pageText(doc, p, isCurrentDoc);
      const lower = text.toLocaleLowerCase();
      for (let i = lower.indexOf(needle); i !== -1 && results.length < MAX_SEARCH_RESULTS; i = lower.indexOf(needle, i + needle.length)) {
        const start = Math.max(0, i - 40);
        const end = Math.min(text.length, i + needle.length + 60);
        results.push({
          pageNumber: p,
          before: (start > 0 ? "…" : "") + text.slice(start, i).trimStart(),
          match: text.slice(i, i + needle.length),
          after: text.slice(i + needle.length, end).trimEnd() + (end < text.length ? "…" : ""),
        });
      }
      if (p % 20 === 0) {
        onBatch?.(results.slice());
        await yieldToUi();
      }
    }
    checkActive();
    onBatch?.(results.slice());
    return results;
  }
}
