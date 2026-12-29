// v1.13 (RED-107): én kopi af pdfium.wasm – Vite udsender den som asset (samme fil som bibliotekets egen henvisning).
import { EditClient } from "./rpc";
import { EditWorkerError, invertMatrix, type Bounds, type Matrix6, type ObjInfo, type ObjType } from "./protocol";
import { evaluateEntry } from "./entryRules";
import { classifyProbe, classifySignals, entryNotice, isCopyOnly, mayBeProtected, unknownPolicy, type DocPolicy, type DocSignals } from "./docPolicy";
import { boundsContain, hitTest } from "./hitTest";
import { EditOverlay, TYPE_LABEL, type OverlayDelegate } from "./EditOverlay";

/** v1.21: udfaldet af én tekstrettelse. */
export type TextEditOutcome = "applied" | "rejected" | "unchanged";

export interface PageViewLike {
  div: HTMLDivElement;
  /** Live: follows pdf.js re-layout (zoom, rotation). */
  readonly viewport: {
    convertToPdfPoint(x: number, y: number): number[];
    convertToViewportPoint(x: number, y: number): number[];
    width: number;
    height: number;
  };
  /** false while pdf.js (re)draws the page; the geometry is valid regardless. */
  readonly rendered?: boolean;
}

export interface EditHost {
  getBaselineBytes(): Promise<Uint8Array>;
  password(): string | undefined;
  pageCount(): number;
  getPageView(pageIndex: number): PageViewLike | null;
  /** `version`: the viewer's content version the bytes contain (read with contentVersion() before they were produced). */
  reload(bytes: Uint8Array, version: number): Promise<void>;
  contentVersion(): number;
  setAnnotationEditing(enabled: boolean): Promise<void>;
  /** Finishes stamps being inserted and commits free text, so pdf.js' annotation storage is complete. */
  settleAnnotations(): Promise<void>;
  /** v1.14: noter, der kun findes i pdf.js (ikke i de indlæste bytes). */
  hasPendingAnnotations?(): boolean;
  getAnnotationRects(pageIndex: number): Promise<Bounds[]>;
  /** D12: rammer punktet en note? Inde i en pennestregs ramme tæller kun blækket. */
  annotationHitSync?(pageIndex: number, x: number, y: number): boolean | undefined;
  prepareAnnotationInk?(pageIndex: number): Promise<void>;
  onPageRendered(cb: (pageIndex: number) => void): () => void;
  /** Må returnere en funktion, der fortryder markeringen (bruges, når en rettelse afvises). */
  markContentDirty(): void | (() => void);
  toast(message: string, kind?: "info" | "error"): void;
  setStatus(message: string | null): void;
  /** v1.27 (D17): billige tegn på beskyttelse fra pdf.js. */
  docSignals?(): Promise<DocSignals>;
  /** v1.27 (D17): de indlæste bytes uden ventende noter. */
  loadedBytes?(): Promise<Uint8Array>;
}

export interface EditState {
  active: boolean;
  busy: boolean;
  selectedId: string | null;
  /** v1.15: type og (kun tekst) indhold af det valgte objekt. */
  selectedType: ObjType | null;
  selectedText: string | null;
  /** v1.15: inline tekstredigering er åben. */
  editingText: boolean;
  /** v1.17: PDFium-overlay er sat på pause, mens overstregning/tegning/underskrift bruges i Rediger. */
  paused: boolean;
  /** v1.17: aktivt PDFium-værktøj i Rediger ("select" eller "addText"). */
  insertMode: "select" | "addText";
  canUndo: boolean;
  canRedo: boolean;
  reloadMs: number[];
  reloadCount: number;
  lastError: string | null;
  /** v1.27 (D17): sat, mens Rediger kun giver annoteringer og underskrift. */
  annotOnly?: DocPolicy | null;
}

export const EDIT_STATUS = "Editing page content – click an object to select it, drag to move. Esc deselects.";
export const ANNOTATION_STATUS = "This is an annotation – edit it with the annotation tools.";
export const LOCKED_STATUS = "This element can't be edited.";
export const INIT_FAILED = "The editing engine could not be loaded. Page content editing is unavailable.";
export const NOT_APPLIED = "Your latest content edits could not be applied to the document.";
export const ENGINE_STOPPED = "The editing engine stopped, so page content editing has ended. Moves that were not yet shown on the page are lost.";
export const INVISIBLE_TEXT = "This text is an invisible layer (scanned page) and can't be edited.";
export const TEXT_OVERLAP = "The edited line overlaps another element or extends beyond the page. Press Ctrl+Z to undo.";
export const TEXT_EDIT_STATUS = "Ret tekst: Enter = ny linje · Ctrl+Enter eller klik udenfor = gem · Esc = annullér";
/** v1.15 (RED-057): mindst 50 trin. */
export const MAX_UNDO = 100;
const RELOAD_DEBOUNCE_MS = 60;
const RELOAD_MIN_GAP_MS = 250;
const RELOAD_HISTORY = 20;
/** v1.15 (RED-021): objekter, der dækker mere end dette af siden, er baggrund og tæller ikke som overlap. */
const BACKGROUND_SHARE = 0.95;

type EnterResult = { ok: boolean; refused?: string };

/** v1.15: ét fortryd-/gendan-trin. */
type UndoEntry =
  | { kind: "move"; id: string; page: number; dx: number; dy: number }
  | { kind: "scale"; id: string; page: number; fwd: Matrix6; inv: Matrix6 }
  /** `detachToken` holder det slettede objekt, mens trinnet kan fortrydes; null efter restore (gendan sletter igen). */
  | { kind: "delete"; id: string; page: number; detachToken: string | null }
  /** `detachToken` holder altid den version, der ikke står på siden. */
  | { kind: "editText" | "replaceImage"; id: string; page: number; detachToken: string }
  /** v1.19: et helt afsnit (ombrydning og skub) som ét trin. */
  | { kind: "block"; page: number; detachToken: string; before: string; after: string | null }
  /** v1.17: `detachToken` holder det indsatte objekt efter Fortryd (klar til Gentag); null mens det står på siden. */
  | { kind: "add"; id: string; page: number; detachToken: string | null }
  /**
   * v1.18: atomisk flytning af objekt mellem to sider.
   * I undoStack holder `detachToken` det oprindelige objekt på `fromPage`; i redoStack holder det objektet på `toPage`.
   */
  | { kind: "moveToPage"; fromId: string; fromPage: number; toId: string; toPage: number; detachToken: string };

type ClipboardItem =
  | {
      kind: "image";
      width: number;
      height: number;
      rgba: Uint8Array;
      drawWidth: number;
      drawHeight: number;
      sourcePage: number;
      sourceBounds: Bounds;
    }
  | {
      kind: "text";
      text: string;
      fontSize: number;
      color: [number, number, number, number];
      baselineOffset: number;
      sourcePage: number;
      sourceBounds: Bounds;
    };

function clampCoord(pos: number, min: number, max: number, size: number): number {
  if (size >= max - min) return min;
  return Math.min(Math.max(pos, min), max - size);
}

function baselineOffsetOf(matrixY: number, bottomY: number, fontSize: number): number {
  const diff = matrixY - bottomY;
  if (Number.isFinite(diff) && diff >= 0 && diff <= fontSize * 0.6) return diff;
  return Math.max(0, fontSize * 0.2);
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const liveToken = (s: UndoEntry): string | null => (s.kind === "move" || s.kind === "scale" ? null : s.detachToken);

const norm = (b: Bounds): Bounds => [Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])];

export function hexToRgba(hex: string): [number, number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [31, 29, 26, 255];
  const n = Number.parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
}

function wasmUrl(): string {
  // Vite udsender filen som asset (new URL med import.meta.url) – samme fil som bibliotekets egen henvisning.
  return new URL("../../node_modules/@embedpdf/pdfium/dist/pdfium.wasm", import.meta.url).href;
}

function describe(o: ObjInfo): string {
  const w = Math.round(Math.abs(o.bounds[2] - o.bounds[0]));
  const h = Math.round(Math.abs(o.bounds[3] - o.bounds[1]));
  return `${TYPE_LABEL[o.type]} · ${w} × ${h} pt`;
}

export class EditController {
  private readonly host: EditHost;
  private readonly factory: () => EditClient;
  private clientP: Promise<EditClient> | null = null;
  private client: EditClient | null = null;
  /** v1.13 (RED-071): sideindhold er ændret i dette dokument, så Gem skriver hele filen igen. */
  private contentEdited = false;
  private sid: string | null = null;
  private readonly st: EditState = {
    active: false,
    busy: false,
    selectedId: null,
    selectedType: null,
    selectedText: null,
    editingText: false,
    paused: false,
    insertMode: "select",
    canUndo: false,
    canRedo: false,
    reloadMs: [],
    reloadCount: 0,
    lastError: null,
    annotOnly: null,
  };
  /** v1.27 (D17): klassifikation af det åbne dokument. undefined = ikke undersøgt, null = almindelig PDF. */
  private policy: DocPolicy | null | undefined = undefined;
  private policyRun: Promise<DocPolicy | null> | null = null;
  private docGen = 0;
  private selPage = -1;
  private newTextFontSize = 16;
  private newTextColorHex = "#1F1D1A";
  private clipboard: ClipboardItem | null = null;
  private pendingClip: Promise<void> | null = null;
  private pasteCount = 0;
  private lastPastePage = -1;
  private selToken = 0;
  private readonly cache = new Map<number, ObjInfo[]>();
  private readonly loading = new Map<number, Promise<ObjInfo[]>>();
  /** v1.15 (A5): notesrammer pr. side; ændres ikke, mens Edit er slået til (noteværktøjerne er slået fra). */
  private readonly annots = new Map<number, Bounds[]>();
  private undoStack: UndoEntry[] = [];
  private redoStack: UndoEntry[] = [];
  private readonly listeners = new Set<() => void>();
  private overlay: EditOverlay | null = null;
  /** v1.22 (runde 2, P3-5): årsagen til, at den seneste stille gemning blev afvist. */
  quietRejectionReason: string | null = null;
  private unsubRendered: (() => void) | null = null;
  private entering: Promise<EnterResult> | null = null;
  private chain: Promise<void> = Promise.resolve();
  private pending = 0;
  private reloadTimer: ReturnType<typeof setTimeout> | null = null;
  private reloading: Promise<void> | null = null;
  private wanted = 0;  // sequence of the newest commit needing a reload
  private done = 0;    // sequence covered by the last finished reload attempt
  private applied = 0; // sequence of the newest commit the viewer actually shows (successful reload)
  private holds = 0;   // writes in progress (hold): reloads wait unless forced
  private forced = false;
  private commitAt = 0;
  private lastReloadStart = -Infinity;
  private closing = false;
  private idleWaiters: (() => void)[] = [];

