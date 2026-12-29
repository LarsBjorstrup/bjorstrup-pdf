// Bjorstrup-PDF Electron main process: lifecycle, window, protocol, security and IPC wiring.
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, screen, session, shell } from "electron";
import type { IpcMainEvent, IpcMainInvokeEvent, OpenDialogOptions, SaveDialogOptions, Session, WebContents } from "electron";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { APP_ORIGIN, IPC } from "../src/shared/api";
import type { AppInfo, CloseReason, UninstallInfo, UninstallOutcome, PathResult, ReadFileResult, SaveResult, Settings, ThemePreference, TitleBarTheme } from "../src/shared/api";
import { constrainBounds } from "./boundsCore";
import { CLOSE_ANSWER_TIMEOUT_MS, CloseGuard } from "./closeGuardCore";
import { detectEdition, installDirFor, userDataDirFor } from "./editionCore";
import { NSIS_UNINSTALL_GUID, portableUninstallMessage, resolveUninstallInfo } from "./uninstallCore";
import { isSameFile, readPdf, savePdf } from "./files";
import { handleAppProtocol, registerAppScheme } from "./protocol";
import { SettingsStore } from "./settings";
import { sanitizeSettingsPatch } from "./settingsCore";
import { FUSE_ENABLE_NODE_CLI_INSPECT, fuseEnabled, readFuseWireFromFile } from "./fuseCore";
import { initStartLog, startLog, startLogError } from "./startLog";
import { GROK_ROOT, MOVED_PATHS, isOnC, testDataPaths, testDataRoot } from "./testDataCore";
import { allowTestHooks, debugEnvNames, debugSwitchNames, hasDebugSwitch, isCompiledTestBuild, testSavePath } from "./testModeCore";
import { UpdaterService } from "./updater";
import { Modules } from "./modules";
import {
  isAllowedRequestUrl,
  isTrustedUrl,
  isVideoOnlyMediaRequest,
  validateExternalUrl,
  validatePdfPath,
  validateSaveDialogRequest,
  validateSaveRequest,
  validateTitleBarTheme,
  type TrustConfig,
} from "./validate";

const APP_DISPLAY_NAME = isCompiledTestBuild() ? "Bjorstrup-PDF TEST" : "Bjorstrup-PDF";
app.setName(APP_DISPLAY_NAME);
const edition = detectEdition({ isPackaged: app.isPackaged, env: process.env });
// Kontrolvarianten «STYRBAR» genkendes på exe-navnet: egen datamappe og (sammen med sikringen) N7-tilladelse.
const styrbar = app.isPackaged && !isCompiledTestBuild() && /STYRBAR/i.test(path.basename(process.execPath));
const userDataOverride = allowTestHooks(app.isPackaged, process.env) ? process.env.BJPDF_TEST_USER_DATA : undefined;
// v1.26: flaget læses direkte her, så esbuild fjerner hele blokken (og stierne) i produktbygningen.
declare const __BJPDF_TEST_BUILD__: boolean | undefined;
if (typeof __BJPDF_TEST_BUILD__ !== "undefined" && __BJPDF_TEST_BUILD__ === true && app.isPackaged && process.platform === "win32") {
  // v1.13 (Esters startkriterie): testbygningens profil, cache, logs, nedbrudsdumps og midlertidige filer
  // ligger altid under D:\GoogleDrev\Grok\ – aldrig på C:. Findes Grok-mappen ikke, starter testbygningen ikke.
  // En testoverstyring (BJPDF_TEST_USER_DATA) må kun flytte userData og aldrig til C:.
  const stop = (msg: string): never => {
    dialog.showErrorBox("Bjorstrup-PDF TEST", msg);
    process.exit(1);
  };
  if (!existsSync(GROK_ROOT)) stop("The test build only runs when " + GROK_ROOT + " exists (test data must never be stored on C:).");
  if (userDataOverride && isOnC(path.resolve(userDataOverride))) stop("BJPDF_TEST_USER_DATA must not point to drive C:.");
  try {
    const paths = testDataPaths(testDataRoot(process.env));
    for (const name of MOVED_PATHS) {
      mkdirSync(paths[name], { recursive: true });
      app.setPath(name, paths[name]);
    }
    if (userDataOverride) {
      mkdirSync(path.resolve(userDataOverride), { recursive: true });
      app.setPath("userData", path.resolve(userDataOverride));
    }
    process.env.TEMP = paths.temp;
    process.env.TMP = paths.temp;
  } catch (e) {
    stop("Could not create the test data folders under " + GROK_ROOT + ": " + (e instanceof Error ? e.message : String(e)));
  }
} else if (userDataOverride) {
  // Testoverstyringen (udvikling og e2e på Linux).
  app.setPath("userData", path.resolve(userDataOverride));
} else {
  // B5: den portable udgave har sin egen datamappe og deler aldrig data med den installerede.
  // Enkeltinstans-låsen følger userData, så de to udgaver kan køre samtidig (tilsigtet).
  // Kontrolvarianten «STYRBAR» (exe-navn Bjorstrup-PDF-STYRBAR.exe) får sin egen mappe, så en
  // fjernstyret testkørsel aldrig rører Lars' data. Kun bekvemmelighed, ikke en sikring.
  const dataName = styrbar ? `${APP_DISPLAY_NAME} STYRBAR` : APP_DISPLAY_NAME;
  const ownDir = styrbar
    ? path.join(app.getPath("appData"), edition === "portable" ? `${dataName} Portable` : dataName)
    : userDataDirFor({ edition, appDataDir: app.getPath("appData"), displayName: dataName, platform: process.platform });
  if (ownDir) app.setPath("userData", ownDir);
}
// A4: startloggen initialiseres først nu, hvor userData-stien er endelig.
initStartLog();

