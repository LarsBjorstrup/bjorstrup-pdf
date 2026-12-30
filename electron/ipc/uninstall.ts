import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type { Edition, UninstallInfo } from "../../src/shared/api";
import { NSIS_UNINSTALL_GUID, resolveUninstallInfo } from "../uninstallCore";

function queryRegistryUninstallAsync(): Promise<string | null> {
  if (process.platform !== "win32") return Promise.resolve(null);
  const regExe = path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe");
  const key = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${NSIS_UNINSTALL_GUID}`;
  return new Promise((resolve) => {
    execFile(regExe, ["query", key, "/v", "UninstallString"], {
      encoding: "utf8",
      timeout: 3000,
      windowsHide: true,
    }, (err, stdout) => {
      if (err || !stdout) { resolve(null); return; }
      const m = /UninstallString\s+REG_\w+\s+(.+)/i.exec(stdout);
      resolve(m?.[1]?.trim() ?? null);
    });
  });
}

/** Asynkron og memoiseret opslagsfunktion, så reg.exe aldrig blokerer main-processens event-loop. */
export function createUninstallResolver(opts: { edition: Edition; isTest: boolean }) {
  let cachedReg: Promise<string | null> | null = null;
  const getReg = (): Promise<string | null> => {
    if (!cachedReg) {
      const pending = queryRegistryUninstallAsync().then((v) => {
        if (v === null && cachedReg === pending) cachedReg = null;
        return v;
      });
      cachedReg = pending;
    }
    return cachedReg;
  };

  return async (): Promise<UninstallInfo> => {
    const regValue = await getReg();
    return resolveUninstallInfo({
      edition: opts.edition,
      platform: process.platform,
      execPath: process.execPath,
      env: process.env,
      testHooks: opts.isTest,
      fileExists: existsSync,
      lookupRegistryUninstaller: () => regValue,
    });
  };
}
