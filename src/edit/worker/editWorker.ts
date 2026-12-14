// Module worker hosting PDFium for content editing. Requests are processed strictly in arrival order.
import { init } from "@embedpdf/pdfium";
import { EditWorkerError, type Tx, type WorkerReply, type WorkerRequest } from "../protocol";
import { PdfiumEngine, type PdfiumModule } from "./pdfiumDoc";

interface WorkerScope {
  postMessage(msg: unknown, transfer?: Transferable[]): void;
  addEventListener(type: "message", cb: (e: MessageEvent) => void): void;
}

interface Outcome {
  result: unknown;
  transfer?: Transferable[];
}

const scope = self as unknown as WorkerScope;
let engine: PdfiumEngine | null = null;
let queue: Promise<void> = Promise.resolve();

function bad(what: string): EditWorkerError {
  return new EditWorkerError("internal", `Invalid argument: ${what}`);
}

function str(v: unknown, what: string): string {
  if (typeof v !== "string") throw bad(what);
  return v;
}

function optStr(v: unknown, what: string): string | undefined {
  return v === undefined || v === null ? undefined : str(v, what);
}

function int(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isInteger(v)) throw bad(what);
  return v;
}

function bytes(v: unknown): Uint8Array {
  if (!(v instanceof Uint8Array)) throw bad("bytes");
  return v;
}

function tx(v: unknown): Tx {
  const t = v as Partial<Tx> | null;
  if (
    !t ||
    t.op !== "translate" ||
    typeof t.id !== "string" ||
    typeof t.dx !== "number" ||
    typeof t.dy !== "number" ||
    !Number.isFinite(t.dx) ||
    !Number.isFinite(t.dy)
  ) {
    throw bad("tx");
  }
  return { op: "translate", id: t.id, dx: t.dx, dy: t.dy };
}

function need(): PdfiumEngine {
  if (!engine) throw new EditWorkerError("internal", "PDFium is not initialized");
  return engine;
}

async function load(wasmUrl: string): Promise<PdfiumEngine> {
  const res = await fetch(wasmUrl);
  if (!res.ok) throw new EditWorkerError("internal", `Could not load PDFium (HTTP ${res.status})`);
  const wasmBinary = await res.arrayBuffer();
  const m = await init({ wasmBinary });
  return new PdfiumEngine(m as unknown as PdfiumModule);
}

async function dispatch(method: string, args: unknown[]): Promise<Outcome> {
  if (method === "init") {
    engine ??= await load(str(args[0], "wasmUrl"));
    return { result: null };
  }
  const e = need();
  switch (method) {
    case "probe":
      return { result: e.probe(bytes(args[0]), optStr(args[1], "password")) };
    case "open":
      return { result: e.open(bytes(args[0]), optStr(args[1], "password")) };
    case "listPage":
      return { result: e.listPage(str(args[0], "sessionId"), int(args[1], "page")) };
    case "apply": {
      const t = tx(args[1]);
      return { result: e.translate(str(args[0], "sessionId"), t.id, t.dx, t.dy) };
    }
    case "getViewerBytes": {
      const buf = e.save(str(args[0], "sessionId"));
      return { result: new Uint8Array(buf), transfer: [buf] };
    }
    case "rewrite": {
      const buf = e.rewrite(bytes(args[0]), optStr(args[1], "password"));
      return { result: new Uint8Array(buf), transfer: [buf] };
    }
    case "close":
      e.close(str(args[0], "sessionId"));
      return { result: null };
    default:
      throw new EditWorkerError("internal", `Unknown method ${method}`);
  }
}

async function run(req: WorkerRequest): Promise<void> {
  try {
    const { result, transfer } = await dispatch(req.method, req.args);
    const reply: WorkerReply = { seq: req.seq, ok: true, result };
    scope.postMessage(reply, transfer ?? []);
  } catch (err) {
    const code = err instanceof EditWorkerError ? err.code : "internal";
    const message = err instanceof Error ? err.message : String(err);
    const reply: WorkerReply = { seq: req.seq, ok: false, code, message };
    scope.postMessage(reply);
  }
}

scope.addEventListener("message", (e) => {
  const d = e.data as Partial<WorkerRequest> | null;
  if (!d || typeof d.seq !== "number" || typeof d.method !== "string") return;
  const req: WorkerRequest = { seq: d.seq, method: d.method, args: Array.isArray(d.args) ? d.args : [] };
  queue = queue.then(() => run(req));
});