// N7: produktet må ikke kunne fjernfejlfindes. Testbygningen og upakket udvikling beholder det
// (Playwright starter Electron med --inspect=0 og --remote-debugging-port=0). Sikringer (fuses) i
// electron-builder.yml slår Node-inspektøren fra allerede før denne kode kører.
// Kontrolvarianten «STYRBAR» (samme app.asar som produktet) må fjernstyres, fordi dens exe har
// sikringen EnableNodeCliInspectArguments slået til. Sikringen læses kun, når der er et flag.
// Kun navne fra faste lister logges (debugSwitchNames/debugEnvNames) – aldrig værdier, filnavne eller stier.
const debugSwitches = debugSwitchNames(process.argv);
for (const sw of ["remote-debugging-port", "remote-debugging-pipe"]) {
  if (app.commandLine.hasSwitch(sw) && !debugSwitches.includes(sw)) debugSwitches.push(sw);
}
const debugEnv = debugEnvNames(process.env);
const debugRequested = debugSwitches.length > 0 || debugEnv.length > 0 || hasDebugSwitch(process.argv);
const debugAllowed = styrbar && debugRequested && fuseEnabled(readFuseWireFromFile(process.execPath), FUSE_ENABLE_NODE_CLI_INSPECT);
const logDebugFields = { switches: debugSwitches.join(",") || "-", env: debugEnv.join(",") || "-" };
if (debugRequested && app.isPackaged && !isCompiledTestBuild() && debugAllowed) {
  startLog("debug-switch-allowed-styrbar", logDebugFields);
}
if (
  debugRequested &&
  app.isPackaged &&
  !isCompiledTestBuild() &&
  // Kræver BÅDE STYRBAR-exe-navn (=> egen datamappe) OG sikringen, så en forkert navngivet bygning
  // aldrig fjernstyres mod brugerens rigtige data (review V1).
  !debugAllowed
) {
  // N7 (Esthers anbefaling): produktet starter normalt og ser bort fra flaget. Node-inspektøren er
  // slået fra med sikringen (fuse); Chromiums fjernfejlfinding fjernes her, før browserprocessen
  // starter sin DevTools-server. Én linje i startloggen; flagets værdi logges ikke.
  for (const sw of ["remote-debugging-port", "remote-debugging-pipe", "remote-debugging-address", "remote-allow-origins"]) {
    if (app.commandLine.hasSwitch(sw)) app.commandLine.removeSwitch(sw);
  }
  // NODE_OPTIONS og ELECTRON_RUN_AS_NODE er allerede virkningsløse via sikringerne; de fjernes også
  // fra miljøet, så eventuelle underprocesser ikke arver dem.
  for (const name of debugEnv) delete process.env[name];
  startLog("debug-switch-ignored", logDebugFields);
}

