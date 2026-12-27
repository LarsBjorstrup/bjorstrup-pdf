import "pdfjs-dist/web/pdf_viewer.css";
import "./styles.css";
// v1.11: redaktionelt design-lag (farver, luft, pille, logo); v1.12: moderniseret. Lægges oven på styles.css.
import "./design.css";
import { createRoot } from "react-dom/client";
import App from "./App";
import { getPlatform } from "./platform";
import { getPref, setPref } from "./lib/db";
import { hydratePens } from "./pen/penSettings";
import { LIBRARY_SPLIT, SIDEBAR_SPLIT, sanitizeStoredOpen, sanitizeStoredWidth } from "./lib/splitter";
import { applyTheme, resolveTheme } from "./lib/theme";
import { DEFAULT_UI_FONT_SIZE, applyUiFont, migrateUiFontSize, sanitizeUiFont, sanitizeUiFontSize } from "./lib/uiFont";
import type { ThemePreference, UiFont, UiFontSize } from "./shared/api";

interface Preferences {
  theme: ThemePreference;
  night: boolean;
  uiFont: UiFont;
  uiFontSize: UiFontSize;
}

interface Layout {
  sidebarWidth: number;
  libraryListWidth: number;
  libraryListOpen: boolean;
}

async function readPreferences(): Promise<Preferences> {
  try {
    // The settings file is the source of truth; IndexedDB only mirrors it.
    const settings = await getPlatform().getSettings();
    void setPref("theme", settings.theme);
    void setPref("nightReading", settings.nightReading);
    // Ældre indstillingsfiler har ikke feltet: så bruges standarden.
    const uiFont = sanitizeUiFont(settings.uiFont);
    // v1.12: filen er allerede migreret i settingsCore (20 uden aktivt valg → 18).
    const uiFontSize = sanitizeUiFontSize(settings.uiFontSize);
    void setPref("uiFont", uiFont);
    void setPref("uiFontSize", uiFontSize);
    void setPref("uiFontSizeChosen", settings.uiFontSizeChosen === true);
    return { theme: settings.theme, night: settings.nightReading, uiFont, uiFontSize };
  } catch {
    const chosen = (await getPref<unknown>("uiFontSizeChosen", false)) === true;
    return {
      theme: await getPref<ThemePreference>("theme", "light"),
      night: await getPref<boolean>("nightReading", false),
      uiFont: sanitizeUiFont(await getPref<unknown>("uiFont", "lars1")),
      uiFontSize: migrateUiFontSize(await getPref<unknown>("uiFontSize", DEFAULT_UI_FONT_SIZE), chosen),
    };
  }
}

/** v1.12: skillelinjernes bredder læses før første render, så layoutet ikke hopper. */
async function readLayout(): Promise<Layout> {
  try {
    return await readLayoutPrefs();
  } catch {
    // Opus-review v1.12: en IndexedDB-fejl må aldrig give et hvidt vindue; så bruges standardbredderne.
    return { sidebarWidth: sanitizeStoredWidth(null, SIDEBAR_SPLIT), libraryListWidth: sanitizeStoredWidth(null, LIBRARY_SPLIT), libraryListOpen: true };
  }
}

async function readLayoutPrefs(): Promise<Layout> {
  const [sidebarWidth, libraryListWidth, libraryListOpen] = await Promise.all([
    getPref<unknown>("sidebarWidth", null),
    getPref<unknown>("libraryListWidth", null),
    getPref<unknown>("libraryListOpen", true),
  ]);
  return {
    sidebarWidth: sanitizeStoredWidth(sidebarWidth, SIDEBAR_SPLIT),
    libraryListWidth: sanitizeStoredWidth(libraryListWidth, LIBRARY_SPLIT),
    libraryListOpen: sanitizeStoredOpen(libraryListOpen),
  };
}

async function boot(): Promise<void> {
  const rootEl = document.getElementById("root");
  if (!rootEl) throw new Error("Missing #root element");
  const [{ theme, night, uiFont, uiFontSize }, layout] = await Promise.all([readPreferences(), readLayout(), hydratePens().catch(() => undefined)]);
  // Skriften sættes før første render, så brugerfladen ikke skifter skrift synligt.
  applyUiFont(uiFont, uiFontSize);
  const resolved = resolveTheme(theme);
  applyTheme(resolved);
  getPlatform().setTitleBarTheme(resolved);
  createRoot(rootEl).render(
    <App initialTheme={theme} initialNight={night} initialUiFont={uiFont} initialUiFontSize={uiFontSize}
      initialSidebarWidth={layout.sidebarWidth} initialLibraryListWidth={layout.libraryListWidth} initialLibraryListOpen={layout.libraryListOpen} />,
  );
}

void boot();
