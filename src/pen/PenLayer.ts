// v1.23: tegning direkte på siden. Stregen vises straks på et eget lærred (ingen React-opdateringer),
// og når pennen løftes, indsættes den som et stempel i pdf.js (fortryd, flyt, skalér, slet og gem virker som vanligt).
import { fillOutlineSoft, fillOutlineHard } from "./render";
import { buildOutline, outlineBounds, transformOutline, pointerPressure, LiveStroke, type Outline, type PenPoint } from "./strokeGeometry";
import { strokeToStamp, type PageStroke } from "./penInk";
import type { PenSettings } from "./penSettings";

export const PEN_MODE_CLASS = "bj-pen-on";
/** Klik uden bevægelse (css px) på en eksisterende streg markerer den i stedet for at sætte en prik. */
const TAP_SLOP = 3;
const MAX_LIVE_PIXELS = 8_000_000;
/** Så længe efter pennen sidst var i brug, regnes en finger som håndflade/panorering (ms). */
const PALM_MS = 1500;
const MIN_STEP = 0.35;

export interface PenPage {
  index: number;
  div: HTMLElement;
  /** css px pr. pt (pdf.js viewport.scale). */
  scale: number;
}

export interface PenLayerHost {
  settings(): PenSettings;
  page(pageDiv: HTMLElement): PenPage | null;
  /** Fjerner en eventuel markering, før der tegnes. */
  deselect(): void;
  /** Markerer et stempel med blæk under punktet; false hvis der ikke er noget. */
  selectAt(clientX: number, clientY: number): boolean;
  /** Et strøg er ved at blive indsat (dets editor må ikke fange det næste). */
  busy(): boolean;
  commit(pageIndex: number, stroke: PageStroke): Promise<void>;
}

interface Live {
  pointerId: number;
  pointerType: string;
  page: PenPage;
  pen: PenSettings;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  /** De dele af stregen, der ikke længere ændrer sig. */
  base: HTMLCanvasElement;
  baseCtx: CanvasRenderingContext2D;
  /** Lærredets pixels pr. css px. */
  ratio: number;
  rect: DOMRect;
  /** Sidens mål i pt, da stregen begyndte. */
  size: { width: number; height: number };
  /** Punkter i pt. */
  stroke: LiveStroke;
  start: { x: number; y: number };
  /** Pointerens seneste position på skærmen. */
  last: { x: number; y: number };
  moved: boolean;
  frame: number;
}

const surfaceOf = (pageDiv: HTMLElement): HTMLElement => pageDiv.querySelector<HTMLElement>(".canvasWrapper") ?? pageDiv;

