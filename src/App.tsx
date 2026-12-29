import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { AboutDialog } from "./components/dialogs/AboutDialog";
import { DocInfoDialog } from "./components/dialogs/DocInfoDialog";
import { FontDialog } from "./components/dialogs/FontDialog";
import { MissingFileDialog } from "./components/dialogs/MissingFileDialog";
import { OverwriteDialog } from "./components/dialogs/OverwriteDialog";
import { SaveCopyDialog } from "./components/dialogs/SaveCopyDialog";
import { afterCopyText, copyConsequences, copyName, type DocPolicy, type OutputFacts } from "./edit/docPolicy";
import { PasswordDialog } from "./components/dialogs/PasswordDialog";
import { ShortcutsDialog } from "./components/dialogs/ShortcutsDialog";
import { UnsavedDialog } from "./components/dialogs/UnsavedDialog";
import { RecoveredTextDialog } from "./components/dialogs/RecoveredTextDialog";
import { Library } from "./components/Library";
import { SearchPanel } from "./components/SearchPanel";
import { Sidebar } from "./components/Sidebar";
import { Splitter } from "./components/Splitter";
import type { CssVars } from "./components/Splitter";
import { TitleBar } from "./components/TitleBar";
import { Toasts } from "./components/Toasts";
import { Toolbar, ToolPill } from "./components/Toolbar";
import type { ToolbarActions } from "./components/Toolbar";
import { useShortcuts } from "./hooks/useShortcuts";
import { useStableCallback } from "./hooks/useStableCallback";
import { useToasts } from "./hooks/useToasts";
import { useWindowWidth } from "./hooks/useWindowWidth";
import { getRecent, getRecentEntry, getSession, patchSession, putRecent, removeRecent, saveSession, setPref, updateRecent } from "./lib/db";
import type { RecentEntry } from "./lib/db";
import { basename, canvasToThumbnail, isNotFoundError, openErrorText, saveErrorText, stem } from "./lib/format";
import { decideStartup, samePath, sanitizeScale, sanitizeSession } from "./lib/session";
import { LIBRARY_SPLIT, MIN_CONTENT_WIDTH, SIDEBAR_SPLIT, clampWidth, maxWidthFor } from "./lib/splitter";
import type { SplitState } from "./lib/splitter";
import { applyTheme, resolveTheme, useSystemDark } from "./lib/theme";
import { applyUiFont, sanitizeUiFontSize } from "./lib/uiFont";
import { getPlatform } from "./platform";
import { isPdfPath, type ConvertedInfo } from "./shared/formats";
import type { LoadedFile } from "./platform";
import { printDocument } from "./print/printDocument";
import { PRODUCT_NAME, type CloseReason, type SaveResult, type ThemePreference, type ToolName, type UiFont, type UiFontSize } from "./shared/api";
import type { SignatureHost } from "./signature/types";
import { installTestHooks } from "./testHooks";
import { ANNOTATION_STATUS, EditController, LOCKED_STATUS } from "./edit/EditController";
import type { EditState } from "./edit/EditController";
import { createEditHost } from "./edit/host";
import "./edit/edit.css";
import "./components/editStatus.css";
import { PasswordCancelledError, ViewerController, isAbortError, requiresPassword } from "./viewer/ViewerController";
import type { EditorState, PasswordReason, ToolParams, ViewState } from "./viewer/ViewerController";

const SignatureFlow = lazy(() => import("./signature/SignatureFlow"));
const ConversionOptionsDialog = lazy(() => import("./conversion/ConversionOptionsDialog"));

type View = "library" | "loading" | "document" | "error";
type InitialView = Partial<ViewState>;
interface FileMeta { path: string | null; name: string; size: number; readOnly: boolean; mtimeMs?: number; converted?: ConvertedInfo }
/** Where the document came from: the PDF itself, or the original of a converted file. */
const originOf = (m: FileMeta): string | null => m.path ?? m.converted?.sourcePath ?? null;
type Pending = { kind: CloseReason; id: number } | { kind: "action"; run: () => void };
interface PasswordPrompt { reason: PasswordReason; name: string; checking: boolean; attempt: number }
type OverwriteChoice = "overwrite" | "saveAs" | "cancel";
interface AppProps {
  initialTheme: ThemePreference;
  initialNight: boolean;
  initialUiFont: UiFont;
  initialUiFontSize: UiFontSize;
  /** v1.12: skillelinjerne (læst fra prefs før første render, så intet hopper). */
  initialSidebarWidth: number;
  initialLibraryListWidth: number;
  initialLibraryListOpen: boolean;
}

const THEME_ORDER: ThemePreference[] = ["light", "dark", "system"];
const EMPTY_EDITOR: EditorState = { dirty: false, canUndo: false, canRedo: false, hasSelection: false, tool: "select" };

/** v1.06 (Lars, punkt 3): en genåbnet fil starter altid på side 1; zoom, drejning og sidevisning huskes. */
function viewFromEntry(e: RecentEntry): InitialView {
  return { page: 1, scale: sanitizeScale(e.scale), rotation: e.rotation, spread: e.spread };
}
/** Alle åbninger går hertil: side 1 og øverst, uanset hvad der er gemt. */
function fromFirstPage(v: InitialView | null): InitialView | undefined {
  return v ? { ...v, page: 1, scrollTop: 0, scrollLeft: 0 } : undefined;
}
function isPdfFile(f: File): boolean {
  return f.type === "application/pdf" || /\.pdf$/i.test(f.name);
}
const delay = (ms: number): Promise<void> => new Promise((r) => window.setTimeout(r, ms));

