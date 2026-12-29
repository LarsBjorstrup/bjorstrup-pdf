// v1.10 (Ø7 R10): et klik med tekstværktøjet kort efter åbning må ikke miste tekstfeltet.
// To årsager fundet på Windows (Lars' pc, TEST 1.0.9):
//  A) Klikket rammer siden, før sidens redigeringslag (annotationEditorLayer) er lagt på og vist
//     (pdf.js sætter «data-loaded» på siden, før redigeringslaget er klar). pdf.js opretter kun et
//     tekstfelt ved pointerup på selve redigeringslaget, så klikket går tabt.
//  B) Klikket opretter tekstfeltet, men kort efter sender appens ResizeObserver (første besked om
//     størrelsen) «tilpas bredde» igen. pdf.js sender da «scalechanging», selv om skalaen er den samme,
//     og pdf.js' AnnotationEditorUIManager.onScaleChanging fjerner det tomme tekstfelt.
import { AnnotationEditorUIManager, PixelsPerInch } from "pdfjs-dist";

const FREETEXT = 3;
/** Hvor længe et klik højst gemmes, mens redigeringslaget bliver klar (målt: under 150 ms). */
const PENDING_MAX_MS = 1500;
/** Et træk (panorering) er ikke et klik. */
const MOVE_TOLERANCE_PX = 4;

// ---- B: «scalechanging» uden skalaskift må ikke fjerne et tomt tekstfelt ----
interface ScaleUiLike { viewParameters?: { realScale?: number } }

/** Sand, hvis «scalechanging» melder samme skala som den, redigeringslaget allerede har. */
export function isSameScaleEvent(ui: ScaleUiLike, scale: number): boolean {
  const prev = ui.viewParameters?.realScale;
  if (typeof prev !== "number" || !Number.isFinite(scale)) return false;
  const next = scale * PixelsPerInch.PDF_TO_CSS_UNITS;
  return Math.abs(prev - next) <= 1e-9 * Math.max(1, Math.abs(prev));
}

let scaleGuardInstalled = false;
/** Erstatter onScaleChanging på pdf.js' prototype, før pdf.js binder den ved oprettelsen af UI manageren. */
export function installScaleGuard(): void {
  if (scaleGuardInstalled) return;
  scaleGuardInstalled = true;
  const proto = AnnotationEditorUIManager.prototype as unknown as { onScaleChanging(e: { scale: number }): void };
  const orig = proto.onScaleChanging;
  if (typeof orig !== "function") {
    console.warn("[r10Fix] AnnotationEditorUIManager.onScaleChanging findes ikke mere; skalavagten er ikke installeret");
    return; // pdf.js har ændret sig: hellere ingen vagt end en ødelagt zoom
  }
  proto.onScaleChanging = function (this: ScaleUiLike, e: { scale: number }): void {
    if (isSameScaleEvent(this, e?.scale)) return;
    orig.call(this, e);
  };
}

// ---- A: klik før redigeringslaget er klar ----
export interface LayerLike {
  div: HTMLDivElement;
  createAndAddNewEditor(event: { offsetX: number; offsetY: number }, isCentered: boolean): unknown;
}
export interface UiLike {
  getLayer(pageIndex: number): LayerLike | null | undefined;
  getMode?(): number;
  /** Det aktive redigeringsobjekt (pdf.js åbner ikke et nyt felt, mens et felt med tekst er aktivt). */
  getActive?(): { isEmpty?(): boolean } | null | undefined;
}

interface DownInfo { x: number; y: number; pageNumber: number; layerReady: boolean }
/** Klikpunktet som brøkdel af siden, så det er uafhængigt af scroll og zoom, mens klikket venter. */
interface PendingClick { pageNumber: number; fx: number; fy: number; at: number }

