import { EditClient } from "./rpc";
import type { Bounds, ObjInfo } from "./protocol";
import { evaluateEntry } from "./entryRules";
import { boundsContain, hitTest, isBackground } from "./hitTest";
import { EditOverlay, TYPE_LABEL, type OverlayDelegate } from "./EditOverlay";

export interface PageViewLike {
  div: HTMLDivElement;
  viewport: {
    convertToPdfPoint(x: number, y: number): number[];
    convertToViewportPoint(x: number, y: number): number[];
    width: number;
    height: number;
  };
}

export interface EditHost {
  getBaselineBytes(): Promise<Uint8Array>;
  password(): string | undefined;
  pageCount(): number;
  getPageView(pageIndex: number): PageViewLike | null;
  reload(bytes: Uint8Array): Promise<void>;
  setAnnotationEditing(enabled: boolean): void;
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
const RELOAD_DEBOUNCE_MS = 60;
const RELOAD_MIN_GAP_MS = 250;
const RELOAD_HISTORY = 20;

type EnterResult = { ok: boolean; refused?: string };

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function wasmUrl(): string {
  const base = typeof document !== "undefined" ? document.baseURI : "file:///";
  return new URL("pdfium/pdfium.wasm", base).href;
}

function describe(o: ObjInfo): string {
  const w = Math.round(Math.abs(o.bounds[2] - o.bounds[0]));
  const h = Math.round(Math.abs(o.bounds[3] - o.bounds[1]));
  return `${TYPE_LABEL[o.type]} · ${w} × ${h} pt`;
}

function isTyping(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  return t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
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
  private wanted = 0; // sequence of the newest commit needing a reload
  private done = 0;   // sequence covered by the last finished reload attempt
  private commitAt = 0;
  private lastReloadStart = -Infinity;
  private closing = false;
  private idleWaiters: (() => void)[] = [];

  constructor(host: EditHost, clientFactory?: () => EditClient) {
    this.host = host;
    this.factory = clientFactory ?? (() => EditClient.create());
  }

  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.key !== "Escape" || !this.st.active || !this.st.selectedId) return;
    if (isTyping(e.target) || isTyping(document.activeElement)) return;
    e.preventDefault();
    this.deselect();
  };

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
    let sid: string;
    let notice: string | undefined;
    try {
      const baseline = await this.host.getBaselineBytes();
      const pw = this.host.password();
      const verdict = evaluateEntry(await client.probe(baseline.slice(), pw));
      if (!verdict.allow) return { ok: false, refused: verdict.message ?? "Editing is not available for this document." };
      notice = verdict.notice;
      sid = await client.open(baseline.slice(), pw);
    } catch (e) {
      const msg = `The document could not be opened for editing: ${errText(e)}`;
      this.st.lastError = msg;
      this.host.toast(msg, "error");
      this.emit();
      return { ok: false, refused: msg };
    }
    this.sid = sid;
    this.cache.clear();
    this.loading.clear();
    this.host.setAnnotationEditing(false);
    this.st.active = true;
    this.st.selectedId = null;
    this.selPage = -1;
    this.overlay = new EditOverlay((i) => this.host.getPageView(i), this.delegate());
    const n = this.host.pageCount();
    for (let i = 0; i < n; i++) this.overlay.attach(i);
    this.unsubRendered = this.host.onPageRendered((i) => this.overlay?.attach(i));
    if (typeof window !== "undefined") window.addEventListener("keydown", this.onKey);
    this.host.setStatus(EDIT_STATUS);
    if (notice) this.host.toast(notice, "info");
    this.emit();
    return { ok: true };
  }

  private ensureClient(): Promise<EditClient> {
    this.clientP ??= (async () => {
      const c = this.factory();
      try {
        await c.init(wasmUrl());
      } catch (e) {
        c.dispose();
        throw e;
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
    await this.waitIdle();
    await this.leave();
  }

  /**
   * v1.13 (RED-071, Bossman 14.12.2026): er sideindhold ændret, skrives hele filen igen (ikke inkrementelt),
   * så fjernet eller flyttet indhold ikke ligger tilbage i filen. Uden indholdsændringer returneres bytes uændret.
   */
  async prepareSave(bytes: Uint8Array): Promise<Uint8Array> {
    if (!this.contentEdited) return bytes;
    await this.waitIdle();
    const c = await this.ensureClient();
    return c.rewrite(bytes, this.host.password());
  }

  async closeDocument(): Promise<void> {
    this.contentEdited = false;
    if (this.entering) await this.entering;
    this.closing = true;
    this.clearTimer();
    try {
      await this.chain;
      if (this.reloading) await this.reloading;
      if (this.st.active || this.sid) await this.leave();
    } finally {
      this.closing = false;
      this.done = this.wanted;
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
    const i = page1 - 1;
    const objs = await this.listObjects(page1);
    const area = this.pageArea(i);
    const hit = hitTest(objs, x, y, area);
    if (!hit || isBackground(hit, area)) {
      const rects = await this.host.getAnnotationRects(i).catch((): Bounds[] => []);
      if (rects.some((r) => boundsContain(r, x, y))) {
        this.setSel(null, -1, ANNOTATION_STATUS);
        return null;
      }
    }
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
    await this.enqueue(async () => {
      const sid = this.sid;
      const c = this.client;
      if (!sid || !c) return;
      const res = await c.apply(sid, { op: "translate", id, dx, dy });
      this.contentEdited = true;
      this.host.markContentDirty();
      this.merge(res.changed);
      this.scheduleReload(t0);
      this.emit();
    });
  }

  deselect(): void {
    if (!this.st.selectedId) return;
    this.setSel(null, -1, this.st.active ? EDIT_STATUS : null);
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
      this.host.setAnnotationEditing(true);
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
    const sid = this.sid;
    const c = this.client;
    this.sid = null;
    this.cache.clear();
    this.loading.clear();
    if (sid && c) {
      try {
        await c.close(sid);
      } catch (e) {
        this.fail(e, false);
      }
    }
    this.host.setAnnotationEditing(true);
    this.host.setStatus(null);
    this.emit();
  }

  private teardownUi(): void {
    this.st.active = false;
    this.st.selectedId = null;
    this.selPage = -1;
    this.overlay?.destroy();
    this.overlay = null;
    this.unsubRendered?.();
    this.unsubRendered = null;
    if (typeof window !== "undefined") window.removeEventListener("keydown", this.onKey);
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

  private armReload(): void {
    if (this.closing) return;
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
      const bytes = await c.getViewerBytes(sid);
      if (seq !== this.wanted || this.closing) return; // superseded by a newer commit
      await this.host.reload(bytes);
      this.st.reloadMs = [...this.st.reloadMs, performance.now() - t0].slice(-RELOAD_HISTORY);
      this.st.reloadCount++;
      this.emit();
    } catch (e) {
      this.fail(e);
    } finally {
      this.done = seq;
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
    if (toast) this.host.toast(`Editing failed: ${msg}`, "error");
    this.emit();
  }

  private emit(): void {
    this.overlay?.renderAll();
    for (const l of this.listeners) l();
  }
}