  private status: string | null = null;

  constructor(host: EditHost, clientFactory?: () => EditClient) {
    this.host = host;
    this.factory = clientFactory ?? (() => EditClient.create());
  }

  isEntering(): boolean {
    return this.entering !== null;
  }

  // v1.14 (A3): Edit/Done som ønsket tilstand. Hvert tryk på E vender det ønskede; en enkelt løkke får virkeligheden til at
  // stemme, uden at to åbninger eller lukninger overlapper. Før kunne et tryk, mens Edit stadig åbnede, blive væk
  // (eller to hurtige tryk ende i Edit), og noteværktøjerne stod så slået fra.
  private want = false;
  private recon: Promise<EnterResult | null> | null = null;

  toggle(): Promise<EnterResult | null> {
    if (!this.recon) this.want = this.st.active;
    this.want = !this.want;
    return this.reconcile();
  }

  private reconcile(): Promise<EnterResult | null> {
    if (this.recon) return this.recon;
    // Review H1: ingen synkron gennemløb – ellers kører finally før tildelingen, og recon hænger fast.
    if (this.want === this.st.active || this.closing) return Promise.resolve(null);
    this.recon = (async () => {
      let last: EnterResult | null = null;
      try {
        while (this.want !== this.st.active && !this.closing) {
          if (this.want) {
            last = await this.enter();
            if (!last.ok || !this.st.active) this.want = false;
          } else {
            await this.exit();
            if (this.st.active) this.want = true; // Done kunne ikke gennemføres; Edit forbliver slået til
          }
        }
      } catch (e) {
        console.error(e);
        this.want = this.st.active;
      } finally {
        this.recon = null;
      }
      return last;
    })();
    return this.recon;
  }

  enter(): Promise<EnterResult> {
    if (this.st.active) return Promise.resolve({ ok: true });
    this.entering ??= this.doEnter().finally(() => {
      this.entering = null;
    });
    return this.entering;
  }

  private async doEnter(): Promise<EnterResult> {
    // v1.27 (D17): et allerede klassificeret dokument går direkte til annotering uden at røre noterne.
    if (this.policy && isCopyOnly(this.policy) && !this.policy.unknown) return this.enterAnnotOnly(this.policy);
    let client: EditClient;
    try {
      client = await this.ensureClient();
    } catch (e) {
      this.st.lastError = errText(e);
      if (this.canFallBack()) return this.enterAnnotOnly(await this.fallbackPolicy());
      this.host.toast(INIT_FAILED, "error");
      this.emit();
      return { ok: false, refused: INIT_FAILED };
    }
    let sid: string | null = null;
    let notice: string | undefined;
    let refused: string | null = null;
    let viewCopy: Uint8Array | null = null;
    let baselineVersion = 0;
    let limited: DocPolicy | null = null;
    let failed = false;
    try {
      // #3: tools off and pending stamps/free text settled BEFORE the baseline is taken, so nothing exists
      // only in pdf.js' annotation storage when the first reload replaces it.
      await this.host.setAnnotationEditing(false);
      await this.host.settleAnnotations();
      // v1.14 (A2): findes nye noter kun i pdf.js, indlæses baseline i visningen, så noternes rammer kendes.
      const needsViewReload = this.host.hasPendingAnnotations?.() ?? false;
      baselineVersion = this.host.contentVersion();
      const baseline = await this.host.getBaselineBytes();
      if (needsViewReload) viewCopy = baseline.slice();
      const pw = this.host.password();
      const probe = await client.probe(baseline, pw);
      const verdict = evaluateEntry(probe);
      limited = classifyProbe(probe, pw !== undefined);
      if (!verdict.allow) {
        refused = verdict.message ?? "Editing is not available for this document.";
      } else {
        this.policy = null;
        notice = verdict.notice;
        // #17: probe copied the baseline; open takes over its buffer instead of copying again.
        sid = await client.open(baseline, pw, true);
      }
    } catch (e) {
      refused = `The document could not be opened for editing: ${errText(e)}`;
      this.st.lastError = refused;
      failed = this.canFallBack();
      if (!failed) this.host.toast(refused, "error");
    }
    if (limited) return this.enterAnnotOnly(limited);
    if (failed) return this.enterAnnotOnly(await this.fallbackPolicy());
    if (refused !== null || sid === null) {
      await this.host.setAnnotationEditing(true).catch(() => undefined);
      this.emit();
      return { ok: false, refused: refused ?? "Editing is not available for this document." };
    }
    if (viewCopy) {
      try {
        await this.host.reload(viewCopy, baselineVersion);
      } catch (e) {
        // Visningen beholder noterne i pdf.js; kun note-genkendelsen ved klik kan mangle.
        console.error(e);
      }
    }
    // Review H3: dokumentet kan være lukket eller motoren udskiftet, mens visningen blev indlæst.
    if (this.closing || this.client !== client) {
      await client.close(sid).catch(() => undefined);
      await this.host.setAnnotationEditing(true).catch(() => undefined);
      this.emit();
      return this.closing ? { ok: false } : { ok: false, refused: "The document changed while Edit was opening." };
    }
    this.sid = sid;
    this.cache.clear();
    this.loading.clear();
    this.annots.clear();
    this.resetHistory();
    this.st.active = true;
    this.st.selectedId = null;
    this.selPage = -1;
    this.overlay = new EditOverlay((i) => this.host.getPageView(i), this.delegate());
    const n = this.host.pageCount();
    for (let i = 0; i < n; i++) this.overlay.attach(i);
    this.unsubRendered = this.host.onPageRendered((i) => this.overlay?.attach(i));
    this.host.setStatus(EDIT_STATUS);
    if (notice) this.host.toast(notice, "info");
    this.emit();
    return { ok: true };
  }

  /** v1.27 (D17): er indholdet allerede redigeret, bevares den hidtidige afvisning, så et nyt forsøg kan genoptage det. */
  private canFallBack(): boolean {
    return !this.contentEdited && !this.closing;
  }

  private async fallbackPolicy(): Promise<DocPolicy> {
    if (this.policy) return this.policy;
    const pw = this.host.password() !== undefined;
    try {
      return this.host.docSignals ? classifySignals(await this.host.docSignals()) : unknownPolicy(pw);
    } catch {
      return unknownPolicy(pw);
    }
  }

  /** v1.27 (D17): Rediger uden PDFium-session. Notelaget er slået til hele tiden, og visningen genindlæses aldrig. */
  private async enterAnnotOnly(policy: DocPolicy): Promise<EnterResult> {
    await this.host.setAnnotationEditing(true).catch(() => undefined);
    if (this.closing) return { ok: false };
    // Et midlertidigt motorudfald låses ikke fast for almindelige dokumenter.
    if (!policy.unknown || isCopyOnly(policy)) this.policy = policy;
    this.sid = null;
    this.cache.clear();
    this.loading.clear();
    this.annots.clear();
    this.resetHistory();
    this.st.active = true;
    this.st.paused = true;
    this.wantPaused = true;
    this.st.annotOnly = policy;
    this.st.insertMode = "select";
    this.st.selectedId = null;
    this.selPage = -1;
    this.host.toast(entryNotice(policy), "info");
    this.emit();
    return { ok: true };
  }

  /**
   * v1.27 (D17): skal ændringer i dokumentet gemmes som en ny fil? Undersøger kun dokumenter med tegn på
   * beskyttelse eller formularfelter, så almindelige PDF'er gemmes som før.
   */
  /** false, når det allerede er afgjort, at dokumentet gemmes som hidtil. O22: gælder også uden ændringer. */
  needsCopyCheck(): boolean {
    if (this.contentEdited || this.policy === null) return false;
    return this.policy ? isCopyOnly(this.policy) : true;
  }

  copyPolicy(): Promise<DocPolicy | null> {
    if (this.contentEdited || this.policy === null) return Promise.resolve(null);
    if (this.policy) return Promise.resolve(isCopyOnly(this.policy) ? this.policy : null);
    if (!this.host.docSignals || !this.host.loadedBytes) return Promise.resolve(null);
    if (this.policyRun) return this.policyRun;
    // Review P2: kan dokumentet ikke undersøges, kastes en fejl, så intet overskrives.
    const run = (async () => {
      const gen = this.docGen;
      let found: DocPolicy | null;
      const s = await this.host.docSignals!();
      if (!mayBeProtected(s)) found = null;
      else {
        try {
          const c = await this.ensureClient();
          found = classifyProbe(await c.probe(await this.host.loadedBytes!(), this.host.password()), s.passwordRequired);
        } catch {
          found = classifySignals(s);
        }
      }
      if (gen !== this.docGen) throw new Error("The document was closed.");
      // Et midlertidigt motorudfald låses ikke fast for almindelige dokumenter.
      if (!(found?.unknown && !isCopyOnly(found))) this.policy ??= found;
      return isCopyOnly(this.policy) ? this.policy : null;
    })();
    this.policyRun = run;
    const clear = (): void => { if (this.policyRun === run) this.policyRun = null; };
    run.then(clear, clear);
    return run;
  }