export class EarlyTextClick {
  private pending: PendingClick | null = null;
  private down: DownInfo | null = null;
  private observer: MutationObserver | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly container: HTMLElement, private readonly ui: () => UiLike | null, private readonly textMode: () => boolean) {}

  attach(): () => void {
    const down = (e: PointerEvent): void => this.onPointerDown(e);
    const up = (e: PointerEvent): void => this.onPointerUp(e);
    const key = (): void => this.clear();
    this.container.addEventListener("pointerdown", down, true);
    this.container.addEventListener("pointerup", up, false);
    window.addEventListener("keydown", key, true);
    return () => {
      this.container.removeEventListener("pointerdown", down, true);
      this.container.removeEventListener("pointerup", up, false);
      window.removeEventListener("keydown", key, true);
      this.clear();
    };
  }

  clear(): void {
    this.pending = null;
    this.down = null;
    this.observer?.disconnect();
    this.observer = null;
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
  }

  /** Sidens redigeringslag er klar til at tage imod et klik med tekstværktøjet. */
  private layerReady(pageNumber: number): LayerLike | null {
    const ui = this.ui();
    const layer = ui?.getLayer(pageNumber - 1);
    const div = layer?.div;
    if (!layer || !div || !div.isConnected || div.hidden || !div.classList.contains("freetextEditing")) return null;
    if (ui?.getMode && ui.getMode() !== FREETEXT) return null;
    return layer;
  }

  private pageAt(x: number, y: number, target: EventTarget | null): HTMLElement | null {
    const hit = document.elementFromPoint(x, y);
    const el = hit ?? (target instanceof Element ? target : null);
    return el?.closest<HTMLElement>(".page") ?? null;
  }

  private onPointerDown(e: PointerEvent): void {
    this.clear();
    if (e.button !== 0 || !this.textMode() || this.container.classList.contains("space-pan")) return;
    const page = this.pageAt(e.clientX, e.clientY, e.target);
    const pageNumber = Number(page?.getAttribute("data-page-number"));
    if (!page || !Number.isInteger(pageNumber) || pageNumber < 1) return;
    // Links og formularfelter tager imod klikket selv; pdf.js opretter heller ikke et nyt felt, mens et felt med tekst er aktivt.
    const hit = document.elementFromPoint(e.clientX, e.clientY);
    if (hit?.closest(".annotationLayer section, .annotationLayer a, .annotationLayer input, .annotationLayer button, .annotationLayer select, .annotationLayer textarea")) return;
    const active = this.ui()?.getActive?.();
    if (active && active.isEmpty?.() === false) return;
    // Kun et klik, der trykkes ned, mens sidens redigeringslag IKKE er klart, mister pdf.js tekstfeltet.
    // Er laget klart, håndterer pdf.js selv klikket (også stempel, tegning og eksisterende felter).
    this.down = { x: e.clientX, y: e.clientY, pageNumber, layerReady: this.layerReady(pageNumber) !== null };
  }

  private onPointerUp(e: PointerEvent): void {
    const d = this.down; this.down = null;
    if (!d || d.layerReady || e.button !== 0 || !this.textMode() || this.container.classList.contains("space-pan")) return;
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > MOVE_TOLERANCE_PX) return;
    const page = this.container.querySelector<HTMLElement>(`.page[data-page-number="${d.pageNumber}"]`) ?? this.pageAt(d.x, d.y, null);
    if (!page) return;
    // v1.26 (D14): .page er content-box, så redigeringslaget dækker sidens indhold inden for rammen.
    // Brøkdelen regnes derfor fra den indre kant og med indholdets mål.
    const r = page.getBoundingClientRect();
    const w = r.width - 2 * page.clientLeft;
    const h = r.height - 2 * page.clientTop;
    if (w <= 0 || h <= 0) return;
    this.pending = { pageNumber: d.pageNumber, fx: (d.x - r.left - page.clientLeft) / w, fy: (d.y - r.top - page.clientTop) / h, at: performance.now() };
    this.timer = setTimeout(() => this.clear(), PENDING_MAX_MS + 50);
    this.observer = new MutationObserver(() => this.tryCreate());
    this.observer.observe(this.container, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden", "class"] });
    this.tryCreate();
  }

  /** Kaldes også ved «annotationeditorlayerrendered». */
  tryCreate(): void {
    const p = this.pending;
    if (!p) return;
    if (performance.now() - p.at > PENDING_MAX_MS || !this.textMode()) { this.clear(); return; }
    const layer = this.layerReady(p.pageNumber);
    if (!layer) return;
    const div = layer.div;
    if (getComputedStyle(div).transform !== "none") { this.clear(); return; } // uventet transformation: lad pdf.js om det
    const r = div.getBoundingClientRect();
    this.clear();
    layer.createAndAddNewEditor({ offsetX: p.fx * r.width - div.clientLeft, offsetY: p.fy * r.height - div.clientTop }, false);
  }

  /** Værktøjet er skiftet væk fra tekst: et ventende klik må ikke afspilles senere. */
  onModeChanged(mode: number): void { if (mode !== FREETEXT) this.clear(); }
}
