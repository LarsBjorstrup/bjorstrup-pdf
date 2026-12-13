import { afterEach, describe, expect, it, vi } from "vitest";
import { EditWorkerError, type ObjInfo, type ProbeResult, type Tx, type WorkerRequest } from "../../src/edit/protocol";
import { EditClient, type WorkerLike } from "../../src/edit/rpc";

type Listener = (e: MessageEvent | ErrorEvent) => void;

class FakeWorker implements WorkerLike {
  sent: WorkerRequest[] = [];
  transfers: Transferable[][] = [];
  terminated = false;
  private readonly listeners: Record<"message" | "error", Listener[]> = { message: [], error: [] };

  postMessage(msg: unknown, transfer: Transferable[] = []): void {
    // structuredClone with transfer detaches buffers exactly like a real worker postMessage.
    this.sent.push(structuredClone(msg, { transfer }) as WorkerRequest);
    this.transfers.push(transfer);
  }
  addEventListener(type: "message" | "error", cb: Listener): void {
    this.listeners[type].push(cb);
  }
  terminate(): void {
    this.terminated = true;
  }
  msg(i: number): WorkerRequest {
    const m = this.sent[i];
    if (!m) throw new Error(`no message #${i}`);
    return m;
  }
  reply(i: number, result: unknown): void {
    const e = { data: { seq: this.msg(i).seq, ok: true, result } } as MessageEvent;
    for (const cb of this.listeners.message) cb(e);
  }
  fail(i: number, code: string, message: string): void {
    const e = { data: { seq: this.msg(i).seq, ok: false, code, message } } as MessageEvent;
    for (const cb of this.listeners.message) cb(e);
  }
  crash(message: string): void {
    const e = { message } as ErrorEvent;
    for (const cb of this.listeners.error) cb(e);
  }
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

const tx = (dx: number): Tx => ({ op: "translate", id: "p0-o1", dx, dy: 0 });
const obj = (id: string): ObjInfo => ({ id, page: 2, z: 0, type: "path", bounds: [0, 0, 10, 10], editable: true });

describe("EditClient", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("runs mutations one at a time in call order and never drops them after a failure", async () => {
    const w = new FakeWorker();
    const c = new EditClient(w);
    const a = c.apply("s1", tx(1));
    const b = c.apply("s1", tx(2));
    const save = c.getViewerBytes("s1");
    await flush();
    expect(w.sent.map((m) => m.method)).toEqual(["apply"]);

    w.fail(0, "internal", "boom");
    await expect(a).rejects.toMatchObject({ code: "internal", message: "boom" });
    await flush();
    expect(w.sent.map((m) => m.method)).toEqual(["apply", "apply"]);
    expect((w.msg(1).args[1] as Tx).dx).toBe(2);

    w.reply(1, { changed: [] });
    await expect(b).resolves.toEqual({ changed: [] });
    await flush();
    expect(w.msg(2).method).toBe("getViewerBytes");
    w.reply(2, new Uint8Array([1, 2, 3]));
    await expect(save).resolves.toEqual(new Uint8Array([1, 2, 3]));
  });

  it("rejects with timeout, uses the longer save timeout, and keeps the queue moving", async () => {
    vi.useFakeTimers();
    const w = new FakeWorker();
    const c = new EditClient(w, { timeoutMs: 100, saveTimeoutMs: 500 });
    const list = c.listPage("s1", 0);
    const listCheck = expect(list).rejects.toMatchObject({ code: "timeout" });
    const save = c.getViewerBytes("s1");
    const saveCheck = expect(save).rejects.toBeInstanceOf(EditWorkerError);
    let saveSettled = false;
    void save.catch(() => {
      saveSettled = true;
    });

    await vi.advanceTimersByTimeAsync(101);
    await listCheck;
    expect(w.sent.map((m) => m.method)).toEqual(["listPage", "getViewerBytes"]);
    await vi.advanceTimersByTimeAsync(300);
    expect(saveSettled).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    await saveCheck;
    await expect(save).rejects.toMatchObject({ code: "timeout" });

    w.reply(0, [obj("late")]); // late reply for a timed-out call is ignored
    const next = c.apply("s1", tx(5));
    await vi.advanceTimersByTimeAsync(0);
    expect(w.msg(2).method).toBe("apply");
    w.reply(2, { changed: [] });
    await expect(next).resolves.toEqual({ changed: [] });
  });

  it("rejects all pending calls with 'crashed' when the worker errors", async () => {
    const w = new FakeWorker();
    const c = new EditClient(w);
    const list = c.listPage("s1", 0);
    const apply = c.apply("s1", tx(1));
    await flush();
    const queued = c.apply("s1", tx(2)); // not yet posted when the crash happens
    const checks = [list, apply, queued].map((p) => expect(p).rejects.toMatchObject({ code: "crashed" }));
    w.crash("out of memory");
    await Promise.all(checks);
    await expect(c.listPage("s1", 1)).rejects.toMatchObject({ code: "crashed", message: "out of memory" });
    expect(w.terminated).toBe(true);
    expect(w.sent.map((m) => m.method)).toEqual(["listPage", "apply"]);
  });

  it("copies input bytes before transfer so the caller's buffer is not detached", async () => {
    const w = new FakeWorker();
    const c = new EditClient(w);
    const bytes = new Uint8Array([37, 80, 68, 70]);
    const probe = c.probe(bytes, "pw");
    const open = c.open(bytes);

    expect(bytes.byteLength).toBe(4);
    expect(Array.from(bytes)).toEqual([37, 80, 68, 70]);
    for (const i of [0, 1]) {
      const t = w.transfers[i];
      expect(t).toHaveLength(1);
      expect(t?.[0]).not.toBe(bytes.buffer);
      expect((t?.[0] as ArrayBuffer).byteLength).toBe(0); // the copy was transferred (detached)
      expect(Array.from(w.msg(i).args[0] as Uint8Array)).toEqual([37, 80, 68, 70]);
    }
    expect(w.msg(0).args[1]).toBe("pw");

    const result: ProbeResult = {
      pages: 1,
      signatures: 0,
      encrypted: false,
      secRev: -1,
      userPerm: 0xfffffffc,
      ownerUnlocked: false,
      tagged: false,
      formType: 0,
    };
    w.reply(0, result);
    w.reply(1, "s1");
    await expect(probe).resolves.toEqual(result);
    await expect(open).resolves.toBe("s1");
  });

  it("resolves stale listPage calls with the newest result", async () => {
    const w = new FakeWorker();
    const c = new EditClient(w);
    const first = c.listPage("s1", 2);
    const second = c.listPage("s1", 2);
    const other = c.listPage("s1", 3);
    w.reply(1, [obj("new")]);
    w.reply(0, [obj("old")]);
    w.reply(2, [obj("other")]);
    await expect(first).resolves.toEqual([obj("new")]);
    await expect(second).resolves.toEqual([obj("new")]);
    await expect(other).resolves.toEqual([obj("other")]);
  });
});
