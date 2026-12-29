// Helpers for testing format modules with a temporary module folder.
import { cpSync, existsSync, mkdirSync, realpathSync, symlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const FORMAT_FIX = (n: string): string => path.join(ROOT, "tests/fixtures/formats", n);

/** An installed LibreOffice on the test machine (BJPDF_TEST_LIBREOFFICE or the usual Linux place). */
export function findLibreOffice(): string | null {
  const cands = [process.env.BJPDF_TEST_LIBREOFFICE, "/usr/lib/libreoffice", "/usr/lib64/libreoffice", "C:\\Program Files\\LibreOffice"];
  return cands.find((c): c is string => !!c && (existsSync(path.join(c, "program/soffice")) || existsSync(path.join(c, "program/soffice.com")))) ?? null;
}

export function installModules(dir: string, ids: string[], engine: string | null = findLibreOffice()): string {
  mkdirSync(dir, { recursive: true });
  for (const id of ids) cpSync(path.join(ROOT, "dist-modules", id), path.join(dir, id), { recursive: true });
  if (engine && ids.includes("word")) {
    mkdirSync(path.join(dir, "_engines"), { recursive: true });
    symlinkSync(realpathSync(engine), path.join(dir, "_engines", "libreoffice"), "junction");
  }
  return dir;
}
