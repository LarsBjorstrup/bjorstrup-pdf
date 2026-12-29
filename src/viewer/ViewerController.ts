import * as pdfjsLib from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { EventBus, FindState, PDFFindController, PDFLinkService, PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import workerUrl from "pdfjs-dist/build/pdf.worker.bj.min.mjs?url";
import type { ToolName } from "../shared/api";
import { stampDeserializeRect } from "./stampRect";
import { attachSpacePan } from "./spacePan";
import { pdfRectToViewportBox, viewportBoxToPdfRect, type ViewportLike } from "../lib/signatureGeometry";
import { attachPenLayer, PEN_MODE_CLASS, type PenPage } from "../pen/PenLayer";
import { watchPenStrokes } from "../pen/penStrokeMark";
import { isPenInk, type PageStroke, type PenInk } from "../pen/penInk";
import { loadPen, normalizePen, savePen, type PenSettings } from "../pen/penSettings";
import { EarlyTextClick, installScaleGuard, type UiLike } from "./r10Fix";
import { MAX_RENDER_PIXELS, rawAspect } from "../lib/thumbLayout";
import { installFieldGuard } from "./fieldGuard";
import { watchEditorToolbar } from "./toolbarAvoid";
import { fixAnnotationIcons, PDF_IMAGES_PATH } from "./annotationIcons";
import { hasByteRangeName, startsWith, type DocSignals, type OutputFacts } from "../edit/docPolicy";

// v1.10 (Ø7 R10, årsag B): «scalechanging» uden skalaskift må ikke fjerne et tomt tekstfelt.
installScaleGuard();
// v1.26 (D15): tastatur og udklipsholder i appens tekstfelter må ikke nå pdf.js' redigeringshåndtering.
installFieldGuard();

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

const { AnnotationEditorType: ET, AnnotationEditorParamsType: PT, AnnotationMode } = pdfjsLib;

/** Shared getDocument options (local assets only, no eval). */
export const PDF_ASSET_OPTIONS = {
  cMapUrl: "./pdfjs/cmaps/",
  cMapPacked: true,
  standardFontDataUrl: "./pdfjs/standard_fonts/",
  wasmUrl: "./pdfjs/wasm/",
  iccUrl: "./pdfjs/iccs/",
  isEvalSupported: false,
  enableXfa: false,
} as const;

export const HIGHLIGHT_COLORS = [
  // v1.11: støvede overstregningsfarver (varm gul, salvie, blå, rosa, terracotta) i stedet for neon.
  { name: "Yellow", value: "#F2D57E" },
  { name: "Green", value: "#B7D3A8" },
  { name: "Blue", value: "#A9C8DE" },
  { name: "Pink", value: "#E9BFC6" },
  { name: "Red", value: "#E0A08A" },
] as const;
const HIGHLIGHT_OPTION = "yellow=#F2D57E,green=#B7D3A8,blue=#A9C8DE,pink=#E9BFC6,red=#E0A08A";
const RENDERING_FINISHED = 3;
const TEXT_CACHE_PAGES = 300;
const MAX_SEARCH_RESULTS = 500;
/** Hvor længe gem/eksport/print højst venter på, at stempelbilleder er indlæst (D2). */
const STAMP_READY_MS = 10_000;
const IMAGE_LOADING_MESSAGE = "An image is still loading. Try again in a moment.";
/** A2: hvor mange øjebliksbilleder (seq -> fingeraftryk) der huskes. */
const SNAPSHOT_HASHES_KEPT = 20;

export type EditorTool = Exclude<ToolName, "signature">;
export type PasswordReason = "need" | "incorrect";
export type ScaleValue = number | string;
export type FindPhase = "idle" | "pending" | "found" | "notfound" | "wrapped";

export class PasswordCancelledError extends Error {
  constructor() {
    super("Password entry cancelled");
    this.name = "PasswordCancelledError";
  }
}
export class StaleOperationError extends Error {
  constructor() {
    super("Superseded by a newer operation");
    this.name = "StaleOperationError";
  }
}

export function abortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}
export function isAbortError(e: unknown): boolean {
  return (e instanceof DOMException && e.name === "AbortError") || (e instanceof Error && e.name === "RenderingCancelledException") || e instanceof StaleOperationError;
}
const yieldToUi = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

export interface ViewState { page: number; scale: ScaleValue; rotation: number; spread: boolean; scrollTop: number; scrollLeft: number }
export interface OpenOptions {
  /** Return the password, or null to cancel (open() then rejects with PasswordCancelledError). */
  requestPassword(reason: PasswordReason): Promise<string | null>;
  signal?: AbortSignal;
  initialView?: Partial<ViewState>;
}
export interface EditorState { dirty: boolean; canUndo: boolean; canRedo: boolean; hasSelection: boolean; tool: EditorTool }
export interface FindStatus { query: string; phase: FindPhase; current: number; total: number }
export interface SearchResult { pageNumber: number; before: string; match: string; after: string }
export interface ToolParams { highlightColor: string; pen: PenSettings; textColor: string; textSize: number }
export interface DocumentInfo {
  pageCount: number; pdfVersion: string | null; title: string | null; author: string | null; subject: string | null;
  creator: string | null; producer: string | null; created: Date | null; modified: Date | null; encrypted: boolean;
  pageWidthPt: number; pageHeightPt: number;
}
export interface ViewerEvents {
  documentchange: { doc: PDFDocumentProxy | null };
  pagechange: { page: number; total: number };
  scalechange: { scale: number; preset: string | null };
  rotationchange: { rotation: number };
  statechange: EditorState;
  findstate: FindStatus;
  /** Fires on scroll (rAF-throttled by pdf.js): debounce before persisting, never setState per event. */
  viewarea: ViewState;
  /** v1.23: en streg kunne ikke indsættes. */
  penerror: { message: string };
}

/** Subset of pdf.js internals used by Folio (not part of the public typings). */
export interface EditorLike {
  remove(): void;
  isEmpty?(): boolean;
  rebuild?(): void;
  div?: HTMLElement | null;
  annotationElementId?: string | null;
}
export interface EditorLayerLike { div?: HTMLDivElement; deserialize(data: Record<string, unknown>): Promise<EditorLike | null>; add(editor: EditorLike): void }
/** pdf.js ImageManager-post: getFromUrl giver én reference, som skal frigives med deleteId. */
export interface ImageDataLike { id: string; bitmap: ImageBitmap | HTMLImageElement | null; isSvg?: boolean }
export interface ImageManagerLike {
  getFromUrl(url: string): Promise<ImageDataLike | null>;
  deleteId(id: string): void;
}
export interface EditorUIManagerLike {
  getLayer(pageIndex: number): EditorLayerLike | null | undefined;
  addCommands(p: { cmd: () => void; undo: () => void; mustExec?: boolean }): void;
  highlightSelection?(methodOfCreation?: string): void;
  /** D6: fjerner markeringen af alle editorer (sletter intet). */
  unselectAll?(): void;
  /** pdf.js' aktuelle redigeringstilstand. */
  getMode?(): number;
  imageManager?: ImageManagerLike;
  getEditors?(pageIndex: number): Iterable<EditorLike>;
  setSelected?(editor: EditorLike): void;
}
export interface PageViewLike { div: HTMLDivElement; renderingState: number; pdfPage: PDFPageProxy | null; viewport: ReturnType<PDFPageProxy["getViewport"]> }
export interface StampRequest { pageIndex: number; rect: [number, number, number, number]; dataUrl: string; altText?: string; ink?: PenInk }
/** pdf.js 6.5 updateScale: `origin` (klientkoordinater) holder punktet under markøren på plads (Ø1). */
interface ScaleOptions { drawingDelay?: number; scaleFactor?: number; steps?: number; origin?: [number, number] }
interface ViewerExt {
  annotationEditorMode: unknown;
  annotationEditorParams: unknown;
  increaseScale(o?: ScaleOptions): void;
  decreaseScale(o?: ScaleOptions): void;
  updateScale(o: ScaleOptions): void;
}
type RenderParams = Parameters<PDFPageProxy["render"]>[0];
/** pdf.js annotationStorage.serializable: { map, hash, transfer } (hash "" når tom). */
interface SerializableLike { hash?: unknown; transfer?: unknown[] | null }
interface EditorStatesDetails { hasSomethingToUndo?: boolean; hasSomethingToRedo?: boolean; hasSelectedEditor?: boolean }

class Emitter<M extends object> {
  private listeners: { [K in keyof M]?: Set<(p: M[K]) => void> } = {};
  on<K extends keyof M>(key: K, fn: (p: M[K]) => void): () => void {
    const set: Set<(p: M[K]) => void> = (this.listeners[key] ??= new Set());
    set.add(fn);
    return () => {
      set.delete(fn);
    };
  }
  emit<K extends keyof M>(key: K, payload: M[K]): void {
    this.listeners[key]?.forEach((fn) => fn(payload));
  }
  clear(): void {
    this.listeners = {};
  }
}

// v1.23: «draw» er Bjorstrup-PDF's egen pen; pdf.js står i STAMP-tilstand, så stregerne (stempler) kan markeres og flyttes.
// v1.25: «move» bruger pdf.js' overstregningstilstand, så editorlaget er aktivt og stempler/markeringer kan
// markeres og flyttes; selve overstregningen spærres af klassen bj-move-on (tekstlaget får ingen pointere).
const TOOL_MODES: Record<EditorTool, number> = { select: ET.NONE, move: ET.HIGHLIGHT, highlight: ET.HIGHLIGHT, draw: ET.STAMP, text: ET.FREETEXT };
type NativeParam = Exclude<keyof ToolParams, "pen">;
const PARAMS: Record<NativeParam, { type: number; mode: number }> = {
  highlightColor: { type: PT.HIGHLIGHT_COLOR, mode: ET.HIGHLIGHT },
  textColor: { type: PT.FREETEXT_COLOR, mode: ET.FREETEXT },
  textSize: { type: PT.FREETEXT_SIZE, mode: ET.FREETEXT },
};
const PHASES: Record<number, FindPhase> = { [FindState.FOUND]: "found", [FindState.NOT_FOUND]: "notfound", [FindState.WRAPPED]: "wrapped", [FindState.PENDING]: "pending" };
const PRESETS = new Set(["page-width", "page-fit", "auto", "page-actual"]);

function toolFromMode(mode: number, pen: boolean, move = false): EditorTool {
  // STAMP bruges også kortvarigt, når et stempel indsættes; kun med pennen fremme er det «Tegn».
  if (mode === ET.STAMP) return pen ? "draw" : "select";
  if (mode === ET.HIGHLIGHT && move) return "move";
  return (Object.keys(TOOL_MODES) as EditorTool[]).find((t) => t !== "move" && TOOL_MODES[t] === mode) ?? "select";
}
export const MOVE_MODE_CLASS = "bj-move-on";

/**
 * v1.25: rammer punktet editoren? Hele editorens ramme tæller, så en underskrift også kan vælges
 * ved at klikke mellem stregerne i den.
 */
function editorHit(div: HTMLElement, clientX: number, clientY: number): boolean {
  const r = div.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom;
}

/** v1.23: er der blæk (alfa) i stemplets lærred tæt på punktet? Virker uanset drejning. */
function inkAt(div: HTMLElement, clientX: number, clientY: number): boolean {
  const r = div.getBoundingClientRect();
  const slack = 4;
  if (r.width <= 0 || r.height <= 0 || clientX < r.left - slack || clientX > r.right + slack || clientY < r.top - slack || clientY > r.bottom + slack) return false;
  // Ældre blækannoteringer (v1.22 og andre programmer) tegnes uden eget lærred: feltet gælder.
  if (div.classList.contains("inkEditor")) return true;
  const canvas = div.querySelector("canvas");
  if (!canvas) return false;
  // Tre hjørnemærker giver den faktiske afbildning skærm -> lærred (også med CSS-drejning).
  const corner = (left: string, top: string): DOMRect => {
    const mark = document.createElement("span");
    mark.style.cssText = `position:absolute;left:${left};top:${top};width:0;height:0;margin:0;padding:0;border:0`;
    div.append(mark);
    const at = mark.getBoundingClientRect();
    mark.remove();
    return at;
  };
  const o = corner("0", "0");
  const px = corner("100%", "0");
  const py = corner("0", "100%");
  const ex = { x: px.left - o.left, y: px.top - o.top };
  const ey = { x: py.left - o.left, y: py.top - o.top };
  const det = ex.x * ey.y - ex.y * ey.x;
  if (!det) return false;
  const dx = clientX - o.left;
  const dy = clientY - o.top;
  const u = (dx * ey.y - dy * ey.x) / det;
  const v = (dy * ex.x - dx * ex.y) / det;
  const rx = Math.ceil((slack * canvas.width) / Math.hypot(ex.x, ex.y));
  const ry = Math.ceil((slack * canvas.height) / Math.hypot(ey.x, ey.y));
  const x0 = Math.max(0, Math.floor(u * canvas.width) - rx);
  const y0 = Math.max(0, Math.floor(v * canvas.height) - ry);
  const w = Math.min(canvas.width, Math.floor(u * canvas.width) + rx + 1) - x0;
  const h = Math.min(canvas.height, Math.floor(v * canvas.height) + ry + 1) - y0;
  if (w <= 0 || h <= 0) return false;
  const data = canvas.getContext("2d")?.getImageData(x0, y0, w, h).data;
  if (!data) return false;
  for (let i = 3; i < data.length; i += 4) if ((data[i] ?? 0) > 40) return true;
  return false;
}
/** D6: Esc i tekstfelter (og pdf.js' fritekst) tilhører feltet selv. */
function isTextEntry(el: EventTarget | null): boolean {
  return (el instanceof HTMLElement && el.isContentEditable) || el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
}
function detach(target: unknown): void {
  (target as { setDocument(d: null): void }).setDocument(null);
}
function parsePdfDate(s: string | null): Date | null {
  const m = s && /^(?:D:)?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Zz+-])?(\d{2})?'?(\d{2})?/.exec(s);
  if (!m) return null;
  const n = (i: number, d: number): number => (m[i] ? Number(m[i]) : d);
  let utc = Date.UTC(n(1, 0), n(2, 1) - 1, n(3, 1), n(4, 0), n(5, 0), n(6, 0));
  if (m[7] === "+" || m[7] === "-") utc -= (m[7] === "+" ? 1 : -1) * (n(8, 0) * 60 + n(9, 0)) * 60_000;
  return Number.isNaN(utc) ? null : new Date(utc);
}

