// Pure edition / update-eligibility logic (no electron imports; unit-tested).
import path from "node:path";
import type { Edition } from "../src/shared/api";
import { sanitizeFeedUrl } from "./settingsCore";

export const INITIAL_CHECK_DELAY_MS = 10_000;
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

export function detectEdition(input: { isPackaged: boolean; env: Readonly<Record<string, string | undefined>> }): Edition {
  if (!input.isPackaged) return "development";
  if (input.env.PORTABLE_EXECUTABLE_DIR) return "portable";
  return "installed";
}

/**
 * B5: den portable udgave får sin egen datamappe (<appData>/<navn> Portable), så den aldrig deler
 * seneste filer, indstillinger eller underskrift med den installerede. null = Electrons standard.
 */
export function userDataDirFor(input: { edition: Edition; appDataDir: string; displayName: string; platform: string }): string | null {
  if (input.edition !== "portable") return null;
  const p = input.platform === "win32" ? path.win32 : path.posix;
  return p.join(input.appDataDir, `${input.displayName} Portable`);
}

export type UpdateSupport = { supported: true; feedUrl: string } | { supported: false; reason: string };

export function updateSupport(input: { edition: Edition; feedUrl: string | null; platform: string }): UpdateSupport {
  switch (input.edition) {
    case "development":
      return { supported: false, reason: "Development builds do not update themselves." };
    case "portable":
      return { supported: false, reason: "Portable copies cannot self-update. Download a new version manually." };
    case "browser":
      return { supported: false, reason: "The browser edition is updated by reloading the page." };
    case "installed":
      break;
  }
  if (input.platform !== "win32") {
    return { supported: false, reason: "In-app updates are only available for the Windows installer." };
  }
  const feedUrl = sanitizeFeedUrl(input.feedUrl);
  if (!feedUrl) return { supported: false, reason: "No update feed is configured. Add an https feed address to enable updates." };
  return { supported: true, feedUrl };
}

export function installDirFor(
  edition: Edition,
  input: { execPath: string; appPath: string; env: Readonly<Record<string, string | undefined>>; platform: string },
): string | null {
  const p = input.platform === "win32" ? path.win32 : path.posix;
  switch (edition) {
    case "installed":
      return p.dirname(input.execPath);
    case "portable":
      return input.env.PORTABLE_EXECUTABLE_DIR ?? null;
    case "development":
      return input.appPath;
    case "browser":
      return null;
  }
}

function errorText(err: unknown): string {
  if (err instanceof Error) {
    const code = "code" in err && typeof err.code === "string" ? `${err.code} ` : "";
    return `${code}${err.message}`;
  }
  return String(err);
}

/** Turns electron-updater failures into actionable, plain-English messages. */
export function describeUpdateError(err: unknown): string {
  const text = errorText(err);
  if (/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_CONNECTION/i.test(text)) {
    return "Could not reach the update server. Check your internet connection and the update feed address.";
  }
  if (/\b404\b|latest\.yml|Cannot find channel/i.test(text)) {
    return "The update feed has no Windows release information (latest.yml is missing).";
  }
  if (/sha512|checksum/i.test(text)) {
    return "The downloaded update failed integrity verification and was discarded.";
  }
  if (/not signed|publisherName|signature/i.test(text)) {
    return "The update is not signed by the expected publisher and was rejected.";
  }
  if (/EPERM|EACCES|operation not permitted/i.test(text)) {
    return "Windows blocked the update. Try again or run the installer manually; a security prompt may appear.";
  }
  const firstLine = (err instanceof Error ? err.message : String(err)).split("\n")[0] ?? "";
  return `Update failed: ${firstLine.slice(0, 200)}`;
}
