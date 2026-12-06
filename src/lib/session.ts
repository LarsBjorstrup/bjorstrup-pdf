// Pure startup/session precedence logic (unit-tested).

export type ScaleValue = number | "page-width" | "page-fit" | "auto";
export type Rotation = 0 | 90 | 180 | 270;

export interface ViewState {
  page: number;
  scale: ScaleValue;
  rotation: Rotation;
  scrollTop: number;
  scrollLeft: number;
}

/** IndexedDB "session"/"last". */
export interface SessionState extends ViewState {
  path: string | null;
  sidebarOpen: boolean;
  spread: boolean;
  documentOpen: boolean;
}

export interface RecentViewEntry {
  path: string;
  page: number;
  scale: ScaleValue;
  rotation: number;
}

export interface StartupInput {
  launchFile: string | null;
  session: SessionState | null;
  recent?: readonly RecentViewEntry[];
}

export type ViewSource = "session" | "recent" | "none";

export type StartupDecision =
  | { kind: "library" }
  | { kind: "open"; path: string; source: "launch" | "session"; view: ViewState | null; viewSource: ViewSource };

const PRESETS: readonly string[] = ["page-width", "page-fit", "auto"];

function isPreset(value: unknown): value is "page-width" | "page-fit" | "auto" {
  return typeof value === "string" && PRESETS.includes(value);
}

function isWindowsPath(value: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(value) || /^\\\\/.test(value);
}

/** Path equality; Windows paths compare case-insensitively with either slash. */
export function samePath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  if (isWindowsPath(a) && isWindowsPath(b)) {
    const norm = (s: string): string => s.replace(/\//g, "\\").toLowerCase();
    return norm(a) === norm(b);
  }
  return a === b;
}

export function sanitizeRotation(value: unknown): Rotation {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  const r = (((Math.round(value / 90) * 90) % 360) + 360) % 360;
  return r === 90 || r === 180 || r === 270 ? r : 0;
}

export function sanitizeScale(value: unknown): ScaleValue {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return Math.min(Math.max(value, 0.1), 10);
  if (isPreset(value)) return value;
  return "page-width";
}

function positiveInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.floor(value) : 1;
}

function nonNegative(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

/** Turns whatever was stored into a valid session, or null when nothing usable is there. */
export function sanitizeSession(raw: unknown): SessionState | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const path = typeof r.path === "string" && r.path.length > 0 ? r.path : null;
  return {
    path,
    page: positiveInt(r.page),
    scale: sanitizeScale(r.scale),
    rotation: sanitizeRotation(r.rotation),
    scrollTop: nonNegative(r.scrollTop),
    scrollLeft: nonNegative(r.scrollLeft),
    sidebarOpen: r.sidebarOpen !== false,
    spread: r.spread === true,
    documentOpen: r.documentOpen === true && path !== null,
  };
}

export function viewOf(session: SessionState): ViewState {
  const { page, scale, rotation, scrollTop, scrollLeft } = session;
  return { page, scale, rotation, scrollTop, scrollLeft };
}

export function viewFromRecent(entry: RecentViewEntry): ViewState {
  return {
    page: positiveInt(entry.page),
    scale: sanitizeScale(entry.scale),
    rotation: sanitizeRotation(entry.rotation),
    scrollTop: 0,
    scrollLeft: 0,
  };
}

/** Session to store when the user returns to the library: never reopen automatically. */
export function sessionForLibrary(session: SessionState): SessionState {
  return { ...session, documentOpen: false };
}

export function decideStartup(input: StartupInput): StartupDecision {
  const { launchFile, session } = input;
  if (launchFile) {
    if (session && samePath(session.path, launchFile)) {
      return { kind: "open", path: launchFile, source: "launch", view: viewOf(session), viewSource: "session" };
    }
    const entry = input.recent?.find((e) => samePath(e.path, launchFile));
    return entry
      ? { kind: "open", path: launchFile, source: "launch", view: viewFromRecent(entry), viewSource: "recent" }
      : { kind: "open", path: launchFile, source: "launch", view: null, viewSource: "none" };
  }
  if (session && session.documentOpen && session.path) {
    return { kind: "open", path: session.path, source: "session", view: viewOf(session), viewSource: "session" };
  }
  return { kind: "library" };
}
