// Renders module HTML to PDF in a hidden, locked-down window.
import { BrowserWindow, session } from "electron";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { HtmlRenderOptions } from "../../modules/contract";

const FOOTER = '<div style="width:100%;text-align:center;font-family:Arial,sans-serif;font-size:8pt;color:#777"><span class="pageNumber"></span> / <span class="totalPages"></span></div>';
let allowed: string | null = null;

const norm = (p: string): string => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
/** Only the one HTML file being rendered may be loaded. */
function isAllowed(url: string): boolean {
  if (url.startsWith("data:")) return true;
  if (!allowed || !url.startsWith("file:")) return false;
  try {
    return norm(fileURLToPath(url)) === allowed;
  } catch {
    return false;
  }
}
let ready = false;

function renderSession(): Electron.Session {
  const ses = session.fromPartition("bjpdf-module-render"); // in memory only
  if (!ready) {
    ready = true;
    ses.setPermissionRequestHandler((_c, _p, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
    ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !isAllowed(d.url) }));
  }
  return ses;
}

export async function renderHtml(htmlPath: string, pdfPath: string, opts: HtmlRenderOptions, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new Error("cancelled");
  const win = new BrowserWindow({
    show: false, width: 900, height: 1200, skipTaskbar: true,
    webPreferences: { session: renderSession(), sandbox: true, javascript: false, contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false },
  });
  const stop = (): void => {
    if (!win.isDestroyed()) win.destroy();
  };
  signal.addEventListener("abort", stop);
  try {
    const url = pathToFileURL(htmlPath).href;
    allowed = norm(htmlPath);
    await win.loadURL(url);
    const m = Math.min(2, Math.max(0, opts.margin ?? 0.7));
    const pdf = await win.webContents.printToPDF({
      pageSize: opts.pageSize === "Letter" ? "Letter" : "A4",
      landscape: opts.landscape === true,
      printBackground: true,
      margins: { top: m, bottom: m, left: m, right: m },
      ...(opts.pageNumbers ? { displayHeaderFooter: true, headerTemplate: "<span></span>", footerTemplate: FOOTER } : {}),
    });
    if (signal.aborted) throw new Error("cancelled");
    await writeFile(pdfPath, pdf);
  } finally {
    signal.removeEventListener("abort", stop);
    allowed = null;
    stop();
  }
}
