import { nativeTheme, type BrowserWindow } from "electron";
import type { ThemePreference, TitleBarTheme } from "../../src/shared/api";

// v1.11: titellinjen er 44 px (fast, også ved Extra large), så Windows' knapper flugter med den.
export const TITLE_BAR_HEIGHT = 44;

export const OVERLAY = {
  light: { color: "#F8F7F4", symbolColor: "#1A1A19" },
  dark: { color: "#141413", symbolColor: "#ECEAE4" },
} as const;

export function themeFor(pref: ThemePreference): TitleBarTheme {
  if (pref === "system") return nativeTheme.shouldUseDarkColors ? "dark" : "light";
  return pref;
}

export function overlayFor(theme: TitleBarTheme): { color: string; symbolColor: string; height: number } {
  return { ...OVERLAY[theme], height: TITLE_BAR_HEIGHT };
}

export function applyTitleBarTheme(win: BrowserWindow | null, theme: TitleBarTheme): void {
  if (!win) return;
  try {
    win.setTitleBarOverlay(overlayFor(theme));
  } catch {
    // overlay unsupported on this platform
  }
  win.setBackgroundColor(OVERLAY[theme].color);
}
