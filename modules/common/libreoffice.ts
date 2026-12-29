// Shared driver for the private LibreOffice engine. Bundled into every module that uses the engine.
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ModuleHost } from "../contract";
import { fail } from "./fail";

const SCRIPTING = "/org.openoffice.Office.Common/Security/Scripting";
const MISC = "/org.openoffice.Office.Common/Misc";
const INET = "/org.openoffice.Inet/Settings";
const UPDATE_JOB = "/org.openoffice.Office.Jobs/Jobs/org.openoffice.Office.Jobs:Job['UpdateCheck']/Arguments";

/** Locked-down settings written into a fresh profile for every conversion. */
export const HARDENING: Array<[string, string, string]> = [
  [SCRIPTING, "MacroSecurityLevel", "3"],
  [SCRIPTING, "DisableMacrosExecution", "true"],
  [SCRIPTING, "BlockUntrustedRefererLinks", "true"],
  // sw/inc/linkenum.hxx: 0 = never, 1 = on request, 2 = always.
  ["/org.openoffice.Office.Writer/Content/Update", "Link", "0"],
  // Calc uses another order: 1 = never.
  ["/org.openoffice.Office.Calc/Content/Update", "Link", "1"],
  [MISC, "CrashReport", "false"],
  [MISC, "ShowTipOfTheDay", "false"],
  [MISC, "UseOpenCL", "false"],
  ["/org.openoffice.Office.Common/Save/Document", "LoadPrinter", "false"],
  ["/org.openoffice.Office.Recovery/AutoSave", "Enabled", "false"],
  ["/org.openoffice.Office.Update/Update", "Enabled", "false"],
  [UPDATE_JOB, "AutoCheckEnabled", "false"],
  [UPDATE_JOB, "AutoDownloadEnabled", "false"],
  // Second barrier: all web traffic goes to a closed local port (2 = manual proxy).
  [INET, "ooInetProxyType", "2"],
  [INET, "ooInetHTTPProxyName", "127.0.0.1"],
  [INET, "ooInetHTTPProxyPort", "9"],
  [INET, "ooInetHTTPSProxyName", "127.0.0.1"],
  [INET, "ooInetHTTPSProxyPort", "9"],
  [INET, "ooInetNoProxy", ""],
];

export function profileXml(settings = HARDENING): string {
  const items = settings.map(([p, n, v]) => `<item oor:path="${p}"><prop oor:name="${n}" oor:op="fuse"><value>${v}</value></prop></item>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">\n${items.join("\n")}\n</oor:items>\n`;
}

/** The launcher (not soffice.bin) handles the restart LibreOffice needs when it creates a profile. */
export function findSoffice(engineDir: string | null, platform: string = process.platform): string | null {
  if (!engineDir) return null;
  const name = platform === "win32" ? "soffice.com" : "soffice";
  for (const root of [engineDir, path.join(engineDir, "LibreOffice")]) {
    const exe = path.join(root, "program", name);
    if (existsSync(exe)) return exe;
  }
  return null;
}

export function sofficeArgs(profileDir: string, outDir: string, input: string, infilter?: string): string[] {
  return [
    `-env:UserInstallation=${pathToFileURL(profileDir).href}`,
    "--headless", "--invisible", "--nologo", "--nodefault", "--norestore", "--nolockcheck",
    ...(infilter ? [`--infilter=${infilter}`] : []),
    "--convert-to", "pdf", "--outdir", outDir, input,
  ];
}

/** Environment variables that could point the private engine at another installation. */
export const FOREIGN_ENV = ["URE_BOOTSTRAP", "UNO_PATH", "URE_MORE_TYPES", "URE_MORE_SERVICES", "PYTHONHOME", "PYTHONPATH", "OOO_CWD", "OOO_EXIT_POST_STARTUP", "LD_LIBRARY_PATH", "LD_PRELOAD", "SAL_*", "UserInstallation", "all_proxy", "ALL_PROXY"];

/** Converts a private copy inside workDir. pdfPath is null when LibreOffice produced nothing; crashed tells an engine failure from an unreadable file. */
export async function libreOfficeToPdf(host: ModuleHost, o: { engineDir: string | null; workDir: string; input: string; infilter?: string }): Promise<{ pdfPath: string | null; crashed: boolean }> {
  const exe = findSoffice(o.engineDir);
  if (!exe) fail("engine", "The converter for this format is missing or damaged. Run the Bjorstrup-PDF setup again to repair it.");
  const profile = path.join(o.workDir, "profile");
  const out = path.join(o.workDir, "out");
  const tmp = path.join(o.workDir, "tmp");
  await mkdir(path.join(profile, "user"), { recursive: true });
  await mkdir(out, { recursive: true });
  await mkdir(tmp, { recursive: true });
  await writeFile(path.join(profile, "user", "registrymodifications.xcu"), profileXml());
  const env: Record<string, string> = { TEMP: tmp, TMP: tmp, TMPDIR: tmp, SAL_DISABLE_OPENCL: "1", http_proxy: "http://127.0.0.1:9", https_proxy: "http://127.0.0.1:9", no_proxy: "" };
  const pdf = path.join(out, `${path.basename(o.input, path.extname(o.input))}.pdf`);
  // Exit code 81 asks for a restart after first-time setup; the launcher normally handles it itself.
  let crashed = true;
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await host.run(exe, sofficeArgs(profile, out, o.input, o.infilter), { env, dropEnv: FOREIGN_ENV, cwd: o.workDir }).catch(() => null);
    if (existsSync(pdf)) return { pdfPath: pdf, crashed: false };
    // LibreOffice reports an unreadable file on stderr, normally with exit code 0.
    crashed = !r || (r.exitCode !== 0 && !/could not be loaded|no export filter/i.test(r.output));
    if (r?.exitCode !== 81) break;
  }
  return { pdfPath: null, crashed };
}
