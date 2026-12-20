import type { FolioTestHooks, FolioTestState, TestWriteOutcome, ThemePreference, ToolName, UiFont, UiFontSize } from "./shared/api";
import type { Platform } from "./platform";
import { getRecent } from "./lib/db";
import type { RecentEntry } from "./lib/db";
import { signatureTestRegistry } from "./signature/types";
import { requiresPassword } from "./viewer/ViewerController";
import type { ViewerController } from "./viewer/ViewerController";
import type { EditController } from "./edit/EditController";
import * as pdfjsLib from "pdfjs-dist";

/** UI state only App knows about. */
export interface TestUiState {
  view: FolioTestState["view"];
  path: string | null;
  name: string | null;
  sidebarOpen: boolean;
  tool: ToolName;
  theme: ThemePreference;
  nightReading: boolean;
  uiFont: UiFont;
  uiFontSize: UiFontSize;
  sidebarWidth: number;
  libraryListWidth: number;
  libraryListOpen: boolean;
  searchQuery: string;
  searchResults: number;
  lastToast: string | null;
}

/** Actions App supplies so hooks run through the same code paths as the UI. */
export interface TestAppActions {
  getUiState(): TestUiState;
  openPath(path: string): Promise<boolean>;
  goToLibrary(): Promise<void>;
  setTheme(theme: ThemePreference): Promise<void>;
  setNightReading(enabled: boolean): Promise<void>;
  setUiFont(font: UiFont): Promise<void>;
  setUiFontSize(size: UiFontSize): Promise<void>;
  setTool(name: ToolName): void;
  /** Explicit Save (as the toolbar button). */
  save(): Promise<boolean>;
  /** Make `path` the open document after a successful Save As. */
  adoptSavedAs(path: string, mtimeMs?: number): void;
  /** Open the signature flow so it can register its test hooks. */
  openSignature(): void;
}

export interface TestHookDeps {
  isTest: boolean;
  platform: Platform;
  controller: ViewerController;
  actions: TestAppActions;
  /** v1.13: vinduets EditController (null før den er oprettet). */
  edit?: () => EditController | null;
}

type ExtraHooks = {
  getEditorCount(): number;
  addStampRaw(pageIndex: number, rect: number[], dataUrl: string): Promise<void>;
  setViewRotation(deg: number): void;
  closeDocument(): Promise<void>;
  getRecent(): Promise<RecentEntry[]>;
  saveInPlace(): Promise<boolean>;
};

async function waitFor<T>(fn: () => T | null | undefined | false, timeoutMs: number): Promise<T | null> {
  const end = performance.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (performance.now() > end) return null;
    await new Promise((r) => setTimeout(r, 50));
  }
}

function notReady(name: string): Error {
  return new Error(`Signature test hook "${name}" is not ready`);
}

