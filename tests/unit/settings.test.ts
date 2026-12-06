import { describe, it, expect } from "vitest";
import {
  DEFAULT_WINDOW,
  defaultSettings,
  isThemePreference,
  mergeSettings,
  sanitizeFeedUrl,
  sanitizeSettings,
  sanitizeSettingsPatch,
  sanitizeWindowState,
} from "../../electron/settingsCore";
import type { SettingsPatch } from "../../src/shared/api";
import { decodeSettingsBytes, parseSettingsText } from "../../electron/settingsCore";

describe("settingsCore", () => {
  it("defaults: auto-update off, no feed, light theme", () => {
    expect(defaultSettings()).toEqual({ version: 1, window: { ...DEFAULT_WINDOW }, autoUpdate: false, updateFeedUrl: null, theme: "light", nightReading: false });
  });

  it("sanitizeSettings repairs garbage and keeps valid values", () => {
    expect(sanitizeSettings(null)).toEqual(defaultSettings());
    expect(sanitizeSettings({ autoUpdate: "yes", theme: "blue", nightReading: 1, updateFeedUrl: "http://x.com" })).toEqual(defaultSettings());
    const valid = sanitizeSettings({
      version: 7,
      window: { x: 10, y: 20, width: 900, height: 700, maximized: true },
      autoUpdate: true,
      updateFeedUrl: "https://updates.example.com/folio/",
      theme: "dark",
      nightReading: true,
    });
    expect(valid).toEqual({
      version: 1,
      window: { x: 10, y: 20, width: 900, height: 700, maximized: true },
      autoUpdate: true,
      updateFeedUrl: "https://updates.example.com/folio/",
      theme: "dark",
      nightReading: true,
    });
  });

  it("sanitizeFeedUrl accepts only https without credentials", () => {
    expect(sanitizeFeedUrl(" https://example.com/feed ")).toBe("https://example.com/feed");
    expect(sanitizeFeedUrl("http://example.com/feed")).toBeNull();
    expect(sanitizeFeedUrl("https://u:p@example.com/")).toBeNull();
    expect(sanitizeFeedUrl("not a url")).toBeNull();
    expect(sanitizeFeedUrl(42)).toBeNull();
    expect(sanitizeFeedUrl(`https://example.com/${"a".repeat(2100)}`)).toBeNull();
  });

  it("sanitizeWindowState", () => {
    expect(sanitizeWindowState({ x: 10.4, y: 20, width: 100, height: 500 })).toEqual({ x: 10, y: 20, width: 1200, height: 500, maximized: false });
    expect(sanitizeWindowState({ x: 10, width: 800, height: 600, maximized: "yes" })).toEqual({ x: null, y: null, width: 800, height: 600, maximized: false });
    expect(sanitizeWindowState("nope")).toEqual({ ...DEFAULT_WINDOW });
  });

  it("sanitizeSettingsPatch", () => {
    expect(sanitizeSettingsPatch({ theme: "dark", extra: 1 })).toEqual({ theme: "dark" });
    expect(sanitizeSettingsPatch({})).toEqual({});
    expect(sanitizeSettingsPatch({ theme: "blue" })).toBeNull();
    expect(sanitizeSettingsPatch({ autoUpdate: "true" })).toBeNull();
    expect(sanitizeSettingsPatch({ nightReading: true, autoUpdate: false })).toEqual({ nightReading: true, autoUpdate: false });
    expect(sanitizeSettingsPatch({ updateFeedUrl: "" })).toEqual({ updateFeedUrl: null });
    expect(sanitizeSettingsPatch({ updateFeedUrl: null })).toEqual({ updateFeedUrl: null });
    expect(sanitizeSettingsPatch({ updateFeedUrl: "http://x.com" })).toBeNull();
    expect(sanitizeSettingsPatch([])).toBeNull();
  });

  it("mergeSettings applies the patch but never the window", () => {
    const current = sanitizeSettings({ window: { x: 1, y: 2, width: 800, height: 600 } });
    const sneaky = { theme: "dark", window: { x: 0, y: 0, width: 5000, height: 5000 } } as unknown as SettingsPatch;
    const merged = mergeSettings(current, sneaky);
    expect(merged.theme).toBe("dark");
    expect(merged.window).toEqual(current.window);
  });

  it("isThemePreference", () => {
    expect(isThemePreference("system")).toBe(true);
    expect(isThemePreference("sepia")).toBe(false);
  });
});


describe("BOM-rettelse (v1.04)", () => {
  it("læser en indstillingsfil med UTF-8-BOM som uden", () => {
    const json = '{"theme":"dark","nightMode":true}';
    expect(parseSettingsText(`\uFEFF${json}`)).toEqual(JSON.parse(json));
    expect(parseSettingsText(json)).toEqual(JSON.parse(json));
  });
  it("fjerner kun ét BOM i starten og kaster stadig ved ugyldig JSON", () => {
    expect(() => parseSettingsText("\uFEFF\uFEFF{}")).toThrow();
    expect(() => parseSettingsText("\uFEFFikke json")).toThrow();
  });
});

describe("BOM-rettelse: afkodning af indstillingsfilens bytes", () => {
  const json = '{"theme":"dark","nightMode":true}';
  const parse = (bytes: Uint8Array): unknown => parseSettingsText(decodeSettingsBytes(bytes));
  it("læser UTF-8 med og uden BOM", () => {
    const utf8 = new TextEncoder().encode(json);
    expect(parse(utf8)).toEqual(JSON.parse(json));
    expect(parse(Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8]))).toEqual(JSON.parse(json));
  });
  it("læser UTF-16 LE og BE med BOM (Windows PowerShell 5.1)", () => {
    const le = Buffer.from(json, "utf16le");
    expect(parse(Uint8Array.from([0xff, 0xfe, ...le]))).toEqual(JSON.parse(json));
    const be = Buffer.from(le).swap16();
    expect(parse(Uint8Array.from([0xfe, 0xff, ...be]))).toEqual(JSON.parse(json));
  });
});