  private ensureClient(): Promise<EditClient> {
    // #5: a crashed or timed-out worker is replaced instead of failing every later call.
    if (this.client?.isDead) {
      this.client = null;
      this.clientP = null;
    }
    this.clientP ??= (async () => {
      const c = this.factory();
      const url = wasmUrl();
      try {
        await c.init(url);
      } catch (e) {
        c.dispose();
        // #11: name the asset, so a packaging/protocol problem is visible in lastError and the console.
        const err = new Error(`The PDFium engine could not be loaded from ${url}: ${errText(e)}`);
        console.error(err);
        throw err;
      }
      this.client = c;
      return c;
    })();
    const p = this.clientP;
    p.catch(() => {
      if (this.clientP === p) this.clientP = null;
    });
    return p;
  }

  async exit(): Promise<void> {
    if (this.entering) await this.entering;
    if (!this.st.active) return;
    // v1.22 (Opus P3-C): tekst, der ikke kunne lægges ind (fx afvist ved bundmargenen), må ikke forsvinde uden besked,
    // når Rediger forlades. Den lægges ind, hvis den nu kan være der; ellers bliver Rediger slået til, og feltet vises.
    if (this.overlay?.hasPendingText()) {
      // v1.22 (runde 2, P3-6): er Rediger på pause (noter), genoptages det først, så husket tekst kan vises igen.
      if (this.st.paused) await this.resumeFromAnnotations();
      if (!this.st.paused) await this.commitOpenTextQuietly();
      if (this.overlay.hasPendingText()) {
        if (!this.overlay.hasOpenEditor()) this.overlay.showDraft();
        if (this.overlay.hasOpenEditor()) {
          this.want = true;
          this.overlay.focusEditor();
          const why = this.quietRejectionReason;
          this.host.toast(
            "Rediger er stadig slået til: teksten i redigeringsfeltet er ikke lagt ind" +
              (why ? " (" + why + ")" : "") +
              ". Ret den, eller tryk Esc for at annullere den.",
            "error",
          );
          this.emit();
          return;
        }
        // Udkastet kan ikke vises nu (afsnittet findes ikke, eller siden er ikke tegnet): teksten gemmes i udklipsholderen med besked ved lukningen, hvis den stadig er husket.
      }
    }
    try {
      await this.flush();
    } catch (e) {
      // #1: never close the session while the view lacks an edit – it would be lost for good.
      this.st.lastError = errText(e);
      this.host.toast(`${NOT_APPLIED} Editing stays on – choose Done to try again.`, "error");
      this.emit();
      return;
    }
    if (!this.st.active) return; // abandoned meanwhile
    await this.leave();
  }

  /**
   * Waits for pending moves and makes sure the viewer shows all of them (one forced retry of a failed reload).
   * Throws when it does not. Inside hold() it only waits: the hold flushed on entry and later moves wait for it.
   */
  async flush(): Promise<void> {
    await this.waitIdle();
    if (this.holds > 0 || this.applied >= this.wanted) return;
    this.armReload(true);
    await this.waitIdle();
    if (this.applied < this.wanted) throw new Error(NOT_APPLIED);
  }

  /** #2: runs a write (save, print) with all edits applied; reloads are deferred until it finished. */
  async hold<T>(fn: () => Promise<T>): Promise<T> {
    await this.flush();
    this.holds++;
    try {
      return await fn();
    } finally {
      if (--this.holds === 0 && this.wanted > this.applied) this.armReload();
    }
  }

  /**
   * v1.13 (RED-071, Bossman 14.12.2026): er sideindhold ændret, skrives hele filen igen (ikke inkrementelt),
   * så fjernet eller flyttet indhold ikke ligger tilbage i filen. Uden indholdsændringer returneres bytes uændret.
   */
  async prepareSave(bytes: Uint8Array): Promise<Uint8Array> {
    // Review N2: inde i hold() er der allerede flushet; et nyt flush her kan vente på en udskudt genindlæsning.
    if (this.holds === 0) await this.flush();
    if (!this.contentEdited || (this.policy && isCopyOnly(this.policy))) return bytes;
    const c = await this.ensureClient();
    return c.rewrite(bytes, this.host.password());
  }

  async closeDocument(): Promise<void> {
    if (this.entering) await this.entering;
    this.closing = true;
    this.clearTimer();
    try {
      await this.chain;
      if (this.reloading) await this.reloading;
      if (this.st.active || this.sid) await this.leave();
    } finally {
      this.closing = false;
      this.contentEdited = false;
      this.docGen++;
      this.policy = undefined;
      this.policyRun = null;
      this.resetHistory();
      this.applied = this.done = this.wanted;
      this.syncBusy();
    }
  }

  waitIdle(): Promise<void> {
    if (this.isIdle()) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }

  async listObjects(page1: number): Promise<ObjInfo[]> {
    const i = page1 - 1;
    const cached = this.cache.get(i);
    if (cached) return cached;
    const sid = this.sid;
    const c = this.client;
    if (!sid || !c) return [];
    let p = this.loading.get(i);
    if (!p) {
      p = c.listPage(sid, i).finally(() => this.loading.delete(i));
      this.loading.set(i, p);
    }
    const list = await p;
    if (this.sid === sid && !this.cache.has(i)) this.cache.set(i, list);
    return this.cache.get(i) ?? list;
  }

  async selectAt(page1: number, x: number, y: number): Promise<string | null> {
    if (!this.st.active || this.st.annotOnly) return null;
    // #13: only the newest click may set the selection, and never after exit.
    const t = ++this.selToken;
    const stale = (): boolean => t !== this.selToken || !this.st.active;
    const i = page1 - 1;
    const objs = await this.listObjects(page1);
    if (stale()) return null;
    const area = this.pageArea(i);
    // v1.14 (A2): en note vinder altid over indholdet under den, så teksten ikke vælges eller flyttes ved en fejl.
    const rects = await this.loadAnnots(i);
    if (stale()) return null;
    if (rects.some((r) => boundsContain(r, x, y))) {
      // D12: inde i en pennestregs ramme tæller kun blækket, så tekst inde i rammen kan markeres.
      const hit = this.host.annotationHitSync ? (await this.prepareInk(i), this.host.annotationHitSync(i, x, y) ?? true) : true;
      if (stale()) return null;
      if (hit) {
        this.setSel(null, -1, ANNOTATION_STATUS);
        return null;
      }
    }
    const hit = hitTest(objs, x, y, area);
    if (!hit) {
      this.setSel(null, -1, EDIT_STATUS);
      return null;
    }
    if (!hit.editable) {
      this.setSel(null, -1, LOCKED_STATUS);
      return null;
    }
    this.setSel(hit.id, i, describe(hit));
    return hit.id;
  }

  async moveSelected(dx: number, dy: number): Promise<void> {
    const id = this.st.selectedId;
    const page = this.selPage;
    if (!this.st.active || !id || !this.sid) return;
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return;
    await this.edit(async (c, sid) => {
      const res = await c.apply(sid, { op: "translate", id, dx, dy });
      if (this.sid !== sid) return null; // the session ended while the worker applied the move
      this.merge(res.changed);
      return { kind: "move", id, page, dx, dy };
    });
  }

  /** v1.15: skalerer det valgte objekt om (anchorX, anchorY) i PDF-punkter. */
  async scaleSelected(sx: number, sy: number, anchorX: number, anchorY: number): Promise<boolean> {
    const id = this.st.selectedId;
    const page = this.selPage;
    if (!this.st.active || !id || !this.sid) return false;
    if (![sx, sy, anchorX, anchorY].every((v) => Number.isFinite(v)) || sx <= 0 || sy <= 0) return false;
    if (sx === 1 && sy === 1) return false;
    const fwd: Matrix6 = [sx, 0, 0, sy, anchorX * (1 - sx), anchorY * (1 - sy)];
    const inv = invertMatrix(fwd);
    if (!inv) return false;
    return this.edit(async (c, sid) => {
      const res = await c.apply(sid, { op: "scale", id, sx, sy, anchorX, anchorY });
      if (this.sid !== sid) return null;
      this.merge(res.changed);
      return { kind: "scale", id, page, fwd, inv };
    });
  }

  /** v1.15: sletter det valgte objekt; Fortryd lægger det tilbage på samme plads i z-rækkefølgen. */
  async deleteSelected(): Promise<boolean> {
    const id = this.st.selectedId;
    const page = this.selPage;
    if (!this.st.active || !id || !this.sid) return false;
    this.overlay?.stashInsteadOfCancel();
    this.clearSel(EDIT_STATUS);
    const ok = await this.edit(async (c, sid) => {
      const res = await c.apply(sid, { op: "remove", id });
      if (this.sid !== sid) return null; // the detached object died with the session
      this.dropFromCache(res.page, res.removedId);
      this.merge(res.changed);
      return { kind: "delete", id, page: res.page, detachToken: res.detachToken };
    });
    if (!ok && this.sid && this.st.active && this.st.selectedId === null) this.reselect(id, page);
    return ok;
  }

  /** v1.15 (RED-020/021/022): erstatter teksten i det valgte tekstobjekt. */
  async editTextSelected(newText: string, target?: { id: string; page: number }): Promise<boolean> {
    return (await this.editTextOutcome(newText, target)) === "applied";
  }

