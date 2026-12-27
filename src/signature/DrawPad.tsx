// Underskriftsfeltet: tegnes med samme pen-geometri, som gemmes i PDF-filen.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { fillOutlineHard, fillOutlineSoft } from "../pen/render";
import {
  buildOutline,
  mergeOutlines,
  pointerPressure,
  transformOutline,
  type Outline,
  type OutlineOptions,
  type PenPoint,
} from "../pen/strokeGeometry";
import type { PenSettings } from "../pen/penSettings";

export type Stroke = readonly PenPoint[];

export const PAD_WIDTH = 600;
export const PAD_HEIGHT = 200;
/** Pixels pr. feltenhed, både i feltet og i det færdige billede. */
export const PAD_EXPORT_SCALE = 2;

export function padOutline(strokes: readonly Stroke[], pen: PenSettings, options: OutlineOptions = {}): Outline {
  return transformOutline(mergeOutlines(strokes.map((s) => buildOutline(s, pen.size, pen.style, options))), PAD_EXPORT_SCALE, 0, 0);
}

/** Altid med willReadFrequently: flaget gælder kun ved første getContext, og hård tilstand læser pixels i hver frame. */
function padContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  return canvas.getContext("2d", { willReadFrequently: true });
}

function paint(ctx: CanvasRenderingContext2D, strokes: readonly Stroke[], pen: PenSettings, options: OutlineOptions = {}): void {
  if (!strokes.length) return;
  const outline = padOutline(strokes, pen, options);
  if (pen.antialias) fillOutlineSoft(ctx, outline, pen.color);
  else fillOutlineHard(ctx, outline, pen.color, ctx.canvas.width, ctx.canvas.height);
}

function toPoint(canvas: HTMLCanvasElement, r: DOMRect, e: PointerEvent): PenPoint {
  // Map against the content box: the pad border is not part of the drawing surface.
  const bx = canvas.clientLeft;
  const by = canvas.clientTop;
  const x = ((e.clientX - r.left - bx) * PAD_WIDTH) / Math.max(1, r.width - 2 * bx);
  const y = ((e.clientY - r.top - by) * PAD_HEIGHT) / Math.max(1, r.height - 2 * by);
  // Samme trykregel som siden: kun pointerType "pen".
  const p = pointerPressure(e.pointerType, e.pressure);
  return p === undefined ? { x, y } : { x, y, p };
}

interface DrawPadProps {
  pen: PenSettings;
  strokes: readonly Stroke[];
  onChange(next: readonly Stroke[]): void;
  /** v1.25: fortryd/gentag én streg (styres af dialogen, som også håndterer Ctrl+Z). */
  onUndo?(): void;
  onRedo?(): void;
  canRedo?: boolean;
}

interface Active {
  pointerId: number;
  points: PenPoint[];
  /** Feltet, som det så ud, da stregen begyndte. */
  base: HTMLCanvasElement;
  frame: number;
}

