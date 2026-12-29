import type {
  AppInfo,
  CloseRequest,
  Edition,
  FolioApi,
  ReadErrorCode,
  SaveMode,
  SaveResult,
  Settings,
  SettingsPatch,
  ThemePreference,
  TitleBarTheme,
  Unsubscribe,
  UpdateStatus,
} from "../shared/api";
import type { UninstallInfo, UninstallOutcome } from "../shared/api";
import { isPdfPath, type ConvertedInfo } from "../shared/formats";
import { DEFAULT_UI_FONT_SIZE, migrateUiFontSize, sanitizeUiFont, sanitizeUiFontSize } from "../lib/uiFont";

/** A PDF loaded into memory. `path` is null for browser files. */
export interface LoadedFile {
  path: string | null;
  name: string;
  bytes: Uint8Array;
  size: number;
  /** Save falls back to Save As when true (always true in the browser). */
  readOnly: boolean;
  /** Filens ændringstid ved indlæsning (bruges til at opdage ændringer fra andre programmer). */
  mtimeMs?: number;
  /** Set when another format was converted to PDF; path is then null. */
  converted?: ConvertedInfo;
}

export class FileOpenError extends Error {
  readonly code: ReadErrorCode;
  constructor(code: ReadErrorCode, message: string) {
    super(message);
    this.name = "FileOpenError";
    this.code = code;
  }
}

/** UI-facing platform abstraction: Electron bridge or browser fallbacks. */
export interface Platform {
  readonly isDesktop: boolean;
  readonly isTest: boolean;
  getEdition(): Promise<Edition>;
  getAppInfo(): Promise<AppInfo>;
  getLaunchFile(): Promise<string | null>;
  /** File picker. null when cancelled. */
  openDialog(): Promise<LoadedFile | null>;
  /** Desktop: the chosen path without reading it, so a conversion can show progress. */
  pickPath?(): Promise<string | null>;
  cancelConversion?(): void;
  /** Throws FileOpenError. */
  readPath(path: string, options?: Record<string, string>): Promise<LoadedFile>;
  /** Dropped File: read via its local path on desktop, in memory in the browser. */
  readDroppedFile(file: File): Promise<LoadedFile>;
  /** Explicit Save over `path` (temp file + rename on desktop; download in browser). */
  save(path: string | null, bytes: Uint8Array, name: string, expectedMtimeMs?: number): Promise<SaveResult>;
  /** null = user cancelled the dialog. */
  saveAs(bytes: Uint8Array, defaultName: string, currentPath: string | null): Promise<SaveResult | null>;
  /**
   * v1.22: kun filvælgeren til «Save as»; null = annulleret. Bruges, så teksten i et åbent felt først lægges ind,
   * når brugeren har valgt en sti. undefined = platformen kan ikke skille valg og skrivning (browser).
   */
  chooseSaveAsPath?(defaultName: string, currentPath: string | null): Promise<string | null>;
  exportCopy(bytes: Uint8Array, defaultName: string, currentPath: string | null): Promise<SaveResult | null>;
  /** v1.27 (D17): skriver en ny fil og afviser at erstatte `protectPath`. null = annulleret. */
  writeCopy?(kind: "saveAs" | "export", bytes: Uint8Array, defaultName: string, currentPath: string | null, protectPath: string | null): Promise<SaveResult | null>;
  /** Write without a dialog (tests). */
  writeTo(path: string, bytes: Uint8Array, mode: SaveMode): Promise<SaveResult>;
  getSettings(): Promise<Settings>;
  setSettings(patch: SettingsPatch): Promise<Settings>;
  /** Kun browserudgaven bruger den (beforeunload). I Electron spørger hovedprocessen siden ved lukning (v1.09, E9). */
  setDirty(dirty: boolean): void;
  answerClose(id: number, dirty: boolean): Promise<boolean>;
  confirmClose(id: number): Promise<void>;
  cancelClose(id: number): void;
  setTitleBarTheme(theme: TitleBarTheme): void;
  toggleFullscreen(): Promise<boolean>;
  isFullscreen(): Promise<boolean>;
  checkForUpdates(manual: boolean): Promise<UpdateStatus>;
  downloadUpdate(): Promise<UpdateStatus>;
  quitAndInstall(): Promise<boolean>;
  getUpdateStatus(): Promise<UpdateStatus>;
  openInstallFolder(): Promise<boolean>;
  getUninstallInfo(): Promise<UninstallInfo>;
  uninstallApp(): Promise<UninstallOutcome>;
  openExternal(url: string): Promise<boolean>;
  onOpenPath(cb: (path: string) => void): Unsubscribe;
  onCloseRequested(cb: (request: CloseRequest) => void): Unsubscribe;
  onUpdateStatus(cb: (status: UpdateStatus) => void): Unsubscribe;
  onFullscreenChanged(cb: (fullscreen: boolean) => void): Unsubscribe;
}

const BROWSER_VERSION = "1.0.0";
const SETTINGS_KEY = "folio.settings";
const noop: Unsubscribe = () => undefined;

