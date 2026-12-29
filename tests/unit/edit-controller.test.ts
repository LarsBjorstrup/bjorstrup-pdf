import { describe, expect, it } from "vitest";
import { ANNOTATION_STATUS, EDIT_STATUS, EditController, INIT_FAILED, type EditHost } from "../../src/edit/EditController";
import type { EditClient } from "../../src/edit/rpc";
import { EditWorkerError, type ApplyResult, type Bounds, type ObjInfo, type ProbeResult, type Tx } from "../../src/edit/protocol";

class FakeClient {
  calls: string[] = [];
  initError: Error | null = null;
  applyError: Error | null = null;
  dead = false;
  probeResult: ProbeResult = { pages: 1, signatures: 0, encrypted: false, secRev: 0, userPerm: 0xffffffff, ownerUnlocked: false, tagged: false, formType: 0 };
  objs: ObjInfo[] = [
    { id: "o1", page: 0, z: 0, type: "text", bounds: [10, 10, 50, 30], editable: true },
    { id: "o2", page: 0, z: 1, type: "shading", bounds: [60, 60, 80, 80], editable: false },
  ];

  get isDead(): boolean {
    return this.dead;
  }
  init(): Promise<void> {
    this.calls.push("init");
    return this.initError ? Promise.reject(this.initError) : Promise.resolve();
  }
  probe(): Promise<ProbeResult> {
    this.calls.push("probe");
    return Promise.resolve(this.probeResult);
  }
  open(): Promise<string> {
    this.calls.push("open");
    return Promise.resolve("s1");
  }
  listPage(sessionId: string, page: number): Promise<ObjInfo[]> {
    this.calls.push(`list:${sessionId}:${page}`);
    return Promise.resolve(this.objs.filter((o) => o.page === page).map((o) => ({ ...o })));
  }
  apply(sessionId: string, tx: Tx): Promise<ApplyResult> {
    if (tx.op !== "translate") return Promise.reject(new Error(`unsupported fake op ${tx.op}`));
    this.calls.push(`apply:${sessionId}:${tx.id}:${tx.dx}:${tx.dy}`);
    if (this.applyError) return Promise.reject(this.applyError);
    const o = this.objs.find((x) => x.id === tx.id);
    if (!o) return Promise.reject(new Error("no such object"));
    const b = o.bounds;
    o.bounds = [b[0] + tx.dx, b[1] + tx.dy, b[2] + tx.dx, b[3] + tx.dy];
    return Promise.resolve({ changed: [{ ...o }] });
  }
  getViewerBytes(): Promise<Uint8Array> {
    this.calls.push("bytes");
    return Promise.resolve(new Uint8Array([37, 80, 68, 70]));
  }
  close(): Promise<void> {
    this.calls.push("close");
    return Promise.resolve();
  }
  dispose(): void {
    this.calls.push("dispose");
  }
}

function setup(annotations: Bounds[] = [], extra: Partial<EditHost> = {}) {
  const log: string[] = [];
  const client = new FakeClient();
  const ctrl = { reloadFailures: 0, version: 0 };
  const host: EditHost = {
    getBaselineBytes: () => {
      log.push("baseline");
      return Promise.resolve(new Uint8Array([37, 80, 68, 70, 45]));
    },
    password: () => undefined,
    pageCount: () => 1,
    getPageView: () => null,
    reload: () => {
      if (ctrl.reloadFailures > 0) {
        ctrl.reloadFailures--;
        log.push("reload-failed");
        return Promise.reject(new Error("pdf.js failed"));
      }
      log.push("reload");
      return Promise.resolve();
    },
    contentVersion: () => ctrl.version,
    setAnnotationEditing: (enabled) => {
      log.push(`annot:${String(enabled)}`);
      return Promise.resolve();
    },
    settleAnnotations: () => {
      log.push("settle");
      return Promise.resolve();
    },
    getAnnotationRects: () => Promise.resolve(annotations),
    onPageRendered: () => () => undefined,
    markContentDirty: () => {
      ctrl.version++;
      log.push("dirty");
    },
    toast: (message, kind) => {
      log.push(`toast:${kind ?? "info"}:${message}`);
    },
    setStatus: (message) => {
      log.push(`status:${message ?? "null"}`);
    },
    ...extra,
  };
  const ctl = new EditController(host, () => client as unknown as EditClient);
  return { ctl, client, log, ctrl };
}