  /** v1.21: som editTextSelected, men fortæller kalderen selv, om netop denne rettelse blev afvist. */
  async editTextOutcome(
    newText: string,
    target?: { id: string; page: number },
    quiet?: { reason?: string },
  ): Promise<TextEditOutcome> {
    const outcome = { rejected: false };
    const o = target ? this.cache.get(target.page)?.find((x) => x.id === target.id) : this.selectedObj();
    if (!this.st.active || !this.sid || !o || o.type !== "text") return "unchanged";
    if (o.invisible) {
      this.host.toast(INVISIBLE_TEXT, "info");
      return "unchanged";
    }
    if (newText === (o.text ?? "")) return "unchanged";
    const { id, page } = o;
    const ok = await this.edit(async (c, sid) => {
      try {
        const res = await c.apply(sid, { op: "editParagraph", id, text: newText });
        if (this.sid !== sid) return null;
        this.cache.set(page, res.changed);
        // Har brugeren imens valgt noget andet, røres den markering (og dens felt) ikke.
        // v1.22 (runde 4, P3-6): står et felt åbent (fx ny tekst med T), må en rettelse, der bliver færdig i baggrunden, ikke vælge igen og lukke feltet.
        if (!this.overlay?.hasOpenEditor() && (this.st.selectedId === id || !this.st.selectedId)) this.reselect(res.selectId ?? id, page);
        if (res.usedFallbackFont) this.host.toast("Den oprindelige skrifttype manglede tegn – en standardskrift er brugt.", "info");
        if ((this.annots.get(page)?.length ?? 0) > 0) this.host.toast("Noter og links på siden flytter ikke med teksten – tjek deres placering.", "info");
        if (res.mixedFont) this.host.toast("Der var ikke plads til hele afsnittet i standardskriften, så kun de ændrede linjer har fået den.", "info");
        if (res.decorKept) this.host.toast("Understregning eller streger flytter ikke med teksten – tjek deres placering.", "info");
        return { kind: "block", page, detachToken: res.detachToken, before: id, after: res.selectId };
      } catch (e) {
        const code = e instanceof EditWorkerError ? e.code : "";
        if (code === "overflow" || code === "invalid_text") {
          outcome.rejected = true;
          // v1.22 (runde 2, P3-5): kun den stille gemning selv undertrykker beskeden; årsagen gives videre til kalderen.
          if (quiet) quiet.reason = errText(e);
          else this.host.toast(errText(e), "error");
          return null;
        }
        if (code !== "no_block") throw e;
      }
      // Drejet tekst/side: ret kun det enkelte tekstobjekt som før.
      const res = await c.apply(sid, { op: "editText", id, text: newText.replace(/\s*\n\s*/g, " ") });
      if (this.sid !== sid) return null;
      this.merge(res.changed);
      this.checkFit(page, id);
      return { kind: "editText", id, page, detachToken: res.detachToken };
    }, outcome);
    return ok ? "applied" : outcome.rejected ? "rejected" : "unchanged";
  }

  /** v1.15: erstatter billedet i det valgte billedobjekt (RGBA, 4 byte pr. pixel); placering og størrelse bevares. */
  async replaceImageSelected(width: number, height: number, rgba: Uint8Array): Promise<boolean> {
    const o = this.selectedObj();
    if (!this.st.active || !this.sid || !o || o.type !== "image") return false;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return false;
    if (rgba.length !== width * height * 4) return false;
    const { id, page } = o;
    return this.edit(async (c, sid) => {
      const res = await c.apply(sid, { op: "replaceImage", id, width, height, rgba });
      if (this.sid !== sid) return null;
      this.merge(res.changed);
      return { kind: "replaceImage", id, page, detachToken: res.detachToken };
    });
  }

  /** v1.17: opdaterer valgt skriftstørrelse og farve for Ny tekst (T). */
  setNewTextStyle(fontSize: number, colorHex: string): void {
    if (Number.isFinite(fontSize) && fontSize > 0) this.newTextFontSize = fontSize;
    if (colorHex) this.newTextColorHex = colorHex;
  }

  /** v1.17: skifter mellem Vælg ("select") og Ny tekst ("addText") i Rediger-tilstand. */
  setInsertMode(mode: "select" | "addText", opts: { showDraft?: boolean } = {}): void {
    if (!this.st.active || this.st.annotOnly) return;
    const wasAdd = this.st.insertMode === "addText";
    if (mode === "addText") {
      // v1.22 (runde 2, P3-8): ændret tekst huskes som udkast i stedet for at blive kasseret uden besked.
      this.overlay?.stashInsteadOfCancel();
      if (this.st.selectedId) this.setSel(null, -1, null);
    }
    this.st.insertMode = mode;
    this.overlay?.setInsertMode(mode);
    // v1.22 (runde 4, P3-3 / runde 5, P3-1): kun når brugeren selv vælger Vælg, vises husket tekst igen; ikke ved interne skift (ny tekst gemt/annulleret).
    if (opts.showDraft && mode === "select" && wasAdd && !this.st.paused) this.overlay?.showDraft();
    this.emit();
  }

  /** v1.17: indsætter et nyt PDFium-tekstobjekt på `page1` (1-baseret) i PDF-punkter (x, y). */
  async addText(
    page1: number,
    x: number,
    y: number,
    text: string,
    fontSize = this.newTextFontSize,
    color: [number, number, number, number] = hexToRgba(this.newTextColorHex),
  ): Promise<string | null> {
    if (!this.st.active || !this.sid) return null;
    if (!text || text.trim().length === 0) return null;
    const page = page1 - 1;
    // Sørg for at sidens cache er indlæst, før det nye objekt flettes ind.
    await this.listObjects(page1);
    let createdId: string | null = null;
    await this.edit(async (c, sid) => {
      if (this.st.paused) return null;
      const res = await c.apply(sid, { op: "addText", page, x, y, text, fontSize, color });
      if (this.sid !== sid) return null;
      this.merge(res.changed);
      const created = res.changed[0];
      if (!created) return null;
      createdId = created.id;
      this.setSel(created.id, page, describe(created));
      return { kind: "add", id: created.id, page, detachToken: null };
    });
    return createdId;
  }

  /** v1.17: indsætter et nyt PDFium-billedeobjekt (RGBA) på `page1` (1-baseret), centreret på siden som standard. */
  async addImage(
    page1: number,
    width: number,
    height: number,
    rgba: Uint8Array,
    rect?: { x: number; y: number; drawWidth: number; drawHeight: number },
  ): Promise<string | null> {
    if (!this.st.active || !this.sid) return null;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return null;
    if (rgba.length !== width * height * 4) return null;
    const page = page1 - 1;
    const box = this.pageBox(page) ?? [0, 0, 595, 842];
    const pageW = Math.max(1, box[2] - box[0]);
    const pageH = Math.max(1, box[3] - box[1]);
    let x: number;
    let y: number;
    let drawWidth: number;
    let drawHeight: number;
    if (rect) {
      ({ x, y, drawWidth, drawHeight } = rect);
    } else {
      // 96 dpi -> 72 pt (0.75 pt/px), skaleret pænt inden for max 65 % af siden og mindst 48 pt på største led.
      const ptW = width * 0.75;
      const ptH = height * 0.75;
      const maxW = pageW * 0.65;
      const maxH = pageH * 0.65;
      const fit = Math.min(1, maxW / ptW, maxH / ptH);
      const minSide = Math.min(48, pageW * 0.5, pageH * 0.5);
      const boost = Math.max(ptW * fit, ptH * fit) < minSide ? minSide / Math.max(ptW * fit, ptH * fit) : 1;
      const scale = fit * boost;
      drawWidth = Math.max(8, ptW * scale);
      drawHeight = Math.max(8, ptH * scale);
      x = box[0] + (pageW - drawWidth) / 2;
      y = box[1] + (pageH - drawHeight) / 2;
    }
    await this.listObjects(page1);
    let createdId: string | null = null;
    await this.edit(async (c, sid) => {
      if (this.st.paused) return null;
      const res = await c.apply(sid, { op: "addImage", page, width, height, rgba, x, y, drawWidth, drawHeight }, true);
      if (this.sid !== sid) return null;
      this.merge(res.changed);
      const created = res.changed[0];
      if (!created) return null;
      createdId = created.id;
      this.setSel(created.id, page, describe(created));
      return { kind: "add", id: created.id, page, detachToken: null };
    });
    return createdId;
  }

