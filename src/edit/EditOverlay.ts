import type { Bounds, ObjInfo, ObjType } from "./protocol";
import type { PageViewLike } from "./EditController";
import { boundsContain } from "./hitTest";

export const TYPE_LABEL: Record<ObjType, string> = {
  text: "Text",
  path: "Shape",
  image: "Image",
  shading: "Shading",
  form: "Group",
  unknown: "Object",
};

export interface OverlayDelegate {
  objects(pageIndex: number): ObjInfo[] | undefined;
  ensureObjects(pageIndex: number): Promise<void>;
  hover(pageIndex: number, x: number, y: number): ObjInfo | null;
  click(pageIndex: number, x: number, y: number): void;
  selection(): { id: string; page: number } | null;
  move(dx: number, dy: number): Promise<void>;
}

interface Box { x: number; y: number; w: number; h: number }
interface Drag {
  pointerId: number;
  csx: number; csy: number; // client start (screen px, for the threshold)
  vsx: number; vsy: number; // viewport start
  vx: number; vy: number;   // viewport current
  moving: boolean;
}
interface PageLayer {
  view: PageViewLike;
  root: HTMLDivElement;
  hover: HTMLDivElement;
  sel: HTMLDivElement;
  drag: Drag | null;
  expected: { id: string; bounds: Bounds } | null;
  hoverId: string | null;
}

const DRAG_THRESHOLD_PX = 3;

function div(className: string): HTMLDivElement {
  const el = document.createElement("div");
  el.className = className;
  return el;
}

function place(el: HTMLElement, b: Box | null, v: PageViewLike["viewport"]): void {
  if (!b || v.width <= 0 || v.height <= 0) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  el.style.left = `${(b.x / v.width) * 100}%`;
  el.style.top = `${(b.y / v.height) * 100}%`;
  el.style.width = `${(Math.max(b.w, 1) / v.width) * 100}%`;
  el.style.height = `${(Math.max(b.h, 1) / v.height) * 100}%`;
}

/** Plain DOM overlay: one layer per rendered page, hover/selection frames and drag-to-move. */
export class EditOverlay {
  private readonly pages = new Map<number, PageLayer>();
  private readonly getView: (pageIndex: number) => PageViewLike | null;
  private readonly d: OverlayDelegate;

  constructor(getView: (pageIndex: number) => PageViewLike | null, delegate: OverlayDelegate) {
    this.getView = getView;
    this.d = delegate;
  }

  /** Attach (or re-attach after PDF.js re-rendered the page) and reposition. */
  attach(pageIndex: number): void {
    const view = this.getView(pageIndex);
    if (!view) return;
    let p = this.pages.get(pageIndex);
    if (!p) {
      p = this.build(pageIndex, view);
      this.pages.set(pageIndex, p);
    }
    p.view = view;
    if (p.root.parentElement !== view.div) view.div.appendChild(p.root);
    this.render(pageIndex);
    void this.d.ensureObjects(pageIndex).then(() => this.render(pageIndex));
  }

  renderAll(): void {
    for (const i of this.pages.keys()) this.render(i);
  }

  destroy(): void {
    for (const p of this.pages.values()) p.root.remove();
    this.pages.clear();
  }

  private build(i: number, view: PageViewLike): PageLayer {
    const root = div("bjpdf-edit-layer");
    const hover = div("bjpdf-edit-hover");
    const sel = div("bjpdf-edit-sel");
    for (const c of ["nw", "ne", "sw", "se"]) sel.appendChild(div(`bjpdf-edit-handle bjpdf-edit-handle-${c}`));
    hover.hidden = true;
    sel.hidden = true;
    root.append(hover, sel);
    const p: PageLayer = { view, root, hover, sel, drag: null, expected: null, hoverId: null };
    root.addEventListener("pointerdown", (e) => this.onDown(i, p, e));
    root.addEventListener("pointermove", (e) => this.onMove(i, p, e));
    root.addEventListener("pointerup", (e) => this.onUp(i, p, e));
    root.addEventListener("pointercancel", () => {
      p.drag = null;
      this.render(i);
    });
    root.addEventListener("pointerleave", () => {
      if (p.drag || p.hoverId === null) return;
      p.hoverId = null;
      this.render(i);
    });
    return p;
  }

  private local(p: PageLayer, e: PointerEvent): [number, number] {
    const r = p.root.getBoundingClientRect();
    const v = p.view.viewport;
    return [((e.clientX - r.left) * v.width) / (r.width || 1), ((e.clientY - r.top) * v.height) / (r.height || 1)];
  }