describe("EditController", () => {
  it("opens annotation-only mode for a signed document without opening a session and re-enables annotations", async () => {
    const { ctl, client, log } = setup();
    client.probeResult = { ...client.probeResult, signatures: 1 };
    const r = await ctl.enter();
    expect(r.ok).toBe(true);
    expect(log.some((x) => x.startsWith("toast:info:This PDF is digitally signed."))).toBe(true);
    expect(client.calls).not.toContain("open");
    expect(log.indexOf("annot:false")).toBeLessThan(log.indexOf("annot:true"));
    expect(ctl.state()).toMatchObject({ active: true, paused: true, annotOnly: { signed: true } });
  });

  it("falls back to annotation-only mode when the engine fails to initialise", async () => {
    const { ctl, client, log } = setup();
    client.initError = new Error("wasm missing");
    const r = await ctl.enter();
    expect(r).toEqual({ ok: true });
    expect(log).not.toContain(`toast:error:${INIT_FAILED}`);
    expect(ctl.state().lastError).toContain("wasm missing");
    expect(ctl.state().annotOnly?.unknown).toBe(true);
    expect(await ctl.copyPolicy()).toBeNull();
  });

  it("disables annotation tools and settles annotations before taking the baseline", async () => {
    const { ctl, log } = setup();
    await ctl.enter();
    expect(log.slice(0, 3)).toEqual(["annot:false", "settle", "baseline"]);
  });

  it("enters edit mode, disables annotation tools and shows the status", async () => {
    const { ctl, client, log } = setup();
    client.probeResult = { ...client.probeResult, tagged: true };
    expect(await ctl.enter()).toEqual({ ok: true });
    expect(client.calls).toEqual(["init", "probe", "open"]);
    expect(log).toContain("annot:false");
    expect(log).toContain(`status:${EDIT_STATUS}`);
    expect(log.some((l) => l.startsWith("toast:info:This is a tagged"))).toBe(true);
    expect(ctl.state().active).toBe(true);
  });

  it("enter/exit without a change does not mark dirty or reload", async () => {
    const { ctl, client, log } = setup();
    await ctl.enter();
    await ctl.selectAt(1, 20, 20);
    ctl.deselect();
    await ctl.exit();
    expect(log).not.toContain("dirty");
    expect(log).not.toContain("reload");
    expect(client.calls).toContain("close");
    expect(log).toContain("annot:true");
    expect(log[log.length - 1]).toBe("status:null");
    expect(ctl.state().active).toBe(false);
  });

  it("move applies a translate, marks dirty and reloads", async () => {
    const { ctl, client, log } = setup();
    await ctl.enter();
    expect(await ctl.selectAt(1, 20, 20)).toBe("o1");
    await ctl.moveSelected(5, -3);
    await ctl.waitIdle();
    expect(client.calls).toContain("apply:s1:o1:5:-3");
    expect(client.calls.indexOf("bytes")).toBeGreaterThan(client.calls.indexOf("apply:s1:o1:5:-3"));
    expect(log.indexOf("dirty")).toBeLessThan(log.indexOf("reload"));
    const st = ctl.state();
    expect(st.reloadCount).toBe(1);
    expect(st.reloadMs).toHaveLength(1);
    expect(st.busy).toBe(false);
    const objs = await ctl.listObjects(1);
    expect(objs.find((o) => o.id === "o1")?.bounds).toEqual([15, 7, 55, 27]);
  });

  it("coalesces quick commits into one reload and waitIdle covers both", async () => {
    const { ctl, client } = setup();
    await ctl.enter();
    await ctl.selectAt(1, 20, 20);
    void ctl.moveSelected(1, 0);
    void ctl.moveSelected(1, 0);
    expect(ctl.state().busy).toBe(true);
    await ctl.waitIdle();
    expect(client.calls.filter((c) => c.startsWith("apply")).length).toBe(2);
    expect(ctl.state().reloadCount).toBe(1);
    await expect(ctl.waitIdle()).resolves.toBeUndefined();
  });

  it("reports non-editable elements and annotations", async () => {
    const { ctl, log } = setup([[200, 200, 300, 300]]);
    await ctl.enter();
    expect(await ctl.selectAt(1, 70, 70)).toBeNull();
    expect(log).toContain("status:This element can't be edited.");
    expect(await ctl.selectAt(1, 250, 250)).toBeNull();
    expect(log).toContain(`status:${ANNOTATION_STATUS}`);
    expect(ctl.state().selectedId).toBeNull();
  });

  it("initialises the engine only once", async () => {
    const { ctl, client } = setup();
    await ctl.enter();
    await ctl.exit();
    await ctl.enter();
    expect(client.calls.filter((c) => c === "init")).toHaveLength(1);
    await ctl.closeDocument();
    expect(ctl.state().active).toBe(false);
  });

  it("flush retries a failed reload; Done stays in edit mode while it keeps failing", async () => {
    const { ctl, log, ctrl } = setup();
    await ctl.enter();
    await ctl.selectAt(1, 20, 20);
    ctrl.reloadFailures = 1;
    await ctl.moveSelected(2, 0);
    await ctl.waitIdle();
    expect(log).toContain("reload-failed");
    await ctl.flush();
    expect(log).toContain("reload");
    ctrl.reloadFailures = 2;
    await ctl.moveSelected(2, 0);
    await ctl.exit();
    expect(ctl.state().active).toBe(true);
    expect(log.filter((l) => l.startsWith("toast:error:")).length).toBeGreaterThan(0);
    await expect(ctl.flush()).resolves.toBeUndefined();
    await ctl.exit();
    expect(ctl.state().active).toBe(false);
  });

  it("hold defers reloads until the write finished", async () => {
    const { ctl, log } = setup();
    await ctl.enter();
    await ctl.selectAt(1, 20, 20);
    const result = await ctl.hold(async () => {
      await ctl.moveSelected(1, 0);
      await new Promise((r) => setTimeout(r, 120));
      expect(log).not.toContain("reload");
      return 7;
    });
    expect(result).toBe(7);
    await ctl.waitIdle();
    expect(log).toContain("reload");
  });

  it("a crashed worker ends the session and the next Edit starts a fresh engine", async () => {
    const { ctl, client, log } = setup();
    await ctl.enter();
    await ctl.selectAt(1, 20, 20);
    client.dead = true;
    client.applyError = new EditWorkerError("crashed", "wasm OOM");
    await ctl.moveSelected(1, 0);
    expect(ctl.state().active).toBe(false);
    expect(log).toContain("annot:true");
    expect(log.some((l) => l.startsWith("toast:error:") && l.includes("wasm OOM"))).toBe(true);
    client.dead = false;
    client.applyError = null;
    expect((await ctl.enter()).ok).toBe(true);
    expect(client.calls.filter((c) => c === "init")).toHaveLength(2);
  });

  it("deselect reports whether a selection was cleared", async () => {
    const { ctl } = setup();
    await ctl.enter();
    expect(ctl.deselect()).toBe(false);
    await ctl.selectAt(1, 20, 20);
    expect(ctl.deselect()).toBe(true);
    expect(ctl.state().selectedId).toBeNull();
  });

  it("a slower earlier click does not override a newer selection", async () => {
    const { ctl } = setup();
    await ctl.enter();
    const first = ctl.selectAt(1, 100, 100);
    const second = ctl.selectAt(1, 20, 20);
    expect(await second).toBe("o1");
    expect(await first).toBeNull();
    expect(ctl.state().selectedId).toBe("o1");
  });

  // v1.14 (A2): en note vinder over indholdet under den.
  it("an annotation wins over the text under it", async () => {
    const { ctl, log } = setup([[5, 5, 55, 35]]);
    await ctl.enter();
    const id = await ctl.selectAt(1, 20, 20); // o1 (text) ligger under noten
    expect(id).toBeNull();
    expect(ctl.state().selectedId).toBeNull();
    expect(log).toContain("status:" + ANNOTATION_STATUS);
  });

  it("content outside every annotation is still selectable", async () => {
    const { ctl } = setup([[200, 200, 220, 220]]);
    await ctl.enter();
    expect(await ctl.selectAt(1, 20, 20)).toBe("o1");
  });

  // v1.14 (A2): noter, der kun findes i pdf.js, indlæses i visningen, så deres rammer kendes.
  it("reloads the view on entry when notes only exist in pdf.js", async () => {
    const { ctl, log } = setup([], { hasPendingAnnotations: () => true });
    await ctl.enter();
    expect(log.indexOf("reload")).toBeGreaterThan(log.indexOf("baseline"));
    const none = setup([], { hasPendingAnnotations: () => false });
    await none.ctl.enter();
    expect(none.log).not.toContain("reload");
  });

  // v1.14 (A3): E, mens Edit stadig åbner, skal lukke igen og efterlade noteværktøjerne slået til.
  it("exit during entry waits for the entry, leaves, and re-enables the annotation tools last", async () => {
    const { ctl, log } = setup();
    const entering = ctl.enter();
    expect(ctl.isEntering()).toBe(true);
    const exiting = ctl.exit();
    await Promise.all([entering, exiting]);
    expect(ctl.state().active).toBe(false);
    const annots = log.filter((l) => l.startsWith("annot:"));
    expect(annots[annots.length - 1]).toBe("annot:true");
  });

  it("toggle follows the number of presses, even when pressed while Edit is still opening", async () => {
    for (const n of [1, 2, 3, 4, 5, 6]) {
      const { ctl, log } = setup();
      const all = Array.from({ length: n }, () => ctl.toggle());
      await Promise.all(all);
      expect(ctl.state().active, "tryk: " + n).toBe(n % 2 === 1);
      if (n % 2 === 0) {
        const annots = log.filter((l) => l.startsWith("annot:"));
        expect(annots[annots.length - 1]).toBe("annot:true");
      }
    }
  });

  it("toggle after the previous toggle finished starts from the real state", async () => {
    const { ctl } = setup();
    await ctl.toggle();
    expect(ctl.state().active).toBe(true);
    await ctl.toggle();
    expect(ctl.state().active).toBe(false);
    await Promise.all([ctl.toggle(), ctl.toggle(), ctl.toggle()]);
    expect(ctl.state().active).toBe(true);
  });

  it("three quick toggles end in annotation-only mode with the tools enabled", async () => {
    const { ctl, client, log } = setup();
    client.probeResult = { ...client.probeResult, signatures: 1 };
    const r = await Promise.all([ctl.toggle(), ctl.toggle(), ctl.toggle()]);
    expect(ctl.state().active).toBe(true);
    expect(r[0]?.ok).toBe(true);
    const annots = log.filter((l) => l.startsWith("annot:"));
    expect(annots[annots.length - 1]).toBe("annot:true");
  });

  // Review H1: efter en dokumentlukning virker E igen (ingen hængende løfte).
  it("toggle works again after the document was closed", async () => {
    const { ctl } = setup();
    await ctl.toggle();
    expect(ctl.state().active).toBe(true);
    await ctl.closeDocument();
    expect(ctl.state().active).toBe(false);
    await ctl.toggle();
    expect(ctl.state().active).toBe(true);
    await ctl.toggle();
    expect(ctl.state().active).toBe(false);
  });
});
