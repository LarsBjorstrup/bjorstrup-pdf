// Fælles hjælpere til e2e-tests. Alle tests bruger isolerede profiler under os.tmpdir().
import { _electron, type ElectronApplication, type Page } from "playwright";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const electronPath = require("electron") as unknown as string;
export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const FIX = (name: string): string => path.join(APP_DIR, "tests/fixtures", name);
export const PASSWORD = "folio-test";

export function tmpDir(prefix = "folio-e2e-"): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

export interface Launched { app: ElectronApplication; page: Page; requests: string[]; logs: string[] }

export async function launch(userData: string, args: string[] = [], extraEnv: Record<string, string> = {}): Promise<Launched> {
  const packagedExec = process.env.BJPDF_E2E_EXEC;
  // Ekstra Chromium-flag, fx "--force-device-scale-factor=1.5" for at efterligne Windows-skalering.
  const extra = (process.env.BJPDF_E2E_ARGS ?? "").split(" ").filter(Boolean);
  const app = await _electron.launch({
    executablePath: packagedExec || electronPath,
    args: packagedExec ? [...extra, ...args] : [...extra, APP_DIR, ...args],
    cwd: packagedExec ? path.dirname(packagedExec) : APP_DIR,
    env: { ...process.env, BJPDF_TEST: "1", BJPDF_TEST_FORCE_PROTOCOL: "1", BJPDF_TEST_USER_DATA: userData, BJPDF_TEST_FAKE_CAMERA: "1", ...extraEnv },
  });
  const page = await app.firstWindow();
  const requests: string[] = [];
  const logs: string[] = [];
  page.on("request", (r) => requests.push(r.url()));
  page.on("console", (m) => logs.push(`[${m.type()}] ${m.text()}`));
  page.on("pageerror", (e) => logs.push(`[pageerror] ${e.message}`));
  await page.waitForFunction(() => !!window.__folioTest, null, { timeout: 30_000 });
  return { app, page, requests, logs };
}

export async function waitForDocument(page: Page, name?: string): Promise<void> {
  await page.waitForFunction(
    (n) => {
      const s = window.__folioTest!.getState();
      return s.view === "document" && s.pageCount > 0 && (!n || s.name === n);
    },
    name ?? null,
    { timeout: 30_000 },
  );
}

export async function waitForView(page: Page, view: string): Promise<void> {
  await page.waitForFunction((v) => window.__folioTest!.getState().view === v, view, { timeout: 30_000 });
}

export const state = (page: Page) => page.evaluate(() => window.__folioTest!.getState());

export async function closeApp(l: Launched | null | undefined): Promise<void> {
  if (!l) return;
  try {
    // v1.09: setDirty(false) = testbygningens «luk uden at spørge». Et efterfølgende invoke sikrer, at
    // hovedprocessen har behandlet beskeden, før app.close() (IPC fra siden behandles i rækkefølge).
    await l.page.evaluate(async () => { window.folio?.setDirty(false); await window.folio?.isFullscreen(); }).catch(() => undefined);
    await l.app.close();
  } catch {
    /* allerede lukket */
  }
}

export function sha256File(p: string): string {
  return createHash("sha256").update(readFileSync(p)).digest("hex");
}

// ---- PDF-inspektion i Node med pdf.js (legacy) ----
type PdfJs = typeof import("pdfjs-dist");
let pdfjsPromise: Promise<PdfJs> | null = null;
function pdfjs(): Promise<PdfJs> {
  pdfjsPromise ??= import("pdfjs-dist/legacy/build/pdf.mjs") as unknown as Promise<PdfJs>;
  return pdfjsPromise;
}

export interface AnnotInfo { page: number; subtype: string; rect: number[]; rotate: number }
export interface PageInfo { page: number; view: number[]; rotate: number }

export async function inspectPdf(file: string, password?: string): Promise<{ annots: AnnotInfo[]; pages: PageInfo[] }> {
  const lib = await pdfjs();
  const data = new Uint8Array(readFileSync(file));
  const task = lib.getDocument({ data, password, verbosity: 0 });
  const doc = await task.promise;
  const annots: AnnotInfo[] = [];
  const pages: PageInfo[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    pages.push({ page: i, view: [...p.view], rotate: p.rotate });
    for (const a of await p.getAnnotations()) {
      const anyA = a as { subtype: string; rect: number[]; rotation?: number; rotate?: number };
      annots.push({ page: i, subtype: String(anyA.subtype), rect: [...anyA.rect], rotate: Number(anyA.rotation ?? anyA.rotate ?? 0) });
    }
  }
  await task.destroy();
  return { annots, pages };
}

export async function needsPassword(file: string): Promise<boolean> {
  const lib = await pdfjs();
  const data = new Uint8Array(readFileSync(file));
  try {
    const task = lib.getDocument({ data, verbosity: 0 });
    await task.promise;
    await task.destroy();
    return false;
  } catch (e) {
    return (e as { name?: string }).name === "PasswordException";
  }
}

export const count = (annots: AnnotInfo[], subtype: string) => annots.filter((a) => a.subtype === subtype).length;

/** Testunderskrift: sort streg på gennemsigtig baggrund, tegnet i renderer. */
export async function testSignatureDataUrl(page: Page): Promise<string> {
  return page.evaluate(() => {
    const c = document.createElement("canvas");
    c.width = 300; c.height = 100;
    const g = c.getContext("2d")!;
    g.strokeStyle = "#111"; g.lineWidth = 6;
    g.beginPath(); g.moveTo(20, 70); g.bezierCurveTo(80, 10, 140, 110, 280, 30); g.stroke();
    return c.toDataURL("image/png");
  });
}
