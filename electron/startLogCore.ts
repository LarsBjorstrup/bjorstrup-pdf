// Ren logik for startloggen (A4): linjeformat, fjernelse af personhenførbare data og rotation.
// Ingen Electron-import; enhedstestet i tests/unit/startLog.test.ts.

export const START_LOG_MAX_BYTES = 256 * 1024;
export const MAX_TEXT_LENGTH = 300;
export const REMOVED = "<removed>";

export type LogFields = Record<string, string | number | boolean>;

/** Filsystemet bag loggen; i appen node:fs, i test en falsk. */
export interface LogFs {
  /** Filstørrelse i bytes, eller null hvis filen ikke findes. */
  size(file: string): number | null;
  rename(from: string, to: string): void;
  remove(file: string): void;
  append(file: string, text: string): void;
}

/** Tegn, der afslører en sti, URL eller e-mail inde i en citeret streng. */
const SENSITIVE_HINT = /[a-z]:[\\/]|\\\\|\/|file:|@/i;

/**
 * Fjerner alt, der ligner en filsti (Windows-drev, UNC, absolutte posix-stier, file://-URL'er),
 * filnavne på dokumenter/billeder og e-mail-adresser. Én linje, højst 300 tegn.
 */
export function sanitize(text: string): string {
  let s = String(text).slice(0, 4000).replace(/[\r\n\t]+/g, " ");
  s = s.replace(/file:\/\/[^\s'"<>]*/gi, REMOVED);
  // Citerede stier kan indeholde mellemrum: hele den citerede streng fjernes.
  s = s.replace(/(["'`])([^"'`]*)\1/g, (match: string, quote: string, inner: string) =>
    SENSITIVE_HINT.test(inner) ? `${quote}${REMOVED}${quote}` : match,
  );
  // UNC (\\server\share\..., også \\?\C:\...): resten af teksten frem til et citationstegn.
  s = s.replace(/\\\\[^\s\\'"<>|]+\\[^'"<>|]*/g, REMOVED);
  // Windows-drev (C:\... eller C:/...): stier kan indeholde mellemrum, så resten fjernes.
  s = s.replace(/\b[a-z]:[\\/][^'"<>|]*/gi, REMOVED);
  // Absolutte posix-stier og //server/share (ikke "https://", fordi ":" ikke tillades foran).
  s = s.replace(/(^|[\s(=,;[{])\/{1,2}[^\s'"<>()[\]{},;/]+(?:\/[^\s'"<>()[\]{},;]*)?/g, `$1${REMOVED}`);
  s = s.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, REMOVED);
  // Løse filnavne på dokumenter og billeder.
  s = s.replace(/[^\s'"<>\\/]+\.(?:pdf|png|jpe?g|gif|bmp|tiff?|webp|svg)\b/gi, REMOVED);
  return s.length > MAX_TEXT_LENGTH ? s.slice(0, MAX_TEXT_LENGTH) : s;
}

function safeKey(key: string): string {
  const k = key.replace(/[^A-Za-z0-9_.-]/g, "_");
  return k || "_";
}

function formatValue(value: string | number | boolean): string {
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "NaN";
  const s = sanitize(value);
  return s === "" || /[\s"=]/.test(s) ? JSON.stringify(s) : s;
}

/** Én loglinje: "ISO-tid pid=… event=… k=v …" (uden linjeskift). */
export function formatLine(event: string, fields: LogFields = {}, meta: { now?: Date; pid?: number } = {}): string {
  const now = meta.now ?? new Date();
  const pid = meta.pid ?? process.pid;
  const parts = [now.toISOString(), `pid=${pid}`, `event=${formatValue(event)}`];
  for (const [key, value] of Object.entries(fields)) parts.push(`${safeKey(key)}=${formatValue(value)}`);
  return parts.join(" ");
}

/** Kun type og besked (aldrig stak, som kan indeholde stier); renses i formatLine. */
export function errorSummary(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  return typeof err === "string" ? err : Object.prototype.toString.call(err);
}

export function shouldRotate(sizeBytes: number | null, maxBytes = START_LOG_MAX_BYTES): boolean {
  return sizeBytes !== null && sizeBytes > maxBytes;
}

export function rotatedPath(file: string): string {
  return `${file}.1`;
}

/** Roterer til <fil>.1 (overskriver den ældre), når filen er over grænsen, og tilføjer linjen. */
export function appendLogLine(fs: LogFs, file: string, line: string, maxBytes = START_LOG_MAX_BYTES): void {
  if (shouldRotate(fs.size(file), maxBytes)) {
    const old = rotatedPath(file);
    try {
      fs.remove(old);
    } catch {
      // rename overskriver alligevel på de fleste systemer
    }
    fs.rename(file, old);
  }
  fs.append(file, line.endsWith("\n") ? line : `${line}\n`);
}