export function dirname(path: string | null): string | undefined {
  if (!path) return undefined;
  const dir = path.replace(/[\\/][^\\/]*$/, "");
  return dir && dir !== path ? dir : undefined;
}

function createElectronPlatform(api: FolioApi): Platform {
  const readPath = async (path: string, options?: Record<string, string>): Promise<LoadedFile> => {
    const r = await api.readFile(path, options);
    if (!r.ok) throw new FileOpenError(r.error, r.message);
    if (r.converted) return { path: null, name: r.name, bytes: r.bytes, size: r.size, readOnly: true, converted: r.converted };
    return { path: r.path, name: r.name, bytes: r.bytes, size: r.size, readOnly: r.readOnly, mtimeMs: r.mtimeMs };
  };
  const writeTo = (path: string, bytes: Uint8Array, mode: SaveMode): Promise<SaveResult> => api.saveFile({ path, bytes, mode });
  const withDialog = async (kind: "saveAs" | "export", bytes: Uint8Array, defaultName: string, currentPath: string | null) => {
    const target = await api.saveDialog({ defaultName, kind, defaultDirectory: dirname(currentPath) });
    return target ? writeTo(target.path, bytes, kind) : null;
  };
  return {
    isDesktop: true,
    isTest: api.isTest,
    getEdition: async () => (await api.getAppInfo()).edition,
    getAppInfo: () => api.getAppInfo(),
    getLaunchFile: async () => (await api.getLaunchFile())?.path ?? null,
    openDialog: async () => {
      const picked = await api.openFileDialog();
      return picked ? readPath(picked.path) : null;
    },
    pickPath: async () => (await api.openFileDialog())?.path ?? null,
    cancelConversion: () => api.cancelConversion(),
    readPath,
    readDroppedFile: async (file) => {
      const path = api.getPathForFile(file);
      if (path) return readPath(path);
      if (!isPdfPath(file.name) && file.type !== "application/pdf") throw new FileOpenError("invalid", "Save the file to this computer first, then open it from there.");
      const bytes = new Uint8Array(await file.arrayBuffer());
      return { path: null, name: file.name, bytes, size: bytes.byteLength, readOnly: true };
    },
    save: (path, bytes, _name, expectedMtimeMs) =>
      path
        ? api.saveFile(expectedMtimeMs === undefined ? { path, bytes, mode: "save" } : { path, bytes, mode: "save", expectedMtimeMs })
        : Promise.resolve({ ok: false, error: "invalid", message: "This document has no file location. Use Save As." }),
    saveAs: (bytes, name, current) => withDialog("saveAs", bytes, name, current),
    chooseSaveAsPath: async (name, current) => {
      const target = await api.saveDialog({ defaultName: name, kind: "saveAs", defaultDirectory: dirname(current) });
      return target ? target.path : null;
    },
    exportCopy: (bytes, name, current) => withDialog("export", bytes, name, current),
    writeCopy: async (kind, bytes, defaultName, currentPath, protectPath) => {
      const target = await api.saveDialog({ defaultName, kind, defaultDirectory: dirname(currentPath) });
      if (!target) return null;
      return api.saveFile(protectPath ? { path: target.path, bytes, mode: kind, protectPath } : { path: target.path, bytes, mode: kind });
    },
    writeTo,
    getSettings: () => api.getSettings(),
    setSettings: (patch) => api.setSettings(patch),
    // v1.09 (E9): hovedprocessen holder ingen kopi af «ugemt» længere; den spørger siden ved hver lukning.
    setDirty: () => undefined,
    answerClose: (id, dirty) => api.answerClose(id, dirty),
    confirmClose: (id) => api.confirmClose(id),
    cancelClose: (id) => api.cancelClose(id),
    setTitleBarTheme: (theme) => api.setTitleBarTheme(theme),
    toggleFullscreen: () => api.toggleFullscreen(),
    isFullscreen: () => api.isFullscreen(),
    checkForUpdates: (manual) => api.checkForUpdates(manual),
    downloadUpdate: () => api.downloadUpdate(),
    quitAndInstall: () => api.quitAndInstall(),
    getUpdateStatus: () => api.getUpdateStatus(),
    openInstallFolder: () => api.openInstallFolder(),
    getUninstallInfo: () => api.getUninstallInfo(),
    uninstallApp: () => api.uninstallApp(),
    openExternal: (url) => api.openExternal(url),
    onOpenPath: (cb) => api.onOpenPath(cb),
    onCloseRequested: (cb) => api.onCloseRequested(cb),
    onUpdateStatus: (cb) => api.onUpdateStatus(cb),
    onFullscreenChanged: (cb) => api.onFullscreenChanged(cb),
  };
}

const DEFAULT_SETTINGS: Settings = {
  version: 1,
  window: { x: null, y: null, width: 1200, height: 800, maximized: false },
  autoUpdate: false,
  updateFeedUrl: null,
  theme: "light",
  nightReading: false,
  uiFont: "lars1",
  uiFontSize: DEFAULT_UI_FONT_SIZE,
  uiFontSizeChosen: false,
};

