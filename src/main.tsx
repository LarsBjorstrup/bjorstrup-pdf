import "pdfjs-dist/web/pdf_viewer.css";
import "./styles.css";
import { createRoot } from "react-dom/client";
import App from "./App";
import { getPlatform } from "./platform";
import { getPref, setPref } from "./lib/db";
import { applyTheme, resolveTheme } from "./lib/theme";
import type { ThemePreference } from "./shared/api";

async function readPreferences(): Promise<{ theme: ThemePreference; night: boolean }> {
  try {
    // The settings file is the source of truth; IndexedDB only mirrors it.
    const settings = await getPlatform().getSettings();
    void setPref("theme", settings.theme);
    void setPref("nightReading", settings.nightReading);
    return { theme: settings.theme, night: settings.nightReading };
  } catch {
    return { theme: await getPref<ThemePreference>("theme", "light"), night: await getPref<boolean>("nightReading", false) };
  }
}

async function boot(): Promise<void> {
  const rootEl = document.getElementById("root");
  if (!rootEl) throw new Error("Missing #root element");
  const { theme, night } = await readPreferences();
  const resolved = resolveTheme(theme);
  applyTheme(resolved);
  getPlatform().setTitleBarTheme(resolved);
  createRoot(rootEl).render(<App initialTheme={theme} initialNight={night} />);
}

void boot();
