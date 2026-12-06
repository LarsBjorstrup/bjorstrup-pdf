import { describe, it, expect } from "vitest";
import { debugEnvNames, debugSwitchNames, hasDebugSwitch } from "../../electron/testModeCore";

const EXE = "C:\\Program Files\\Bjorstrup-PDF\\Bjorstrup-PDF.exe";

describe("hasDebugSwitch (N7)", () => {
  it("finds Chromium remote debugging switches with or without a value", () => {
    expect(hasDebugSwitch([EXE, "--remote-debugging-port=9222"])).toBe(true);
    expect(hasDebugSwitch([EXE, "--remote-debugging-port", "9222"])).toBe(true);
    expect(hasDebugSwitch([EXE, "--remote-debugging-pipe"])).toBe(true);
    expect(hasDebugSwitch([EXE, "--remote-debugging-address=0.0.0.0"])).toBe(true);
    expect(hasDebugSwitch([EXE, "--remote-allow-origins=*"])).toBe(true);
  });

  it("finds Node inspect switches", () => {
    for (const arg of ["--inspect", "--inspect=0", "--inspect=127.0.0.1:9229", "--inspect-brk", "--inspect-brk=5858", "--inspect-port=0", "--inspect-publish-uid=http", "--inspect-brk-node"]) {
      expect(hasDebugSwitch([EXE, arg]), arg).toBe(true);
    }
  });

  it("is case-insensitive", () => {
    expect(hasDebugSwitch([EXE, "--Remote-Debugging-Port=1"])).toBe(true);
    expect(hasDebugSwitch([EXE, "--INSPECT"])).toBe(true);
  });

  it("ignores normal arguments, PDF paths and non-strings", () => {
    expect(hasDebugSwitch([EXE])).toBe(false);
    expect(hasDebugSwitch([EXE, "C:\\Docs\\--inspect.pdf"])).toBe(false);
    expect(hasDebugSwitch([EXE, "--allow-file-access-from-files", "D:\\x\\remote-debugging-port.pdf"])).toBe(false);
    expect(hasDebugSwitch([EXE, "-inspect"])).toBe(false);
    expect(hasDebugSwitch([])).toBe(false);
    expect(hasDebugSwitch([EXE, 42, null, undefined])).toBe(false);
  });
});


describe("N7: kun navne i startloggen", () => {
  it("returnerer kanoniske navne uden værdier, stier eller filnavne", () => {
    const names = debugSwitchNames(["C:\\Users\\Lars\\Hemmelig.pdf", "--inspect-brk=127.0.0.1:9229", "--REMOTE-DEBUGGING-PORT=9333", "--inspect-port=1", "--remote-debugging-pipe", "--inspect", "/home/x/fil.pdf"]);
    expect(names).toEqual(["inspect", "inspect-brk", "inspect-port", "remote-debugging-pipe", "remote-debugging-port"]);
    for (const n of names) expect(n).toMatch(/^[a-z-]+$/);
  });
  it("tom liste uden kontakter", () => {
    expect(debugSwitchNames(["C:\\fil.pdf", "--allow-file-access"])).toEqual([]);
  });
  it("miljøvariabler logges kun med navn", () => {
    expect(debugEnvNames({ NODE_OPTIONS: "--inspect=9229 --require C:\\x.js", ELECTRON_RUN_AS_NODE: "1", PATH: "x" })).toEqual(["NODE_OPTIONS", "ELECTRON_RUN_AS_NODE"]);
    expect(debugEnvNames({ NODE_OPTIONS: "" })).toEqual([]);
  });
});
