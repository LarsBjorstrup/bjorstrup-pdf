import type { ToolName } from "../shared/api";

export type EditorTool = Exclude<ToolName, "signature">;
export type PasswordReason = "need" | "incorrect";
export type ScaleValue = number | string;
export type FindPhase = "idle" | "pending" | "found" | "notfound" | "wrapped";

export interface ViewState {
  page: number;
  scale: ScaleValue;
  rotation: number;
  spread: boolean;
  scrollTop: number;
  scrollLeft: number;
}

export interface EditorState {
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  hasSelection: boolean;
  tool: EditorTool;
}
