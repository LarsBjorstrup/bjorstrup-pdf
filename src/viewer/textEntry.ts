// v1.26 (D15): rent prædikat uden DOM og uden pdfjs-dist, så det kan enhedstestes i node.

/** Inputtyper, hvor tasterne redigerer tekst. range, checkbox, radio, color, file og knapper hører ikke med. */
const TEXT_INPUT_TYPES = new Set(["text", "search", "password", "url", "email", "tel", "number"]);
/** pdf.js' egne redigeringsfelter (fritekst) ligger her og skal opføre sig som hidtil. */
const EDITOR_LAYER = ".annotationEditorLayer";

/** Det, prædikatet læser af et element. Et DOM-element opfylder det. */
export interface FieldLike {
  readonly tagName?: string;
  readonly type?: string;
  readonly isContentEditable?: boolean;
  closest?(selectors: string): unknown;
}

/** Sand, hvis el er et tekstfelt i appen uden for pdf.js' redigeringslag. Et sådant felt skal selv have tastatur og udklipsholder. */
export function isForeignTextEntry(el: unknown): boolean {
  if (typeof el !== "object" || el === null) return false;
  const f = el as FieldLike;
  if (typeof f.tagName !== "string") return false; // window, document, tekstknuder
  if (typeof f.closest === "function" && f.closest(EDITOR_LAYER)) return false;
  switch (f.tagName.toUpperCase()) {
    case "INPUT":
      return TEXT_INPUT_TYPES.has((f.type || "text").toLowerCase());
    case "TEXTAREA":
    case "SELECT":
      return true;
    default:
      return f.isContentEditable === true;
  }
}
