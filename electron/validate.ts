// Pure IPC input validators (no electron imports; unit-tested).
import path from "node:path";
import type { SaveDialogRequest, SaveRequest, TitleBarTheme } from "../src/shared/api";
import { isRecord } from "./settingsCore";

export const MAX_PDF_BYTES = 2 * 1024 * 1024 * 1024 - 1;
export const MAX_PATH_LENGTH = 32_767;

export interface TrustConfig {
  /** e.g. "app://folio" */
  appOrigin: string;
  /** Vite dev server URL in development, otherwise null. */
  devServerUrl: string | null;
}

/** True when url belongs to the app origin (or the dev server in development). */
export function isTrustedUrl(url: string | null | undefined, trust: TrustConfig): boolean {
  if (!url) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (trust.devServerUrl) {
    try {
      if (parsed.origin === new URL(trust.devServerUrl).origin) return true;
    } catch {
      // invalid dev server URL never matches
    }
  }
  // Custom schemes have an opaque origin in WHATWG URL, so compare scheme + host.
  return `${parsed.protocol}//${parsed.host}` === trust.appOrigin;
}

const LOCAL_PROTOCOLS = new Set(["app:", "devtools:", "data:", "blob:"]);

/** Renderer network filter: only local schemes and the dev server are reachable. */
export function isAllowedRequestUrl(url: string, devServerUrl: string | null): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (LOCAL_PROTOCOLS.has(parsed.protocol)) return true;
  if (devServerUrl && (parsed.protocol === "http:" || parsed.protocol === "ws:")) {
    try {
      return parsed.host === new URL(devServerUrl).host;
    } catch {
      return false;
    }
  }
  return false;
}

export interface MediaRequestInfo {
  permission: string;
  fromMainWindow: boolean;
  requestingUrl: string | undefined;
  mediaTypes: readonly string[] | undefined;
}

/** Camera access: only the trusted main window, only video. */
export function isVideoOnlyMediaRequest(info: MediaRequestInfo, trust: TrustConfig): boolean {
  return (
    info.permission === "media" &&
    info.fromMainWindow &&
    isTrustedUrl(info.requestingUrl, trust) &&
    info.mediaTypes !== undefined &&
    info.mediaTypes.length > 0 &&
    info.mediaTypes.every((type) => type === "video")
  );
}

export function isAbsolutePathFor(value: string, platform: string): boolean {
  if (platform === "win32") {
    if (/^\\\\[.?]\\/.test(value)) return false; // device namespaces
    return /^[a-zA-Z]:[\\/]/.test(value) || /^\\\\[^\\]/.test(value);
  }
  return value.startsWith("/");
}

/** Absolute, NUL/control-free path ending in .pdf; returns the normalized path or null. */
export function validatePdfPath(value: unknown, platform: string = process.platform): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_PATH_LENGTH) return null;
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) < 0x20) return null;
  }
  if (!isAbsolutePathFor(value, platform) || !/\.pdf$/i.test(value)) return null;
  return platform === "win32" ? path.win32.normalize(value) : path.posix.normalize(value);
}

/** Finds the first existing .pdf among command-line arguments (flags are skipped). */
export function findPdfInArgv(
  args: readonly string[],
  cwd: string,
  exists: (filePath: string) => boolean,
  platform: string = process.platform,
): string | null {
  const p = platform === "win32" ? path.win32 : path.posix;
  for (const arg of args) {
    if (!arg || arg.startsWith("-") || !/\.pdf$/i.test(arg)) continue;
    const absolute = isAbsolutePathFor(arg, platform) ? arg : p.resolve(cwd, arg);
    const valid = validatePdfPath(absolute, platform);
    if (valid && exists(valid)) return valid;
  }
  return null;
}

export function looksLikePdf(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.byteLength - 5, 1024);
  for (let i = 0; i <= limit; i += 1) {
    if (bytes[i] === 0x25 && bytes[i + 1] === 0x50 && bytes[i + 2] === 0x44 && bytes[i + 3] === 0x46 && bytes[i + 4] === 0x2d) {
      return true;
    }
  }
  return false;
}

function toBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return null;
}

export function validateSaveRequest(value: unknown, platform: string = process.platform): SaveRequest | null {
  if (!isRecord(value)) return null;
  const filePath = validatePdfPath(value.path, platform);
  const mode = value.mode;
  if (!filePath || (mode !== "save" && mode !== "saveAs" && mode !== "export")) return null;
  const bytes = toBytes(value.bytes);
  if (!bytes || bytes.byteLength < 8 || bytes.byteLength > MAX_PDF_BYTES || !looksLikePdf(bytes)) return null;
  const m = value.expectedMtimeMs;
  if (m !== undefined && (typeof m !== "number" || !Number.isFinite(m) || mode !== "save")) return null;
  if (value.protectPath !== undefined) {
    const protectPath = validatePdfPath(value.protectPath, platform);
    if (!protectPath || mode === "save") return null;
    return { path: filePath, bytes, mode, protectPath };
  }
  return m === undefined ? { path: filePath, bytes, mode } : { path: filePath, bytes, mode, expectedMtimeMs: m };
}

const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** Produces a safe Windows file name ending in .pdf. */
export function sanitizePdfFileName(value: unknown): string {
  const raw = typeof value === "string" ? value : "";
  const base = raw.split(/[\\/]/).pop() ?? "";
  let cleaned = "";
  for (const ch of base) cleaned += ch.charCodeAt(0) < 0x20 || '<>:"|?*'.includes(ch) ? "_" : ch;
  cleaned = cleaned.trim();
  let stem = /\.pdf$/i.test(cleaned) ? cleaned.slice(0, -4) : cleaned;
  stem = stem.replace(/[. ]+$/, "").trim();
  if (!stem) stem = "document";
  if (RESERVED_NAMES.test(stem)) stem = `_${stem}`;
  if (stem.length > 196) stem = stem.slice(0, 196);
  return `${stem}.pdf`;
}

export function validateSaveDialogRequest(value: unknown, platform: string = process.platform): SaveDialogRequest | null {
  if (!isRecord(value)) return null;
  if (value.kind !== "saveAs" && value.kind !== "export") return null;
  const request: SaveDialogRequest = { defaultName: sanitizePdfFileName(value.defaultName), kind: value.kind };
  const dir = value.defaultDirectory;
  if (typeof dir === "string" && dir.length < MAX_PATH_LENGTH && isAbsolutePathFor(dir, platform)) {
    request.defaultDirectory = dir;
  }
  return request;
}

export function validateExternalUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || !url.hostname) return null;
  return url.href;
}

export function validateTitleBarTheme(value: unknown): TitleBarTheme | null {
  return value === "light" || value === "dark" ? value : null;
}