startLog("start", { version: app.getVersion(), edition, packaged: app.isPackaged, testBuild: isCompiledTestBuild() });
// Monitor ændrer ikke Electrons standardadfærd for ufangede undtagelser.
process.on("uncaughtExceptionMonitor", (err, origin) => startLogError("uncaught-exception", err, { origin: String(origin) }));

if (allowTestHooks(app.isPackaged, process.env) && process.env.BJPDF_TEST_FAKE_CAMERA === "1") app.commandLine.appendSwitch("use-fake-device-for-media-stream");
registerAppScheme();

const isTest = allowTestHooks(app.isPackaged, process.env);
/** Stier, som brugeren har valgt i gem-dialogen (review-fund 7). Bruges én gang. */
const dialogGrants = new Set<string>();
/** Filer, Bjorstrup-PDF har åbnet eller gemt som; kun dem må Gem overskrive (review 2, fund 1). */
const docPaths = new Set<string>();
const grantKey = (p: string): string => (process.platform === "win32" ? p.toLowerCase() : p);
const MIN_SIZE = { width: 640, height: 420 };
// v1.11: titellinjen er 44 px (fast, også ved Extra large), så Windows' knapper flugter med den.
const TITLE_BAR_HEIGHT = 44;
const BOUNDS_DEBOUNCE_MS = 400;
const OVERLAY = {
  light: { color: "#F8F7F4", symbolColor: "#1A1A19" },
  dark: { color: "#141413", symbolColor: "#ECEAE4" },
} as const;

const devUrlEnv = app.isPackaged ? undefined : process.env.VITE_DEV_SERVER_URL;
const useProtocol = app.isPackaged || process.env.BJPDF_TEST_FORCE_PROTOCOL === "1" || !devUrlEnv;
const trust: TrustConfig = { appOrigin: APP_ORIGIN, devServerUrl: useProtocol ? null : (devUrlEnv ?? null) };

const settings = new SettingsStore(path.join(app.getPath("userData"), "folio-settings.json"));

let mainWindow: BrowserWindow | null = null;
let updater: UpdaterService | null = null;
// Optional format modules (Word, text, ...). Loaded only when needed.
const modulesDir = installDirFor(edition, { execPath: process.execPath, appPath: app.getAppPath(), env: process.env, platform: process.platform });
const formatModules = new Modules({
  edition, appDir: modulesDir, userData: app.getPath("userData"), locale: () => app.getSystemLocale(),
  hasUninstaller: () => edition === "installed" && !!modulesDir && existsSync(path.join(modulesDir, `Uninstall ${APP_DISPLAY_NAME}.exe`)),
  testEnv: isTest ? process.env : undefined,
});
let pendingLaunchPath: string | null = formatModules.findInArgv(process.argv.slice(1), process.cwd());
let rendererReady = false;
let forceClose = false;
/** v1.09 (E9): siden lytter på lukkeanmodninger. Før det (og efter genindlæsning/nedbrud) kan intet være ugemt. */
let closeGuardReady = false;
/** v1.09: kun testbygningen. Testens oprydning (closeApp) melder setDirty(false): luk uden at spørge. */
let testDiscardOnClose = false;
let boundsTimer: ReturnType<typeof setTimeout> | null = null;
/** A4: IPC er registreret, så createWindow() kan kaldes (også fra "second-instance"). */
let ipcReady = false;
/** A4: en anden instans bad om fokus, før vinduet fandtes; fokusér, når det vises. */
let focusWhenShown = false;

const logError = (err: unknown): void => console.error("Bjorstrup-PDF:", err);

function liveWindow(): BrowserWindow | null {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
}

function send(channel: string, value: unknown): void {
  liveWindow()?.webContents.send(channel, value);
}

function themeFor(pref: ThemePreference): TitleBarTheme {
  if (pref === "system") return nativeTheme.shouldUseDarkColors ? "dark" : "light";
  return pref;
}

function overlayFor(theme: TitleBarTheme): { color: string; symbolColor: string; height: number } {
  return { ...OVERLAY[theme], height: TITLE_BAR_HEIGHT };
}

function applyTitleBarTheme(theme: TitleBarTheme): void {
  const win = liveWindow();
  if (!win) return;
  try {
    win.setTitleBarOverlay(overlayFor(theme));
  } catch {
    // overlay unsupported on this platform
  }
  win.setBackgroundColor(OVERLAY[theme].color);
}