export function DrawPad({ pen, strokes, onChange, onUndo, onRedo, canRedo = false }: DrawPadProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const active = useRef<Active | null>(null);
  const [inking, setInking] = useState(false);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas ? padContext(canvas) : null;
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    paint(ctx, strokes, pen);
    const a = active.current;
    if (!a) return;
    // Strøg eller pen ændret midt i en streg: øjebliksbilledet skal følge med.
    const base = a.base.getContext("2d");
    base?.clearRect(0, 0, a.base.width, a.base.height);
    base?.drawImage(canvas, 0, 0);
    paint(ctx, [a.points], pen, { open: true });
  }, [strokes, pen]);

  const redraw = useCallback((): void => {
    const a = active.current;
    const canvas = canvasRef.current;
    const ctx = canvas ? padContext(canvas) : null;
    if (!a || !ctx) return;
    a.frame = 0;
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.drawImage(a.base, 0, 0);
    // open: begyndelsen af stregen ændrer ikke form, mens der tegnes.
    paint(ctx, [a.points], pen, { open: true });
  }, [pen]);

  useEffect(
    () => () => {
      if (active.current?.frame) cancelAnimationFrame(active.current.frame);
    },
    [],
  );

  const end = (pointerId: number, commit: boolean): void => {
    const a = active.current;
    if (!a || a.pointerId !== pointerId) return;
    if (a.frame) cancelAnimationFrame(a.frame);
    active.current = null;
    setInking(false);
    if (commit) {
      onChange([...strokes, a.points]);
      return;
    }
    // Annulleret: som på siden forkastes stregen, og feltet vises som før.
    const canvas = canvasRef.current;
    const ctx = canvas ? padContext(canvas) : null;
    if (!ctx) return;
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    ctx.drawImage(a.base, 0, 0);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const prev = active.current;
    if (prev) {
      if (prev.pointerId !== e.pointerId) return;
      // Nyt tryk fra samme pointer: pointerup gik tabt, så den gamle streg afsluttes først.
      end(prev.pointerId, true);
    }
    e.preventDefault();
    const canvas = e.currentTarget;
    // Defekt D5: fokus uden at rulle, så et klik på feltet aldrig flytter visningen.
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(e.pointerId);
    const base = document.createElement("canvas");
    base.width = canvas.width;
    base.height = canvas.height;
    base.getContext("2d")?.drawImage(canvas, 0, 0);
    active.current = { pointerId: e.pointerId, points: [toPoint(canvas, canvas.getBoundingClientRect(), e.nativeEvent)], base, frame: 0 };
    setInking(true);
    redraw();
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>): void => {
    const a = active.current;
    if (!a || a.pointerId !== e.pointerId) return;
    if (e.buttons === 0) {
      // Ingen knap/kontakt: pointerup gik tabt. Afslut i stedet for at tegne videre.
      end(e.pointerId, true);
      return;
    }
    const canvas = e.currentTarget;
    const rect = canvas.getBoundingClientRect();
    const native = e.nativeEvent;
    const batch = typeof native.getCoalescedEvents === "function" ? native.getCoalescedEvents() : [];
    for (const ev of batch.length ? batch : [native]) a.points.push(toPoint(canvas, rect, ev));
    if (!a.frame) a.frame = requestAnimationFrame(redraw);
  };

  const showHint = !strokes.length && !inking;

  return (
    <>
      <div className="sig-pad-wrap">
        <canvas
          ref={canvasRef}
          className="sig-pad"
          width={PAD_WIDTH * PAD_EXPORT_SCALE}
          height={PAD_HEIGHT * PAD_EXPORT_SCALE}
          style={{ touchAction: "none", imageRendering: pen.antialias ? "auto" : "pixelated" }}
          tabIndex={0}
          role="img"
          aria-label="Signature drawing area. Draw with a mouse, pen or finger."
          data-testid="sig-pad"
          onMouseDown={(e) => e.preventDefault()}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => end(e.pointerId, true)}
          onPointerCancel={(e) => end(e.pointerId, false)}
          onLostPointerCapture={(e) => end(e.pointerId, true)}
        />
        <span className="sig-pad-hint" data-testid="sig-pad-hint" aria-hidden="true" style={{ visibility: showHint ? "visible" : "hidden" }}>
          Sign here
        </span>
      </div>
      <div className="sig-row">
        <button type="button" className="sig-btn" data-testid="sig-undo" title="Undo stroke (Ctrl+Z)" disabled={!strokes.length}
          onClick={() => (onUndo ? onUndo() : onChange(strokes.slice(0, -1)))}>
          Undo stroke
        </button>
        {onRedo && (
          <button type="button" className="sig-btn" data-testid="sig-redo" title="Redo stroke (Ctrl+Y)" disabled={!canRedo} onClick={onRedo}>
            Redo stroke
          </button>
        )}
        <button type="button" className="sig-btn" data-testid="sig-clear" disabled={!strokes.length} onClick={() => onChange([])}>
          Clear
        </button>
      </div>
    </>
  );
}
