// v1.13 (RED-107): én kopi af pdfium.wasm – Vite udsender den som asset (samme fil som bibliotekets egen henvisning).
import { EditClient } from "./rpc";
import { EditWorkerError, type Bounds, type ObjInfo } from "./protocol";
import { evaluateEntry } from "./entryRules";
import { boundsContain, hitTest } from "./hitTest";
import { EditOverlay, TYPE_LABEL, type OverlayDelegate } from "./EditOverlay";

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
  onPageRendered(cb: (pageIndex: number) => void): () => void;
  markContentDirty(): void;
  toast(message: string, kind?: "info" | "error"): void;
  setStatus(message: string | null): void;
}

export interface EditState {
  active: boolean;
  busy: boolean;
  selectedId: string | null;
  reloadMs: number[];
  reloadCount: number;
  lastError: string | null;
}

export const EDIT_STATUS = "Editing page content – click an object to select it, drag to move. Esc deselects.";
export const ANNOTATION_STATUS = "This is an annotation – edit it with the annotation tools.";
export const LOCKED_STATUS = "This element can't be edited.";
export const INIT_FAILED = "The editing engine could not be loaded. Page content editing is unavailable.";
export const NOT_APPLIED = "Your latest content edits could not be applied to the document.";
export const ENGINE_STOPPED = "The editing engine stopped, so page content editing has ended. Moves that were not yet shown on the page are lost.";
const RELOAD_DEBOUNCE_MS = 60;
const RELOAD_MIN_GAP_MS = 250;
const RELOAD_HISTORY = 20;

type EnterResult = { ok: boolean; refused?: string };

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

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
  private readonly st: EditState = { active: false, busy: false, selectedId: null, reloadMs: [], reloadCount: 0, lastError: null };
  private selPage = -1;
  private selToken = 0;
  private readonly cache = new Map<number, ObjInfo[]>();
  private readonly loading = new Map<number, Promise<ObjInfo[]>>();
  private readonly listeners = new Set<() => void>();
  private overlay: EditOverlay | null = null;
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
    let client: EditClient;
    try {
      client = await this.ensureClient();
    } catch (e) {
      this.st.lastError = errText(e);
      this.host.toast(INIT_FAILED, "error");
      this.emit();
      return { ok: false, refused: INIT_FAILED };
    }
    let sid: string | null = null;
    let notice: string | undefined;
    let refused: string | null = null;
    let viewCopy: Uint8Array | null = null;
    let baselineVersion = 0;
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
      const verdict = evaluateEntry(await client.probe(baseline, pw));
      if (!verdict.allow) {
        refused = verdict.message ?? "Editing is not available for this document.";
      } else {
        notice = verdict.notice;
        // #17: probe copied the baseline; open takes over its buffer instead of copying again.
        sid = await client.open(baseline, pw, true);
      }
    } catch (e) {
      refused = `The document could not be opened for editing: ${errText(e)}`;
      this.st.lastError = refused;
      this.host.toast(refused, "error");
    }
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
    if (!this.contentEdited) return bytes;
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
    if (!this.st.active) return null;
    // #13: only the newest click may set the selection, and never after exit.
    const t = ++this.selToken;
    const stale = (): boolean => t !== this.selToken || !this.st.active;
    const i = page1 - 1;
    const objs = await this.listObjects(page1);
    if (stale()) return null;
    const area = this.pageArea(i);
    // v1.14 (A2): en note vinder altid over indholdet under den, så teksten ikke vælges eller flyttes ved en fejl.
    const rects = await this.host.getAnnotationRects(i).catch((): Bounds[] => []);
    if (stale()) return null;
    if (rects.some((r) => boundsContain(r, x, y))) {
      this.setSel(null, -1, ANNOTATION_STATUS);
      return null;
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
    if (!this.st.active || !id || !this.sid) return;
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return;
    const t0 = performance.now();
    // #16: optimistic, so closing the window while the worker applies the move still asks to save.
    this.host.markContentDirty();
    await this.enqueue(async () => {
      const sid = this.sid;
      const c = this.client;
      if (!sid || !c) return;
      const res = await c.apply(sid, { op: "translate", id, dx, dy });
      if (this.sid !== sid) return; // the session ended while the worker applied the move
      this.contentEdited = true;
      this.host.markContentDirty(); // again after the fact: a reload fetched before the move must not count it
      this.merge(res.changed);
      this.scheduleReload(t0);
      this.emit();
    });
  }

  /** Returns true when a selection was cleared (Esc then does nothing else). */
  deselect(): boolean {
    this.selToken++;
    if (!this.st.selectedId) return false;
    this.setSel(null, -1, this.st.active ? EDIT_STATUS : null);
    return true;
  }

  state(): EditState {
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
      ensureObjects: (i) =>
        this.listObjects(i + 1).then(
          () => undefined,
          (e: unknown) => {
            this.fail(e, false);
          },
        ),
      hover: (i, x, y) => hitTest(this.cache.get(i) ?? [], x, y, this.pageArea(i)),
      click: (i, x, y) => {
        this.selectAt(i + 1, x, y).catch((e: unknown) => {
          this.fail(e);
        });
      },
      selection: () => (this.st.selectedId ? { id: this.st.selectedId, page: this.selPage } : null),
      move: (dx, dy) => this.moveSelected(dx, dy),
    };
  }

  private async leave(): Promise<void> {
    this.teardownUi();
    this.clearTimer();
    const sid = this.sid;
    const c = this.client;
    this.sid = null;
    this.cache.clear();
    this.loading.clear();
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

  private teardownUi(): void {
    this.st.active = false;
    this.st.selectedId = null;
    this.selPage = -1;
    this.selToken++;
    this.overlay?.destroy();
    this.overlay = null;
    this.unsubRendered?.();
    this.unsubRendered = null;
  }

  private setSel(id: string | null, page: number, status: string | null): void {
    this.st.selectedId = id;
    this.selPage = page;
    this.host.setStatus(status);
    this.emit();
  }

  private pageArea(i: number): number {
    const v = this.host.getPageView(i)?.viewport;
    if (!v) return 0;
    const a = v.convertToPdfPoint(0, 0);
    const b = v.convertToPdfPoint(v.width, v.height);
    return Math.abs(((b[0] ?? 0) - (a[0] ?? 0)) * ((b[1] ?? 0) - (a[1] ?? 0)));
  }

  private merge(changed: ObjInfo[]): void {
    for (const o of changed) {
      const list = this.cache.get(o.page);
      if (!list) continue;
      const next = list.some((x) => x.id === o.id) ? list.map((x) => (x.id === o.id ? o : x)) : [...list, o];
      this.cache.set(o.page, next);
    }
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

  private emit(): void {
    this.overlay?.renderAll();
    for (const l of this.listeners) l();
  }
}