/** Div'er, hvis focus() allerede er gjort rullefri (A1). */
const noScrollDivs = new WeakSet<HTMLElement>();
/** UI-managere, hvis addCommands allerede overvåges (A2). */
const watchedManagers = new WeakSet<object>();

/**
 * A1: pdf.js' StampEditor kalder div.focus() uden preventScroll, når billedet er hentet igen ved gentag
 * (#getBitmapDone); browseren ruller så stemplet frem og springer sider. Kun for vores underskriftsstempler:
 * focus() på editorens div ruller aldrig. pdf.js opretter en ny div i render() (efter fortryd + gentag),
 * så feltet `div` erstattes af en accessor, der også retter senere div'er. `onFocus` kaldes efter hvert fokus.
 */
function keepFocusFromScrolling(editor: EditorLike, onFocus: () => void): void {
  const patch = (div: unknown): void => {
    if (!(div instanceof HTMLElement) || noScrollDivs.has(div)) return;
    noScrollDivs.add(div);
    div.focus = (options?: FocusOptions): void => {
      HTMLElement.prototype.focus.call(div, { ...options, preventScroll: true });
      onFocus();
    };
  };
  patch(editor.div);
  const own = Object.getOwnPropertyDescriptor(editor, "div");
  // Kun et almindeligt, skrivbart felt erstattes; ellers nøjes vi med den nuværende div.
  if (!own || !own.configurable || !("value" in own) || !own.writable) return;
  let current: unknown = own.value;
  try {
    Object.defineProperty(editor, "div", {
      configurable: true,
      enumerable: own.enumerable ?? true,
      get: () => current,
      set: (value: unknown) => {
        current = value;
        patch(value);
      },
    });
  } catch {
    // Den nuværende div er rettet; senere div'er ruller i værste fald som før.
  }
}

/** True when loading `bytes` without a password asks for one. */
export async function requiresPassword(bytes: Uint8Array): Promise<boolean> {
  const task = pdfjsLib.getDocument({ data: bytes.slice(), ...PDF_ASSET_OPTIONS });
  const flag = { asked: false };
  task.onPassword = () => {
    flag.asked = true;
    void task.destroy();
  };
  try {
    await task.promise;
    return false;
  } catch {
    return flag.asked;
  } finally {
    void task.destroy();
  }
}

async function isEncryptedDoc(doc: PDFDocumentProxy): Promise<{ encrypted: boolean; info: Record<string, unknown> }> {
  const { info } = await doc.getMetadata();
  const rec = (info ?? {}) as Record<string, unknown>;
  return { encrypted: rec.EncryptFilterName != null || (await doc.getPermissions()) != null, info: rec };
}

/**
 * Imperative wrapper around the pdf.js PDFViewer. React subscribes through `events`; viewer
 * state never lives in React. One instance per app lifetime; documents are swapped via open/close.
 *
 * Part C (signatures) API: pdfDocument, pdfViewer, eventBus, uiManager, container, currentPageNumber,
 * pagesRotation, getPageView, ensurePageRendered, setEditorMode, addStampFromDataUrl, onDocumentChange, isDirty.
 */
/** pdf.js-typningerne erklærer callbacks som null; de er reelt skrivbare. */
interface ModifiedHooks { onSetModified: (() => void) | null; onResetModified: (() => void) | null }

/** pdf.js AnnotationType: tekst, fritekst, linje, firkant, cirkel, polygon, polylinje, markering, understreg, bølget, gennemstreg, stempel, indsæt, frihånd, filvedhæftning. */
const NOTE_ANNOTATION_TYPES = new Set([1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 17]);


/** v1.25 gentest (D12): blækmaske for sidens noter, så en pennestregs ramme kun rammes på selve blækket. */
interface InkMask {
  key: string;
  vp: ViewportLike;
  width: number;
  height: number;
  /** 1 = notens blæk (forskel mellem siden med og uden noter). */
  ink: Uint8Array;
  /** Pennestregenes rektangler (PDF-brugerrum). */
  pens: Array<[number, number, number, number]>;
  /** Øvrige noters rektangler (PDF-brugerrum). */
  others: Array<[number, number, number, number]>;
}

function invertPoint(t: readonly number[], x: number, y: number): [number, number] {
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = t;
  const det = a * d - b * c || 1;
  const px = x - e;
  const py = y - f;
  return [(d * px - c * py) / det, (-b * px + a * py) / det];
}

function applyT(t: readonly number[], x: number, y: number): [number, number] {
  const [a = 1, b = 0, c = 0, d = 1, e = 0, f = 0] = t;
  return [a * x + c * y + e, b * x + d * y + f];
}

export class ViewerController {
  readonly events = new Emitter<ViewerEvents>();
  private readonly bus = new EventBus();
  private readonly link: PDFLinkService;
  private readonly finder: PDFFindController;
  private readonly viewer: PDFViewer;
  private readonly containerEl: HTMLDivElement;
  private readonly cleanups: Array<() => void> = [];
  /** Igangværende addStampFromDataUrl-kald (afgøres altid, også ved fejl); saveSnapshot venter på dem. */
  private readonly stampJobs = new Set<Promise<void>>();
  /** Stempler indsættes ét ad gangen, så STAMP-tilstandsskift aldrig flettes. */
  private stampQueue: Promise<void> = Promise.resolve();
  private doc: PDFDocumentProxy | null = null;
  private ui: EditorUIManagerLike | null = null;
  private generation = 0;
  private earlyTextClick: EarlyTextClick | null = null;
  private modSeq = 0;
  /** A2: fingeraftryk (pdf.js' annotationStorage-hash) for den senest gemte/åbnede tilstand. */
  private savedHash: string | null = null;
  /** A2: fingeraftryk pr. øjebliksbillede (seq -> hash), så markSaved kender det gemte indhold. */
  private readonly snapshotHashes = new Map<number, string | null>();
  private dirtyCheckQueued = false;
  private dirtyCheckModified = false;
  /** D6: udskudt tjek for en markering, der er opstået i Select-tilstand. */
  private staleSelectionTimer = 0;
  private openTicket = 0;
  private mode: number = ET.NONE;
  private encryptedDoc = false;
  private docPassword: string | null = null;
  private initialView: Partial<ViewState> | null = null;
  private textCache = new Map<number, string>();
  private state: EditorState = { dirty: false, canUndo: false, canRedo: false, hasSelection: false, tool: "select" };
  private findStatus: FindStatus = { query: "", phase: "idle", current: 0, total: 0 };
  /** Højst én genstart af en igangværende søgning efter skalaskift (E10). */
  private findRestartedFor: string | null = null;
  private findWatchTimer = 0;
  private findWatchTries = 0;
  /** v1.13: indhold ændret via indholdsredigering (ikke i annotationStorage); nulstilles kun af markSaved/close. */
  private contentDirty = false;
  private contentVersion = 0;
  /** v1.13: indholdsversion pr. øjebliksbillede (seq -> contentVersion). */
  private readonly snapshotContent = new Map<number, number>();
  /** v1.13 (#1): den indholdsversion, de indlæste bytes faktisk indeholder (gem bruger den). */
  private loadedContentVersion = 0;
  /** v1.13: noteværktøjer slået fra, mens sideindhold redigeres. */
  private annotationEditingOff = false;
  private penMode = false;
  /** v1.23: streg, brugeren sidst markerede med et klik, og tæller for sådanne valg. */
  private picked: EditorLike | null = null;
  private pickCount = 0;
  private penLayer: ReturnType<typeof attachPenLayer> | null = null;
  private params: ToolParams = { highlightColor: "#F2D57E", pen: loadPen("draw"), textColor: "#1F1D1A", textSize: 14 };

