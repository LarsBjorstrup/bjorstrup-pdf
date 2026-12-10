import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent, PointerEvent } from "react";
import { dragState, keyboardStep, reopenWidth, toggleState } from "../lib/splitter";
import type { SplitState } from "../lib/splitter";

/** Inline-stil med CSS-variabler (fx --sidebar-w). */
export type CssVars = CSSProperties & { [key: `--${string}`]: string };

interface SplitterProps {
  /** aria-label, fx "Resize thumbnails". */
  label: string;
  /** Tooltip på den sammenfoldede skinne, fx "Drag to show thumbnails". */
  railTitle: string;
  open: boolean;
  /** Sidste åbne bredde i px (allerede holdt inden for min/max). */
  width: number;
  min: number;
  max: number;
  className?: string;
  /** Løbende under træk (højst én gang pr. billede). */
  onChange(state: SplitState): void;
  /** Ved slip, klik, dobbeltklik og tastatur: her gemmes værdien. */
  onCommit(state: SplitState): void;
  onDragStart?(): void;
  onDragEnd?(): void;
}

interface DragInfo {
  pointerId: number;
  startX: number;
  /** x hvor bredden er 0: panelets venstre kant (skinne) eller markør minus bredde (åben). */
  origin: number;
  startOpen: boolean;
  startWidth: number;
  lastX: number;
  moved: boolean;
  raf: number;
}

const DRAG_CLASS = "is-col-resizing";
const CLICK_SLOP = 3;
const DOUBLE_CLICK_GUARD_MS = 600;

/**
 * v1.12: lodret, trækbar skillelinje mellem en liste til venstre og indholdet til højre.
 * Helt til venstre foldes listen sammen; en smal skinne bliver stående, så den kan trækkes ud igen.
 */
export function Splitter(props: SplitterProps) {
  const { label, railTitle, open, width, max, className = "" } = props;
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });
  const drag = useRef<DragInfo | null>(null);
  const reopenedAt = useRef(Number.NEGATIVE_INFINITY);
  const [active, setActive] = useState(false);

  // Afmonteres linjen midt i et træk (fx F11), ryddes klassen op og visningen frigives.
  useEffect(() => {
    const dragRef = drag;
    const propsRef = latest;
    return () => {
      const d = dragRef.current;
      if (!d) return;
      cancelAnimationFrame(d.raf);
      dragRef.current = null;
      document.documentElement.classList.remove(DRAG_CLASS);
      if (d.moved) propsRef.current.onDragEnd?.();
    };
  }, []);

  const stateAt = (d: DragInfo, x: number): SplitState => {
    const cur = latest.current;
    return dragState(x - d.origin, d.startWidth, cur.min, cur.max);
  };

  const emit = (next: SplitState, commit: boolean): void => {
    const cur = latest.current;
    cur.onChange(next);
    if (commit) cur.onCommit(next);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0 || drag.current) return;
    const el = e.currentTarget;
    const cur = latest.current;
    const parentLeft = el.parentElement?.getBoundingClientRect().left ?? 0;
    el.setPointerCapture(e.pointerId);
    drag.current = {
      pointerId: e.pointerId, startX: e.clientX, origin: cur.open ? e.clientX - cur.width : parentLeft,
      startOpen: cur.open, startWidth: cur.width, lastX: e.clientX, moved: false, raf: 0,
    };
    document.documentElement.classList.add(DRAG_CLASS);
    setActive(true);
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>): void => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointerId) return;
    d.lastX = e.clientX;
    if (!d.moved) {
      if (Math.abs(e.clientX - d.startX) < CLICK_SLOP) return;
      d.moved = true;
      latest.current.onDragStart?.();
    }
    // Højst én breddeopdatering pr. billede.
    if (!d.raf) {
      d.raf = requestAnimationFrame(() => {
        d.raf = 0;
        if (drag.current === d) emit(stateAt(d, d.lastX), false);
      });
    }
  };

  const finish = (e: PointerEvent<HTMLDivElement>, cancelled: boolean): void => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointerId) return;
    drag.current = null;
    cancelAnimationFrame(d.raf);
    document.documentElement.classList.remove(DRAG_CLASS);
    setActive(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (d.moved) {
      emit(stateAt(d, cancelled ? d.lastX : e.clientX), true);
      latest.current.onDragEnd?.();
      return;
    }
    if (!cancelled && !d.startOpen) {
      // Klik på skinnen uden træk: åbn igen i sidste bredde.
      reopenedAt.current = performance.now();
      const cur = latest.current;
      emit({ open: true, width: reopenWidth(d.startWidth, cur.min, cur.max) }, true);
    }
  };

  const onDoubleClick = (): void => {
    // Første klik på skinnen har allerede åbnet; dobbeltklikket må ikke lukke igen.
    if (performance.now() - reopenedAt.current < DOUBLE_CLICK_GUARD_MS) return;
    const cur = latest.current;
    emit(toggleState({ open: cur.open, width: cur.width }, cur.min, cur.max), true);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const cur = latest.current;
    const next = keyboardStep({ open: cur.open, width: cur.width }, e.key, e.shiftKey, cur.min, cur.max);
    if (!next) return;
    // Disse taster tilhører skillelinjen, så de globale genveje (fx Home = første side) forbliver tavse.
    e.preventDefault();
    e.stopPropagation();
    if (next.open !== cur.open || next.width !== cur.width) emit(next, true);
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={open ? width : 0}
      aria-valuetext={open ? `${width} px` : "Hidden"}
      tabIndex={0}
      title={open ? "Drag to resize · double-click to hide" : railTitle}
      className={`splitter${className ? ` ${className}` : ""}${open ? "" : " is-collapsed"}${active ? " is-active" : ""}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => finish(e, false)}
      onPointerCancel={(e) => finish(e, true)}
      onLostPointerCapture={(e) => finish(e, true)}
      onDoubleClick={onDoubleClick}
      onKeyDown={onKeyDown}
    >
      <span className="splitter-line" aria-hidden="true" />
      <span className="splitter-grip" aria-hidden="true" />
    </div>
  );
}