function focusWindow(): void {
  const win = liveWindow();
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function deliverPath(filePath: string): void {
  if (rendererReady && liveWindow()) send(IPC.openPath, filePath);
  else pendingLaunchPath = filePath;
  if (!focusWhenShown) focusWindow(); // et vindue, der endnu ikke er vist, fokuseres ved ready-to-show
}

function isMainContents(contents: WebContents | null): boolean {
  const win = liveWindow();
  return !!contents && !!win && contents === win.webContents;
}

function isTrustedSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  if (!isMainContents(event.sender)) return false;
  try {
    const frame = event.senderFrame;
    return !!frame && frame.parent === null && isTrustedUrl(frame.url, trust);
  } catch {
    return false;
  }
}

function handle(channel: string, fn: (...args: unknown[]) => unknown): void {
  ipcMain.handle(channel, (event, ...args: unknown[]) => {
    if (!isTrustedSender(event)) throw new Error("Rejected IPC from untrusted sender");
    return fn(...args);
  });
}

function listen(channel: string, fn: (arg: unknown) => void): void {
  ipcMain.on(channel, (event, arg: unknown) => {
    if (isTrustedSender(event)) fn(arg);
  });
}

function captureWindowState(): void {
  const win = liveWindow();
  if (!win) return;
  const b = win.getNormalBounds();
  settings.setWindow({ x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() });
}

function scheduleBoundsSave(): void {
  if (boundsTimer) clearTimeout(boundsTimer);
  boundsTimer = setTimeout(() => {
    boundsTimer = null;
    captureWindowState();
    settings.persist().catch(logError);
  }, BOUNDS_DEBOUNCE_MS);
}

/** v1.09: kun testbygningen kan forkorte sikkerhedsnettets ventetid (test af en side, der ikke svarer). */
function closeAnswerTimeoutMs(): number {
  const raw = isTest ? Number(process.env.BJPDF_TEST_CLOSE_TIMEOUT_MS) : NaN;
  return Number.isFinite(raw) && raw > 0 ? raw : CLOSE_ANSWER_TIMEOUT_MS;
}

/**
 * v1.09 (E9): hovedprocessen spørger siden ved hver lukning og «Restart and update» (entydigt id pr. anmodning,
 * en åben anmodning overskrives ikke). Svarer siden ikke i tide, spørges brugeren her; standard er at beholde vinduet.
 */
const closeGuard = new CloseGuard(
  {
    send: (request) => send(IPC.closeRequested, request),
    focus: () => focusWindow(),
    interrupted: () => {
      quitting = false;
    },
    proceed: (reason: CloseReason) => {
      if (reason === "update") {
        installNow();
        return;
      }
      forceClose = true;
      liveWindow()?.close();
    },
    askUser: async (signal, reason) => {
      const win = liveWindow();
      if (!win) return true;
      focusWindow();
      startLog("close-answer-timeout", { reason });
      const { response } = await dialog.showMessageBox(win, {
        type: "warning",
        buttons: ["Keep open", reason === "update" ? "Restart anyway" : "Close anyway"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        title: APP_DISPLAY_NAME,
        message: `${APP_DISPLAY_NAME} is not responding.`,
        detail: `It could not be checked whether the document has unsaved changes. If you ${reason === "update" ? "restart" : "close"} anyway, unsaved changes may be lost.`,
        signal,
      });
      return response === 1;
    },
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  },
  closeAnswerTimeoutMs(),
);

function installNow(): boolean {
  forceClose = true;
  const started = updater?.quitAndInstall() ?? false;
  if (!started) forceClose = false;
  return started;
}

function secureSession(ses: Session): void {
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    const info = details as { requestingUrl?: string; mediaTypes?: readonly string[] };
    callback(
      isVideoOnlyMediaRequest(
        { permission, fromMainWindow: isMainContents(contents), requestingUrl: info.requestingUrl, mediaTypes: info.mediaTypes },
        trust,
      ),
    );
  });
  ses.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => {
    const mediaType = (details as { mediaType?: string }).mediaType;
    return permission === "media" && mediaType === "video" && isMainContents(contents) && isTrustedUrl(requestingOrigin, trust);
  });
  ses.setDevicePermissionHandler(() => false);
  ses.webRequest.onBeforeRequest((details, callback) => {
    const allowed = details.url.startsWith("chrome-extension:") || isAllowedRequestUrl(details.url, trust.devServerUrl);
    callback({ cancel: !allowed });
  });
}

