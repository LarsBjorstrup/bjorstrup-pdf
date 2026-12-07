import "pdfjs-dist/web/pdf_viewer.css";
import "./styles.css";
import { createRoot } from "react-dom/client";
import App from "./App";
import { getPlatform } from "./platform";
import { getPref, setPref } from "./lib/db";
import { applyTheme, resolveTheme } from "./lib/theme";
import { applyUiFont, sanitizeUiFont } from "./lib/uiFont";
import type { ThemePreference, UiFont } from "./shared/api";

async function readPreferences(): Promise<{ theme: ThemePreference; night: boolean; uiFont: UiFont }> {
  try {
    // The settings file is the source of truth; IndexedDB only mirrors it.
    const settings = await getPlatform().getSettings();
    void setPref("theme", settings.theme);
    void setPref("nightReading", settings.nightReading);
    // Ældre indstillingsfiler har ikke feltet: så bruges standarden.
    const uiFont = sanitizeUiFont(settings.uiFont);
    void setPref("uiFont", uiFont);
    return { theme: settings.theme, night: settings.nightReading, uiFont };
  } catch {
    return {
      theme: await getPref<ThemePreference>("theme", "light"),
      night: await getPref<boolean>("nightReading", false),
      uiFont: sanitizeUiFont(await getPref<unknown>("uiFont", "lars1")),
    };
  }
}

async function boot(): Promise<void> {
  const rootEl = document.getElementById("root");
  if (!rootEl) throw new Error("Missing #root element");
  const { theme, night, uiFont } = await readPreferences();
  // Skriften sættes før første render, så brugerfladen ikke skifter skrift synligt.
  applyUiFont(uiFont);
  const resolved = resolveTheme(theme);
  applyTheme(resolved);
  getPlatform().setTitleBarTheme(resolved);
  createRoot(rootEl).render(<App initialTheme={theme} initialNight={night} initialUiFont={uiFont} />);
}

void boot();
