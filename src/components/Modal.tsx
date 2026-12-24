import { useEffect, useId, useLayoutEffect, useRef } from "react";
import type { KeyboardEvent, ReactNode, RefObject } from "react";
import { Icon } from "./Icon";

interface ModalProps {
  title: string;
  /** Escape, the close button and a backdrop click all cancel. */
  onCancel(): void;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  initialFocus?: RefObject<HTMLElement | null>;
  describedBy?: string;
}

/** v1.21: åbne dialoger i den rækkefølge, de blev åbnet; den sidste er øverst (uafhængigt af rækkefølgen i DOM'en). */
const modalStack: HTMLElement[] = [];

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusables(root: HTMLElement | null): HTMLElement[] {
  return Array.from(root?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []).filter((el) => el.offsetParent !== null || el === document.activeElement);
}

/** Accessible modal dialog: focus trap, initial focus, Escape = cancel, focus restored on close. */
export function Modal({ title, onCancel, children, footer, className = "", initialFocus, describedBy }: ModalProps) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const cancelRef = useRef(onCancel);
  useLayoutEffect(() => {
    cancelRef.current = onCancel;
  });

  useEffect(() => {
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
      if (opener && document.contains(opener)) opener.focus();
      // v1.21: et tekstfelt, der blev vist bag dialogen, kan nu få fokus.
      window.dispatchEvent(new Event("bjpdf-modal-closed"));
    };
    // Initial focus only once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // v1.21 (D7): dialogen får Esc og andre taster, også når fokus står uden for den (fx i et tekstfelt bag den).
  useEffect(() => {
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
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && cancelRef.current()}>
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
