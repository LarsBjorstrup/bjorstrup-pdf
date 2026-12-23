import {
  EditWorkerError,
  type BlockInfo,
  type ExtractedObject,
  type ObjInfo,
  type ProbeResult,
  type Tx,
  type TxResult,
  type WorkerReply,
} from "./protocol";

export interface WorkerLike {
  postMessage(msg: unknown, transfer?: Transferable[]): void;
  addEventListener(type: "message" | "error", cb: (e: MessageEvent | ErrorEvent) => void): void;
  terminate(): void;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ListEntry {
  gen: number;
  done: Promise<ObjInfo[]>;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_SAVE_TIMEOUT_MS = 120_000;

function isReply(data: unknown): data is WorkerReply {
  if (typeof data !== "object" || data === null) return false;
  const d = data as { seq?: unknown; ok?: unknown };
  return typeof d.seq === "number" && typeof d.ok === "boolean";
}

// Copies into a fresh ArrayBuffer so transferring it never detaches the caller's buffer.
function copyForTransfer(bytes: Uint8Array): { copy: Uint8Array; buffer: ArrayBuffer } {
  const buffer = new ArrayBuffer(bytes.byteLength);
  const copy = new Uint8Array(buffer);
  copy.set(bytes);
  return { copy, buffer };
}

export class EditClient {
  private readonly worker: WorkerLike;
  private readonly timeoutMs: number;
  private readonly saveTimeoutMs: number;
  private seq = 0;
  private readonly pending = new Map<number, Pending>();
  private chain: Promise<void> = Promise.resolve();
  private readonly lists = new Map<string, ListEntry>();
  private dead: { code: string; message: string } | null = null;

  constructor(worker: WorkerLike, opts: { timeoutMs?: number; saveTimeoutMs?: number } = {}) {
    this.worker = worker;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.saveTimeoutMs = opts.saveTimeoutMs ?? DEFAULT_SAVE_TIMEOUT_MS;
    worker.addEventListener("message", (e) => this.onMessage(e));
    worker.addEventListener("error", (e) => this.onCrash(e));
  }

  static create(): EditClient {
    const w = new Worker(new URL("./worker/editWorker.ts", import.meta.url), { type: "module" });
    return new EditClient({
      postMessage: (msg, transfer) => w.postMessage(msg, transfer ?? []),
      addEventListener: (type, cb) => w.addEventListener(type, cb as EventListener),
      terminate: () => w.terminate(),
    });
  }

  /** True after a crash, timeout or dispose: every call fails, a new client is needed. */
  get isDead(): boolean {
    return this.dead !== null;
  }

  init(wasmUrl: string): Promise<void> {
    return this.call<unknown>("init", [wasmUrl]).then(() => undefined);
  }

  probe(bytes: Uint8Array, password?: string): Promise<ProbeResult> {
    const { copy, buffer } = copyForTransfer(bytes);
    return this.call<ProbeResult>("probe", [copy, password], [buffer]);
  }

  /** With `transferOwnership` the caller's buffer is handed to the worker without a copy (it becomes detached). */
  open(bytes: Uint8Array, password?: string, transferOwnership = false): Promise<string> {
    const own = bytes.buffer;
    if (transferOwnership && own instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === own.byteLength) {
      return this.call<string>("open", [bytes, password], [own]);
    }
    const { copy, buffer } = copyForTransfer(bytes);
    return this.call<string>("open", [copy, password], [buffer]);
  }

  listPage(sessionId: string, page: number): Promise<ObjInfo[]> {
    const key = `${sessionId}\u0000${page}`;
    const gen = (this.lists.get(key)?.gen ?? 0) + 1;
    const raw = this.call<ObjInfo[]>("listPage", [sessionId, page]);
    // settleList runs synchronously up to its first await, so the entry is registered before it reads the map.
    const entry: ListEntry = { gen, done: this.settleList(key, gen, raw) };
    this.lists.set(key, entry);
    return entry.done;
  }

  /**
   * Runs one edit in the mutation queue. `replaceImage` pixels are copied at call time unless `transferOwnership`
   * hands the caller's buffer to the worker without a copy (it becomes detached), as in `open`.
   */
  apply<T extends Tx>(sessionId: string, tx: T, transferOwnership = false): Promise<TxResult<T>> {
    const t: Tx = tx;
    let wire: Tx = t;
    const transfer: Transferable[] = [];
    if (t.op === "replaceImage" || t.op === "addImage") {
      const own = t.rgba.buffer;
      if (transferOwnership && own instanceof ArrayBuffer && t.rgba.byteOffset === 0 && t.rgba.byteLength === own.byteLength) {
        transfer.push(own);
      } else {
        const { copy, buffer } = copyForTransfer(t.rgba);
        wire = { ...t, rgba: copy };
        transfer.push(buffer);
      }
    }
    return this.enqueue(() => this.call<TxResult<T>>("apply", [sessionId, wire], transfer));
  }

  /** v1.19: afsnittet, tekstobjektet hører til. */
  blockAt(sessionId: string, id: string): Promise<BlockInfo | null> {
    return this.enqueue(() => this.call<BlockInfo | null>("blockAt", [sessionId, id]));
  }

  /** v1.18: extracts full pixel data or text metadata of an object (runs in the mutation queue). */
  extractObject(sessionId: string, id: string): Promise<ExtractedObject> {
    return this.enqueue(() => this.call<ExtractedObject>("extractObject", [sessionId, id]));
  }

  /** Destroys detached objects (from remove/editText/swap/replaceImage) the undo history no longer reaches. */
  discardDetached(sessionId: string, tokens: readonly string[]): Promise<void> {
    if (tokens.length === 0) return Promise.resolve();
    const list = [...tokens];
    return this.enqueue(() => this.call<unknown>("discardDetached", [sessionId, list]).then(() => undefined));
  }

  getViewerBytes(sessionId: string): Promise<Uint8Array> {
    return this.enqueue(async () => {
      const result = await this.call<unknown>("getViewerBytes", [sessionId], [], this.saveTimeoutMs);
      if (!(result instanceof Uint8Array)) throw new EditWorkerError("internal", "Edit worker returned no PDF bytes");
      return result;
    });
  }

  /** v1.13 (RED-071): hele filen skrives igen (FPDF_NO_INCREMENTAL). Kopierer input; står i mutationskøen. */
  rewrite(bytes: Uint8Array, password?: string): Promise<Uint8Array> {
    const copy = bytes.slice();
    return this.enqueue(async () => {
      const args: unknown[] = password === undefined ? [copy] : [copy, password];
      const result = await this.call<unknown>("rewrite", args, [copy.buffer], this.saveTimeoutMs);
      if (!(result instanceof Uint8Array)) throw new EditWorkerError("internal", "Edit worker returned no PDF bytes");
      return result;
    });
  }

  close(sessionId: string): Promise<void> {
    const prefix = `${sessionId}\u0000`;
    for (const key of [...this.lists.keys()]) if (key.startsWith(prefix)) this.lists.delete(key);
    return this.enqueue(() => this.call<unknown>("close", [sessionId]).then(() => undefined));
  }

  dispose(): void {
    if (this.dead) return;
    this.failAll("disposed", "Edit client was disposed");
    this.worker.terminate();
  }

  // Older replies resolve with the newest listing for the same session+page.
  private async settleList(key: string, gen: number, raw: Promise<ObjInfo[]>): Promise<ObjInfo[]> {
    const own = await raw.then(
      (v) => ({ ok: true as const, v }),
      (e: unknown) => ({ ok: false as const, e }),
    );
    const latest = this.lists.get(key);
    if (latest && latest.gen > gen) {
      try {
        return await latest.done;
      } catch (e) {
        if (own.ok) return own.v;
        throw e;
      }
    }
    if (own.ok) return own.v;
    throw own.e;
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private call<T>(method: string, args: unknown[], transfer: Transferable[] = [], timeoutMs = this.timeoutMs): Promise<T> {
    if (this.dead) return Promise.reject(new EditWorkerError(this.dead.code, this.dead.message));
    const seq = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        // #4: the worker keeps running the call (a move may still land, a session may leak), so its state is
        // unknown: treat it as dead and fail every pending call.
        this.failAll("timeout", `Edit worker did not answer ${method} within ${timeoutMs} ms`);
        this.worker.terminate();
      }, timeoutMs);
      this.pending.set(seq, { resolve: resolve as (value: unknown) => void, reject, timer });
      try {
        this.worker.postMessage({ seq, method, args }, transfer);
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(seq);
        reject(new EditWorkerError("internal", e instanceof Error ? e.message : String(e)));
      }
    });
  }

  private onMessage(e: MessageEvent | ErrorEvent): void {
    const data: unknown = "data" in e ? e.data : undefined;
    if (!isReply(data)) return;
    const p = this.pending.get(data.seq);
    if (!p) return; // already failed
    this.pending.delete(data.seq);
    clearTimeout(p.timer);
    if (data.ok) p.resolve(data.result);
    else p.reject(new EditWorkerError(typeof data.code === "string" ? data.code : "internal", String(data.message)));
  }

  private onCrash(e: MessageEvent | ErrorEvent): void {
    const message = "message" in e && typeof e.message === "string" && e.message ? e.message : "Edit worker crashed";
    this.failAll("crashed", message);
    this.worker.terminate();
  }

  private failAll(code: string, message: string): void {
    this.dead = { code, message };
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new EditWorkerError(code, message));
    }
    this.pending.clear();
  }
}
