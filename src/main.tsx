import "pdfjs-dist/web/pdf_viewer.css";
import "./styles.css";
// v1.11: nyt redaktionelt design-lag (farver, luft, pille, logo). Lægges oven på styles.css.
import "./design.css";
import { createRoot } from "react-dom/client";
import App from "./App";
import { getPlatform } from "./platform";
import { getPref, setPref } from "./lib/db";
import { applyTheme, resolveTheme } from "./lib/theme";
import { applyUiFont, sanitizeUiFont, sanitizeUiFontSize } from "./lib/uiFont";
import type { ThemePreference, UiFont, UiFontSize } from "./shared/api";

async function readPreferences(): Promise<{ theme: ThemePreference; night: boolean; uiFont: UiFont; uiFontSize: UiFontSize }> {
  try {
    // The settings file is the source of truth; IndexedDB only mirrors it.
    const settings = await getPlatform().getSettings();
    void setPref("theme", settings.theme);
    void setPref("nightReading", settings.nightReading);
    // Ældre indstillingsfiler har ikke feltet: så bruges standarden.
    const uiFont = sanitizeUiFont(settings.uiFont);
    const uiFontSize = sanitizeUiFontSize(settings.uiFontSize);
    void setPref("uiFont", uiFont);
    void setPref("uiFontSize", uiFontSize);
    return { theme: settings.theme, night: settings.nightReading, uiFont, uiFontSize };
  } catch {
    return {
      theme: await getPref<ThemePreference>("theme", "light"),
      night: await getPref<boolean>("nightReading", false),
      uiFont: sanitizeUiFont(await getPref<unknown>("uiFont", "lars1")),
      uiFontSize: sanitizeUiFontSize(await getPref<unknown>("uiFontSize", "normal")),
    };
  }
}

async function boot(): Promise<void> {
  const rootEl = document.getElementById("root");
  if (!rootEl) throw new Error("Missing #root element");
  const { theme, night, uiFont, uiFontSize } = await readPreferences();
  // Skriften sættes før første render, så brugerfladen ikke skifter skrift synligt.
  applyUiFont(uiFont, uiFontSize);
  const resolved = resolveTheme(theme);
  applyTheme(resolved);
  getPlatform().setTitleBarTheme(resolved);
  createRoot(rootEl).render(<App initialTheme={theme} initialNight={night} initialUiFont={uiFont} initialUiFontSize={uiFontSize} />);
}

void boot();
