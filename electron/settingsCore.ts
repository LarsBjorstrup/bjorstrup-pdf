// Pure settings schema logic (no electron imports; unit-tested).
import type { Settings, SettingsPatch, ThemePreference, UiFont, UiFontSize, WindowState } from "../src/shared/api";

export const DEFAULT_WINDOW: Readonly<WindowState> = { x: null, y: null, width: 1200, height: 800, maximized: false };

const THEMES: readonly ThemePreference[] = ["light", "dark", "system"];
const UI_FONTS: readonly UiFont[] = ["lars1", "segoe", "arial", "verdana"];
const UI_FONT_SIZES: readonly UiFontSize[] = [14, 16, 18, 20, 22, 24];
/** v1.11: ældre navne (v1.07–v1.10) oversættes til px ved indlæsning. v1.12: «normal» = den nye standard 18. */
const LEGACY_UI_FONT_SIZE: Readonly<Record<string, UiFontSize>> = { small: 16, normal: 18, large: 22, xlarge: 24 };
export const DEFAULT_UI_FONT: UiFont = "lars1";
/** v1.12 (Lars 10.12.2026): standard 18 px (v1.11: 20 px). */
export const DEFAULT_UI_FONT_SIZE: UiFontSize = 18;
/** v1.11's standard, som v1.11 altid skrev i filen. */
const LEGACY_DEFAULT_UI_FONT_SIZE: UiFontSize = 20;

export function defaultSettings(): Settings {
  return {
    version: 1,
    window: { ...DEFAULT_WINDOW },
    autoUpdate: false,
    updateFeedUrl: null,
    theme: "light",
    nightReading: false,
    uiFont: DEFAULT_UI_FONT,
    uiFontSize: DEFAULT_UI_FONT_SIZE,
    uiFontSizeChosen: false,
  };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === "string" && (THEMES as readonly string[]).includes(value);
}

export function isUiFont(value: unknown): value is UiFont {
  return typeof value === "string" && (UI_FONTS as readonly string[]).includes(value);
}

export function isUiFontSize(value: unknown): value is UiFontSize {
  return typeof value === "number" && (UI_FONT_SIZES as readonly number[]).includes(value);
}

function legacyUiFontSize(value: unknown): UiFontSize | null {
  return typeof value === "string" && Object.hasOwn(LEGACY_UI_FONT_SIZE, value) ? LEGACY_UI_FONT_SIZE[value]! : null;
}

/**
 * v1.12: v1.11 skrev altid uiFontSize (standard 20) i filen. Uden et aktivt valg (uiFontSizeChosen)
 * bliver 20 og det gamle navn «normal» til den nye standard 18 px; andre værdier bevares.
 */
export function migrateUiFontSize(value: unknown, chosen: boolean): UiFontSize {
  if (isUiFontSize(value)) return !chosen && value === LEGACY_DEFAULT_UI_FONT_SIZE ? DEFAULT_UI_FONT_SIZE : value;
  return legacyUiFontSize(value) ?? DEFAULT_UI_FONT_SIZE;
}

/** Only https feeds without embedded credentials are accepted. */
export function sanitizeFeedUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || !url.hostname) return null;
  return url.href;
}

function finiteInt(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  return rounded < min || rounded > max ? null : rounded;
}

export function sanitizeWindowState(value: unknown): WindowState {
  if (!isRecord(value)) return { ...DEFAULT_WINDOW };
  const width = finiteInt(value.width, 320, 16384) ?? DEFAULT_WINDOW.width;
  const height = finiteInt(value.height, 240, 16384) ?? DEFAULT_WINDOW.height;
  const x = finiteInt(value.x, -100_000, 100_000);
  const y = finiteInt(value.y, -100_000, 100_000);
  const positioned = x !== null && y !== null;
  return { x: positioned ? x : null, y: positioned ? y : null, width, height, maximized: value.maximized === true };
}

/** Accepts anything (e.g. a parsed JSON file) and returns a complete, valid Settings object. */
export function sanitizeSettings(raw: unknown): Settings {
  const base = defaultSettings();
  if (!isRecord(raw)) return base;
  return {
    version: 1,
    window: sanitizeWindowState(raw.window),
    autoUpdate: typeof raw.autoUpdate === "boolean" ? raw.autoUpdate : base.autoUpdate,
    updateFeedUrl: sanitizeFeedUrl(raw.updateFeedUrl),
    theme: isThemePreference(raw.theme) ? raw.theme : base.theme,
    nightReading: typeof raw.nightReading === "boolean" ? raw.nightReading : base.nightReading,
    uiFont: isUiFont(raw.uiFont) ? raw.uiFont : base.uiFont,
    uiFontSize: migrateUiFontSize(raw.uiFontSize, raw.uiFontSizeChosen === true),
    uiFontSizeChosen: raw.uiFontSizeChosen === true,
  };
}

/**
 * Validates a renderer-supplied patch. Unknown keys are ignored; an invalid value for a
 * known key rejects the whole patch (returns null). Empty string / null clears the feed.
 */
export function sanitizeSettingsPatch(raw: unknown): SettingsPatch | null {
  if (!isRecord(raw)) return null;
  const patch: SettingsPatch = {};
  if ("autoUpdate" in raw) {
    if (typeof raw.autoUpdate !== "boolean") return null;
    patch.autoUpdate = raw.autoUpdate;
  }
  if ("nightReading" in raw) {
    if (typeof raw.nightReading !== "boolean") return null;
    patch.nightReading = raw.nightReading;
  }
  if ("theme" in raw) {
    if (!isThemePreference(raw.theme)) return null;
    patch.theme = raw.theme;
  }
  if ("uiFont" in raw) {
    if (!isUiFont(raw.uiFont)) return null;
    patch.uiFont = raw.uiFont;
  }
  if ("uiFontSize" in raw) {
    if (!isUiFontSize(raw.uiFontSize)) return null;
    patch.uiFontSize = raw.uiFontSize;
  }
  if ("updateFeedUrl" in raw) {
    if (raw.updateFeedUrl === null || raw.updateFeedUrl === "") {
      patch.updateFeedUrl = null;
    } else {
      const url = sanitizeFeedUrl(raw.updateFeedUrl);
      if (!url) return null;
      patch.updateFeedUrl = url;
    }
  }
  return patch;
}

export function mergeSettings(current: Settings, patch: SettingsPatch): Settings {
  // v1.12: et anvendt størrelsesvalg markeres, så det aldrig migreres væk.
  const chosen = patch.uiFontSize !== undefined ? { uiFontSizeChosen: true } : {};
  return sanitizeSettings({ ...current, ...patch, ...chosen, window: current.window });
}

/**
 * BOM-rettelse (v1.04): læser indholdet af indstillingsfilen. Et UTF-8-BOM (U+FEFF) i starten,
 * fx fra Notesblok eller PowerShell, fjernes før JSON-parsning, så filen ikke ignoreres.
 */
export function parseSettingsText(text: string): unknown {
  return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
}

/**
 * BOM-rettelse (v1.04): afkoder indstillingsfilens bytes efter et eventuelt BOM.
 * EF BB BF = UTF-8 (Notesblok), FF FE = UTF-16 LE og FE FF = UTF-16 BE (fx Windows PowerShell 5.1 med «>»).
 * Uden BOM læses filen som UTF-8 som hidtil.
 */
export function decodeSettingsBytes(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  return new TextDecoder("utf-8").decode(bytes);
}
