// v1.23: pennens indstillinger (huskes lokalt, hver for sig for tegning og underskrift).
// Bevidst localStorage og ikke IndexedDB-prefs: loadPen er synkron, så Tegn og underskriftsdialogen
// starter med den rigtige pen i første frame og ikke skifter fra standardpennen bagefter.
// v1.25: hver ændring gemmes også i IndexedDB-prefs (samme lager som sidepanelets bredde), og ved start
// lægges prefs tilbage i localStorage (hydratePens), så pennen huskes, selv hvis localStorage er ryddet.
import type { PenStyle } from "./strokeGeometry";
import { getPref, setPref } from "../lib/db";

export interface PenSettings {
  color: string;
  /** Diameter: pt på siden (Tegn) eller feltenheder (underskrift). */
  size: number;
  style: PenStyle;
  antialias: boolean;
}

export type PenKind = "draw" | "sign";

export const PEN_COLOR_CHOICES = [
  { name: "Black", da: "Sort", value: "#1f1d1a" },
  { name: "Ink blue", da: "Blækblå", value: "#1f2f80" },
  { name: "Blue", da: "Blå", value: "#1565c0" },
  { name: "Red", da: "Rød", value: "#c0362c" },
  { name: "Green", da: "Grøn", value: "#2e7d32" },
  { name: "Orange", da: "Orange", value: "#e07b00" },
  { name: "Purple", da: "Lilla", value: "#6a3d9a" },
  { name: "Grey", da: "Grå", value: "#6b6b6b" },
] as const;

export const PEN_LIMITS: Readonly<Record<PenKind, { min: number; max: number; step: number; presets: readonly number[] }>> = {
  draw: { min: 1, max: 30, step: 0.5, presets: [1, 2, 4, 8, 16] },
  sign: { min: 2, max: 20, step: 0.5, presets: [2, 3.5, 6, 10] },
};

export const PEN_DEFAULTS: Readonly<Record<PenKind, PenSettings>> = {
  draw: { color: "#1f1d1a", size: 2, style: "flat", antialias: true },
  sign: { color: "#1f1d1a", size: 3.5, style: "flat", antialias: true },
};

const KEY: Readonly<Record<PenKind, string>> = { draw: "bj.pen.draw", sign: "bj.pen.sign" };
/** Et træk i størrelsesskyderen giver mange input-hændelser; de skrives samlet. */
const SAVE_DELAY_MS = 300;

/** Runder til skyderens trin og klamper til grænserne. */
function snapSize(n: number, kind: PenKind): number {
  const { min, max, step } = PEN_LIMITS[kind];
  const stepped = Math.round((min + Math.round((n - min) / step) * step) * 1000) / 1000;
  return Math.min(max, Math.max(min, stepped));
}

/** Gør vilkårlige (gemte) data til gyldige indstillinger. */
export function normalizePen(value: unknown, kind: PenKind): PenSettings {
  const o = (typeof value === "object" && value !== null ? value : {}) as Partial<Record<keyof PenSettings, unknown>>;
  const d = PEN_DEFAULTS[kind];
  return {
    color: typeof o.color === "string" && /^#[0-9a-f]{6}$/i.test(o.color) ? o.color.toLowerCase() : d.color,
    size: typeof o.size === "number" && Number.isFinite(o.size) ? snapSize(o.size, kind) : d.size,
    style: o.style === "taper" || o.style === "flat" ? o.style : d.style,
    antialias: typeof o.antialias === "boolean" ? o.antialias : d.antialias,
  };
}

const pending = new Map<PenKind, PenSettings>();
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function flushPen(): void {
  if (saveTimer !== undefined) clearTimeout(saveTimer);
  saveTimer = undefined;
  for (const [kind, pen] of pending) {
    const at = Date.now();
    void setPref(KEY[kind], { pen, at }).catch(() => undefined);
    try {
      globalThis.localStorage?.setItem(KEY[kind], JSON.stringify({ pen, at }));
    } catch {
      // Kun en bekvemmelighed; indstillingen gælder stadig i denne session.
    }
  }
  pending.clear();
}

// Sidste ændring går ikke tabt, når vinduet lukkes inden for forsinkelsen.
globalThis.addEventListener?.("pagehide", flushPen);

export function loadPen(kind: PenKind): PenSettings {
  const queued = pending.get(kind);
  if (queued) return { ...queued };
  try {
    return normalizePen(unwrap(JSON.parse(globalThis.localStorage?.getItem(KEY[kind]) ?? "null")).pen, kind);
  } catch {
    return { ...PEN_DEFAULTS[kind] };
  }
}

/** v1.25: gemt format er enten selve pennen (v1.23/v1.24) eller { pen, at }. */
function unwrap(value: unknown): { pen: unknown; at: number } {
  if (typeof value === "object" && value !== null && "pen" in value) {
    const o = value as { pen: unknown; at?: unknown };
    return { pen: o.pen, at: typeof o.at === "number" ? o.at : 0 };
  }
  return { pen: value, at: 0 };
}

export function savePen(kind: PenKind, pen: PenSettings): void {
  pending.set(kind, normalizePen(pen, kind));
  if (saveTimer === undefined) saveTimer = setTimeout(flushPen, SAVE_DELAY_MS);
}

/** v1.25: kaldes før første render. Den nyeste gemte pen (localStorage eller prefs) vinder; mangler localStorage, bruges prefs. */
export async function hydratePens(): Promise<void> {
  await Promise.all((["draw", "sign"] as const).map(async (kind) => {
    try {
      const storedRaw = await getPref<unknown>(KEY[kind], undefined);
      const localRaw = globalThis.localStorage?.getItem(KEY[kind]) ?? null;
      const stored = storedRaw === undefined || storedRaw === null ? null : unwrap(storedRaw);
      let local: { pen: unknown; at: number } | null = null;
      try {
        local = localRaw === null ? null : unwrap(JSON.parse(localRaw));
      } catch {
        local = null;
      }
      if (!stored && !local) return;
      let pick = stored ?? local!;
      if (stored && local) pick = local.at >= stored.at ? local : stored;
      const pen = normalizePen(pick.pen, kind);
      const wrapped = JSON.stringify({ pen, at: pick.at });
      globalThis.localStorage?.setItem(KEY[kind], wrapped);
      if (!stored || stored.pen !== pick.pen || stored.at !== pick.at) await setPref(KEY[kind], { pen, at: pick.at });
    } catch {
      // Kun en bekvemmelighed.
    }
  }));
}
