// PDF file IO for the main process: validated reads and crash-safe saves.
import { constants as fsConstants } from "node:fs";
import { access, open, readFile, realpath, rename, stat, unlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import path from "node:path";
import type { ReadErrorCode, ReadFileResult, SaveErrorCode, SaveResult } from "../src/shared/api";
import { looksLikePdf, MAX_PDF_BYTES } from "./validate";

export function errorCode(err: unknown): string {
  return typeof err === "object" && err !== null && "code" in err && typeof err.code === "string" ? err.code : "";
}

const LOCKED_CODES = new Set(["EBUSY", "ETXTBSY", "EAGAIN"]);
const READONLY_CODES = new Set(["EACCES", "EPERM", "EROFS"]);

/**
 * Maps a write failure to a user-facing category. When the target itself was verified
 * writable, EPERM/EACCES on Windows means another process holds the file open.
 */
export function classifySaveError(err: unknown, targetWritable = false): { error: SaveErrorCode; message: string } {
  const code = errorCode(err);
  if (LOCKED_CODES.has(code) || (targetWritable && (code === "EPERM" || code === "EACCES"))) {
    return { error: "locked", message: "The file is in use by another program. Close it there and try again, or use Save As." };
  }
  if (READONLY_CODES.has(code)) {
    return {
      error: "readonly",
      message: "The file or folder is read-only, or you don't have permission to write there. Use Save As to choose another location.",
    };
  }
  if (code === "ENOSPC") return { error: "io", message: "There is not enough disk space to save the file." };
  if (code === "ENOENT" || code === "ENOTDIR") return { error: "io", message: "The destination folder no longer exists." };
  return { error: "io", message: `The file could not be saved${code ? ` (${code})` : ""}.` };
}

function readFailure(err: unknown): ReadFileResult {
  const code = errorCode(err);
  const map: Record<string, [ReadErrorCode, string]> = {
    ENOENT: ["notfound", "The file could not be found. It may have been moved or deleted."],
    ENOTDIR: ["notfound", "The file could not be found. It may have been moved or deleted."],
    EACCES: ["permission", "You don't have permission to open this file."],
    EPERM: ["permission", "You don't have permission to open this file."],
    EBUSY: ["locked", "The file is locked by another program."],
    EISDIR: ["invalid", "This is a folder, not a PDF file."],
  };
  const [error, message] = map[code] ?? ["io", `The file could not be read${code ? ` (${code})` : ""}.`];
  return { ok: false, error, message };
}

async function isWritable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export async function readPdf(filePath: string): Promise<ReadFileResult> {
  let mtimeMs: number;
  try {
    const st = await stat(filePath);
    if (!st.isFile()) return { ok: false, error: "invalid", message: "This is not a file." };
    if (st.size === 0) return { ok: false, error: "invalid", message: "The file is empty." };
    if (st.size > MAX_PDF_BYTES) return { ok: false, error: "toolarge", message: "The file is larger than 2 GB and cannot be opened." };
    mtimeMs = st.mtimeMs;
  } catch (err) {
    return readFailure(err);
  }
  let buffer: Buffer;
  try {
    buffer = await readFile(filePath);
  } catch (err) {
    return readFailure(err);
  }
  const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  if (!looksLikePdf(bytes)) return { ok: false, error: "invalid", message: "This file does not appear to be a PDF document." };
  return {
    ok: true,
    path: filePath,
    name: path.basename(filePath),
    bytes,
    size: bytes.byteLength,
    mtimeMs,
    readOnly: !(await isWritable(filePath)),
  };
}

/** v1.27 (D17): peger to stier på samme fil? Dækker store/små bogstaver på Windows samt hårde og symbolske links. */
export async function isSameFile(a: string, b: string, platform: string = process.platform): Promise<boolean> {
  const key = (p: string): string => (platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
  if (key(a) === key(b)) return true;
  const real = async (p: string): Promise<string> => {
    try {
      return await realpath(p);
    } catch {
      try {
        return path.join(await realpath(path.dirname(p)), path.basename(p));
      } catch {
        return p;
      }
    }
  };
  if (key(await real(a)) === key(await real(b))) return true;
  try {
    const [x, y] = await Promise.all([stat(a, { bigint: true }), stat(b, { bigint: true })]);
    return x.ino !== 0n && x.ino === y.ino && x.dev === y.dev;
  } catch {
    return false; // målet findes ikke endnu
  }
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Windows antivirus/indexers briefly hold new files; retry transient rename failures. */
async function renameWithRetry(from: string, to: string): Promise<void> {
  const waits = [50, 100, 200, 400];
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (err) {
      const code = errorCode(err);
      const transient = code === "EPERM" || code === "EBUSY" || code === "EACCES";
      if (!transient || attempt >= waits.length) throw err;
      await delay(waits[attempt] ?? 400);
    }
  }
}

/**
 * Writes bytes to `target` via a temp file in the same folder, fsync, then rename.
 * If any step fails the temp file is removed and the existing target is untouched.
 */
export async function savePdf(target: string, bytes: Uint8Array, expectedMtimeMs?: number): Promise<SaveResult> {
  let existingMode: number | null = null;
  try {
    const st = await stat(target);
    if (!st.isFile()) return { ok: false, error: "io", message: "The destination is not a file." };
    // Review-fund 2: overskriv aldrig en fil, som et andet program har ændret, efter Bjorstrup-PDF åbnede den.
    if (expectedMtimeMs !== undefined && Math.abs(st.mtimeMs - expectedMtimeMs) > 1) {
      return { ok: false, error: "conflict", message: "The file was changed by another program after Bjorstrup-PDF opened it. Use Save As to keep both versions." };
    }
    existingMode = st.mode & 0o777;
  } catch (err) {
    if (errorCode(err) !== "ENOENT") return { ok: false, ...classifySaveError(err) };
  }

  if (existingMode !== null) {
    try {
      await access(target, fsConstants.W_OK);
    } catch (err) {
      return { ok: false, ...classifySaveError(err) };
    }
    try {
      // Opening for writing detects sharing violations (file open in another app) on Windows.
      const probe = await open(target, "r+");
      await probe.close();
    } catch (err) {
      return { ok: false, ...classifySaveError(err, true) };
    }
  }

  const tmp = `${target}.folio-tmp-${randomBytes(6).toString("hex")}`;
  let handle: FileHandle | null = null;
  try {
    handle = await open(tmp, "wx", existingMode ?? 0o666);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close();
    handle = null;
    const written = await stat(tmp);
    if (written.size !== bytes.byteLength) throw Object.assign(new Error("Short write"), { code: "EIO" });
  } catch (err) {
    if (handle) await handle.close().catch(() => undefined);
    await unlink(tmp).catch(() => undefined);
    return { ok: false, ...classifySaveError(err) };
  }

  try {
    await renameWithRetry(tmp, target);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    return { ok: false, ...classifySaveError(err, existingMode !== null) };
  }
  const after = await stat(target).catch(() => null);
  return after ? { ok: true, path: target, mtimeMs: after.mtimeMs } : { ok: true, path: target };
}
