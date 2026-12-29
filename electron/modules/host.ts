// Runs conversions: one at a time, each in a private work folder, with timeout, cancel and cleanup.
import { rmSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Worker } from "node:worker_threads";
import type { ConvertRequest, ConvertResult, HtmlRenderOptions } from "../../modules/contract";
import type { ReadErrorCode, ReadFileResult } from "../../src/shared/api";
import { pdfNameFor } from "../../src/shared/formats";
import { looksLikePdf, MAX_PDF_BYTES } from "../validate";
import { runProcess, type RunOptions, type Running } from "./process";
import { discoverModules, extensionOf, findModule, hasIncompatibleModule, missingModuleMessage, openFilters, resolveOptions, type CatalogEntry, type InstalledModule } from "./registry";

export interface HostDeps {
  modulesDir: string;
  workRoot: string;
  catalog: CatalogEntry[];
  installed: boolean;
  locale: string;
  /** Path to the worker script, or its source when eval is true. */
  worker: { script: string; eval?: boolean };
  renderHtml(htmlPath: string, pdfPath: string, opts: HtmlRenderOptions, signal: AbortSignal): Promise<void>;
  timeoutOverrideMs?: number;
}

const USER_CODES = new Set(["corrupt", "protected", "unsupported", "toolarge", "empty", "engine", "failed"]);
const err = (error: ReadErrorCode, message: string): ReadFileResult => ({ ok: false, error, message });
const CANCELLED = err("cancelled", "Opening was cancelled.");

export function inside(dir: string, p: unknown): p is string {
  if (typeof p !== "string" || !path.isAbsolute(p)) return false;
  const rel = path.relative(dir, p);
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}

class Failure extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export class ModuleHostService {
  private current: AbortController | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly running = new Set<Running>();
  private swept = false;

  constructor(private readonly deps: HostDeps) {}

  modules(): Promise<InstalledModule[]> {
    return discoverModules(this.deps.modulesDir);
  }

  async filters(): Promise<Array<{ name: string; extensions: string[] }>> {
    return openFilters(await this.modules());
  }

  cancel(): void {
    this.current?.abort();
    this.current = null;
  }

  /** Synchronous stop for app exit. */
  dispose(): void {
    this.cancel();
    for (const r of this.running) r.killNow();
    this.running.clear();
    if (this.swept) {
      try {
        rmSync(this.deps.workRoot, { recursive: true, force: true });
      } catch {
        /* swept on next use */
      }
    }
  }

  /** A new conversion replaces one that is still running. */
  convert(file: string, rawOptions?: unknown): Promise<ReadFileResult> {
    this.cancel();
    const ac = new AbortController();
    this.current = ac;
    const job = this.queue.then(() => (ac.signal.aborted ? CANCELLED : this.run(file, rawOptions, ac.signal)));
    this.queue = job.catch(() => undefined);
    return job.catch(() => err("invalid", "This file could not be converted to PDF.")).finally(() => {
      if (this.current === ac) this.current = null;
    });
  }

  private async sweep(): Promise<void> {
    if (this.swept) return;
    this.swept = true;
    await mkdir(this.deps.workRoot, { recursive: true });
    for (const n of await readdir(this.deps.workRoot)) await rm(path.join(this.deps.workRoot, n), { recursive: true, force: true }).catch(() => undefined);
  }

