// Pure uninstall discovery & messaging logic (no Electron imports; unit-tested).
import path from "node:path";
import type { Edition, UninstallInfo } from "../src/shared/api";

/** Stabil NSIS-GUID afledt af appId "dk.bjorstrup.pdf" (fastlåst i electron-builder.yml). */
export const NSIS_UNINSTALL_GUID = "775c17e1-9347-568d-a93f-95e4b5067c90";

export interface ResolveUninstallInput {
  edition: Edition;
  platform: string;
  execPath: string;
  env: Readonly<Record<string, string | undefined>>;
  /** Kun true når allowTestHooks(app.isPackaged, process.env) er true (aldrig i pakket produkt). */
  testHooks?: boolean;
  fileExists(filePath: string): boolean;
  lookupRegistryUninstaller?(): string | null;
}

/**
 * Extracts the executable path from a Windows Registry UninstallString, e.g.:
 *   `"C:\Users\Lars\AppData\Local\Programs\Bjorstrup-PDF\Uninstall Bjorstrup-PDF.exe" /currentuser`
 *   or unquoted `C:\Program Files\Bjorstrup-PDF\Uninstall Bjorstrup-PDF.exe /S`
 */
export function parseUninstallExePath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('"')) {
    const end = trimmed.indexOf('"', 1);
    if (end > 1) {
      const candidate = trimmed.slice(1, end).trim();
      return candidate.toLowerCase().endsWith(".exe") ? candidate : null;
    }
    return null;
  }
  const m = /^(.+?\.exe)(?:\s|$)/i.exec(trimmed);
  return m?.[1]?.trim() ?? null;
}

export function resolveUninstallInfo(input: ResolveUninstallInput): UninstallInfo {
  // H1: Testgenvej må KUN virke når allowTestHooks() er true — aldrig i den pakkede produktudgave.
  if (input.testHooks === true) {
    const override = input.env.BJPDF_TEST_UNINSTALL_MODE;
    if (override === "installed") {
      return {
        mode: "installed",
        uninstallerPath: "C:\\Users\\Test\\AppData\\Local\\Programs\\Bjorstrup-PDF\\Uninstall Bjorstrup-PDF.exe",
        executablePath: "C:\\Users\\Test\\AppData\\Local\\Programs\\Bjorstrup-PDF\\Bjorstrup-PDF.exe",
      };
    }
    if (override === "portable") {
      return {
        mode: "portable",
        uninstallerPath: null,
        executablePath: input.env.PORTABLE_EXECUTABLE_FILE || "D:\\Bjorstrup-PDF\\Bjorstrup-PDF-1.0.18-portable.exe",
      };
    }
  }

  if (input.edition === "portable" || input.env.PORTABLE_EXECUTABLE_DIR || input.env.PORTABLE_EXECUTABLE_FILE) {
    const portablePath = input.env.PORTABLE_EXECUTABLE_FILE || input.env.PORTABLE_EXECUTABLE_DIR || input.execPath;
    return {
      mode: "portable",
      uninstallerPath: null,
      executablePath: portablePath || null,
    };
  }

  if (input.edition === "installed" && input.platform === "win32") {
    const dir = path.win32.dirname(input.execPath);
    const localCandidate = path.win32.join(dir, "Uninstall Bjorstrup-PDF.exe");
    if (input.fileExists(localCandidate)) {
      return {
        mode: "installed",
        uninstallerPath: localCandidate,
        executablePath: input.execPath,
      };
    }
    const regRaw = input.lookupRegistryUninstaller?.() ?? null;
    const regExe = parseUninstallExePath(regRaw);
    if (regExe && path.win32.dirname(regExe).toLowerCase() === dir.toLowerCase() && input.fileExists(regExe)) {
      return {
        mode: "installed",
        uninstallerPath: regExe,
        executablePath: input.execPath,
      };
    }
    // Udpakket zip-udgave uden NSIS-installation: behandles som portable (fjernes ved at lukke og slette).
    return {
      mode: "portable",
      uninstallerPath: null,
      executablePath: input.execPath,
    };
  }

  return {
    mode: "portable",
    uninstallerPath: null,
    executablePath: input.execPath || null,
  };
}

export function portableUninstallMessage(executablePath: string | null): string {
  const base =
    "Dette er portable-udgaven af Bjorstrup-PDF, som ikke er installeret i Windows. Du fjerner programmet ved at lukke det og slette .exe-filen.";
  return executablePath ? `${base}\n\nFilsti: ${executablePath}` : base;
}
