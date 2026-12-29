// Discovery and validation of installed format modules. Pure Node, no Electron.
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { ModuleFormat, ModuleManifest, ModuleOption } from "../../modules/contract";
import { isAbsolutePathFor, MAX_PATH_LENGTH } from "../validate";

export const MODULES_DIR = "format-modules";
export const ENGINES_DIR = "_engines";
const ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const EXT = /^[a-z0-9]{1,12}$/;

export interface InstalledModule { manifest: ModuleManifest; dir: string; engineDir: string | null }
export interface CatalogEntry { id: string; name: string; extensions: string[] }

const rec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 120): v is string => typeof v === "string" && v.length > 0 && v.length <= max;
const num = (v: unknown, min: number, max: number, dflt: number): number => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : dflt);

export function extensionOf(p: string): string {
  const m = /\.([a-z0-9]{1,12})$/i.exec(p);
  return m ? m[1]!.toLowerCase() : "";
}

/** Absolute path to a non-PDF file with an extension. Whether a module handles it is decided later. */
export function validateModulePath(value: unknown, platform: string = process.platform): string | null {
  if (typeof value !== "string" || !value || value.length > MAX_PATH_LENGTH) return null;
  for (let i = 0; i < value.length; i++) if (value.charCodeAt(i) < 0x20) return null;
  const ext = extensionOf(value);
  if (!ext || ext === "pdf" || !isAbsolutePathFor(value, platform)) return null;
  return (platform === "win32" ? path.win32 : path.posix).normalize(value);
}

function parseOption(v: unknown): ModuleOption | null {
  if (!rec(v) || !str(v.id, 40) || !ID.test(v.id) || !str(v.label) || !Array.isArray(v.choices) || !v.choices.length || v.choices.length > 200) return null;
  const choices: ModuleOption["choices"] = [];
  for (const c of v.choices) {
    if (!rec(c) || !str(c.value, 60) || !str(c.label)) return null;
    choices.push({ value: c.value, label: c.label });
  }
  if (!choices.some((c) => c.value === v.default)) return null;
  return { id: v.id, label: v.label, default: v.default as string, choices };
}

export function parseManifest(v: unknown): ModuleManifest | null {
  if (!rec(v) || v.apiVersion !== 1 || !str(v.id, 40) || !ID.test(v.id) || !str(v.name) || !str(v.version, 40)) return null;
  if (!str(v.entry) || !/^[a-z0-9_-]+\.cjs$/i.test(v.entry)) return null;
  if (v.engine !== undefined && !(str(v.engine, 40) && ID.test(v.engine))) return null;
  if (!Array.isArray(v.formats) || v.formats.length > 500) return null;
  const formats: ModuleFormat[] = [];
  for (const f of v.formats) {
    if (!rec(f) || !str(f.id, 40) || !ID.test(f.id) || !str(f.label) || !Array.isArray(f.extensions) || !f.extensions.length) return null;
    if (!f.extensions.every((e) => typeof e === "string" && EXT.test(e) && e !== "pdf")) return null;
    formats.push({ id: f.id, label: f.label, extensions: [...(f.extensions as string[])] });
  }
  const options: ModuleOption[] = [];
  if (v.options !== undefined) {
    if (!Array.isArray(v.options) || v.options.length > 20) return null;
    for (const o of v.options) {
      const parsed = parseOption(o);
      if (!parsed) return null;
      options.push(parsed);
    }
  }
  return {
    apiVersion: 1, id: v.id, name: v.name, version: v.version, entry: v.entry, formats, options,
    ...(typeof v.engine === "string" ? { engine: v.engine } : {}),
    ...(str(v.optionsLabel, 60) ? { optionsLabel: v.optionsLabel } : {}),
    timeoutMs: num(v.timeoutMs, 1000, 600_000, 120_000),
    ...(v.maxInputBytes !== undefined ? { maxInputBytes: num(v.maxInputBytes, 1, 2 ** 31 - 1, 2 ** 31 - 1) } : {}),
  };
}

