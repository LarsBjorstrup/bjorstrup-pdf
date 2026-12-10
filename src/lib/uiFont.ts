import type { UiFont, UiFontSize } from "../shared/api";

export const DEFAULT_UI_FONT: UiFont = "lars1";

/**
 * v1.11 (Lars 9.12.2026 kl. 23.25–23.26): skriftstørrelsen vælges som et heltal i px, og tallet er den
 * faktiske størrelse på brugerfladens tekst, uanset skrifttype. Ingen «Small/Normal/Large».
 * v1.12 (Lars 10.12.2026): standarden er 18 px (før 20 px).
 */
export const UI_FONT_SIZES: readonly UiFontSize[] = [14, 16, 18, 20, 22, 24];
export const DEFAULT_UI_FONT_SIZE: UiFontSize = 18;
/** v1.11's standard. Uden et aktivt valg flyttes den til den nye standard (se migrateUiFontSize). */
export const LEGACY_DEFAULT_UI_FONT_SIZE: UiFontSize = 20;

/** Ældre indstillinger (v1.07–v1.10) gemte et navn. De oversættes én gang til px («normal» = standarden). */
const LEGACY_UI_FONT_SIZE: Readonly<Record<string, UiFontSize>> = { small: 16, normal: 18, large: 22, xlarge: 24 };

export function isUiFontSize(value: unknown): value is UiFontSize {
  return typeof value === "number" && (UI_FONT_SIZES as readonly number[]).includes(value);
}

export function sanitizeUiFontSize(value: unknown): UiFontSize {
  if (isUiFontSize(value)) return value;
  if (typeof value === "string" && Object.hasOwn(LEGACY_UI_FONT_SIZE, value)) return LEGACY_UI_FONT_SIZE[value]!;
  return DEFAULT_UI_FONT_SIZE;
}

/**
 * v1.12: v1.11 gemte altid størrelsen (standard 20). Uden et aktivt valg (chosen) bliver 20 til 18;
 * gamle navne og andre gyldige px bevarer deres værdi.
 */
export function migrateUiFontSize(value: unknown, chosen: boolean): UiFontSize {
  if (isUiFontSize(value)) return !chosen && value === LEGACY_DEFAULT_UI_FONT_SIZE ? DEFAULT_UI_FONT_SIZE : value;
  return sanitizeUiFontSize(value);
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
  root.dataset.uiFontSize = String(size);
  root.style.setProperty("--ui-font", UI_FONT_STACKS[font]);
  // v1.11: det valgte px-tal er tekstens faktiske størrelse (også for Lars 1).
  root.style.setProperty("--ui-font-px", `${size}px`);
}