  /** `container` must be position:absolute with an inner `div.pdfViewer` (`viewerElement`). */
  constructor(container: HTMLDivElement, viewerElement: HTMLDivElement) {
    this.containerEl = container;
    this.link = new PDFLinkService({ eventBus: this.bus });
    this.finder = new PDFFindController({ eventBus: this.bus, linkService: this.link, updateMatchesCountOnProgress: true });
    this.viewer = new PDFViewer({
      container,
      viewer: viewerElement,
      eventBus: this.bus,
      linkService: this.link,
      findController: this.finder,
      annotationEditorMode: ET.NONE,
      annotationMode: AnnotationMode.ENABLE_FORMS,
      textLayerMode: 1,
      annotationEditorHighlightColors: HIGHLIGHT_OPTION,
      enablePermissions: false,
      removePageBorders: false,
      imageResourcesPath: PDF_IMAGES_PATH, // v1.27 (D29)
    });
    this.link.setViewer(this.viewer);

    this.listen<unknown>("pagesinit", () => this.applyInitialView());
    this.listen<{ pageNumber: number }>("pagechanging", (e) => this.events.emit("pagechange", { page: e.pageNumber, total: this.pagesCount }));
    this.listen<{ scale: number; presetValue?: string }>("scalechanging", (e) =>
      this.events.emit("scalechange", { scale: e.scale, preset: e.presetValue ?? null }),
    );
    this.listen<{ pagesRotation: number }>("rotationchanging", (e) => this.events.emit("rotationchange", { rotation: e.pagesRotation }));
    this.listen<unknown>("updateviewarea", () => {
      if (this.doc) this.events.emit("viewarea", this.getViewState());
    });
    this.listen<{ source?: { div?: HTMLElement } }>("annotationlayerrendered", (e) => fixAnnotationIcons(e.source?.div ?? container));
    this.listen("annotationeditorlayerrendered", () => this.earlyTextClick?.tryCreate());
    this.listen<{ mode: number }>("annotationeditormodechanged", (e) => { this.earlyTextClick?.onModeChanged(e.mode); this.earlyTextClick?.tryCreate(); });
    this.listen<{ uiManager: EditorUIManagerLike }>("annotationeditoruimanager", (e) => {
      this.ui = e.uiManager;
      this.watchCommands(e.uiManager);
    });
    const onEditorStates = (e: { details?: EditorStatesDetails }): void => {
      const details = e.details ?? {};
      this.setState({
        canUndo: details.hasSomethingToUndo ?? this.state.canUndo,
        canRedo: details.hasSomethingToRedo ?? this.state.canRedo,
        hasSelection: details.hasSelectedEditor ?? this.state.hasSelection,
      });
      this.scheduleDirtyCheck();
    };
    // A3: pdf.js 6.5 sender "editingstateschanged"; ældre versioner "annotationeditorstateschanged".
    this.listen("annotationeditorstateschanged", onEditorStates);
    this.listen("editingstateschanged", onEditorStates);
    // A2: fortryd/gentag/slet via værktøjslinje og testkroge.
    // D6: gentag/fortryd genopbygger og markerer editoren, også når redigeringslaget er slået fra.
    this.listen<unknown>("editingaction", () => {
      this.scheduleDirtyCheck();
      this.scheduleStaleSelectionCheck();
    });
    this.listen<{ mode: number }>("annotationeditormodechanged", (e) => {
      this.mode = e.mode;
      this.applyParamsFor(e.mode);
      if (e.mode !== ET.STAMP) this.setPenMode(false);
      if (e.mode !== ET.HIGHLIGHT) this.setMoveMode(false);
      this.setState({ tool: toolFromMode(e.mode, this.penMode, this.moveMode) });
    });
    this.listen<{ matchesCount: { current: number; total: number } }>("updatefindmatchescount", (e) =>
      this.setFind({ current: e.matchesCount.current, total: e.matchesCount.total }),
    );
    this.listen<{ state: number; matchesCount?: { current: number; total: number } }>("updatefindcontrolstate", (e) =>
      this.setFind({
        phase: PHASES[e.state] ?? "idle",
        current: e.matchesCount?.current ?? this.findStatus.current,
        total: e.matchesCount?.total ?? this.findStatus.total,
      }),
    );

    // Ø1: Ctrl+hjul zoomer om markøren. Musehjul (linje/side-delta eller stor pixel-delta): ét trin pr.
    // hændelse. Touchpad-knib (små pixel-deltaer): glidende zoom, samlet pr. animationsramme.
    // Hjul uden Ctrl ruller som før.
    let ctrlHeld = false;
    const trackCtrl = (e: KeyboardEvent): void => {
      ctrlHeld = e.ctrlKey;
    };
    const releaseCtrl = (): void => {
      ctrlHeld = false;
    };
    window.addEventListener("keydown", trackCtrl, true);
    window.addEventListener("keyup", trackCtrl, true);
    window.addEventListener("blur", releaseCtrl);
    this.cleanups.push(() => {
      window.removeEventListener("keydown", trackCtrl, true);
      window.removeEventListener("keyup", trackCtrl, true);
      window.removeEventListener("blur", releaseCtrl);
    });
    let pinchFactor = 1;
    let pinchOrigin: [number, number] = [0, 0];
    let pinchGen = -1;
    let pinchRaf = 0;
    let tickAcc = 0;
    let tickTime = 0;
    let tickGen = -1;
    const flushPinch = (): void => {
      pinchRaf = 0;
      if (!this.doc || pinchGen !== this.generation) {
        pinchFactor = 1;
        return;
      }
      const current = this.viewer.currentScale;
      // pdf.js runder til hele procent: små knib samles, til de giver et synligt skridt.
      if (Math.round(current * pinchFactor * 100) / 100 === current) return;
      const scaleFactor = pinchFactor;
      pinchFactor = 1;
      (this.viewer as unknown as ViewerExt).updateScale({ drawingDelay: 300, scaleFactor, origin: pinchOrigin });
    };
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey || !this.doc) return;
      e.preventDefault();
      if (e.deltaY === 0) return;
      const origin: [number, number] = [e.clientX, e.clientY];
      // Review M2: knib på touchpad kommer som ctrlKey-hjul UDEN fysisk nedtrykket Ctrl (som i pdf.js' app.js).
      // Med fysisk Ctrl er det et musehjul: altid ét trin, uanset Windows' rullehastighed.
      if (!ctrlHeld && e.deltaMode === WheelEvent.DOM_DELTA_PIXEL && Math.abs(e.deltaY) < 50) {
        if (pinchGen !== this.generation) pinchFactor = 1;
        pinchGen = this.generation;
        pinchFactor *= Math.exp(-e.deltaY / 100);
        pinchOrigin = origin;
        if (!pinchRaf) pinchRaf = requestAnimationFrame(flushPinch);
        return;
      }
      const ext = this.viewer as unknown as ViewerExt;
      // Review 3 (middel): fysisk Ctrl + små pixel-deltaer (touchpad-rulning, frit musehjul) samles op,
      // så ét trin kræver ca. 100 px (som pdf.js' _accumulateTicks). Store deltaer og linje/side-delta: ét trin.
      let dir = Math.sign(e.deltaY);
      if (e.deltaMode === WheelEvent.DOM_DELTA_PIXEL && Math.abs(e.deltaY) < 50) {
        const now = performance.now();
        if (now - tickTime > 300 || Math.sign(tickAcc) === -dir || tickGen !== this.generation) tickAcc = 0;
        tickTime = now;
        tickGen = this.generation;
        tickAcc += e.deltaY;
        if (Math.abs(tickAcc) < 100) return;
        dir = Math.sign(tickAcc);
        tickAcc -= dir * 100;
      } else {
        tickAcc = 0;
      }
      if (dir < 0) ext.increaseScale({ drawingDelay: 180, origin });
      else ext.decreaseScale({ drawingDelay: 180, origin });
    };
    container.addEventListener("wheel", onWheel, { passive: false });
    this.cleanups.push(() => {
      container.removeEventListener("wheel", onWheel);
      cancelAnimationFrame(pinchRaf);
    });

    // A2: pdf.js' tastaturgenveje (fortryd/gentag/slet) kalder prototypemetoder direkte og sender ikke
    // altid en hændelse (fx fortryd af en farveændring). Tjek gem-status, efter pdf.js har håndteret tasten.
    const onKeyDown = (e: KeyboardEvent): void => {
      if (!this.doc) return;
      const key = e.key.toLowerCase();
      const shortcut = (e.ctrlKey || e.metaKey) && (key === "z" || key === "y");
      if (shortcut || key === "delete" || key === "backspace") {
        const gen = this.generation;
        setTimeout(() => {
          if (gen !== this.generation) return;
          this.scheduleDirtyCheck();
          this.scheduleStaleSelectionCheck(); // review L2: pdf.js' egne genveje sender ikke altid en hændelse
        }, 0);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    this.cleanups.push(() => window.removeEventListener("keydown", onKeyDown, true));
    // A2 (review M3): fritekst under redigering kommer først i annotationStorage ved commit (blur).
    // Tjek ved hver indtastning, så ikke-committet tekst tæller som ikke gemt.
    const onInput = (): void => this.scheduleDirtyCheck();
    container.addEventListener("input", onInput, true);
    this.cleanups.push(() => container.removeEventListener("input", onInput, true));

    // D6: pdf.js fokuserer (og dermed markerer) en editor, når den genopbygges ved gentag/fortryd – også
    // når redigeringslaget er slået fra. I Select-tilstand (NONE) fjernes en sådan markering igen.
    // Boble-fase + udskudt tjek: pdf.js' egen focusin på editorens div har kørt først.
    const onFocusIn = (e: FocusEvent): void => {
      if (this.mode !== ET.NONE || !this.doc) return;
      const target = e.target;
      if (target instanceof HTMLElement && target !== container && target.closest(".annotationEditorLayer")) this.scheduleStaleSelectionCheck();
    };
    container.addEventListener("focusin", onFocusIn);
    this.cleanups.push(() => {
      container.removeEventListener("focusin", onFocusIn);
      window.clearTimeout(this.staleSelectionTimer);
    });
    // D6: Esc fjerner altid markeringen, men sletter aldrig noget. Boble-fase + setTimeout, så pdf.js
    // håndterer Esc først. Ikke i tekstfelter (deres egen Esc) og ikke i dialoger (Modal lukker på Esc).
    const onEscape = (e: KeyboardEvent): void => {
      if (e.key !== "Escape" || e.isComposing || !this.doc) return;
      const focused = document.activeElement;
      if (isTextEntry(e.target) || isTextEntry(focused)) return;
      if ((e.target instanceof Element && e.target.closest(".modal")) || focused?.closest(".modal")) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      const gen = this.generation;
      window.setTimeout(() => {
        if (gen === this.generation) this.unselectEditors();
      }, 0);
    };
    window.addEventListener("keydown", onEscape);
    this.cleanups.push(() => window.removeEventListener("keydown", onEscape));
    // Ø7 (v1.08): hold mellemrum nede = flyt dokumentet med musen.
    this.cleanups.push(attachSpacePan(container, () => Boolean(this.doc)));
    this.penLayer = attachPenLayer(container, {
      settings: () => this.params.pen,
      page: (div) => this.penPage(div),
      deselect: () => this.unselectEditors(),
      selectAt: (x, y) => this.selectStampAt(x, y),
      busy: () => this.stampJobs.size > 0,
      commit: (pageIndex, stroke) => this.commitStroke(pageIndex, stroke),
    });
    this.cleanups.push(() => this.penLayer?.detach());
    // v1.23 (Esters D1): pennestreger markeres med bj-pen-stroke, så «Alt text» skjules på dem.
    this.cleanups.push(watchPenStrokes(container));
    // v1.26 (D19): værktøjslinjen til en valgt annotation holdes fri af .tool-pill og beskeder.
    this.cleanups.push(watchEditorToolbar(container));
    // v1.23: fortryd/gentag lige efter et pennestrøg venter på strøget (ellers rammer pdf.js den forrige).
    const onPendingUndo = (e: KeyboardEvent): void => {
      if (!this.stampJobs.size || !(e.ctrlKey || e.metaKey) || e.altKey || isTextEntry(e.target)) return;
      const key = e.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (key === "y" || e.shiftKey) this.redo();
      else this.undo();
    };
    window.addEventListener("keydown", onPendingUndo, true);
    this.cleanups.push(() => window.removeEventListener("keydown", onPendingUndo, true));

    // v1.10 (Ø7 R10, årsag A): klik med tekstværktøjet, før sidens redigeringslag er klar, gemmes og udføres, når laget er klar.
    this.earlyTextClick = new EarlyTextClick(
      container,
      () => this.ui as unknown as UiLike | null,
      () => Boolean(this.doc) && (this.ui?.getMode?.() ?? this.mode) === ET.FREETEXT,
    );
    this.cleanups.push(this.earlyTextClick.attach());

    let raf = 0;
    let lastBoxW = -1;
    let lastBoxH = -1;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      // Windows kan sende ResizeObserver uden reel størrelsesændring; et unødigt skalaskift
      // midt i en søgning kan efterlade pdf.js' FindController i «pending» uden resultat (E10).
      // D6: mål kant-boksen (border box), som ikke ændrer sig, når rullebjælker kommer og går.
      // Indholdsboksen skrumper, når en vandret rullebjælke vises, og en ny «tilpas bredde» ud fra den
      // aktuelle side gav ved blandede ekstreme formater en løkke, hvor miniaturerne aldrig blev tegnet.
      const bb = entry.borderBoxSize?.[0];
      const w = Math.round(bb ? bb.inlineSize : container.offsetWidth);
      const h = Math.round(bb ? bb.blockSize : container.offsetHeight);
      if (w === lastBoxW && h === lastBoxH) return;
      lastBoxW = w;
      lastBoxH = h;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (!this.doc) return;
        const v = this.viewer.currentScaleValue;
        if (!PRESETS.has(v)) return;
        const before = this.viewer.currentScale;
        this.viewer.currentScaleValue = v;
        const q = this.findStatus.query;
        const scaleChanged = Math.abs(this.viewer.currentScale - before) > 1e-4;
        if (q && this.findStatus.phase === "pending" && scaleChanged && this.findRestartedFor !== q) {
          this.findRestartedFor = q;
          this.find(q, { resume: true });
        }
      });
    });
    observer.observe(container, { box: "border-box" });
    this.cleanups.push(() => {
      observer.disconnect();
      cancelAnimationFrame(raf);
    });
  }

  // ---- part C accessors ----
  get pdfDocument(): PDFDocumentProxy | null { return this.doc; }
  get pdfViewer(): PDFViewer { return this.viewer; }
  get eventBus(): EventBus { return this.bus; }
  /** null until pdf.js created the annotation editor UI manager for the open document. */
  get uiManager(): EditorUIManagerLike | null { return this.ui; }
  get container(): HTMLDivElement { return this.containerEl; }
  get currentPageNumber(): number { return this.doc ? this.viewer.currentPageNumber : 0; }
  get pagesRotation(): number { return this.viewer.pagesRotation; }
  get pagesCount(): number { return this.doc ? this.viewer.pagesCount : 0; }
  get currentScale(): number { return this.doc ? this.viewer.currentScale : 1; }
  get editorState(): EditorState { return { ...this.state }; }
  get toolParams(): ToolParams { return { ...this.params }; }
  get encrypted(): boolean { return this.encryptedDoc; }
  /** In-memory only; needed to reload encrypted output (print). */
  get password(): string | null { return this.docPassword; }
  get editorMode(): number { return this.mode; }
  isDirty(): boolean { return this.state.dirty; }
  /**
   * v1.09 (E9): svaret, når hovedprocessen spørger ved lukning. Beregnes synkront nu og her (ikke via React
   * eller en ventende microtask), så en ændring lige før lukningen altid tæller; ikke-committet fritekst tæller med.
   */
  hasUnsavedChanges(): boolean {
    if (!this.doc) return false;
    this.recomputeDirty(this.dirtyCheckModified);
    return this.state.dirty || this.contentDirty || this.hasUncommittedText() || this.stampJobs.size > 0;
  }
  onDocumentChange(cb: (doc: PDFDocumentProxy | null) => void): () => void {
    return this.events.on("documentchange", (e) => cb(e.doc));
  }

  getPageView(pageIndex: number): PageViewLike | null {
    if (!this.doc || pageIndex < 0 || pageIndex >= this.viewer.pagesCount) return null;
    return (this.viewer.getPageView(pageIndex) as unknown as PageViewLike | undefined) ?? null;
  }

  // ---- document lifecycle ----
  /** Opens `bytes` (ownership transfers to the pdf.js worker). Throws PasswordCancelledError / AbortError / StaleOperationError. */
  async open(bytes: Uint8Array, options: OpenOptions): Promise<PDFDocumentProxy> {
    const ticket = ++this.openTicket;
    await this.close();
    // Review-fund 8: en nyere åbning eller afbrydelse under close() gør denne åbning forældet.
    if (ticket !== this.openTicket) throw new StaleOperationError();
    if (options.signal?.aborted) throw abortError();
    const gen = this.generation;
    const auth = { password: null as string | null, cancelled: false };
    const task = pdfjsLib.getDocument({ data: bytes, ...PDF_ASSET_OPTIONS });
    const cancel = (): void => {
      auth.cancelled = true;
      void task.destroy();
    };
    options.signal?.addEventListener("abort", cancel, { once: true });
    task.onPassword = (update: (pw: string) => void, reason: number) => {
      const kind: PasswordReason = reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD ? "incorrect" : "need";
      options.requestPassword(kind).then((pw) => {
        if (pw === null || gen !== this.generation) return cancel();
        auth.password = pw;
        update(pw);
      }, cancel);
    };
    let doc: PDFDocumentProxy;
    try {
      doc = await task.promise;
    } catch (err) {
      if (options.signal?.aborted) throw abortError();
      if (auth.cancelled) throw new PasswordCancelledError();
      throw err;
    } finally {
      options.signal?.removeEventListener("abort", cancel);
    }
    if (gen !== this.generation || options.signal?.aborted) {
      void task.destroy();
      throw new StaleOperationError();
    }
    this.doc = doc;
    this.docPassword = auth.password;
    this.encryptedDoc = auth.password !== null;
    this.initialView = options.initialView ?? null;
    this.mode = ET.NONE;
    this.state = { dirty: false, canUndo: false, canRedo: false, hasSelection: false, tool: "select" };
    this.savedHash = "";
    this.snapshotHashes.clear();
    this.loadedContentVersion = this.contentVersion;
    const storage = doc.annotationStorage as unknown as ModifiedHooks;
    // modSeq bruges stadig til gem-konflikter (review-fund 1); gem-status afgøres af fingeraftrykket (A2).
    storage.onSetModified = () => {
      this.modSeq++;
      this.scheduleDirtyCheck(true);
    };
    storage.onResetModified = null; // Folios gem-status nulstilles kun af markSaved(seq)
    this.watchStorage(doc.annotationStorage);
    const inited = this.waitForEvent<unknown>("pagesinit", () => true, 30_000);
    this.viewer.setDocument(doc);
    this.link.setDocument(doc, null);
    // D-K1: FindController får dokumentet af PDFViewer selv, når første side er tegnet. Et ekstra, tidligt
    // finder.setDocument(doc) her gjorde, at PDFViewers eget kald bagefter nulstillede FindController
    // (#reset) og smed en søgning væk, der var startet i mellemtiden; status blev hængende i «pending».
    // En søgning før det tidspunkt venter i FindController selv, til dokumentet er klar.
    this.events.emit("documentchange", { doc });
    await inited.catch(() => undefined);
    if (this.doc === doc && gen === this.generation) {
      // A2: udgangspunktet for gem-status er dokumentet, som det blev åbnet (normalt "").
      this.savedHash = this.fingerprint() ?? "";
      this.state = { ...this.state, dirty: false };
    }
    this.emitState();
    return doc;
  }

  /** Closes the document; cancels in-flight opens and async work of the previous generation. */
  async close(): Promise<void> {
    this.clearFreeze();
    this.setPenMode(false);
    this.generation++;
    this.autoSwitch = this.autoSwitching = null;
    this.inkMasks.clear();
    this.inkPending.clear();
    this.earlyTextClick?.clear();
    // Review D1/D2 fund 5: et hængende stempeljob fra det gamle dokument må ikke blokere det nye.
    this.stampQueue = Promise.resolve();
    this.stampJobs.clear();
    this.savedHash = null;
    this.snapshotHashes.clear();
    this.dirtyCheckQueued = false;
    this.dirtyCheckModified = false;
    this.contentDirty = false;
    this.snapshotContent.clear();
    this.loadedContentVersion = this.contentVersion;
    this.annotationEditingOff = false;
    const doc = this.doc;
    if (!doc) return;
    this.doc = null;
    this.ui = null;
    this.docPassword = null;
    this.encryptedDoc = false;
    this.textCache.clear();
    const storage = doc.annotationStorage as unknown as ModifiedHooks;
    storage.onSetModified = null;
    storage.onResetModified = null;
    detach(this.finder);
    detach(this.viewer);
    detach(this.link);
    this.findStatus = { query: "", phase: "idle", current: 0, total: 0 };
    this.state = { dirty: false, canUndo: false, canRedo: false, hasSelection: false, tool: "select" };
    this.events.emit("documentchange", { doc: null });
    this.emitState();
    this.events.emit("findstate", { ...this.findStatus });
    await doc.loadingTask.destroy();
  }

  // ---- v1.13: indholdsredigering (levering 1) ----
  /** Kopi af de bytes, pdf.js har indlæst (uden noter, der kun findes i annotationStorage). */
  async currentBytes(): Promise<Uint8Array> {
    return new Uint8Array(await this.requireDoc().getData());
  }
  /** v1.27 (D17): billige tegn på beskyttelse, signatur eller XFA. */
  async docSignals(): Promise<DocSignals> {
    const doc = this.requireDoc();
    const { encrypted, info } = await isEncryptedDoc(doc);
    const s: DocSignals = {
      encrypted: encrypted || this.encryptedDoc,
      passwordRequired: this.encryptedDoc,
      xfa: info.IsXFAPresent === true,
      sigFlag: info.IsSignaturesPresent === true,
      form: info.IsAcroFormPresent === true,
      byteRange: false,
    };
    if (!s.sigFlag) s.byteRange = hasByteRangeName(await doc.getData());
    return s;
  }

  /**
   * v1.27 (D17): måler de bytes, der skal skrives. Uden ændringer skrives den åbnede fil uændret.
   * Kaster, hvis resultatet ikke kan åbnes igen med samme adgangskode og sidetal.
   */
  async measureOutput(bytes: Uint8Array, changed: boolean): Promise<{ bytes: Uint8Array; facts: OutputFacts }> {
    const doc = this.requireDoc();
    const base = new Uint8Array(await doc.getData());
    const out = changed ? bytes : base;
    const incremental = startsWith(out, base);
    let passwordRequired = false;
    let encrypted = false;
    const task = pdfjsLib.getDocument({ data: out.slice(), ...PDF_ASSET_OPTIONS });
    let tried = false;
    task.onPassword = (update: (pw: string) => void) => {
      passwordRequired = true;
      if (tried || this.docPassword === null) { void task.destroy(); return; }
      tried = true;
      update(this.docPassword);
    };
    try {
      const check = await task.promise;
      if (check.numPages !== doc.numPages) throw new Error("The new file did not pass the check. The original file is unchanged.");
      encrypted = passwordRequired || (await isEncryptedDoc(check)).encrypted;
    } finally {
      void task.destroy();
    }
    return { bytes: out, facts: { changed: changed && !(incremental && out.length === base.length), incremental, passwordRequired, encrypted } };
  }
  /** True, når visningen har noter/formularværdier, som ikke findes i de indlæste bytes (også gemte, ikke genindlæste). */
  hasPendingAnnotations(): boolean {
    if (!this.doc) return false;
    return this.fingerprint() !== "" || this.hasUncommittedText();
  }
  /**
   * Indholdet er ændret uden for pdf.js; hasUnsavedChanges() er sand indtil markSaved().
   * Returnerer en funktion, der fortryder markeringen, hvis ændringen afvises uden at røre dokumentet.
   */
  markContentDirty(): () => void {
    if (!this.doc) return () => undefined;
    const wasContentDirty = this.contentDirty;
    const wasDirty = this.state.dirty;
    this.contentDirty = true;
    const version = ++this.contentVersion;
    this.modSeq++;
    if (!this.state.dirty) this.setState({ dirty: true });
    return () => {
      // Er der sket andet imens, bliver dokumentet ved med at være ændret.
      if (wasContentDirty || this.contentVersion !== version) return;
      this.contentDirty = false;
      if (!wasDirty) this.setState({ dirty: false });
      this.recomputeDirty(false);
    };
  }
  /** v1.13 (#1): tæller for indholdsændringer; EditController læser den, før bytes til genindlæsning hentes. */
  getContentVersion(): number {
    return this.contentVersion;
  }
  /** v1.13 (#3): venter på stempler, der er ved at blive indsat, og committer fritekst, så alt ligger i annotationStorage. */
  async settleAnnotations(): Promise<void> {
    const doc = this.doc;
    if (!doc) return;
    await this.waitForStampImages(doc);
    const active = document.activeElement;
    if (active instanceof HTMLElement && this.containerEl.contains(active)) active.blur(); // commit free text
    this.unselectEditors();
  }
  /** false = pdf.js' redigeringstilstand NONE, og noteværktøjer kan ikke vælges. */
  async setAnnotationEditing(enabled: boolean): Promise<void> {
    if (!enabled) this.toolEpoch++;
    this.annotationEditingOff = !enabled;
    if (enabled || !this.doc) return;
    this.unselectEditors();
    await this.setEditorMode(ET.NONE).catch(() => undefined);
  }

  /**
   * D12: blækmaske for siden. Siden tegnes lille (højst ca. 1,5 px pr. pt) med og uden noter; forskellen er noternes blæk.
   * Pennestreger kendes på alt-teksten «Drawing» i strukturtræet.
   */
  private readonly inkMasks = new Map<number, InkMask>();
  /** Opus gentest 1: igangværende beregninger deles, så samme side ikke tegnes flere gange samtidig. */
  private readonly inkPending = new Map<number, Promise<InkMask | null>>();
  /** Kun én maske beregnes ad gangen, så mange sider med pennestreger ikke tegnes parallelt. */
  private inkQueue: Promise<unknown> = Promise.resolve();
  private inkMask(pageIndex: number): Promise<InkMask | null> {
    const running = this.inkPending.get(pageIndex);
    if (running) return running;
    const job = this.inkQueue.then(() => this.computeInkMask(pageIndex)).finally(() => {
      if (this.inkPending.get(pageIndex) === job) this.inkPending.delete(pageIndex);
    });
    this.inkPending.set(pageIndex, job);
    this.inkQueue = job.catch(() => undefined);
    return job;
  }
  private async computeInkMask(pageIndex: number): Promise<InkMask | null> {
    const doc = this.requireDoc();
    const gen = this.generation;
    const page = await doc.getPage(pageIndex + 1);
    const annots = (await page.getAnnotations()) as Array<{ id?: string; rect?: number[]; annotationType?: number }>;
    const notes = annots.filter((a) => a.annotationType === undefined || NOTE_ANNOTATION_TYPES.has(a.annotationType));
    const key = `${gen}|` + notes.map((a) => `${a.id ?? ""}:${(a.rect ?? []).map((v) => v.toFixed(2)).join(",")}`).join("|");
    const cached = this.inkMasks.get(pageIndex);
    if (cached && cached.key === key) {
      // LRU: senest brugte sidst.
      this.inkMasks.delete(pageIndex);
      this.inkMasks.set(pageIndex, cached);
      return cached;
    }
    const drawing = new Set<string>();
    try {
      const tree = (await page.getStructTree()) as { alt?: string; children?: unknown[] } | null;
      const walk = (n: { alt?: string; children?: unknown[]; type?: string; id?: string } | null): void => {
        if (!n) return;
        if (n.type === "annotation" && typeof n.id === "string") return;
        for (const c of (n.children ?? []) as Array<{ alt?: string; children?: unknown[]; type?: string; id?: string }>) {
          if (c.type === "annotation" && typeof c.id === "string") {
            if (n.alt === "Drawing") drawing.add(c.id.replace(/^pdfjs_internal_id_/, ""));
          } else walk(c);
        }
      };
      walk(tree);
    } catch {
      // Uden strukturtræ behandles alle noter som hidtil (hele rammen tæller).
    }
    const pens: Array<[number, number, number, number]> = [];
    const others: Array<[number, number, number, number]> = [];
    for (const a of notes) {
      const r = a.rect;
      if (!r || r.length !== 4) continue;
      const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = r;
      (a.id && drawing.has(a.id) ? pens : others).push([Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)]);
    }
    if (!pens.length) {
      const empty: InkMask = { key, vp: page.getViewport({ scale: 1 }) as unknown as ViewportLike, width: 0, height: 0, ink: new Uint8Array(0), pens, others };
      if (gen === this.generation) this.storeInkMask(pageIndex, empty);
      return empty;
    }
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(1.5, Math.sqrt(4_000_000 / Math.max(1, base.width * base.height)));
    const vp = page.getViewport({ scale });
    const width = Math.max(1, Math.ceil(vp.width));
    const height = Math.max(1, Math.ceil(vp.height));
    const render = async (annotationMode: number): Promise<Uint8ClampedArray> => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      try {
        if (!ctx) throw new Error("Canvas is unavailable.");
        await page.render({ canvas, canvasContext: ctx, viewport: vp, annotationMode } as unknown as Parameters<PDFPageProxy["render"]>[0]).promise;
        return ctx.getImageData(0, 0, width, height).data;
      } finally {
        canvas.width = canvas.height = 0;
      }
    };
    // Én tegning ad gangen.
    const withNotes = await render(AnnotationMode.ENABLE);
    const without = await render(AnnotationMode.DISABLE);
    const ink = new Uint8Array(width * height);
    for (let i = 0, p = 0; i < ink.length; i++, p += 4) {
      const diff = Math.abs(withNotes[p]! - without[p]!) + Math.abs(withNotes[p + 1]! - without[p + 1]!) + Math.abs(withNotes[p + 2]! - without[p + 2]!) + Math.abs(withNotes[p + 3]! - without[p + 3]!);
      if (diff > 24) ink[i] = 1;
    }
    const mask: InkMask = { key, vp: vp as unknown as ViewportLike, width, height, ink, pens, others };
    if (gen === this.generation) this.storeInkMask(pageIndex, mask);
    return mask;
  }

  /**
   * D12: rammer punktet (PDF-brugerrum) en note? Inde i en pennestregs ramme tæller kun selve blækket,
   * så tekst inde i en tegnet ramme kan markeres i «Vælg». Andre noter rammes som hidtil i hele rammen.
   */
  async annotationHitPdf(pageIndex: number, x: number, y: number, slackPt = 2, editableOnly = false): Promise<boolean> {
    let rects: Array<[number, number, number, number]> = [];
    try {
      rects = await this.getAnnotationRects(pageIndex, editableOnly);
    } catch {
      return false;
    }
    const inside = rects.filter((r) => x >= r[0] - slackPt && x <= r[2] + slackPt && y >= r[1] - slackPt && y <= r[3] + slackPt);
    if (!inside.length) return false;
    let mask: InkMask | null = null;
    try {
      mask = await this.inkMask(pageIndex);
    } catch {
      return true;
    }
    if (!mask || !mask.pens.length) return true;
    const inPen = (r: [number, number, number, number]): boolean => mask!.pens.some((p) => Math.abs(p[0] - r[0]) < 0.01 && Math.abs(p[1] - r[1]) < 0.01 && Math.abs(p[2] - r[2]) < 0.01 && Math.abs(p[3] - r[3]) < 0.01);
    if (inside.some((r) => !inPen(r))) return true;
    const [mx, my] = applyT(mask.vp.transform, x, y);
    const rad = Math.max(2, Math.ceil((slackPt + 2) * (mask.vp.scale || 1)));
    const cx = Math.round(mx);
    const cy = Math.round(my);
    for (let yy = cy - rad; yy <= cy + rad; yy++) {
      if (yy < 0 || yy >= mask.height) continue;
      for (let xx = cx - rad; xx <= cx + rad; xx++) {
        if (xx < 0 || xx >= mask.width) continue;
        if (mask.ink[yy * mask.width + xx]) return true;
      }
    }
    return false;
  }

  private storeInkMask(pageIndex: number, mask: InkMask): void {
    this.inkMasks.delete(pageIndex);
    this.inkMasks.set(pageIndex, mask);
    // Højst 8 sider gemmes (en maske kan fylde op til 4 MB).
    while (this.inkMasks.size > 8) {
      const oldest = this.inkMasks.keys().next().value;
      if (oldest === undefined) break;
      this.inkMasks.delete(oldest);
    }
  }

  async prepareAnnotationInk(pageIndex: number): Promise<void> {
    await this.inkMask(pageIndex).catch(() => null);
  }

  /** D12: som annotationHitPdf, men kun ud fra den klargjorte maske; undefined hvis den ikke er klar. */
  annotationHitSync(pageIndex: number, x: number, y: number, slackPt = 2): boolean | undefined {
    const mask = this.inkMasks.get(pageIndex);
    if (!mask) return undefined;
    if (!mask.pens.length) return true;
    const inPenRect = mask.pens.some((r) => x >= r[0] - slackPt && x <= r[2] + slackPt && y >= r[1] - slackPt && y <= r[3] + slackPt);
    if (!inPenRect) return true;
    // Ligger punktet også i en anden note (ikke pennestreg), tæller hele den ramme.
    if (mask.others.some((r) => x >= r[0] - slackPt && x <= r[2] + slackPt && y >= r[1] - slackPt && y <= r[3] + slackPt)) return true;
    const [mx, my] = applyT(mask.vp.transform, x, y);
    const rad = Math.max(2, Math.ceil((slackPt + 2) * (mask.vp.scale || 1)));
    const cx = Math.round(mx);
    const cy = Math.round(my);
    for (let yy = cy - rad; yy <= cy + rad; yy++) {
      if (yy < 0 || yy >= mask.height) continue;
      for (let xx = cx - rad; xx <= cx + rad; xx++) {
        if (xx < 0 || xx >= mask.width) continue;
        if (mask.ink[yy * mask.width + xx]) return true;
      }
    }
    return false;
  }

  /** Noternes rektangler (PDF-brugerrum, normaliseret til venstre, bund, højre, top). */
  async getAnnotationRects(pageIndex: number, editableOnly = false): Promise<Array<[number, number, number, number]>> {
    const page = await this.requireDoc().getPage(pageIndex + 1);
    const annots = (await page.getAnnotations()) as Array<{ rect?: number[]; annotationType?: number; isEditable?: boolean }>;
    const out: Array<[number, number, number, number]> = [];
    for (const a of annots) {
      // v1.27 (D30): kun annoteringer, pdf.js kan gøre til en editor. Noter, figurer og låste annoteringer tæller ikke.
      if (editableOnly && a.isEditable !== true) continue;
      // v1.14: kun egentlige noter. Links, pop-ups og formularfelter ligger ofte oven på tekst og er ikke noter.
      if (a.annotationType !== undefined && !NOTE_ANNOTATION_TYPES.has(a.annotationType)) continue;
      const r = a.rect;
      if (!r || r.length !== 4 || !r.every(Number.isFinite)) continue;
      const [x1 = 0, y1 = 0, x2 = 0, y2 = 0] = r;
      out.push([Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)]);
    }
    return out;
  }
  /** pageIndex er 0-baseret. */
  onPageRendered(cb: (pageIndex: number) => void): () => void {
    const fn = (e: { pageNumber: number }): void => cb(e.pageNumber - 1);
    this.bus.on("pagerendered", fn);
    return () => this.bus.off("pagerendered", fn);
  }

  // v1.14 (RED-042, A1): dobbeltbuffer ved genindlæsning. Før PDF.js skifter dokument, lægges et stillbillede af de
  // tegnede sider oven på visningen; det fjernes, når de nye sider er tegnet. Så blinker siden ikke hvidt.
  private freezeEl: HTMLDivElement | null = null;
  private freezeTimer = 0;
  private freezeOff: (() => void) | null = null;
  private frozenPages = new Set<number>();

  /** Fjerner stillbilledet (idempotent). */
  clearFreeze(): void {
    window.clearTimeout(this.freezeTimer);
    this.freezeOff?.();
    this.freezeOff = null;
    if (this.freezeEl) {
      // Frigiv lærredernes hukommelse med det samme (som pdf.js selv gør).
      for (const cv of Array.from(this.freezeEl.querySelectorAll("canvas"))) {
        cv.width = 0;
        cv.height = 0;
      }
      this.freezeEl.remove();
    }
    this.freezeEl = null;
    this.frozenPages = new Set();
  }

  /**
   * Lægger stillbilledet. Findes det allerede (hurtige redigeringer, flere genindlæsninger i træk), genbruges det: de nye
   * sider er endnu ikke tegnet og må ikke fotograferes (review M1). Kun lærredet kopieres; HTML-lag (formularfelter,
   * åbne tekstbokse) forsvinder kortvarigt (review L3, kendt og acceptabelt).
   */
  private freezePages(): void {
    if (this.freezeEl) {
      this.armFreeze(this.freezeEl, new Set(this.frozenPages));
      return;
    }
    const c = this.containerEl;
    const cRect = c.getBoundingClientRect();
    const layer = document.createElement("div");
    layer.className = "bj-freeze";
    layer.setAttribute("aria-hidden", "true");
    layer.style.cssText = "position:absolute;left:0;top:0;width:100%;height:0;pointer-events:none;z-index:50;";
    const waiting = new Set<number>();
    for (const page of Array.from(c.querySelectorAll<HTMLElement>(".page[data-page-number]"))) {
      const canvas = page.querySelector<HTMLCanvasElement>("canvas");
      if (!canvas || canvas.width === 0 || canvas.height === 0) continue;
      if (page.classList.contains("loadingIcon") || page.querySelector(".loadingIcon") || canvas.hidden) continue; // kun færdigtegnede sider (review 1)
      const r = page.getBoundingClientRect();
      if (r.bottom < cRect.top || r.top > cRect.bottom) continue; // kun synlige sider
      const cr = canvas.getBoundingClientRect();
      const copy = document.createElement("canvas");
      copy.width = canvas.width;
      copy.height = canvas.height;
      const g = copy.getContext("2d");
      if (!g) continue;
      try {
        g.drawImage(canvas, 0, 0);
      } catch {
        continue;
      }
      // Samme filter som det, siden faktisk har (fx nattelæsning) – samlet fra lærredet op til containeren (review M4).
      const filters: string[] = [];
      for (let el: HTMLElement | null = canvas; el && el !== c; el = el.parentElement) {
        const f = getComputedStyle(el).filter;
        if (f && f !== "none") filters.push(f); // inderste først, som CSS anvender dem
      }
      copy.style.cssText = "position:absolute;background:#fff;box-shadow:none;" +
        (filters.length ? "filter:" + filters.join(" ") + ";" : "") +
        "left:" + (cr.left - cRect.left - c.clientLeft + c.scrollLeft) + "px;top:" + (cr.top - cRect.top - c.clientTop + c.scrollTop) + "px;" +
        "width:" + cr.width + "px;height:" + cr.height + "px;";
      layer.appendChild(copy);
      waiting.add(Number(page.dataset.pageNumber));
    }
    if (waiting.size === 0) return;
    c.appendChild(layer);
    this.freezeEl = layer;
    this.frozenPages = new Set(waiting);
    this.armFreeze(layer, waiting);
  }

  private armFreeze(layer: HTMLDivElement, waiting: Set<number>): void {
    window.clearTimeout(this.freezeTimer);
    this.freezeOff?.();
    const c = this.containerEl;
    const release = (): void => {
      // To billedrammer, så den nye tegning er malet, før stillbilledet forsvinder.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (this.freezeEl === layer) this.clearFreeze();
      }));
    };
    const onRendered = (e: { pageNumber: number }): void => {
      waiting.delete(e.pageNumber);
      if (waiting.size === 0) release();
    };
    // Sider, der ikke findes i det nye dokument, kommer aldrig (review M3).
    const onInit = (): void => {
      const n = this.pagesCount;
      if (n <= 0) return;
      for (const p of Array.from(waiting)) if (p > n) waiting.delete(p);
      if (waiting.size === 0) release();
    };
    // Brugeren må aldrig klikke i et billede, der ikke er sandt (review M3).
    const onUser = (e: Event): void => {
      if (e instanceof KeyboardEvent && ["Shift", "Control", "Alt", "Meta"].includes(e.key)) return;
      this.clearFreeze();
    };
    this.bus.on("pagerendered", onRendered);
    this.bus.on("pagesinit", onInit);
    c.addEventListener("pointerdown", onUser, true);
    c.addEventListener("keydown", onUser, true);
    this.freezeOff = () => {
      this.bus.off("pagerendered", onRendered);
      this.bus.off("pagesinit", onInit);
      c.removeEventListener("pointerdown", onUser, true);
      c.removeEventListener("keydown", onUser, true);
    };
    this.freezeTimer = window.setTimeout(() => {
      if (this.freezeEl === layer) this.clearFreeze();
    }, 8000);
  }

  /**
   * v1.13: indlæser nye bytes i samme visning (side, zoom, drejning, sidevisning og rulning bevares).
   * Ugemt-status bevares; søgning genudsendes efter første tegning, så FindController kun får dokumentet
   * én gang (af PDFViewer). Afgøres, når den aktuelle side er tegnet (højst 10 s).
   */
  async reloadBytes(bytes: Uint8Array, version?: number): Promise<void> {
    const old = this.requireDoc();
    const gen = this.generation;
    const task = pdfjsLib.getDocument({
      data: bytes.slice(), ...PDF_ASSET_OPTIONS, ...(this.docPassword !== null ? { password: this.docPassword } : {}),
    });
    let doc: PDFDocumentProxy;
    try {
      doc = await task.promise;
    } catch (err) {
      void task.destroy();
      throw err;
    }
    if (gen !== this.generation || this.doc !== old) {
      void task.destroy();
      throw new StaleOperationError();
    }
    const view = this.getViewState();
    const query = this.findStatus.query;
    // Ugemte noter er nu bagt ind i bytes: de tæller fremover som ugemt indhold.
    const preVersion = this.contentVersion;
    if (this.state.dirty && !this.contentDirty) {
      this.contentDirty = true;
      this.contentVersion++;
      this.modSeq++;
    }
    // #1: `version` er den version, bytes blev hentet for; nyere ændringer er endnu ikke i visningen.
    this.loadedContentVersion = version === undefined || version === preVersion ? this.contentVersion : version;
    const nextGen = ++this.generation;
    this.earlyTextClick?.clear();
    this.stampQueue = Promise.resolve();
    this.stampJobs.clear();
    this.snapshotHashes.clear();
    this.dirtyCheckQueued = false;
    this.dirtyCheckModified = false;
    this.textCache.clear();
    window.clearTimeout(this.findWatchTimer);
    const oldStorage = old.annotationStorage as unknown as ModifiedHooks;
    oldStorage.onSetModified = null;
    oldStorage.onResetModified = null;
    this.doc = doc;
    this.ui = null;
    this.mode = ET.NONE;
    this.initialView = view;
    this.savedHash = "";
    this.state = { dirty: this.contentDirty, canUndo: false, canRedo: false, hasSelection: false, tool: "select" };
    const storage = doc.annotationStorage as unknown as ModifiedHooks;
    storage.onSetModified = () => {
      this.modSeq++;
      this.scheduleDirtyCheck(true);
    };
    storage.onResetModified = null;
    this.watchStorage(doc.annotationStorage);
    const inited = this.waitForEvent<unknown>("pagesinit", () => true, 30_000);
    const rendered = this.waitForEvent<{ pageNumber: number }>("pagerendered", (e) => e.pageNumber === view.page, 10_000);
    detach(this.finder);
    this.freezePages();
    try {
      this.viewer.setDocument(doc);
    } catch (err) {
      this.clearFreeze(); // review M2
      throw err;
    }
    this.link.setDocument(doc, null);
    void old.loadingTask.destroy();
    this.events.emit("documentchange", { doc });
    await inited.catch(() => undefined);
    if (this.doc === doc && nextGen === this.generation) this.savedHash = this.fingerprint() ?? "";
    this.emitState();
    await rendered.catch(() => undefined);
    if (query && this.doc === doc && nextGen === this.generation) {
      // D-K1: PDFViewer har givet FindController dokumentet; søgningen genudsendes først nu.
      await yieldToUi();
      if (this.doc === doc && nextGen === this.generation) this.find(query);
    }
  }

  async destroy(): Promise<void> {
    await this.close();
    this.cleanups.splice(0).forEach((fn) => fn());
    this.events.clear();
  }

  // ---- navigation & view ----
  getViewState(): ViewState {
    const v = this.viewer.currentScaleValue;
    return {
      page: this.currentPageNumber || 1,
      scale: PRESETS.has(v) ? v : Number(v) || 1,
      rotation: this.viewer.pagesRotation,
      spread: this.viewer.spreadMode === 1,
      scrollTop: this.containerEl.scrollTop,
      scrollLeft: this.containerEl.scrollLeft,
    };
  }
  goToPage(page: number): void {
    if (this.doc) this.viewer.currentPageNumber = Math.min(Math.max(1, Math.round(page)), this.pagesCount);
  }
  nextPage(): void { if (this.doc) this.viewer.nextPage(); }
  previousPage(): void { if (this.doc) this.viewer.previousPage(); }
  /** Immediate CSS zoom feedback; pdf.js re-renders after the delay. */
  zoomIn(): void { if (this.doc) (this.viewer as unknown as ViewerExt).increaseScale({ drawingDelay: 180 }); }
  zoomOut(): void { if (this.doc) (this.viewer as unknown as ViewerExt).decreaseScale({ drawingDelay: 180 }); }
  /** "page-width" | "page-fit" | "auto" | numeric scale (1 = 100%). */
  setScale(value: ScaleValue): void { if (this.doc) this.viewer.currentScaleValue = String(value); }
  rotate(delta = 90): void { if (this.doc) this.viewer.pagesRotation = (((this.viewer.pagesRotation + delta) % 360) + 360) % 360; }
  setSpread(enabled: boolean): void { if (this.doc) this.viewer.spreadMode = enabled ? 1 : 0; }
  setNightReading(enabled: boolean): void { this.containerEl.classList.toggle("folio-night", enabled); }

  renderedPageCount(): number {
    let n = 0;
    for (let i = 0; i < this.pagesCount; i++) if (this.getPageView(i)?.renderingState === RENDERING_FINISHED) n++;
    return n;
  }

  /** Scrolls the page into view if needed and resolves once it and its editor layer are rendered. */
  async ensurePageRendered(pageIndex: number): Promise<void> {
    const gen = this.generation;
    const view = this.getPageView(pageIndex);
    if (!view) throw new Error("Page not available");
    if (view.renderingState !== RENDERING_FINISHED) {
      const rendered = this.waitForEvent<{ pageNumber: number }>("pagerendered", (e) => e.pageNumber === pageIndex + 1, 10_000);
      this.viewer.scrollPageIntoView({ pageNumber: pageIndex + 1 });
      await rendered;
    }
    await this.waitUntil(() => gen !== this.generation || Boolean(this.ui?.getLayer(pageIndex)), 3000);
    if (gen !== this.generation) throw new StaleOperationError();
  }

  // ---- annotation tools ----
  /** Resolves after "annotationeditormodechanged" (or immediately if already active). */
  async setEditorMode(mode: number): Promise<void> {
    if (!this.doc || this.mode === mode) return;
    const changed = this.waitForEvent<{ mode: number }>("annotationeditormodechanged", (e) => e.mode === mode, 3000);
    try {
      (this.viewer as unknown as ViewerExt).annotationEditorMode = { mode };
    } catch (err) {
      changed.catch(() => undefined);
      throw err;
    }
    await changed;
  }
  /** v1.27 (D30): stiger ved hvert valg af værktøj, så et ventende automatisk skift opgives. */
  private toolEpoch = 0;
  private autoSwitch: { keepEditing: boolean } | null = null;
  private autoSwitching: Promise<void> | null = null;
  private wantedTool: EditorTool | null = null;

  /**
   * v1.27 (D30): brugeren har valgt et værktøj. Et ventende automatisk skift opgives. restore bruges, når valget
   * fører tilbage til «Vælg» eller indholdsredigering; så fortrydes det skift, der allerede var begyndt.
   */
  cancelAutoSwitch(restore = false): void {
    const pending = this.autoSwitch;
    this.autoSwitch = null;
    const epoch = ++this.toolEpoch;
    this.wantedTool = restore ? "select" : null;
    if (!pending || !restore) return;
    const gen = this.generation;
    const forSelect = (): boolean => gen === this.generation && (epoch === this.toolEpoch || this.wantedTool === "select");
    const back = async (): Promise<void> => {
      if (!forSelect()) return;
      await this.applyTool("select").catch(() => undefined);
      if (!pending.keepEditing && forSelect()) await this.setAnnotationEditing(false).catch(() => undefined);
    };
    if (this.autoSwitching) void this.autoSwitching.then(back);
    else void back();
  }

  /** Sand, så længe intet nyere værktøjsvalg er truffet. */
  toolChoice(): () => boolean {
    const epoch = this.toolEpoch;
    const gen = this.generation;
    return () => epoch === this.toolEpoch && gen === this.generation;
  }

  async setTool(tool: EditorTool): Promise<void> {
    if (this.annotationEditingOff && tool !== "select") return;
    const epoch = ++this.toolEpoch;
    this.wantedTool = tool;
    this.autoSwitch = null;
    if (this.autoSwitching) {
      // pdf.js kan udskyde skiftet. Brugerens valg lægges oven på det, så det ikke overhales.
      const gen = this.generation;
      await this.autoSwitching;
      if (gen !== this.generation || epoch !== this.toolEpoch) return;
    }
    await this.applyTool(tool);
  }

  private async applyTool(tool: EditorTool): Promise<void> {
    this.setPenMode(tool === "draw" && Boolean(this.doc));
    const wantMove = tool === "move" && Boolean(this.doc);
    // v1.25 (Opus runde 2, P3-2): en eksisterende tekstmarkering må ikke blive til en overstregning.
    if (wantMove) document.getSelection()?.removeAllRanges();
    if (wantMove && this.mode === ET.HIGHLIGHT) {
      // Allerede i overstregningstilstand: kun flaget skifter.
      this.setMoveMode(true);
      this.setState({ tool: "move" });
      return;
    }
    if (!wantMove && tool === "highlight" && this.moveMode && this.mode === ET.HIGHLIGHT) {
      // v1.25 (Opus P2-3): fra «Vælg og flyt» til Overstreg skifter pdf.js ikke tilstand; kun flaget skifter.
      this.setMoveMode(false);
      this.setState({ tool: "highlight" });
      return;
    }
    this.setMoveMode(wantMove);
    await this.setEditorMode(TOOL_MODES[tool]);
    if (wantMove && this.mode === ET.HIGHLIGHT) this.setState({ tool: "move" });
  }

  // ---- v1.25: vælg og flyt ----
  private moveMode = false;
  private setMoveMode(on: boolean): void {
    if (this.moveMode === on) return;
    this.moveMode = on;
    this.containerEl.classList.toggle(MOVE_MODE_CLASS, on);
  }

  /** Markerer editoren (stempel, pennestreg, overstregning, tekst) under punktet; false hvis ingen. */
  selectEditorAt(clientX: number, clientY: number): boolean {
    const ui = this.ui;
    if (!ui || this.annotationEditingOff) return false;
    for (let i = 0; i < this.pagesCount; i++) {
      const hit = [...(ui.getEditors?.(i) ?? [])].reverse().find((e) => e.div?.isConnected && editorHit(e.div, clientX, clientY));
      if (!hit) continue;
      ui.setSelected?.(hit);
      this.picked = hit;
      this.pickCount++;
      hit.div?.focus({ preventScroll: true });
      return true;
    }
    return false;
  }

  /** Markerer den sidst indsatte underskrift (stempel, der ikke er en pennestreg) på siden. */
  /** Antal underskrifter (stempler, der ikke er pennestreger) på siden. */
  signatureCount(pageIndex: number): number {
    return [...(this.ui?.getEditors?.(pageIndex) ?? [])].filter((e) => e.div?.isConnected && e.div.classList.contains("stampEditor") && !e.div.classList.contains("bj-pen-stroke")).length;
  }

  /** Markerer den sidst indsatte underskrift; before er antallet før indsættelsen, så en ældre ikke markeres. */
  selectLastSignature(pageIndex: number, before = 0): boolean {
    const ui = this.ui;
    if (!ui) return false;
    const list = [...(ui.getEditors?.(pageIndex) ?? [])].filter((e) => e.div?.isConnected && e.div.classList.contains("stampEditor") && !e.div.classList.contains("bj-pen-stroke"));
    if (list.length <= before) return false;
    const hit = list[list.length - 1];
    if (!hit) return false;
    ui.setSelected?.(hit);
    this.picked = hit;
    this.pickCount++;
    hit.div?.focus({ preventScroll: true });
    return true;
  }

  /**
   * v1.25: i «Vælg» (PDFium-indholdsredigering) er notelaget slået fra. Et tryk på en underskrift eller
   * markering skifter til «Vælg og flyt» og markerer den, så den kan flyttes med det samme.
   */
  private autoApply(tool: EditorTool): Promise<void> {
    const switching = this.applyTool(tool);
    const settled = switching.catch(() => undefined);
    this.autoSwitching = settled;
    void settled.then(() => { if (this.autoSwitching === settled) this.autoSwitching = null; });
    return switching;
  }

  async activateAnnotationAt(clientX: number, clientY: number, keepEditing = false): Promise<boolean> {
    if (!this.doc || this.autoSwitch) return false;
    const before = this.toolChoice();
    const target = await this.annotationPageAt(clientX, clientY);
    // Ét skift ad gangen, og intet skift oven på et valg, brugeren traf imens.
    if (target < 0 || !before() || this.autoSwitch || this.autoSwitching) return false;
    this.toolEpoch++;
    this.wantedTool = null;
    const current = this.toolChoice();
    await this.setAnnotationEditing(true);
    const pending = { keepEditing };
    this.autoSwitch = pending;
    try {
      await this.autoApply("move");
      await this.waitUntil(() => !current() || [...(this.ui?.getEditors?.(target) ?? [])].some((e) => e.div?.isConnected), 3000).catch(() => undefined);
      // Editorerne genopbygges asynkront efter tilstandsskiftet.
      for (let n = 0; n < 20; n++) {
        if (!current()) return false; // v1.27 (D30): brugeren har valgt noget andet imens.
        if (this.selectEditorAt(clientX, clientY)) return true;
        await new Promise((r) => window.setTimeout(r, 50));
      }
      if (!current()) return false;
    } finally {
      if (this.autoSwitch === pending) this.autoSwitch = null;
    }
    // Intet kunne markeres: tilbage til «Vælg».
    await this.autoApply("select").catch(() => undefined);
    if (!keepEditing && current()) await this.setAnnotationEditing(false).catch(() => undefined);
    return false;
  }

  /** Siden, hvor punktet rammer en note (stempel, pennestreg, overstregning, fritekst), ellers -1. */
  private async annotationPageAt(clientX: number, clientY: number): Promise<number> {
    for (let i = 0; i < this.pagesCount; i++) {
      const view = this.getPageView(i);
      const page = view?.div.getBoundingClientRect();
      if (!view || !page || clientX < page.left || clientX > page.right || clientY < page.top || clientY > page.bottom) continue;
      const live = [...(this.ui?.getEditors?.(i) ?? [])].filter((e) => e.div?.isConnected);
      if (live.length) return live.some((e) => editorHit(e.div!, clientX, clientY)) ? i : -1;
      const vp = view.viewport as unknown as ViewportLike | undefined;
      if (!vp) return -1;
      let rects: Array<[number, number, number, number]> = [];
      try {
        rects = await this.getAnnotationRects(i, true);
      } catch {
        return -1;
      }
      const x = clientX - page.left - view.div.clientLeft;
      const y = clientY - page.top - view.div.clientTop;
      let inRect = false;
      for (const r of rects) {
        const b = pdfRectToViewportBox(vp, r);
        if (x >= b.x - 2 && x <= b.x + b.width + 2 && y >= b.y - 2 && y <= b.y + b.height + 2) inRect = true;
      }
      if (!inRect) return -1;
      // D12: inde i en pennestregs ramme tæller kun blækket.
      const [px, py] = invertPoint(vp.transform, x, y);
      return (await this.annotationHitPdf(i, px, py, 2 / (vp.scale || 1), true)) ? i : -1;
    }
    return -1;
  }


  // ---- pen (v1.23) ----
  private setPenMode(on: boolean): void {
    if (this.penMode === on) return;
    this.penMode = on;
    this.containerEl.classList.toggle(PEN_MODE_CLASS, on);
    if (!on) {
      this.penLayer?.cancel();
      this.unselectEditors();
    }
  }

  private penPage(div: HTMLElement): PenPage | null {
    const index = Number(div.dataset.pageNumber) - 1;
    const viewport = (this.getPageView(index) as { viewport?: { scale: number } } | null)?.viewport;
    return this.doc && !this.annotationEditingOff && viewport ? { index, div, scale: viewport.scale } : null;
  }

  private async commitStroke(pageIndex: number, stroke: PageStroke): Promise<void> {
    const gen = this.generation;
    const viewport = (this.getPageView(pageIndex) as { viewport?: ViewportLike } | null)?.viewport;
    if (!viewport) {
      this.events.emit("penerror", { message: "The page is not ready." });
      return;
    }
    const k = viewport.scale;
    const { x, y, width, height } = stroke.box;
    const rect = viewportBoxToPdfRect(viewport, { x: x * k, y: y * k, width: width * k, height: height * k });
    const picks = this.pickCount;
    try {
      const job = this.addStampFromDataUrl({ pageIndex, rect, dataUrl: stroke.dataUrl, altText: "Drawing", ink: stroke.ink });
      // Dokumentet er ændret fra det øjeblik, pennen løftes.
      if (!this.state.dirty) {
        this.state = { ...this.state, dirty: true };
        this.emitState();
      }
      await job;
      if (gen !== this.generation) return;
      // pdf.js markerer en ny editor. Har brugeren imens selv markeret en streg, beholdes det valg.
      // Kun et valg, der stadig gælder (ikke fravalgt eller slettet imens), genskabes.
      const keep = picks !== this.pickCount && this.picked?.div?.isConnected ? this.picked : null;
      this.unselectEditors();
      if (keep) {
        this.ui?.setSelected?.(keep);
        this.picked = keep;
        keep.div?.focus({ preventScroll: true });
      }
    } catch (err) {
      if (gen !== this.generation) return;
      this.scheduleDirtyCheck();
      this.events.emit("penerror", { message: err instanceof Error ? err.message : String(err) });
    }
  }

  /** Markerer det øverste stempel med blæk under punktet (klik på en streg i tegnetilstand). */
  private selectStampAt(clientX: number, clientY: number): boolean {
    const ui = this.ui;
    if (!ui) return false;
    for (let i = 0; i < this.pagesCount; i++) {
      const page = this.getPageView(i)?.div.getBoundingClientRect();
      if (!page || clientX < page.left || clientX > page.right || clientY < page.top || clientY > page.bottom) continue;
      const hit = [...(ui.getEditors?.(i) ?? [])].reverse().find((e) => e.div && inkAt(e.div, clientX, clientY));
      if (!hit) return false;
      ui.setSelected?.(hit);
      this.picked = hit;
      this.pickCount++;
      hit.div?.focus({ preventScroll: true });
      return true;
    }
    return false;
  }

  /** Stores the default and applies it to the selected editor(s) / active tool. The pen applies to new strokes only. */
  setToolParam<K extends keyof ToolParams>(key: K, value: ToolParams[K]): void {
    if (key === "pen") {
      this.params = { ...this.params, pen: normalizePen(value, "draw") };
      savePen("draw", this.params.pen);
      return;
    }
    this.params = { ...this.params, [key]: value };
    this.pushParam(key as NativeParam);
  }

  // v1.13 (#8): under indholdsredigering er noterne bagt ind i PDFium-baseline; fortryd ville skille visning og fil ad.
  undo(): void { this.afterStrokes("undo"); }
  redo(): void { this.afterStrokes("redo"); }
  private afterStrokes(name: "undo" | "redo"): void {
    const gen = this.generation;
    const run = (): void => {
      if (gen === this.generation && !this.annotationEditingOff) this.editingAction(name);
    };
    if (this.stampJobs.size) void this.stampQueue.then(run);
    else run();
  }
  deleteSelected(): void { this.editingAction("delete"); }
  selectAll(): void { this.editingAction("selectAll"); }
  /** D6: fjerner markeringen af editorer og flytter fokus ud af redigeringslaget; sletter aldrig noget. */
  unselectEditors(): void {
    if (!this.doc) return;
    const active = document.activeElement;
    // Fokus flyttes først, så pdf.js' unselect() ikke selv flytter det til et (evt. manglende) lag.
    if (active instanceof HTMLElement && active !== this.containerEl && this.containerEl.contains(active)
      && !isTextEntry(active) && active.closest(".annotationEditorLayer")) {
      this.containerEl.focus({ preventScroll: true });
    }
    try {
      this.picked = null;
      this.ui?.unselectAll?.();
    } catch {
      // pdf.js-internt; en fejl her må ikke stoppe tastaturet.
    }
  }

  /** Rotation passed to stamp deserialization; single place to adjust if needed. */
  stampRotation(pageIndex: number): number {
    return ((this.getPageView(pageIndex)?.pdfPage?.rotate ?? 0) + this.viewer.pagesRotation) % 360;
  }

  /**
   * Adds a transparent stamp (rect in PDF user space incl. CropBox offset) as one undoable command.
   * Kald udføres efter hinanden, og saveSnapshot venter på igangværende kald (D2).
   */
  addStampFromDataUrl(request: StampRequest): Promise<void> {
    // v1.13 (#3): nye stempler, mens sideindhold redigeres, ville gå tabt ved næste genindlæsning.
    if (this.annotationEditingOff) return Promise.reject(new Error("Annotations can't be added while page content is being edited."));
    const gen = this.generation;
    const job = this.stampQueue.then(() => this.insertStamp(request, gen));
    const settled = job.then(
      () => undefined,
      () => undefined,
    );
    this.stampQueue = settled;
    this.stampJobs.add(settled);
    void settled.then(() => this.stampJobs.delete(settled));
    return job;
  }

  private async insertStamp({ pageIndex, rect, dataUrl, altText = "Signature", ink }: StampRequest, gen: number): Promise<void> {
    if (gen !== this.generation) throw new Error("The page is not ready for annotations.");
    const kind = altText === "Drawing" ? "drawing" : "signature";
    await this.ensurePageRendered(pageIndex);
    const ui = this.ui;
    const images = ui?.imageManager;
    if (!ui || !images || gen !== this.generation) throw new Error("The page is not ready for annotations.");
    // D1/D2: afkod billedet gennem pdf.js' ImageManager FØR editoren findes. Med { bitmapId, bitmap }
    // tegner StampEditor.render() sit canvas synkront: ingen asynkron #getBitmap, intet sent
    // div.focus() fra #getBitmapDone (som rullede visningen), og saveDocument ser aldrig et stempel uden billede.
    const image = await images.getFromUrl(dataUrl).catch(() => null);
    // getFromUrl giver én reference; den ejes her, indtil editoren overtager den (editor.remove() -> deleteId).
    let ownedImageId: string | null = image?.bitmap ? image.id : null;
    const previous = this.mode;
    let switched = false;
    let added: EditorLike | null = null;
    try {
      if (!image?.bitmap) throw new Error(kind === "drawing" ? "The drawing could not be read. Draw the stroke again." : "The signature image could not be read. Create or load the signature again.");
      if (gen !== this.generation || this.ui !== ui) throw new Error("The page is not ready for annotations.");
      switched = true;
      await this.setEditorMode(ET.STAMP);
      const layer = ui.getLayer(pageIndex);
      if (!layer || gen !== this.generation) throw new Error("The page is not ready for annotations.");
      const rotation = this.stampRotation(pageIndex);
      const editor = await layer.deserialize({
        annotationType: ET.STAMP,
        bitmapId: image.id,
        bitmap: image.bitmap,
        rect: stampDeserializeRect(rect, rotation, this.pageOrigin(pageIndex)),
        rotation,
        pageIndex,
        isCopy: true,
        isSvg: image.isSvg ?? false,
        accessibilityData: { decorative: false, altText },
        // v1.23: pennedata følger stemplet helt til PDF-filen.
        ...(isPenInk(ink) ? { bjInk: ink } : {}),
      });
      if (!editor || gen !== this.generation) throw new Error(`Could not create the ${kind} annotation.`);
      // pdf.js flytter en indsat kopi med sin egen størrelse ("paste"-forskydning), medmindre den er
      // markeret som klon. Underskriften skal ligge præcis på den godkendte placering.
      (editor as unknown as { isClone?: boolean }).isClone = true;
      // A1: ved gentag henter pdf.js billedet asynkront og kalder bagefter div.focus() uden preventScroll.
      // Rettes før layer.add (som opretter div'en) og gælder også div'er, der oprettes senere.
      // Fokus efter genindlæsning er også tegn på, at stemplet nu kan serialiseres: tjek gem-status (A2).
      keepFocusFromScrolling(editor, () => this.scheduleDirtyCheck());
      // pdf.js' StampEditor lægger selv ét fortryd-trin (addUndoableEditor: fortryd = remove, gentag =
      // uiManager.rebuild, som henter billedet igen), når canvas'et oprettes synkront i layer.add.
      // Et eget trin oveni gav to trin pr. underskrift (review D1/D2 fund 1).
      layer.add(editor);
      // Editoren ejer nu referencen (editor.remove() -> deleteId).
      ownedImageId = null;
      added = editor;
    } finally {
      if (ownedImageId !== null) images.deleteId(ownedImageId);
      // Review-fund 4: forlad altid STAMP-tilstand straks, også ved fejl (ellers kan et klik oprette et ekstra stempel).
      // v1.23: med pennen fremme bliver STAMP stående; har brugeren selv skiftet værktøj imens, rettes intet.
      if (switched && gen === this.generation && !this.penMode && this.mode === ET.STAMP) {
        await this.setEditorMode(previous === ET.STAMP ? ET.NONE : previous).catch(() => undefined);
      }
    }
    // Review-fund 13: canvas'et oprettes nu synkront; ventetiden er kun en sikring.
    await this.waitUntil(() => gen !== this.generation || Boolean(added?.div?.querySelector("canvas")), 5000).catch(() => undefined);
    if (gen === this.generation) this.scheduleDirtyCheck();
  }

  /** Sidens origo i PDF-brugerrum (CropBox/viewBox x0, y0). */
  private pageOrigin(pageIndex: number): [number, number] {
    const vb = (this.getPageView(pageIndex) as { viewport?: { viewBox?: number[] } } | null)?.viewport?.viewBox;
    return vb && vb.length === 4 ? [vb[0], vb[1]] : [0, 0];
  }

  /** Non-empty editors in annotationStorage, optionally of one type ("stamp" | "ink" | "highlight" | "freetext"). */
  countEditors(type?: string): number {
    return this.storedEditors(type).length;
  }
  countStampEditors(): number { return this.countEditors("stamp"); }

  private storedEditors(type?: string): EditorLike[] {
    const storage = this.doc?.annotationStorage;
    const out: EditorLike[] = [];
    if (!storage) return out;
    for (const [, value] of storage as unknown as Iterable<[string, unknown]>) {
      if (typeof value !== "object" || value === null) continue;
      const kind = (value.constructor as { _type?: unknown })._type;
      if (typeof kind !== "string" || (type && kind !== type)) continue;
      const editor = value as EditorLike;
      if (editor.isEmpty?.()) continue;
      out.push(editor);
    }
    return out;
  }

  /** Nye stempler (uden annotationElementId), hvis billede endnu ikke er tegnet; saveDocument ville fejle på dem. */
  private unreadyStampCount(): number {
    // Kun stempler, der faktisk er i DOM'en og venter på deres billede (review fund 6).
    return this.storedEditors("stamp").filter((e) => !e.annotationElementId && Boolean(e.div?.isConnected) && !e.div?.querySelector("canvas")).length;
  }

  /**
   * D2 (sikring, også for stempler fra pdf.js' eget stempelværktøj eller indsæt): vent på igangværende
   * addStampFromDataUrl og på at alle nye stempler har et canvas. Ellers giver pdf.js' worker
   * "Cannot destructure property 'imageRef' ..."; i stedet afvises med en forståelig fejl.
   */
  private async waitForStampImages(doc: PDFDocumentProxy): Promise<void> {
    const ready = await this.waitUntil(
      () => this.doc !== doc || (this.stampJobs.size === 0 && this.unreadyStampCount() === 0),
      STAMP_READY_MS,
    ).then(
      () => true,
      () => false,
    );
    if (this.doc !== doc) throw new StaleOperationError();
    if (!ready) throw new Error(IMAGE_LOADING_MESSAGE);
  }

  // ---- save ----
  /**
   * Øjebliksbillede til gem/eksport/print (review-fund 1). pdf.js nulstiller sin "ændret"-status
   * ved hver saveDocument(); Folio bruger i stedet en ændringstæller (modSeq), så redigeringer,
   * der sker mens der gemmes, ikke bliver markeret som gemt. Fingeraftrykket for øjebliksbilledet
   * huskes (A2), så markSaved ved, hvilket indhold filen nu har.
   */
  async saveSnapshot(): Promise<{ bytes: Uint8Array; seq: number }> {
    const doc = this.requireDoc();
    await this.waitForStampImages(doc);
    const active = document.activeElement;
    if (active instanceof HTMLElement && this.containerEl.contains(active)) active.blur(); // commit free text
    doc.annotationStorage.resetModified(); // genaktiverer onSetModified: senere ændringer tæller modSeq op
    const seq = this.modSeq;
    this.rememberSnapshot(seq, this.fingerprint());
    this.snapshotContent.set(seq, this.loadedContentVersion);
    if (this.snapshotContent.size > SNAPSHOT_HASHES_KEPT) {
      const oldest = this.snapshotContent.keys().next().value;
      if (oldest !== undefined) this.snapshotContent.delete(oldest);
    }
    try {
      return { bytes: await doc.saveDocument(), seq };
    } catch (err) {
      // Sikring (review fund 6/7): et billede uden data giver ellers pdf.js' kryptiske imageRef-fejl.
      if (err instanceof Error && /imageRef/.test(err.message)) throw new Error(IMAGE_LOADING_MESSAGE);
      throw err;
    }
  }
  /** Fuld PDF med noter og formularværdier (svarer til fortryd-tilstanden). Ændrer ikke gem-status. */
  async saveBytes(): Promise<Uint8Array> {
    return (await this.saveSnapshot()).bytes;
  }
  /**
   * Kaldes kun efter vellykket Gem / Gem som (aldrig efter eksport). Den gemte fil svarer til
   * øjebliksbilledet `seq`; gem-status er derefter "ikke gemt", netop når indholdet afviger fra det (A2).
   */
  markSaved(seq: number = this.modSeq): void {
    if (!this.doc) return;
    // v1.13: indholdsændringer er gemt, når øjebliksbilledet havde den nuværende indholdsversion.
    const content = this.snapshotContent.get(seq) ?? (seq === this.modSeq ? this.loadedContentVersion : -1);
    if (content === this.contentVersion) this.contentDirty = false;
    const hash = this.snapshotHashes.has(seq) ? (this.snapshotHashes.get(seq) ?? null) : seq === this.modSeq ? this.fingerprint() : null;
    for (const key of [...this.snapshotHashes.keys()]) if (key < seq) this.snapshotHashes.delete(key);
    if (hash === null) {
      // Uden fingeraftryk: tidligere adfærd (redigeret efter øjebliksbilledet -> stadig ikke gemt).
      if (seq === this.modSeq) this.setState({ dirty: this.contentDirty });
      return;
    }
    this.savedHash = hash;
    this.recomputeDirty(false);
  }

  // ---- search ----
  getFindStatus(): FindStatus { return { ...this.findStatus }; }
  find(query: string, opts: { previous?: boolean; again?: boolean; resume?: boolean } = {}): void {
    if (!this.doc) return;
    if (!query) return this.clearFind();
    if (!opts.resume) this.findRestartedFor = null;
    if (!opts.again || query !== this.findStatus.query) this.setFind({ query, phase: "pending", current: 0, total: 0 });
    if (!opts.resume) this.findWatchTries = 0;
    this.bus.dispatch("find", {
      source: null, type: opts.again ? "again" : "", query, caseSensitive: false, entireWord: false,
      highlightAll: true, findPrevious: Boolean(opts.previous), matchDiacritics: false,
    });
    this.watchFind(query);
  }
  /**
   * D-K1 sikkerhedsnet: nulstilles FindController efter en søgning (fx når pdf.js selv sætter dokumentet),
   * er dens tilstand tom (state === null), mens vores status stadig er «pending». Så genudsendes samme
   * søgning, højst få gange. Idempotent: en ny søgning, en lukket søgning eller et nyt dokument stopper tjekket.
   */
  private watchFind(query: string): void {
    window.clearTimeout(this.findWatchTimer);
    const gen = this.generation;
    const check = (): void => {
      if (gen !== this.generation || !this.doc || this.findStatus.query !== query || this.findStatus.phase !== "pending") return;
      if (this.finder.state === null) {
        if (this.findWatchTries >= 5) return;
        this.findWatchTries++;
        console.warn(`D-K1: FindController var nulstillet under en søgning; søgningen genudsendes (${this.findWatchTries}/5).`);
        this.find(query, { resume: true });
        return;
      }
      this.findWatchTimer = window.setTimeout(check, 100);
    };
    this.findWatchTimer = window.setTimeout(check, 100);
  }
  findNext(): void { this.find(this.findStatus.query, { again: true }); }
  findPrevious(): void { this.find(this.findStatus.query, { again: true, previous: true }); }
  clearFind(): void {
    this.findRestartedFor = null;
    window.clearTimeout(this.findWatchTimer);
    this.bus.dispatch("findbarclose", { source: null });
    this.setFind({ query: "", phase: "idle", current: 0, total: 0 });
  }

  /** Results-panel data: batches of 20 pages, yields to the UI, capped at 500, rejects with AbortError. */
  async searchResults(query: string, signal: AbortSignal, onBatch?: (results: SearchResult[]) => void): Promise<SearchResult[]> {
    const doc = this.requireDoc();
    const gen = this.generation;
    const needle = query.trim().toLocaleLowerCase();
    const results: SearchResult[] = [];
    const check = (): void => {
      if (signal.aborted || gen !== this.generation) throw abortError();
    };
    if (!needle) return results;
    for (let p = 1; p <= doc.numPages && results.length < MAX_SEARCH_RESULTS; p++) {
      check();
      const text = await this.pageText(doc, p);
      const lower = text.toLocaleLowerCase();
      for (let i = lower.indexOf(needle); i !== -1 && results.length < MAX_SEARCH_RESULTS; i = lower.indexOf(needle, i + needle.length)) {
        const start = Math.max(0, i - 40);
        const end = Math.min(text.length, i + needle.length + 60);
        results.push({
          pageNumber: p,
          before: (start > 0 ? "…" : "") + text.slice(start, i).trimStart(),
          match: text.slice(i, i + needle.length),
          after: text.slice(i + needle.length, end).trimEnd() + (end < text.length ? "…" : ""),
        });
      }
      if (p % 20 === 0) {
        onBatch?.(results.slice());
        await yieldToUi();
      }
    }
    check();
    onBatch?.(results.slice());
    return results;
  }

  // ---- info & thumbnails ----
  async getDocumentInfo(): Promise<DocumentInfo> {
    const doc = this.requireDoc();
    const { info } = await doc.getMetadata();
    const rec = (info ?? {}) as Record<string, unknown>;
    const str = (k: string): string | null => (typeof rec[k] === "string" && rec[k] ? (rec[k] as string) : null);
    const page = await doc.getPage(Math.max(1, this.currentPageNumber));
    const [x1, y1, x2, y2] = page.view;
    const swap = page.rotate % 180 !== 0;
    const w = Math.abs(x2 - x1);
    const h = Math.abs(y2 - y1);
    return {
      pageCount: doc.numPages, pdfVersion: str("PDFFormatVersion"), title: str("Title"), author: str("Author"),
      subject: str("Subject"), creator: str("Creator"), producer: str("Producer"),
      created: parsePdfDate(str("CreationDate")), modified: parsePdfDate(str("ModDate")),
      encrypted: this.encryptedDoc || rec.IsEncrypted === true,
      pageWidthPt: swap ? h : w, pageHeightPt: swap ? w : h,
    };
  }

  /** Renders a thumbnail canvas (CSS width = maxWidth). Rejects with AbortError when cancelled. */
  async renderThumbnail(pageNumber: number, maxWidth: number, signal: AbortSignal): Promise<HTMLCanvasElement> {
    const doc = this.requireDoc();
    const gen = this.generation;
    const page = await doc.getPage(pageNumber);
    if (signal.aborted || gen !== this.generation) throw abortError();
    const rotation = (page.rotate + this.viewer.pagesRotation) % 360;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const base = page.getViewport({ scale: 1, rotation });
    // D5: loftet over lærredets pixelareal håndhæves her ud fra sidens faktiske format, også når
    // kalderen endnu ikke kendte formatet (første visning med gemt bredt panel).
    const aspect = rawAspect(base.width, base.height);
    let capped = Math.min(maxWidth, Math.floor(Math.sqrt(MAX_RENDER_PIXELS / (aspect * dpr * dpr))));
    // Lærredets mål rundes op til hele pixel; sænk bredden, til det faktiske areal holder loftet.
    while (capped > 1 && Math.ceil(capped * dpr) * Math.ceil(capped * aspect * dpr) > MAX_RENDER_PIXELS) capped -= 1;
    capped = Math.max(1, capped);
    const viewport = page.getViewport({ scale: (capped / base.width) * dpr, rotation });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    canvas.style.width = `${Math.round(viewport.width / dpr)}px`;
    canvas.style.height = `${Math.round(viewport.height / dpr)}px`;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    const task = page.render({ canvas, canvasContext: ctx, viewport, annotationMode: AnnotationMode.ENABLE_STORAGE } as RenderParams);
    const onAbort = (): void => task.cancel();
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      await task.promise;
    } catch (err) {
      if (signal.aborted) throw abortError();
      throw err;
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
    return canvas;
  }

  // ---- internals ----
  private requireDoc(): PDFDocumentProxy {
    if (!this.doc) throw new Error("No document is open");
    return this.doc;
  }
  private listen<T>(name: string, fn: (e: T) => void): void {
    this.bus.on(name, fn);
    this.cleanups.push(() => this.bus.off(name, fn));
  }
  private waitForEvent<T>(name: string, pred: (e: T) => boolean, timeoutMs: number): Promise<T> {
    return new Promise((resolve, reject) => {
      const fn = (e: T): void => {
        if (!pred(e)) return;
        done();
        resolve(e);
      };
      const timer = window.setTimeout(() => {
        done();
        reject(new Error(`Timed out waiting for ${name}`));
      }, timeoutMs);
      const done = (): void => {
        clearTimeout(timer);
        this.bus.off(name, fn);
      };
      this.bus.on(name, fn);
    });
  }
  private async waitUntil(pred: () => boolean, timeoutMs: number): Promise<void> {
    const end = performance.now() + timeoutMs;
    while (!pred()) {
      if (performance.now() > end) throw new Error("Timed out waiting for the page");
      await new Promise((r) => setTimeout(r, 30));
    }
  }
  private applyInitialView(): void {
    const v = this.initialView ?? {};
    const gen = this.generation;
    this.initialView = null;
    if (v.rotation) this.viewer.pagesRotation = v.rotation;
    if (v.spread) this.viewer.spreadMode = 1;
    this.viewer.currentScaleValue = String(v.scale ?? "page-width");
    if (v.page && v.page > 1) this.goToPage(v.page);
    if (typeof v.scrollTop === "number" && v.scrollTop > 0) {
      requestAnimationFrame(() => {
        if (gen !== this.generation) return;
        this.containerEl.scrollTop = v.scrollTop ?? 0;
        this.containerEl.scrollLeft = v.scrollLeft ?? 0;
      });
    }
    this.events.emit("pagechange", { page: this.currentPageNumber, total: this.pagesCount });
  }
  private pushParam(key: NativeParam): void {
    if (!this.doc) return;
    try {
      (this.viewer as unknown as ViewerExt).annotationEditorParams = { type: PARAMS[key].type, value: this.params[key] };
    } catch {
      // Editor UI not ready yet; applied on the next mode change.
    }
  }
  private applyParamsFor(mode: number): void {
    for (const key of Object.keys(PARAMS) as NativeParam[]) if (PARAMS[key].mode === mode) this.pushParam(key);
  }
  private editingAction(name: "undo" | "redo" | "delete" | "selectAll"): void {
    if (this.doc) this.bus.dispatch("editingaction", { source: null, name });
  }
  /** D6: tjek (efter pdf.js' egen håndtering) om en editor står markeret i Select-tilstand. */
  private scheduleStaleSelectionCheck(): void {
    window.clearTimeout(this.staleSelectionTimer);
    const gen = this.generation;
    this.staleSelectionTimer = window.setTimeout(() => {
      this.staleSelectionTimer = 0;
      if (gen === this.generation) this.clearStaleSelection();
    }, 0);
  }
  private clearStaleSelection(): void {
    // Review M4: pdf.js' egen tilstand (this.mode opdateres først efter et tilstandsskifte).
    const mode = this.ui?.getMode?.() ?? this.mode;
    if (!this.doc || mode !== ET.NONE || this.mode !== ET.NONE) return;
    if (this.containerEl.querySelector(".selectedEditor")) this.unselectEditors();
  }
  private async pageText(doc: PDFDocumentProxy, n: number): Promise<string> {
    const cached = this.textCache.get(n);
    if (cached !== undefined) {
      this.textCache.delete(n);
      this.textCache.set(n, cached);
      return cached;
    }
    const content = await (await doc.getPage(n)).getTextContent();
    let text = "";
    for (const item of content.items) if ("str" in item) text += item.str + (item.hasEOL ? " " : "");
    if (doc !== this.doc) return text;
    this.textCache.set(n, text);
    if (this.textCache.size > TEXT_CACHE_PAGES) {
      const oldest = this.textCache.keys().next().value;
      if (oldest !== undefined) this.textCache.delete(oldest);
    }
    return text;
  }

  // ---- gem-status (A2) ----
  /**
   * Indholdets fingeraftryk: pdf.js' MurmurHash over alle serialiserede editorer og formularværdier
   * ("" når tom). null, hvis det ikke kan beregnes. Billederne i `transfer` er kloner og lukkes straks.
   */
  private fingerprint(): string | null {
    const storage = this.doc?.annotationStorage as unknown as { serializable?: SerializableLike } | undefined;
    if (!storage) return null;
    try {
      const serializable = storage.serializable ?? {};
      for (const item of serializable.transfer ?? []) {
        const closable = item as { close?: unknown } | null;
        if (closable && typeof closable.close === "function") (closable as { close(): void }).close();
      }
      return typeof serializable.hash === "string" ? serializable.hash : null;
    } catch {
      return null;
    }
  }
  private rememberSnapshot(seq: number, hash: string | null): void {
    this.snapshotHashes.delete(seq);
    this.snapshotHashes.set(seq, hash);
    while (this.snapshotHashes.size > SNAPSHOT_HASHES_KEPT) {
      const oldest = this.snapshotHashes.keys().next().value;
      if (oldest === undefined) break;
      this.snapshotHashes.delete(oldest);
    }
  }
  /** Samler ændringer i samme opgave til én beregning (microtask). `modified`: pdf.js meldte en ændring. */
  private scheduleDirtyCheck(modified = false): void {
    if (!this.doc) return;
    this.dirtyCheckModified ||= modified;
    if (this.dirtyCheckQueued) return;
    this.dirtyCheckQueued = true;
    const gen = this.generation;
    queueMicrotask(() => {
      const wasModified = this.dirtyCheckModified;
      this.dirtyCheckQueued = false;
      this.dirtyCheckModified = false;
      if (gen === this.generation) this.recomputeDirty(wasModified);
    });
  }
  /** dirty = aktuelt fingeraftryk !== det gemte. Kan det ikke beregnes, markeres kun meldte ændringer. */
  private recomputeDirty(modified: boolean): void {
    if (!this.doc) return;
    const hash = this.fingerprint();
    if (hash === null || this.savedHash === null) {
      if (modified && !this.state.dirty) this.setState({ dirty: true });
      return;
    }
    const dirty = hash !== this.savedHash || this.contentDirty || this.hasUncommittedText();
    if (dirty !== this.state.dirty) this.setState({ dirty });
  }
  /** A2: tekst i en fritekst-editor, der endnu ikke er lagt i annotationStorage (commit sker ved blur). */
  private hasUncommittedText(): boolean {
    const el = document.activeElement;
    return el instanceof HTMLElement && el.isContentEditable && this.containerEl.contains(el) && (el.textContent ?? "").trim() !== "";
  }
  /** Ændringer, der tilføjer eller fjerner editorer/formularværdier, går gennem setValue/remove på instansen. */
  private watchStorage(storage: object): void {
    const target = storage as Record<string, unknown>;
    for (const name of ["setValue", "remove"]) {
      const original = target[name];
      if (typeof original !== "function") continue;
      target[name] = (...args: unknown[]): unknown => {
        const result = (original as (...a: unknown[]) => unknown).apply(storage, args);
        this.scheduleDirtyCheck();
        return result;
      };
    }
  }
  /** Ændringer af eksisterende editorer (farve, flyt, størrelse) går gennem uiManager.addCommands. */
  private watchCommands(ui: EditorUIManagerLike): void {
    if (watchedManagers.has(ui)) return;
    watchedManagers.add(ui);
    const original = ui.addCommands;
    if (typeof original !== "function") return;
    ui.addCommands = (params) => {
      original.call(ui, params);
      this.scheduleDirtyCheck();
    };
  }

  private setState(patch: Partial<EditorState>): void {
    this.state = { ...this.state, ...patch };
    this.emitState();
  }
  private emitState(): void { this.events.emit("statechange", { ...this.state }); }
  private setFind(patch: Partial<FindStatus>): void {
    this.findStatus = { ...this.findStatus, ...patch };
    this.events.emit("findstate", { ...this.findStatus });
  }
}