function hardenContents(contents: WebContents): void {
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.on("will-navigate", (event) => {
    if (!isTrustedUrl(event.url, trust)) event.preventDefault();
  });
}

function createWindow(): void {
  const current: Settings = settings.get();
  const stored = current.window;
  const placed = constrainBounds(
    stored,
    screen.getAllDisplays().map((d) => d.workArea),
    screen.getPrimaryDisplay().workArea,
    MIN_SIZE,
  );
  const theme = themeFor(current.theme);
  const win = new BrowserWindow({
    ...placed,
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    show: false,
    title: APP_DISPLAY_NAME,
    backgroundColor: OVERLAY[theme].color,
    titleBarStyle: "hidden",
    titleBarOverlay: overlayFor(theme),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      webSecurity: true,
      devTools: !app.isPackaged || isTest,
      additionalArguments: isTest ? ["--bjpdf-test"] : [],
    },
  });
  mainWindow = win;
  rendererReady = false;
  // Ø1: knib/Ctrl+hjul må aldrig zoome hele siden; visningen zoomer selv (rendereren fanger ctrl+wheel).
  void win.webContents.setVisualZoomLevelLimits(1, 1).catch(() => undefined);
  startLog("window-created");

  win.once("ready-to-show", () => {
    startLog("window-ready-to-show");
    if (stored.maximized) win.maximize();
    win.show();
    if (focusWhenShown) {
      focusWhenShown = false;
      focusWindow();
    }
  });
  win.once("show", () => startLog("window-shown"));
  win.on("resize", scheduleBoundsSave);
  win.on("move", scheduleBoundsSave);
  win.on("maximize", scheduleBoundsSave);
  win.on("unmaximize", scheduleBoundsSave);
  win.on("enter-full-screen", () => send(IPC.fullscreenChanged, true));
  win.on("leave-full-screen", () => send(IPC.fullscreenChanged, false));

  win.on("close", (event) => {
    // v1.09 (E9): spørg altid siden; hovedprocessen har ingen egen kopi af «ugemt», der kan halte efter.
    if (!forceClose && closeGuardReady && !testDiscardOnClose && !win.webContents.isCrashed()) {
      event.preventDefault();
      // En forhindret lukning afbryder en igangværende app.quit(); «quitting» nulstilles, når siden viser sin
      // dialog eller lukningen opgives (closeGuard -> interrupted), ikke før, så en ren lukning stadig går igennem.
      closeGuard.request("close");
      return;
    }
    if (boundsTimer) clearTimeout(boundsTimer);
    boundsTimer = null;
    captureWindowState();
    settings.flushSync();
  });
  win.on("closed", () => {
    formatModules.cancel();
    if (mainWindow === win) mainWindow = null;
  });

  // A reload or crash discards renderer state, so no unsaved changes remain to guard.
  // v1.09 (Opus-fund 2 og A): først når hovedrammen har skiftet til et nyt dokument (did-navigate: kun hovedrammen,
  // ikke underrammer, ikke navigation i samme dokument), nulstilles vagten. En blokeret eller mislykket
  // navigation lader det gamle dokument og vagten være.
  win.webContents.on("did-navigate", () => {
    formatModules.cancel();
    closeGuardReady = false;
    closeGuard.reset();
  });
  // v1.19: højrekliksmenu i tekstfelter (klip, kopiér, sæt ind, markér alt). Tastaturgenvejene virker uden menu.
  win.webContents.on("context-menu", (_event, params) => {
    if (!params.isEditable) return;
    Menu.buildFromTemplate([
      { role: "undo", label: "Fortryd" },
      { role: "redo", label: "Gentag" },
      { type: "separator" },
      { role: "cut", label: "Klip" },
      { role: "copy", label: "Kopiér" },
      { role: "paste", label: "Sæt ind" },
      { type: "separator" },
      { role: "selectAll", label: "Markér alt" },
    ]).popup({ window: win });
  });
  win.webContents.on("render-process-gone", (_event, details) => {
    closeGuardReady = false;
    closeGuard.reset();
    startLog("render-process-gone", { reason: details.reason, exitCode: details.exitCode });
  });

  const url = trust.devServerUrl ?? `${APP_ORIGIN}/index.html`;
  win.loadURL(url).catch(logError);
}

