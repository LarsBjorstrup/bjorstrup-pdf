import { describe, it, expect } from "vitest";
import {
  CHECK_INTERVAL_MS,
  INITIAL_CHECK_DELAY_MS,
  describeUpdateError,
  detectEdition,
  installDirFor,
  updateSupport,
  userDataDirFor,
} from "../../electron/editionCore";

describe("detectEdition", () => {
  it("development / portable / installed", () => {
    expect(detectEdition({ isPackaged: false, env: { PORTABLE_EXECUTABLE_DIR: "D:\\x" } })).toBe("development");
    expect(detectEdition({ isPackaged: true, env: { PORTABLE_EXECUTABLE_DIR: "D:\\x" } })).toBe("portable");
    expect(detectEdition({ isPackaged: true, env: {} })).toBe("installed");
  });

  it("timing constants", () => {
    expect(INITIAL_CHECK_DELAY_MS).toBe(10_000);
    expect(CHECK_INTERVAL_MS).toBe(21_600_000);
  });
});

describe("updateSupport", () => {
  const feed = "https://updates.example.com/folio/";

  it("only installed Windows copies with an https feed can update", () => {
    expect(updateSupport({ edition: "installed", feedUrl: feed, platform: "win32" })).toEqual({ supported: true, feedUrl: feed });
    expect(updateSupport({ edition: "development", feedUrl: feed, platform: "win32" }).supported).toBe(false);
    expect(updateSupport({ edition: "browser", feedUrl: feed, platform: "win32" }).supported).toBe(false);
    expect(updateSupport({ edition: "installed", feedUrl: feed, platform: "linux" }).supported).toBe(false);
  });

  it("explains portable and missing feeds", () => {
    const portable = updateSupport({ edition: "portable", feedUrl: feed, platform: "win32" });
    expect(portable.supported === false && portable.reason.includes("Portable copies cannot self-update")).toBe(true);
    const noFeed = updateSupport({ edition: "installed", feedUrl: null, platform: "win32" });
    expect(noFeed.supported === false && noFeed.reason.includes("No update feed")).toBe(true);
    expect(updateSupport({ edition: "installed", feedUrl: "http://updates.example.com/", platform: "win32" }).supported).toBe(false);
  });
});

describe("installDirFor", () => {
  const input = { execPath: "C:\\Users\\u\\AppData\\Local\\Programs\\Bjorstrup-PDF\\Bjorstrup-PDF.exe", appPath: "/src/app", env: {}, platform: "win32" };

  it("per edition", () => {
    expect(installDirFor("installed", input)).toBe("C:\\Users\\u\\AppData\\Local\\Programs\\Bjorstrup-PDF");
    expect(installDirFor("portable", { ...input, env: { PORTABLE_EXECUTABLE_DIR: "D:\\Tools" } })).toBe("D:\\Tools");
    expect(installDirFor("portable", input)).toBeNull();
    expect(installDirFor("development", input)).toBe("/src/app");
    expect(installDirFor("browser", input)).toBeNull();
  });
});

describe("describeUpdateError", () => {
  it("maps known failures to plain English", () => {
    expect(describeUpdateError(new Error("getaddrinfo ENOTFOUND updates.example.com"))).toMatch(/Could not reach/);
    expect(describeUpdateError(Object.assign(new Error("boom"), { code: "ECONNREFUSED" }))).toMatch(/Could not reach/);
    expect(describeUpdateError(new Error("HttpError: 404 Not Found"))).toMatch(/latest\.yml is missing/);
    expect(describeUpdateError(new Error("sha512 checksum mismatch"))).toMatch(/integrity/);
    expect(describeUpdateError(new Error("New version is not signed by the application owner"))).toMatch(/not signed/);
    expect(describeUpdateError(new Error("EPERM: operation not permitted"))).toMatch(/Windows blocked/);
  });

  it("falls back to the first line", () => {
    expect(describeUpdateError(new Error("weird\nsecond line"))).toBe("Update failed: weird");
    expect(describeUpdateError("plain")).toBe("Update failed: plain");
  });
});

describe("userDataDirFor (B5)", () => {
  const roaming = "C:\\Users\\u\\AppData\\Roaming";

  it("gives the portable edition its own folder (Windows paths on win32)", () => {
    expect(userDataDirFor({ edition: "portable", appDataDir: roaming, displayName: "Bjorstrup-PDF", platform: "win32" })).toBe(
      "C:\\Users\\u\\AppData\\Roaming\\Bjorstrup-PDF Portable",
    );
    expect(userDataDirFor({ edition: "portable", appDataDir: roaming, displayName: "Bjorstrup-PDF TEST", platform: "win32" })).toBe(
      "C:\\Users\\u\\AppData\\Roaming\\Bjorstrup-PDF TEST Portable",
    );
  });

  it("uses posix paths on other platforms", () => {
    expect(userDataDirFor({ edition: "portable", appDataDir: "/home/u/.config", displayName: "Bjorstrup-PDF", platform: "linux" })).toBe(
      "/home/u/.config/Bjorstrup-PDF Portable",
    );
  });

  it("keeps Electron's default for the other editions", () => {
    for (const edition of ["installed", "development", "browser"] as const) {
      expect(userDataDirFor({ edition, appDataDir: roaming, displayName: "Bjorstrup-PDF", platform: "win32" })).toBeNull();
    }
  });

  it("never equals the installed edition's folder (%APPDATA%\\<name>)", () => {
    const portable = userDataDirFor({ edition: "portable", appDataDir: roaming, displayName: "Bjorstrup-PDF", platform: "win32" });
    expect(portable).not.toBe(`${roaming}\\Bjorstrup-PDF`);
  });
});
