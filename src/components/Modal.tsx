import { useId, useLayoutEffect, useRef } from "react";
import type { KeyboardEvent, ReactNode, RefObject } from "react";
import { Icon } from "./Icon";
import { noteModalClosed } from "../lib/modalGuard";

interface ModalProps {
  title: string;
  /** Escape, the close button and a backdrop click all cancel. */
  onCancel(): void;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  initialFocus?: RefObject<HTMLElement | null>;
  describedBy?: string;
  /**
   * D10: Ctrl+Z/Ctrl+Y/Ctrl+Shift+Z, når fokus er faldet til body, skal nå dialogens egen lytter (underskriftsdialogen).
   * Kun for dialoger, der selv håndterer de taster og stopper dem.
   */
  passUndoKeysFromBody?: boolean;
  /** D10: kaldes for Ctrl+Z/Ctrl+Y/Ctrl+Shift+Z, når fokus står på body; derefter stoppes tasten helt. */
  onBodyUndoKey?(e: globalThis.KeyboardEvent): void;
}

/** v1.21: åbne dialoger i den rækkefølge, de blev åbnet; den sidste er øverst (uafhængigt af rækkefølgen i DOM'en). */
const modalStack: HTMLElement[] = [];

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusables(root: HTMLElement | null): HTMLElement[] {
  return Array.from(root?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []).filter((el) => el.offsetParent !== null || el === document.activeElement);
}

/** Accessible modal dialog: focus trap, initial focus, Escape = cancel, focus restored on close. */
export function Modal({ title, onCancel, children, footer, className = "", initialFocus, describedBy, passUndoKeysFromBody = false, onBodyUndoKey }: ModalProps) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const cancelRef = useRef(onCancel);
  const passUndoRef = useRef(passUndoKeysFromBody);
  const bodyUndoRef = useRef(onBodyUndoKey);
  useLayoutEffect(() => {
    cancelRef.current = onCancel;
    passUndoRef.current = passUndoKeysFromBody;
    bodyUndoRef.current = onBodyUndoKey;
  });

  // v1.22 (Opus P3-C): dialogen registreres og får sin tastelytter, før browseren tegner, så der ikke er et hul,
  // hvor taster kan nå et tekstfelt bag den.
  useLayoutEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const body = panel.current?.querySelector<HTMLElement>(".modal-body");
    const target = initialFocus?.current ?? focusables(body ?? null)[0] ?? focusables(panel.current)[0] ?? panel.current;
    target?.focus();
    const root = panel.current;
    if (root) modalStack.push(root);
    return () => {
      if (root) {
        const i = modalStack.indexOf(root);
        if (i >= 0) modalStack.splice(i, 1);
      }
      // v1.22 (Opus P3-B): giv kun fokus tilbage, hvis intet andet har fået det imens (fx et tekstfelt, der blev vist
      // og fik fokus, mens dialogen lukkede). Ellers mistede feltet fokus, og blur gemte teksten igen.
      const active = document.activeElement;
      const free = active === null || active === document.body || active === document.documentElement || (!!root && root.contains(active)) || !active.isConnected;
      if (opener && document.contains(opener) && free) opener.focus();
      // v1.21: et tekstfelt, der blev vist bag dialogen, kan nu få fokus.
      if (modalStack.length === 0) noteModalClosed();
      window.dispatchEvent(new Event("bjpdf-modal-closed"));
    };
    // Initial focus only once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // v1.21 (D7): dialogen får Esc og andre taster, også når fokus står uden for den (fx i et tekstfelt bag den).
  useLayoutEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      const root = panel.current;
      if (!root) return;
      if (modalStack[modalStack.length - 1] !== root) return; // kun den øverste dialog
      if (e.target instanceof Node && root.contains(e.target)) return; // dialogen håndterer selv sine taster
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        cancelRef.current();
        return;
      }
      if (e.key === "Tab") {
        // Hold fokus i dialogen.
        e.preventDefault();
        e.stopImmediatePropagation();
        const items = focusables(root);
        ((e.shiftKey ? items[items.length - 1] : items[0]) ?? root).focus();
        return;
      }
      // Andre taster uden for dialogen må ikke nå dokumentet eller et tekstfelt bag den.
      // D10: Ctrl+Z/Ctrl+Y/Ctrl+Shift+Z, når fokus er faldet til body, gives direkte til underskriftsdialogen.
      const k = e.key.toLowerCase();
      if (passUndoRef.current && bodyUndoRef.current && (e.ctrlKey || e.metaKey) && !e.altKey && (k === "z" || k === "y") && (e.target === document.body || e.target === document.documentElement)) {
        // Kaldes direkte, så det ikke afhænger af rækkefølgen af lyttere; derefter stoppes tasten helt.
        e.preventDefault();
        bodyUndoRef.current(e);
      }
      e.stopImmediatePropagation();
      const t = e.target;
      const editable = t instanceof HTMLElement && (t.isContentEditable || t instanceof HTMLTextAreaElement || t instanceof HTMLInputElement);
      // Også genveje med Ctrl (fx Ctrl+V/X/Z) og tegn med AltGr/Cmd må ikke ændre teksten i et felt bag dialogen.
      // Alt+F4 skal stadig kunne lukke vinduet.
      if (editable ? !(e.altKey && e.key === "F4") : !e.ctrlKey && !e.metaKey && !e.altKey) e.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancelRef.current();
      return;
    }
    if (e.key !== "Tab") return;
    const items = focusables(panel.current);
    if (!items.length) {
      e.preventDefault();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last?.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first?.focus();
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        // v1.22 (D8): uden preventDefault tager standardhandlingen for mousedown fokus fra det element,
        // dialogen giver fokus tilbage til (fx et tekstfelt), så feltet mister fokus og gemmer sin tekst.
        e.preventDefault();
        cancelRef.current();
      }}>
      <div ref={panel} className={`modal ${className}`} role="dialog" aria-modal="true" aria-labelledby={titleId}
        aria-describedby={describedBy} tabIndex={-1} onKeyDown={onKeyDown}>
        <header className="modal-header">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="icon-btn" aria-label="Close" title="Close (Esc)" onClick={() => cancelRef.current()}>
            <Icon name="close" size={16} />
          </button>
        </header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-footer">{footer}</footer>}
      </div>
    </div>
  );
}
