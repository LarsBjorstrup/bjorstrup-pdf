// Runs one format module in a worker thread. Host services are calls back to the main thread.
import { createRequire } from "node:module";
import { parentPort, workerData } from "node:worker_threads";
import type { ConvertRequest, FormatModule, ModuleHost } from "../../modules/contract";

const port = parentPort!;
const { entry, request } = workerData as { entry: string; request: ConvertRequest };
const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
let seq = 0;

port.on("message", (m: { id: number; value?: unknown; error?: string }) => {
  const p = pending.get(m.id);
  pending.delete(m.id);
  if (m.error !== undefined) p?.reject(new Error(m.error));
  else p?.resolve(m.value);
});

const call = <T>(method: string, args: unknown[]): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    port.postMessage({ type: "call", id, method, args });
  });

const host: ModuleHost = {
  run: (...args) => call("run", args),
  renderHtml: (...args) => call("renderHtml", args),
};

(async () => {
  try {
    const mod = createRequire(entry)(entry) as FormatModule;
    port.postMessage({ type: "done", result: await mod.convert(request, host) });
  } catch (err) {
    const e = err as { code?: unknown; message?: unknown };
    port.postMessage({ type: "error", code: typeof e?.code === "string" ? e.code : "", message: String(e?.message ?? err) });
  }
})();
