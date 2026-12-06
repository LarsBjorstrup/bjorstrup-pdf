import * as pdfjsLib from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { PDF_ASSET_OPTIONS, abortError } from "../viewer/ViewerController";

export interface PrintOptions {
  /** Needed for encrypted documents (saved output stays encrypted). */
  password?: string | null;
  signal?: AbortSignal;
  onProgress?(done: number, total: number): void;
  dpi?: number;
}

type RenderParams = Parameters<PDFPageProxy["render"]>[0];

function toBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not prepare page"))), "image/png"));
}

/**
 * Prints the document including annotations and form values: serializes the current state,
 * renders each page with the print intent into images in #print-root (shown only by
 * @media print CSS), calls window.print() and cleans up afterwards. Rejects with AbortError.
 */
/** Kilde til de bytes, der printes (fx ViewerController.saveBytes, som bevarer gem-status). */
export interface PrintSource { saveDocument(): Promise<Uint8Array> }

export async function printDocument(source: PrintSource | PDFDocumentProxy, options: PrintOptions = {}): Promise<void> {
  const { signal, dpi = 150 } = options;
  const check = (): void => {
    if (signal?.aborted) throw abortError();
  };
  const bytes = await source.saveDocument();
  check();
  const task = pdfjsLib.getDocument({ data: bytes, password: options.password ?? undefined, ...PDF_ASSET_OPTIONS });
  const onAbort = (): void => void task.destroy();
  signal?.addEventListener("abort", onAbort, { once: true });
  const root = document.createElement("div");
  root.id = "print-root";
  root.setAttribute("aria-hidden", "true");
  const urls: string[] = [];
  try {
    const doc = await task.promise;
    const images: HTMLImageElement[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      check();
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: dpi / 72 });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas unavailable");
      await page.render({ canvas, canvasContext: ctx, viewport, intent: "print", annotationMode: pdfjsLib.AnnotationMode.ENABLE } as RenderParams).promise;
      const url = URL.createObjectURL(await toBlob(canvas));
      canvas.width = canvas.height = 0;
      urls.push(url);
      const img = new Image();
      img.src = url;
      img.alt = "";
      img.style.width = `${base.width}pt`;
      img.style.height = `${base.height}pt`;
      const sheet = document.createElement("div");
      sheet.className = "print-page";
      sheet.append(img);
      root.append(sheet);
      images.push(img);
      page.cleanup();
      options.onProgress?.(n, doc.numPages);
    }
    document.body.append(root);
    await Promise.all(images.map((img) => img.decode().catch(() => undefined)));
    check();
    await new Promise<void>((resolve) => {
      const done = (): void => {
        window.removeEventListener("afterprint", done);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      window.addEventListener("afterprint", done);
      signal?.addEventListener("abort", done);
      window.print();
    });
  } finally {
    signal?.removeEventListener("abort", onAbort);
    root.remove();
    urls.forEach((u) => URL.revokeObjectURL(u));
    await task.destroy();
  }
}
