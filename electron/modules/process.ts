// Child processes for modules: no shell, bounded output, and the whole tree is killed.
import { execFile, spawn, spawnSync } from "node:child_process";
import path from "node:path";
import type { ProcessResult } from "../../modules/contract";

export interface Running { pid: number; kill(): Promise<void>; killNow(): void }
export interface RunOptions { env?: Record<string, string>; dropEnv?: string[]; cwd?: string }

const taskkill = (): string => path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
const killArgs = (pid: number): string[] => ["/PID", String(pid), "/T", "/F"];

function killGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    /* already gone */
  }
}

export function killTreeNow(pid: number): void {
  if (process.platform === "win32") spawnSync(taskkill(), killArgs(pid), { windowsHide: true, timeout: 5000, stdio: "ignore" });
  else killGroup(pid);
}

export function killTree(pid: number): Promise<void> {
  if (process.platform !== "win32") {
    killGroup(pid);
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    execFile(taskkill(), killArgs(pid), { windowsHide: true, timeout: 5000 }, () => resolve());
  });
}

/** Inherited environment without the dropped names ("X*" is a prefix) and without case variants of overridden names. */
export function childEnv(base: NodeJS.ProcessEnv, opts: RunOptions): NodeJS.ProcessEnv {
  const drop = (opts.dropEnv ?? []).map((d) => d.toLowerCase());
  const set = new Set(Object.keys(opts.env ?? {}).map((k) => k.toLowerCase()));
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(base)) {
    const l = k.toLowerCase();
    if (set.has(l) || drop.some((d) => (d.endsWith("*") ? l.startsWith(d.slice(0, -1)) : l === d))) continue;
    out[k] = v;
  }
  return { ...out, ...opts.env };
}

export function runProcess(command: string, args: string[], opts: RunOptions, track: (r: Running) => () => void): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: opts.cwd,
      env: childEnv(process.env, opts),
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const collect = (d: Buffer): void => {
      if (output.length < 16000) output += d.toString("utf8").slice(0, 16000 - output.length);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const pid = child.pid;
    const untrack = pid ? track({ pid, kill: () => killTree(pid), killNow: () => killTreeNow(pid) }) : () => undefined;
    let finished = false;
    const finish = (exitCode: number | null): void => {
      if (finished) return;
      finished = true;
      if (pid && process.platform !== "win32") killGroup(pid); // leftovers in the group
      untrack();
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ exitCode, output });
    };
    child.on("error", (err) => {
      if (finished) return;
      finished = true;
      untrack();
      reject(err);
    });
    child.on("close", finish);
    // A grandchild holding the pipes open must not block the result.
    child.on("exit", (code) => setTimeout(() => finish(code), 1000).unref());
  });
}