function registerIpc(up: UpdaterService): void {
  handle(IPC.getLaunchFile, (): PathResult | null => {
    rendererReady = true;
    const launch = pendingLaunchPath;
    pendingLaunchPath = null;
    return launch ? { path: launch } : null;
  });

  handle(IPC.openFileDialog, async (): Promise<PathResult | null> => {
    const options: OpenDialogOptions = { ...(await formatModules.dialogOptions()), properties: ["openFile"] };
    const win = liveWindow();
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    const valid = result.canceled ? null : formatModules.validate(result.filePaths[0]);
    return valid ? { path: valid } : null;
  });

  handle(IPC.readFile, async (raw, options): Promise<ReadFileResult> => {
    // Converted files never enter docPaths, so the original cannot be overwritten.
    const conversion = formatModules.open(raw, options);
    if (conversion) return conversion;
    const filePath = validatePdfPath(raw);
    if (!filePath) return { ok: false, error: "invalid", message: "Only PDF files can be opened." };
    const result = await readPdf(filePath);
    if (result.ok) docPaths.add(grantKey(result.path));
    return result;
  });

  listen(IPC.cancelConversion, () => formatModules.cancel());

  handle(IPC.saveFile, async (raw): Promise<SaveResult> => {
    const request = validateSaveRequest(raw);
    if (!request) return { ok: false, error: "invalid", message: "The document could not be saved because the data was invalid." };
    // Review-fund 7: Gem som/Eksport må kun skrive til en sti, brugeren har valgt i dialogen.
    // Review 2, fund 1: Gem (overskriv) kun til en fil, Bjorstrup-PDF selv har åbnet eller gemt som.
    const key = grantKey(request.path);
    const testBypass = isTest && (!app.isPackaged || isCompiledTestBuild());
    const allowed = testBypass || (request.mode === "save" ? docPaths.has(key) : dialogGrants.delete(key));
    if (!allowed) return { ok: false, error: "invalid", message: "Choose the destination in the save dialog." };
    if (request.protectPath !== undefined && (await isSameFile(request.path, request.protectPath))) {
      return { ok: false, error: "invalid", message: "The original of a protected or signed PDF can't be replaced. Choose a new file name." };
    }
    const result = await savePdf(request.path, request.bytes, request.expectedMtimeMs);
    if (result.ok && request.mode !== "export") docPaths.add(key);
    return result;
  });

  handle(IPC.saveDialog, async (raw): Promise<PathResult | null> => {
    const request = validateSaveDialogRequest(raw);
    if (!request) return null;
    const testPath = testSavePath(app.isPackaged, process.env);
    if (testPath) {
      const valid = validatePdfPath(testPath);
      if (valid) dialogGrants.add(grantKey(valid));
      return valid ? { path: valid } : null;
    }
    const options: SaveDialogOptions = {
      title: request.kind === "export" ? "Export a copy" : "Save As",
      defaultPath: path.join(request.defaultDirectory ?? app.getPath("documents"), request.defaultName),
      filters: [{ name: "PDF documents", extensions: ["pdf"] }],
      properties: ["showOverwriteConfirmation", "createDirectory"],
    };
    const win = liveWindow();
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return null;
    let chosen = result.filePath;
    if (!/\.pdf$/i.test(chosen)) {
      // Review-fund 6: ".pdf" tilføjes efter dialogens overskrivningsadvarsel, så spørg igen selv.
      chosen = `${chosen}.pdf`;
      if (existsSync(chosen)) {
        const box = { type: "warning" as const, buttons: ["Replace", "Cancel"], defaultId: 1, cancelId: 1, message: `${path.basename(chosen)} already exists. Replace it?` };
        const { response } = win ? await dialog.showMessageBox(win, box) : await dialog.showMessageBox(box);
        if (response !== 0) return null;
      }
    }
    const valid = validatePdfPath(chosen);
    if (valid) dialogGrants.add(grantKey(valid));
    return valid ? { path: valid } : null;
  });

  handle(IPC.getSettings, () => settings.get());

  handle(IPC.setSettings, async (raw) => {
    const patch = sanitizeSettingsPatch(raw);
    if (!patch) throw new Error("Invalid settings");
    const before = settings.get();
    const next = await settings.update(patch);
    if (before.autoUpdate !== next.autoUpdate || before.updateFeedUrl !== next.updateFeedUrl) up.configure();
    return next;
  });

  // v1.09 (E9): appen sender ikke længere «ugemt» hertil. Kun testbygningen: testens oprydning lukker uden dialog.
  if (isTest) {
    listen(IPC.setDirty, (raw) => {
      if (raw === false) testDiscardOnClose = true;
    });
  }

  listen(IPC.closeGuardReady, () => {
    closeGuardReady = true;
  });

  handle(IPC.answerClose, (raw) => {
    const r = raw as { id?: unknown; dirty?: unknown } | null;
    if (!r || !Number.isSafeInteger(r.id) || typeof r.dirty !== "boolean") return false;
    return closeGuard.answer(r.id as number, r.dirty);
  });

  handle(IPC.confirmClose, (raw) => {
    if (Number.isSafeInteger(raw)) closeGuard.confirm(raw as number);
  });

  listen(IPC.cancelClose, (raw) => {
    if (Number.isSafeInteger(raw)) closeGuard.cancel(raw as number);
  });

  listen(IPC.setTitleBarTheme, (raw) => {
    const theme = validateTitleBarTheme(raw);
    if (theme) applyTitleBarTheme(theme);
  });

  handle(IPC.toggleFullscreen, () => {
    const win = liveWindow();
    if (!win) return false;
    const next = !win.isFullScreen();
    win.setFullScreen(next);
    return next;
  });

  handle(IPC.isFullscreen, () => liveWindow()?.isFullScreen() ?? false);

  const installDir = (): string | null =>
    installDirFor(edition, { execPath: process.execPath, appPath: app.getAppPath(), env: process.env, platform: process.platform });

  handle(IPC.getAppInfo, (): AppInfo => {
    const support = up.support();
    return {
      version: app.getVersion(),
      edition,
      installDir: installDir(),
      updateFeedConfigured: settings.get().updateFeedUrl !== null,
      updateSupported: support.supported,
      updateUnsupportedReason: support.supported ? null : support.reason,
      platform: process.platform,
      electronVersion: process.versions.electron ?? null,
    };
  });

  handle(IPC.openInstallFolder, async () => {
    const dir = installDir();
    if (!dir) return false;
    return (await shell.openPath(dir)) === "";
  });

  const lookupRegistryUninstaller = (): string | null => {
    if (process.platform !== "win32") return null;
    const regExe = path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe");
    const key = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${NSIS_UNINSTALL_GUID}`;
    try {
      const details = execFileSync(regExe, ["query", key, "/v", "UninstallString"], {
        encoding: "utf8",
        timeout: 3000,
        windowsHide: true,
      });
      const m = /UninstallString\s+REG_\w+\s+(.+)/i.exec(details);
      return m?.[1]?.trim() ?? null;
    } catch {
      return null;
    }
  };

  const getUninstallInfo = (): UninstallInfo =>
    resolveUninstallInfo({
      edition,
      platform: process.platform,
      execPath: process.execPath,
      env: process.env,
      testHooks: isTest,
      fileExists: existsSync,
      lookupRegistryUninstaller,
    });

  handle(IPC.getUninstallInfo, (): UninstallInfo => getUninstallInfo());

  let uninstallStarted = false;
  handle(IPC.uninstallApp, async (): Promise<UninstallOutcome> => {
    const info = getUninstallInfo();
    if (info.mode !== "installed" || !info.uninstallerPath) {
      return {
        ok: false,
        mode: info.mode,
        executablePath: info.executablePath,
        message: portableUninstallMessage(info.executablePath),
      };
    }
    // I e2e-testtilstand (BJPDF_TEST=1) starter vi aldrig et rigtigt afinstallationsprogram og lukker ikke appen.
    if (isTest) {
      return {
        ok: true,
        mode: "installed",
        launchedPath: info.uninstallerPath,
        executablePath: info.executablePath,
      };
    }
    if (uninstallStarted) {
      return { ok: true, mode: "installed", launchedPath: info.uninstallerPath, executablePath: info.executablePath };
    }
    uninstallStarted = true;
    try {
      const child = spawn(info.uninstallerPath, ["/currentuser"], {
        detached: true,
        stdio: "ignore",
        windowsHide: false,
      });
      // H2: vent på 'spawn' eller 'error', så en fejl aldrig giver en ufanget undtagelse eller lukker appen uden afinstallation.
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", resolve);
        child.once("error", reject);
      });
      child.unref();
    } catch (err) {
      uninstallStarted = false;
      return {
        ok: false,
        mode: "installed",
        executablePath: info.executablePath,
        message: `Afinstallationsprogrammet kunne ikke startes: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    forceClose = true;
    setImmediate(() => app.quit());
    return {
      ok: true,
      mode: "installed",
      launchedPath: info.uninstallerPath,
      executablePath: info.executablePath,
    };
  });

  handle(IPC.checkForUpdates, (raw) => up.checkForUpdates(raw === true));
  handle(IPC.downloadUpdate, () => up.download());
  handle(IPC.getUpdateStatus, () => up.getStatus());

  handle(IPC.quitAndInstall, () => {
    if (up.getStatus().state !== "downloaded") return false;
    // v1.09 (E9): samme vej som lukning: siden svarer, om der er ugemte ændringer.
    closeGuard.request("update");
    return true;
  });

  handle(IPC.openExternal, async (raw) => {
    const url = validateExternalUrl(raw);
    if (!url) return false;
    try {
      await shell.openExternal(url);
      return true;
    } catch {
      return false;
    }
  });
}

