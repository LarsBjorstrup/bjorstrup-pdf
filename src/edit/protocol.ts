// Shared contract between the edit worker (PDFium) and the renderer-side client/controller.

export type ObjType = "text" | "path" | "image" | "shading" | "form" | "unknown";
export type Bounds = [number, number, number, number]; // left, bottom, right, top in PDF user space (points)

export interface ObjInfo {
  id: string;
  page: number; // 0-based
  z: number; // index in page object list, higher = on top
  type: ObjType;
  bounds: Bounds;
  editable: boolean; // false for shading/unknown
}

export interface ProbeResult {
  pages: number;
  signatures: number;
  encrypted: boolean;
  secRev: number;
  userPerm: number; // unsigned 32-bit
  ownerUnlocked: boolean;
  tagged: boolean;
  formType: number;
}

export type Tx = { op: "translate"; id: string; dx: number; dy: number };

export interface ApplyResult {
  changed: ObjInfo[];
}

export type StepStatus = "ok" | "failed" | "skipped";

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
