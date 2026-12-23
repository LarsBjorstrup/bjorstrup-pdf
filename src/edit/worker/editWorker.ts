// Module worker hosting PDFium for content editing. Requests are processed strictly in arrival order.
import { init } from "@embedpdf/pdfium";
import { EditWorkerError, type Matrix6, type Tx, type WorkerReply, type WorkerRequest } from "../protocol";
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

function strs(v: unknown, what: string): string[] {
  if (!Array.isArray(v)) throw bad(what);
  const list: unknown[] = v;
  return list.map((x, i) => str(x, `${what}[${i}]`));
}

function int(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isInteger(v)) throw bad(what);
  return v;
}

function posInt(v: unknown, what: string): number {
  const n = int(v, what);
  if (n <= 0) throw bad(what);
  return n;
}

function num(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw bad(what);
  return v;
}

function bytes(v: unknown, what = "bytes"): Uint8Array {
  if (!(v instanceof Uint8Array)) throw bad(what);
  return v;
}

function color4(v: unknown, what: string): [number, number, number, number] {
  if (!Array.isArray(v) || v.length !== 4) throw bad(what);
  const out = (v as unknown[]).map((c) => {
    const n = int(c, what);
    if (n < 0 || n > 255) throw bad(what);
    return n;
  });
  return [out[0]!, out[1]!, out[2]!, out[3]!];
}

function matrix6(v: unknown, what: string): Matrix6 {
  if (!Array.isArray(v) || v.length !== 6) throw bad(what);
  const [a, b, c, d, e, f] = v as unknown[];
  return [num(a, what), num(b, what), num(c, what), num(d, what), num(e, what), num(f, what)];
}

function tx(v: unknown): Tx {
  if (typeof v !== "object" || v === null) throw bad("tx");
  const t = v as Record<string, unknown>;
  switch (t.op) {
    case "translate":
      return { op: "translate", id: str(t.id, "tx.id"), dx: num(t.dx, "tx.dx"), dy: num(t.dy, "tx.dy") };
    case "scale":
      return {
        op: "scale",
        id: str(t.id, "tx.id"),
        sx: num(t.sx, "tx.sx"),
        sy: num(t.sy, "tx.sy"),
        anchorX: num(t.anchorX, "tx.anchorX"),
        anchorY: num(t.anchorY, "tx.anchorY"),
      };
    case "transform":
      return { op: "transform", id: str(t.id, "tx.id"), matrix: matrix6(t.matrix, "tx.matrix") };
    case "setMatrix": {
      const base = { op: "setMatrix" as const, id: str(t.id, "tx.id"), matrix: matrix6(t.matrix, "tx.matrix") };
      return t.clipTransform === undefined || t.clipTransform === null
        ? base
        : { ...base, clipTransform: matrix6(t.clipTransform, "tx.clipTransform") };
    }
    case "remove":
      return { op: "remove", id: str(t.id, "tx.id") };
    case "restore":
      return { op: "restore", detachToken: str(t.detachToken, "tx.detachToken") };
    case "editText":
      return { op: "editText", id: str(t.id, "tx.id"), text: str(t.text, "tx.text") };
    case "editParagraph":
      return { op: "editParagraph", id: str(t.id, "tx.id"), text: str(t.text, "tx.text") };
    case "toggleBlock":
      return { op: "toggleBlock", detachToken: str(t.detachToken, "tx.detachToken") };
    case "swap":
      return { op: "swap", id: str(t.id, "tx.id"), detachToken: str(t.detachToken, "tx.detachToken") };
    case "replaceImage":
      return {
        op: "replaceImage",
        id: str(t.id, "tx.id"),
        width: posInt(t.width, "tx.width"),
        height: posInt(t.height, "tx.height"),
        rgba: bytes(t.rgba, "tx.rgba"),
      };
    case "addText":
      return {
        op: "addText",
        page: int(t.page, "tx.page"),
        x: num(t.x, "tx.x"),
        y: num(t.y, "tx.y"),
        text: str(t.text, "tx.text"),
        fontSize: num(t.fontSize, "tx.fontSize"),
        color: color4(t.color, "tx.color"),
      };
    case "addImage":
      return {
        op: "addImage",
        page: int(t.page, "tx.page"),
        width: posInt(t.width, "tx.width"),
        height: posInt(t.height, "tx.height"),
        rgba: bytes(t.rgba, "tx.rgba"),
        x: num(t.x, "tx.x"),
        y: num(t.y, "tx.y"),
        drawWidth: num(t.drawWidth, "tx.drawWidth"),
        drawHeight: num(t.drawHeight, "tx.drawHeight"),
      };
    default:
      throw bad("tx.op");
  }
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
      const sessionId = str(args[0], "sessionId");
      return { result: e.apply(sessionId, tx(args[1])) };
    }
    case "blockAt":
      return { result: e.blockAt(str(args[0], "sessionId"), str(args[1], "id")) };
    case "extractObject": {
      const extracted = e.extractObject(str(args[0], "sessionId"), str(args[1], "id"));
      return extracted.type === "image"
        ? { result: extracted, transfer: [extracted.rgba.buffer] }
        : { result: extracted };
    }
    case "discardDetached":
      e.discardDetached(str(args[0], "sessionId"), strs(args[1], "tokens"));
      return { result: null };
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
