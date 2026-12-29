import type { ConvertedInfo } from "./formats";
/**
 * Folio shared contract between the Electron main process, the preload bridge and the
 * renderer. The renderer should import it type-only; main/preload also use the constants.
 */

/** Stable secure origin of packaged assets (keeps IndexedDB/localStorage across upgrades). */
export const APP_ORIGIN = "app://folio";
/** Visible product name. Changing this (and app.setName) moves the Windows userData folder. The app://folio origin is kept on purpose so IndexedDB keys stay the same inside a given profile. */
declare const __BJPDF_PRODUCT_NAME__: string | undefined;
export const PRODUCT_NAME = (typeof __BJPDF_PRODUCT_NAME__ !== "undefined" && __BJPDF_PRODUCT_NAME__) || "Bjorstrup-PDF";

/** IPC channel names. Invoke channels return values; event channels flow main -> renderer. */
export const IPC = {
  getLaunchFile: "folio:get-launch-file",
  openFileDialog: "folio:open-file-dialog",
  readFile: "folio:read-file",
  cancelConversion: "folio:cancel-conversion",
  saveFile: "folio:save-file",
  saveDialog: "folio:save-dialog",
  getSettings: "folio:get-settings",
  setSettings: "folio:set-settings",
  setDirty: "folio:set-dirty",
  confirmClose: "folio:confirm-close",
  cancelClose: "folio:cancel-close",
  answerClose: "folio:answer-close",
  closeGuardReady: "folio:close-guard-ready",
  setTitleBarTheme: "folio:set-title-bar-theme",
  toggleFullscreen: "folio:toggle-fullscreen",
  isFullscreen: "folio:is-fullscreen",
  getAppInfo: "folio:get-app-info",
  openInstallFolder: "folio:open-install-folder",
  getUninstallInfo: "folio:get-uninstall-info",
  uninstallApp: "folio:uninstall-app",
  checkForUpdates: "folio:check-for-updates",
  downloadUpdate: "folio:download-update",
  quitAndInstall: "folio:quit-and-install",
  getUpdateStatus: "folio:get-update-status",
  openExternal: "folio:open-external",
  // main -> renderer events
  openPath: "folio:open-path",
  closeRequested: "folio:close-requested",
  updateStatus: "folio:update-status",
  fullscreenChanged: "folio:fullscreen-changed",
} as const;

export type Edition = "installed" | "portable" | "development" | "browser";
export type ThemePreference = "light" | "dark" | "system";
/** v1.05: brugerfladens skrifttype (dokumentvisningen påvirkes ikke). Standard "lars1". */
export type UiFont = "lars1" | "segoe" | "arial" | "verdana";
/** v1.07: størrelse på normalskriften. Alt andet i brugerfladen skalerer i samme forhold. */
/** v1.11 (Lars 9.12.2026 kl. 23.26): brugerfladens skriftstørrelse som heltal i px. v1.12: standard 18 px. */
export type UiFontSize = 14 | 16 | 18 | 20 | 22 | 24;
export type TitleBarTheme = "light" | "dark";

export interface WindowState {
  /** null when never positioned: the window is centered on the primary display. */
  x: number | null;
  y: number | null;
  width: number;
  height: number;
  maximized: boolean;
}

/** Persisted in userData/folio-settings.json; the source of truth for these preferences. */
export interface Settings {
  version: 1;
  window: WindowState;
  /** Off by default. Controls background checks, downloads and install-on-close. */
  autoUpdate: boolean;
  /** https URL of a generic electron-updater feed (folder containing latest.yml). */
  updateFeedUrl: string | null;
  theme: ThemePreference;
  nightReading: boolean;
  uiFont: UiFont;
  uiFontSize: UiFontSize;
  /**
   * v1.12: true, når brugeren selv har valgt størrelsen (sættes ved hver anvendt uiFontSize-ændring).
   * Bærer migreringen fra v1.11's standard 20 px; version forbliver 1.
   */
  uiFontSizeChosen?: boolean;
}

