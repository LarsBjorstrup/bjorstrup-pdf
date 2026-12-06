import { describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { FUSE_ENABLE_NODE_CLI_INSPECT, FUSE_SENTINEL, fuseEnabled, parseFuseWire, readFuseWireFromFile } from "../../electron/fuseCore";

const wireBuf = (fuses: string, pad = 100) =>
  Buffer.concat([Buffer.alloc(pad, 7), Buffer.from(FUSE_SENTINEL, "latin1"), Buffer.from([1, fuses.length]), Buffer.from(fuses, "latin1"), Buffer.alloc(pad, 9)]);

describe("sikringer (N7)", () => {
  it("læser rækken og sikring 3", () => {
    expect(parseFuseWire(wireBuf("101100011"))).toBe("101100011");
    expect(fuseEnabled("101100011", FUSE_ENABLE_NODE_CLI_INSPECT)).toBe(true);
    expect(fuseEnabled("101000011", FUSE_ENABLE_NODE_CLI_INSPECT)).toBe(false);
  });
  it("manglende eller ukendt række tolkes som fra", () => {
    expect(parseFuseWire(Buffer.alloc(500))).toBeNull();
    expect(fuseEnabled(null, 3)).toBe(false);
    expect(fuseEnabled("10", 3)).toBe(false);
    expect(fuseEnabled("101r", 3)).toBe(false);
    const bad = wireBuf("1011"); bad[100 + FUSE_SENTINEL.length] = 2; // forkert version
    expect(parseFuseWire(bad)).toBeNull();
  });
  it("finder rækken i en fil, også over en bid-grænse", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "fuse-"));
    for (const pad of [0, 10, 1000, 4090, 4096, 5000]) {
      const f = path.join(dir, `exe-${pad}`);
      writeFileSync(f, wireBuf("101000011", pad));
      expect(readFuseWireFromFile(f, 4096)).toBe("101000011");
    }
    expect(readFuseWireFromFile(path.join(dir, "findes-ikke"))).toBeNull();
  });
  it("finder rækken i den rigtige Electron-fil", async () => {
    const { createRequire } = await import("node:module");
    const exe = createRequire(import.meta.url)("electron") as unknown as string;
    const wire = readFuseWireFromFile(exe);
    expect(wire).not.toBeNull();
    expect(wire!.length).toBeGreaterThanOrEqual(4);
  });
});