export default function App({
  initialTheme, initialNight, initialUiFont, initialUiFontSize, initialSidebarWidth, initialLibraryListWidth, initialLibraryListOpen,
}: AppProps) {
  const platform = useMemo(() => getPlatform(), []);
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<HTMLDivElement>(null);
  const ctrlRef = useRef<ViewerController | null>(null);
  const [controller, setController] = useState<ViewerController | null>(null);
  const [booting, setBooting] = useState(true);
  const [view, setView] = useState<View>("loading");
  const [file, setFile] = useState<FileMeta | null>(null);
  const fileRef = useRef<FileMeta | null>(null);
  const [loadingName, setLoadingName] = useState<string | null>(null);
  const [converting, setConverting] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [pageCount, setPageCount] = useState(0);
  const [scale, setScale] = useState(1);
  const [preset, setPreset] = useState<string | null>("page-width");
  const [rotation, setRotation] = useState(0);
  const [spread, setSpread] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const sidebarRef = useRef(true);
  // v1.12: trækbare skillelinjer (miniaturer og listen på startsiden); bredderne huskes i prefs.
  const [sidebarWidth, setSidebarWidth] = useState(initialSidebarWidth);
  const [libraryListWidth, setLibraryListWidth] = useState(initialLibraryListWidth);
  const [libraryListOpen, setLibraryListOpen] = useState(initialLibraryListOpen);
  const windowWidth = useWindowWidth();
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchFocus, setSearchFocus] = useState(0);
  const searchInfo = useRef({ query: "", results: 0 });
  const [editor, setEditor] = useState<EditorState>(EMPTY_EDITOR);
  const [params, setParams] = useState<ToolParams | null>(null);
  const [themePref, setThemePref] = useState(initialTheme);
  const systemDark = useSystemDark();
  const theme = resolveTheme(themePref, systemDark);
  const [night, setNight] = useState(initialNight);
  const [uiFont, setUiFont] = useState(initialUiFont);
  const [uiFontSize, setUiFontSize] = useState(initialUiFontSize);
  const [fullscreen, setFullscreen] = useState(false);
  const [dialog, setDialog] = useState<"info" | "shortcuts" | "about" | "font" | "conversion" | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  // v1.22 (Opus v1.22 P3-5): tekst, der ikke kunne lægges ind og ikke kunne kopieres, vises i sin helhed.
  const [recoveredText, setRecoveredText] = useState<string | null>(null);
  useEffect(() => {
    const onRecover = (e: Event): void => {
      const text = (e as CustomEvent<string>).detail;
      if (typeof text === "string") setRecoveredText((prev) => (prev ? prev + "\n\n" + text : text));
    };
    window.addEventListener("bjpdf-recover-text", onRecover);
    return () => window.removeEventListener("bjpdf-recover-text", onRecover);
  }, []);
  const [pendingBusy, setPendingBusy] = useState(false);
  const [passwordPrompt, setPasswordPrompt] = useState<PasswordPrompt | null>(null);
  const passwordResolver = useRef<((pw: string | null) => void) | null>(null);
  const passwordOwner = useRef(0);
  const [overwriteName, setOverwriteName] = useState<string | null>(null);
  const overwriteResolver = useRef<((choice: OverwriteChoice) => void) | null>(null);
  const [signatureOpen, setSignatureOpen] = useState(false);
  const [recent, setRecent] = useState<RecentEntry[]>([]);
  /** L-341: element fra listen over seneste filer, hvis fil ikke findes længere. */
  const [missing, setMissing] = useState<RecentEntry | null>(null);
  const [printing, setPrinting] = useState<{ done: number; total: number } | null>(null);
  const printAbort = useRef<AbortController | null>(null);
  const [dragging, setDragging] = useState(false);
  const [docId, setDocId] = useState(0);
  const openSeq = useRef(0);
  const openAbort = useRef<AbortController | null>(null);
  const explicitOpen = useRef(false);
  const sessionTimer = useRef(0);
  const updateNotified = useRef(false);
  const { toasts, notify, dismiss, lastToast } = useToasts();
  const penError = useStableCallback((message: string) => notify(`The stroke could not be added. ${message}`, "error"));
  // v1.13–v1.17: én EditController pr. vindue (indholdsredigering + indsæt tekst/billede).
  const editRef = useRef<EditController | null>(null);
  const [edit, setEdit] = useState<EditState | null>(null);
  const editActive = edit?.active ?? false;
  const editPaused = edit?.paused ?? false;
  const editInsertMode = edit?.insertMode ?? "select";
  const annotOnly = editActive && !!edit?.annotOnly;
  const pdfiumActive = editActive && !editPaused && !annotOnly;
  // v1.27 (D17): originalen bag et beskyttet eller signeret dokument, husket for dette åbne dokument.
  const copyOrigin = useRef<{ seq: number; path: string | null; name: string; saved: boolean } | null>(null);
  const [copyPrompt, setCopyPrompt] = useState<{ name: string; lines: string[] } | null>(null);
  const copyResolver = useRef<((ok: boolean) => void) | null>(null);
  const replaceImgInputRef = useRef<HTMLInputElement | null>(null);
  const addImgInputRef = useRef<HTMLInputElement | null>(null);
  const editUndo = useStableCallback(() => { void editRef.current?.undo(); });
  const editRedo = useStableCallback(() => { void editRef.current?.redo(); });
  const decodeImageFile = async (imgFile: File): Promise<{ w: number; h: number; rgba: Uint8Array }> => {
    const raw = await createImageBitmap(imgFile);
    const maxDim = 4096;
    const sc = Math.min(1, maxDim / Math.max(raw.width, raw.height, 1));
    const w = Math.max(1, Math.round(raw.width * sc));
    const h = Math.max(1, Math.round(raw.height * sc));
    try {
      const cv = document.createElement("canvas");
      cv.width = w;
      cv.height = h;
      const ctx = cv.getContext("2d");
      if (!ctx) throw new Error("Canvas context unavailable");
      ctx.drawImage(raw, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h);
      return { w, h, rgba: new Uint8Array(data.data.buffer, data.data.byteOffset, data.data.byteLength) };
    } finally {
      raw.close();
    }
  };
  const handleReplaceImageFile = useStableCallback(async (imgFile: File | undefined) => {
    if (!imgFile || !editRef.current) return;
    try {
      const { w, h, rgba } = await decodeImageFile(imgFile);
      await editRef.current.replaceImageSelected(w, h, rgba);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not load the selected image.", "error");
    }
  });
  const handleAddImageFile = useStableCallback(async (imgFile: File | undefined) => {
    const ec = editRef.current;
    if (!imgFile || !ec) return;
    try {
      ctrlRef.current?.cancelAutoSwitch(true);
      await ec.resumeFromAnnotations();
      if (!ec.state().active || ec.state().paused) return;
      ec.setInsertMode("select");
      const { w, h, rgba } = await decodeImageFile(imgFile);
      const targetPage = Math.max(1, ctrlRef.current?.getViewState().page ?? page);
      await ec.addImage(targetPage, w, h, rgba);
    } catch (err) {
      notify(err instanceof Error ? err.message : "Could not load the selected image.", "error");
    }
  });

  const docOpen = view === "document";
  const chrome = docOpen || (view === "loading" && !booting);
  // Søgepanelet står i rækken over 900 px (samme formel som .search-panel i design.css: min(16rem, 34vw)).
  const searchReserve = docOpen && searchOpen && windowWidth > 900 ? Math.min(uiFontSize * 16, windowWidth * 0.34) : 0;
  const sidebarMax = maxWidthFor(windowWidth, SIDEBAR_SPLIT, MIN_CONTENT_WIDTH + searchReserve);
  const sidebarW = clampWidth(sidebarWidth, SIDEBAR_SPLIT.min, sidebarMax);
  const libraryMax = maxWidthFor(windowWidth, LIBRARY_SPLIT);
  const libraryW = clampWidth(libraryListWidth, LIBRARY_SPLIT.min, libraryMax);
  const workspaceStyle: CssVars = { "--sidebar-w": `${sidebarW}px` };

  const setFileMeta = (meta: FileMeta | null): void => {
    fileRef.current = meta;
    setFile(meta);
  };
  const setSidebar = (open: boolean): void => {
    sidebarRef.current = open;
    setSidebarOpen(open);
  };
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

  // ---- controller lifetime ----
  useEffect(() => {
    const container = containerRef.current;
    const viewerEl = viewerRef.current;
    if (!container || !viewerEl) return undefined;
    const c = new ViewerController(container, viewerEl);
    ctrlRef.current = c;
    setController(c);
    setParams(c.toolParams);
    const offs = [
      c.events.on("pagechange", (e) => {
        setPage(e.page);
        setPageCount(e.total);
      }),
      c.events.on("scalechange", (e) => {
        setScale(e.scale);
        setPreset(e.preset);
      }),
      c.events.on("rotationchange", (e) => setRotation(e.rotation)),
      c.events.on("statechange", setEditor),
      c.events.on("penerror", (e) => penError(e.message)),
      c.events.on("viewarea", () => scheduleSession()),
      c.events.on("documentchange", (e) => {
        setDocId((n) => n + 1);
        setPageCount(e.doc ? e.doc.numPages : 0);
        if (!e.doc) setPage(0);
      }),
    ];
    return () => {
      offs.forEach((off) => off());
      window.clearTimeout(sessionTimer.current);
      ctrlRef.current = null;
      void c.destroy();
    };
  }, [scheduleSession, penError]);

  // v1.27 (D17): forklaringen ved begrænset redigering står længere end en almindelig besked.
  const editToast = useStableCallback((m: string, kind?: "info" | "error") => notify(m, kind ?? "info", editRef.current?.state().annotOnly ? 9000 : undefined));
  useEffect(() => {
    if (!controller) return undefined;
    const ec = new EditController(createEditHost(controller, {
      password: () => controller.password ?? undefined,
      toast: editToast,
      setStatus: (m) => { if ((m === ANNOTATION_STATUS || m === LOCKED_STATUS) && lastToast.current !== m) notify(m, "info"); },
      onDirty: () => setEditor(controller.editorState),
    }));
    editRef.current = ec;
    const off = ec.onChange(() => setEdit(ec.state()));
    return () => {
      off();
      if (editRef.current === ec) editRef.current = null;
      ec.dispose();
      setEdit(null);
    };
  }, [controller, editToast, lastToast, notify]);

  useEffect(() => platform.setDirty(editor.dirty), [platform, editor.dirty]);
  useEffect(() => {
    if (params) editRef.current?.setNewTextStyle(params.textSize, params.textColor);
  }, [params, editActive]);
  useEffect(() => controller?.setNightReading(night), [controller, night]);
  useEffect(() => applyUiFont(uiFont, uiFontSize), [uiFont, uiFontSize]);
  useEffect(() => {
    applyTheme(theme);
    platform.setTitleBarTheme(theme);
  }, [platform, theme]);
  useEffect(() => {
    document.title = file ? `${editor.dirty ? "● " : ""}${file.converted?.sourceName ?? file.name} – ${PRODUCT_NAME}` : PRODUCT_NAME;
  }, [file, editor.dirty]);
  useEffect(() => {
    void platform.isFullscreen().then(setFullscreen);
    return platform.onFullscreenChanged(setFullscreen);
  }, [platform]);
  useEffect(
    () =>
      platform.onUpdateStatus((s) => {
        if (s.state !== "downloaded" || updateNotified.current) return;
        updateNotified.current = true;
        notify(`Update ${s.version ?? ""} is ready. It installs when you close ${PRODUCT_NAME} (or restart from About ${PRODUCT_NAME}).`, "info");
      }),
    [platform, notify],
  );

  // ---- password prompt ----
  const askPassword = (reason: PasswordReason, name: string, seq: number): Promise<string | null> =>
    new Promise((resolve) => {
      passwordResolver.current?.(null);
      passwordResolver.current = resolve;
      passwordOwner.current = seq;
      setPasswordPrompt((p) => ({ reason, name, checking: false, attempt: (p?.attempt ?? 0) + 1 }));
    });
  const answerPassword = (pw: string | null): void => {
    const resolve = passwordResolver.current;
    passwordResolver.current = null;
    setPasswordPrompt((p) => (pw !== null && p ? { ...p, checking: true } : null));
    resolve?.(pw);
  };
  /** Med `seq` lukkes prompten kun, hvis den tilhører netop den åbning (review-fund 5). */
  const dropPasswordPrompt = (seq?: number): void => {
    if (seq !== undefined && seq !== passwordOwner.current) return;
    passwordResolver.current?.(null);
    passwordResolver.current = null;
    setPasswordPrompt(null);
  };

  // ---- opening documents ----
  const recordRecent = useStableCallback(async (meta: FileMeta, signal: AbortSignal) => {
    const c = ctrlRef.current;
    const key = originOf(meta);
    if (!key || !c?.pdfDocument) return;
    const doc = c.pdfDocument;
    const prev = await getRecentEntry(key);
    if (signal.aborted || c.pdfDocument !== doc) return; // review-fund 10
    const v = c.getViewState();
    await putRecent({
      path: key, name: meta.converted?.sourceName ?? meta.name, lastOpened: Date.now(), page: v.page, scale: v.scale, rotation: v.rotation,
      spread: v.spread, thumbnail: c.encrypted ? null : prev?.thumbnail ?? null, size: meta.converted?.sourceSize ?? meta.size,
      ...(meta.converted?.options.length ? { conversion: Object.fromEntries(meta.converted.options.map((o) => [o.id, o.value])) } : {}),
    });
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

  const openLoaded = useStableCallback(async (loaded: LoadedFile, initial: InitialView | null, seq: number): Promise<boolean> => {
    const c = ctrlRef.current;
    if (!c) return false;
    openAbort.current?.abort();
    const ac = new AbortController();
    openAbort.current = ac;
    setFileMeta(null);
    setLoadingName(loaded.name);
    setView("loading");
    setSignatureOpen(false);
    setSearchOpen(false);
    try {
      await editRef.current?.closeDocument().catch(() => undefined);
      await c.open(loaded.bytes, { signal: ac.signal, initialView: fromFirstPage(initial), requestPassword: (r) => askPassword(r, loaded.name, seq) });
    } catch (err) {
      dropPasswordPrompt(seq);
      if (seq !== openSeq.current || isAbortError(err)) return false;
      if (err instanceof PasswordCancelledError) {
        setView("library");
        void flushSession(false);
        void refreshRecent();
        return false;
      }
      setOpenError(openErrorText(err, loaded.name));
      setView("error");
      void flushSession(false); // review-fund 9: forsøg ikke at genåbne en fil, der fejler
      return false;
    }
    dropPasswordPrompt(seq);
    if (seq !== openSeq.current) return false;
    const meta: FileMeta = { path: loaded.path, name: loaded.name, size: loaded.size, readOnly: loaded.readOnly, mtimeMs: loaded.mtimeMs, converted: loaded.converted };
    // O21: originalen er den fil, der blev åbnet (for en konverteret fil den oprindelige fil).
    copyOrigin.current = { seq, path: meta.path, name: meta.converted?.sourceName ?? meta.name, saved: false };
    setFileMeta(meta);
    const v = c.getViewState();
    setSpread(v.spread);
    setRotation(v.rotation);
    setPage(v.page);
    setPageCount(c.pagesCount);
    setScale(c.currentScale);
    setOpenError(null);
    setView("document");
    if (meta.path) {
      void recordRecent(meta, ac.signal);
      void flushSession(true);
    } else {
      if (meta.converted) {
        void recordRecent(meta, ac.signal);
        if (meta.converted.notice) notify(meta.converted.notice, "info");
      }
      void flushSession(false);
    }
    return true;
  });

  const openFrom = useStableCallback(
    async (
      load: () => Promise<LoadedFile>,
      displayName: string,
      initial?: InitialView | null,
      explicit = true,
      onLoadError?: (err: unknown) => boolean,
    ): Promise<boolean> => {
      if (explicit) explicitOpen.current = true;
      const seq = ++openSeq.current;
      openAbort.current?.abort();
      const previous: View = ctrlRef.current?.pdfDocument ? "document" : "library";
      setLoadingName(displayName);
      setConverting(platform.isDesktop && !isPdfPath(displayName));
      setView("loading");
      let loaded: LoadedFile;
      try {
        loaded = await load();
        if (seq === openSeq.current) setConverting(false);
      } catch (err) {
        if (seq !== openSeq.current) return false;
        setConverting(false);
        if ((err as { code?: string }).code === "cancelled") {
          setView(previous);
          return false;
        }
        // L-341: kalderen kan selv håndtere fejlen (fx "File not found"-dialogen); ellers toast som hidtil.
        if (!onLoadError?.(err)) notify(openErrorText(err, displayName), "error");
        if (!ctrlRef.current?.pdfDocument) void flushSession(false);
        setView(previous);
        return false;
      }
      if (seq !== openSeq.current) return false;
      let view = initial;
      const origin = loaded.path ?? loaded.converted?.sourcePath;
      if (view === undefined && origin) {
        const entry = await getRecentEntry(origin);
        view = entry ? viewFromEntry(entry) : null;
      }
      if (seq !== openSeq.current) return false;
      return openLoaded(loaded, view ?? null, seq);
    },
  );

  const openPath = useStableCallback((path: string, initial?: InitialView | null, explicit = true) =>
    openFrom(() => platform.readPath(path), basename(path), initial, explicit),
  );

  const goToLibrary = useStableCallback(async () => {
    openSeq.current++;
    platform.cancelConversion?.();
    setConverting(false);
    openAbort.current?.abort();
    dropPasswordPrompt();
    setSignatureOpen(false);
    setSearchOpen(false);
    // Remember where the reader was, but never reopen automatically after returning to the library.
    await flushSession(false);
    await editRef.current?.closeDocument().catch(() => undefined);
    await ctrlRef.current?.close();
    setFileMeta(null);
    setView("library");
    void refreshRecent();
  });

  /** Runs `run` now, or after the unsaved-changes dialog was resolved. */
  const guard = useStableCallback((run: () => void) => {
    if (ctrlRef.current?.isDirty() || editRef.current?.hasPendingText()) setPending((p) => p ?? { kind: "action", run });
    else run();
  });

  /** L-341: åbn fra listen over seneste filer. Findes filen ikke længere, vises en dialog i stedet for en toast. */
  const openRecent = useStableCallback((entry: RecentEntry) =>
    guard(() => {
      setMissing(null);
      void openFrom(() => platform.readPath(entry.path, entry.conversion), entry.name, viewFromEntry(entry), true, (err) => {
        if (!isNotFoundError(err)) return false;
        setMissing(entry);
        return true;
      });
    }),
  );
  /** Fjerner kun elementet fra listen (IndexedDB); selve filen røres aldrig. */
  const removeFromRecent = useStableCallback(async (entry: RecentEntry) => {
    await removeRecent(entry.path);
    await refreshRecent();
  });

  const openDialog = useStableCallback(() =>
    guard(() => {
      void (async () => {
        let picked: LoadedFile | null;
        try {
          if (platform.pickPath) {
            const chosen = await platform.pickPath();
            if (!chosen) return;
            if (!isPdfPath(chosen)) {
              await openPath(chosen);
              return;
            }
            picked = await platform.readPath(chosen);
          } else picked = await platform.openDialog();
        } catch (err) {
          notify(openErrorText(err, "The file"), "error");
          return;
        }
        if (picked) {
          const file = picked;
          await openFrom(async () => file, file.name);
        }
      })();
    }),
  );

  // ---- startup: explicit file > library (Å1: no automatic reopen of the last file) ----
  const booted = useRef(false);
  useEffect(() => {
    if (!controller || booted.current) return;
    booted.current = true;
    void (async () => {
      const [launch, raw, rec] = await Promise.all([platform.getLaunchFile().catch(() => null), getSession(), getRecent()]);
      setRecent(rec);
      const session = sanitizeSession(raw);
      if (session) setSidebar(session.sidebarOpen);
      if (explicitOpen.current) {
        setBooting(false);
        return;
      }
      const decision = decideStartup({
        launchFile: launch,
        session,
        recent: rec.map((e) => ({ path: e.path, page: e.page, scale: sanitizeScale(e.scale), rotation: e.rotation })),
      });
      setBooting(false);
      if (decision.kind === "library") {
        setView("library");
        return;
      }
      const spreadPref = decision.viewSource === "session" ? session?.spread : rec.find((e) => samePath(e.path, decision.path))?.spread;
      const initial = decision.view ? { ...decision.view, spread: spreadPref ?? false } : null;
      await openPath(decision.path, initial, decision.source === "launch");
    })();
  }, [controller, platform, openPath]);

  useEffect(() => platform.onOpenPath((path) => guard(() => void openPath(path))), [platform, guard, openPath]);
  // v1.09 (E9): hovedprocessen spørger ved hver lukning. Svaret kommer fra controlleren (synkront), ikke fra
  // React-tilstanden, som kan halte efter. Kun ved ugemte ændringer, og kun hvis anmodningen stadig er åben, vises dialogen.
  useEffect(
    () =>
      platform.onCloseRequested(({ id, reason }) => {
        let dirty = true; // fejler beregningen, spørges brugeren hellere end at tabe data (Opus-fund 4)
        try {
          dirty = (ctrlRef.current?.hasUnsavedChanges() ?? false) || (editRef.current?.hasPendingText() ?? false);
        } catch {
          dirty = true;
        }
        void platform.answerClose(id, dirty).then((open) => {
          if (dirty && open) setPending({ kind: reason, id });
        }, () => undefined);
      }),
    [platform],
  );

  // ---- drag and drop anywhere in the window ----
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const onEnter = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      setDragging(true);
    };
    const onOver = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    };
    const onLeave = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const onDrop = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      if (document.querySelector('[aria-modal="true"]')) return;
      const files = Array.from(e.dataTransfer?.files ?? []);
      // On desktop a non-PDF goes to the format modules, which also explain when one is missing.
      const dropped = files.find(isPdfFile) ?? (platform.isDesktop ? files[0] : undefined);
      if (!dropped) {
        notify("Only PDF files can be opened.", "error");
        return;
      }
      guard(() => void openFrom(() => platform.readDroppedFile(dropped), dropped.name));
    };
    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [platform, guard, openFrom, notify]);

  // Ø1: Ctrl+hjul/touchpad-knib må aldrig zoome hele siden (Chromiums sidezoom), heller ikke over
  // værktøjslinje og sidepanel. Visningen zoomer selv i ViewerController (container-lytteren kører først).
  useEffect(() => {
    const onWheel = (e: WheelEvent): void => {
      if (e.ctrlKey) e.preventDefault();
    };
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => window.removeEventListener("wheel", onWheel);
  }, []);

  // ---- save / save as / export ----
  const getSnapshot = async (): Promise<{ bytes: Uint8Array; seq: number } | null> => {
    try {
      const snap = (await ctrlRef.current?.saveSnapshot()) ?? null;
      // v1.13 (RED-071): efter indholdsredigering skrives hele filen igen.
      if (snap && editRef.current) return { ...snap, bytes: await editRef.current.prepareSave(snap.bytes) };
      return snap;
    } catch (err) {
      notify(`The document could not be prepared for saving${err instanceof Error ? `: ${err.message}` : "."}`, "error");
      return null;
    }
  };
  const reportProtection = (bytes: Uint8Array): void => {
    if (!ctrlRef.current?.encrypted) return;
    void requiresPassword(bytes).then((stays) =>
      notify(stays ? "The written file is still password-protected with the same password." : "Note: the written file is not password-protected.", "info"),
    );
  };
  const failed = (r: SaveResult): r is Extract<SaveResult, { ok: false }> => !r.ok;

  const adoptSavedAs = useStableCallback((path: string, mtimeMs?: number) => {
    const meta = fileRef.current;
    if (!meta) return;
    const next: FileMeta = { ...meta, path, name: basename(path), readOnly: false, mtimeMs, converted: undefined };
    setFileMeta(next);
    void recordRecent(next, openAbort.current?.signal ?? new AbortController().signal);
    void flushSession(true);
  });

  // D7: Gem spørger, før en eksisterende fil overskrives. saveInner venter på svaret inde i skrivekøen.
  const askOverwrite = (name: string): Promise<OverwriteChoice> =>
    new Promise((resolve) => {
      overwriteResolver.current?.("cancel");
      overwriteResolver.current = resolve;
      setOverwriteName(name);
    });
  const answerOverwrite = (choice: OverwriteChoice): void => {
    const resolve = overwriteResolver.current;
    overwriteResolver.current = null;
    setOverwriteName(null);
    resolve?.(choice);
  };

  // ---- v1.27 (D17): beskyttede og signerede PDF'er gemmes som en ny fil ----
  const askCopy = (name: string, lines: string[]): Promise<boolean> =>
    new Promise((resolve) => {
      copyResolver.current?.(false);
      copyResolver.current = resolve;
      setCopyPrompt({ name, lines });
    });
  const answerCopy = (ok: boolean): void => {
    const resolve = copyResolver.current;
    copyResolver.current = null;
    setCopyPrompt(null);
    resolve?.(ok);
  };
  /** null = gem som hidtil. */
  const copyRule = async (): Promise<{ policy: DocPolicy; origin: { seq: number; path: string | null; name: string; saved: boolean } } | null> => {
    const c = ctrlRef.current;
    const meta = fileRef.current;
    const ec = editRef.current;
    if (!c?.pdfDocument || !meta || !ec?.needsCopyCheck()) return null;
    const seq = openSeq.current;
    let policy: DocPolicy | null;
    try {
      policy = await ec.copyPolicy();
    } catch {
      if (seq !== openSeq.current) return null;
      throw new Error("The document could not be checked for protection or digital signatures. Nothing was saved.");
    }
    if (!policy || seq !== openSeq.current) return null;
    if (copyOrigin.current?.seq !== seq) copyOrigin.current = { seq, path: meta.path, name: meta.converted?.sourceName ?? meta.name, saved: false };
    return { policy, origin: copyOrigin.current };
  };
  const prepareCopy = async (c: ViewerController): Promise<{ bytes: Uint8Array; seq: number; facts: OutputFacts } | null> => {
    const snap = await getSnapshot();
    if (!snap) return null;
    try {
      const m = await c.measureOutput(snap.bytes, c.hasPendingAnnotations());
      return { ...m, seq: snap.seq };
    } catch (err) {
      notify(`The document could not be prepared for saving${err instanceof Error ? `: ${err.message}` : "."}`, "error");
      return null;
    }
  };
  const reportCopy = (policy: DocPolicy, facts: OutputFacts): void => {
    const text = afterCopyText(policy, facts);
    if (text) notify(text, "info", 7000);
  };
  const writeCopy = async (kind: "saveAs" | "export", rule: NonNullable<Awaited<ReturnType<typeof copyRule>>>): Promise<boolean> => {
    const c = ctrlRef.current;
    const meta = fileRef.current;
    if (!c?.pdfDocument || !meta) return false;
    const seq = openSeq.current;
    const stale = (): boolean => seq !== openSeq.current || fileRef.current !== meta;
    const out = await prepareCopy(c);
    if (!out || stale()) return false;
    const lines = out.facts.changed ? copyConsequences(rule.policy, out.facts) : [];
    if (lines.length > 0 && (!(await askCopy(rule.origin.name, lines)) || stale())) return false;
    const name = !out.facts.changed ? `${stem(meta.name)} (copy).pdf` : copyName(rule.origin.name);
    const result = platform.writeCopy
      ? await platform.writeCopy(kind, out.bytes, name, originOf(meta), rule.origin.path)
      : await (kind === "export" ? platform.exportCopy(out.bytes, name, meta.path) : platform.saveAs(out.bytes, name, meta.path));
    if (!result) return false;
    if (failed(result)) {
      notify(saveErrorText(result), "error");
      return false;
    }
    if (kind === "export") {
      notify(platform.isDesktop ? `Exported a copy to ${basename(result.path)}` : `Downloaded ${result.path}`, "success");
    } else {
      if (stale()) return true;
      c.markSaved(out.seq);
      if (platform.isDesktop) {
        // En uændret kopi er gemt uden oplysning om følgerne, så den første ændring skal stadig igennem dialogen.
        rule.origin.saved = out.facts.changed;
        adoptSavedAs(result.path, result.mtimeMs);
      }
      notify(platform.isDesktop ? `Saved as ${basename(result.path)}` : `Downloaded ${result.path}`, "success");
    }
    reportCopy(rule.policy, out.facts);
    return true;
  };

  const saveAsInner = useStableCallback(async (chosenPath?: string): Promise<boolean> => {
    const c = ctrlRef.current;
    const meta = fileRef.current;
    if (!c?.pdfDocument || !meta) return false;
    if (chosenPath === undefined) {
      const before = openSeq.current;
      const rule = await copyRule();
      if (before !== openSeq.current) return false;
      if (rule) return writeCopy("saveAs", rule);
    }
    // v1.22 (runde 2, P3-9): samme tegn på «andet dokument» som i saveInner (genindlæsning udskifter pdf.js-dokumentet).
    const seq = openSeq.current;
    const snap = await getSnapshot();
    if (!snap) return false;
    const bytes = snap.bytes;
    const result = chosenPath !== undefined ? await platform.writeTo(chosenPath, bytes, "saveAs") : await platform.saveAs(bytes, meta.name, originOf(meta));
    if (!result) return false;
    if (failed(result)) {
      notify(saveErrorText(result), "error");
      return false;
    }
    // Review 2, fund 3: et andet dokument kan være åbnet, mens der blev gemt.
    if (seq !== openSeq.current || fileRef.current !== meta) return true;
    c.markSaved(snap.seq);
    if (platform.isDesktop) adoptSavedAs(result.path, result.mtimeMs);
    notify(platform.isDesktop ? `Saved as ${basename(result.path)}` : `Downloaded ${result.path}`, "success");
    reportProtection(bytes);
    return true;
  });

  /**
   * v1.22 (Opus v1.22 P1-1): lægger teksten i et åbent felt ind og får visningen til at vise rettelsen, før snapshottet
   * tages. Inde i withEdit()/hold() udskydes genindlæsningen ellers, og den gemte fil ville mangle teksten.
   */
  const commitOpenForDialog = useStableCallback(async (seq: number): Promise<boolean> => {
    await editRef.current?.commitOpenTextQuietly();
    await editRef.current?.applyPendingNow();
    // Genindlæsningen udskifter pdf.js-dokumentet, så det må ikke bruges som tegn på, at brugeren har åbnet et andet
    // dokument. openSeq tælles kun op, når et dokument åbnes eller biblioteket vises.
    return seq === openSeq.current && ctrlRef.current?.pdfDocument != null && fileRef.current !== null;
  });

  const saveInner = useStableCallback(async (commitOpenText = false, info?: { skipped: boolean }): Promise<boolean> => {
    const c = ctrlRef.current;
    const meta = fileRef.current;
    if (!c?.pdfDocument || !meta) return false;
    const seq = openSeq.current;
    const rule = await copyRule();
    if (seq !== openSeq.current || fileRef.current !== meta) return false;
    // Originalen overskrives aldrig. En kopi, der er gemt i denne omgang, kan opdateres efter det sædvanlige spørgsmål.
    // O22: hasPendingAnnotations() er også sand for gemte noter, så kun ikke-gemte ændringer tæller.
    if (rule && !c.hasUnsavedChanges()) {
      notify("There are no changes to save.", "info");
      return true;
    }
    if (rule && (!rule.origin.saved || !meta.path || meta.readOnly)) return writeCopy("saveAs", rule);
    if (!meta.path || meta.readOnly) {
      if (meta.path) notify("This file is read-only. Choose where to save a copy.", "info");
      // v1.22 (Opus v1.22 P2-1): vælg stien først, så en annulleret filvælger ikke lægger teksten i feltet ind.
      let chosen: string | undefined;
      if (commitOpenText && platform.chooseSaveAsPath) {
        const picked = await platform.chooseSaveAsPath(meta.name, originOf(meta));
        if (picked === null || seq !== openSeq.current || fileRef.current !== meta) return false;
        chosen = picked;
      }
      // v1.22: «Save» i lukkedialogen tager også her teksten i et åbent felt med.
      if (commitOpenText && !(await commitOpenForDialog(seq))) return false;
      return saveAsInner(chosen);
    }
    const choice = await askOverwrite(meta.name);
    // Et andet dokument kan være åbnet, mens dialogen stod åben: så skrives intet.
    if (choice === "cancel" || seq !== openSeq.current || fileRef.current !== meta) return false;
    let chosen: string | undefined;
    if (choice === "saveAs" && commitOpenText && platform.chooseSaveAsPath) {
      const picked = await platform.chooseSaveAsPath(meta.name, meta.path);
      if (picked === null || seq !== openSeq.current || fileRef.current !== meta) return false;
      chosen = picked;
    }
    if (commitOpenText) {
      // v1.21 (D7) / v1.22: tag teksten i et åbent felt med, nu hvor brugeren har bekræftet.
      if (!(await commitOpenForDialog(seq))) return false;
      // v1.22: blev teksten afvist, og er intet andet ændret, skrives filen ikke igen.
      // v1.22 (runde 2, P3-2): kun ved «Overwrite»; ved «Save as…» skal den valgte nye fil stadig skrives.
      if (choice !== "saveAs" && editRef.current?.hasPendingText() && !c.hasUnsavedChanges()) {
        if (info) info.skipped = true;
        return true;
      }
    }
    if (rule) {
      if (choice === "saveAs") return writeCopy("saveAs", rule);
      const out = await prepareCopy(c);
      if (!out || seq !== openSeq.current || fileRef.current !== meta) return false;
      const res = await platform.save(meta.path, out.bytes, meta.name, meta.mtimeMs);
      if (failed(res)) {
        notify(saveErrorText(res), "error");
        return false;
      }
      if (seq !== openSeq.current || fileRef.current !== meta) return true;
      c.markSaved(out.seq);
      setFileMeta({ ...meta, mtimeMs: res.mtimeMs });
      notify(`Saved ${meta.name}`, "success");
      reportCopy(rule.policy, out.facts);
      return true;
    }
    if (choice === "saveAs") return saveAsInner(chosen);
    const snap = await getSnapshot();
    if (!snap) return false;
    const bytes = snap.bytes;
    const result = await platform.save(meta.path, bytes, meta.name, meta.mtimeMs);
    if (failed(result)) {
      notify(saveErrorText(result), "error");
      return false;
    }
    if (seq !== openSeq.current || fileRef.current !== meta) return true; // review 2, fund 3
    c.markSaved(snap.seq);
    setFileMeta({ ...meta, mtimeMs: result.mtimeMs }); // review 2, fund 7: undefined slår tjekket fra
    notify(`Saved ${meta.name}`, "success");
    reportProtection(bytes);
    return true;
  });

  const exportCopyInner = useStableCallback(async () => {
    const meta = fileRef.current;
    if (!ctrlRef.current?.pdfDocument || !meta) return;
    const before = openSeq.current;
    const rule = await copyRule();
    if (before !== openSeq.current) return;
    if (rule) {
      await writeCopy("export", rule);
      return;
    }
    const bytes = (await getSnapshot())?.bytes;
    if (!bytes) return;
    const result = await platform.exportCopy(bytes, `${stem(meta.name)} (copy).pdf`, originOf(meta));
    if (!result) return;
    if (failed(result)) {
      notify(saveErrorText(result), "error");
      return;
    }
    notify(platform.isDesktop ? `Exported a copy to ${basename(result.path)}` : `Downloaded ${result.path}`, "success");
    reportProtection(bytes);
  });

  // Review-fund 1: kun én gem/gem som/eksport ad gangen (ingen samtidige skrivninger til samme fil).
  // Review 2, fund 4: en anmodning under en igangværende skrivning venter og køres bagefter (kø, ikke afvisning).
  const writeQueue = useRef<Promise<unknown>>(Promise.resolve());
  const enqueueWrite = useStableCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const run = writeQueue.current.catch(() => undefined).then(fn);
    writeQueue.current = run;
    return run;
  });
  // v1.13 (#1/#2): ventende indholdsændringer anvendes først (fejl gør skrivningen synligt mislykket, dirty bevares),
  // og genindlæsning udskydes, mens der skrives, så pdf.js-dokumentet ikke udskiftes midt i en gemning.
  const withEdit = <T,>(fn: () => Promise<T>): Promise<T> => (editRef.current ? editRef.current.hold(fn) : fn());
  const editFailed = (err: unknown): false => {
    notify(`The document could not be prepared for saving${err instanceof Error ? `: ${err.message}` : "."}`, "error");
    return false;
  };
  const saveAs = useStableCallback(() => enqueueWrite(() => withEdit(saveAsInner).catch(editFailed)));
  const save = useStableCallback(() => enqueueWrite(() => withEdit(saveInner).catch(editFailed)));
  /** v1.22: gemning fra «Save» i lukkedialogen; teksten i et åbent felt tages med, efter at overskrivning er bekræftet. */
  const saveFromDialog = useStableCallback(async (): Promise<{ ok: boolean; skipped: boolean }> => {
    const info = { skipped: false };
    const ok = await enqueueWrite(() => withEdit(() => saveInner(true, info)).catch(editFailed));
    return { ok, skipped: info.skipped };
  });
  const exportCopy = useStableCallback(() => enqueueWrite(() => withEdit(exportCopyInner).catch((err: unknown) => { editFailed(err); })));

  // ---- unsaved-changes dialog (close, restart-to-update, switching documents) ----
  const resolvePending = useStableCallback(async (choice: "save" | "discard" | "cancel") => {
    const p = pending;
    if (!p) return;
    if (choice === "cancel") {
      setPending(null);
      if (p.kind !== "action") platform.cancelClose(p.id);
      return;
    }
    if (choice === "save") {
      setPendingBusy(true);
      // v1.21 (D7): teksten i et åbent felt tages med, før filen gemmes (feltet gemmer ikke selv, når dialogen har fokus).
      // v1.22: det sker først inde i saveInner, når overskrivning er bekræftet, så Overwrite → Cancel ikke lægger teksten ind.
      const { ok, skipped } = await saveFromDialog();
      setPendingBusy(false);
      if (!ok) return; // keep the dialog: the user can retry, discard or cancel
      // v1.20: en afvist rettelse er ikke med i filen: bliv i dokumentet, så teksten ikke går tabt.
      if (editRef.current?.hasPendingText()) {
        setPending(null);
        if (p.kind !== "action") platform.cancelClose(p.id);
        // v1.21: ligger teksten som husket udkast uden åbent felt, vises den igen, så den kan rettes eller annulleres.
        const shown = editRef.current?.showDraft() ?? false;
        // v1.21: sig kun «tryk Esc», når der faktisk er et felt at rette i.
        // v1.22 (runde 2, P3-2/P3-5): sig om filen faktisk blev skrevet, og hvorfor teksten ikke kunne lægges ind.
        const why = editRef.current?.quietRejectionReason;
        const head = skipped ? "Filen er ikke skrevet igen" : "Filen er gemt";
        const open = shown || editRef.current?.hasOpenEditor();
        // v1.22 (runde 3, P3-5): særskilt besked, når udkastet venter på en side, der ikke er tegnet, og når afsnittet ikke findes.
        const waiting = !open && (editRef.current?.isWaitingForPage() ?? false);
        // v1.22 (runde 4, P3-2): under pause (noter) findes afsnittet; teksten vises igen, når Rediger genoptages.
        const paused = !open && (editRef.current?.isPaused() ?? false);
        notify(
          open
            ? head + ", men teksten i redigeringsfeltet er ikke lagt ind" + (why ? " (" + why + ")" : "") + ". Ret den, eller tryk Esc."
            : paused
              ? head + ", men husket tekst fra redigeringsfeltet er ikke med. Vælg Vælg eller forlad Rediger for at se teksten igen."
              : waiting
              ? head + ", men husket tekst til et afsnit er ikke med. Vis siden med afsnittet for at se teksten, eller forlad Rediger for at få den i udklipsholderen."
              : head + ", men husket tekst til et afsnit, der ikke findes mere, er ikke med. Fortryd kan bringe afsnittet tilbage; ellers får du teksten i udklipsholderen, når du forlader Rediger.",
          "error",
        );
        return;
      }
    }
    // v1.22 (Opus v1.22 P3-4): «Don't save» kasserer også teksten i et åbent felt uden besked og uden at røre udklipsholderen.
    if (choice === "discard") editRef.current?.discardPendingText();
    setPending(null);
    if (p.kind === "action") {
      p.run();
      return;
    }
    await flushSession(true);
    await platform.confirmClose(p.id);
  });

  // ---- print ----
  const print = useStableCallback(async () => {
    const c = ctrlRef.current;
    const doc = c?.pdfDocument;
    if (!c || !doc || printAbort.current) return;
    const ac = new AbortController();
    printAbort.current = ac;
    setPrinting({ done: 0, total: doc.numPages });
    try {
      await withEdit(() => printDocument({ saveDocument: () => c.saveBytes() }, { password: c.password, signal: ac.signal, onProgress: (done, total) => setPrinting({ done, total }) }));
    } catch (err) {
      if (!isAbortError(err)) notify(`The document could not be prepared for printing${err instanceof Error ? `: ${err.message}` : "."}`, "error");
    } finally {
      printAbort.current = null;
      setPrinting(null);
    }
  });

  // ---- preferences ----
  const changeTheme = useStableCallback(async (next: ThemePreference) => {
    setThemePref(next);
    void setPref("theme", next);
    try {
      await platform.setSettings({ theme: next });
    } catch {
      notify("The theme preference could not be saved.", "error");
    }
  });
  const changeNight = useStableCallback(async (enabled: boolean) => {
    setNight(enabled);
    void setPref("nightReading", enabled);
    try {
      await platform.setSettings({ nightReading: enabled });
    } catch {
      notify("The night reading preference could not be saved.", "error");
    }
  });
  const changeUiFont = useStableCallback(async (next: UiFont) => {
    setUiFont(next);
    void setPref("uiFont", next);
    try {
      await platform.setSettings({ uiFont: next });
    } catch {
      notify("The interface font preference could not be saved.", "error");
    }
  });
  const changeUiFontSize = useStableCallback(async (requested: UiFontSize) => {
    // v1.11: kun gyldige px-tal (14–24); alt andet giver standarden (v1.12: 18 px).
    const next = sanitizeUiFontSize(requested);
    setUiFontSize(next);
    void setPref("uiFontSize", next);
    // v1.12: et aktivt valg migreres aldrig væk (heller ikke 20 px).
    void setPref("uiFontSizeChosen", true);
    try {
      await platform.setSettings({ uiFontSize: next });
    } catch {
      notify("The interface font size preference could not be saved.", "error");
    }
  });
  const toggleFullscreen = useStableCallback(async () => setFullscreen(await platform.toggleFullscreen()));

  const toolSeq = useRef(0);
  const selectTool = useStableCallback((name: ToolName) => {
    const c = ctrlRef.current;
    if (!c?.pdfDocument) return;
    const ec = editRef.current;
    const seq = ++toolSeq.current;
    // v1.27 (D30): brugerens valg går forud for et ventende automatisk skift.
    c.cancelAutoSwitch(name === "select" || (name === "text" && !ec?.state().annotOnly));
    if (ec?.state().active) {
      if (ec.state().annotOnly && (name === "select" || name === "text")) {
        // v1.27 (D17): «Vælg» er almindelig markering, og «Ny tekst» er en tekstannotering.
        setSignatureOpen(false);
        c.setTool(name).catch(() => notify("That tool is not available right now.", "error"));
        return;
      }
      if (name === "select") {
        setSignatureOpen(false);
        void (async () => {
          await ec.resumeFromAnnotations();
          if (seq !== toolSeq.current || !ec.state().active || ec.state().paused) return;
          ec.setInsertMode("select", { showDraft: true });
          await c.setTool("select").catch(() => undefined);
        })();
        return;
      }
      if (name === "text") {
        setSignatureOpen(false);
        void (async () => {
          await ec.resumeFromAnnotations();
          if (seq !== toolSeq.current || !ec.state().active || ec.state().paused) return;
          ec.setInsertMode("addText");
        })();
        return;
      }
      if (name === "signature") {
        void (async () => {
          await ec.pauseForAnnotations();
          if (seq !== toolSeq.current || !ec.state().active || !ec.state().paused) return;
          setSignatureOpen(true);
        })();
        return;
      }
      // Overstreg (highlight), Tegn (draw) eller Vælg og flyt (move) inde i Rediger-tilstand
      setSignatureOpen(false);
      void (async () => {
        await ec.pauseForAnnotations();
        if (seq !== toolSeq.current || !ec.state().active || !ec.state().paused) return;
        c.setTool(name).catch(() => notify("That tool is not available right now.", "error"));
      })();
      return;
    }
    if (name === "signature") {
      setSignatureOpen(true);
      return;
    }
    c.setTool(name).catch(() => notify("That tool is not available right now.", "error"));
  });
  const triggerAddImage = useStableCallback(() => {
    const ec = editRef.current;
    if (!ec?.state().active || ec.state().annotOnly) return;
    setSignatureOpen(false);
    // Klik synkront på filvælgeren, så Chromium aldrig blokerer brugeraktiveringen; resume kører i onChange.
    addImgInputRef.current?.click();
  });
  const triggerReplaceImage = useStableCallback(() => { replaceImgInputRef.current?.click(); });
  const deleteSelection = useStableCallback(() => {
    if (pdfiumActive) {
      if (!editRef.current?.state().editingText) void editRef.current?.deleteSelected();
    } else {
      controller?.deleteSelected();
    }
  });
  const toggleEdit = useStableCallback(async () => {
    const ec = editRef.current;
    if (!ec || !ctrlRef.current?.pdfDocument) return;
    // v1.14 (A3): et tryk på E, mens Edit stadig åbner, skal lukke igen, når det er åbnet. exit() venter på åbningen.
    setSignatureOpen(false); // review M5: altid lukket, også når et tryk vender en lukning til en åbning
    const hadUndo = ctrlRef.current?.editorState.canUndo ?? false;
    toolSeq.current++;
    ctrlRef.current.cancelAutoSwitch();
    const r = await ec.toggle();
    if (!ec.state().active) void ctrlRef.current?.setTool("select").catch(() => undefined);
    if (r && !r.ok && r.refused && lastToast.current !== r.refused) notify(r.refused, "error");
    if (r?.ok && hadUndo && ec.state().active && !ec.state().annotOnly) notify("Annotation undo history is cleared when you edit page content.", "info");
  });
  const setToolParam = useStableCallback(<K extends keyof ToolParams>(key: K, value: ToolParams[K]) => {
    const c = ctrlRef.current;
    if (!c) return;
    c.setToolParam(key, value);
    setParams(c.toolParams);
  });
  const toggleSidebar = useStableCallback(() => {
    setSidebar(!sidebarRef.current);
    scheduleSession();
  });
  // v1.12: skillelinjen ved miniaturerne. Sammenfoldet = sidebarOpen false (samme tilstand som knappen og Ctrl+B).
  const changeSidebarSplit = useStableCallback((s: SplitState) => {
    setSidebarWidth(s.width);
    if (s.open !== sidebarRef.current) setSidebar(s.open);
  });
  const commitSidebarSplit = useStableCallback((s: SplitState) => {
    changeSidebarSplit(s);
    void setPref("sidebarWidth", s.width);
    void flushSession(true); // sidebarOpen gemmes i sessionen som hidtil, men straks
  });
  // Under træk holdes visningens bredde fast, så pdf.js kun skalerer om én gang (ved slip) via sin ResizeObserver (jf. E10).
  const freezeViewer = useStableCallback(() => {
    const el = containerRef.current;
    if (el) el.style.width = `${el.getBoundingClientRect().width}px`;
  });
  const releaseViewer = useStableCallback(() => {
    const el = containerRef.current;
    if (el) el.style.width = "";
  });
  const changeLibrarySplit = useStableCallback((s: SplitState) => {
    setLibraryListWidth(s.width);
    setLibraryListOpen(s.open);
  });
  const commitLibrarySplit = useStableCallback((s: SplitState) => {
    changeLibrarySplit(s);
    void setPref("libraryListWidth", s.width);
    void setPref("libraryListOpen", s.open);
  });
  const openSearch = useStableCallback(() => {
    setSearchOpen(true);
    setSearchFocus((n) => n + 1);
  });
  const onSearchInfo = useStableCallback((query: string, results: number) => {
    searchInfo.current = { query, results };
  });
  const goToPage = useStableCallback((n: number) => ctrlRef.current?.goToPage(n));

  const actions: ToolbarActions = {
    open: openDialog,
    save: () => void save(),
    saveAs: () => void saveAs(),
    exportCopy: () => void exportCopy(),
    print: () => void print(),
    library: () => guard(() => void goToLibrary()),
    toggleSidebar,
    goToPage,
    previousPage: () => controller?.previousPage(),
    nextPage: () => controller?.nextPage(),
    zoomIn: () => controller?.zoomIn(),
    zoomOut: () => controller?.zoomOut(),
    setScale: (v) => controller?.setScale(v),
    rotate: () => {
      controller?.rotate(90);
      scheduleSession();
    },
    toggleSpread: () => {
      controller?.setSpread(!spread);
      setSpread(!spread);
      scheduleSession();
    },
    tool: selectTool,
    addImage: triggerAddImage,
    replaceImage: triggerReplaceImage,
    deleteSelection,
    param: setToolParam,
    // v1.17: i Rediger-tilstand går Fortryd/Gentag til EditController (når PDFium er aktiv) eller pdf.js (ved Overstreg/Tegn/Underskrift).
    undo: () => { if (pdfiumActive) editUndo(); else controller?.undo(); },
    redo: () => { if (pdfiumActive) editRedo(); else controller?.redo(); },
    toggleSearch: () => (searchOpen ? setSearchOpen(false) : openSearch()),
    toggleNight: () => void changeNight(!night),
    cycleTheme: () => void changeTheme(THEME_ORDER[(THEME_ORDER.indexOf(themePref) + 1) % THEME_ORDER.length] ?? "light"),
    toggleFullscreen: () => void toggleFullscreen(),
    info: () => setDialog("info"),
    shortcuts: () => setDialog("shortcuts"),
    about: () => setDialog("about"),
    font: () => setDialog("font"),
    conversionOptions: () => setDialog("conversion"),
  };

  useShortcuts(
    {
      open: actions.open,
      save: actions.save,
      saveAs: actions.saveAs,
      exportCopy: actions.exportCopy,
      print: actions.print,
      search: openSearch,
      findNext: () => controller?.findNext(),
      findPrevious: () => controller?.findPrevious(),
      zoomIn: actions.zoomIn,
      zoomOut: actions.zoomOut,
      fitWidth: () => controller?.setScale("page-width"),
      undo: actions.undo,
      redo: actions.redo,
      deleteSelection,
      editText: () => (pdfiumActive && !editRef.current?.state().editingText ? (editRef.current?.startInlineTextEdit() ?? false) : false),
      nudge: (dx, dy) => {
        const ec = editRef.current;
        if (!pdfiumActive || !ec || !ec.state().selectedId || ec.state().editingText) return false;
        void ec.moveSelected(dx, dy);
        return true;
      },
      tool: selectTool,
      addImage: triggerAddImage,
      copy: () => {
        const ec = editRef.current;
        if (!pdfiumActive || !ec || !ec.state().selectedId || ec.state().editingText) return false;
        void ec.copySelected();
        return true;
      },
      cut: () => {
        const ec = editRef.current;
        if (!pdfiumActive || !ec || !ec.state().selectedId || ec.state().editingText) return false;
        void ec.cutSelected();
        return true;
      },
      paste: () => {
        const ec = editRef.current;
        if (!pdfiumActive || !ec || ec.state().editingText) return false;
        const targetPage = Math.max(1, ctrlRef.current?.getViewState().page ?? page);
        void ec.pasteAtPage(targetPage);
        return true;
      },
      night: actions.toggleNight,
      fullscreen: actions.toggleFullscreen,
      sidebar: toggleSidebar,
      rotate: actions.rotate,
      shortcuts: actions.shortcuts,
      toggleEdit: () => void toggleEdit(),
      firstPage: () => controller?.goToPage(1),
      lastPage: () => controller?.goToPage(controller.pagesCount),
      nextPage: actions.nextPage,
      previousPage: actions.previousPage,
      escape: () => {
        // v1.13 (#9): Esc fravælger først et markeret objekt (og kun det); dialoger har deres egen Esc.
        if (document.querySelector('[aria-modal="true"]')) return false;
        if (editRef.current?.cancelInlineTextEdit()) return true;
        if (editRef.current?.state().insertMode === "addText") {
          editRef.current.setInsertMode("select", { showDraft: true });
          return true;
        }
        if (editRef.current?.deselect()) return true;
        if (searchOpen) {
          setSearchOpen(false);
          return true;
        }
        if (fullscreen) {
          void toggleFullscreen();
          return true;
        }
        return false;
      },
    },
    docOpen,
    editActive,
    editPaused,
  );

  // ---- test hooks (BJPDF_TEST only) ----
  const uiState = useRef({
    view, file, sidebarOpen, tool: editor.tool as ToolName, themePref, night, uiFont, uiFontSize,
    sidebarWidth: sidebarW, libraryListWidth: libraryW, libraryListOpen,
  });
  useEffect(() => {
    uiState.current = {
      view, file, sidebarOpen, tool: signatureOpen ? "signature" : editor.tool, themePref, night, uiFont, uiFontSize,
      sidebarWidth: sidebarW, libraryListWidth: libraryW, libraryListOpen,
    };
  });
  useEffect(() => {
    if (!controller) return undefined;
    return installTestHooks({
      isTest: platform.isTest,
      platform,
      controller,
      edit: () => editRef.current,
      actions: {
        getUiState: () => {
          const s = uiState.current;
          return {
            view: s.view, path: s.file?.path ?? null, name: s.file?.name ?? null, sidebarOpen: s.sidebarOpen, tool: s.tool,
            theme: s.themePref, nightReading: s.night, uiFont: s.uiFont, uiFontSize: s.uiFontSize, searchQuery: searchInfo.current.query,
            sidebarWidth: s.sidebarWidth, libraryListWidth: s.libraryListWidth, libraryListOpen: s.libraryListOpen,
            searchResults: searchInfo.current.results, lastToast: lastToast.current,
          };
        },
        openPath: (path) => openPath(path),
        goToLibrary: () => goToLibrary(),
        setTheme: (t) => changeTheme(t),
        setNightReading: (b) => changeNight(b),
        setUiFont: (f) => changeUiFont(f),
        setUiFontSize: (sz) => changeUiFontSize(sz),
        setTool: (n) => selectTool(n),
        save: () => save(),
        adoptSavedAs: (p, m) => adoptSavedAs(p, m),
        openSignature: () => setSignatureOpen(true),
      },
    });
  }, [controller, platform, openPath, goToLibrary, changeTheme, changeNight, changeUiFont, changeUiFontSize, selectTool, save, adoptSavedAs, lastToast]);

  // v1.25: efter en godkendt underskrift bliver den markeret i «Vælg og flyt», så den kan flyttes straks,
  // og Ctrl+Z kan fortryde den (annoteringernes fortryd-historik bevares, fordi «Vælg» ikke genoptages).
  const signatureHost = useMemo<SignatureHost | null>(
    () => (controller ? {
      viewer: controller,
      isTest: platform.isTest,
      notify,
      signaturesOn: (pageIndex: number) => controller.signatureCount(pageIndex),
      onPlaced: (pageIndex: number, before: number) => {
        const c = controller;
        const switched = c.setTool("move");
        const current = c.toolChoice();
        void switched.then(async () => {
          // Editoren oprettes asynkront; prøv igen, til den kan markeres (højst ca. 1,5 s).
          for (let n = 0; n < 30 && current(); n++) {
            if (c.selectLastSignature(pageIndex, before)) return;
            await new Promise((r) => window.setTimeout(r, 50));
          }
        }).catch(() => undefined);
      },
    } : null),
    [controller, platform, notify],
  );

  // v1.25: i «Vælg» skifter et tryk på en underskrift eller markering til «Vælg og flyt» og markerer den.
  const annotSelect = annotOnly && editor.tool === "select";
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !(pdfiumActive || annotSelect) || signatureOpen) return undefined;
    // D12: et træk er tekstmarkering, ikke et klik. Først et tryk uden bevægelse (slip) skifter til «Vælg og flyt»,
    // så et træk hen over tekst inde i en tegnet ramme markerer teksten og bliver i «Vælg».
    let press: { id: number; x: number; y: number; moved: boolean } | null = null;
    const onDown = (e: PointerEvent): void => {
      press = null;
      if (e.button !== 0) return;
      const c = ctrlRef.current;
      if (!c?.pdfDocument) return;
      const t = e.target;
      if (!(t instanceof Element) || !t.closest(".page")) return;
      press = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
    };
    const onMove = (e: PointerEvent): void => {
      if (!press || e.pointerId !== press.id || press.moved) return;
      if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > (e.pointerType === "mouse" ? 4 : 8)) press.moved = true;
    };
    const onUp = (e: PointerEvent): void => {
      const p = press;
      press = null;
      if (!p || e.pointerId !== p.id || p.moved || e.type === "pointercancel") return;
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > (e.pointerType === "mouse" ? 4 : 8)) return;
      const c = ctrlRef.current;
      if (!c?.pdfDocument) return;
      void c.activateAnnotationAt(p.x, p.y, annotSelect).then((hit) => {
        if (hit) void editRef.current?.pauseForAnnotations();
      }).catch(() => undefined);
    };
    el.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
    return () => {
      el.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
    };
  }, [controller, pdfiumActive, annotSelect, signatureOpen]);

  const activeTool: ToolName = signatureOpen ? "signature" : editor.tool;
  const toolbarProps = (toolParams: ToolParams) => ({
    enabled: docOpen, page, pageCount, scale, preset, spread, sidebarOpen, searchOpen, tool: activeTool, params: toolParams,
    canUndo: pdfiumActive ? (edit?.canUndo ?? false) : editor.canUndo,
    canRedo: pdfiumActive ? (edit?.canRedo ?? false) : editor.canRedo,
    dirty: editor.dirty, night, theme: themePref, fullscreen,
    printing: printing !== null, actions, editActive, editPaused, annotOnly, editInsertMode,
    imageSelected: pdfiumActive && Boolean(edit?.selectedId) && edit?.selectedType === "image",
    canDelete: pdfiumActive ? Boolean(edit?.selectedId) : editor.hasSelection,
    onToggleEdit: () => void toggleEdit(),
    conversionLabel: file?.converted?.options.length ? file.converted.optionsLabel : undefined,
  });

  return (
    <div className={`app${night ? " night" : ""}${fullscreen ? " is-fullscreen" : ""}`}>
      {!fullscreen && <TitleBar title={file?.converted?.sourceName ?? file?.name ?? (view === "loading" ? loadingName : null)} dirty={editor.dirty} />}
      {chrome && params && <Toolbar {...toolbarProps(params)} />}
      {docOpen && editActive && (
        <>
          <input
            ref={replaceImgInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              void handleReplaceImageFile(f);
            }}
          />
          <input
            ref={addImgInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              void handleAddImageFile(f);
            }}
          />
        </>
      )}
      <main className="workspace" style={workspaceStyle}>
        {chrome && sidebarOpen && !fullscreen && controller && (
          <Sidebar controller={controller} docId={docId} pageCount={docOpen ? pageCount : 0} currentPage={page} rotation={rotation} onSelect={goToPage} />
        )}
        {/* v1.12: trækbar skillelinje; helt til venstre = miniaturerne skjules (samme tilstand som «Thumbnails»/Ctrl+B). */}
        {chrome && !fullscreen && controller && (
          <Splitter className="for-sidebar" label="Resize thumbnails" railTitle="Drag to show thumbnails" open={sidebarOpen} width={sidebarW}
            min={SIDEBAR_SPLIT.min} max={sidebarMax} onChange={changeSidebarSplit} onCommit={commitSidebarSplit}
            onDragStart={freezeViewer} onDragEnd={releaseViewer} />
        )}
        <section className="reading" aria-label="Document">
          <div id="viewerContainer" ref={containerRef} className="viewer-container" tabIndex={0} aria-label="Pages" inert={!docOpen}>
            <div ref={viewerRef} className="pdfViewer" />
          </div>
          {/* v1.17: i Læs-tilstand er brugerfladen ren uden rød/mørk redigeringsboks; i Rediger vises én aktiv værktøjslinje. */}
          {chrome && params && docOpen && editActive && <ToolPill {...toolbarProps(params)} />}
          {docOpen && editActive && edit?.busy && (
            <div className="bjpdf-busy-pill" role="status" aria-live="polite">Arbejder…</div>
          )}
          {view === "loading" && (
            <div className="state-overlay" role="status" aria-live="polite">
              {!booting && (
                <>
                  <span className="spinner" aria-hidden="true" />
                  {converting ? (
                    <>
                      <span>Converting {loadingName} to PDF…</span>
                      <button type="button" className="btn small" onClick={() => platform.cancelConversion?.()}>Cancel</button>
                    </>
                  ) : <span>{loadingName ? `Opening ${loadingName}…` : "Opening…"}</span>}
                </>
              )}
            </div>
          )}
          {view === "error" && (
            <div className="state-overlay">
              <div className="error-card" role="alert">
                <h2>This document could not be opened</h2>
                <p className="muted">{openError}</p>
                <div className="row">
                  <button type="button" className="btn" onClick={() => void goToLibrary()}>Back to library</button>
                  <button type="button" className="btn primary" onClick={openDialog}>Open another file…</button>
                </div>
              </div>
            </div>
          )}
          {view === "library" && (
            <Library recent={recent} isDesktop={platform.isDesktop} onOpen={openDialog} onOpenRecent={openRecent}
              onRemove={(entry) => void removeFromRecent(entry)} onFont={() => setDialog("font")}
              listWidth={libraryW} listOpen={libraryListOpen} listMax={libraryMax} onListChange={changeLibrarySplit} onListCommit={commitLibrarySplit} />
          )}
        </section>
        {docOpen && searchOpen && controller && (
          <SearchPanel controller={controller} docId={docId} focusTick={searchFocus} onClose={() => setSearchOpen(false)} onInfo={onSearchInfo} />
        )}
      </main>
      {dragging && (
        <div className="drop-overlay" aria-hidden="true">
          <div>Drop a PDF to open it</div>
        </div>
      )}
      <Toasts toasts={toasts} onDismiss={dismiss} printing={printing} onCancelPrint={() => printAbort.current?.abort()} />
      {passwordPrompt && (
        <PasswordDialog key={passwordPrompt.attempt} name={passwordPrompt.name} reason={passwordPrompt.reason}
          checking={passwordPrompt.checking} onSubmit={(pw) => answerPassword(pw)} onCancel={() => answerPassword(null)} />
      )}
      {dialog === "info" && controller && file && docOpen && <DocInfoDialog controller={controller} file={file} onClose={() => setDialog(null)} />}
      {dialog === "conversion" && file?.converted && docOpen && (
        <Suspense fallback={null}>
          <ConversionOptionsDialog info={file.converted} onClose={() => setDialog(null)} onApply={(options) => {
            const source = file.converted!;
            setDialog(null);
            guard(() => void openFrom(() => platform.readPath(source.sourcePath, options), source.sourceName));
          }} />
        </Suspense>
      )}
      {dialog === "shortcuts" && <ShortcutsDialog onClose={() => setDialog(null)} />}
      {dialog === "about" && <AboutDialog platform={platform} dirty={controller?.isDirty() ?? false} notify={notify} onClose={() => setDialog(null)} />}
      {dialog === "font" && <FontDialog value={uiFont} size={uiFontSize} onChange={(f) => void changeUiFont(f)} onChangeSize={(sz) => void changeUiFontSize(sz)} onClose={() => setDialog(null)} />}
      {missing && (
        <MissingFileDialog name={missing.name} onKeep={() => setMissing(null)}
          onRemove={() => {
            const entry = missing;
            setMissing(null);
            void removeFromRecent(entry);
          }} />
      )}
      {pending && overwriteName === null && copyPrompt === null && (
        <UnsavedDialog name={file?.name ?? "this document"} reason={pending.kind} busy={pendingBusy}
          onSave={() => void resolvePending("save")} onDiscard={() => void resolvePending("discard")}
          onCancel={() => void resolvePending("cancel")} />
      )}
      {recoveredText !== null && <RecoveredTextDialog text={recoveredText} onClose={() => setRecoveredText(null)} />}
      {copyPrompt !== null && (
        <SaveCopyDialog name={copyPrompt.name} lines={copyPrompt.lines} onContinue={() => answerCopy(true)} onCancel={() => answerCopy(false)} />
      )}
      {overwriteName !== null && (
        <OverwriteDialog name={overwriteName} onOverwrite={() => answerOverwrite("overwrite")}
          onSaveAs={() => answerOverwrite("saveAs")} onCancel={() => answerOverwrite("cancel")} />
      )}
      {docOpen && signatureHost && (
        <Suspense fallback={null}>
          <SignatureFlow host={signatureHost} open={signatureOpen} onClose={(placed) => {
            setSignatureOpen(false);
            // v1.25: efter en lagt underskrift bliver «Vælg og flyt» stående med underskriften markeret.
            if (placed) return;
            if (editRef.current?.state().active && editRef.current.state().paused && ctrlRef.current?.editorState.tool === "select") {
              void editRef.current.resumeFromAnnotations();
            }
          }} />
        </Suspense>
      )}
    </div>
  );
}