/** The subset of settings the renderer may change. */
export type SettingsPatch = Partial<Pick<Settings, "autoUpdate" | "updateFeedUrl" | "theme" | "nightReading" | "uiFont" | "uiFontSize">>;

export interface OpenedFile {
  path: string;
  name: string;
  bytes: Uint8Array;
  size: number;
  mtimeMs: number;
  /** True when the file cannot be written; Save then falls back to Save As. */
  readOnly: boolean;
  /** Present when the bytes are a PDF made from another format. */
  converted?: ConvertedInfo;
}

export type ReadErrorCode = "notfound" | "invalid" | "toolarge" | "permission" | "locked" | "io" | "cancelled";
export type ReadFileResult = ({ ok: true } & OpenedFile) | { ok: false; error: ReadErrorCode; message: string };

export type SaveMode = "save" | "saveAs" | "export";
export interface SaveRequest {
  /** Absolute path ending in .pdf. */
  path: string;
  /** Complete PDF bytes (must start with a %PDF- header). */
  bytes: Uint8Array;
  mode: SaveMode;
  /** Kun ved "save": filens ændringstid ved åbning. Er filen ændret af et andet program siden, afvises gemningen ("conflict"). */
  expectedMtimeMs?: number;
  /** v1.27 (D17): kun ved "saveAs"/"export". Denne originalfil må ikke overskrives. */
  protectPath?: string;
}
export type SaveErrorCode = "readonly" | "locked" | "io" | "invalid" | "conflict";
export type SaveResult = { ok: true; path: string; mtimeMs?: number } | { ok: false; error: SaveErrorCode; message: string };

export type SaveDialogKind = "saveAs" | "export";
export interface SaveDialogRequest {
  defaultName: string;
  kind: SaveDialogKind;
  /** Absolute folder to start in (usually the open document's folder). */
  defaultDirectory?: string;
}

export interface PathResult {
  path: string;
}

export type UpdateState =
  | "idle"
  | "disabled"
  | "checking"
  | "available"
  | "not-available"
  | "downloading"
  | "downloaded"
  | "error"
  | "unsupported";

export interface UpdateStatus {
  state: UpdateState;
  /** 0–100 while downloading. */
  progress?: number;
  version?: string;
  /** Human-readable reason (errors, unsupported editions). */
  message?: string;
}

export interface UninstallInfo {
  mode: "installed" | "portable" | "unavailable";
  uninstallerPath: string | null;
  executablePath: string | null;
}

export interface UninstallOutcome {
  ok: boolean;
  mode: "installed" | "portable" | "unavailable";
  message?: string;
  executablePath?: string | null;
  launchedPath?: string;
}

export interface AppInfo {
  version: string;
  edition: Edition;
  installDir: string | null;
  updateFeedConfigured: boolean;
  updateSupported: boolean;
  updateUnsupportedReason: string | null;
  platform: string;
  electronVersion: string | null;
}

export type CloseReason = "close" | "update";
/** v1.09 (E9): lukkeanmodning fra hovedprocessen. Svaret (answerClose/confirmClose/cancelClose) bærer samme id. */
export interface CloseRequest {
  id: number;
  reason: CloseReason;
}
export type Unsubscribe = () => void;

