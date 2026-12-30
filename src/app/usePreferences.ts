import { useEffect, useState } from "react";
import { useStableCallback } from "../hooks/useStableCallback";
import { setPref } from "../lib/db";
import { applyTheme, resolveTheme, useSystemDark } from "../lib/theme";
import { applyUiFont, sanitizeUiFontSize } from "../lib/uiFont";
import type { Platform } from "../platform";
import type { Settings, ThemePreference, UiFont, UiFontSize } from "../shared/api";
import type { ViewerController } from "../viewer/ViewerController";

interface PreferencesInput {
  platform: Platform;
  controller: ViewerController | null;
  notify: (message: string, kind: "info" | "success" | "error") => void;
  initialTheme: ThemePreference;
  initialNight: boolean;
  initialUiFont: UiFont;
  initialUiFontSize: UiFontSize;
}

export function usePreferences({
  platform, controller, notify, initialTheme, initialNight, initialUiFont, initialUiFontSize,
}: PreferencesInput) {
  const [themePref, setThemePref] = useState<ThemePreference>(initialTheme);
  const [night, setNight] = useState(initialNight);
  const [uiFont, setUiFont] = useState<UiFont>(initialUiFont);
  const [uiFontSize, setUiFontSize] = useState<UiFontSize>(initialUiFontSize);
  const systemDark = useSystemDark();
  const theme = resolveTheme(themePref, systemDark);

  useEffect(() => controller?.setNightReading(night), [controller, night]);
  useEffect(() => applyUiFont(uiFont, uiFontSize), [uiFont, uiFontSize]);
  useEffect(() => {
    applyTheme(theme);
    platform.setTitleBarTheme(theme);
  }, [platform, theme]);

  const persistSetting = useStableCallback(async (patch: Partial<Settings>, errMsg: string) => {
    try {
      await platform.setSettings(patch);
    } catch {
      notify(errMsg, "error");
    }
  });

  const changeTheme = useStableCallback(async (next: ThemePreference) => {
    setThemePref(next);
    void setPref("theme", next);
    await persistSetting({ theme: next }, "The theme preference could not be saved.");
  });

  const changeNight = useStableCallback(async (enabled: boolean) => {
    setNight(enabled);
    void setPref("nightReading", enabled);
    await persistSetting({ nightReading: enabled }, "The night reading preference could not be saved.");
  });

  const changeUiFont = useStableCallback(async (next: UiFont) => {
    setUiFont(next);
    void setPref("uiFont", next);
    await persistSetting({ uiFont: next }, "The interface font preference could not be saved.");
  });

  const changeUiFontSize = useStableCallback(async (requested: UiFontSize) => {
    // v1.11: kun gyldige px-tal (14–24); alt andet giver standarden (v1.12: 18 px).
    const next = sanitizeUiFontSize(requested);
    setUiFontSize(next);
    void setPref("uiFontSize", next);
    // v1.12: et aktivt valg migreres aldrig væk (heller ikke 20 px).
    void setPref("uiFontSizeChosen", true);
    await persistSetting({ uiFontSize: next }, "The interface font size preference could not be saved.");
  });

  return { themePref, theme, night, uiFont, uiFontSize, changeTheme, changeNight, changeUiFont, changeUiFontSize };
}