export function attachPenLayer(container: HTMLElement, host: PenLayerHost): { cancel(): void; detach(): void } {
  let live: Live | null = null;

  /** Fingre, der panorerer (to fingre, eller fingre mens pennen bruges). */
  const touches = new Map<number, { x: number; y: number; palm: boolean }>();
  let penAt = -Infinity;
  /** Fingerberøringer, der er overladt til pdf.js (flyt/skalér af en markeret streg). */
  const handed = new Set<number>();
  /** Pennen er i brug: berøringer, der allerede ligger på skærmen, er håndflader. */
  const markPalms = (): void => {
    for (const t of touches.values()) t.palm = true;
    // En touch-streg, der er i gang, når pennen er i brug, er en håndflade: den kasseres og spores videre som håndflade.
    if (live?.pointerType === "touch") {
      touches.set(live.pointerId, { ...live.last, palm: true });
      cancel(true);
    }
  };

  const point = (l: Live, e: PointerEvent): PenPoint => {
    const clamp = (v: number, max: number): number => Math.min(max, Math.max(0, v));
    const x = clamp(e.clientX - l.rect.left, l.rect.width) / l.page.scale;
    const y = clamp(e.clientY - l.rect.top, l.rect.height) / l.page.scale;
    const p = pointerPressure(e.pointerType, e.pressure);
    return p === undefined ? { x, y } : { x, y, p };
  };

  /** (Gen)placerer lærredet efter siden; false hvis indholdet skal tegnes forfra. */
  const place = (l: Live): boolean => {
    const surface = surfaceOf(l.page.div);
    const dpr = window.devicePixelRatio || 1;
    const ratio = Math.min(dpr, Math.sqrt(MAX_LIVE_PIXELS / Math.max(1, l.rect.width * l.rect.height)));
    const width = Math.max(1, Math.round(l.rect.width * ratio));
    const height = Math.max(1, Math.round(l.rect.height * ratio));
    l.canvas.style.left = `${surface === l.page.div ? 0 : surface.offsetLeft}px`;
    l.canvas.style.top = `${surface === l.page.div ? 0 : surface.offsetTop}px`;
    l.canvas.style.width = `${l.rect.width}px`;
    l.canvas.style.height = `${l.rect.height}px`;
    // pdf.js fjerner fremmede børn, når siden tegnes om (fx ved zoom).
    if (l.canvas.parentElement !== l.page.div) l.page.div.append(l.canvas);
    if (l.ratio === ratio && l.canvas.width === width && l.canvas.height === height) return true;
    l.ratio = ratio;
    l.canvas.width = l.base.width = width;
    l.canvas.height = l.base.height = height;
    return false;
  };

  const fill = (l: Live, ctx: CanvasRenderingContext2D, outline: Outline): void => {
    const scaled = transformOutline(outline, l.page.scale * l.ratio, 0, 0);
    if (!outlineBounds(scaled)) return;
    if (l.pen.antialias) fillOutlineSoft(ctx, scaled, l.pen.color);
    else fillOutlineHard(ctx, scaled, l.pen.color, ctx.canvas.width, ctx.canvas.height);
  };

  const paint = (l: Live, redraw = false): void => {
    l.frame = 0;
    fill(l, l.baseCtx, l.stroke.takeStable());
    if (redraw) {
      l.baseCtx.clearRect(0, 0, l.base.width, l.base.height);
      fill(l, l.baseCtx, l.stroke.tail(0));
    }
    l.ctx.clearRect(0, 0, l.canvas.width, l.canvas.height);
    l.ctx.drawImage(l.base, 0, 0);
    fill(l, l.ctx, l.stroke.tail());
  };
  const schedule = (l: Live): void => {
    if (!l.frame) l.frame = requestAnimationFrame(() => paint(l));
  };

  /** keepCapture: fingeren fortsætter som panorering og må ikke slippes. */
  const release = (l: Live, keepCapture = false): void => {
    if (l.frame) cancelAnimationFrame(l.frame);
    l.frame = 0;
    if (!keepCapture && container.hasPointerCapture(l.pointerId)) container.releasePointerCapture(l.pointerId);
  };
  const cancel = (keepCapture = false): void => {
    const l = live;
    if (!l) return;
    live = null;
    release(l, keepCapture);
    l.canvas.remove();
  };

  /** Siden kan være rullet, zoomet eller drejet, mens stregen tegnes. false = stregen er annulleret. */
  const refresh = (l: Live): boolean => {
    const page = host.page(l.page.div);
    const rect = surfaceOf(l.page.div).getBoundingClientRect();
    // Drejet eller lukket side: punkterne passer ikke længere.
    if (!page || rect.width <= 0 || Math.abs(rect.width / page.scale - l.size.width) > 1) {
      cancel();
      return false;
    }
    l.page = page;
    l.rect = rect;
    if (!place(l)) paint(l, true);
    return true;
  };

  const own = (e: PointerEvent): void => {
    e.preventDefault();
    e.stopPropagation();
  };

  const down = (e: PointerEvent): void => {
    if (!container.classList.contains(PEN_MODE_CLASS) || container.classList.contains("space-pan")) return;
    if (e.button !== 0 || !(e.target instanceof HTMLElement || e.target instanceof SVGElement)) return;
    // Pennen er i brug, uanset hvor den lander: berøringer, der allerede ligger på skærmen, er håndflader.
    if (e.pointerType === "pen") {
      penAt = e.timeStamp;
      markPalms();
    }
    if (!container.contains(e.target)) return;
    // Underskriftens placering og editorens egne knapper hører ikke til pennen.
    if (e.target.closest(".sig-place-layer, .sig-place-box, .editToolbar")) return;
    const pageDiv = e.target.closest<HTMLElement>(".page");
    const onPage = !!pageDiv && container.contains(pageDiv);
    // En streg, brugeren selv har markeret (flyt, skalér), hører pdf.js til – men ikke for en håndflade.
    const onSelected = !host.busy() && !!e.target.closest(".selectedEditor");
    if (e.pointerType === "touch") {
      const palm = e.timeStamp - penAt < PALM_MS;
      // Berøringer uden for en side (margen, mellemrum) tegner aldrig; de panorerer kun med to fingre.
      if (palm || touches.size > 0 || handed.size > 0 || live?.pointerType === "touch" || !onPage) {
        own(e);
        if (live?.pointerType === "touch") {
          // Er den nye berøring en håndflade, var den igangværende touch-streg det også.
          touches.set(live.pointerId, { ...live.last, palm });
          cancel(true);
        }
        touches.set(e.pointerId, { x: e.clientX, y: e.clientY, palm });
        container.setPointerCapture(e.pointerId);
        return;
      }
      if (onSelected) {
        handed.add(e.pointerId);
        return;
      }
      if (!pageDiv) return;
    } else {
      if (onSelected) return;
      if (!onPage || !pageDiv) return;
    }
    own(e);
    if (e.pointerType === "pen") {
      penAt = e.timeStamp;
      markPalms();
    }
    // En anden finger/pen midt i en streg ignoreres.
    if (live) return;
    const page = host.page(pageDiv);
    if (!page) return;
    host.deselect();
    container.focus({ preventScroll: true });
    const rect = surfaceOf(pageDiv).getBoundingClientRect();
    const canvas = document.createElement("canvas");
    canvas.className = "bj-pen-live";
    const base = document.createElement("canvas");
    const pen = { ...host.settings() };
    if (!pen.antialias) canvas.style.imageRendering = "pixelated";
    const options: CanvasRenderingContext2DSettings = { willReadFrequently: !pen.antialias };
    const ctx = canvas.getContext("2d", options);
    const baseCtx = base.getContext("2d", options);
    if (!ctx || !baseCtx) return;
    const l: Live = {
      pointerId: e.pointerId, pointerType: e.pointerType, page, pen, canvas, ctx, base, baseCtx, ratio: 0, rect,
      size: { width: rect.width / page.scale, height: rect.height / page.scale },
      stroke: new LiveStroke(pen.size, pen.style), start: { x: e.clientX, y: e.clientY }, last: { x: e.clientX, y: e.clientY }, moved: false, frame: 0,
    };
    place(l);
    l.stroke.add(point(l, e));
    live = l;
    container.setPointerCapture(e.pointerId);
    paint(l);
  };

  const add = (l: Live, e: PointerEvent): void => {
    l.last = { x: e.clientX, y: e.clientY };
    if (Math.hypot(e.clientX - l.start.x, e.clientY - l.start.y) > TAP_SLOP) l.moved = true;
    const next = point(l, e);
    const last = l.stroke.points[l.stroke.points.length - 1];
    if (last && Math.hypot(next.x - last.x, next.y - last.y) * l.page.scale < MIN_STEP) return;
    l.stroke.add(next);
  };

  const pan = (e: PointerEvent): boolean => {
    const prev = touches.get(e.pointerId);
    if (!prev) return false;
    own(e);
    // En hvilende håndflade må aldrig flytte siden – heller ikke længe efter pennen er løftet.
    // Andre fingre flytter den ikke, mens pennen tegner eller lige har været løftet (mellem bogstaver).
    let pans = 0;
    for (const t of touches.values()) if (!t.palm) pans++;
    if (!prev.palm && live?.pointerType !== "pen" && e.timeStamp - penAt >= PALM_MS) {
      container.scrollLeft += (prev.x - e.clientX) / Math.max(1, pans);
      container.scrollTop += (prev.y - e.clientY) / Math.max(1, pans);
    }
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY, palm: prev.palm });
    return true;
  };

  const move = (e: PointerEvent): void => {
    if (e.pointerType === "pen") {
      penAt = e.timeStamp;
      markPalms();
    }
    if (pan(e)) return;
    const l = live;
    if (!l || e.pointerId !== l.pointerId) return;
    own(e);
    // Knappen er sluppet uden pointerup (fx uden for vinduet).
    if (e.pointerType === "mouse" && (e.buttons & 1) === 0) {
      finish(l);
      return;
    }
    if (!refresh(l)) return;
    const events = e.getCoalescedEvents?.() ?? [];
    for (const ev of events.length ? events : [e]) add(l, ev);
    schedule(l);
  };

  const finish = (l: Live): void => {
    live = null;
    release(l);
    if (!l.moved && host.selectAt(l.start.x, l.start.y)) {
      l.canvas.remove();
      return;
    }
    const outline = buildOutline(l.stroke.points, l.pen.size, l.pen.style);
    const stroke = strokeToStamp(outline, l.pen.color, l.pen.antialias, l.size);
    if (!stroke) {
      l.canvas.remove();
      return;
    }
    // Det midlertidige lærred viser den endelige form og bliver liggende, til stemplet er tegnet.
    l.ctx.clearRect(0, 0, l.canvas.width, l.canvas.height);
    fill(l, l.ctx, outline);
    void host.commit(l.page.index, stroke).finally(() => l.canvas.remove());
  };

  const up = (e: PointerEvent): void => {
    handed.delete(e.pointerId);
    if (touches.delete(e.pointerId)) {
      own(e);
      return;
    }
    const l = live;
    if (!l || e.pointerId !== l.pointerId) return;
    own(e);
    if (!refresh(l)) return;
    add(l, e);
    finish(l);
  };
  const lost = (e: PointerEvent): void => {
    handed.delete(e.pointerId);
    touches.delete(e.pointerId);
    if (live && e.pointerId === live.pointerId) finish(live);
  };
  const aborted = (e: PointerEvent): void => {
    handed.delete(e.pointerId);
    touches.delete(e.pointerId);
    if (live && e.pointerId === live.pointerId) cancel();
  };

  const events: Array<[keyof HTMLElementEventMap, (e: PointerEvent) => void]> = [
    ["pointerdown", down], ["pointermove", move], ["pointerup", up], ["pointercancel", aborted], ["lostpointercapture", lost],
  ];
  for (const [name, fn] of events) container.addEventListener(name, fn as EventListener, true);
  return {
    cancel: () => cancel(),
    detach(): void {
      cancel();
      for (const [name, fn] of events) container.removeEventListener(name, fn as EventListener, true);
    },
  };
}
