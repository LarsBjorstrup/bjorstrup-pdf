// Ø7 (v1.08, Lars 7.12.2026 18.19): hold mellemrum nede i dokumentvisningen = flyt (panorering).
// Markøren bliver til flyttesymbolet (CSS cursor: move), og træk med musen flytter dokumentet vandret og lodret.
// Ikke i tekstfelter, søgefelt, dialoger eller under tekstredigering i dokumentet: dér skriver mellemrum et mellemrum.

/** Hvor tastetrykket kommer fra, beskrevet uden DOM, så beslutningen kan enhedstestes. */
export interface SpaceKeyContext {
  key: string;
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  isComposing: boolean;
  docOpen: boolean;
  /** Fokus eller mål er et tekstfelt, en select eller contentEditable (fx pdf.js' fritekst under redigering). */
  textEntry: boolean;
  /** En modal dialog er åben, eller målet ligger i en dialog. */
  inDialog: boolean;
  /** Fokus er i dokumentvisningen (eller på body, dvs. intet bestemt element) og ikke på en knap, et link el.lign. */
  inViewer: boolean;
}

export const SPACE_PAN_CLASS = "space-pan";

export function isSpaceKey(e: { key: string; code: string }): boolean {
  return e.code === "Space" || e.key === " " || e.key === "Spacebar";
}

/** Skal mellemrum starte flyttetilstand? */
export function spacePanAllowed(c: SpaceKeyContext): boolean {
  if (!isSpaceKey(c)) return false;
  if (!c.docOpen || c.isComposing) return false;
  if (c.ctrlKey || c.altKey || c.metaKey) return false;
  if (c.textEntry || c.inDialog) return false;
  return c.inViewer;
}

/** Ny scrollposition ved træk: dokumentet følger musen (træk ned = se længere op), holdt inden for grænserne. */
export function panScroll(
  start: { left: number; top: number },
  delta: { dx: number; dy: number },
  max: { left: number; top: number },
): { left: number; top: number } {
  const clamp = (v: number, hi: number): number => Math.min(Math.max(0, v), Math.max(0, hi));
  return { left: clamp(start.left - delta.dx, max.left), top: clamp(start.top - delta.dy, max.top) };
}

function isTextEntryEl(el: EventTarget | null): boolean {
  return (el instanceof HTMLElement && el.isContentEditable) || el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
}

/** Knapper, links og menupunkter bruger selv mellemrum (aktivér); dér starter flyttetilstand ikke. */
const INTERACTIVE = "button, a[href], input, textarea, select, [contenteditable], [role='button'], [role='option'], [role='menuitem'], [role='checkbox'], [role='radio'], [role='switch'], [role='tab'], [role='slider']";
function isInteractiveEl(el: Element | null): boolean {
  return el instanceof Element && Boolean(el.closest(INTERACTIVE));
}

/**
 * Kobler flyttetilstand på `container` (den scrollbare dokumentvisning). Returnerer en oprydningsfunktion.
 * `docOpen` spørges ved hvert tastetryk.
 */
export function attachSpacePan(container: HTMLElement, docOpen: () => boolean): () => void {
  let held = false;
  let drag: { id: number; x: number; y: number; left: number; top: number } | null = null;

  const setHeld = (on: boolean): void => {
    held = on;
    container.classList.toggle(SPACE_PAN_CLASS, on);
    if (!on && drag) {
      try { container.releasePointerCapture(drag.id); } catch { /* allerede sluppet */ }
      drag = null;
    }
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (!isSpaceKey(e)) return;
    if (held) {
      // Gentagne tryk mens tasten holdes: ingen sidescroll, intet videre til pdf.js.
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const active = document.activeElement;
    const target = e.target;
    const allowed = spacePanAllowed({
      key: e.key, code: e.code, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey, isComposing: e.isComposing,
      docOpen: docOpen(),
      textEntry: isTextEntryEl(target) || isTextEntryEl(active),
      inDialog: Boolean(document.querySelector('[aria-modal="true"]')) || (target instanceof Element && Boolean(target.closest(".modal, [role='dialog']"))),
      inViewer: !active || active === document.body || active === document.documentElement || active === container
        || (container.contains(active) && !isInteractiveEl(active)),
    });
    if (!allowed) return;
    e.preventDefault(); // mellemrum må ikke rulle siden ned
    e.stopPropagation();
    setHeld(true);
  };
  const onKeyUp = (e: KeyboardEvent): void => {
    if (!isSpaceKey(e) || !held) return;
    e.preventDefault();
    e.stopPropagation();
    setHeld(false);
  };
  const onBlur = (): void => { if (held) setHeld(false); };

  // Capture-fase på visningen: når mellemrum holdes, når musen aldrig ned til pdf.js' værktøjer (tegn, markér …).
  const onPointerDown = (e: PointerEvent): void => {
    if (!held || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, left: container.scrollLeft, top: container.scrollTop };
    try { container.setPointerCapture(e.pointerId); } catch { /* fx syntetisk hændelse */ }
  };
  const onPointerMove = (e: PointerEvent): void => {
    if (!drag || e.pointerId !== drag.id) return;
    e.preventDefault();
    e.stopPropagation();
    const next = panScroll(
      { left: drag.left, top: drag.top },
      { dx: e.clientX - drag.x, dy: e.clientY - drag.y },
      { left: container.scrollWidth - container.clientWidth, top: container.scrollHeight - container.clientHeight },
    );
    container.scrollLeft = next.left;
    container.scrollTop = next.top;
  };
  const onPointerUp = (e: PointerEvent): void => {
    if (!drag || e.pointerId !== drag.id) return;
    e.preventDefault();
    e.stopPropagation();
    try { container.releasePointerCapture(drag.id); } catch { /* allerede sluppet */ }
    drag = null;
  };
  const swallow = (e: Event): void => { if (held) { e.preventDefault(); e.stopPropagation(); } };

  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("blur", onBlur);
  container.addEventListener("pointerdown", onPointerDown, true);
  container.addEventListener("pointermove", onPointerMove, true);
  container.addEventListener("pointerup", onPointerUp, true);
  container.addEventListener("pointercancel", onPointerUp, true);
  container.addEventListener("mousedown", swallow, true);
  container.addEventListener("dragstart", swallow, true);
  container.addEventListener("click", swallow, true);
  return () => {
    setHeld(false);
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("blur", onBlur);
    container.removeEventListener("pointerdown", onPointerDown, true);
    container.removeEventListener("pointermove", onPointerMove, true);
    container.removeEventListener("pointerup", onPointerUp, true);
    container.removeEventListener("pointercancel", onPointerUp, true);
    container.removeEventListener("mousedown", swallow, true);
    container.removeEventListener("dragstart", swallow, true);
    container.removeEventListener("click", swallow, true);
  };
}
