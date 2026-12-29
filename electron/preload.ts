// Narrow, typed bridge exposed to the renderer as window.folio.
import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { IpcRendererEvent } from "electron";
import { IPC } from "../src/shared/api";
import type { CloseRequest, FolioApi, SaveDialogRequest, SaveRequest, SettingsPatch, TitleBarTheme, Unsubscribe, UpdateStatus } from "../src/shared/api";

function subscribe<T>(channel: string, callback: (value: T) => void): Unsubscribe {
  const listener = (_event: IpcRendererEvent, value: T): void => callback(value);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const api: FolioApi = {
  isTest: process.argv.includes("--bjpdf-test"),
  platform: process.platform,
  getLaunchFile: () => ipcRenderer.invoke(IPC.getLaunchFile),
  openFileDialog: () => ipcRenderer.invoke(IPC.openFileDialog),
  readFile: (path: string, options?: Record<string, string>) => ipcRenderer.invoke(IPC.readFile, path, options),
  cancelConversion: () => ipcRenderer.send(IPC.cancelConversion),
  saveFile: (request: SaveRequest) => ipcRenderer.invoke(IPC.saveFile, request),
  saveDialog: (request: SaveDialogRequest) => ipcRenderer.invoke(IPC.saveDialog, request),
  getSettings: () => ipcRenderer.invoke(IPC.getSettings),
  setSettings: (patch: SettingsPatch) => ipcRenderer.invoke(IPC.setSettings, patch),
  setDirty: (dirty: boolean) => ipcRenderer.send(IPC.setDirty, dirty),
  answerClose: (id: number, dirty: boolean) => ipcRenderer.invoke(IPC.answerClose, { id, dirty }),
  confirmClose: (id: number) => ipcRenderer.invoke(IPC.confirmClose, id),
  cancelClose: (id: number) => ipcRenderer.send(IPC.cancelClose, id),
  setTitleBarTheme: (theme: TitleBarTheme) => ipcRenderer.send(IPC.setTitleBarTheme, theme),
  toggleFullscreen: () => ipcRenderer.invoke(IPC.toggleFullscreen),
  isFullscreen: () => ipcRenderer.invoke(IPC.isFullscreen),
  getAppInfo: () => ipcRenderer.invoke(IPC.getAppInfo),
  openInstallFolder: () => ipcRenderer.invoke(IPC.openInstallFolder),
  getUninstallInfo: () => ipcRenderer.invoke(IPC.getUninstallInfo),
  uninstallApp: () => ipcRenderer.invoke(IPC.uninstallApp),
  checkForUpdates: (manual: boolean) => ipcRenderer.invoke(IPC.checkForUpdates, manual),
  downloadUpdate: () => ipcRenderer.invoke(IPC.downloadUpdate),
  quitAndInstall: () => ipcRenderer.invoke(IPC.quitAndInstall),
  getUpdateStatus: () => ipcRenderer.invoke(IPC.getUpdateStatus),
  openExternal: (url: string) => ipcRenderer.invoke(IPC.openExternal, url),
  getPathForFile: (file: File) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
  onOpenPath: (callback) => subscribe<string>(IPC.openPath, callback),
  onCloseRequested: (callback) => {
    const off = subscribe<CloseRequest>(IPC.closeRequested, callback);
    // v1.09 (E9): først når siden lytter, spørger hovedprocessen ved lukning (før det kan intet være ugemt).
    ipcRenderer.send(IPC.closeGuardReady);
    return off;
  },
  onUpdateStatus: (callback) => subscribe<UpdateStatus>(IPC.updateStatus, callback),
  onFullscreenChanged: (callback) => subscribe<boolean>(IPC.fullscreenChanged, callback),
};

contextBridge.exposeInMainWorld("folio", api);