/** Exposed as window.folio by the preload script (desktop edition only). */
export interface FolioApi {
  readonly isTest: boolean;
  readonly platform: string;
  /** Returns the file the app was launched with (once), then null. Marks the renderer ready. */
  getLaunchFile(): Promise<PathResult | null>;
  openFileDialog(): Promise<PathResult | null>;
  readFile(path: string, options?: Record<string, string>): Promise<ReadFileResult>;
  cancelConversion(): void;
  /** Temp file + rename; the target stays intact if anything fails. */
  saveFile(request: SaveRequest): Promise<SaveResult>;
  saveDialog(request: SaveDialogRequest): Promise<PathResult | null>;
  getSettings(): Promise<Settings>;
  /** Written to disk before the promise resolves. Rejects on invalid input. */
  setSettings(patch: SettingsPatch): Promise<Settings>;
  /** v1.09: bruges ikke længere af appen. Kun testbygningen: setDirty(false) = testens oprydning lukker uden dialog. */
  setDirty(dirty: boolean): void;
  /**
   * v1.09 (E9): sidens svar på en lukkeanmodning. dirty=false: hovedprocessen lukker/opdaterer straks.
   * Resolves true, hvis anmodningen stadig er åben (så viser siden «Save changes to …»).
   */
  answerClose(id: number, dirty: boolean): Promise<boolean>;
  /** Call after the user resolved the unsaved-changes dialog; proceeds with the pending close/update. */
  confirmClose(id: number): Promise<void>;
  /** Call when the user cancelled the unsaved-changes dialog. */
  cancelClose(id: number): void;
  setTitleBarTheme(theme: TitleBarTheme): void;
  toggleFullscreen(): Promise<boolean>;
  isFullscreen(): Promise<boolean>;
  getAppInfo(): Promise<AppInfo>;
  openInstallFolder(): Promise<boolean>;
  getUninstallInfo(): Promise<UninstallInfo>;
  uninstallApp(): Promise<UninstallOutcome>;
  /** manual=true for an explicit user check; it never downloads automatically when auto-updates are off. */
  checkForUpdates(manual: boolean): Promise<UpdateStatus>;
  downloadUpdate(): Promise<UpdateStatus>;
  /** Restart and update. Main always asks the renderer first via onCloseRequested("update") (v1.09). */
  quitAndInstall(): Promise<boolean>;
  getUpdateStatus(): Promise<UpdateStatus>;
  /** Opens an http(s) URL in the default browser. Returns false if rejected. */
  openExternal(url: string): Promise<boolean>;
  /** Absolute path of a dropped File ("" if it is not a local file). */
  getPathForFile(file: File): string;
  onOpenPath(callback: (path: string) => void): Unsubscribe;
  /** v1.09: hver lukning (og «Restart and update») kommer hertil; siden skal svare med answerClose. */
  onCloseRequested(callback: (request: CloseRequest) => void): Unsubscribe;
  onUpdateStatus(callback: (status: UpdateStatus) => void): Unsubscribe;
  onFullscreenChanged(callback: (fullscreen: boolean) => void): Unsubscribe;
}

/** v1.25: «move» = «Vælg og flyt» (underskrifter og markeringer). */
export type ToolName = "select" | "move" | "highlight" | "draw" | "text" | "signature";

export interface FolioTestState {
  view: "library" | "loading" | "document" | "error";
  path: string | null;
  name: string | null;
  page: number;
  pageCount: number;
  scale: number;
  rotation: number;
  spread: boolean;
  sidebarOpen: boolean;
  dirty: boolean;
  tool: ToolName;
  canUndo: boolean;
  canRedo: boolean;
  search: { query: string; current: number; total: number; results: number };
  theme: ThemePreference;
  nightReading: boolean;
  uiFont: UiFont;
  uiFontSize: UiFontSize;
  /** v1.12: miniaturepanelets bredde i px (sidste åbne bredde, holdt inden for vinduet). */
  sidebarWidth: number;
  /** v1.12: bredden på listen «Recent» på startsiden (px) og om den vises. */
  libraryListWidth: number;
  libraryListOpen: boolean;
  encrypted: boolean;
  /** Seneste besked (toast), som brugeren har fået vist. */
  lastToast: string | null;
}

export interface TestWriteOutcome {
  result: SaveResult;
  /** For encrypted sources: whether the written file still requires a password. null if not encrypted. */
  outputProtected: boolean | null;
}

