// electron-updater wrapper. Only the installed Windows edition with an https feed updates.
import { autoUpdater, CancellationToken } from "electron-updater";
import type { Edition, Settings, UpdateStatus } from "../src/shared/api";
import { CHECK_INTERVAL_MS, describeUpdateError, INITIAL_CHECK_DELAY_MS, updateSupport, type UpdateSupport } from "./editionCore";

type Updater = typeof autoUpdater;

export interface UpdaterOptions {
  edition: Edition;
  platform: string;
  getSettings: () => Settings;
  emit: (status: UpdateStatus) => void;
}

export class UpdaterService {
  private status: UpdateStatus = { state: "idle" };
  private updater: Updater | null = null;
  private initialTimer: ReturnType<typeof setTimeout> | null = null;
  private intervalTimer: ReturnType<typeof setInterval> | null = null;
  private downloadToken: CancellationToken | null = null;
  private version: string | undefined;
  private readonly detachers: Array<() => void> = [];

  constructor(private readonly options: UpdaterOptions) {}

  getStatus(): UpdateStatus {
    return { ...this.status };
  }

  support(): UpdateSupport {
    return updateSupport({
      edition: this.options.edition,
      feedUrl: this.options.getSettings().updateFeedUrl,
      platform: this.options.platform,
    });
  }

  /** Applies the current settings. Call at startup and whenever autoUpdate/feed changes. */
  configure(): void {
    const settings = this.options.getSettings();
    const support = this.support();
    this.clearTimers();
    if (!support.supported) {
      this.cancelDownload();
      if (this.updater) this.updater.autoInstallOnAppQuit = false;
      this.setStatus({ state: "unsupported", message: support.reason });
      return;
    }
    const updater = this.ensureUpdater();
    updater.setFeedURL({ provider: "generic", url: support.feedUrl });
    // Downloads are always started by this service so they can be cancelled when disabled.
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = settings.autoUpdate;
    updater.autoRunAppAfterInstall = true;
    updater.allowDowngrade = false;
    updater.allowPrerelease = false;
    if (settings.autoUpdate) {
      this.initialTimer = setTimeout(() => void this.checkForUpdates(false), INITIAL_CHECK_DELAY_MS);
      this.intervalTimer = setInterval(() => void this.checkForUpdates(false), CHECK_INTERVAL_MS);
    } else if (this.status.state === "downloading") {
      this.cancelDownload();
    }
    const resting = this.status.state === "unsupported" || this.status.state === "idle" || this.status.state === "disabled";
    if (resting) this.setStatus({ state: settings.autoUpdate ? "idle" : "disabled" });
  }

  async checkForUpdates(manual: boolean): Promise<UpdateStatus> {
    const support = this.support();
    if (!support.supported) {
      this.setStatus({ state: "unsupported", message: support.reason });
      return this.getStatus();
    }
    if (!manual && !this.options.getSettings().autoUpdate) return this.getStatus();
    const busy = this.status.state === "checking" || this.status.state === "downloading" || this.status.state === "downloaded";
    if (busy || !this.updater) return this.getStatus();
    try {
      await this.updater.checkForUpdates();
    } catch (err) {
      this.fail(err);
    }
    return this.getStatus();
  }

  async download(): Promise<UpdateStatus> {
    const updater = this.updater;
    if (this.status.state !== "available" || !updater) return this.getStatus();
    const token = new CancellationToken();
    this.downloadToken = token;
    this.setStatus({ state: "downloading", version: this.version, progress: 0 });
    try {
      await updater.downloadUpdate(token);
    } catch (err) {
      if (token.cancelled) this.setStatus({ state: "available", version: this.version });
      else this.fail(err);
    } finally {
      if (this.downloadToken === token) this.downloadToken = null;
    }
    return this.getStatus();
  }

  /** Silent install + relaunch. Callers must have resolved unsaved changes first. */
  quitAndInstall(): boolean {
    const updater = this.updater;
    if (this.status.state !== "downloaded" || !updater) return false;
    setImmediate(() => updater.quitAndInstall(true, true));
    return true;
  }

  dispose(): void {
    this.clearTimers();
    for (const detach of this.detachers.splice(0)) detach();
  }

  private ensureUpdater(): Updater {
    if (this.updater) return this.updater;
    const updater = autoUpdater;
    updater.logger = null;
    const onChecking = (): void => this.setStatus({ state: "checking" });
    const onAvailable = (info: { version: string }): void => {
      this.version = info.version;
      this.setStatus({ state: "available", version: info.version });
      if (this.options.getSettings().autoUpdate) void this.download();
    };
    const onNotAvailable = (): void => this.setStatus({ state: "not-available" });
    const onProgress = (progress: { percent: number }): void => {
      const percent = Math.max(0, Math.min(100, Math.round(progress.percent)));
      this.setStatus({ state: "downloading", version: this.version, progress: percent });
    };
    const onDownloaded = (info: { version: string }): void => {
      this.version = info.version;
      this.setStatus({ state: "downloaded", version: info.version });
    };
    const onError = (err: Error): void => this.fail(err);
    updater.on("checking-for-update", onChecking);
    updater.on("update-available", onAvailable);
    updater.on("update-not-available", onNotAvailable);
    updater.on("download-progress", onProgress);
    updater.on("update-downloaded", onDownloaded);
    updater.on("error", onError);
    this.detachers.push(
      () => updater.removeListener("checking-for-update", onChecking),
      () => updater.removeListener("update-available", onAvailable),
      () => updater.removeListener("update-not-available", onNotAvailable),
      () => updater.removeListener("download-progress", onProgress),
      () => updater.removeListener("update-downloaded", onDownloaded),
      () => updater.removeListener("error", onError),
    );
    this.updater = updater;
    return updater;
  }

  private fail(err: unknown): void {
    if (this.downloadToken?.cancelled || (err instanceof Error && err.name === "CancellationError")) return;
    this.setStatus({ state: "error", message: describeUpdateError(err), version: this.version });
  }

  private cancelDownload(): void {
    this.downloadToken?.cancel();
    this.downloadToken = null;
  }

  private clearTimers(): void {
    if (this.initialTimer) clearTimeout(this.initialTimer);
    if (this.intervalTimer) clearInterval(this.intervalTimer);
    this.initialTimer = null;
    this.intervalTimer = null;
  }

  private setStatus(status: UpdateStatus): void {
    this.status = status;
    this.options.emit({ ...status });
  }
}
