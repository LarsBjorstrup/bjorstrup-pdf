import type { UiFont, UiFontSize } from "../shared/api";

export const DEFAULT_UI_FONT: UiFont = "lars1";

/**
 * Lars 1 har lavere kapitælhøjde end Segoe UI og Arial (0,58 mod ca. 0,70 ved samme punktstørrelse),
 * så den ser mindre ud. Korrektion: 20 % (midt i 15–25 %), så kapitælerne matcher en almindelig systemskrift.
 * Gælder kun Lars 1; de øvrige skrifttyper beholder skala 1.
 */
export const LARS1_UI_FONT_SCALE = 1.2;

export function uiFontScale(font: UiFont): number {
  return font === "lars1" ? LARS1_UI_FONT_SCALE : 1;
}


/** Brugervalgt størrelse for normalskriften (v1.07). Normal er standard. */
export const DEFAULT_UI_FONT_SIZE: UiFontSize = "normal";

export const UI_FONT_SIZE_LABELS: Readonly<Record<UiFontSize, string>> = {
  small: "Small",
  normal: "Normal",
  large: "Large",
  xlarge: "Extra large",
};

/** Faktor ift. Normal. Lille 15 % mindre, stor 20 % større, ekstra stor 40 % større. */
export const UI_FONT_SIZE_SCALE: Readonly<Record<UiFontSize, number>> = {
  small: 0.85,
  normal: 1,
  large: 1.2,
  xlarge: 1.4,
};

export const UI_FONT_SIZE_IDS = Object.keys(UI_FONT_SIZE_LABELS) as UiFontSize[];

export function isUiFontSize(value: unknown): value is UiFontSize {
  return typeof value === "string" && (UI_FONT_SIZE_IDS as readonly string[]).includes(value);
}

export function sanitizeUiFontSize(value: unknown): UiFontSize {
  return isUiFontSize(value) ? value : DEFAULT_UI_FONT_SIZE;
}

export function uiFontSizeScale(size: UiFontSize): number {
  return UI_FONT_SIZE_SCALE[size];
}


/** Etiketter i dialogen "Interface font" (rækkefølgen her er rækkefølgen i dialogen). */
export const UI_FONT_LABELS: Readonly<Record<UiFont, string>> = {
  lars1: "Lars 1",
  segoe: "Segoe UI",
  arial: "Arial",
  verdana: "Verdana",
};

/**
 * Skriftstakke. Hver falder tilbage til systemets skrift, hvis den valgte ikke findes.
 * Standarden (lars1) står også som --ui-font i styles.css, så der ikke blinker noget før første render.
 */
export const UI_FONT_STACKS: Readonly<Record<UiFont, string>> = {
  lars1: '"Lars 1", "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif',
  segoe: '"Segoe UI Variable Text", "Segoe UI Variable", "Segoe UI", system-ui, -apple-system, sans-serif',
  arial: 'Arial, "Helvetica Neue", Helvetica, system-ui, sans-serif',
  verdana: "Verdana, Geneva, system-ui, sans-serif",
};

export const UI_FONT_IDS = Object.keys(UI_FONT_LABELS) as UiFont[];

export function isUiFont(value: unknown): value is UiFont {
  return typeof value === "string" && (UI_FONT_IDS as readonly string[]).includes(value);
}

/** Ukendt eller manglende værdi giver standarden. */
export function sanitizeUiFont(value: unknown): UiFont {
  return isUiFont(value) ? value : DEFAULT_UI_FONT;
}

/** Sætter skrift og størrelse på <html> før første render og ved ændring. */
export function applyUiFont(font: UiFont, size: UiFontSize = DEFAULT_UI_FONT_SIZE): void {
  const root = document.documentElement;
  root.dataset.uiFont = font;
  root.dataset.uiFontSize = size;
  root.style.setProperty("--ui-font", UI_FONT_STACKS[font]);
  root.style.setProperty("--ui-font-scale", String(uiFontScale(font)));
  root.style.setProperty("--ui-font-size-scale", String(uiFontSizeScale(size)));
}
