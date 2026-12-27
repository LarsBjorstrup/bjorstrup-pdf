import type { BlockInfo, Bounds, ObjInfo, ObjType } from "./protocol";
import type { PageViewLike, TextEditOutcome } from "./EditController";
import { boundsContain } from "./hitTest";
import { rightAfterModal } from "../lib/modalGuard";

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
  /** v1.15 (A5): sidens cachede noterammer (PDF-punkter); undefined indtil de er indlæst. */
  annotRects(pageIndex: number): readonly Bounds[] | undefined;
  /** D12: rammer punktet en note? Inde i en pennestregs ramme tæller kun blækket. */
  annotHit?(pageIndex: number, x: number, y: number): boolean;
  ensureObjects(pageIndex: number): Promise<void>;
  hover(pageIndex: number, x: number, y: number): ObjInfo | null;
  click(pageIndex: number, x: number, y: number): void;
  /** v1.15 (A5): et tryk, der startede på en note, er sluppet – uanset hvor. */
  annotation(pageIndex: number): void;
  doubleClick(pageIndex: number, x: number, y: number): void;
  selection(): { id: string; page: number } | null;
  move(dx: number, dy: number): Promise<void>;
  /** v1.18: flytter det valgte objekt til en anden side ved PDF-koordinaterne (x, y). */
  moveToPage?(targetPageIndex: number, x: number, y: number): Promise<void>;
  scale(sx: number, sy: number, anchorX: number, anchorY: number): Promise<void>;
  editText(text: string, target?: { id: string; page: number }, quiet?: { reason?: string }): Promise<TextEditOutcome>;
  /** v1.19: afsnittet for et tekstobjekt (null = kan ikke ombrydes). */
  block?(id: string): Promise<BlockInfo | null>;
  notify?(message: string, kind?: "info" | "error"): void;
  /** v1.17: user clicked on a page while Ny tekst (T) is active. */
  placeText?(pageIndex: number, x: number, y: number): void;
  /** The inline text editor opened or closed. */
  textEditorChanged(): void;
}

type Handle = "nw" | "ne" | "sw" | "se";
const HANDLES: readonly Handle[] = ["nw", "ne", "sw", "se"];
const OPPOSITE: Record<Handle, Handle> = { nw: "se", ne: "sw", sw: "ne", se: "nw" };

/** select: pressed outside the selection; move: on the selection; scale: on a corner handle; blocked: on an annotation. */
type DragMode = "select" | "move" | "scale" | "blocked";

interface Box { x: number; y: number; w: number; h: number }
interface Grip {
  id: string;
  handle: Handle;
  ax: number; ay: number;   // fixed (opposite) corner, PDF points
  sgx: number; sgy: number; // direction from the anchor to the dragged corner: -1, 1, or 0 (axis not scaled)
  w: number; h: number;     // start size, PDF points
  keepRatio: boolean;       // images keep their aspect ratio unless Shift is held
}
interface Drag {
  pointerId: number;
  mode: DragMode;
  csx: number; csy: number; // client start (screen px, for the threshold)
  vsx: number; vsy: number; // viewport start
  vx: number; vy: number;   // viewport current
  moving: boolean;
  free: boolean;            // Shift held
  grip: Grip | null;
  /** v1.18: cross-page drag metadata (PDF points). */
  grabDx: number;
  grabDy: number;
  objW: number;
  objH: number;
  crossPageAllowed: boolean;
  targetPage: number | null;
}
interface PageLayer {
  view: PageViewLike;
  root: HTMLDivElement;
  hover: HTMLDivElement;
  sel: HTMLDivElement;
  dropGhost: HTMLDivElement;
  drag: Drag | null;
  expected: { id: string; bounds: Bounds } | null;
  movingOut: boolean;
  hoverId: string | null;
  /** Consecutive real clicks; a double-click only counts after two of them (A5). */
  clicks: number;
}
interface TextEditor {
  page: number;
  id: string | null;
  input: HTMLInputElement | HTMLTextAreaElement;
  original: string;
  /** v1.19: afsnittet, der rettes, og den vandrette kalibrering. */
  block?: BlockInfo | null;
  fit?: number;
  /** Non-null when placing new text at PDF (x, y). */
  newPos?: { x: number; y: number; fontSize: number };
  onCommit?: (text: string) => void | Promise<unknown>;
  onCancel?: () => void;
}

const DRAG_THRESHOLD_PX = 3;
/** #7: this much of a moved object (PDF points) always stays on the page, so it can be hit again. */
const KEEP_ON_PAGE_PT = 8;
/** v1.15: an object can't be scaled below this size (PDF points) by a handle. */
const MIN_SIZE_PT = 8;
/** Below this extent (PDF points) an axis is not scaled, e.g. the height of a horizontal rule. */
const MIN_EXTENT_PT = 0.01;
/** Inline editor font size relative to the line's bounding box height. */
const EDITOR_FONT_SHARE = 0.8;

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

function handleOf(target: EventTarget | null): Handle | null {
  if (!(target instanceof Element)) return null;
  const h = target.closest<HTMLElement>("[data-handle]")?.dataset.handle;
  return HANDLES.find((x) => x === h) ?? null;
}

const shift = (b: Bounds, dx: number, dy: number): Bounds => [b[0] + dx, b[1] + dy, b[2] + dx, b[3] + dy];

const AUTO_SCROLL_EDGE_PX = 48;
const AUTO_SCROLL_MAX_PX = 14;

function clampSpan(pos: number, min: number, max: number, size: number): number {
  if (size >= max - min) return min;
  return Math.min(Math.max(pos, min), max - size);
}

/** PageUp/PageDown i et tekstfelt flytter markøren til start/slut; dokumentet bagved må ikke rulle. */
function holdPaging(e: KeyboardEvent, input: HTMLInputElement | HTMLTextAreaElement): boolean {
  if (e.key !== "PageUp" && e.key !== "PageDown") return false;
  e.preventDefault();
  if (e.ctrlKey || e.metaKey || e.altKey) return true;
  const to = e.key === "PageUp" ? 0 : input.value.length;
  const anchor = input.selectionDirection === "backward" ? (input.selectionEnd ?? to) : (input.selectionStart ?? to);
  if (e.shiftKey) input.setSelectionRange(Math.min(anchor, to), Math.max(anchor, to), to < anchor ? "backward" : "forward");
  else input.setSelectionRange(to, to);
  return true;
}

/** v1.21 (D7): en modal dialog er åben og skal have tastaturet og fokus før dokumentet og tekstfeltet. */
function modalOpen(): boolean {
  return document.querySelector('[aria-modal="true"]') !== null;
}

/** v1.21 (D7): fokus ligger inde i en modal dialog. */
function focusInModal(): boolean {
  const a = document.activeElement;
  return a instanceof Element && a.closest('[aria-modal="true"]') !== null;
}

const draftKey = (page: number, id: string): string => String(page) + ":" + id;

interface Draft {
  page: number;
  text: string;
  /** v1.22: afsnittets tekst i dokumentet, da udkastet blev gemt (til at finde afsnittet igen efter et sessionsskift). */
  original?: string;
  /** v1.22: id'et hører til en tidligere session og må ikke bruges; afsnittet findes igen ud fra original. */
  stale?: boolean;
  /** v1.22 (P2-2): teksten i det tekstobjekt, feltet blev åbnet fra (én linje), så afsnittet kan findes igen efter et sessionsskift. */
  anchor?: string;
}

/** v1.22: husket ny tekst (T-værktøjet) med placering og udseende. */
interface NewTextDraft {
  page: number;
  x: number;
  y: number;
  fontSize: number;
  color: string;
  text: string;
  onCommit?: (text: string) => void | Promise<unknown>;
  onCancel?: () => void;
}