  /**
   * v1.18: flytter det valgte objekt (billede eller tekst) atomisk fra nuværende side til `targetPage1` (1-baseret)
   * ved PDF-koordinaterne `(targetX, targetY)`, med ét samlet fortryd-/gendan-trin.
   */
  async moveSelectedToPage(targetPage1: number, targetX: number, targetY: number): Promise<string | null> {
    if (!this.st.active || !this.sid || this.st.paused) return null;
    const fromId = this.st.selectedId;
    const fromPage = this.selPage;
    if (!fromId || fromPage < 0) return null;
    const toPage = targetPage1 - 1;
    if (toPage < 0 || toPage >= this.host.pageCount()) return null;
    if (toPage === fromPage) {
      const o = this.selectedObj();
      if (!o) return null;
      const b = norm(o.bounds);
      await this.moveSelected(targetX - b[0], targetY - b[1]);
      return fromId;
    }
    await Promise.all([this.listObjects(fromPage + 1), this.listObjects(targetPage1)]);
    let movedId: string | null = null;
    await this.edit(async (c, sid) => {
      if (this.st.paused || this.st.selectedId !== fromId || this.selPage !== fromPage) return null;
      let extracted;
      try {
        extracted = await c.extractObject(sid, fromId);
      } catch (e) {
        if (e instanceof EditWorkerError) {
          this.host.toast(e.message, "info");
          return null;
        }
        throw e;
      }
      if (this.sid !== sid) return null;
      const toBox = this.pageBox(toPage) ?? [0, 0, 595, 842];
      const srcBounds = norm(extracted.bounds);
      let addRes;
      if (extracted.type === "image") {
        const drawWidth = Math.max(8, srcBounds[2] - srcBounds[0]);
        const drawHeight = Math.max(8, srcBounds[3] - srcBounds[1]);
        const x = clampCoord(targetX, toBox[0], toBox[2], drawWidth);
        const y = clampCoord(targetY, toBox[1], toBox[3], drawHeight);
        addRes = await c.apply(
          sid,
          { op: "addImage", page: toPage, width: extracted.width, height: extracted.height, rgba: extracted.rgba, x, y, drawWidth, drawHeight },
          true,
        );
      } else {
        const w = Math.max(8, srcBounds[2] - srcBounds[0]);
        const h = Math.max(8, srcBounds[3] - srcBounds[1]);
        const x = clampCoord(targetX, toBox[0], toBox[2], w);
        const y = clampCoord(targetY, toBox[1], toBox[3], h);
        const baseOff = baselineOffsetOf(extracted.matrix[5], srcBounds[1], extracted.fontSize);
        addRes = await c.apply(sid, {
          op: "addText",
          page: toPage,
          x,
          y: y + baseOff,
          text: extracted.text,
          fontSize: extracted.fontSize,
          color: extracted.color,
        });
      }
      if (this.sid !== sid) return null;
      const created = addRes.changed[0];
      if (!created) return null;
      let rem;
      try {
        rem = await c.apply(sid, { op: "remove", id: fromId });
      } catch (e) {
        // Rul indsættelsen på målsiden tilbage, så objektet ikke dubleres ved fejl.
        await c
          .apply(sid, { op: "remove", id: created.id })
          .then((r) => c.discardDetached(sid, [r.detachToken]))
          .catch(() => undefined);
        throw e;
      }
      if (this.sid !== sid) return null;
      this.dropFromCache(fromPage, rem.removedId);
      this.merge(rem.changed);
      this.merge(addRes.changed);
      movedId = created.id;
      this.setSel(created.id, toPage, describe(created));
      return { kind: "moveToPage", fromId, fromPage, toId: created.id, toPage, detachToken: rem.detachToken };
    });
    return movedId;
  }

  hasClipboard(): boolean {
    return this.clipboard !== null;
  }

  /** v1.18: kopierer det valgte billede- eller tekstobjekt til redigeringens udklipsholder (Ctrl+C). */
  async copySelected(): Promise<boolean> {
    if (!this.st.active || !this.sid || this.st.paused || this.st.editingText) return false;
    const id = this.st.selectedId;
    const page = this.selPage;
    if (!id || page < 0) return false;
    let ok = false;
    const task = this.enqueue(async () => {
      const sid = this.sid;
      const c = this.client;
      if (!sid || !c || this.st.paused || this.st.selectedId !== id || this.selPage !== page) return;
      let extracted;
      try {
        extracted = await c.extractObject(sid, id);
      } catch (e) {
        if (e instanceof EditWorkerError) {
          this.host.toast(e.message, "info");
          return;
        }
        throw e;
      }
      if (this.sid !== sid) return;
      this.storeClipboard(extracted, page);
      ok = true;
      this.host.toast("Kopieret", "info");
    });
    this.pendingClip = task;
    try {
      await task;
    } finally {
      if (this.pendingClip === task) this.pendingClip = null;
    }
    return ok;
  }

  /** v1.18: klipper det valgte objekt (kopierer + sletter som ét fortrydeligt trin, Ctrl+X). */
  async cutSelected(): Promise<boolean> {
    if (!this.st.active || !this.sid || this.st.paused || this.st.editingText) return false;
    const id = this.st.selectedId;
    const page = this.selPage;
    if (!id || page < 0) return false;
    let releaseClip!: () => void;
    const clipGate = new Promise<void>((r) => {
      releaseClip = r;
    });
    this.pendingClip = clipGate;
    try {
      const ok = await this.edit(async (c, sid) => {
      if (this.st.paused || this.st.selectedId !== id || this.selPage !== page) return null;
      let extracted;
      try {
        extracted = await c.extractObject(sid, id);
      } catch (e) {
        if (e instanceof EditWorkerError) {
          this.host.toast(e.message, "info");
          return null;
        }
        throw e;
      }
      if (this.sid !== sid) return null;
      const res = await c.apply(sid, { op: "remove", id });
      if (this.sid !== sid) return null;
      this.storeClipboard(extracted, page);
      this.dropFromCache(res.page, res.removedId);
      this.merge(res.changed);
      if (this.st.selectedId === id) this.clearSel(EDIT_STATUS);
      this.host.toast("Klippet", "info");
      return { kind: "delete", id, page: res.page, detachToken: res.detachToken };
      });
      return ok;
    } finally {
      releaseClip();
      if (this.pendingClip === clipGate) this.pendingClip = null;
    }
  }

  /**
   * v1.18: indsætter fra redigeringens udklipsholder (eller system-udklipsholder som fallback) på `targetPage1` (1-baseret).
   */
  async pasteAtPage(targetPage1: number): Promise<string | null> {
    // H2: vent på igangværende Ctrl+C / Ctrl+X, så hurtig Ctrl+C -> Ctrl+V altid ser den friske udklipsholder.
    if (this.pendingClip) await this.pendingClip;
    if (!this.st.active || !this.sid || this.st.paused || this.st.editingText) return null;
    const toPage = Math.max(0, Math.min(this.host.pageCount() - 1, targetPage1 - 1));
    const page1 = toPage + 1;
    const item = this.clipboard;
    if (!item) {
      return this.pasteFromSystemClipboard(page1);
    }
    const box = this.pageBox(toPage) ?? [0, 0, 595, 842];
    const src = item.sourceBounds;
    const w = item.kind === "image" ? item.drawWidth : Math.max(16, src[2] - src[0]);
    const h = item.kind === "image" ? item.drawHeight : Math.max(12, src[3] - src[1]);
    let x: number;
    let y: number;
    if (toPage === item.sourcePage) {
      this.pasteCount = this.lastPastePage === toPage ? this.pasteCount + 1 : 1;
      this.lastPastePage = toPage;
      const step = 16 * this.pasteCount;
      x = clampCoord(src[0] + step, box[0], box[2], w);
      y = clampCoord(src[1] - step, box[1], box[3], h);
    } else {
      const sameTargetAgain = this.lastPastePage === toPage;
      this.pasteCount = sameTargetAgain ? this.pasteCount + 1 : 0;
      this.lastPastePage = toPage;
      const step = 16 * this.pasteCount;
      const fitsSource = src[0] >= box[0] && src[0] + w <= box[2] && src[1] >= box[1] && src[1] + h <= box[3];
      const baseX = fitsSource ? src[0] : box[0] + Math.max(0, (box[2] - box[0] - w) / 2);
      const baseY = fitsSource ? src[1] : box[1] + Math.max(0, (box[3] - box[1] - h) / 2);
      x = clampCoord(baseX + step, box[0], box[2], w);
      y = clampCoord(baseY - step, box[1], box[3], h);
    }
    if (item.kind === "image") {
      // Kopiér bufferen: addImage overfører ArrayBuffer-ejerskab til workeren, så udklipsholderen skal beholde sin egen kopi.
      return this.addImage(page1, item.width, item.height, item.rgba.slice(), {
        x,
        y,
        drawWidth: item.drawWidth,
        drawHeight: item.drawHeight,
      });
    }
    return this.addText(page1, x, y + item.baselineOffset, item.text, item.fontSize, item.color);
  }