function startup(): void {
  startLog("ready");
  if (process.platform !== "darwin") Menu.setApplicationMenu(null);
  handleAppProtocol(path.join(app.getAppPath(), "dist"));
  secureSession(session.defaultSession);
  updater = new UpdaterService({
    edition,
    platform: process.platform,
    getSettings: () => settings.get(),
    emit: (status) => send(IPC.updateStatus, status),
  });
  registerIpc(updater);
  ipcReady = true;
  createWindow();
  updater.configure();
}

// A4: livscyklus-hændelser logges også, når enkeltinstans-låsen nægtes.
let quitting = false;
app.on("before-quit", () => {
  quitting = true;
  startLog("before-quit");
});
app.on("will-quit", () => startLog("will-quit"));
app.on("quit", (_event, exitCode) => startLog("quit", { exitCode }));
app.on("child-process-gone", (_event, details) =>
  startLog("child-process-gone", { type: details.type, reason: details.reason, exitCode: details.exitCode }),
);

if (!app.requestSingleInstanceLock()) {
  startLog("single-instance-denied", { action: "quitting" });
  app.quit();
} else {
  app.on("second-instance", (_event, argv, workingDirectory) => {
    const win = liveWindow();
    startLog("second-instance", { windowExists: win !== null, quitting });
    if (quitting) {
      // Første instans lukker: start forfra med den anden instans' argumenter, så filen ikke tabes.
      // Fejlfindingsflag blandt dem afvises stadig af N7 ved den nye start.
      app.relaunch({ args: argv.slice(1) });
      return;
    }
    // A4: den første instans kan stadig være ved at starte (fx et hængende vindue). Uden vindue
    // oprettes et nu; et vindue, der endnu ikke er vist, fokuseres først, når det vises.
    if (!win) {
      if (app.isReady() && ipcReady) createWindow();
      focusWhenShown = true;
    } else if (!win.isVisible()) {
      focusWhenShown = true;
    }
    const filePath = formatModules.findInArgv(argv.slice(1), workingDirectory);
    if (filePath) deliverPath(filePath);
    else if (!focusWhenShown) focusWindow();
  });
  app.on("open-file", (event, filePath) => {
    event.preventDefault();
    const valid = formatModules.validate(filePath);
    if (valid && existsSync(valid)) deliverPath(valid);
  });
  app.on("web-contents-created", (_event, contents) => hardenContents(contents));
  app.on("window-all-closed", () => {
    startLog("window-all-closed");
    app.quit();
  });
  app.on("will-quit", () => {
    if (boundsTimer) clearTimeout(boundsTimer);
    boundsTimer = null;
    formatModules.dispose();
    updater?.dispose();
    settings.flushSync();
  });
  app
    .whenReady()
    .then(startup)
    .catch((err: unknown) => {
      logError(err);
      startLogError("startup-failed", err);
      app.quit();
    });
}