/** Plain DOM overlay: one layer per rendered page, hover/selection frames, drag-to-move, handles and inline text editing. */
export class EditOverlay {
  private readonly pages = new Map<number, PageLayer>();
  private readonly getView: (pageIndex: number) => PageViewLike | null;
  private readonly d: OverlayDelegate;
  private editor: TextEditor | null = null;
  private pending: { page: number; id: string } | null = null;
  /** v1.19: tekst, der blev afvist, mens et andet felt var åbent (pr. objekt-id). */
  private drafts = new Map<string, Draft>();
  /** v1.22: felter for ny tekst (T), der ikke kunne lægges ind; vises igen af showDraft. */
  private newTextDrafts: NewTextDraft[] = [];
  /** v1.21: tekstrettelser, der er sendt til dokumentet, men endnu ikke afgjort (gemt eller afvist). */
  private readonly commits = new Set<Promise<unknown>>();
  private paused = false;
  /** v1.22 (runde 2, P3-4): et husket udkast venter på, at dets side bliver tegnet. */
  private deferredDraft = false;
  /** v1.22 (runde 3, P3-4): sider, der har et udkast, som venter på at blive tegnet. */
  private readonly deferredPages = new Set<number>();
  /** v1.22 (runde 2, P3-1): rul feltet frem, når det (asynkront) er oprettet fra et udkast. */
  private scrollOnShow = false;
  private insertMode: "select" | "addText" = "select";
  private scrollRaf: number | null = null;
  private scrollEl: HTMLElement | null = null;
  private scrollSpeed = 0;

  /** v1.21: et felt blev vist, mens en dialog var åben, og venter på fokus, til dialogen er lukket. */
  private focusWhenModalClosed = false;
  private readonly onModalClosed = (): void => {
    if (!this.focusWhenModalClosed) return;
    // Lukker en dialog oven på en anden, venter vi på den sidste.
    window.setTimeout(() => {
      if (modalOpen()) return;
      this.focusWhenModalClosed = false;
      const a = document.activeElement;
      const editable = a instanceof HTMLElement && (a.isContentEditable || a instanceof HTMLTextAreaElement || a instanceof HTMLInputElement);
      if (this.editor?.input.isConnected && (a === document.body || a === null || !editable)) this.editor.input.focus({ preventScroll: true });
    }, 0);
  };

  constructor(getView: (pageIndex: number) => PageViewLike | null, delegate: OverlayDelegate) {
    this.getView = getView;
    if (typeof window !== "undefined") window.addEventListener("bjpdf-modal-closed", this.onModalClosed);
    // v1.22 (runde 2, P3-7): andet tryk i et dobbeltklik på baggrunden ved en dialog lander uden for dialogen og ville
    // tage fokus fra tekstfeltet, så blur gemte teksten. I kort tid efter lukningen forhindres det fokusskift.
    if (typeof window !== "undefined") window.addEventListener("mousedown", this.onMouseDownAfterModal, true);
    this.d = delegate;
  }

  private readonly onMouseDownAfterModal = (e: MouseEvent): void => {
    const ed = this.editor;
    if (!ed || !rightAfterModal()) return;
    if (e.target instanceof Node && (e.target === ed.input || ed.input.contains(e.target))) return;
    if (e.target instanceof Element && e.target.closest('[aria-modal="true"], .modal-backdrop')) return;
    e.preventDefault();
  };

  /** Attach (or re-attach after PDF.js re-rendered the page) and reposition. */
  attach(pageIndex: number): void {
    this.prune();
    const view = this.getView(pageIndex);
    if (!view || view.rendered === false) return;
    let p = this.pages.get(pageIndex);
    if (!p) {
      p = this.build(pageIndex, view);
      this.pages.set(pageIndex, p);
    }
    p.view = view;
    if (p.root.parentElement !== view.div) view.div.appendChild(p.root);
    // v1.15: pdf.js erstattede siden (genindlæsning), mens tekstfeltet var åbent – flyt det med over.
    const ed = this.editor;
    if (ed?.page === pageIndex) {
      if (ed.input.parentElement !== p.root) p.root.appendChild(ed.input);
      if (document.activeElement !== ed.input && !modalOpen()) ed.input.focus({ preventScroll: true });
    }
    this.render(pageIndex);
    void this.d.ensureObjects(pageIndex).then(() => {
      this.render(pageIndex);
      // v1.22 (runde 2, P3-4): vis et udkast, der ventede på, at siden blev tegnet.
      if (this.deferredDraft && this.deferredPages.has(pageIndex) && !this.paused && !this.editor && !this.pending && this.pages.has(pageIndex)) {
        this.deferredDraft = false;
        this.deferredPages.clear();
        this.showDraft();
      }
    });
  }

  /** #14: drops layers of page views pdf.js has replaced (e.g. after a reload), so old views and canvases can be freed. */
  prune(): void {
    for (const [i, p] of this.pages) {
      if (p.view.div.isConnected) continue;
      p.root.remove();
      this.pages.delete(i);
    }
  }

  renderAll(): void {
    for (const i of this.pages.keys()) this.render(i);
  }

  destroy(): void {
    if (typeof window !== "undefined") window.removeEventListener("bjpdf-modal-closed", this.onModalClosed);
    if (typeof window !== "undefined") window.removeEventListener("mousedown", this.onMouseDownAfterModal, true);
    this.stopAutoScroll();
    this.clearDropGhosts();
    const ed = this.editor;
    this.editor = null; // before removal, so its blur does not commit
    ed?.input.remove();
    for (const p of this.pages.values()) p.root.remove();
    this.pages.clear();
    // v1.22 (Opus P3-C): skrevet tekst, der ikke er i dokumentet, må ikke forsvinde uden besked.
    const kept = this.pendingTexts(ed);
    this.drafts.clear();
    this.newTextDrafts = [];
    if (kept.length > 0) this.keepTexts(kept, "Redigering blev lukket, før din tekst var lagt ind.");
  }

  /** v1.22 (runde 2, P3-3): brugeren har valgt «Don't save»: kassér åbent felt og alle udkast straks, uden besked og uden udklipsholder. */
  discardAll(): void {
    this.pending = null;
    const ed = this.editor;
    this.editor = null; // before removal, so its blur does not commit
    ed?.input.remove();
    this.drafts.clear();
    this.newTextDrafts = [];
    this.deferredDraft = false;
    this.deferredPages.clear();
    if (ed) this.d.textEditorChanged();
  }

  /** v1.22 (runde 2, P3-8): lægger ændret tekst i det åbne felt til side som udkast i stedet for at kassere den. */
  stashInsteadOfCancel(): boolean {
    // stashOpenText rydder også et felt, der er ved at åbne (pending), ligesom closeTextEditor gjorde.
    const wasPending = this.pending !== null;
    const wasNew = this.editor?.newPos !== undefined;
    const stashed = this.stashOpenText();
    // v1.22 (runde 3, P3-3): sig, at teksten er husket.
    if (stashed) {
      this.d.notify?.(
        wasNew
          ? "Din nye tekst er husket og vises igen, når du gemmer eller forlader Rediger."
          : "Din tekst er husket og vises, når du åbner afsnittet igen.",
      );
    } else if (wasPending && this.drafts.size + this.newTextDrafts.length > 0) {
      // v1.22 (runde 4, P3-3): et udkast, der var ved at blive vist, blev afbrudt; det er stadig husket.
      this.d.notify?.("Husket tekst er stadig gemt og vises, når du åbner afsnittet igen.");
    }
    return stashed;
  }


  /** v1.22: tekster, som ikke er i dokumentet: et åbent felt med ændret tekst og huskede udkast. */
  private pendingTexts(ed: TextEditor | null): string[] {
    const out: string[] = [];
    if (ed) {
      const v = ed.input.value;
      if (ed.newPos ? v.trim().length > 0 : v !== ed.original) out.push(v);
    }
    for (const d of this.drafts.values()) out.push(d.text);
    for (const d of this.newTextDrafts) out.push(d.text);
    return out;
  }

  /**
   * v1.22: gemmer tekst, der ellers ville gå tabt, i udklipsholderen og viser den i beskeden, så den kan hentes,
   * også hvis kopieringen fejler.
   */
  private keepTexts(texts: string[], why: string): void {
    const text = texts.join("\n\n");
    const shown = text.length > 300 ? text.slice(0, 300) + "…" : text;
    const ok = why + " Den er kopieret til udklipsholderen: «" + shown + "»";
    const fail = why + " Den kunne ikke kopieres til udklipsholderen. Teksten var: «" + shown + "»";
    const clip = navigator.clipboard;
    if (!clip?.writeText) {
      this.recoverFailed(text, fail);
      return;
    }
    clip.writeText(text).then(
      () => this.d.notify?.(ok, "info"),
      () => this.recoverFailed(text, fail),
    );
  }

