import { FileOpenError } from "../platform";
import type { SaveResult } from "../shared/api";

export function basename(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

export function folderOf(path: string): string {
  return path.replace(/[\\/][^\\/]*$/, "");
}

export function stem(name: string): string {
  return name.replace(/\.pdf$/i, "");
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

export function formatDate(value: Date | number | null): string {
  if (value === null) return "—";
  const d = typeof value === "number" ? new Date(value) : value;
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function saveErrorText(result: Extract<SaveResult, { ok: false }>): string {
  switch (result.error) {
    case "readonly":
      return "The file is read-only. Use Save As to write a copy somewhere else.";
    case "locked":
      return "The file is locked by another program. Close it there and try again, or use Save As.";
    default:
      return `${result.message || "The file could not be written."} The original file is unchanged.`;
  }
}

/**
 * L-341: genkender "filen findes ikke" fra platform.readPath. Ud over FileOpenError("notfound")
 * (ENOENT/ENOTDIR i electron/files.ts) tjekkes også `code` direkte, hvis instanceof svigter
 * (fx dobbelt indlæst modul), samt pdf.js' MissingPDFException.
 */
export function isNotFoundError(err: unknown): boolean {
  if (err instanceof FileOpenError) return err.code === "notfound";
  if (typeof err !== "object" || err === null) return false;
  const { code, name } = err as { code?: unknown; name?: unknown };
  return code === "notfound" || code === "ENOENT" || code === "ENOTDIR" || name === "MissingPDFException";
}

export function openErrorText(err: unknown, name: string): string {
  if (err instanceof FileOpenError) {
    switch (err.code) {
      case "notfound":
        return `“${name}” could not be found. It may have been moved or deleted.`;
      case "permission":
        return `You don’t have permission to open “${name}”.`;
      case "locked":
        return `“${name}” is locked by another program.`;
      case "toolarge":
        return `“${name}” is too large to open.`;
      default:
        return err.message || `“${name}” could not be opened.`;
    }
  }
  const kind = err instanceof Error ? err.name : "";
  if (kind === "InvalidPDFException") return `“${name}” is not a valid PDF or is damaged.`;
  if (kind === "MissingPDFException") return `“${name}” could not be found.`;
  if (kind === "PasswordException") return `“${name}” could not be unlocked.`;
  return `“${name}” could not be opened.`;
}

/** JPEG data URL of at most ~30 KB, or null when it cannot get that small. */
export function canvasToThumbnail(canvas: HTMLCanvasElement): string | null {
  for (const quality of [0.75, 0.55, 0.35]) {
    const url = canvas.toDataURL("image/jpeg", quality);
    if (url.length * 0.75 <= 30 * 1024) return url;
  }
  return null;
}

const PAPERS: Array<[string, number, number]> = [
  ["A3", 842, 1191], ["A4", 595, 842], ["A5", 420, 595], ["Letter", 612, 792], ["Legal", 612, 1008], ["Tabloid", 792, 1224],
];

export function paperName(widthPt: number, heightPt: number): string | null {
  const [a, b] = widthPt < heightPt ? [widthPt, heightPt] : [heightPt, widthPt];
  const hit = PAPERS.find(([, w, h]) => Math.abs(w - a) <= 3 && Math.abs(h - b) <= 3);
  return hit ? `${hit[0]}${widthPt > heightPt ? " landscape" : ""}` : null;
}
