// v1.13 (Esters startkriterie, Bossman 14.12.2026): testbygningens profil og midlertidige filer ligger
// under D:\GoogleDrev\Grok\ og aldrig på C:. Ren logik uden electron-import (enhedstestet).
import path from "node:path";

// v1.26: i produktbygningen (flaget false) er stierne tomme og kommer ikke med i pakken.
declare const __BJPDF_TEST_BUILD__: boolean | undefined;
export const GROK_ROOT = typeof __BJPDF_TEST_BUILD__ !== "undefined" && __BJPDF_TEST_BUILD__ === false ? "" : "D:\\GoogleDrev\\Grok";
export const TEST_DATA_ROOT_DEFAULT = typeof __BJPDF_TEST_BUILD__ !== "undefined" && __BJPDF_TEST_BUILD__ === false ? "" : "D:\\GoogleDrev\\Grok\\DATA projekt GROK\\PROJEKT - Bjorstrup-PDF\\testbygning\\TEST-data";

/** Electron-stier, der flyttes. sessionData rummer Chromiums cache, IndexedDB og lokal lagring. */
export const MOVED_PATHS = ["userData", "sessionData", "temp", "logs", "crashDumps"] as const;
export type MovedPath = (typeof MOVED_PATHS)[number];

/** Rod for testdata. BJPDF_TEST_DATA_ROOT må pege et andet sted hen, men aldrig på C:. */
export function testDataRoot(env: Readonly<Record<string, string | undefined>>): string {
  const r = env.BJPDF_TEST_DATA_ROOT?.trim();
  if (r && /^[a-z]:\\/i.test(r) && !isOnC(r)) return r;
  return TEST_DATA_ROOT_DEFAULT;
}

export function isOnC(p: string): boolean {
  return /^c:/i.test(p.trim());
}

export function testDataPaths(root: string): Record<MovedPath, string> {
  const p = path.win32;
  return { userData: p.join(root, "userData"), sessionData: p.join(root, "sessionData"), temp: p.join(root, "temp"), logs: p.join(root, "logs"), crashDumps: p.join(root, "crashDumps") };
}
