// Lazy entry point used by main.ts. Nothing touches the disk until a non-PDF file or the open dialog needs it.
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import type { Edition, ReadFileResult } from "../../src/shared/api";
import catalog from "../../modules/catalog.json";
import { findPdfInArgv, isAbsolutePathFor, validatePdfPath } from "../validate";
import { ModuleHostService } from "./host";
import { extensionOf, MODULES_DIR, validateModulePath } from "./registry";
import { renderHtml } from "./render";

declare const __BJPDF_MODULE_WORKER__: string;

export interface ModulesContext {
  edition: Edition;
  /** Folder of the installed app, or of the portable exe. */
  appDir: string | null;
  hasUninstaller(): boolean;
  userData: string;
  locale(): string;
  /** Only passed when test hooks are allowed. */
  testEnv?: Record<string, string | undefined>;
}

export class Modules {
  private host: ModuleHostService | null = null;
  constructor(private readonly ctx: ModulesContext) {}

  private service(): ModuleHostService {
    if (this.host) return this.host;
    const { ctx } = this;
    const override = ctx.testEnv?.BJPDF_TEST_MODULES_DIR;
    const timeout = Number(ctx.testEnv?.BJPDF_TEST_CONVERT_TIMEOUT_MS);
    this.host = new ModuleHostService({
      modulesDir: override || path.join(ctx.appDir ?? "", ctx.edition === "development" ? "dist-modules" : MODULES_DIR),
      workRoot: path.join(ctx.userData, "conversion"),
      catalog,
      installed: ctx.hasUninstaller(),
      locale: ctx.locale(),
      worker: { script: __BJPDF_MODULE_WORKER__, eval: true },
      renderHtml,
      ...(timeout > 0 ? { timeoutOverrideMs: timeout } : {}),
    });
    return this.host;
  }

  /** PDF paths pass unchanged; other paths are accepted for conversion. */
  validate(raw: unknown): string | null {
    return validatePdfPath(raw) ?? validateModulePath(raw);
  }

  /** Startup and second instance: a PDF wins; otherwise another file, which the host converts or explains. */
  findInArgv(args: readonly string[], cwd: string): string | null {
    const pdf = findPdfInArgv(args, cwd, existsSync);
    if (pdf) return pdf;
    for (const arg of args) {
      if (!arg || arg.startsWith("-")) continue;
      const ext = extensionOf(arg);
      if (!ext) continue;
      const known = catalog.some((c) => c.extensions.includes(ext));
      // In development the first argument is the app itself; accept only known formats there.
      if (!known && (this.ctx.edition === "development" || !isAbsolutePathFor(arg, process.platform))) continue;
      const valid = validateModulePath(isAbsolutePathFor(arg, process.platform) ? arg : path.resolve(cwd, arg));
      if (valid && existsSync(valid) && (known || statSync(valid, { throwIfNoEntry: false })?.isFile())) return valid;
    }
    return null;
  }

  async dialogOptions(): Promise<{ title: string; filters: Array<{ name: string; extensions: string[] }> }> {
    const filters = await this.service().filters();
    return { title: filters.length > 1 ? "Open file" : "Open PDF", filters };
  }

  /** Converts a non-PDF file. Opening a PDF stops any conversion in progress and returns null. */
  open(raw: unknown, options: unknown): Promise<ReadFileResult> | null {
    const file = validateModulePath(raw);
    if (file) return this.service().convert(file, options);
    this.host?.cancel();
    return null;
  }

  cancel(): void {
    this.host?.cancel();
  }

  dispose(): void {
    this.host?.dispose();
  }
}
