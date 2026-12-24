import { useEffect, useLayoutEffect, useRef } from "react";
import type { ToolName } from "../shared/api";
import { rightAfterModal } from "../lib/modalGuard";

export interface ShortcutHandlers {
  open(): void;
  save(): void;
  saveAs(): void;
  exportCopy(): void;
  print(): void;
  search(): void;
  findNext(): void;
  findPrevious(): void;
  zoomIn(): void;
  zoomOut(): void;
  fitWidth(): void;
  undo(): void;
  redo(): void;
  deleteSelection(): void;
  tool(name: ToolName): void;
  night(): void;
  fullscreen(): void;
  sidebar(): void;
  rotate(): void;
  shortcuts(): void;
  firstPage(): void;
  lastPage(): void;
  nextPage(): void;
  previousPage(): void;
  /** v1.17: Læs/Rediger-skift (E). */
  toggleEdit(): void;
  /** v1.17: Indsæt nyt billede (I) i Rediger-tilstand. */
  addImage(): void;
  /** v1.18: Kopiér/klip/sæt ind (Ctrl+C/X/V) i Rediger-tilstand (returnerer true hvis håndteret). */
  copy(): boolean;
  cut(): boolean;
  paste(): boolean;
  /** v1.15: Enter åbner inline tekstredigering for valgt tekstlinje (returnerer true hvis håndteret). */
  editText(): boolean;
  /** v1.15: Piletaster flytter valgt objekt i rette-tilstand (returnerer true hvis håndteret). */
  nudge(dx: number, dy: number): boolean;
  /** Returns true when Escape did something (deselect a page object, close search, leave fullscreen). */
  escape(): boolean;
}

const TOOL_KEYS: Record<string, ToolName> = { v: "select", h: "highlight", d: "draw", t: "text", g: "signature" };

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
}

/**
 * pdf.js handles undo/redo/delete itself while an editing tool is active (it calls
 * preventDefault). Running our action a tick later only when nobody handled the event
 * avoids double undo and still makes undo work while the Select tool is active.
 */
function deferUnlessHandled(event: KeyboardEvent, action: () => void): void {
  window.setTimeout(() => {
    if (!event.defaultPrevented) action();
  }, 0);
}

/** Global keyboard shortcuts. Ignored inside text fields and while a modal dialog is open. */
export function useShortcuts(handlers: ShortcutHandlers, docOpen: boolean, editActive = false, editPaused = false): void {
  const latest = useRef({ handlers, docOpen, editActive, editPaused });
  useLayoutEffect(() => {
    latest.current = { handlers, docOpen, editActive, editPaused };
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.isComposing) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      const { handlers: h, docOpen: doc, editActive: editing, editPaused: paused } = latest.current;
      const pdfiumActive = editing && !paused;
      const editable = isEditable(e.target);
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const run = (fn: () => void, needsDoc = true): void => {
        if (needsDoc && !doc) return;
        e.preventDefault();
        fn();
      };

      if (mod && !e.altKey) {
        switch (key) {
          case "o": return run(h.open, false);
          case "s": return run(e.shiftKey ? h.saveAs : h.save);
          case "e": return run(h.exportCopy);
          case "p": return run(h.print);
          case "f": return run(h.search);
          case "b": return run(h.sidebar);
        }
        if (editable) return;
        switch (key) {
          case "=": case "+": return run(h.zoomIn);
          case "-": case "_": return run(h.zoomOut);
          case "0": return run(h.fitWidth);
          case "z": if (doc) { if (pdfiumActive) run(e.shiftKey ? h.redo : h.undo); else deferUnlessHandled(e, e.shiftKey ? h.redo : h.undo); } return;
          case "y": if (doc) { if (pdfiumActive) run(h.redo); else deferUnlessHandled(e, h.redo); } return;
          case "c": if (!e.repeat && doc && pdfiumActive && h.copy()) e.preventDefault(); return;
          case "x": if (!e.repeat && doc && pdfiumActive && h.cut()) e.preventDefault(); return;
          case "v": if (!e.repeat && doc && pdfiumActive && h.paste()) e.preventDefault(); return;
        }
        return;
      }
      if (key === "F3") return run(e.shiftKey ? h.findPrevious : h.findNext);
      if (key === "F11") return run(h.fullscreen, false);
      if (key === "Escape") {
        // v1.22 (Opus v1.22 P3-1): Esc lige efter, at en dialog blev lukket, må ikke kassere teksten i et tekstfelt.
        if (e.repeat || rightAfterModal()) return;
        if (!editable && h.escape()) e.preventDefault();
        return;
      }
      if (editable || e.altKey || mod) return;
      const tool = TOOL_KEYS[key];
      if (tool && !e.shiftKey) {
        if (editing) return run(() => h.tool(tool));
        return;
      }
      if (key === "i" && !e.shiftKey) {
        if (editing) return run(h.addImage);
        return;
      }
      switch (key) {
        case "?": return run(h.shortcuts, false);
        case "e": return run(h.toggleEdit);
        case "n": return run(h.night, false);
        case "r": return run(h.rotate);
        case "Home": return run(h.firstPage);
        case "End": return run(h.lastPage);
        case "PageDown": return run(h.nextPage);
        case "PageUp": return run(h.previousPage);
        case "Delete": case "Backspace": if (doc) { if (pdfiumActive) run(h.deleteSelection); else deferUnlessHandled(e, h.deleteSelection); } return;
        case "Enter": if (doc && h.editText()) e.preventDefault(); return;
        case "ArrowLeft": if (doc && h.nudge(e.shiftKey ? -10 : -1, 0)) e.preventDefault(); return;
        case "ArrowRight": if (doc && h.nudge(e.shiftKey ? 10 : 1, 0)) e.preventDefault(); return;
        case "ArrowUp": if (doc && h.nudge(0, e.shiftKey ? 10 : 1)) e.preventDefault(); return;
        case "ArrowDown": if (doc && h.nudge(0, e.shiftKey ? -10 : -1)) e.preventDefault(); return;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}
