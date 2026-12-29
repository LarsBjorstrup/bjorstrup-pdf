// v1.27 (D17, L-356): dokumenter, hvis indhold ikke kan redigeres, kan stadig annoteres og underskrives.
// Beskyttede, signerede og XFA-dokumenter gemmes kun som en ny fil.
import type { ProbeResult } from "./protocol";
import { evaluateEntry } from "./entryRules";

/** PDF permission bit 4 (value 8): modify contents. Bit 6 (value 32): add or modify annotations. */
const PERM_MODIFY = 8;
const PERM_ANNOTATE = 32;

export interface DocPolicy {
  signed: boolean;
  xfa: boolean;
  encrypted: boolean;
  /** A password was needed to open the document. */
  passwordRequired: boolean;
  /** The permissions forbid changing content. */
  restricted: boolean;
  /** The permissions forbid annotations. */
  annotRestricted: boolean;
  /** PDFium could not inspect the document. */
  unknown: boolean;
}

/** Cheap signals from pdf.js, without PDFium. */
export interface DocSignals {
  encrypted: boolean;
  passwordRequired: boolean;
  xfa: boolean;
  /** /SigFlags says signatures exist. */
  sigFlag: boolean;
  form: boolean;
  /** A raw /ByteRange was found in the file. */
  byteRange: boolean;
}

const EMPTY: DocPolicy = { signed: false, xfa: false, encrypted: false, passwordRequired: false, restricted: false, annotRestricted: false, unknown: false };

/** null = content editing is allowed (an ordinary PDF). */
export function classifyProbe(p: ProbeResult, passwordRequired: boolean): DocPolicy | null {
  if (evaluateEntry(p).allow) return null;
  const perm = p.userPerm >>> 0;
  const limited = p.encrypted && !p.ownerUnlocked;
  return {
    ...EMPTY,
    signed: p.signatures > 0,
    xfa: p.formType === 2 || p.formType === 3,
    encrypted: p.encrypted,
    passwordRequired: p.encrypted && passwordRequired,
    restricted: limited && (perm & PERM_MODIFY) === 0,
    annotRestricted: limited && (perm & PERM_ANNOTATE) === 0,
  };
}

/** Worth a full probe before saving from read mode? */
export function mayBeProtected(s: DocSignals): boolean {
  return s.encrypted || s.passwordRequired || s.xfa || s.sigFlag || s.form || s.byteRange;
}

/** Used when PDFium cannot inspect the document: any sign of protection counts. */
export function classifySignals(s: DocSignals): DocPolicy {
  return { ...EMPTY, unknown: true, signed: s.sigFlag || s.byteRange, xfa: s.xfa, encrypted: s.encrypted || s.passwordRequired, passwordRequired: s.passwordRequired };
}

export function unknownPolicy(passwordRequired: boolean): DocPolicy {
  return { ...EMPTY, unknown: true, encrypted: passwordRequired, passwordRequired };
}

/** Changes to this document may only be written to a new file. */
export function isCopyOnly(p: DocPolicy | null | undefined): p is DocPolicy {
  return !!p && (p.signed || p.xfa || p.encrypted);
}

function reasons(p: DocPolicy): string {
  const out: string[] = [];
  if (p.signed) out.push("This PDF is digitally signed.");
  if (p.xfa) out.push("This PDF is an XFA form.");
  if (p.restricted) out.push("The document's permissions do not allow editing its content.");
  else if (p.passwordRequired) out.push("This PDF is password-protected.");
  else if (p.encrypted) out.push("This PDF is protected.");
  if (out.length === 0) out.push("The content of this PDF can't be edited right now.");
  return out.join(" ");
}

export function entryNotice(p: DocPolicy): string {
  const can = "You can add annotations and a signature, but not edit the content.";
  return isCopyOnly(p) ? `${reasons(p)} ${can} Changes are saved as a new file.` : `${reasons(p)} ${can}`;
}

/** Measured on the exact bytes that will be written. */
export interface OutputFacts {
  /** The output differs from the opened file. */
  changed: boolean;
  /** The output starts with the unchanged bytes of the opened file. */
  incremental: boolean;
  passwordRequired: boolean;
  encrypted: boolean;
}

export function startsWith(out: Uint8Array, base: Uint8Array): boolean {
  if (out.length < base.length) return false;
  if (out === base) return true;
  let i = 0;
  if (out.byteOffset % 4 === 0 && base.byteOffset % 4 === 0) {
    const n = base.length >>> 2;
    const a = new Uint32Array(out.buffer, out.byteOffset, n);
    const b = new Uint32Array(base.buffer, base.byteOffset, n);
    for (let k = 0; k < n; k++) if (a[k] !== b[k]) return false;
    i = n * 4;
  }
  for (; i < base.length; i++) if (out[i] !== base[i]) return false;
  return true;
}

export function protectionText(p: DocPolicy, f: OutputFacts): string | null {
  if (!p.encrypted) return null;
  if (p.passwordRequired) {
    return f.passwordRequired ? "The written file is still password-protected with the same password." : "Note: the written file is not password-protected.";
  }
  return f.encrypted ? "The written file keeps the same protection and permissions as the original." : "Note: the written file is not protected.";
}

export const SIGNATURE_LOST = "The digital signature is not carried over as valid in the new file. PDF readers may show it as invalid or show that the file was changed after signing.";
export const SIGNATURE_GONE = "The digital signature is not carried over to the new file.";

/** Consequences shown before a new file is written. */
export function copyConsequences(p: DocPolicy, f: OutputFacts): string[] {
  const out: string[] = [];
  if (p.signed) out.push(f.incremental ? SIGNATURE_LOST : SIGNATURE_GONE);
  if (p.encrypted) {
    if (p.passwordRequired) {
      out.push(f.passwordRequired ? "The new file will still be password-protected with the same password." : "The new file will NOT be password-protected.");
    } else {
      out.push(f.encrypted ? "The new file will keep the same protection and permissions as the original." : "The new file will NOT be protected.");
    }
    if (p.annotRestricted && f.encrypted) out.push("The document's permissions do not allow annotations, so some PDF readers may not accept them.");
  }
  if (p.xfa) out.push("This is an XFA form. Your annotations are added to the page shown here, and readers that display XFA forms may not show them.");
  return out;
}

/** Message after writing, so the result stays visible. */
export function afterCopyText(p: DocPolicy, f: OutputFacts): string | null {
  const out: string[] = [];
  if (p.signed && f.changed) out.push("The digital signature is not valid for the changes in the written file.");
  const prot = protectionText(p, f);
  if (prot) out.push(prot);
  return out.length ? out.join(" ") : null;
}

export function copyName(name: string): string {
  return `${name.replace(/\.pdf$/i, "")} (annotated).pdf`;
}

const BR = Array.from("/ByteRange", (c) => c.charCodeAt(0));
/** Raw search for /ByteRange. Only a pre-check; the full probe decides. */
export function hasByteRangeName(b: Uint8Array): boolean {
  for (let i = b.indexOf(0x2f); i >= 0 && i + BR.length <= b.length; i = b.indexOf(0x2f, i + 1)) {
    if (b[i + 1] !== 0x42) continue;
    let k = 2;
    while (k < BR.length && b[i + k] === BR[k]) k++;
    if (k === BR.length) return true;
  }
  return false;
}
