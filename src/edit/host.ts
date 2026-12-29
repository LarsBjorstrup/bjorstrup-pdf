import type { ViewerController } from "../viewer/ViewerController";
import type { EditHost, PageViewLike } from "./EditController";
import type { Bounds } from "./protocol";

export interface EditHostOptions {
  password(): string | undefined;
  toast(m: string, kind?: "info" | "error"): void;
  setStatus(m: string | null): void;
  onDirty(): void;
}

/** pdf.js RenderingStates.FINISHED */
const RENDERING_FINISHED = 3;

/** Binds the content editor to the pdf.js viewer of this window. */
export function createEditHost(viewer: ViewerController, opts: EditHostOptions): EditHost {
  return {
    // Noter, der kun findes i pdf.js (også gemte, men ikke genindlæste), bages ind, ellers bruges de indlæste bytes.
    // Review N1: workeren overtager bufferen, så viewerens egne bytes må aldrig sendes direkte.
    getBaselineBytes: async () => (viewer.hasPendingAnnotations() ? viewer.saveBytes() : (await viewer.currentBytes()).slice()),
    password: () => opts.password(),
    docSignals: () => viewer.docSignals(),
    loadedBytes: () => viewer.currentBytes(),
    pageCount: () => viewer.pagesCount,
    // #15: geometri er tilgængelig, også mens siden tegnes; viewport læses levende.
    getPageView: (pageIndex: number): PageViewLike | null => {
      const v = viewer.getPageView(pageIndex);
      if (!v) return null;
      return {
        div: v.div,
        get viewport() {
          return v.viewport;
        },
        get rendered() {
          return v.renderingState === RENDERING_FINISHED;
        },
      };
    },
    reload: (bytes: Uint8Array, version: number) => viewer.reloadBytes(bytes, version),
    contentVersion: () => viewer.getContentVersion(),
    setAnnotationEditing: (enabled: boolean) => viewer.setAnnotationEditing(enabled),
    settleAnnotations: () => viewer.settleAnnotations(),
    hasPendingAnnotations: () => viewer.hasPendingAnnotations(),
    getAnnotationRects: (pageIndex: number): Promise<Bounds[]> => viewer.getAnnotationRects(pageIndex),
    annotationHitSync: (pageIndex: number, x: number, y: number): boolean | undefined => viewer.annotationHitSync(pageIndex, x, y),
    prepareAnnotationInk: (pageIndex: number): Promise<void> => viewer.prepareAnnotationInk(pageIndex),
    onPageRendered: (cb: (pageIndex: number) => void) => viewer.onPageRendered(cb),
    markContentDirty: () => {
      const revert = viewer.markContentDirty();
      opts.onDirty();
      return () => {
        revert();
        opts.onDirty();
      };
    },
    toast: (message: string, kind?: "info" | "error") => opts.toast(message, kind),
    setStatus: (message: string | null) => opts.setStatus(message),
  };
}
