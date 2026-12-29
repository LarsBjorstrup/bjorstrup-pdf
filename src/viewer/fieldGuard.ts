// v1.26 (D15): pdf.js' textInputChecker undtager kun input af typen «text» og «number». Derfor rammer
// Backspace, Delete, Ctrl+Z, Ctrl+Y og Ctrl+A i søgefeltet annotationerne, når et værktøj er aktivt.
// pdf.js' copy/cut/paste på document kalder desuden preventDefault i alle tekstfelter. Vagten pakker
// metoderne ind på prototypen, før pdf.js binder dem (samme mønster som installScaleGuard i r10Fix).
import { AnnotationEditorUIManager } from "pdfjs-dist";
import { isForeignTextEntry } from "./textEntry";

type Handler = (this: unknown, e: Event) => unknown;

/** Hændelsens egentlige mål. composedPath, så shadow DOM ikke skjuler feltet. */
const targetOf = (e: Event): unknown => e.composedPath()[0] ?? e.target;

/** Det fokuserede element, også inde i shadow roots. */
function focused(): Element | null {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

/** Ved udklipsholderen afgør fokus. Målet bruges som reserve. En åben dialog (fx licensteksterne) kopierer også selv. */
const clipboardBlocked = (e: Event): boolean => {
  const el = focused();
  if (isForeignTextEntry(el) || isForeignTextEntry(targetOf(e))) return true;
  const anchor = document.getSelection()?.anchorNode;
  const sel = anchor instanceof Element ? anchor : anchor?.parentElement;
  return Boolean(el?.closest('[aria-modal="true"]') ?? sel?.closest('[aria-modal="true"]'));
};

/** Sand: hændelsen tilhører et af appens tekstfelter og må ikke nå pdf.js. */
const GUARDS: Record<string, (e: Event) => boolean> = {
  // Shift slipper altid igennem, så pdf.js' isShiftKeyDown passer (keyup pakkes ikke ind).
  keydown: (e) => (e as KeyboardEvent).key !== "Shift" && isForeignTextEntry(targetOf(e)),
  copy: clipboardBlocked,
  cut: clipboardBlocked,
  paste: clipboardBlocked,
};

let fieldGuardInstalled = false;
/** Erstatter keydown, copy, cut og paste på pdf.js' prototype, før pdf.js binder dem ved oprettelsen af UI manageren. */
export function installFieldGuard(): void {
  if (fieldGuardInstalled) return;
  fieldGuardInstalled = true;
  const proto = AnnotationEditorUIManager.prototype as unknown as Record<string, unknown>;
  for (const [name, blocked] of Object.entries(GUARDS)) {
    const orig = proto[name];
    if (typeof orig !== "function") {
      console.warn(`[fieldGuard] AnnotationEditorUIManager.${name} findes ikke mere; feltvagten for «${name}» er ikke installeret`);
      continue; // pdf.js har ændret sig: hellere ingen vagt end en ødelagt editor
    }
    const fn = orig as Handler;
    proto[name] = function (this: unknown, e: Event): unknown {
      if (blocked(e)) return undefined; // hverken pdf.js' håndtering eller preventDefault: feltet gør selv arbejdet
      return fn.call(this, e);
    };
  }
}
