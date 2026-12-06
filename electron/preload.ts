// Narrow, typed bridge exposed to the renderer as window.folio.
import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { IpcRendererEvent } from "electron";
import { IPC } from "../src/shared/api";
import type { CloseReason, FolioApi, SaveDialogRequest, SaveRequest, SettingsPatch, TitleBarTheme, Unsubscribe, UpdateStatus } from "../src/shared/api";

function subscribe<T>(channel: string, callback: (value: T) => void): Unsubscribe {
  const listener = (_event: IpcRendererEvent, value: T): void => callback(value);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const api: FolioApi = {
  isTest: process.argv.includes("--folio-test"),
  platform: process.platform,
  getLaunchFile: () => ipcRenderer.invoke(IPC.getLaunchFile),
  openFileDialog: () => ipcRenderer.invoke(IPC.openFileDialog),
  readFile: (path: string) => ipcRenderer.invoke(IPC.readFile, path),
  saveFile: (request: SaveRequest) => ipcRenderer.invoke(IPC.saveFile, request),
  saveDialog: (request: SaveDialogRequest) => ipcRenderer.invoke(IPC.saveDialog, request),
  getSettings: () => ipcRenderer.invoke(IPC.getSettings),
  setSettings: (patch: SettingsPatch) => ipcRenderer.invoke(IPC.setSettings, patch),
  setDirty: (dirty: boolean) => ipcRenderer.send(IPC.setDirty, dirty),
  confirmClose: () => ipcRenderer.invoke(IPC.confirmClose),
  cancelClose: () => ipcRenderer.send(IPC.cancelClose),
  setTitleBarTheme: (theme: TitleBarTheme) => ipcRenderer.send(IPC.setTitleBarTheme, theme),
  toggleFullscreen: () => ipcRenderer.invoke(IPC.toggleFullscreen),
  isFullscreen: () => ipcRenderer.invoke(IPC.isFullscreen),
  getAppInfo: () => ipcRenderer.invoke(IPC.getAppInfo),
  openInstallFolder: () => ipcRenderer.invoke(IPC.openInstallFolder),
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
  onCloseRequested: (callback) => subscribe<CloseReason>(IPC.closeRequested, callback),
  onUpdateStatus: (callback) => subscribe<UpdateStatus>(IPC.updateStatus, callback),
  onFullscreenChanged: (callback) => subscribe<boolean>(IPC.fullscreenChanged, callback),
};

contextBridge.exposeInMainWorld("folio", api);