  /** v1.22 (Opus v1.22 P3-5): fejlede kopieringen, vises hele teksten i en dialog, så intet går tabt. */
  private recoverFailed(text: string, fail: string): void {
    this.d.notify?.(fail, "error");
    if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("bjpdf-recover-text", { detail: text }));
  }

  /**
   * v1.22: lægger teksten i et åbent felt til side som husket udkast uden at sende den til dokumentet
   * (fx når Rediger sættes på pause til noter). true, hvis der var tekst at huske.
   */
  stashOpenText(): boolean {
    const ed = this.editor;
    this.pending = null;
    if (!ed) return false;
    const value = ed.input.value;
    const changed = ed.newPos ? value.trim().length > 0 : value !== ed.original;
    if (!changed) {
      this.finishEditor(false);
      return false;
    }
    this.editor = null;
    ed.input.remove();
    if (ed.newPos) {
      this.newTextDrafts.push({ page: ed.page, ...ed.newPos, color: ed.input.style.color, text: value, onCommit: ed.onCommit, onCancel: ed.onCancel });
    } else if (ed.id !== null) {
      this.drafts.set(draftKey(ed.page, ed.id), { page: ed.page, text: value, original: ed.original, anchor: this.anchorOf(ed) });
    }
    this.d.textEditorChanged();
    return true;
  }

  /**
   * v1.19: åbner et flerlinjet redigeringsfelt over hele tekstafsnittet. Afsnittet hentes først hos workeren;
   * kan teksten ikke ombrydes (drejet tekst/side), rettes det enkelte tekstobjekt som før.
   */
  openTextEditor(pageIndex: number, o: ObjInfo, fromDraft = false): boolean {
    if (o.type !== "text" || o.invisible) return false;
    if (!this.pages.has(pageIndex)) return false;
    const open = this.editor;
    if (open) {
      if (open.page === pageIndex && open.id === o.id) {
        open.input.focus({ preventScroll: true });
        return true;
      }
      this.finishEditor(true);
    }
    const pending = { page: pageIndex, id: o.id };
    this.pending = pending;
    // v1.22 (runde 3, P3-4): åbner brugeren selv et felt, må et udkast, der venter på en side, ikke senere tage fokus.
    if (!fromDraft) {
      this.deferredDraft = false;
      this.deferredPages.clear();
    }
    // Mens feltet hentes, må taster ikke ramme appens genveje (Delete, Ctrl+Z …). Esc annullerer.
    const hold = (e: KeyboardEvent): void => {
      if (this.pending !== pending) {
        window.removeEventListener("keydown", hold, true);
        return;
      }
      if (modalOpen()) return; // v1.21 (D7): en åben dialog får tasterne først
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === "Escape" && !e.repeat && !rightAfterModal()) this.finishEditor(false);
    };
    window.addEventListener("keydown", hold, true);
    const release = (): boolean => {
      window.removeEventListener("keydown", hold, true);
      if (this.pending !== pending) return false; // annulleret eller et andet felt imens
      this.pending = null;
      return true;
    };
    const show = (block: BlockInfo | null): void => {
      if (!release()) {
        this.scrollOnShow = false;
        return;
      }
      // Objektet kan være erstattet af en rettelse, der lige er gemt.
      const cur = this.d.objects(pageIndex)?.find((x) => x.id === o.id);
      if (!cur) {
        this.scrollOnShow = false;
        this.d.textEditorChanged();
        return;
      }
      const original = block ? block.text : (cur.text ?? "");
      const key = draftKey(pageIndex, cur.id);
      const found = this.drafts.get(key);
      // v1.22 (runde 2, P2-1): et udkast fra en tidligere session under et gammelt id hører ikke til dette objekt.
      const draft = found && !found.stale ? found : undefined;
      // v1.22 (runde 2, P3-4): siden kan være fjernet, mens afsnittet blev hentet; så beholdes udkastet til siden tegnes igen.
      if (!this.pages.has(pageIndex)) {
        this.scrollOnShow = false;
        if (draft) {
          this.deferredDraft = true;
          this.deferredPages.add(pageIndex);
        }
        this.d.textEditorChanged();
        return;
      }
      if (draft) this.drafts.delete(key);
      this.showTextEditor(pageIndex, cur, block, draft?.text ?? original, original);
    };
    void (this.d.block ? this.d.block(o.id) : Promise.resolve(null)).then(show, () => show(null));
    this.d.textEditorChanged();
    return true;
  }

  private showTextEditor(pageIndex: number, o: ObjInfo, block: BlockInfo | null, value: string, original: string): void {
    const p = this.pages.get(pageIndex);
    if (!p) return;
    const input = document.createElement("textarea");
    input.className = "bjpdf-edit-text-input bjpdf-edit-text-area";
    input.value = value;
    input.rows = 1;
    input.spellcheck = false;
    input.autocomplete = "off";
    input.wrap = "soft";
    input.setAttribute("aria-label", "Ret tekst (Ctrl+Enter gemmer, Esc annullerer)");
    input.title = "Enter = ny linje · Ctrl+Enter eller klik udenfor = gem · Esc = annullér";
    const ed: TextEditor = { page: pageIndex, id: o.id, input, original, block, fit: 0 };
    // Tryk, taster og udklipsholder i feltet er feltets egne: hverken overlay, pdf.js eller appens genveje må tage dem.
    for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "click", "dblclick", "copy", "cut", "paste", "keyup"] as const) {
      input.addEventListener(type, (e) => {
        e.stopPropagation();
      });
    }
    input.addEventListener("input", () => {
      this.fitHeight(ed);
    });
    input.addEventListener("keydown", (e) => {
      if (modalOpen()) return; // v1.21 (D7): en åben dialog får tasterne først
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && !e.altKey && (key === "s" || key === "p")) {
        // Gem/udskriv: tag teksten med først, og lad appens genvej køre.
        if (this.editor === ed) this.finishEditor(true);
        return;
      }
      e.stopPropagation();
      if (e.isComposing) return;
      if (holdPaging(e, input)) return;
      // Chromium binder kun Ctrl+Y til gentag på Windows.
      if (mod && !e.altKey && (key === "y" || (key === "z" && e.shiftKey))) {
        e.preventDefault();
        document.execCommand("redo");
        return;
      }
      // Et tekstafsnit kan have faste linjeskift; uden afsnit (én tekststump) gemmer Enter som før.
      if (e.key === "Enter" && (mod || !block)) {
        e.preventDefault();
        if (this.editor === ed) this.finishEditor(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        // v1.22: en holdt Esc-tast (gentagelse) lige efter, at en dialog blev lukket med Esc, må ikke kassere teksten.
        if (e.repeat || rightAfterModal()) return;
        if (this.editor === ed) this.finishEditor(false);
      }
    });
    input.addEventListener("blur", () => {
      window.setTimeout(() => {
        if (this.editor !== ed || !input.isConnected) return;
        if (document.activeElement === input) return; // window lost focus (e.g. Alt+Tab)
        // v1.21 (D7): en dialog har taget fokus. Feltet bliver stående med sin tekst; «Save» i dialogen tager den med.
        if (focusInModal()) return;
        this.finishEditor(true);
      }, 0);
    });
    this.editor = ed;
    p.root.appendChild(input);
    this.render(pageIndex);
    // v1.21 (D7): er en dialog åben, beholder den fokus, så fx Esc lukker dialogen og ikke feltet.
    if (!modalOpen()) input.focus({ preventScroll: true });
    else this.focusWhenModalClosed = true; // v1.21: fokus gives, når dialogen lukkes
    if (value === original) input.select();
    // v1.22 (runde 2, P3-1): et felt, der vises igen fra et udkast, rulles frem.
    if (this.scrollOnShow) {
      this.scrollOnShow = false;
      input.scrollIntoView({ block: "nearest" });
    }
    this.d.textEditorChanged();
  }

  /** Feltet vokser med teksten. */
  private fitHeight(ed: TextEditor): void {
    const s = ed.input.style;
    s.height = "0px";
    s.height = `${ed.input.scrollHeight}px`;
  }

  /** Lægger feltet over afsnittet med samme bredde, skriftstørrelse og linjeafstand som i PDF'en. */
  private placeBlockEditor(p: PageLayer, ed: TextEditor, block: BlockInfo): void {
    const v = p.view.viewport;
    const r = p.root.getBoundingClientRect();
    const [left, bottom, right, top] = block.box;
    const b = this.box(p, [left, bottom, right, top]);
    const scale = r.width / v.width;
    const pxPerPt = (b.w * scale) / Math.max(1, right - left);
    const s = ed.input.style;
    const name = block.fontName.replace(/^[A-Z]{6}\+/, "");
    const family = /courier|mono|consol/i.test(name)
      ? "'Courier New', 'Liberation Mono', Courier, monospace"
      : /times|georgia|garamond|cambria|minion|palatino|serif/i.test(name) && !/sans/i.test(name)
        ? "'Times New Roman', 'Liberation Serif', Times, serif"
        : /calibri|carlito/i.test(name)
          ? "Calibri, Carlito, Arial, sans-serif"
          : "Arial, 'Liberation Sans', Helvetica, sans-serif";
    const weight = /bold|black|heavy|semibold/i.test(name) ? "700" : "400";
    const style = /italic|oblique/i.test(name) ? "italic" : "normal";
    const size = block.size * pxPerPt;
    if (!ed.fit) {
      // Kalibrér vandret efter de rigtige linjebredder, så ombrydningen i feltet svarer til PDF'en.
      const ctx = document.createElement("canvas").getContext("2d");
      let css = 0;
      let pdf = 0;
      if (ctx) {
        ctx.font = `${style} ${weight} 100px ${family}`;
        for (const line of block.lines) {
          css += (ctx.measureText(line.text).width / 100) * block.size;
          pdf += line.width;
        }
      }
      const ratio = css > 0 && pdf > 0 ? pdf / css : 1;
      ed.fit = Math.min(1.25, Math.max(0.8, block.align === "justify" ? Math.min(ratio, 1) : ratio));
    }
    s.left = `${(b.x / v.width) * 100}%`;
    s.top = `${(b.y / v.height) * 100}%`;
    s.width = `${(b.w * scale) / ed.fit + 2}px`;
    s.transform = `scaleX(${ed.fit})`;
    s.fontFamily = family;
    s.fontWeight = weight;
    s.fontStyle = style;
    s.fontSize = `${size}px`;
    s.lineHeight = `${block.leading * pxPerPt}px`;
    s.textAlign = block.align;
    s.textIndent = block.firstIndent > 0 ? `${(block.firstIndent * pxPerPt) / ed.fit}px` : "0";
    const [cr, cg, cb] = block.color;
    s.color = `rgb(${cr} ${cg} ${cb})`;
    s.background = cr + cg + cb > 600 ? "#333" : "#fff";
    this.fitHeight(ed);
  }

  /** v1.17: pauses pointer events / hides overlay when an annotation sub-tool is active inside Rediger. */
  setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) {
      // v1.22 (Opus P3-C): teksten kasseres ikke; den huskes og vises igen, når Rediger genoptages.
      this.stashOpenText();
      this.stopAutoScroll();
      this.clearDropGhosts();
    }
    for (const p of this.pages.values()) {
      p.drag = null;
      p.hoverId = null;
      p.root.classList.toggle("is-paused", paused);
    }
  }

  /** v1.17: switches between object selection ("select") and clicking to place new text ("addText"). */
  setInsertMode(mode: "select" | "addText"): void {
    if (this.insertMode === mode) return;
    this.insertMode = mode;
    for (const [i, p] of this.pages) {
      p.hoverId = null;
      p.root.classList.toggle("is-insert-text", mode === "addText");
      this.render(i);
    }
  }

  /** v1.17: opens an inline text input at PDF coordinates (x, y) to insert a brand-new text object. */
  openNewTextEditor(
    pageIndex: number,
    x: number,
    y: number,
    fontSize: number,
    colorHex: string,
    onCommit: (text: string) => void | Promise<unknown>,
    onCancel?: () => void,
  ): boolean {
    const p = this.pages.get(pageIndex);
    if (!p || this.paused) return false;
    if (this.editor) this.finishEditor(true);
    const input = document.createElement("input");
    input.type = "text";
    input.className = "bjpdf-edit-text-input";
    input.value = "";
    input.placeholder = "Skriv tekst…";
    input.style.color = colorHex;
    input.spellcheck = false;
    input.autocomplete = "off";
    input.setAttribute("aria-label", "Indsæt ny tekst");
    const ed: TextEditor = {
      page: pageIndex,
      id: null,
      input,
      original: "",
      newPos: { x, y, fontSize },
      onCommit,
      onCancel,
    };
    for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "click", "dblclick"] as const) {
      input.addEventListener(type, (e) => {
        e.stopPropagation();
      });
    }
    const fit = (): void => {
      input.style.minWidth = `max(9rem, calc(${input.value.length + 2}ch + 1rem))`;
    };
    input.addEventListener("input", fit);
    input.addEventListener("keydown", (e) => {
      if (modalOpen()) return; // v1.21 (D7): en åben dialog får tasterne først
      e.stopPropagation();
      if (e.isComposing) return;
      if (holdPaging(e, input)) return;
      if (e.key === "Enter") {
        e.preventDefault();
        if (this.editor === ed) this.finishEditor(true);
      } else if (e.key === "Escape") {
        e.preventDefault();
        // v1.22: en holdt Esc-tast (gentagelse) lige efter, at en dialog blev lukket med Esc, må ikke kassere teksten.
        if (e.repeat || rightAfterModal()) return;
        if (this.editor === ed) this.finishEditor(false);
      }
    });
    input.addEventListener("keyup", (e) => {
      e.stopPropagation();
    });
    input.addEventListener("blur", () => {
      window.setTimeout(() => {
        if (this.editor !== ed || !input.isConnected) return;
        if (document.activeElement === input) return;
        if (focusInModal()) return; // v1.21 (D7)
        this.finishEditor(true);
      }, 0);
    });
    fit();
    this.editor = ed;
    p.root.appendChild(input);
    this.render(pageIndex);
    if (!modalOpen()) input.focus({ preventScroll: true });
    else this.focusWhenModalClosed = true;
    this.d.textEditorChanged();
    return true;
  }

    /** Closes the inline text editor; true when one was open. */
  closeTextEditor(commit = false): boolean {
    return this.finishEditor(commit);
  }

  /** Tekst, brugeren har skrevet, men som ikke er i dokumentet (åbent felt eller husket udkast). */
  hasPendingText(): boolean {
    const ed = this.editor;
    // v1.22: alle huskede udkast tæller, også hvis afsnittets id ikke findes lige nu (fx efter sletning, som fortryd kan
    // fortryde, eller hvis id'et er skiftet), så vinduet ikke kan lukkes uden at spørge.
    if (this.drafts.size > 0 || this.newTextDrafts.length > 0) return true;
    if (!ed) return false;
    return ed.newPos ? ed.input.value.trim().length > 0 : ed.input.value !== ed.original;
  }

  /**
   * v1.21 (D7): gemmer teksten i et åbent felt (som et klik udenfor). Kaldes, før «Save» i lukkedialogen gemmer,
   * fordi feltet ikke længere gemmer af sig selv, når dialogen tager fokus. Venter på, at rettelsen er afgjort.
   */
  async commitOpenText(quiet?: { reason?: string }): Promise<void> {
    if (this.editor) this.finishEditor(true, quiet);
    while (this.commits.size > 0) await Promise.allSettled([...this.commits]);
  }

  /** v1.22: teksten i det objekt, feltet hører til. */
  private anchorOf(ed: TextEditor): string | undefined {
    if (ed.id === null) return undefined;
    return this.d.objects(ed.page)?.find((x) => x.id === ed.id)?.text ?? undefined;
  }

  /** v1.22: finder det objekt, et udkast fra en tidligere session hører til, ud fra teksten. */
  private findStaleTarget(d: Draft): ObjInfo | undefined {
    if (!d.stale || d.original === undefined) return undefined;
    const norm = (t: string): string => t.replace(/\s+/g, " ").trim();
    const want = norm(d.original);
    // Afsnittet kan bestå af flere tekstobjekter (linjer), så der sammenlignes med linjen, feltet blev åbnet fra.
    const objs = (this.d.objects(d.page) ?? []).filter((x) => x.type === "text");
    let same = d.anchor !== undefined ? objs.filter((x) => norm(x.text ?? "") === norm(d.anchor!)) : [];
    if (same.length !== 1) same = objs.filter((x) => norm(x.text ?? "") === want);
    if (same.length !== 1 && d.anchor === undefined) {
      const first = norm(d.original.split("\n")[0] ?? "");
      if (first) same = objs.filter((x) => norm(x.text ?? "") === first);
    }
    return same.length === 1 ? same[0] : undefined;
  }

  /**
   * v1.22 (runde 2, P2-1): efter et sessionsskift får ALLE udkast fra den gamle session nye nøgler med det samme,
   * så et gammelt id ikke senere kan vise udkastet på et andet afsnit. Kan afsnittet ikke findes entydigt, eller er den
   * nye nøgle optaget, lægges teksten i udklipsholderen med besked.
   */
  rebindStaleDrafts(): void {
    const lost: string[] = [];
    // v1.22 (runde 3, P3-1): tag først alle gamle udkast ud, så deres gamle nøgler ikke ligner en kollision.
    const stale: Draft[] = [];
    for (const [key, d] of [...this.drafts]) {
      if (!d.stale) continue;
      stale.push(d);
      this.drafts.delete(key);
    }
    for (const d of stale) {
      const o = this.findStaleTarget(d);
      const nk = o ? draftKey(d.page, o.id) : null;
      if (!o || nk === null || this.drafts.has(nk)) {
        lost.push(d.text);
        continue;
      }
      this.drafts.set(nk, { page: d.page, text: d.text, original: d.original, anchor: o.text ?? d.anchor });
    }
    if (lost.length > 0) this.keepTexts(lost, "Husket tekst fra før noterne kunne ikke sættes ind igen.");
  }

  /** v1.22 (runde 3, P3-5): venter et udkast på, at dets side bliver tegnet? */
  isWaitingForPage(): boolean {
    return this.deferredDraft;
  }

  /** v1.22 (runde 2, P3-4): findes der udkast, hvis side ikke er tegnet lige nu? */
  hasDraftOnHiddenPage(): boolean {
    if (this.editor || this.pending) return false;
    return [...this.drafts.values()].some((d) => !d.stale && !this.pages.has(d.page)) || this.newTextDrafts.some((d) => !this.pages.has(d.page));
  }

  private currentEditor(): TextEditor | null {
    return this.editor;
  }

  /** v1.21: viser et husket udkast igen, hvis intet felt er åbent, så brugeren kan rette eller annullere det. */
  showDraft(): boolean {
    if (this.editor || this.pending || (this.drafts.size === 0 && this.newTextDrafts.length === 0) || this.paused) return false;
    const nt = this.newTextDrafts[0];
    if (nt && this.pages.has(nt.page)) {
      this.newTextDrafts.shift();
      if (this.openNewTextEditor(nt.page, nt.x, nt.y, nt.fontSize, nt.color, nt.onCommit ?? (() => undefined), nt.onCancel)) {
        const opened = this.currentEditor();
        if (opened) {
          opened.input.value = nt.text;
          opened.input.dispatchEvent(new Event("input"));
          opened.input.scrollIntoView({ block: "nearest" });
        }
        return true;
      }
      this.newTextDrafts.unshift(nt);
    }
    let hidden: number | null = null;
    for (const [key, d] of this.drafts) {
      if (d.stale) continue;
      const id = key.slice(key.indexOf(":") + 1);
      const o = this.d.objects(d.page)?.find((x) => x.id === id);
      if (o && !this.pages.has(d.page)) {
        // v1.22 (runde 2, P3-4): siden er ikke tegnet; vis udkastet, når den bliver det.
        if (hidden === null) hidden = d.page;
        continue;
      }
      if (o) {
        this.scrollOnShow = true;
        const opened = this.openTextEditor(d.page, o, true);
        if (!opened) this.scrollOnShow = false;
        return opened;
      }
    }
    // v1.22 (runde 4, P3-5): kun når intet udkast kan vises nu, udskydes det til siden tegnes.
    if (hidden !== null) {
      this.deferredDraft = true;
      this.deferredPages.add(hidden);
    }
    return false;
  }

  /** v1.22: sider, der har huskede udkast. */
  draftPages(): number[] {
    return [...new Set([...this.drafts.values()].map((d) => d.page))];
  }

  /** v1.22: huskede udkast, der ikke kunne vises igen (afsnittet findes ikke). Udkast på sider, der ikke er tegnet, beholdes. */
  takeHiddenDrafts(): string[] {
    if (this.editor || this.pending) return [];
    const out: string[] = [];
    for (const [k, d] of [...this.drafts]) {
      if (d.stale) {
        out.push(d.text);
        this.drafts.delete(k);
        continue;
      }
      if (!this.pages.has(d.page)) continue;
      const id = k.slice(k.indexOf(":") + 1);
      const objs = this.d.objects(d.page);
      if (objs && !objs.some((x) => x.id === id)) {
        out.push(d.text);
        this.drafts.delete(k);
      }
    }
    return out;
  }

  /** v1.22: lægger tekst, der ikke kunne vises, i udklipsholderen med besked (eller viser den i en dialog). */
  keepLostTexts(texts: string[], why: string): void {
    if (texts.length > 0) this.keepTexts(texts, why);
  }

  /** v1.21: et tekstfelt er åbent (eller ved at åbne). */
  hasOpenEditor(): boolean {
    return this.editor !== null || this.pending !== null;
  }

  /**
   * v1.21/v1.22: redigeringssessionen er åbnet på ny (efter noter), og objekt-id'er kan være nye. Udkast med kendt
   * afsnitstekst markeres som gamle og bindes bagefter til de nye id'er (rebindStaleDrafts); andre lægges i
   * udklipsholderen med besked, så de ikke vises på et andet afsnit.
   */
  dropDraftsAfterSessionChange(): void {
    // v1.22 (Opus v1.22 P2-2): udkast med kendt afsnitstekst beholdes og bindes bagefter til de nye id'er i rebindStaleDrafts.
    const lost: string[] = [];
    for (const [key, d] of [...this.drafts]) {
      if (d.original !== undefined) this.drafts.set(key, { ...d, stale: true });
      else {
        lost.push(d.text);
        this.drafts.delete(key);
      }
    }
    // Ny tekst (T) afhænger af placering, ikke id, og beholdes.
    if (lost.length === 0) return;
    this.keepTexts(lost, "Husket tekst fra før noterne kunne ikke sættes ind igen.");
  }

  /** v1.21: giver et åbent tekstfelt fokus igen (fx efter «Save» i lukkedialogen, når teksten blev afvist). */
  focusEditor(): void {
    const ed = this.editor;
    if (ed?.input.isConnected && !modalOpen()) ed.input.focus({ preventScroll: true });
  }

  editingId(): string | null {
    if (!this.editor) return this.pending?.id ?? null;
    return this.editor.id ?? "__new__";
  }

  private finishEditor(commit: boolean, quiet?: { reason?: string }): boolean {
    const waiting = this.pending !== null;
    this.pending = null;
    const ed = this.editor;
    if (!ed) {
      if (waiting) this.d.textEditorChanged();
      return waiting;
    }
    this.editor = null; // first: removing the field may fire blur
    const value = ed.input.value;
    ed.input.remove();
    if (ed.newPos) {
      if (commit && value.trim().length > 0) {
        // v1.21: vent på, at den nye tekst er lagt ind, før fx «Save» i lukkedialogen gemmer filen.
        const done = Promise.resolve(ed.onCommit?.(value)).catch(() => undefined);
        this.commits.add(done);
        void done.finally(() => this.commits.delete(done));
      } else ed.onCancel?.();
    } else if (commit && value !== ed.original) {
      // v1.19: målet sendes med, så et klik på et andet objekt ikke flytter rettelsen derhen.
      const done = this.d.editText(value, ed.id === null ? undefined : { id: ed.id, page: ed.page }, quiet).then((res) => {
        // Afvist (fx ikke plads): vis feltet igen med brugerens tekst, så intet går tabt.
        // v1.21: udfaldet kommer fra selve kaldet, så en senere redigering i køen ikke kan skjule en afvisning.
        if (res !== "rejected") return;
        const o = this.d.objects(ed.page)?.find((x) => x.id === ed.id);
        if (!o) return;
        if (this.editor || this.pending) {
          // Et andet felt er åbent: gem teksten som udkast til næste gang.
          if (ed.id !== null) this.drafts.set(draftKey(ed.page, ed.id), { page: ed.page, text: value, original: ed.original, anchor: this.anchorOf(ed) });
          this.d.notify?.("Din tekst kunne ikke gemmes. Den er husket og vises, når du åbner afsnittet igen.");
          return;
        }
        this.showTextEditor(ed.page, o, ed.block ?? null, value, ed.original);
      });
      this.commits.add(done);
      void done.finally(() => this.commits.delete(done));
    }
    this.d.textEditorChanged();
    return true;
  }

  private build(i: number, view: PageViewLike): PageLayer {
    const root = div("bjpdf-edit-layer");
    root.classList.toggle("is-paused", this.paused);
    root.classList.toggle("is-insert-text", this.insertMode === "addText");
    const hover = div("bjpdf-edit-hover");
    const sel = div("bjpdf-edit-sel");
    const dropGhost = div("bjpdf-edit-drop-ghost");
    for (const h of HANDLES) {
      const el = div(`bjpdf-edit-handle bjpdf-edit-handle-${h}`);
      el.dataset.handle = h;
      sel.appendChild(el);
    }
    hover.hidden = true;
    sel.hidden = true;
    dropGhost.hidden = true;
    root.append(hover, sel, dropGhost);
    const p: PageLayer = { view, root, hover, sel, dropGhost, drag: null, expected: null, movingOut: false, hoverId: null, clicks: 0 };
    const cancel = (e: PointerEvent): void => {
      if (p.drag?.pointerId !== e.pointerId) return;
      p.drag = null;
      p.clicks = 0;
      this.stopAutoScroll();
      this.clearDropGhosts();
      this.render(i);
    };
    root.addEventListener("pointerdown", (e) => this.onDown(i, p, e));
    root.addEventListener("pointermove", (e) => this.onMove(i, p, e));
    root.addEventListener("pointerup", (e) => this.onUp(i, p, e));
    root.addEventListener("pointercancel", cancel);
    root.addEventListener("lostpointercapture", cancel);
    root.addEventListener("dblclick", (e) => this.onDouble(i, p, e));
    root.addEventListener("pointerleave", () => {
      if (p.drag || p.hoverId === null) return;
      p.hoverId = null;
      this.render(i);
    });
    return p;
  }

  private local(p: PageLayer, e: MouseEvent): [number, number] {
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

  /** v1.15 (A5): a note blocks its whole bounding box (v1 rule). */
  private inAnnotation(i: number, x: number, y: number): boolean {
    if (this.d.annotHit) return this.d.annotHit(i, x, y);
    return (this.d.annotRects(i) ?? []).some((r) => boundsContain(r, x, y));
  }

  private inEditor(e: Event): boolean {
    return this.editor !== null && e.target === this.editor.input;
  }

  /** Where the object is (or will be, while a move or scale is being applied). */
  private baseBounds(p: PageLayer, o: ObjInfo): Bounds {
    return p.expected?.id === o.id ? p.expected.bounds : o.bounds;
  }

  /** Drag offset in PDF points, limited so the object keeps KEEP_ON_PAGE_PT on the page. */
  private dragDelta(p: PageLayer, drag: Drag, b: Bounds | null): [number, number] {
    const a = this.toPdf(p, drag.vsx, drag.vsy);
    const c = this.toPdf(p, drag.vx, drag.vy);
    let dx = c[0] - a[0];
    let dy = c[1] - a[1];
    if (!b) return [dx, dy];
    const v = p.view.viewport;
    const [ax, ay] = this.toPdf(p, 0, 0);
    const [bx, by] = this.toPdf(p, v.width, v.height);
    const x0 = Math.min(ax, bx), x1 = Math.max(ax, bx), y0 = Math.min(ay, by), y1 = Math.max(ay, by);
    const L = Math.min(b[0], b[2]), R = Math.max(b[0], b[2]), B = Math.min(b[1], b[3]), T = Math.max(b[1], b[3]);
    const k = KEEP_ON_PAGE_PT;
    dx = Math.min(Math.max(dx, x0 + k - R), x1 - k - L);
    dy = Math.min(Math.max(dy, y0 + k - T), y1 - k - B);
    return [dx, dy];
  }

  /** Handle corners are visual (viewport), so scaling stays right on rotated pages. */
  private grip(p: PageLayer, o: ObjInfo, handle: Handle): Grip | null {
    const b = this.box(p, this.baseBounds(p, o));
    const corner = (c: Handle): [number, number] => [c.endsWith("w") ? b.x : b.x + b.w, c.startsWith("n") ? b.y : b.y + b.h];
    const [hx, hy] = this.toPdf(p, ...corner(handle));
    const [ax, ay] = this.toPdf(p, ...corner(OPPOSITE[handle]));
    const wPt = Math.abs(hx - ax);
    const hPt = Math.abs(hy - ay);
    const sgx = wPt >= MIN_EXTENT_PT ? Math.sign(hx - ax) : 0;
    const sgy = hPt >= MIN_EXTENT_PT ? Math.sign(hy - ay) : 0;
    if (sgx === 0 && sgy === 0) return null;
    return { id: o.id, handle, ax, ay, sgx, sgy, w: wPt, h: hPt, keepRatio: o.type === "image" && sgx !== 0 && sgy !== 0 };
  }

  /** Scale factors and resulting bounds for the current handle drag. */
  private scaleFor(p: PageLayer, drag: Drag): { sx: number; sy: number; bounds: Bounds } | null {
    const g = drag.grip;
    if (!g) return null;
    const [px, py] = this.toPdf(p, drag.vx, drag.vy);
    // Never below MIN_SIZE_PT; an object already smaller than that can't shrink further.
    const floorX = g.sgx === 0 ? 1 : Math.min(1, MIN_SIZE_PT / g.w);
    const floorY = g.sgy === 0 ? 1 : Math.min(1, MIN_SIZE_PT / g.h);
    let sx = g.sgx === 0 ? 1 : Math.max(((px - g.ax) * g.sgx) / g.w, floorX);
    let sy = g.sgy === 0 ? 1 : Math.max(((py - g.ay) * g.sgy) / g.h, floorY);
    if (g.keepRatio && !drag.free) {
      // The axis the pointer changed most decides; the other follows.
      const s = Math.max(Math.abs(sx - 1) >= Math.abs(sy - 1) ? sx : sy, floorX, floorY);
      sx = s;
      sy = s;
    }
    const x2 = g.ax + g.sgx * g.w * sx;
    const y2 = g.ay + g.sgy * g.h * sy;
    return { sx, sy, bounds: [Math.min(g.ax, x2), Math.min(g.ay, y2), Math.max(g.ax, x2), Math.max(g.ay, y2)] };
  }

  private onDown(i: number, p: PageLayer, e: PointerEvent): void {
    if (e.button !== 0 || this.inEditor(e) || p.drag) return;
    // v1.22 (runde 2, P3-7): andet tryk i et dobbeltklik på baggrunden ved en dialog lander på siden; det må ikke gemme feltets tekst.
    if ((this.editor || this.pending) && rightAfterModal()) return;
    e.preventDefault();
    // A press elsewhere ends inline editing first (committing a change), as a blur would.
    if (this.editor) this.finishEditor(true);
    const [vx, vy] = this.local(p, e);
    const [x, y] = this.toPdf(p, vx, vy);
    if (this.insertMode === "addText") {
      this.d.placeText?.(i, x, y);
      return;
    }
    const o = this.selectedObj(i);
    let mode: DragMode = "select";
    let grip: Grip | null = null;
    // v1.15 (A5): a press on a note never moves or scales anything, wherever it is released.
    if (this.inAnnotation(i, x, y)) {
      mode = "blocked";
    } else if (this.d.annotRects(i) === undefined) {
      mode = "select";
      void this.d.ensureObjects(i);
    } else if (o) {
      const handle = handleOf(e.target);
      if (handle) {
        grip = this.grip(p, o, handle);
        mode = grip ? "scale" : "select";
      } else if (boundsContain(this.baseBounds(p, o), x, y, 1)) {
        mode = "move";
      }
    }
    const b0 = o ? this.baseBounds(p, o) : null;
    const minX = b0 ? Math.min(b0[0], b0[2]) : 0;
    const minY = b0 ? Math.min(b0[1], b0[3]) : 0;
    const objW = b0 ? Math.max(8, Math.abs(b0[2] - b0[0])) : 0;
    const objH = b0 ? Math.max(8, Math.abs(b0[3] - b0[1])) : 0;
    const crossPageAllowed = !!o && (o.type === "image" || (o.type === "text" && !o.invisible)) && !!this.d.moveToPage;
    p.drag = {
      pointerId: e.pointerId,
      mode,
      csx: e.clientX,
      csy: e.clientY,
      vsx: vx,
      vsy: vy,
      vx,
      vy,
      moving: false,
      free: e.shiftKey,
      grip,
      grabDx: b0 ? x - minX : 0,
      grabDy: b0 ? y - minY : 0,
      objW,
      objH,
      crossPageAllowed,
      targetPage: null,
    };
    p.hoverId = null;
    try {
      p.root.setPointerCapture(e.pointerId);
    } catch {
      // Capture is best effort (pointer may already be gone).
    }
    this.render(i);
  }

  private onMove(i: number, p: PageLayer, e: PointerEvent): void {
    const [vx, vy] = this.local(p, e);
    const drag = p.drag;
    if (drag && e.pointerId === drag.pointerId) {
      if (!drag.moving && Math.hypot(e.clientX - drag.csx, e.clientY - drag.csy) >= DRAG_THRESHOLD_PX) drag.moving = true;
      drag.vx = vx;
      drag.vy = vy;
      drag.free = e.shiftKey;
      if (drag.moving && drag.mode === "move") {
        if (drag.crossPageAllowed) {
          this.updateAutoScroll(p.root, e.clientY);
          const targetIdx = this.findPageAt(e.clientX, e.clientY);
          if (targetIdx !== null && targetIdx !== i) {
            const targetP = this.pages.get(targetIdx);
            if (targetP) {
              drag.targetPage = targetIdx;
              const destBounds = this.dropBoundsOn(targetP, e.clientX, e.clientY, drag);
              this.showDropGhost(targetIdx, destBounds);
              this.render(i);
              return;
            }
          }
        }
        drag.targetPage = null;
        this.clearDropGhosts();
        this.render(i);
      } else if (drag.moving && drag.mode === "scale") {
        this.render(i);
      }
      return;
    }
    if (this.insertMode === "addText") {
      if (p.hoverId !== null) {
        p.hoverId = null;
        this.render(i);
      }
      p.root.classList.remove("is-over-selection");
      return;
    }
    const [x, y] = this.toPdf(p, vx, vy);
    const blocked = this.inAnnotation(i, x, y);
    const sel = this.selectedObj(i);
    p.root.classList.toggle("is-over-selection", !blocked && !!sel && boundsContain(this.baseBounds(p, sel), x, y, 1));
    const id = blocked ? null : (this.d.hover(i, x, y)?.id ?? null);
    if (id !== p.hoverId) {
      p.hoverId = id;
      this.render(i);
    }
  }

  private onUp(i: number, p: PageLayer, e: PointerEvent): void {
    const drag = p.drag;
    // A5: a release without a press on this layer (e.g. a drag that started elsewhere) never selects.
    if (!drag || e.pointerId !== drag.pointerId) return;
    p.drag = null;
    const [vx, vy] = this.local(p, e);
    drag.vx = vx;
    drag.vy = vy;
    drag.free = e.shiftKey;
    if (Math.hypot(e.clientX - drag.csx, e.clientY - drag.csy) >= DRAG_THRESHOLD_PX) drag.moving = true;
    // Et tryk på et håndtag uden træk tæller også som klik: om et lille tekstobjekt (ét tegn, fx fra Chrome)
    // dækker håndtagene hele tegnet, så dobbeltklikkets andet tryk ellers gik tabt.
    const onHandle = drag.mode === "scale" && this.selectedObj(i)?.type === "text" && this.tinySelection(p);
    const click = !drag.moving && (drag.mode === "select" || drag.mode === "move" || onHandle);
    p.clicks = click ? p.clicks + 1 : 0;
    if (drag.mode === "blocked") {
      this.render(i);
      this.d.annotation(i);
      return;
    }
    if (drag.mode === "scale") {
      if (drag.moving) this.commitScale(i, p, drag);
      else this.render(i);
      return;
    }
    this.stopAutoScroll();
    if (drag.mode === "move" && drag.moving) {
      if (drag.crossPageAllowed) {
        const targetIdx = this.findPageAt(e.clientX, e.clientY);
        if (targetIdx !== null && targetIdx !== i) {
          const targetP = this.pages.get(targetIdx);
          if (targetP) {
            this.commitMoveToPage(i, targetIdx, targetP, e.clientX, e.clientY, drag);
            return;
          }
        }
      }
      this.clearDropGhosts();
      this.commitMove(i, p, drag);
      return;
    }
    this.clearDropGhosts();
    this.render(i);
    if (!click) return; // A5: a drag never selects what lies under the release point
    const [x, y] = this.toPdf(p, drag.vsx, drag.vsy);
    this.d.click(i, x, y);
  }

  /** Markeringen er så lille på skærmen, at håndtagene dækker den. */
  private tinySelection(p: PageLayer): boolean {
    const r = p.sel.getBoundingClientRect();
    return r.width < 24;
  }

  private onDouble(i: number, p: PageLayer, e: MouseEvent): void {
    if (e.button !== 0 || this.inEditor(e)) return;
    e.preventDefault();
    if (p.clicks < 2) return; // both halves must be real clicks, not drags or presses on a note
    p.clicks = 0;
    const [vx, vy] = this.local(p, e);
    const [x, y] = this.toPdf(p, vx, vy);
    if (this.inAnnotation(i, x, y)) return;
    this.d.doubleClick(i, x, y);
  }

  private commitMove(i: number, p: PageLayer, drag: Drag): void {
    const o = this.selectedObj(i);
    const base = o ? this.baseBounds(p, o) : null;
    const [dx, dy] = this.dragDelta(p, drag, base);
    const exp = o && base ? { id: o.id, bounds: shift(base, dx, dy) } : null;
    if (exp) p.expected = exp;
    this.render(i);
    void this.d.move(dx, dy).finally(() => {
      if (exp && p.expected === exp) p.expected = null;
      this.render(i);
    });
  }

  private findPageAt(clientX: number, clientY: number): number | null {
    for (const [idx, layer] of this.pages) {
      const r = layer.view.div.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
        return idx;
      }
    }
    return null;
  }

  private dropBoundsOn(targetP: PageLayer, clientX: number, clientY: number, drag: Drag): Bounds {
    const r = targetP.root.getBoundingClientRect();
    const v = targetP.view.viewport;
    const vx = ((clientX - r.left) * v.width) / (r.width || 1);
    const vy = ((clientY - r.top) * v.height) / (r.height || 1);
    const [tx, ty] = this.toPdf(targetP, vx, vy);
    const [ax, ay] = this.toPdf(targetP, 0, 0);
    const [bx, by] = this.toPdf(targetP, v.width, v.height);
    const x0 = Math.min(ax, bx), x1 = Math.max(ax, bx), y0 = Math.min(ay, by), y1 = Math.max(ay, by);
    const x = clampSpan(tx - drag.grabDx, x0, x1, drag.objW);
    const y = clampSpan(ty - drag.grabDy, y0, y1, drag.objH);
    return [x, y, x + drag.objW, y + drag.objH];
  }

  private showDropGhost(targetIdx: number, bounds: Bounds): void {
    for (const [idx, layer] of this.pages) {
      if (idx === targetIdx) {
        place(layer.dropGhost, this.box(layer, bounds), layer.view.viewport);
      } else {
        layer.dropGhost.hidden = true;
      }
    }
  }

  private clearDropGhosts(): void {
    for (const layer of this.pages.values()) {
      layer.dropGhost.hidden = true;
    }
  }

  private updateAutoScroll(root: HTMLElement, clientY: number): void {
    const scroller = root.closest<HTMLElement>(".viewer-container");
    if (!scroller) {
      this.stopAutoScroll();
      return;
    }
    const r = scroller.getBoundingClientRect();
    let speed = 0;
    if (clientY < r.top + AUTO_SCROLL_EDGE_PX) {
      const ratio = Math.min(1, (r.top + AUTO_SCROLL_EDGE_PX - clientY) / AUTO_SCROLL_EDGE_PX);
      speed = -Math.max(4, Math.round(ratio * AUTO_SCROLL_MAX_PX));
    } else if (clientY > r.bottom - AUTO_SCROLL_EDGE_PX) {
      const ratio = Math.min(1, (clientY - (r.bottom - AUTO_SCROLL_EDGE_PX)) / AUTO_SCROLL_EDGE_PX);
      speed = Math.max(4, Math.round(ratio * AUTO_SCROLL_MAX_PX));
    }
    this.scrollSpeed = speed;
    this.scrollEl = scroller;
    if (speed === 0) {
      this.stopAutoScroll();
    } else if (this.scrollRaf === null) {
      const tick = (): void => {
        if (!this.scrollEl || this.scrollSpeed === 0) {
          this.scrollRaf = null;
          return;
        }
        this.scrollEl.scrollTop += this.scrollSpeed;
        this.scrollRaf = window.requestAnimationFrame(tick);
      };
      this.scrollRaf = window.requestAnimationFrame(tick);
    }
  }

  private stopAutoScroll(): void {
    this.scrollSpeed = 0;
    this.scrollEl = null;
    if (this.scrollRaf !== null) {
      window.cancelAnimationFrame(this.scrollRaf);
      this.scrollRaf = null;
    }
  }

  private commitMoveToPage(
    sourceIdx: number,
    targetIdx: number,
    targetP: PageLayer,
    clientX: number,
    clientY: number,
    drag: Drag,
  ): void {
    const srcP = this.pages.get(sourceIdx);
    const destBounds = this.dropBoundsOn(targetP, clientX, clientY, drag);
    if (srcP) srcP.movingOut = true;
    this.showDropGhost(targetIdx, destBounds);
    this.render(sourceIdx);
    const fn = this.d.moveToPage;
    if (!fn) {
      if (srcP) srcP.movingOut = false;
      this.clearDropGhosts();
      return;
    }
    void fn(targetIdx, destBounds[0], destBounds[1]).finally(() => {
      if (srcP) srcP.movingOut = false;
      this.clearDropGhosts();
      this.renderAll();
    });
  }

  private commitScale(i: number, p: PageLayer, drag: Drag): void {
    const o = this.selectedObj(i);
    const g = drag.grip;
    const r = this.scaleFor(p, drag);
    if (!o || !g || !r || g.id !== o.id || (Math.abs(r.sx - 1) < 1e-4 && Math.abs(r.sy - 1) < 1e-4)) {
      this.render(i);
      return;
    }
    const exp = { id: o.id, bounds: r.bounds };
    p.expected = exp;
    this.render(i);
    void this.d.scale(r.sx, r.sy, g.ax, g.ay).finally(() => {
      if (p.expected === exp) p.expected = null;
      this.render(i);
    });
  }

  private box(p: PageLayer, b: Bounds): Box {
    const v = p.view.viewport;
    const a = v.convertToViewportPoint(b[0], b[1]);
    const c = v.convertToViewportPoint(b[2], b[3]);
    const x1 = a[0] ?? 0, y1 = a[1] ?? 0, x2 = c[0] ?? 0, y2 = c[1] ?? 0;
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
  }

  /** Centres the field vertically on the line; its font follows the rendered line height (never below 1rem). */
  private placeEditor(p: PageLayer, ed: TextEditor): void {
    const v = p.view.viewport;
    if (v.width <= 0 || v.height <= 0) return;
    const s = ed.input.style;
    const r = p.root.getBoundingClientRect();
    if (ed.newPos) {
      const pt = v.convertToViewportPoint(ed.newPos.x, ed.newPos.y);
      const ptTop = v.convertToViewportPoint(ed.newPos.x, ed.newPos.y + ed.newPos.fontSize);
      const vx = pt[0] ?? 0;
      const vyBase = pt[1] ?? 0;
      const vyTop = ptTop[1] ?? vyBase;
      const vyMid = (vyBase + vyTop) / 2;
      const hVp = Math.max(Math.abs(vyTop - vyBase), 12);
      s.left = `${(Math.max(0, Math.min(vx, v.width - 40)) / v.width) * 100}%`;
      s.top = `${(Math.max(12, Math.min(vyMid, v.height - 12)) / v.height) * 100}%`;
      s.width = "auto";
      const px = (hVp * r.height) / v.height;
      s.setProperty("--bjpdf-edit-text-size", `${Math.max(px, 12)}px`);
      return;
    }
    if (ed.block) {
      this.placeBlockEditor(p, ed, ed.block);
      return;
    }
    const o = this.d.objects(ed.page)?.find((x) => x.id === ed.id);
    if (!o) return;
    const b = this.box(p, this.baseBounds(p, o));
    s.left = `${(b.x / v.width) * 100}%`;
    s.top = `${((b.y + b.h / 2) / v.height) * 100}%`;
    s.width = `${(Math.max(b.w, 1) / v.width) * 100}%`;
    const px = (b.h * r.height) / v.height;
    s.setProperty("--bjpdf-edit-text-size", `${Math.max(px * EDITOR_FONT_SHARE, 0)}px`);
  }

  private render(i: number): void {
    const p = this.pages.get(i);
    if (!p) return;
    const v = p.view.viewport;
    const sel = this.selectedObj(i);
    const drag = p.drag;
    const live = !!drag?.moving && (drag.mode === "move" || drag.mode === "scale");
    let selBounds: Bounds | null = sel ? this.baseBounds(p, sel) : null;
    if (sel && selBounds && drag && live) {
      if (drag.mode === "move") {
        const [dx, dy] = this.dragDelta(p, drag, selBounds);
        selBounds = shift(selBounds, dx, dy);
      } else if (drag.grip?.id === sel.id) {
        selBounds = this.scaleFor(p, drag)?.bounds ?? selBounds;
      }
    }
    const leaving = p.movingOut || (live && drag?.mode === "move" && drag.targetPage !== null && drag.targetPage !== i);
    place(p.sel, p.movingOut ? null : selBounds ? this.box(p, selBounds) : null, v);
    p.sel.classList.toggle("is-ghost", live || !!p.expected);
    p.sel.classList.toggle("is-leaving", leaving);
    const ed = this.editor;
    p.sel.classList.toggle("is-editing", ed?.page === i && ed.id === sel?.id);
    const hov = !drag && p.hoverId && p.hoverId !== sel?.id ? this.d.objects(i)?.find((o) => o.id === p.hoverId) : undefined;
    place(p.hover, hov ? this.box(p, hov.bounds) : null, v);
    if (hov) p.hover.dataset.label = TYPE_LABEL[hov.type];
    p.root.classList.toggle("is-dragging", live && drag?.mode === "move");
    p.root.classList.toggle("is-blocked", drag?.mode === "blocked");
    if (drag?.mode === "scale" && drag.grip) {
      p.root.dataset.scale = drag.grip.handle === "nw" || drag.grip.handle === "se" ? "nwse" : "nesw";
    } else {
      p.root.removeAttribute("data-scale");
    }
    if (ed?.page === i) this.placeEditor(p, ed);
  }
}