function readBrowserSettings(): Settings {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}");
    const obj = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
    const theme = obj.theme;
    return {
      ...DEFAULT_SETTINGS,
      theme: theme === "dark" || theme === "light" || theme === "system" ? (theme as ThemePreference) : "light",
      nightReading: obj.nightReading === true,
      uiFont: sanitizeUiFont(obj.uiFont),
      // v1.12: samme migrering som indstillingsfilen (20 uden aktivt valg → 18).
      uiFontSize: migrateUiFontSize(obj.uiFontSize, obj.uiFontSizeChosen === true),
      uiFontSizeChosen: obj.uiFontSizeChosen === true,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function pickFile(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/pdf,.pdf";
    input.addEventListener("change", () => resolve(input.files?.[0] ?? null), { once: true });
    input.addEventListener("cancel", () => resolve(null), { once: true });
    input.click();
  });
}

function download(bytes: Uint8Array, name: string): SaveResult {
  const url = URL.createObjectURL(new Blob([bytes.slice()], { type: "application/pdf" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name.toLowerCase().endsWith(".pdf") ? name : `${name}.pdf`;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return { ok: true, path: a.download };
}

function createBrowserPlatform(): Platform {
  let dirty = false;
  const beforeUnload = (e: BeforeUnloadEvent): void => {
    if (dirty) e.preventDefault();
  };
  window.addEventListener("beforeunload", beforeUnload);
  const unsupported: UpdateStatus = { state: "unsupported", message: "The browser edition updates when the page is reloaded." };
  const loadFile = async (file: File): Promise<LoadedFile> => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return { path: null, name: file.name, bytes, size: bytes.byteLength, readOnly: true };
  };
  const info: AppInfo = {
    version: BROWSER_VERSION,
    edition: "browser",
    installDir: null,
    updateFeedConfigured: false,
    updateSupported: false,
    updateUnsupportedReason: unsupported.message ?? null,
    platform: "browser",
    electronVersion: null,
  };
  return {
    isDesktop: false,
    isTest: false,
    getEdition: async () => "browser",
    getAppInfo: async () => info,
    getLaunchFile: async () => null,
    openDialog: async () => {
      const file = await pickFile();
      return file ? loadFile(file) : null;
    },
    readPath: async () => {
      throw new FileOpenError("invalid", "Opening files by path is only available in the desktop app.");
    },
    readDroppedFile: loadFile,
    save: async (_path, bytes, name) => download(bytes, name),
    saveAs: async (bytes, name) => download(bytes, name),
    exportCopy: async (bytes, name) => download(bytes, name),
    writeTo: async (path, bytes) => download(bytes, path),
    getSettings: async () => readBrowserSettings(),
    setSettings: async (patch) => {
      const next: Settings = { ...readBrowserSettings(), ...patch, ...(patch.uiFontSize !== undefined ? { uiFontSizeChosen: true } : {}) };
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify({
          theme: next.theme, nightReading: next.nightReading, uiFont: sanitizeUiFont(next.uiFont), uiFontSize: sanitizeUiFontSize(next.uiFontSize),
          uiFontSizeChosen: next.uiFontSizeChosen === true,
        }));
      } catch {
        // Storage unavailable (private mode): keep the in-memory value only.
      }
      return next;
    },
    setDirty: (value) => {
      dirty = value;
    },
    answerClose: async () => false,
    confirmClose: async () => undefined,
    cancelClose: () => undefined,
    setTitleBarTheme: () => undefined,
    toggleFullscreen: async () => {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
      return Boolean(document.fullscreenElement);
    },
    isFullscreen: async () => Boolean(document.fullscreenElement),
    checkForUpdates: async () => unsupported,
    downloadUpdate: async () => unsupported,
    quitAndInstall: async () => false,
    getUpdateStatus: async () => unsupported,
    openInstallFolder: async () => false,
    getUninstallInfo: async () => ({ mode: "unavailable", uninstallerPath: null, executablePath: null }),
    uninstallApp: async () => ({ ok: false, mode: "unavailable", message: "Afinstallation er kun tilgængelig i Windows-programmet." }),
    openExternal: async (url) => {
      if (!/^https?:\/\//i.test(url)) return false;
      window.open(url, "_blank", "noopener,noreferrer");
      return true;
    },
    onOpenPath: () => noop,
    onCloseRequested: () => noop,
    onUpdateStatus: () => noop,
    onFullscreenChanged: (cb) => {
      const fn = (): void => cb(Boolean(document.fullscreenElement));
      document.addEventListener("fullscreenchange", fn);
      return () => document.removeEventListener("fullscreenchange", fn);
    },
  };
}

let instance: Platform | null = null;

export function getPlatform(): Platform {
  instance ??= window.folio ? createElectronPlatform(window.folio) : createBrowserPlatform();
  return instance;
}
