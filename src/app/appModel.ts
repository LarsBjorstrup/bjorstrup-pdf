import type { RecentEntry } from "../lib/db";
import { sanitizeScale } from "../lib/session";
import type { CloseReason, ThemePreference } from "../shared/api";
import type { ConvertedInfo } from "../shared/formats";
import type { EditorState, PasswordReason, ViewState } from "../viewer/viewerTypes";

export type View = "library" | "loading" | "document" | "error";
export type InitialView = Partial<ViewState>;
export interface FileMeta {
  path: string | null;
  name: string;
  size: number;
  readOnly: boolean;
  mtimeMs?: number;
  converted?: ConvertedInfo;
}
/** Where the document came from: the PDF itself, or the original of a converted file. */
export const originOf = (m: FileMeta): string | null => m.path ?? m.converted?.sourcePath ?? null;
export type Pending = { kind: CloseReason; id: number } | { kind: "action"; run: () => void };
export interface PasswordPrompt { reason: PasswordReason; name: string; checking: boolean; attempt: number }
export type OverwriteChoice = "overwrite" | "saveAs" | "cancel";
export type DialogName = null | "info" | "shortcuts" | "about" | "font" | "conversion";

export const THEME_ORDER: ThemePreference[] = ["light", "dark", "system"];
export const EMPTY_EDITOR: EditorState = { dirty: false, canUndo: false, canRedo: false, hasSelection: false, tool: "select" };

/** v1.06 (Lars, punkt 3): en genåbnet fil starter altid på side 1; zoom, drejning og sidevisning huskes. */
export function viewFromEntry(e: RecentEntry): InitialView {
  return { page: 1, scale: sanitizeScale(e.scale), rotation: e.rotation, spread: e.spread };
}

/** Alle åbninger går hertil: side 1 og øverst, uanset hvad der er gemt. */
export function fromFirstPage(v: InitialView | null): InitialView | undefined {
  return v ? { ...v, page: 1, scrollTop: 0, scrollLeft: 0 } : undefined;
}

export function isPdfFile(f: File): boolean {
  return f.type === "application/pdf" || /\.pdf$/i.test(f.name);
}

export const delay = (ms: number): Promise<void> => new Promise((r) => window.setTimeout(r, ms));
