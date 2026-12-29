// Shared contract between the edit worker (PDFium) and the renderer-side client/controller.

export type ObjType = "text" | "path" | "image" | "shading" | "form" | "unknown";
export type Bounds = [number, number, number, number]; // left, bottom, right, top in PDF user space (points)
/** Affine PDF matrix `a b c d e f`: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export type Matrix6 = [number, number, number, number, number, number];

export interface ObjInfo {
  /** v1.15: `p<page>-s<serial>`, follows the object for the whole session, independent of z. */
  id: string;
  page: number; // 0-based
  z: number; // index in page object list, higher = on top
  type: ObjType;
  bounds: Bounds;
  editable: boolean; // false for shading/unknown
  matrix?: Matrix6;
  /** Text objects only. */
  text?: string;
  fontSize?: number; // size from Tf; the matrix scales it further
  fontName?: string; // base font name as stored in the PDF (may carry a subset prefix)
  invisible?: boolean; // render mode 3, e.g. the OCR layer of a scanned page (RED-022)
}

/** v1.19: det tekstafsnit, et tekstobjekt hører til. */
export interface BlockInfo {
  /** Afsnittets tekst; "\n" er faste linjeskift. */
  text: string;
  /** Venstre, bund, ombrydningskant, top (PDF-punkter). */
  box: Bounds;
  baseline: number;
  leading: number;
  size: number;
  fontName: string;
  color: [number, number, number];
  align: "left" | "justify" | "center" | "right";
  firstIndent: number;
  /** Nuværende linjer med bredde i punkter (til kalibrering af redigeringsfeltet). */
  lines: { text: string; width: number }[];
}

export interface ProbeResult {
  pages: number;
  /**
   * D16: antal signaturfelter der faktisk bærer en signatur (Contents, ByteRange, SubFilter,
   * Time, Reason eller DocMDP). Tomme felter tæller ikke. Ved tvivl tælles feltet (fejler lukket).
   * Negativ værdi = fejl fra PDFium.
   */
  signatures: number;
  encrypted: boolean;
  secRev: number;
  userPerm: number; // unsigned 32-bit
  ownerUnlocked: boolean;
  tagged: boolean;
  formType: number;
}

/**
 * Undo/redo without loss: `remove` -> `restore(detachToken)`; `editText`/`replaceImage` -> `swap(id, detachToken)`,
 * which hands back a new token for the object it took off the page. Tokens no longer reachable from the history
 * must be released with `discardDetached`.
 */
export type Tx =
  | { op: "translate"; id: string; dx: number; dy: number }
  | { op: "scale"; id: string; sx: number; sy: number; anchorX: number; anchorY: number }
  /** Concatenates `matrix` onto the object and its clip path. */
  | { op: "transform"; id: string; matrix: Matrix6 }
  /** Sets the object matrix exactly; `clipTransform` is applied to the clip path (if the object has one). */
  | { op: "setMatrix"; id: string; matrix: Matrix6; clipTransform?: Matrix6 }
  | { op: "remove"; id: string }
  | { op: "restore"; detachToken: string }
  | { op: "editText"; id: string; text: string }
  | { op: "swap"; id: string; detachToken: string }
  /** v1.19: ret hele afsnittet, ombryd og skub efterfølgende indhold. */
  | { op: "editParagraph"; id: string; text: string }
  /** v1.19: fortryd/gentag et helt afsnitstrin i ét. */
  | { op: "toggleBlock"; detachToken: string }
  | { op: "replaceImage"; id: string; width: number; height: number; rgba: Uint8Array }
  | { op: "addText"; page: number; x: number; y: number; text: string; fontSize: number; color: [number, number, number, number] }
  | { op: "addImage"; page: number; width: number; height: number; rgba: Uint8Array; x: number; y: number; drawWidth: number; drawHeight: number };

export interface ApplyResult {
  changed: ObjInfo[];
  beforeMatrix?: Matrix6;
  afterMatrix?: Matrix6;
  removedId?: string;
  detachToken?: string;
  page?: number;
  z?: number;
  usedFallbackFont?: boolean;
}

export interface MatrixResult extends ApplyResult {
  beforeMatrix: Matrix6;
  afterMatrix: Matrix6;
}

/** `changed` lists the objects above the removed one (their z dropped by one). */
export interface RemoveResult extends ApplyResult {
  removedId: string;
  detachToken: string;
  page: number;
  z: number;
}

export interface DetachResult extends ApplyResult {
  detachToken: string;
}

export interface EditTextResult extends DetachResult {
  /** True when the original font has no close standard 14 counterpart. */
  usedFallbackFont: boolean;
}

export interface BlockResult extends DetachResult {
  /** `changed` er hele sidens objektliste. */
  page: number;
  /** Objektet, der bør være markeret bagefter. */
  selectId: string | null;
  usedFallbackFont: boolean;
  /** Understregning/gennemstregning blev ikke flyttet med. */
  decorKept?: boolean;
  mixedFont?: boolean;
}

export type TxResult<T extends Tx> = T extends { op: "editParagraph" | "toggleBlock" }
  ? BlockResult
  : T extends { op: "scale" | "transform" | "setMatrix" }
  ? MatrixResult
  : T extends { op: "remove" }
    ? RemoveResult
    : T extends { op: "editText" }
      ? EditTextResult
      : T extends { op: "swap" | "replaceImage" }
        ? DetachResult
        : ApplyResult;

/** v1.18: extracted payload of an existing image or text object for cross-page move and clipboard copy/cut/paste. */
export type ExtractedObject =
  | {
      type: "image";
      width: number;
      height: number;
      rgba: Uint8Array;
      bounds: Bounds;
      matrix: Matrix6;
    }
  | {
      type: "text";
      text: string;
      fontSize: number;
      fontName?: string;
      color: [number, number, number, number];
      bounds: Bounds;
      matrix: Matrix6;
    };

export type StepStatus = "ok" | "failed" | "skipped";

/** `m` followed by `t` (same convention as PDFium's CFX_Matrix::Concat). */
export function concatMatrix(m: Matrix6, t: Matrix6): Matrix6 {
  const [a, b, c, d, e, f] = m;
  const [ta, tb, tc, td, te, tf] = t;
  return [a * ta + b * tc, a * tb + b * td, c * ta + d * tc, c * tb + d * td, e * ta + f * tc + te, e * tb + f * td + tf];
}

/** Null when `m` is not finite or (nearly) singular. */
export function invertMatrix(m: Matrix6): Matrix6 | null {
  if (!m.every((v) => Number.isFinite(v))) return null;
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

/**
 * Codes besides "internal": "password" | "format" | "security" (loading), "invisible" | "invalid_text" (editText),
 * "wrong_type" (the operation does not fit the object), "invalid_transform", "invalid_image",
 * "timeout" | "crashed" | "disposed" (client side).
 */
export class EditWorkerError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "EditWorkerError";
    this.code = code;
  }
}

// Wire format between EditClient and editWorker.
export interface WorkerRequest {
  seq: number;
  method: string;
  args: unknown[];
}

export type WorkerReply =
  | { seq: number; ok: true; result: unknown }
  | { seq: number; ok: false; code: string; message: string };