/** v1.13: objekt på en side (svarer til ObjInfo i src/edit/protocol.ts). */
export interface FolioEditTestObj { id: string; page: number; z: number; type: string; bounds: [number, number, number, number]; editable: boolean }
export interface FolioEditTestState { active: boolean; busy: boolean; selectedId: string | null; reloadMs: number[]; reloadCount: number; lastError: string | null }
/** v1.13: indholdsredigering; delegerer til vinduets EditController. */
export interface FolioEditTestHooks {
  enter(): Promise<{ ok: boolean; refused?: string }>;
  exit(): Promise<void>;
  state(): {
    active: boolean;
    busy: boolean;
    selectedId: string | null;
    selectedType: string | null;
    selectedText: string | null;
    editingText: boolean; paused: boolean; insertMode: "select" | "addText";
    annotOnly?: { signed: boolean; xfa: boolean; encrypted: boolean; restricted: boolean; unknown: boolean } | null;
    canUndo: boolean;
    canRedo: boolean;
    reloadMs: number[];
    reloadCount: number;
    lastError: string | null;
  };
  listObjects(page1: number): Promise<{ id: string; page: number; z: number; type: string; bounds: [number, number, number, number]; editable: boolean; text?: string; fontSize?: number; fontName?: string; invisible?: boolean }[]>;
  selectAt(page1: number, x: number, y: number): Promise<string | null>;
  moveSelected(dx: number, dy: number): Promise<void>;
  moveSelectedToPage(targetPage1: number, x: number, y: number): Promise<string | null>;
  copySelected(): Promise<boolean>;
  cutSelected(): Promise<boolean>;
  pasteAtPage(targetPage1: number): Promise<string | null>;
  scaleSelected(sx: number, sy: number, anchorX: number, anchorY: number): Promise<boolean>;
  deleteSelected(): Promise<boolean>;
  editTextSelected(newText: string): Promise<boolean>;
  replaceImageSelected(width: number, height: number, rgba: number[]): Promise<boolean>;
      addText(page1: number, x: number, y: number, text: string, fontSize?: number, color?: [number, number, number, number]): Promise<string | null>;
      addImage(page1: number, width: number, height: number, rgba: number[]): Promise<string | null>;
      setInsertMode(mode: "select" | "addText"): void;
      pauseForAnnotations(): Promise<void>;
      resumeFromAnnotations(): Promise<void>;
  startInlineTextEdit(): boolean;
  undo(): Promise<boolean>;
  redo(): Promise<boolean>;
  waitIdle(): Promise<void>;
}

/** window.__folioTest – only present when BJPDF_TEST=1 in an unpackaged build. */
export interface FolioTestHooks {
  getState(): FolioTestState;
  openPath(path: string): Promise<boolean>;
  goToLibrary(): Promise<void>;
  search(query: string): Promise<{ current: number; total: number; timedOut: boolean }>;
  goToPage(page: number): Promise<void>;
  setTool(name: ToolName): void;
  addTestHighlight(pageIndex: number): Promise<boolean>;
  addTestInk(pageIndex: number): Promise<boolean>;
  undo(): void;
  redo(): void;
  exportTo(path: string): Promise<TestWriteOutcome>;
  saveAs(path: string): Promise<TestWriteOutcome>;
  saveInPlace(): Promise<boolean>;
  getSignatureCount(): number;
  getApprovedSignatures(): { pageIndex: number; rect: number[] }[];
  startSignatureFromTestImage(dataUrl: string): Promise<void>;
  approveSignature(): Promise<boolean>;
  cancelSignature(): void;
  cameraActive(): number;
  nightReading(): boolean;
  setNightReading(enabled: boolean): Promise<void>;
  getTheme(): ThemePreference;
  setTheme(theme: ThemePreference): Promise<void>;
  getUiFont(): UiFont;
  setUiFont(font: UiFont): Promise<void>;
  getUiFontSize(): UiFontSize;
  setUiFontSize(size: UiFontSize): Promise<void>;
  renderedPageCount(): number;
  /** Antal ikke-tomme redigeringsobjekter (alle typer). */
  getEditorCount(): number;
  /** Indsætter et stempel direkte på en given PDF-rect (kun test af placering). */
  addStampRaw(pageIndex: number, rect: number[], dataUrl: string): Promise<void>;
  /** Sætter visningens rotation (0/90/180/270). */
  setViewRotation(deg: number): void;
  edit: FolioEditTestHooks;
}

declare global {
  interface Window {
    folio?: FolioApi;
    __folioTest?: FolioTestHooks;
  }
}
