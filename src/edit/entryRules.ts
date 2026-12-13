import type { ProbeResult } from "./protocol";

export interface EntryVerdict {
  allow: boolean;
  message?: string;
  notice?: string;
}

/** PDF permission bit 4 (value 8): modify the document contents. */
const PERM_MODIFY = 8;

export function evaluateEntry(p: ProbeResult): EntryVerdict {
  if (p.signatures > 0) {
    return { allow: false, message: "This PDF is digitally signed. Editing signed PDFs is not available in this version." };
  }
  if (p.formType === 2 || p.formType === 3) {
    return { allow: false, message: "XFA forms are read-only and can't be edited." };
  }
  if (p.encrypted && ((p.userPerm >>> 0) & PERM_MODIFY) === 0 && !p.ownerUnlocked) {
    return { allow: false, message: "The document's permissions do not allow editing." };
  }
  if (p.encrypted) {
    return { allow: false, message: "Editing password-protected PDFs is not available in this version." };
  }
  if (p.tagged) {
    return { allow: true, notice: "This is a tagged (accessible) PDF. Edits may affect how screen readers read it." };
  }
  return { allow: true };
}