const isDir = (p: string): Promise<boolean> => stat(p).then((s) => s.isDirectory(), () => false);

/** Reads every valid manifest. Invalid, incomplete or incompatible modules are skipped. */
export async function discoverModules(root: string): Promise<InstalledModule[]> {
  // Never resolve modules relative to the working directory.
  if (!path.isAbsolute(root)) return [];
  let names: string[];
  try {
    names = (await readdir(root)).filter((n) => ID.test(n)).sort();
  } catch {
    return [];
  }
  const found = await Promise.all(names.map(async (n): Promise<InstalledModule | null> => {
    const dir = path.join(root, n);
    try {
      const file = path.join(dir, "module.json");
      if ((await stat(file)).size > 256 * 1024) return null;
      const manifest = parseManifest(JSON.parse(await readFile(file, "utf8")));
      if (!manifest || manifest.id !== n) return null;
      if (!(await stat(path.join(dir, manifest.entry))).isFile()) return null;
      const engineDir = manifest.engine ? path.join(root, ENGINES_DIR, manifest.engine) : null;
      if (engineDir && !(await isDir(engineDir))) return null;
      return { manifest, dir, engineDir };
    } catch {
      return null;
    }
  }));
  return found.filter((m): m is InstalledModule => m !== null);
}

/** True when a module for this extension is present but was made for another version of the app. */
export async function hasIncompatibleModule(root: string, ext: string): Promise<boolean> {
  if (!path.isAbsolute(root)) return false;
  const names = await readdir(root).catch(() => [] as string[]);
  for (const n of names.filter((x) => ID.test(x))) {
    try {
      const file = path.join(root, n, "module.json");
      if ((await stat(file)).size > 256 * 1024) continue;
      const v: unknown = JSON.parse(await readFile(file, "utf8"));
      if (rec(v) && v.apiVersion !== 1 && Array.isArray(v.formats) && v.formats.some((f) => rec(f) && Array.isArray(f.extensions) && f.extensions.includes(ext))) return true;
    } catch {
      /* unreadable */
    }
  }
  return false;
}

export function findModule(mods: InstalledModule[], ext: string): { mod: InstalledModule; format: ModuleFormat } | null {
  for (const mod of mods) {
    const format = mod.manifest.formats.find((f) => f.extensions.includes(ext));
    if (format) return { mod, format };
  }
  return null;
}

/** Keeps only declared options with declared values. */
export function resolveOptions(manifest: ModuleManifest, raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const o of manifest.options ?? []) {
    const v = rec(raw) && Object.hasOwn(raw, o.id) ? raw[o.id] : undefined;
    out[o.id] = typeof v === "string" && o.choices.some((c) => c.value === v) ? v : o.default;
  }
  return out;
}

export function openFilters(mods: InstalledModule[]): Array<{ name: string; extensions: string[] }> {
  const pdf = { name: "PDF documents", extensions: ["pdf"] };
  const extra = mods.flatMap((m) => m.manifest.formats.map((f) => ({ name: f.label, extensions: f.extensions })));
  if (!extra.length) return [pdf];
  return [{ name: "All supported files", extensions: [...new Set(["pdf", ...extra.flatMap((f) => f.extensions)])] }, pdf, ...extra];
}

export function missingModuleMessage(ext: string, catalog: CatalogEntry[], installed: boolean): string {
  const known = catalog.find((c) => c.extensions.includes(ext));
  if (!known) return `Files of type .${ext} cannot be opened.`;
  return installed
    ? `The ${known.name} module is not installed. Run the Bjorstrup-PDF setup again and select ${known.name}.`
    : `The ${known.name} module is not available. Install Bjorstrup-PDF with its setup program and select ${known.name}, or place a “${MODULES_DIR}” folder with the module next to the program.`;
}
