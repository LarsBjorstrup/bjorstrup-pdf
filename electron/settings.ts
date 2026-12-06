// Settings persistence: JSON file in userData, atomic writes (tmp + rename).
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import path from "node:path";
import type { Settings, SettingsPatch, WindowState } from "../src/shared/api";
import { decodeSettingsBytes, defaultSettings, mergeSettings, parseSettingsText, sanitizeSettings, sanitizeWindowState } from "./settingsCore";

export class SettingsStore {
  private current: Settings;
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly filePath: string) {
    this.current = this.load();
  }

  get(): Settings {
    return { ...this.current, window: { ...this.current.window } };
  }

  /** Applies a patch and resolves once it is on disk. */
  async update(patch: SettingsPatch): Promise<Settings> {
    this.current = mergeSettings(this.current, patch);
    await this.persist();
    return this.get();
  }

  /** Updates window state in memory; callers decide when to persist. */
  setWindow(state: WindowState): void {
    this.current = { ...this.current, window: sanitizeWindowState(state) };
  }

  /** Serialized writes; always writes the latest state. */
  persist(): Promise<void> {
    const run = (): Promise<void> => this.writeAtomic();
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => undefined);
    return next;
  }

  /** Synchronous write used while the window closes / the app quits. */
  flushSync(): void {
    const tmp = this.tempPath();
    try {
      mkdirSync(path.dirname(this.filePath), { recursive: true });
      writeFileSync(tmp, this.serialize());
      renameSync(tmp, this.filePath);
    } catch (err) {
      try {
        unlinkSync(tmp);
      } catch {
        // temp file may not exist
      }
      console.error("Bjorstrup-PDF: could not write settings", err);
    }
  }

  private load(): Settings {
    try {
      return sanitizeSettings(parseSettingsText(decodeSettingsBytes(readFileSync(this.filePath))));
    } catch {
      return defaultSettings();
    }
  }

  private serialize(): string {
    return `${JSON.stringify(this.current, null, 2)}\n`;
  }

  private tempPath(): string {
    return `${this.filePath}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  }

  private async writeAtomic(): Promise<void> {
    const tmp = this.tempPath();
    try {
      await mkdir(path.dirname(this.filePath), { recursive: true });
      await writeFile(tmp, this.serialize());
      await rename(tmp, this.filePath);
    } catch (err) {
      await unlink(tmp).catch(() => undefined);
      throw err;
    }
  }
}
