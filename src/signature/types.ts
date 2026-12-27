import type { ViewerController } from "../viewer/ViewerController";

/** Everything the signature feature (part C) needs from the host application. */
export interface SignatureHost {
  viewer: ViewerController;
  isTest: boolean;
  notify(msg: string, kind?: "info" | "error" | "success"): void;
  /** v1.25: en underskrift er lige lagt på siden (godkendt). */
  onPlaced?(pageIndex: number, signaturesBefore: number): void;
  /** v1.25: antal underskrifter på siden før en ny lægges på. */
  signaturesOn?(pageIndex: number): number;
}

export interface SignatureFlowProps {
  host: SignatureHost;
  open: boolean;
  /** v1.25: placed er sand, når lukningen følger en godkendt placering. */
  onClose(placed?: boolean): void;
}

/**
 * Filled in by the signature flow while it is mounted (BJPDF_TEST runs only).
 * Missing methods make the corresponding test hook report "not ready".
 */
export interface SignatureTestRegistry {
  startSignatureFromTestImage?: (dataUrl: string) => Promise<void>;
  approveSignature?: () => Promise<boolean>;
  cancelSignature?: () => void;
  /** Number of live camera tracks. */
  cameraActive?: () => number;
  /** Approved placements in this session (pageIndex + PDF-rect before deserialize). */
  approvedSignatures?: { pageIndex: number; rect: number[] }[];
}

export const signatureTestRegistry: SignatureTestRegistry = {};
