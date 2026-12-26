// v1.12: rene hjælpefunktioner til de trækbare skillelinjer (enhedstestet i tests/unit/splitter.test.ts).

export interface SplitLimits {
  /** Mindste åbne bredde (px). */
  readonly min: number;
  /** Største bredde uanset vinduet (px). */
  readonly cap: number;
  /** Højst denne andel af vinduets bredde. */
  readonly ratio: number;
  /** Standardbredde (px). */
  readonly fallback: number;
}

/** open=false: panelet er foldet sammen. width er altid den sidste åbne bredde. */
export interface SplitState {
  open: boolean;
  width: number;
}

/** Miniaturerne i dokumentvisningen (v1.11: 168 px; nyt design: 184 px). v1.24: miniaturerne følger bredden; ned til 60 px (meget små miniaturer) og op til 520 px / halvdelen af vinduet. */
export const SIDEBAR_SPLIT: SplitLimits = { min: 60, cap: 520, ratio: 0.5, fallback: 184 };
/** Listen «Recent» på startsiden. */
export const LIBRARY_SPLIT: SplitLimits = { min: 220, cap: 560, ratio: 0.55, fallback: 360 };
/** Visningen til højre må aldrig blive smallere end dette. */
export const MIN_CONTENT_WIDTH = 320;
export const KEY_STEP = 16;
export const KEY_STEP_LARGE = 64;

/** Holder value mellem min og max; er max mindre end min, vinder min. */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

/** Som clamp, men afrundet til hele px; ugyldige tal giver min. */
export function clampWidth(value: number, min: number, max: number): number {
  return Math.round(clamp(Number.isFinite(value) ? value : min, min, max));
}

/** Største tilladte bredde i det aktuelle vindue (mindst limits.min). */
export function maxWidthFor(windowWidth: number, limits: SplitLimits, reserve: number = MIN_CONTENT_WIDTH): number {
  const ww = Number.isFinite(windowWidth) && windowWidth > 0 ? windowWidth : 0;
  return Math.max(limits.min, Math.floor(Math.min(limits.cap, ww * limits.ratio, ww - reserve)));
}

/** Under denne bredde foldes panelet sammen under træk. */
export function collapseThreshold(min: number): number {
  return min * 0.5;
}

/** Bredde for en markørposition under træk; null = panelet foldes sammen. */
export function widthFromPointer(raw: number, min: number, max: number): number | null {
  if (!Number.isFinite(raw) || raw < collapseThreshold(min)) return null;
  return clampWidth(raw, min, max);
}

/** Tilstand under træk. Sammenfoldet bevarer den sidste åbne bredde. */
export function dragState(raw: number, lastOpenWidth: number, min: number, max: number): SplitState {
  const width = widthFromPointer(raw, min, max);
  return width === null ? { open: false, width: lastOpenWidth } : { open: true, width };
}

/** Genåbning (knap, Ctrl+B, klik på skinnen): sidste åbne bredde inden for grænserne. */
export function reopenWidth(lastOpenWidth: number, min: number, max: number): number {
  return clampWidth(lastOpenWidth, min, max);
}

/** Dobbeltklik og Enter: skift mellem åben og sammenfoldet. */
export function toggleState(state: SplitState, min: number, max: number): SplitState {
  return state.open ? { open: false, width: state.width } : { open: true, width: reopenWidth(state.width, min, max) };
}

/** Tastatur på skillelinjen. null = tasten tilhører ikke skillelinjen (globale genveje virker videre). */
export function keyboardStep(state: SplitState, key: string, shift: boolean, min: number, max: number): SplitState | null {
  const step = shift ? KEY_STEP_LARGE : KEY_STEP;
  switch (key) {
    case "ArrowLeft":
      return state.open ? { open: true, width: clampWidth(state.width - step, min, max) } : state;
    case "ArrowRight":
      return state.open ? { open: true, width: clampWidth(state.width + step, min, max) } : { open: true, width: min };
    case "Home":
      return { open: false, width: state.width };
    case "End":
      return { open: true, width: clampWidth(max, min, max) };
    case "Enter":
      return toggleState(state, min, max);
    case " ":
      return state.open ? state : toggleState(state, min, max);
    default:
      return null;
  }
}

/** Gemt bredde fra prefs: kun endelige tal inden for grænserne, ellers standarden. */
export function sanitizeStoredWidth(value: unknown, limits: SplitLimits): number {
  return typeof value === "number" && Number.isFinite(value) && value >= limits.min && value <= limits.cap ? Math.round(value) : limits.fallback;
}

/** Gemt åben/lukket fra prefs: alt andet end en boolean giver åben. */
export function sanitizeStoredOpen(value: unknown): boolean {
  return typeof value === "boolean" ? value : true;
}
