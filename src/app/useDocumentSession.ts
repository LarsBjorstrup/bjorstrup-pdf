import { useRef, useState, type MutableRefObject } from "react";
import { useStableCallback } from "../hooks/useStableCallback";
import { getRecent, patchSession, removeRecent, saveSession, updateRecent, upsertRecent, type RecentEntry } from "../lib/db";
import { canvasToThumbnail } from "../lib/format";
import { isAbortError, type ViewerController } from "../viewer/ViewerController";
import { delay, originOf, type FileMeta } from "./appModel";

interface DocumentSessionInput {
  ctrlRef: MutableRefObject<ViewerController | null>;
  fileRef: MutableRefObject<FileMeta | null>;
  sidebarRef: MutableRefObject<boolean>;
}

export function useDocumentSession({ ctrlRef, fileRef, sidebarRef }: DocumentSessionInput) {
  const [recent, setRecent] = useState<RecentEntry[]>([]);
  const sessionTimer = useRef(0);

  const refreshRecent = useStableCallback(async () => setRecent(await getRecent()));

  // ---- session persistence (debounced; never blocks interaction) ----
  const flushSession = useStableCallback(async (documentOpen: boolean): Promise<void> => {
    window.clearTimeout(sessionTimer.current);
    sessionTimer.current = 0;
    const c = ctrlRef.current;
    const meta = fileRef.current;
    if (c?.pdfDocument && meta?.converted) {
      const v = c.getViewState();
      await updateRecent(meta.converted.sourcePath, { page: v.page, scale: v.scale, rotation: v.rotation, spread: v.spread });
    }
    if (!c?.pdfDocument || !meta?.path) {
      await patchSession(documentOpen ? { sidebarOpen: sidebarRef.current } : { sidebarOpen: sidebarRef.current, documentOpen: false });
      return;
    }
    const v = c.getViewState();
    await saveSession({
      path: meta.path, page: v.page, scale: v.scale, rotation: v.rotation, scrollTop: v.scrollTop, scrollLeft: v.scrollLeft,
      sidebarOpen: sidebarRef.current, spread: v.spread, documentOpen,
    });
    await updateRecent(meta.path, { page: v.page, scale: v.scale, rotation: v.rotation, spread: v.spread });
  });

  const scheduleSession = useStableCallback(() => {
    window.clearTimeout(sessionTimer.current);
    sessionTimer.current = window.setTimeout(() => void flushSession(true), 500);
  });

  const clearSessionTimer = useStableCallback(() => {
    window.clearTimeout(sessionTimer.current);
    sessionTimer.current = 0;
  });

  const recordRecent = useStableCallback(async (meta: FileMeta, signal: AbortSignal) => {
    const c = ctrlRef.current;
    const key = originOf(meta);
    if (!key || !c?.pdfDocument) return;
    const doc = c.pdfDocument;
    if (signal.aborted || c.pdfDocument !== doc) return; // review-fund 10
    const v = c.getViewState();
    const conversion = meta.converted?.options.length
      ? Object.fromEntries(meta.converted.options.map((o) => [o.id, o.value]))
      : undefined;
    await upsertRecent(key, (prev) => ({
      path: key, name: meta.converted?.sourceName ?? meta.name, lastOpened: Date.now(), page: v.page, scale: v.scale, rotation: v.rotation,
      spread: v.spread, thumbnail: c.encrypted ? null : prev?.thumbnail ?? null, size: meta.converted?.sourceSize ?? meta.size,
      ...(conversion ? { conversion } : {}),
    }));
    void refreshRecent();
    await delay(800); // let the visible pages render first
    // Review-fund 3: ingen miniature (klartekst) af adgangskodebeskyttede dokumenter.
    if (signal.aborted || c.encrypted || c.pdfDocument !== doc) return;
    try {
      const canvas = await c.renderThumbnail(1, 180, signal);
      const thumbnail = canvasToThumbnail(canvas);
      canvas.width = canvas.height = 0;
      if (thumbnail && !signal.aborted && c.pdfDocument === doc) await updateRecent(key, { thumbnail });
      void refreshRecent();
    } catch (err) {
      if (!isAbortError(err)) console.warn("Bjorstrup-PDF: recent thumbnail failed", err);
    }
  });

  /** Fjerner kun elementet fra listen (IndexedDB); selve filen røres aldrig. */
  const removeFromRecent = useStableCallback(async (entry: RecentEntry) => {
    await removeRecent(entry.path);
    await refreshRecent();
  });

  return { recent, setRecent, refreshRecent, flushSession, scheduleSession, clearSessionTimer, recordRecent, removeFromRecent };
}
