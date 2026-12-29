// v1.18: Enhedstests for afinstallation inde fra appen + NSIS in-place upgrade konfiguration.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseUninstallExePath, portableUninstallMessage, resolveUninstallInfo } from "../../electron/uninstallCore";

describe("uninstallCore (v1.18)", () => {
  it("parser citerede og uciterede UninstallString-stier fra Windows Registry", () => {
    expect(
      parseUninstallExePath('"C:\\Users\\Lars\\AppData\\Local\\Programs\\Bjorstrup-PDF\\Uninstall Bjorstrup-PDF.exe" /currentuser'),
    ).toBe("C:\\Users\\Lars\\AppData\\Local\\Programs\\Bjorstrup-PDF\\Uninstall Bjorstrup-PDF.exe");
    expect(parseUninstallExePath("C:\\Apps\\Uninstall Bjorstrup-PDF.exe /S")).toBe("C:\\Apps\\Uninstall Bjorstrup-PDF.exe");
    expect(parseUninstallExePath("msiexec /x {1234}")).toBeNull();
    expect(parseUninstallExePath("")).toBeNull();
  });

  it("finder lokal Uninstall Bjorstrup-PDF.exe ved siden af den installerede exe", () => {
    const expected = "C:\\Users\\Lars\\AppData\\Local\\Programs\\Bjorstrup-PDF\\Uninstall Bjorstrup-PDF.exe";
    const info = resolveUninstallInfo({
      edition: "installed",
      platform: "win32",
      execPath: "C:\\Users\\Lars\\AppData\\Local\\Programs\\Bjorstrup-PDF\\Bjorstrup-PDF.exe",
      env: {},
      fileExists: (p) => p === expected,
    });
    expect(info.mode).toBe("installed");
    expect(info.uninstallerPath).toBe(expected);
  });

  it("falder tilbage til Windows Registry når lokal uninstaller ikke ligger ved siden af exe", () => {
    const regPath = "C:\\Program Files\\Bjorstrup-PDF\\Uninstall Custom.exe";
    const info = resolveUninstallInfo({
      edition: "installed",
      platform: "win32",
      execPath: "C:\\Program Files\\Bjorstrup-PDF\\Bjorstrup-PDF.exe",
      env: {},
      fileExists: (p) => p === regPath,
      lookupRegistryUninstaller: () => `"${regPath}" /currentuser`,
    });
    expect(info.mode).toBe("installed");
    expect(info.uninstallerPath).toBe(regPath);
  });

  it("genkender portable-udgaven og returnerer præcis filsti + dansk hjælpetekst", () => {
    const info = resolveUninstallInfo({
      edition: "portable",
      platform: "win32",
      execPath: "C:\\Temp\\extracted\\Bjorstrup-PDF.exe",
      env: {
        PORTABLE_EXECUTABLE_DIR: "D:\\GoogleDrev\\EXE",
        PORTABLE_EXECUTABLE_FILE: "D:\\GoogleDrev\\EXE\\Bjorstrup-PDF-1.0.18-portable.exe",
      },
      fileExists: () => false,
    });
    expect(info.mode).toBe("portable");
    expect(info.uninstallerPath).toBeNull();
    expect(info.executablePath).toBe("D:\\GoogleDrev\\EXE\\Bjorstrup-PDF-1.0.18-portable.exe");
    const msg = portableUninstallMessage(info.executablePath);
    expect(msg).toContain("portable-udgaven");
    expect(msg).toContain("Bjorstrup-PDF-1.0.18-portable.exe");
  });

  it("behandler udpakket zip-udgave uden NSIS-uninstaller som portable", () => {
    const info = resolveUninstallInfo({
      edition: "installed",
      platform: "win32",
      execPath: "D:\\Bjorstrup-PDF-win\\Bjorstrup-PDF.exe",
      env: {},
      fileExists: () => false,
      lookupRegistryUninstaller: () => null,
    });
    expect(info.mode).toBe("portable");
    expect(info.executablePath).toBe("D:\\Bjorstrup-PDF-win\\Bjorstrup-PDF.exe");
  });

  it("H1: ignorerer BJPDF_TEST_UNINSTALL_MODE når testHooks er false (pakket produktudgave)", () => {
    const info = resolveUninstallInfo({
      edition: "portable",
      platform: "win32",
      execPath: "D:\\Bjorstrup-PDF.exe",
      env: { BJPDF_TEST: "1", BJPDF_TEST_UNINSTALL_MODE: "installed" },
      testHooks: false,
      fileExists: () => false,
    });
    expect(info.mode).toBe("portable");
    expect(info.uninstallerPath).toBeNull();
  });

  it("electron-builder.yml er konfigureret til ren in-place NSIS-opdatering uden versions-dubletter", () => {
    const yml = readFileSync(path.resolve("electron-builder.yml"), "utf8");
    expect(yml).toContain("appId: dk.bjorstrup.pdf");
    expect(yml).toContain("guid: 775c17e1-9347-568d-a93f-95e4b5067c90");
    expect(yml).toContain("uninstallDisplayName: Bjorstrup-PDF");
    expect(yml).toContain("deleteAppDataOnUninstall: false");
    expect(yml).toContain("oneClick: false"); // assisted installer with a page for format modules
    expect(yml).toContain("perMachine: false");
  });
});