/** Installs window.__folioTest when running under BJPDF_TEST (unpackaged); returns an uninstaller. */
export function installTestHooks({ isTest, platform, controller: c, actions, edit: getEdit }: TestHookDeps): () => void {
  if (!isTest) return () => undefined;

  const needEdit = (): EditController => {
    const ec = getEdit?.();
    if (!ec) throw new Error("The edit controller is not ready");
    return ec;
  };

  const write = async (path: string, mode: "export" | "saveAs"): Promise<TestWriteOutcome> => {
    await getEdit?.()?.flush();
    const snap = await c.saveSnapshot();
    const seq = snap.seq;
    // v1.13 (RED-071): samme vej som App.getSnapshot – efter indholdsredigering skrives hele filen igen.
    const ec = getEdit?.();
    const bytes = ec ? await ec.prepareSave(snap.bytes) : snap.bytes;
    const result = await platform.writeTo(path, bytes, mode);
    if (result.ok && mode === "saveAs") {
      c.markSaved(seq);
      actions.adoptSavedAs(result.path, result.mtimeMs);
    }
    return { result, outputProtected: c.encrypted ? await requiresPassword(bytes) : null };
  };

  const hooks: FolioTestHooks & ExtraHooks = {
    getState: () => {
      const ui = actions.getUiState();
      const view = c.pdfDocument ? c.getViewState() : null;
      const find = c.getFindStatus();
      const s = c.editorState;
      return {
        view: ui.view, path: ui.path, name: ui.name,
        page: view?.page ?? 0, pageCount: c.pagesCount, scale: c.currentScale,
        rotation: view?.rotation ?? 0, spread: view?.spread ?? false, sidebarOpen: ui.sidebarOpen,
        dirty: s.dirty, tool: ui.tool, canUndo: s.canUndo, canRedo: s.canRedo,
        search: { query: ui.searchQuery || find.query, current: find.current, total: find.total, results: ui.searchResults },
        theme: ui.theme, nightReading: ui.nightReading, uiFont: ui.uiFont, uiFontSize: ui.uiFontSize, encrypted: c.encrypted, lastToast: ui.lastToast,
        sidebarWidth: ui.sidebarWidth, libraryListWidth: ui.libraryListWidth, libraryListOpen: ui.libraryListOpen,
      };
    },
    openPath: (path) => actions.openPath(path),
    goToLibrary: () => actions.goToLibrary(),
    closeDocument: () => actions.goToLibrary(),
    search: async (query) => {
      c.find(query);
      let last = -1;
      let stable = 0;
      const done = await waitFor(() => {
        const f = c.getFindStatus();
        if (f.phase === "notfound") return true;
        stable = f.phase !== "pending" && f.total === last ? stable + 1 : 0;
        last = f.total;
        return stable >= 4;
      }, 15_000);
      const f = c.getFindStatus();
      return { current: f.current, total: f.total, timedOut: done === null };
    },
    goToPage: async (page) => {
      c.goToPage(page);
      await c.ensurePageRendered(c.currentPageNumber - 1).catch(() => undefined);
    },
    setTool: (name) => actions.setTool(name),
    addTestHighlight: async (pageIndex) => {
      await c.ensurePageRendered(pageIndex);
      const before = c.countEditors();
      // Skift til markeringsværktøjet først; ellers mister pdf.js markeringen under det asynkrone tilstandsskift.
      await c.setEditorMode(pdfjsLib.AnnotationEditorType.HIGHLIGHT);
      const span = await waitFor(() => c.getPageView(pageIndex)?.div.querySelector<HTMLElement>(".textLayer span:not(:empty)"), 3000);
      const ui = c.uiManager;
      const selection = window.getSelection();
      if (!span || !ui?.highlightSelection || !selection) return false;
      const range = document.createRange();
      range.selectNodeContents(span);
      selection.removeAllRanges();
      selection.addRange(range);
      ui.highlightSelection("test");
      const ok = Boolean(await waitFor(() => c.countEditors() > before, 3000));
      await c.setEditorMode(pdfjsLib.AnnotationEditorType.NONE);
      return ok;
    },
    addTestInk: async (pageIndex) => {
      await c.ensurePageRendered(pageIndex);
      const before = c.countEditors();
      await c.setEditorMode(pdfjsLib.AnnotationEditorType.INK);
      const layer = await waitFor(() => c.getPageView(pageIndex)?.div.querySelector<HTMLElement>(".annotationEditorLayer"), 3000);
      if (!layer) return false;
      const r = layer.getBoundingClientRect();
      const fire = (type: string, x: number, y: number): void => {
        layer.dispatchEvent(new PointerEvent(type, {
          bubbles: true, cancelable: true, composed: true, pointerId: 1, pointerType: "mouse", isPrimary: true,
          button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: r.left + x, clientY: r.top + y,
        }));
      };
      fire("pointerdown", 40, 40);
      for (let i = 1; i <= 10; i++) fire("pointermove", 40 + i * 12, 40 + (i % 2) * 18);
      fire("pointerup", 160, 58);
      await c.setEditorMode(pdfjsLib.AnnotationEditorType.NONE);
      return Boolean(await waitFor(() => c.countEditors() > before, 3000));
    },
    undo: () => c.undo(),
    redo: () => c.redo(),
    exportTo: (path) => write(path, "export"),
    saveAs: (path) => write(path, "saveAs"),
    saveInPlace: () => actions.save(),
    getSignatureCount: () => c.countStampEditors(),
    getEditorCount: () => c.countEditors(),
    addStampRaw: (pageIndex, rect, dataUrl) => c.addStampFromDataUrl({ pageIndex, rect: rect as [number, number, number, number], dataUrl, altText: "Test" }),
    setViewRotation: (deg) => { if (c.pdfViewer) c.pdfViewer.pagesRotation = deg; },
    getRecent: () => getRecent(),
    startSignatureFromTestImage: async (dataUrl) => {
      if (!signatureTestRegistry.startSignatureFromTestImage) {
        actions.openSignature();
        await waitFor(() => Boolean(signatureTestRegistry.startSignatureFromTestImage), 5000);
      }
      const start = signatureTestRegistry.startSignatureFromTestImage;
      if (!start) throw notReady("startSignatureFromTestImage");
      await start(dataUrl);
    },
    approveSignature: async () => {
      const approve = signatureTestRegistry.approveSignature;
      if (!approve) throw notReady("approveSignature");
      return approve();
    },
    cancelSignature: () => {
      const cancel = signatureTestRegistry.cancelSignature;
      if (!cancel) throw notReady("cancelSignature");
      cancel();
    },
    cameraActive: () => signatureTestRegistry.cameraActive?.() ?? 0,
    getApprovedSignatures: () => signatureTestRegistry.approvedSignatures ?? [],
    nightReading: () => actions.getUiState().nightReading,
    setNightReading: (enabled) => actions.setNightReading(enabled),
    getTheme: () => actions.getUiState().theme,
    setTheme: (theme) => actions.setTheme(theme),
    getUiFont: () => actions.getUiState().uiFont,
    setUiFont: (font) => actions.setUiFont(font),
    getUiFontSize: () => actions.getUiState().uiFontSize,
    setUiFontSize: (size) => actions.setUiFontSize(size),
    renderedPageCount: () => c.renderedPageCount(),
    edit: {
      enter: () => needEdit().enter(),
      exit: () => needEdit().exit(),
      state: () => needEdit().state(),
      listObjects: (page1) => needEdit().listObjects(page1),
      selectAt: (page1, x, y) => needEdit().selectAt(page1, x, y),
      moveSelected: (dx, dy) => needEdit().moveSelected(dx, dy),
      moveSelectedToPage: (targetPage1, x, y) => needEdit().moveSelectedToPage(targetPage1, x, y),
      copySelected: () => needEdit().copySelected(),
      cutSelected: () => needEdit().cutSelected(),
      pasteAtPage: (targetPage1) => needEdit().pasteAtPage(targetPage1),
      scaleSelected: (sx, sy, anchorX, anchorY) => needEdit().scaleSelected(sx, sy, anchorX, anchorY),
      deleteSelected: () => needEdit().deleteSelected(),
      editTextSelected: (newText) => needEdit().editTextSelected(newText),
      replaceImageSelected: (width, height, rgba) => needEdit().replaceImageSelected(width, height, new Uint8Array(rgba)),
      addText: (page1, x, y, text, fontSize, color) => needEdit().addText(page1, x, y, text, fontSize, color),
      addImage: (page1, width, height, rgba) => needEdit().addImage(page1, width, height, new Uint8Array(rgba)),
      setInsertMode: (mode) => needEdit().setInsertMode(mode),
      pauseForAnnotations: () => needEdit().pauseForAnnotations(),
      resumeFromAnnotations: () => needEdit().resumeFromAnnotations(),
      startInlineTextEdit: () => needEdit().startInlineTextEdit(),
      undo: () => needEdit().undo(),
      redo: () => needEdit().redo(),
      waitIdle: () => needEdit().waitIdle(),
    },
  };

  window.__folioTest = hooks;
  return () => {
    if (window.__folioTest === hooks) delete window.__folioTest;
  };
}
