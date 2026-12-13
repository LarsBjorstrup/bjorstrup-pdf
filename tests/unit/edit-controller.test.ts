import { describe, expect, it } from "vitest";
import { ANNOTATION_STATUS, EDIT_STATUS, EditController, INIT_FAILED, type EditHost } from "../../src/edit/EditController";
import type { EditClient } from "../../src/edit/rpc";
import type { ApplyResult, Bounds, ObjInfo, ProbeResult, Tx } from "../../src/edit/protocol";

class FakeClient {
  calls: string[] = [];
  initError: Error | null = null;
  probeResult: ProbeResult = { pages: 1, signatures: 0, encrypted: false, secRev: 0, userPerm: 0xffffffff, ownerUnlocked: false, tagged: false, formType: 0 };
  objs: ObjInfo[] = [
    { id: "o1", page: 0, z: 0, type: "text", bounds: [10, 10, 50, 30], editable: true },
    { id: "o2", page: 0, z: 1, type: "shading", bounds: [60, 60, 80, 80], editable: false },
  ];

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
    this.calls.push(`apply:${sessionId}:${tx.id}:${tx.dx}:${tx.dy}`);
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

function setup(annotations: Bounds[] = []) {
  const log: string[] = [];
  const client = new FakeClient();
  const host: EditHost = {
    getBaselineBytes: () => Promise.resolve(new Uint8Array([37, 80, 68, 70, 45])),
    password: () => undefined,
    pageCount: () => 1,
    getPageView: () => null,
    reload: () => {
      log.push("reload");
      return Promise.resolve();
    },
    setAnnotationEditing: (enabled) => {
      log.push(`annot:${String(enabled)}`);
    },
    getAnnotationRects: () => Promise.resolve(annotations),
    onPageRendered: () => () => undefined,
    markContentDirty: () => {
      log.push("dirty");
    },
    toast: (message, kind) => {
      log.push(`toast:${kind ?? "info"}:${message}`);
    },
    setStatus: (message) => {
      log.push(`status:${message ?? "null"}`);
    },
  };
  const ctl = new EditController(host, () => client as unknown as EditClient);
  return { ctl, client, log };
}

describe("EditController", () => {
  it("refuses entry for a signed document without opening a session", async () => {
    const { ctl, client, log } = setup();
    client.probeResult = { ...client.probeResult, signatures: 1 };
    const r = await ctl.enter();
    expect(r.ok).toBe(false);
    expect(r.refused).toBe("This PDF is digitally signed. Editing signed PDFs is not available in this version.");
    expect(client.calls).not.toContain("open");
    expect(log).not.toContain("annot:false");
    expect(ctl.state().active).toBe(false);
  });

  it("stays in read mode when the engine fails to initialise", async () => {
    const { ctl, client, log } = setup();
    client.initError = new Error("wasm missing");
    const r = await ctl.enter();
    expect(r).toEqual({ ok: false, refused: INIT_FAILED });
    expect(log).toContain(`toast:error:${INIT_FAILED}`);
    expect(ctl.state().active).toBe(false);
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
});