  private async run(file: string, rawOptions: unknown, signal: AbortSignal): Promise<ReadFileResult> {
    const ext = extensionOf(file);
    const hit = findModule(await this.modules(), ext);
    if (!hit) {
      if (await hasIncompatibleModule(this.deps.modulesDir, ext)) return err("invalid", "The module for this file type does not match this version of Bjorstrup-PDF. Update the app or install the module again.");
      return err("invalid", missingModuleMessage(ext, this.deps.catalog, this.deps.installed));
    }
    const { mod, format } = hit;
    const m = mod.manifest;
    let mtimeMs: number;
    let sourceSize: number;
    try {
      const st = await stat(file);
      if (!st.isFile()) return err("invalid", "This is not a file.");
      if (m.maxInputBytes && st.size > m.maxInputBytes) return err("invalid", `This file is too large to open. The limit for ${m.name} is ${Math.round(m.maxInputBytes / 1048576)} MB.`);
      mtimeMs = st.mtimeMs;
      sourceSize = st.size;
    } catch (e) {
      return ioError(e);
    }
    await this.sweep();
    const workDir = await mkdtemp(path.join(this.deps.workRoot, "job-"));
    const options = resolveOptions(m, rawOptions);
    const sourceName = path.basename(file);
    try {
      const result = await this.execute(path.join(mod.dir, m.entry), {
        inputPath: file, fileName: sourceName, extension: ext, formatId: format.id, workDir, moduleDir: mod.dir,
        engineDir: mod.engineDir, options, locale: this.deps.locale,
      }, this.deps.timeoutOverrideMs ?? m.timeoutMs ?? 120_000, signal);
      if (!result || !inside(workDir, result.pdfPath)) throw new Failure("", "no output");
      const size = (await stat(result.pdfPath)).size;
      if (size > MAX_PDF_BYTES) return err("toolarge", "The converted document is too large.");
      const buf = await readFile(result.pdfPath);
      const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
      if (!looksLikePdf(bytes)) throw new Failure("", "output is not a PDF");
      if (signal.aborted) return CANCELLED;
      const notes = result.optionNotes ?? {};
      return {
        ok: true, path: file, name: pdfNameFor(sourceName), bytes, size: bytes.byteLength, mtimeMs, readOnly: true,
        converted: {
          sourcePath: file, sourceName, sourceSize, moduleName: m.name,
          optionsLabel: m.optionsLabel ?? (m.options?.length === 1 ? m.options[0]!.label : `${m.name} options`),
          options: (m.options ?? []).map((o) => ({ ...o, value: options[o.id]!, ...(typeof notes[o.id] === "string" ? { note: notes[o.id]!.slice(0, 200) } : {}) })),
          ...(typeof result.notice === "string" && result.notice ? { notice: result.notice.slice(0, 300) } : {}),
        },
      };
    } catch (e) {
      if (signal.aborted) return CANCELLED;
      const code = e instanceof Failure ? e.code : "";
      if (code === "timeout") return err("invalid", "Converting this file took too long and was stopped.");
      if (USER_CODES.has(code) && e instanceof Error && e.message) return err("invalid", e.message.slice(0, 300));
      if (["ENOENT", "EACCES", "EPERM", "EBUSY"].includes(code)) return ioError(e);
      console.error("Bjorstrup-PDF: conversion failed", e instanceof Error ? e.message : e);
      return err("invalid", "This file could not be converted to PDF.");
    } finally {
      await rm(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
    }
  }

  private execute(entry: string, request: ConvertRequest, timeoutMs: number, signal: AbortSignal): Promise<ConvertResult> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(this.deps.worker.script, { eval: this.deps.worker.eval, workerData: { entry, request }, resourceLimits: { maxOldGenerationSizeMb: 1024 } });
      const job = new AbortController();
      const procs = new Set<Running>();
      const inflight = new Set<Promise<unknown>>();
      let settled = false;
      const settle = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        job.abort();
        const kills = [...procs].map((p) => p.kill());
        // Wait for children and render windows so the work folder can be removed.
        void Promise.allSettled([worker.terminate(), ...kills, ...inflight]).then(fn);
      };
      const onAbort = (): void => settle(() => reject(new Failure("cancelled", "cancelled")));
      const timer = setTimeout(() => settle(() => reject(new Failure("timeout", "timeout"))), timeoutMs);
      if (signal.aborted) return onAbort();
      signal.addEventListener("abort", onAbort);

      const track = (r: Running): (() => void) => {
        procs.add(r);
        this.running.add(r);
        return () => {
          procs.delete(r);
          this.running.delete(r);
        };
      };
      const service = async (method: string, args: unknown[]): Promise<unknown> => {
        if (method === "run") {
          const [cmd, argv, o] = args as [string, string[], RunOptions | undefined];
          return runProcess(cmd, argv, o ?? {}, track);
        }
        if (method === "renderHtml") {
          const [html, pdf, o] = args as [string, string, HtmlRenderOptions | undefined];
          if (!inside(request.workDir, html) || !inside(request.workDir, pdf)) throw new Error("path outside work folder");
          return this.deps.renderHtml(html, pdf, o ?? {}, job.signal);
        }
        throw new Error("unknown service");
      };
      worker.on("message", (msg: { type: string; id: number; method: string; args: unknown[]; result: ConvertResult; code: string; message: string }) => {
        if (settled) return;
        if (msg.type === "call") {
          const p = service(msg.method, msg.args).then(
            (value) => { if (!settled) worker.postMessage({ id: msg.id, value }); },
            (e: unknown) => { if (!settled) worker.postMessage({ id: msg.id, error: e instanceof Error ? e.message : String(e) }); },
          );
          inflight.add(p);
          void p.finally(() => inflight.delete(p));
        } else if (msg.type === "done") settle(() => resolve(msg.result));
        else if (msg.type === "error") settle(() => reject(new Failure(msg.code, msg.message)));
      });
      worker.on("error", (e) => settle(() => reject(e)));
      worker.on("exit", () => settle(() => reject(new Failure("", "module stopped"))));
    });
  }
}

function ioError(e: unknown): ReadFileResult {
  const code = (e as { code?: string })?.code;
  if (code === "ENOENT" || code === "ENOTDIR") return err("notfound", "The file could not be found. It may have been moved or deleted.");
  if (code === "EACCES" || code === "EPERM") return err("permission", "You don't have permission to open this file.");
  if (code === "EBUSY") return err("locked", "The file is locked by another program.");
  return err("io", "The file could not be read.");
}