  private toPdf(p: PageLayer, vx: number, vy: number): [number, number] {
    const q = p.view.viewport.convertToPdfPoint(vx, vy);
    return [q[0] ?? 0, q[1] ?? 0];
  }

  private selectedObj(i: number): ObjInfo | null {
    const s = this.d.selection();
    if (!s || s.page !== i) return null;
    return this.d.objects(i)?.find((o) => o.id === s.id) ?? null;
  }

  private onDown(i: number, p: PageLayer, e: PointerEvent): void {
    if (e.button !== 0) return;
    e.preventDefault();
    const [vx, vy] = this.local(p, e);
    const o = this.selectedObj(i);
    const [x, y] = this.toPdf(p, vx, vy);
    if (!o || !boundsContain(o.bounds, x, y, 1)) return;
    p.drag = { pointerId: e.pointerId, csx: e.clientX, csy: e.clientY, vsx: vx, vsy: vy, vx, vy, moving: false };
    try {
      p.root.setPointerCapture(e.pointerId);
    } catch {
      // Capture is best effort (pointer may already be gone).
    }
  }

  private onMove(i: number, p: PageLayer, e: PointerEvent): void {
    const [vx, vy] = this.local(p, e);
    const drag = p.drag;
    if (drag && e.pointerId === drag.pointerId) {
      if (!drag.moving && Math.hypot(e.clientX - drag.csx, e.clientY - drag.csy) >= DRAG_THRESHOLD_PX) drag.moving = true;
      drag.vx = vx;
      drag.vy = vy;
      if (drag.moving) this.render(i);
      return;
    }
    const [x, y] = this.toPdf(p, vx, vy);
    const sel = this.selectedObj(i);
    p.root.classList.toggle("is-over-selection", !!sel && boundsContain(sel.bounds, x, y, 1));
    const id = this.d.hover(i, x, y)?.id ?? null;
    if (id !== p.hoverId) {
      p.hoverId = id;
      this.render(i);
    }
  }

  private onUp(i: number, p: PageLayer, e: PointerEvent): void {
    const [vx, vy] = this.local(p, e);
    const drag = p.drag;
    p.drag = null;
    if (drag?.moving) {
      const a = this.toPdf(p, drag.vsx, drag.vsy);
      const b = this.toPdf(p, vx, vy);
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const o = this.selectedObj(i);
      if (o) {
        const ob = o.bounds;
        p.expected = { id: o.id, bounds: [ob[0] + dx, ob[1] + dy, ob[2] + dx, ob[3] + dy] };
      }
      this.render(i);
      void this.d.move(dx, dy).finally(() => {
        p.expected = null;
        this.render(i);
      });
      return;
    }
    if (e.button !== 0) return;
    const [x, y] = this.toPdf(p, vx, vy);
    this.d.click(i, x, y);
  }

  private box(p: PageLayer, b: Bounds): Box {
    const v = p.view.viewport;
    const a = v.convertToViewportPoint(b[0], b[1]);
    const c = v.convertToViewportPoint(b[2], b[3]);
    const x1 = a[0] ?? 0, y1 = a[1] ?? 0, x2 = c[0] ?? 0, y2 = c[1] ?? 0;
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
  }

  private render(i: number): void {
    const p = this.pages.get(i);
    if (!p) return;
    const v = p.view.viewport;
    const sel = this.selectedObj(i);
    let selBox: Box | null = null;
    if (sel) selBox = this.box(p, p.expected?.id === sel.id ? p.expected.bounds : sel.bounds);
    const moving = !!p.drag?.moving;
    if (selBox && p.drag && moving) {
      selBox = { ...selBox, x: selBox.x + p.drag.vx - p.drag.vsx, y: selBox.y + p.drag.vy - p.drag.vsy };
    }
    place(p.sel, selBox, v);
    p.sel.classList.toggle("is-ghost", moving || !!p.expected);
    const hov = !p.drag && p.hoverId && p.hoverId !== sel?.id ? this.d.objects(i)?.find((o) => o.id === p.hoverId) : undefined;
    place(p.hover, hov ? this.box(p, hov.bounds) : null, v);
    if (hov) p.hover.dataset.label = TYPE_LABEL[hov.type];
    p.root.classList.toggle("is-dragging", moving);
  }
}