  private storeClipboard(extracted: import("./protocol").ExtractedObject, sourcePage: number): void {
    const b = norm(extracted.bounds);
    this.pasteCount = 0;
    this.lastPastePage = -1;
    if (extracted.type === "image") {
      this.clipboard = {
        kind: "image",
        width: extracted.width,
        height: extracted.height,
        rgba: extracted.rgba,
        drawWidth: Math.max(8, b[2] - b[0]),
        drawHeight: Math.max(8, b[3] - b[1]),
        sourcePage,
        sourceBounds: b,
      };
    } else {
      this.clipboard = {
        kind: "text",
        text: extracted.text,
        fontSize: extracted.fontSize,
        color: extracted.color,
        baselineOffset: baselineOffsetOf(extracted.matrix[5], b[1], extracted.fontSize),
        sourcePage,
        sourceBounds: b,
      };
      // Best-effort kopi til systemets udklipsholder for tekst (må aldrig blokere eller smide fejl).
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(extracted.text).catch(() => undefined);
      }
    }
  }

  private async pasteFromSystemClipboard(page1: number): Promise<string | null> {
    if (typeof navigator === "undefined" || !navigator.clipboard) return null;
    try {
      if (navigator.clipboard.read) {
        const items = await navigator.clipboard.read();
        for (const ci of items) {
          const imgType = ci.types.find((t) => t === "image/png" || t === "image/jpeg" || t === "image/webp");
          if (imgType && typeof createImageBitmap === "function") {
            const blob = await ci.getType(imgType);
            const bmp = await createImageBitmap(blob);
            try {
              const canvas = document.createElement("canvas");
              canvas.width = bmp.width;
              canvas.height = bmp.height;
              const ctx = canvas.getContext("2d");
              if (ctx) {
                ctx.drawImage(bmp, 0, 0);
                const data = ctx.getImageData(0, 0, bmp.width, bmp.height);
                return await this.addImage(page1, bmp.width, bmp.height, new Uint8Array(data.data.buffer));
              }
            } finally {
              bmp.close();
            }
          }
        }
      }
    } catch {
      // System-udklipsholder kan kræve fokus/tilladelse eller være tom.
    }
    try {
      if (navigator.clipboard.readText) {
        const text = (await navigator.clipboard.readText()).trim();
        if (text.length > 0) {
          const box = this.pageBox(page1 - 1) ?? [0, 0, 595, 842];
          const x = box[0] + Math.min(72, (box[2] - box[0]) * 0.12);
          const y = box[1] + (box[3] - box[1]) * 0.5;
          return await this.addText(page1, x, y, text);
        }
      }
    } catch {
      // Ignorér ved manglende udklipsholder-adgang.
    }
    return null;
  }

  private wantPaused = false;
  private pauseRecon: Promise<void> | null = null;

  /** v1.17: sætter PDFium-overlay på pause, så Overstreg/Tegn/Underskrift virker sømløst i Rediger-tilstand. */
  pauseForAnnotations(): Promise<void> {
    if (!this.st.active || this.st.annotOnly) return Promise.resolve();
    this.wantPaused = true;
    return this.reconcilePause();
  }

  /** v1.17: genoptager PDFium-redigering efter Overstreg/Tegn/Underskrift uden at miste nye annoteringer. */
  resumeFromAnnotations(): Promise<void> {
    if (!this.st.active || this.st.annotOnly) return Promise.resolve();
    this.wantPaused = false;
    return this.reconcilePause();
  }

  private reconcilePause(): Promise<void> {
    if (this.pauseRecon) return this.pauseRecon;
    if (this.wantPaused === this.st.paused || !this.st.active || this.closing) return Promise.resolve();
    this.pauseRecon = (async () => {
      try {
        while (this.wantPaused !== this.st.paused && this.st.active && !this.closing) {
          if (this.wantPaused) {
            await this.doPause();
            if (!this.st.paused) this.wantPaused = false;
          } else {
            await this.doResume();
            if (this.st.paused) this.wantPaused = true;
          }
        }
      } finally {
        this.pauseRecon = null;
      }
    })();
    return this.pauseRecon;
  }

  private async doPause(): Promise<void> {
    if (!this.st.active || this.st.paused) return;
    // v1.22 (Opus P3-C): gyldig tekst lægges ind; tekst, der afvises, huskes og vises igen efter noterne.
    // v1.22 (runde 3, P3-6): stille gemning, så bundmargensbeskeden ikke står alene; én besked siger, at teksten er husket.
    const hadOpen = this.overlay?.hasOpenEditor() ?? false;
    await this.commitOpenTextQuietly();
    const stashed = this.overlay?.stashOpenText() ?? false;
    if (hadOpen && stashed) {
      const why = this.quietRejectionReason;
      this.host.toast(
        "Teksten i redigeringsfeltet kunne ikke lægges ind" + (why ? " (" + why + ")" : "") + ". Den er husket og vises igen, når du vælger Vælg.",
        "info",
      );
    }
    if (this.st.selectedId) this.setSel(null, -1, null);
    this.st.insertMode = "select";
    this.overlay?.setInsertMode("select");
    try {
      await this.flush();
    } catch (e) {
      this.fail(e);
      // v1.22 (Opus v1.22 P3-8): pausen blev ikke til noget; vis husket tekst igen.
      this.overlay?.showDraft();
      return;
    }
    if (!this.st.active) return;
    this.st.paused = true;
    this.overlay?.setPaused(true);
    await this.host.setAnnotationEditing(true).catch(() => undefined);
    this.emit();
  }

  private async doResume(): Promise<void> {
    if (!this.st.active || !this.st.paused) return;
    try {
      await this.host.settleAnnotations();
      await this.host.setAnnotationEditing(false);
      if (!this.st.active) return;
      if (this.host.hasPendingAnnotations?.()) {
        const c = this.client;
        const oldSid = this.sid;
        if (c) {
          const hadHistory = this.undoStack.length > 0;
          const version = this.host.contentVersion();
          const baseline = await this.host.getBaselineBytes();
          const viewCopy = baseline.slice();
          const newSid = await c.open(baseline, this.host.password(), true);
          if (this.closing || !this.st.active || this.client !== c) {
            await c.close(newSid).catch(() => undefined);
            return;
          }
          this.sid = newSid;
          // v1.21: udkast hører til den gamle session og dens objekt-id'er.
          this.overlay?.dropDraftsAfterSessionChange();
          // v1.22: udkast bindes til nye id'er og vises igen efter genoptagelsen (restoreDrafts).
          if (oldSid && oldSid !== newSid) await c.close(oldSid).catch(() => undefined);
          this.cache.clear();
          this.loading.clear();
          this.annots.clear();
          this.resetHistory();
          if (hadHistory) this.host.toast("Content undo history was cleared after adding annotations.", "info");
          await this.host.reload(viewCopy, version).catch((e: unknown) => {
            console.error(e);
          });
        }
      }
      if (!this.st.active) return;
      this.st.paused = false;
    this.wantPaused = false;
      this.overlay?.setPaused(false);
      // v1.22: tekst, der blev husket ved pausen, vises igen.
      await this.restoreDrafts();
      this.emit();
    } catch (e) {
      // Fejl ved genoptag: bevar annoteringsværktøjer slået til og pausetilstand, så brugerfladen aldrig sidder fast.
      await this.host.setAnnotationEditing(true).catch(() => undefined);
      this.fail(e);
    }
  }

  /** v1.15: åbner inline tekstredigering på det valgte tekstobjekt. */
  startInlineTextEdit(): boolean {
    const o = this.selectedObj();
    if (!this.st.active || !this.overlay || !o || o.type !== "text") return false;
    if (o.invisible) {
      this.host.toast(INVISIBLE_TEXT, "info");
      return false;
    }
    return this.overlay.openTextEditor(this.selPage, o);
  }

  /** v1.20: skrevet tekst, der endnu ikke er i dokumentet – der skal spørges, før den kasseres. */
  hasPendingText(): boolean {
    return this.overlay?.hasPendingText() ?? false;
  }

  /**
   * v1.22: som commitOpenText, men uden afvisningsbeskeden, fordi kalderen («Save» i lukkedialogen) selv forklarer,
   * at teksten ikke er med. Ellers vistes bundmargensbeskeden to gange.
   */
  async commitOpenTextQuietly(): Promise<void> {
    const quiet: { reason?: string } = {};
    this.quietRejectionReason = null;
    await this.overlay?.commitOpenText(quiet);
    this.quietRejectionReason = quiet.reason ?? null;
  }

  /** v1.22 (Opus v1.22 P1-1): får visningen til at vise alle udførte rettelser, også mens en skrivning holder genindlæsning tilbage. */
  async applyPendingNow(): Promise<void> {
    await this.waitIdle();
    if (this.applied >= this.wanted) return;
    this.armReload(true);
    await this.waitIdle();
    if (this.applied < this.wanted) throw new Error(NOT_APPLIED);
  }

  /** v1.21: et tekstfelt er åbent. */
  hasOpenEditor(): boolean {
    return this.overlay?.hasOpenEditor() ?? false;
  }

  /** v1.22 (runde 3, P3-5): venter et husket udkast på, at dets side bliver tegnet? */
  isWaitingForPage(): boolean {
    return this.overlay?.isWaitingForPage() ?? false;
  }

  /** v1.21: viser et husket udkast igen, hvis intet felt er åbent. */
  showDraft(): boolean {
    return this.overlay?.showDraft() ?? false;
  }

  /** v1.22 (runde 4, P3-2): er Rediger sat på pause til noter? */
  isPaused(): boolean {
    return this.st.active && this.st.paused;
  }

  /** v1.15: lukker inline tekstredigering uden at gemme; true hvis den var åben (Esc gør så ikke mere). */
  cancelInlineTextEdit(): boolean {
    return this.overlay?.closeTextEditor(false) ?? false;
  }

  undo(): Promise<boolean> {
    return this.step(true);
  }

  redo(): Promise<boolean> {
    return this.step(false);
  }

  /** Returns true when a selection was cleared (Esc then does nothing else). */
  deselect(): boolean {
    this.selToken++;
    if (!this.st.selectedId) return false;
    this.setSel(null, -1, this.st.active ? EDIT_STATUS : null);
    return true;
  }

  state(): EditState {
    this.syncDerived();
    return { ...this.st, reloadMs: [...this.st.reloadMs] };
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }

  dispose(): void {
    this.closing = true;
    this.clearTimer();
    const wasActive = this.st.active;
    this.teardownUi();
    this.client?.dispose();
    this.client = null;
    this.clientP = null;
    this.sid = null;
    this.cache.clear();
    this.annots.clear();
    this.clipboard = null;
    this.pasteCount = 0;
    this.lastPastePage = -1;
    this.resetHistory();
    if (wasActive) {
      void this.host.setAnnotationEditing(true).catch(() => undefined);
      this.host.setStatus(null);
    }
    this.listeners.clear();
    const w = this.idleWaiters;
    this.idleWaiters = [];
    for (const r of w) r();
  }

  // ---- internals ----

  private delegate(): OverlayDelegate {
    return {
      objects: (i) => this.cache.get(i),
      annotRects: (i) => this.annots.get(i),
      annotHit: (i, x, y) => this.inAnnotation(i, x, y),
      ensureObjects: (i) =>
        Promise.all([this.listObjects(i + 1), this.loadAnnots(i)]).then(
          () => undefined,
          (e: unknown) => {
            this.fail(e, false);
          },
        ),
      hover: (i, x, y) => (this.inAnnotation(i, x, y) ? null : hitTest(this.cache.get(i) ?? [], x, y, this.pageArea(i))),
      click: (i, x, y) => {
        this.selectAt(i + 1, x, y).catch((e: unknown) => {
          this.fail(e);
        });
      },
      annotation: () => {
        this.clearSel(ANNOTATION_STATUS);
      },
      doubleClick: (i, x, y) => {
        this.editAt(i + 1, x, y).catch((e: unknown) => {
          this.fail(e);
        });
      },
      selection: () => (this.st.selectedId ? { id: this.st.selectedId, page: this.selPage } : null),
      move: (dx, dy) => this.moveSelected(dx, dy),
      moveToPage: (targetPageIndex, x, y) => this.moveSelectedToPage(targetPageIndex + 1, x, y).then(() => undefined),
      scale: (sx, sy, anchorX, anchorY) => this.scaleSelected(sx, sy, anchorX, anchorY).then(() => undefined),
      editText: (text, target, quiet) => this.editTextOutcome(text, target, quiet),
      block: async (id) => {
        const c = this.client;
        const sid = this.sid;
        return c && sid ? c.blockAt(sid, id) : null;
      },
      notify: (message, kind) => this.host.toast(message, kind ?? "info"),
      placeText: (pageIndex, x, y) => {
        if (!this.overlay || !this.st.active || this.st.paused) return;
        const size = this.newTextFontSize;
        const hex = this.newTextColorHex;
        this.overlay.openNewTextEditor(
          pageIndex,
          x,
          y,
          size,
          hex,
          (text) => {
            this.setInsertMode("select");
            return this.addText(pageIndex + 1, x, y, text, size, hexToRgba(hex));
          },
          () => {
            this.setInsertMode("select");
          },
        );
      },
      textEditorChanged: () => {
        if (this.st.active) {
          this.host.setStatus(this.overlay?.editingId() ? TEXT_EDIT_STATUS : this.st.selectedId ? this.status : EDIT_STATUS);
        }
        this.emit();
      },
    };
  }

  /** v1.15: dobbeltklik vælger ved klikpunktet og åbner tekstredigering, hvis det er et tekstobjekt. */
  private async editAt(page1: number, x: number, y: number): Promise<void> {
    const id = await this.selectAt(page1, x, y);
    if (id === null || id !== this.st.selectedId) return;
    if (this.selectedObj()?.type === "text") this.startInlineTextEdit();
  }

  /**
   * v1.15: kører én redigering i køen. `run` udfører den og returnerer fortryd-trinnet (null: sessionen sluttede).
   * Returnerer true, når redigeringen blev udført.
   */
  private async edit(run: (c: EditClient, sid: string) => Promise<UndoEntry | null>, outcome?: { rejected: boolean }): Promise<boolean> {
    if (this.st.annotOnly) return false;
    const t0 = performance.now();
    // #16: optimistic, so closing the window while the worker applies the edit still asks to save.
    const revert = this.host.markContentDirty();
    let ok = false;
    await this.enqueue(async () => {
      const sid = this.sid;
      const c = this.client;
      if (!sid || !c) return;
      const step = await run(c, sid);
      // Afvist rettelse (ikke plads, tegn findes ikke): dokumentet er urørt og skal ikke stå som ændret.
      if (!step && outcome?.rejected) revert?.();
      if (!step || this.sid !== sid) return;
      this.contentEdited = true;
      this.host.markContentDirty(); // again after the fact: a reload fetched before the edit must not count it
      this.record(sid, c, step);
      this.scheduleReload(t0);
      ok = true;
      this.emit();
    });
    return ok;
  }

  /** v1.15: et nyt trin tømmer gendan-stakken og holder fortryd-stakken på MAX_UNDO; kasserede objekter frigives. */
  private record(sid: string, c: EditClient, step: UndoEntry): void {
    const dropped = this.redoStack;
    this.redoStack = [];
    this.undoStack.push(step);
    while (this.undoStack.length > MAX_UNDO) {
      const old = this.undoStack.shift();
      if (old) dropped.push(old);
    }
    const tokens = dropped.map(liveToken).filter((t): t is string => t !== null);
    if (tokens.length > 0) {
      c.discardDetached(sid, tokens).catch((e: unknown) => {
        this.fail(e, false);
      });
    }
  }

  private async step(undo: boolean): Promise<boolean> {
    if (!this.st.active || !this.sid) return false;
    this.overlay?.stashInsteadOfCancel();
    const t0 = performance.now();
    let ok = false;
    await this.enqueue(async () => {
      const sid = this.sid;
      const c = this.client;
      if (!sid || !c) return;
      // The entry is taken when the step runs, so edits queued before it are part of the history.
      const entry = (undo ? this.undoStack : this.redoStack).pop();
      if (!entry) return;
      // A failed step is dropped, not put back: the worker refused it and would refuse it again.
      try {
        await this.runStep(c, sid, entry, undo);
      } catch (e) {
        if ("detachToken" in entry && entry.detachToken) {
          void c.discardDetached(sid, [entry.detachToken]).catch(() => undefined);
        }
        throw e;
      }
      if (this.sid !== sid) return;
      (undo ? this.redoStack : this.undoStack).push(entry);
      this.contentEdited = true;
      this.host.markContentDirty(); // RED-062: fortryd efter Gem gør dokumentet ændret igen
      this.scheduleReload(t0); // RED-060: genindlæsningen bevarer scroll og zoom
      ok = true;
      this.emit();
    });
    return ok;
  }

  private async runStep(c: EditClient, sid: string, s: UndoEntry, undo: boolean): Promise<void> {
    switch (s.kind) {
      case "block": {
        const res = await c.apply(sid, { op: "toggleBlock", detachToken: s.detachToken });
        if (this.sid !== sid) return;
        this.cache.set(s.page, res.changed);
        const id = undo ? s.before : s.after;
        if (id) this.reselect(id, s.page);
        return;
      }
      case "move": {
        const k = undo ? -1 : 1;
        const res = await c.apply(sid, { op: "translate", id: s.id, dx: k * s.dx, dy: k * s.dy });
        if (this.sid !== sid) return;
        this.merge(res.changed);
        this.reselect(s.id, s.page);
        return;
      }
      case "scale": {
        const res = await c.apply(sid, { op: "transform", id: s.id, matrix: undo ? s.inv : s.fwd });
        if (this.sid !== sid) return;
        this.merge(res.changed);
        this.reselect(s.id, s.page);
        return;
      }
      case "delete": {
        if (undo) {
          const token = s.detachToken;
          if (token === null) throw new Error("The deleted object can no longer be restored.");
          await c.apply(sid, { op: "restore", detachToken: token });
          s.detachToken = null;
          if (this.sid !== sid) return;
          // The page is listed again, so the cached z order matches the document exactly.
          try {
            const list = await c.listPage(sid, s.page);
            if (this.sid !== sid) return;
            this.cache.set(s.page, list);
          } catch (e) {
            this.cache.delete(s.page);
            this.fail(e, false);
          }
          this.reselect(s.id, s.page);
        } else {
          const res = await c.apply(sid, { op: "remove", id: s.id });
          s.detachToken = res.detachToken;
          if (this.sid !== sid) return;
          this.dropFromCache(res.page, res.removedId);
          this.merge(res.changed);
          if (this.st.selectedId === s.id) this.clearSel(EDIT_STATUS);
        }
        return;
      }
      case "moveToPage": {
        const removeId = undo ? s.toId : s.fromId;
        const removePage = undo ? s.toPage : s.fromPage;
        const restoreId = undo ? s.fromId : s.toId;
        const restorePage = undo ? s.fromPage : s.toPage;
        const rem = await c.apply(sid, { op: "remove", id: removeId });
        try {
          await c.apply(sid, { op: "restore", detachToken: s.detachToken });
        } catch (e) {
          await c.apply(sid, { op: "restore", detachToken: rem.detachToken }).catch(() => undefined);
          throw e;
        }
        s.detachToken = rem.detachToken;
        if (this.sid !== sid) return;
        this.dropFromCache(removePage, rem.removedId);
        this.merge(rem.changed);
        try {
          const list = await c.listPage(sid, restorePage);
          if (this.sid !== sid) return;
          this.cache.set(restorePage, list);
        } catch (e) {
          this.cache.delete(restorePage);
          this.fail(e, false);
        }
        this.reselect(restoreId, restorePage);
        return;
      }
      case "add": {
        if (undo) {
          const res = await c.apply(sid, { op: "remove", id: s.id });
          s.detachToken = res.detachToken;
          if (this.sid !== sid) return;
          this.dropFromCache(res.page, res.removedId);
          this.merge(res.changed);
          if (this.st.selectedId === s.id) this.clearSel(EDIT_STATUS);
        } else {
          const token = s.detachToken;
          if (token === null) throw new Error("The inserted object can no longer be restored.");
          await c.apply(sid, { op: "restore", detachToken: token });
          s.detachToken = null;
          if (this.sid !== sid) return;
          try {
            const list = await c.listPage(sid, s.page);
            if (this.sid !== sid) return;
            this.cache.set(s.page, list);
          } catch (e) {
            this.cache.delete(s.page);
            this.fail(e, false);
          }
          this.reselect(s.id, s.page);
        }
        return;
      }
            default: {
        const res = await c.apply(sid, { op: "swap", id: s.id, detachToken: s.detachToken });
        s.detachToken = res.detachToken;
        if (this.sid !== sid) return;
        this.merge(res.changed);
        this.reselect(s.id, s.page);
      }
    }
  }

  /** v1.15 (RED-021): advarer, når den rettede linje går uden for siden eller rører/overlapper et andet objekt. */
  private checkFit(page: number, id: string): void {
    const list = this.cache.get(page);
    const o = list?.find((x) => x.id === id);
    if (!list || !o) return;
    const [L, B, R, T] = norm(o.bounds);
    const box = this.pageBox(page);
    let bad = box !== null && (L < box[0] || B < box[1] || R > box[2] || T > box[3]);
    if (!bad) {
      const area = this.pageArea(page);
      bad = list.some((x) => {
        if (x.id === id || !x.editable) return false;
        const [l, b, r, t] = norm(x.bounds);
        if (area > 0 && (r - l) * (t - b) > BACKGROUND_SHARE * area) return false;
        return Math.max(l - R, L - r) <= 0 && Math.max(b - T, B - t) <= 0;
      });
    }
    if (bad) this.host.toast(TEXT_OVERLAP, "info");
  }

  private async loadAnnots(i: number): Promise<Bounds[]> {
    const cached = this.annots.get(i);
    if (cached) {
      if (cached.length) void this.prepareInk(i);
      return cached;
    }
    const sid = this.sid;
    try {
      const rects = await this.host.getAnnotationRects(i);
      if (sid !== null && this.sid === sid) this.annots.set(i, rects);
      if (rects.length) void this.prepareInk(i);
      return rects;
    } catch {
      return [];
    }
  }

  /** D12: sørg for, at blækmasken for siden er klar (bruges af annotationHitSync). */
  private async prepareInk(i: number): Promise<void> {
    try {
      await this.host.prepareAnnotationInk?.(i);
    } catch {
      // Uden maske gælder hele rammen som hidtil.
    }
  }

  private inAnnotation(i: number, x: number, y: number): boolean {
    if (!(this.annots.get(i) ?? []).some((r) => boundsContain(r, x, y))) return false;
    // D12: inde i en pennestregs ramme tæller kun blækket. Uden svar fra blækmasken gælder hele rammen som hidtil.
    return this.host.annotationHitSync?.(i, x, y) ?? true;
  }

  private async leave(): Promise<void> {
    this.teardownUi();
    this.clearTimer();
    const sid = this.sid;
    const c = this.client;
    this.sid = null;
    this.cache.clear();
    this.loading.clear();
    this.annots.clear();
    this.resetHistory(); // close(sid) destroys every detached object
    this.applied = this.done = this.wanted; // the session ends here; exit() flushed it first
    this.syncBusy();
    if (sid && c) {
      try {
        await c.close(sid);
      } catch (e) {
        this.fail(e, false);
      }
    }
    await this.host.setAnnotationEditing(true).catch(() => undefined);
    this.host.setStatus(null);
    this.emit();
  }

  /** #5: the worker died (crash/timeout): end the session visibly and let the next Edit start a fresh engine. */
  private abandon(reason: string): void {
    const had = this.st.active || this.sid !== null;
    this.teardownUi();
    this.clearTimer();
    this.sid = null;
    this.cache.clear();
    this.loading.clear();
    this.annots.clear();
    this.resetHistory();
    this.client?.dispose();
    this.client = null;
    this.clientP = null;
    this.applied = this.done = this.wanted;
    this.syncBusy();
    if (!had) return;
    void this.host.setAnnotationEditing(true).catch(() => undefined);
    this.host.setStatus(null);
    this.host.toast(`${ENGINE_STOPPED} (${reason})`, "error");
  }

  private resetHistory(): void {
    this.undoStack = [];
    this.redoStack = [];
  }

  /** v1.22: tekst, der blev husket ved pausen, vises igen, når Rediger genoptages. */
  private async restoreDrafts(): Promise<void> {
    const ov = this.overlay;
    if (!ov) return;
    for (const p of ov.draftPages()) await this.listObjects(p + 1).catch(() => []);
    if (this.overlay !== ov || !this.st.active || this.st.paused) return;
    // v1.22 (runde 2, P2-1): bind alle udkast fra den gamle session til de nye id'er med det samme.
    ov.rebindStaleDrafts();
    if (ov.showDraft()) return;
    // v1.22 (runde 2, P3-4): udkast på en side, der ikke er tegnet, vises, når siden tegnes.
    if (ov.hasDraftOnHiddenPage()) return;
    ov.keepLostTexts(ov.takeHiddenDrafts(), "Husket tekst fra før noterne kunne ikke sættes ind igen.");
  }

  /** v1.22: brugeren har valgt «Don't save»; tekst, der ikke er lagt ind, kasseres straks uden besked og uden at røre udklipsholderen. */
  discardPendingText(): void {
    this.overlay?.discardAll();
  }

  private teardownUi(): void {
    this.st.active = false;
    this.st.paused = false;
    if (this.st.annotOnly) this.wantPaused = false;
    this.st.annotOnly = null;
    this.st.insertMode = "select";
    this.st.selectedId = null;
    this.selPage = -1;
    this.selToken++;
    this.overlay?.destroy();
    this.overlay = null;
    this.unsubRendered?.();
    this.unsubRendered = null;
  }

  private setSel(id: string | null, page: number, status: string | null): void {
    const editing = this.overlay?.editingId() ?? null;
    if (editing !== null && editing !== id) this.overlay?.stashInsteadOfCancel();
    this.st.selectedId = id;
    this.selPage = page;
    this.status = status;
    this.host.setStatus(status);
    this.emit();
  }

  /** Clears the selection and cancels a pending click selection. */
  private clearSel(status: string): void {
    this.selToken++;
    this.setSel(null, -1, status);
  }

  /** Selects the object a history step touched (when it is cached). */
  private reselect(id: string, page: number): void {
    const o = this.cache.get(page)?.find((x) => x.id === id);
    if (!o) return;
    this.selToken++;
    this.setSel(o.id, o.page, describe(o));
  }

  private selectedObj(): ObjInfo | null {
    const id = this.st.selectedId;
    if (!id) return null;
    return this.cache.get(this.selPage)?.find((o) => o.id === id) ?? null;
  }

  private pageBox(i: number): Bounds | null {
    const v = this.host.getPageView(i)?.viewport;
    if (!v) return null;
    const a = v.convertToPdfPoint(0, 0);
    const b = v.convertToPdfPoint(v.width, v.height);
    return norm([a[0] ?? 0, a[1] ?? 0, b[0] ?? 0, b[1] ?? 0]);
  }

  private pageArea(i: number): number {
    const b = this.pageBox(i);
    return b ? (b[2] - b[0]) * (b[3] - b[1]) : 0;
  }

  private merge(changed: ObjInfo[]): void {
    for (const o of changed) {
      const list = this.cache.get(o.page);
      if (!list) continue;
      const next = list.some((x) => x.id === o.id) ? list.map((x) => (x.id === o.id ? o : x)) : [...list, o];
      this.cache.set(o.page, next);
    }
  }

  private dropFromCache(page: number, id: string): void {
    const list = this.cache.get(page);
    if (list) this.cache.set(page, list.filter((o) => o.id !== id));
  }

  private enqueue(fn: () => Promise<void>): Promise<void> {
    this.pending++;
    this.syncBusy();
    const run = this.chain
      .then(fn)
      .catch((e: unknown) => {
        this.fail(e);
      })
      .finally(() => {
        this.pending--;
        this.syncBusy();
      });
    this.chain = run;
    return run;
  }

  private scheduleReload(commitAt: number): void {
    this.wanted++;
    this.commitAt = commitAt;
    this.armReload();
  }

  /** `force` (flush only) reloads even while a write holds reloads back. */
  private armReload(force = false): void {
    if (this.closing) return;
    if (this.holds > 0 && !force) return; // re-armed when the last hold ends
    if (force) this.forced = true;
    this.clearTimer();
    const wait = Math.max(RELOAD_DEBOUNCE_MS, this.lastReloadStart + RELOAD_MIN_GAP_MS - performance.now());
    this.reloadTimer = setTimeout(() => this.startReload(), wait);
    this.syncBusy();
  }

  private clearTimer(): void {
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    this.reloadTimer = null;
  }

  private startReload(): void {
    this.reloadTimer = null;
    if (this.reloading) return; // re-armed when the running reload finishes
    if (this.holds > 0 && !this.forced) {
      this.syncBusy();
      return;
    }
    this.forced = false;
    this.reloading = this.runReload().finally(() => {
      this.reloading = null;
      if (this.wanted > this.done) this.armReload();
      this.syncBusy();
    });
  }

  private async runReload(): Promise<void> {
    const seq = this.wanted;
    const t0 = this.commitAt;
    this.lastReloadStart = performance.now();
    try {
      const sid = this.sid;
      const c = this.client;
      if (!sid || !c || this.closing) return;
      const version = this.host.contentVersion();
      const bytes = await c.getViewerBytes(sid);
      if (seq !== this.wanted || this.closing || this.sid !== sid) return; // superseded by a newer commit
      await this.host.reload(bytes, version);
      this.applied = Math.max(this.applied, seq);
      this.st.reloadMs = [...this.st.reloadMs, performance.now() - t0].slice(-RELOAD_HISTORY);
      this.st.reloadCount++;
      this.emit();
    } catch (e) {
      this.fail(e);
    } finally {
      this.done = Math.max(this.done, seq);
    }
  }

  private isIdle(): boolean {
    return this.pending === 0 && !this.reloading && !this.reloadTimer;
  }

  private syncBusy(): void {
    const busy = !this.isIdle();
    if (busy !== this.st.busy) {
      this.st.busy = busy;
      this.emit();
    }
    if (!busy) {
      const w = this.idleWaiters;
      this.idleWaiters = [];
      for (const r of w) r();
    }
  }

  private fail(e: unknown, toast = true): void {
    const msg = errText(e);
    this.st.lastError = msg;
    const code = e instanceof EditWorkerError ? e.code : null;
    if (code === "crashed" || code === "timeout") this.abandon(msg);
    else if (toast) this.host.toast(`Editing failed: ${msg}`, "error");
    this.emit();
  }

  private syncDerived(): void {
    const o = this.selectedObj();
    this.st.selectedType = o?.type ?? null;
    this.st.selectedText = o?.type === "text" ? (o.text ?? "") : null;
    this.st.editingText = (this.overlay?.editingId() ?? null) !== null;
    this.st.canUndo = this.st.active && this.undoStack.length > 0;
    this.st.canRedo = this.st.active && this.redoStack.length > 0;
  }

  private emit(): void {
    this.syncDerived();
    this.overlay?.renderAll();
    for (const l of this.listeners) l();
  }
}
