// The fixed contract between Bjorstrup-PDF and its optional format modules (API version 1).
// Types only: modules are compiled separately and never import app code.

export const MODULE_API_VERSION = 1;

export interface ModuleFormat {
  /** Stable id, unique within the module, e.g. "word". */
  id: string;
  /** Shown in the file dialog, e.g. "Word documents". */
  label: string;
  /** Lower case, without dot. */
  extensions: string[];
}

export interface ModuleOptionChoice { value: string; label: string }

/** A choice the user may change after opening (e.g. text encoding). Changing it converts the file again. */
export interface ModuleOption {
  id: string;
  label: string;
  default: string;
  choices: ModuleOptionChoice[];
}

/** Reserved for later online sources (e.g. Google Docs). Version 1 of the host only opens local files. */
export interface ModuleSource { id: string; label: string; requiresSignIn?: boolean }

/** Contents of <modules>/<id>/module.json. */
export interface ModuleManifest {
  apiVersion: 1;
  id: string;
  name: string;
  version: string;
  /** CommonJS file inside the module folder. */
  entry: string;
  formats: ModuleFormat[];
  options?: ModuleOption[];
  /** Menu and dialog title for the options. */
  optionsLabel?: string;
  sources?: ModuleSource[];
  /** Shared engine under <modules>/_engines/<engine>, e.g. "libreoffice". */
  engine?: string;
  timeoutMs?: number;
  maxInputBytes?: number;
}

export interface ConvertRequest {
  /** Absolute path of the original. Read only; never write here. */
  inputPath: string;
  fileName: string;
  /** Lower case extension without dot. */
  extension: string;
  formatId: string;
  /** Empty private folder, removed by the host afterwards. */
  workDir: string;
  /** The module's own folder. */
  moduleDir: string;
  /** Folder of the shared engine, when the manifest names one. */
  engineDir: string | null;
  /** Validated values for every declared option. */
  options: Record<string, string>;
  /** BCP 47 locale of the user, e.g. "da-DK". */
  locale: string;
}

export interface ConvertResult {
  /** PDF inside workDir. */
  pdfPath: string;
  /** Short text per option id describing what was used, e.g. "Detected: UTF-8". */
  optionNotes?: Record<string, string>;
  /** Optional short message for the user, e.g. that a very large file was shortened. */
  notice?: string;
}

export type ConvertErrorCode = "corrupt" | "protected" | "unsupported" | "toolarge" | "empty" | "engine" | "failed";

export interface ProcessResult { exitCode: number | null; output: string }

export interface HtmlRenderOptions {
  pageSize?: "A4" | "Letter";
  landscape?: boolean;
  /** Margins in inches. */
  margin?: number;
  /** Show "n / total" in the footer. */
  pageNumbers?: boolean;
}

/** Services the host provides. Everything started through them is stopped when the conversion ends. */
export interface ModuleHost {
  /** Runs a program without a shell. The whole process tree is killed on timeout or cancel. */
  run(command: string, args: string[], opts?: { env?: Record<string, string>; dropEnv?: string[]; cwd?: string }): Promise<ProcessResult>;
  /** Renders an HTML file from workDir to PDF. Scripts and network access are blocked. */
  renderHtml(htmlPath: string, pdfPath: string, opts?: HtmlRenderOptions): Promise<void>;
}

/** What module.cjs exports. To fail, throw an Error with a "code" property (ConvertErrorCode) and a user-facing message. */
export interface FormatModule {
  convert(request: ConvertRequest, host: ModuleHost): Promise<ConvertResult>;
}
