import { describe, it, expect } from "vitest";
import {
  DEFAULT_WINDOW,
  defaultSettings,
  isThemePreference,
  isUiFont,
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
    expect(defaultSettings()).toEqual({
      version: 1, window: { ...DEFAULT_WINDOW }, autoUpdate: false, updateFeedUrl: null, theme: "light", nightReading: false, uiFont: "lars1", uiFontSize: 18,
      uiFontSizeChosen: false,
    });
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
      uiFont: "verdana",
      uiFontSize: 22,
    });
    expect(valid).toEqual({
      version: 1,
      window: { x: 10, y: 20, width: 900, height: 700, maximized: true },
      autoUpdate: true,
      updateFeedUrl: "https://updates.example.com/folio/",
      theme: "dark",
      nightReading: true,
      uiFont: "verdana",
      uiFontSize: 22,
      uiFontSizeChosen: false,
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

describe("uiFont (v1.05)", () => {
  it("standard er lars1", () => {
    expect(defaultSettings().uiFont).toBe("lars1");
  });
  it("sanitizeSettings: gyldig beholdes, ugyldig eller manglende giver lars1", () => {
    for (const font of ["lars1", "segoe", "arial", "verdana"] as const) expect(sanitizeSettings({ uiFont: font }).uiFont).toBe(font);
    expect(sanitizeSettings({ uiFont: "comic-sans" }).uiFont).toBe("lars1");
    expect(sanitizeSettings({ uiFont: "Arial" }).uiFont).toBe("lars1");
    expect(sanitizeSettings({ uiFont: 3 }).uiFont).toBe("lars1");
    expect(sanitizeSettings({ uiFont: null }).uiFont).toBe("lars1");
    expect(sanitizeSettings({ theme: "dark" }).uiFont).toBe("lars1");
    expect(sanitizeSettings(null).uiFont).toBe("lars1");
  });
  it("sanitizeSettingsPatch accepterer gyldig og afviser ugyldig (som theme)", () => {
    expect(sanitizeSettingsPatch({ uiFont: "arial" })).toEqual({ uiFont: "arial" });
    expect(sanitizeSettingsPatch({ uiFont: "segoe", theme: "dark" })).toEqual({ uiFont: "segoe", theme: "dark" });
    expect(sanitizeSettingsPatch({ uiFont: "comic-sans" })).toBeNull();
    expect(sanitizeSettingsPatch({ uiFont: "" })).toBeNull();
    expect(sanitizeSettingsPatch({ uiFont: null })).toBeNull();
    expect(sanitizeSettingsPatch({ theme: "dark", uiFont: "Verdana" })).toBeNull();
  });
  it("mergeSettings anvender uiFont", () => {
    expect(mergeSettings(defaultSettings(), { uiFont: "verdana" }).uiFont).toBe("verdana");
  });
  it("isUiFont", () => {
    expect(isUiFont("lars1")).toBe(true);
    expect(isUiFont("helvetica")).toBe(false);
    expect(isUiFont(undefined)).toBe(false);
  });
});

describe("uiFontSize i px (v1.11)", () => {
  it("standard er 18 px (v1.12); gyldige px bevares, gamle navne oversættes, ukendte falder tilbage", () => {
    expect(defaultSettings().uiFontSize).toBe(18);
    expect(defaultSettings().uiFontSizeChosen).toBe(false);
    for (const px of [14, 16, 18, 22, 24] as const) expect(sanitizeSettings({ uiFontSize: px }).uiFontSize).toBe(px);
    expect(sanitizeSettings({ uiFontSize: "small" }).uiFontSize).toBe(16);
    expect(sanitizeSettings({ uiFontSize: "normal" }).uiFontSize).toBe(18);
    expect(sanitizeSettings({ uiFontSize: "large" }).uiFontSize).toBe(22);
    expect(sanitizeSettings({ uiFontSize: "xlarge" }).uiFontSize).toBe(24);
    expect(sanitizeSettings({ uiFontSize: "huge" }).uiFontSize).toBe(18);
    expect(sanitizeSettings({ uiFontSize: 15 }).uiFontSize).toBe(18);
    expect(sanitizeSettings({ uiFontSize: "constructor" }).uiFontSize).toBe(18);
    expect(sanitizeSettings({ uiFontSize: null }).uiFontSize).toBe(18);
    expect(sanitizeSettings({ theme: "dark" }).uiFontSize).toBe(18);
  });

  it("migrering fra v1.11: 20 uden aktivt valg bliver 18, med uiFontSizeChosen bevares 20", () => {
    const v111 = { version: 1, theme: "light", uiFont: "lars1", uiFontSize: 20 };
    expect(sanitizeSettings(v111).uiFontSize).toBe(18);
    expect(sanitizeSettings(v111).uiFontSizeChosen).toBe(false);
    expect(sanitizeSettings({ ...v111, uiFontSizeChosen: true }).uiFontSize).toBe(20);
    expect(sanitizeSettings({ ...v111, uiFontSizeChosen: true }).uiFontSizeChosen).toBe(true);
    expect(sanitizeSettings({ ...v111, uiFontSizeChosen: "yes" }).uiFontSize).toBe(18);
    expect(sanitizeSettings({ uiFontSize: "normal", uiFontSizeChosen: false }).uiFontSize).toBe(18);
    expect(sanitizeSettings({ uiFontSize: "large" }).uiFontSize).toBe(22);
    expect(sanitizeSettings({ uiFontSize: 24, uiFontSizeChosen: false }).uiFontSize).toBe(24);
    expect(sanitizeSettings(v111).version).toBe(1);
  });

  it("sanitizeSettingsPatch tager kun gyldige px", () => {
    expect(sanitizeSettingsPatch({ uiFontSize: 24 })).toEqual({ uiFontSize: 24 });
    expect(sanitizeSettingsPatch({ uiFontSize: 14, uiFont: "arial" })).toEqual({ uiFontSize: 14, uiFont: "arial" });
    expect(sanitizeSettingsPatch({ uiFontSize: "xlarge" })).toBeNull();
    expect(sanitizeSettingsPatch({ uiFontSize: 13 })).toBeNull();
    expect(sanitizeSettingsPatch({ uiFontSize: "" })).toBeNull();
    expect(sanitizeSettingsPatch({ uiFontSize: null })).toBeNull();
  });

  it("mergeSettings bevarer skrifttypen, når kun størrelsen ændres", () => {
    const next = mergeSettings(defaultSettings(), { uiFontSize: 18 });
    expect(next.uiFont).toBe("lars1");
    expect(next.uiFontSize).toBe(18);
    expect(next.uiFontSizeChosen).toBe(true);
  });

  it("et anvendt valg af 20 px sætter uiFontSizeChosen og migreres ikke væk", () => {
    const chosen = mergeSettings(defaultSettings(), { uiFontSize: 20 });
    expect(chosen.uiFontSize).toBe(20);
    expect(chosen.uiFontSizeChosen).toBe(true);
    expect(mergeSettings(chosen, { theme: "dark" }).uiFontSize).toBe(20);
    expect(sanitizeSettings(JSON.parse(JSON.stringify(chosen))).uiFontSize).toBe(20);
    expect(mergeSettings(defaultSettings(), { theme: "dark" }).uiFontSizeChosen).toBe(false);
  });
});

describe("v1.12: aktivt valg overlever en tur gennem filen", () => {
  it("valgt 20 px bliver 20 efter skriv/læs; uvalgt 20 bliver 18", () => {
    const valgt = sanitizeSettings(JSON.parse(JSON.stringify(mergeSettings(defaultSettings(), { uiFontSize: 20 }))));
    expect(valgt.uiFontSize).toBe(20);
    expect(sanitizeSettings(JSON.parse(JSON.stringify({ ...defaultSettings(), uiFontSize: 20, uiFontSizeChosen: false }))).uiFontSize).toBe(18);
  });
});
