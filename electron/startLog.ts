// Lille startlog (A4): én linje pr. hændelse i <userData>/logs/start.log. Kaster aldrig.
// Logger aldrig filnavne, stier, argv eller dokumentindhold (se startLogCore.sanitize).
import { app } from "electron";
import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { appendLogLine, errorSummary, formatLine, type LogFields, type LogFs } from "./startLogCore";

let logFile: string | null = null;

const nodeFs: LogFs = {
  size: (file) => {
    try {
      return statSync(file).size;
    } catch {
      return null;
    }
  },
  rename: (from, to) => renameSync(from, to),
  remove: (file) => rmSync(file, { force: true }),
  append: (file, text) => appendFileSync(file, text, "utf8"),
};

/** Kaldes først, når userData-stien er endelig (testoverstyring / portabel mappe). */
export function initStartLog(): void {
  try {
    const dir = path.join(app.getPath("userData"), "logs");
    mkdirSync(dir, { recursive: true });
    logFile = path.join(dir, "start.log");
  } catch {
    logFile = null;
  }
}

export function startLog(event: string, fields: LogFields = {}): void {
  if (!logFile) return;
  try {
    appendLogLine(nodeFs, logFile, formatLine(event, fields));
  } catch {
    // Loggen må aldrig påvirke appen.
  }
}

/** Logger kun fejlens type og (renset) besked. */
export function startLogError(event: string, err: unknown, fields: LogFields = {}): void {
  try {
    startLog(event, { ...fields, message: errorSummary(err) });
  } catch {
    // ignoreres
  }
}
