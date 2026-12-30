import { app, shell, type BrowserWindow } from "electron";
import { spawn } from "node:child_process";
import { IPC, type AppInfo, type Edition, type TitleBarTheme, type UninstallInfo, type UninstallOutcome } from "../../src/shared/api";
import type { CloseGuard } from "../closeGuardCore";
import { installDirFor } from "../editionCore";
import type { SettingsStore } from "../settings";
import { sanitizeSettingsPatch } from "../settingsCore";
import { portableUninstallMessage } from "../uninstallCore";
import type { UpdaterService } from "../updater";
import { validateExternalUrl, validateTitleBarTheme } from "../validate";
import type { IpcRegistrar } from "./fileIpc";
import { createUninstallResolver } from "./uninstall";

export interface AppIpcDeps {
  ipc: IpcRegistrar;
  liveWindow: () => BrowserWindow | null;
  settings: SettingsStore;
  updater: UpdaterService;
  closeGuard: CloseGuard;
  edition: Edition;
  isTest: boolean;
  applyTitleBarTheme: (theme: TitleBarTheme) => void;
  onTestDiscardOnClose: () => void;
  onCloseGuardReady: () => void;
  onForceClose: () => void;
}

export function registerAppIpc({
  ipc, liveWindow, settings, updater, closeGuard, edition, isTest,
  applyTitleBarTheme, onTestDiscardOnClose, onCloseGuardReady, onForceClose,
}: AppIpcDeps): void {
  ipc.handle(IPC.getSettings, () => settings.get());

  ipc.handle(IPC.setSettings, async (raw) => {
    const patch = sanitizeSettingsPatch(raw);
    if (!patch) throw new Error("Invalid settings");
    const before = settings.get();
    const next = await settings.update(patch);
    if (before.autoUpdate !== next.autoUpdate || before.updateFeedUrl !== next.updateFeedUrl) updater.configure();
    return next;
  });

  // v1.09 (E9): appen sender ikke længere «ugemt» hertil. Kun testbygningen: testens oprydning lukker uden dialog.
  if (isTest) {
    ipc.listen(IPC.setDirty, (raw) => {
      if (raw === false) onTestDiscardOnClose();
    });
  }

  ipc.listen(IPC.closeGuardReady, () => onCloseGuardReady());

  ipc.handle(IPC.answerClose, (raw) => {
    const r = raw as { id?: unknown; dirty?: unknown } | null;
    if (!r || !Number.isSafeInteger(r.id) || typeof r.dirty !== "boolean") return false;
    return closeGuard.answer(r.id as number, r.dirty);
  });

  ipc.handle(IPC.confirmClose, (raw) => {
    if (Number.isSafeInteger(raw)) closeGuard.confirm(raw as number);
  });

  ipc.listen(IPC.cancelClose, (raw) => {
    if (Number.isSafeInteger(raw)) closeGuard.cancel(raw as number);
  });

  ipc.listen(IPC.setTitleBarTheme, (raw) => {
    const theme = validateTitleBarTheme(raw);
    if (theme) applyTitleBarTheme(theme);
  });

  ipc.handle(IPC.toggleFullscreen, () => {
    const win = liveWindow();
    if (!win) return false;
    const next = !win.isFullScreen();
    win.setFullScreen(next);
    return next;
  });

  ipc.handle(IPC.isFullscreen, () => liveWindow()?.isFullScreen() ?? false);

  const installDir = (): string | null =>
    installDirFor(edition, { execPath: process.execPath, appPath: app.getAppPath(), env: process.env, platform: process.platform });

  ipc.handle(IPC.getAppInfo, (): AppInfo => {
    const support = updater.support();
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

  ipc.handle(IPC.openInstallFolder, async () => {
    const dir = installDir();
    if (!dir) return false;
    return (await shell.openPath(dir)) === "";
  });

  const getUninstallInfo = createUninstallResolver({ edition, isTest });
  ipc.handle(IPC.getUninstallInfo, (): Promise<UninstallInfo> => getUninstallInfo());

  let uninstallStarted = false;
  ipc.handle(IPC.uninstallApp, async (): Promise<UninstallOutcome> => {
    const info = await getUninstallInfo();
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
    onForceClose();
    setImmediate(() => app.quit());
    return {
      ok: true,
      mode: "installed",
      launchedPath: info.uninstallerPath,
      executablePath: info.executablePath,
    };
  });

  ipc.handle(IPC.checkForUpdates, (raw) => updater.checkForUpdates(raw === true));
  ipc.handle(IPC.downloadUpdate, () => updater.download());
  ipc.handle(IPC.getUpdateStatus, () => updater.getStatus());

  ipc.handle(IPC.quitAndInstall, () => {
    if (updater.getStatus().state !== "downloaded") return false;
    // v1.09 (E9): samme vej som lukning: siden svarer, om der er ugemte ændringer.
    closeGuard.request("update");
    return true;
  });

  ipc.handle(IPC.openExternal, async (raw) => {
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
