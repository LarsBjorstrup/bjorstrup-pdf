import { blockInfo, blockOfKey, build, extractModel, type PageAccess } from "./paragraph";
import { fixTrailerSize } from "./xrefSize";
import { hasRawByteRange, scanSignatures } from "./signatureScan";
import type { BlockInfo, BlockResult } from "../protocol";
import {
  EditWorkerError,
  concatMatrix,
  invertMatrix,
  type ApplyResult,
  type Bounds,
  type DetachResult,
  type EditTextResult,
  type ExtractedObject,
  type Matrix6,
  type MatrixResult,
  type ObjInfo,
  type ObjType,
  type ProbeResult,
  type RemoveResult,
  type Tx,
} from "../protocol";

/** Subset of the @embedpdf/pdfium wrapped module used by the editor. */
export interface PdfiumModule {
  pdfium: {
    HEAPU8?: Uint8Array;
    wasmMemory?: WebAssembly.Memory;
    wasmExports: { malloc(size: number): number; free(ptr: number): void; memory?: WebAssembly.Memory };
  };
  PDFiumExt_Init(): void;
  FPDF_GetLastError(): number;
  FPDF_LoadMemDocument(ptr: number, size: number, password: string): number;
  FPDF_CloseDocument(doc: number): void;
  FPDF_GetPageCount(doc: number): number;
  FPDF_GetSignatureCount(doc: number): number;
  // D16: valgfri. Mangler én, tælles alle signaturfelter som signerede (fejler lukket).
  FPDF_GetSignatureObject?(doc: number, index: number): number;
  FPDFSignatureObj_GetContents?(sig: number, buf: number, len: number): number;
  FPDFSignatureObj_GetByteRange?(sig: number, buf: number, len: number): number;
  FPDFSignatureObj_GetSubFilter?(sig: number, buf: number, len: number): number;
  FPDFSignatureObj_GetTime?(sig: number, buf: number, len: number): number;
  FPDFSignatureObj_GetReason?(sig: number, buf: number, len: number): number;
  FPDFSignatureObj_GetDocMDPPermission?(sig: number): number;
  EPDF_IsEncrypted(doc: number): number | boolean;
  FPDF_GetSecurityHandlerRevision(doc: number): number;
  FPDF_GetDocUserPermissions(doc: number): number;
  EPDF_IsOwnerUnlocked(doc: number): number | boolean;
  FPDFCatalog_IsTagged(doc: number): number | boolean;
  FPDF_GetFormType(doc: number): number;
  FPDF_LoadPage(doc: number, index: number): number;
  FPDF_ClosePage(page: number): void;
  FPDFPage_CountObjects(page: number): number;
  FPDFPage_GetObject(page: number, index: number): number;
  FPDFPage_RemoveObject(page: number, obj: number): number | boolean;
  FPDFPage_InsertObjectAtIndex(page: number, obj: number, index: number): number | boolean;
  FPDFPageObj_Destroy(obj: number): void;
  FPDFPageObj_GetType(obj: number): number;
  FPDFPageObj_GetBounds(obj: number, left: number, bottom: number, right: number, top: number): number;
  FPDFPageObj_Transform(obj: number, a: number, b: number, c: number, d: number, e: number, f: number): void;
  FPDFPageObj_GetMatrix(obj: number, matrix: number): number | boolean;
  FPDFPageObj_SetMatrix(obj: number, matrix: number): number | boolean;
  FPDFPageObj_GetClipPath(obj: number): number;
  FPDFPageObj_TransformClipPath(obj: number, a: number, b: number, c: number, d: number, e: number, f: number): void;
  FPDFPageObj_GetFillColor(obj: number, r: number, g: number, b: number, a: number): number | boolean;
  FPDFPageObj_SetFillColor(obj: number, r: number, g: number, b: number, a: number): number | boolean;
  FPDFPageObj_GetStrokeColor(obj: number, r: number, g: number, b: number, a: number): number | boolean;
  FPDFPageObj_SetStrokeColor(obj: number, r: number, g: number, b: number, a: number): number | boolean;
  FPDFPageObj_GetStrokeWidth(obj: number, width: number): number | boolean;
  FPDFPageObj_SetStrokeWidth(obj: number, width: number): number | boolean;
  FPDFText_LoadPage(page: number): number;
  FPDFText_ClosePage(textPage: number): void;
  FPDFTextObj_GetText(obj: number, textPage: number, buf: number, len: number): number;
  FPDFTextObj_GetFontSize(obj: number, size: number): number | boolean;
  FPDFTextObj_GetFont(obj: number): number;
  FPDFTextObj_GetTextRenderMode(obj: number): number;
  /** Not in every build; without it replacement text is always filled (mode 0). */
  FPDFTextObj_SetTextRenderMode?(obj: number, mode: number): number | boolean;
  FPDFFont_GetBaseFontName(font: number, buf: number, len: number): number;
  /** `font` is a standard 14 font name (FPDF_BYTESTRING, marshalled like the password above). */
  FPDFPageObj_NewTextObj(doc: number, font: string, fontSize: number): number;
  FPDFText_SetText(obj: number, text: number): number | boolean;
  FPDFPageObj_NewImageObj(doc: number): number;
  FPDFBitmap_CreateEx(width: number, height: number, format: number, firstScan: number, stride: number): number;
  FPDFBitmap_Destroy(bitmap: number): void;
  FPDFImageObj_SetBitmap(pages: number, count: number, imageObj: number, bitmap: number): number | boolean;
  FPDFImageObj_GetBitmap(imageObj: number): number;
  FPDFImageObj_GetRenderedBitmap(doc: number, page: number, imageObj: number): number;
  FPDFPageObj_HasTransparency?(obj: number): number | boolean;
  FPDFBitmap_GetWidth(bitmap: number): number;
  FPDFBitmap_GetHeight(bitmap: number): number;
  FPDFBitmap_GetStride(bitmap: number): number;
  FPDFBitmap_GetFormat(bitmap: number): number;
  FPDFBitmap_GetBuffer(bitmap: number): number;
  FPDFPage_GenerateContent(page: number): number;
  FPDFPageObj_CreateTextObj?(doc: number, font: number, fontSize: number): number;
  FPDFText_CountChars(textPage: number): number;
  FPDFText_GetTextObject(textPage: number, index: number): number;
  FPDFText_GetUnicode(textPage: number, index: number): number;
  FPDFText_IsHyphen?(textPage: number, index: number): number;
  FPDFText_GetCharOrigin(textPage: number, index: number, x: number, y: number): number | boolean;
  /** Tegnets fulde boks efter skriftens tegnbredde (FS_RECTF: left, top, right, bottom). */
  FPDFText_GetLooseCharBox?(textPage: number, index: number, rect: number): number | boolean;
  FPDFText_GetCharBox(textPage: number, index: number, l: number, r: number, b: number, t: number): number | boolean;
  FPDFPage_GetCropBox?(page: number, l: number, b: number, r: number, t: number): number | boolean;
  FPDFPage_GetMediaBox?(page: number, l: number, b: number, r: number, t: number): number | boolean;
  FPDF_GetPageWidthF(page: number): number;
  FPDF_GetPageHeightF(page: number): number;
  FPDFPage_GetRotation(page: number): number;
  PDFiumExt_OpenFileWriter(): number;
  FPDF_SaveAsCopy(doc: number, writer: number, flags: number): number;
  PDFiumExt_GetFileWriterSize(writer: number): number;
  PDFiumExt_GetFileWriterData(writer: number, buf: number, size: number): number | undefined;
  PDFiumExt_CloseFileWriter(writer: number): void;
}

/** Stable object ids of one loaded page. */
interface PageIds {
  handleToId: Map<number, string>;
  idToHandle: Map<string, number>;
  /** Serial for handles not seen when the page was indexed. */
  next: number;
}

/** An object taken off its page; owned by the session until restored, swapped back or discarded. */
interface DetachedEntry {
  page: number;
  handle: number;
  id: string;
  z: number;
}

interface Session {
  doc: number;
  buf: number;
  /** Loaded pages, least recently used first. */
  pages: Map<number, number>;
  /** Pages whose content was regenerated: their handles must stay valid, so they are never closed. */
  edited: Set<number>;
  /** Ids per loaded page, dropped together with the page. */
  ids: Map<number, PageIds>;
  detached: Map<string, DetachedEntry>;
  detachSerial: number;
  /** v1.19: fortrydelige afsnitstrin. */
  batches: Map<string, Batch>;
}

interface BatchObject {
  id: string;
  h: number;
  z: number;
}

/** `applied`: nye objekter står på siden og de gamle er taget af – ellers omvendt. */
interface Batch {
  page: number;
  removed: BatchObject[];
  added: BatchObject[];
  moves: { h: number; dy: number }[];
  applied: boolean;
}

/** A resolved object id. */
interface ObjRef {
  id: string;
  page: number;
  pg: number;
  ids: PageIds;
  h: number;
  z: number;
}

/** Text page loaded on first use and closed by withTextPage. */
interface TextPageRef {
  pg: number;
  tp: number;
  tried: boolean;
}

type Rgba = [number, number, number, number];

const FPDF_INCREMENTAL = 1;
/** RED-071 (Bossman 14.12.2026): Gem og Gem som skriver hele filen igen, så fjernet indhold er fysisk væk. */
const FPDF_NO_INCREMENTAL = 2;
/** #12: unedited pages beyond this many are closed again (wasm memory otherwise grows with every page listed). */
const MAX_LOADED_PAGES = 32;
/** FPDF_TEXTRENDERMODE_INVISIBLE (RED-022). */
const TEXT_RENDER_INVISIBLE = 3;
const FPDF_BITMAP_BGRA = 4;
/** RED-015: tab, line feed and carriage return are allowed. */
const CONTROL_CHARS = /[\x00-\x1F\x7F]/;
const WINANSI_EXTRA = new Set([0x20ac, 0x201a, 0x0192, 0x201e, 0x2026, 0x2020, 0x2021, 0x02c6, 0x2030, 0x0160, 0x2039, 0x0152, 0x017d, 0x2018, 0x2019, 0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x02dc, 0x2122, 0x0161, 0x203a, 0x0153, 0x017e, 0x0178]);
function unsupportedWinAnsi(text: string): string[] {
  const bad: string[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    const ok = (cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) || WINANSI_EXTRA.has(cp);
    if (!ok && !bad.includes(ch)) bad.push(ch);
  }
  return bad;
}

/**
 * v1.15: object ids are `p<page>-s<serial>` and follow the object handle, so removing or inserting objects never
 * renames the others. A freshly loaded page numbers its objects by list position; an unedited page parses
 * identically when loaded again, so ids handed out before it was closed stay valid. Edited pages (and with them
 * every detached object) stay loaded, so their maps live as long as the session.
 */
const ID_RE = /^p(\d+)-s(\d+)$/;
const objId = (page: number, serial: number): string => `p${page}-s${serial}`;

const utf8 = new TextDecoder();
const utf16le = new TextDecoder("utf-16le");

function objType(code: number): ObjType {
  switch (code) {
    case 1:
      return "text";
    case 2:
      return "path";
    case 3:
      return "image";
    case 4:
      return "shading";
    case 5:
      return "form";
    default:
      return "unknown";
  }
}

function loadError(code: number): EditWorkerError {
  switch (code) {
    case 4:
      return new EditWorkerError("password", "The document requires a password, or the password is incorrect.");
    case 2:
    case 3:
      return new EditWorkerError("format", `The document could not be parsed (PDFium error ${code}).`);
    case 5:
      return new EditWorkerError("security", "The document uses an unsupported security handler.");
    default:
      return new EditWorkerError("internal", `The document could not be opened (PDFium error ${code}).`);
  }
}

const near = (a: number, b: number): boolean => Math.abs(a - b) <= 0.01 + 1e-5 * Math.abs(b);

const sameMatrix = (p: Matrix6, q: Matrix6): boolean =>
  near(p[0], q[0]) && near(p[1], q[1]) && near(p[2], q[2]) && near(p[3], q[3]) && near(p[4], q[4]) && near(p[5], q[5]);

function untilNul(s: string): string {
  const nul = s.indexOf("\u0000");
  return nul >= 0 ? s.slice(0, nul) : s;
}

function bindId(ids: PageIds, id: string, h: number): void {
  ids.idToHandle.set(id, h);
  ids.handleToId.set(h, id);
}

function unbindId(ids: PageIds, id: string, h: number): void {
  ids.idToHandle.delete(id);
  ids.handleToId.delete(h);
}

/** `newH` takes over the id of `oldH`. */
function rebindId(ids: PageIds, id: string, oldH: number, newH: number): void {
  ids.handleToId.delete(oldH);
  bindId(ids, id, newH);
}

function idOf(ids: PageIds, page: number, h: number): string {
  let id = ids.handleToId.get(h);
  if (id === undefined) {
    id = objId(page, ids.next++);
    bindId(ids, id, h);
  }
  return id;
}

type StdFamily = "Times" | "Courier" | "Helvetica";

const STD_FONTS: Record<StdFamily, [regular: string, bold: string, italic: string, boldItalic: string]> = {
  Times: ["Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic"],
  Courier: ["Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique"],
  Helvetica: ["Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique"],
};

/**
 * The standard 14 font closest to `fontName` (subset prefix ignored), keeping bold/italic. Times, Courier,
 * Helvetica and their metric-compatible clones keep their family; anything else is a fallback (serif and
 * monospace guesses, otherwise Helvetica).
 */
function standardFont(fontName: string | undefined): { name: string; fallback: boolean } {
  const n = (fontName ?? "")
    .replace(/^[A-Z]{6}\+/, "")
    .toLowerCase()
    .replace(/[\s_]/g, "");
  let family: StdFamily;
  let fallback = false;
  if (/times|tinos|liberationserif|nimbusrom/.test(n)) family = "Times";
  else if (/courier|cousine|liberationmono|nimbusmono/.test(n)) family = "Courier";
  else if (/helvetica|arial|arimo|liberationsans|nimbussan/.test(n)) family = "Helvetica";
  else {
    fallback = true;
    if (/mono|consol|typewriter/.test(n)) family = "Courier";
    else if (/serif|georgia|garamond|cambria|minion|palatino|book/.test(n) && !/sans/.test(n)) family = "Times";
    else family = "Helvetica";
  }
  const bold = /bold|black|heavy|semibold|demi/.test(n);
  const italic = /italic|oblique|[-,](?:bold|semibold)?it$/.test(n);
  const [regular, b, i, bi] = STD_FONTS[family];
  return { name: bold ? (italic ? bi : b) : italic ? i : regular, fallback };
}

export class PdfiumEngine {
  private readonly m: PdfiumModule;
  private readonly sessions = new Map<string, Session>();
  private sessionSerial = 0;

  constructor(m: PdfiumModule) {
    this.m = m;
    m.PDFiumExt_Init();
  }

  probe(bytes: Uint8Array, password?: string): ProbeResult {
    const m = this.m;
    const { doc, buf } = this.load(bytes, password);
    try {
      return {
        pages: m.FPDF_GetPageCount(doc),
        signatures: this.signatureCount(doc, bytes),
        encrypted: !!m.EPDF_IsEncrypted(doc),
        secRev: m.FPDF_GetSecurityHandlerRevision(doc),
        userPerm: m.FPDF_GetDocUserPermissions(doc) >>> 0,
        ownerUnlocked: !!m.EPDF_IsOwnerUnlocked(doc),
        tagged: !!m.FPDFCatalog_IsTagged(doc),
        formType: m.FPDF_GetFormType(doc),
      };
    } finally {
      m.FPDF_CloseDocument(doc);
      this.free(buf);
    }
  }

  open(bytes: Uint8Array, password?: string): string {
    const { doc, buf } = this.load(bytes, password);
    const id = `s${++this.sessionSerial}`;
    this.sessions.set(id, {
      doc,
      buf,
      pages: new Map(),
      edited: new Set(),
      ids: new Map(),
      detached: new Map(),
      detachSerial: 0,
      batches: new Map(),
    });
    return id;
  }

  listPage(sessionId: string, page: number): ObjInfo[] {
    const s = this.session(sessionId);
    const pg = this.page(s, page);
    if (this.m.FPDFPage_CountObjects(pg) < 0) throw this.fail("internal", "FPDFPage_CountObjects failed");
    return this.describeFrom(page, pg, this.ids(s, page, pg), 0);
  }

  apply(sessionId: string, t: Tx): ApplyResult {
    switch (t.op) {
      case "translate":
        return this.translate(sessionId, t.id, t.dx, t.dy);
      case "scale":
        return this.scale(sessionId, t.id, t.sx, t.sy, t.anchorX, t.anchorY);
      case "transform":
        return this.transform(sessionId, t.id, t.matrix);
      case "setMatrix":
        return this.setMatrix(sessionId, t.id, t.matrix, t.clipTransform);
      case "remove":
        return this.remove(sessionId, t.id);
      case "restore":
        return this.restore(sessionId, t.detachToken);
      case "editText":
        return this.editText(sessionId, t.id, t.text);
      case "swap":
        return this.swap(sessionId, t.id, t.detachToken);
      case "editParagraph":
        return this.editParagraph(sessionId, t.id, t.text);
      case "toggleBlock":
        return this.toggleBlock(sessionId, t.detachToken);
      case "replaceImage":
        return this.replaceImage(sessionId, t.id, t.width, t.height, t.rgba);
      case "addText":
        return this.addText(sessionId, t.page, t.x, t.y, t.text, t.fontSize, t.color);
      case "addImage":
        return this.addImage(sessionId, t.page, t.width, t.height, t.rgba, t.x, t.y, t.drawWidth, t.drawHeight);
    }
  }

  translate(sessionId: string, id: string, dx: number, dy: number): ApplyResult {
    const m = this.m;
    const s = this.session(sessionId);
    const r = this.resolve(s, id);
    const h = r.h;
    // #6: FPDFPageObj_Transform leaves the clip path in place; move it too, or the object is cut off.
    const clipped = !!m.FPDFPageObj_GetClipPath(h);
    const shift = (x: number, y: number): void => {
      m.FPDFPageObj_Transform(h, 1, 0, 0, 1, x, y);
      if (clipped) m.FPDFPageObj_TransformClipPath(h, 1, 0, 0, 1, x, y);
    };
    const before = this.bounds(h);
    // FPDFPageObj_Transform returns void; verify the move through the object bounds instead.
    shift(dx, dy);
    const after = this.bounds(h);
    if (before && (!after || !near(after[0], before[0] + dx) || !near(after[1], before[1] + dy))) {
      shift(-dx, -dy);
      throw this.fail("internal", "FPDFPageObj_Transform did not move the object");
    }
    if (!m.FPDFPage_GenerateContent(r.pg)) {
      shift(-dx, -dy);
      throw this.fail("internal", "FPDFPage_GenerateContent failed");
    }
    s.edited.add(r.page);
    return { changed: [this.describeOne(r, h, r.z)] };
  }

  scale(sessionId: string, id: string, sx: number, sy: number, anchorX: number, anchorY: number): MatrixResult {
    if (
      !Number.isFinite(sx) ||
      !Number.isFinite(sy) ||
      !Number.isFinite(anchorX) ||
      !Number.isFinite(anchorY) ||
      sx <= 0.01 ||
      sy <= 0.01
    ) {
      throw new EditWorkerError("invalid_transform", "Scale factors must be finite and larger than 0.01.");
    }
    const s = this.session(sessionId);
    return this.transformBy(s, this.resolve(s, id), [sx, 0, 0, sy, anchorX * (1 - sx), anchorY * (1 - sy)]);
  }

  transform(sessionId: string, id: string, t: Matrix6): MatrixResult {
    const s = this.session(sessionId);
    return this.transformBy(s, this.resolve(s, id), t);
  }

  /** Exact undo/redo of a transformation: the object matrix is set, the clip path transformed by `clipTransform`. */
  setMatrix(sessionId: string, id: string, matrix: Matrix6, clipTransform?: Matrix6): MatrixResult {
    const m = this.m;
    if (!invertMatrix(matrix)) throw new EditWorkerError("invalid_transform", "The matrix is not invertible.");
    const clipInv = clipTransform ? invertMatrix(clipTransform) : null;
    if (clipTransform && !clipInv) throw new EditWorkerError("invalid_transform", "The clip transformation is not invertible.");
    const s = this.session(sessionId);
    const r = this.resolve(s, id);
    const before = this.readMatrix(r.h);
    if (!before) throw new EditWorkerError("wrong_type", `Object ${id} cannot be transformed.`);
    const clip = clipTransform && clipInv && m.FPDFPageObj_GetClipPath(r.h) ? { fwd: clipTransform, inv: clipInv } : null;
    if (!this.writeMatrix(r.h, matrix)) throw this.fail("internal", "FPDFPageObj_SetMatrix failed");
    if (clip) m.FPDFPageObj_TransformClipPath(r.h, ...clip.fwd);
    if (!m.FPDFPage_GenerateContent(r.pg)) {
      const err = this.fail("internal", "FPDFPage_GenerateContent failed");
      this.writeMatrix(r.h, before);
      if (clip) m.FPDFPageObj_TransformClipPath(r.h, ...clip.inv);
      throw err;
    }
    s.edited.add(r.page);
    return { changed: [this.describeOne(r, r.h, r.z)], beforeMatrix: before, afterMatrix: this.readMatrix(r.h) ?? matrix };
  }

  /** Takes the object off its page without destroying it, so `restore` brings back the very same object. */
  remove(sessionId: string, id: string): RemoveResult {
    const m = this.m;
    const s = this.session(sessionId);
    const r = this.resolve(s, id);
    if (!m.FPDFPage_RemoveObject(r.pg, r.h)) throw this.fail("internal", "FPDFPage_RemoveObject failed");
    if (!m.FPDFPage_GenerateContent(r.pg)) {
      const err = this.fail("internal", "FPDFPage_GenerateContent failed");
      m.FPDFPage_InsertObjectAtIndex(r.pg, r.h, r.z);
      throw err;
    }
    s.edited.add(r.page);
    unbindId(r.ids, id, r.h);
    const detachToken = this.detach(s, { page: r.page, handle: r.h, id, z: r.z });
    return {
      changed: this.describeFrom(r.page, r.pg, r.ids, r.z),
      removedId: id,
      detachToken,
      page: r.page,
      z: r.z,
    };
  }

  /** `changed` starts with the restored object, followed by the objects above it (their z rose by one). */
  restore(sessionId: string, detachToken: string): ApplyResult {
    const m = this.m;
    const s = this.session(sessionId);
    const d = this.detachedEntry(s, detachToken);
    const pg = this.page(s, d.page);
    const ids = this.ids(s, d.page, pg);
    if (ids.idToHandle.has(d.id)) throw new EditWorkerError("internal", `Object ${d.id} is already on page ${d.page + 1}`);
    const n = m.FPDFPage_CountObjects(pg);
    if (n < 0) throw this.fail("internal", "FPDFPage_CountObjects failed");
    const z = Math.min(d.z, n);
    if (!m.FPDFPage_InsertObjectAtIndex(pg, d.handle, z)) throw this.fail("internal", "FPDFPage_InsertObjectAtIndex failed");
    if (!m.FPDFPage_GenerateContent(pg)) {
      const err = this.fail("internal", "FPDFPage_GenerateContent failed");
      m.FPDFPage_RemoveObject(pg, d.handle);
      throw err;
    }
    s.detached.delete(detachToken);
    s.edited.add(d.page);
    bindId(ids, d.id, d.handle);
    return { changed: this.describeFrom(d.page, pg, ids, z) };
  }

  /** RED-019a: replaces a text line by a new text object in a standard font; the original is kept for undo. */
  editText(sessionId: string, id: string, text: string): EditTextResult {
    const m = this.m;
    const s = this.session(sessionId);
    const r = this.resolve(s, id);
    if (objType(m.FPDFPageObj_GetType(r.h)) !== "text") {
      throw new EditWorkerError("wrong_type", "Only text objects can be edited as text.");
    }
    const mode = m.FPDFTextObj_GetTextRenderMode(r.h);
    if (mode === TEXT_RENDER_INVISIBLE || mode === 7) {
      throw new EditWorkerError("invisible", "This text is an invisible layer (scanned page) and can't be edited.");
    }
    if (CONTROL_CHARS.test(text)) {
      throw new EditWorkerError("invalid_text", "The text contains unsupported control characters.");
    }
    if (text.length === 0) {
      throw new EditWorkerError("invalid_text", "Text cannot be empty. Use Delete to remove the line.");
    }
    const badChars = unsupportedWinAnsi(text);
    if (badChars.length > 0) {
      throw new EditWorkerError("invalid_text", `Unsupported characters for standard PDF font: ${badChars.slice(0, 6).join(" ")}`);
    }
    const size = this.readFloat((p) => m.FPDFTextObj_GetFontSize(r.h, p));
    if (size === null || !(size > 0)) throw this.fail("internal", "FPDFTextObj_GetFontSize failed");
    const matrix = this.readMatrix(r.h);
    if (!matrix) throw this.fail("internal", "FPDFPageObj_GetMatrix failed");
    const fill = this.readColor((cr, cg, cb, ca) => m.FPDFPageObj_GetFillColor(r.h, cr, cg, cb, ca)) ?? [0, 0, 0, 255];
    const stroke = this.readColor((cr, cg, cb, ca) => m.FPDFPageObj_GetStrokeColor(r.h, cr, cg, cb, ca));
    const strokeWidth = this.readFloat((p) => m.FPDFPageObj_GetStrokeWidth(r.h, p));
    const font = standardFont(this.fontName(r.h));

    const nh = m.FPDFPageObj_NewTextObj(s.doc, font.name, size);
    if (!nh) throw this.fail("internal", "FPDFPageObj_NewTextObj failed");
    let placed = false;
    try {
      if (!this.writeText(nh, text)) throw this.fail("internal", "FPDFText_SetText failed");
      if (!this.writeMatrix(nh, matrix)) throw this.fail("internal", "FPDFPageObj_SetMatrix failed");
      m.FPDFPageObj_SetFillColor(nh, ...fill);
      if (stroke) m.FPDFPageObj_SetStrokeColor(nh, ...stroke);
      if (strokeWidth !== null && strokeWidth > 0) m.FPDFPageObj_SetStrokeWidth(nh, strokeWidth);
      if (mode > 0 && mode <= 7) m.FPDFTextObj_SetTextRenderMode?.(nh, mode);
      this.exchange(r.pg, r.h, nh, r.z);
      placed = true;
    } finally {
      if (!placed) m.FPDFPageObj_Destroy(nh);
    }
    s.edited.add(r.page);
    rebindId(r.ids, id, r.h, nh);
    const detachToken = this.detach(s, { page: r.page, handle: r.h, id, z: r.z });
    return { changed: [this.describeOne(r, nh, r.z)], detachToken, usedFallbackFont: font.fallback };
  }

  /** v1.19: afsnittet for et tekstobjekt; null hvis det ikke kan ombrydes (drejet, usynligt, ikke tekst). */
  blockAt(sessionId: string, id: string): BlockInfo | null {
    const s = this.session(sessionId);
    const r = this.resolve(s, id);
    const a = this.access(s, r.pg);
    const model = extractModel(a);
    const block = blockOfKey(a, model, r.z);
    return block ? blockInfo(model, block) : null;
  }

  private editParagraph(sessionId: string, id: string, raw: string): BlockResult {
    const m = this.m;
    const s = this.session(sessionId);
    const r = this.resolve(s, id);
    const text = raw.replace(/\r\n?/g, "\n").replace(/\t/g, " ");
    if (objType(m.FPDFPageObj_GetType(r.h)) !== "text") {
      throw new EditWorkerError("wrong_type", "Kun tekst kan rettes som tekst.");
    }
    const mode = m.FPDFTextObj_GetTextRenderMode(r.h);
    if (mode === TEXT_RENDER_INVISIBLE || mode === 7) {
      throw new EditWorkerError("invisible", "Teksten er et usynligt lag (skannet side) og kan ikke rettes.");
    }
    if (CONTROL_CHARS.test(text.replace(/\n/g, ""))) {
      throw new EditWorkerError("invalid_text", "Teksten indeholder styretegn, der ikke kan bruges.");
    }
    if (text.trim().length === 0) throw new EditWorkerError("invalid_text", "Teksten må ikke være tom. Brug Slet.");
    if (text.length > 20_000) throw new EditWorkerError("invalid_text", "Teksten er for lang (højst 20.000 tegn).");
    const a = this.access(s, r.pg);
    const model = extractModel(a);
    const block = blockOfKey(a, model, r.z);
    if (!block) {
      throw new EditWorkerError("no_block", "Teksten kan ikke ombrydes (drejet tekst eller side).");
    }
    const inBlock = new Set(block.keys);
    if (model.page.objects.some((o) => o.lossy && inBlock.has(o.key))) {
      throw new EditWorkerError("invalid_text", "Afsnittet indeholder tegn uden Unicode, som ville gå tabt. Det kan ikke rettes.");
    }

    const forceStandard = new Set<number>();
    for (let attempt = 0; ; attempt++) {
      const built = build(a, model, block, text, forceStandard);
      const { plan, handles } = built;
      if (!plan.ok) {
        for (const h of handles) m.FPDFPageObj_Destroy(h);
        if (plan.reason === "decorated") {
          throw new EditWorkerError(
            "overflow",
            "Afsnittet har understregning eller gennemstregning (fx et link), som ikke kan flytte med. Ret uden at ændre de linjer, eller tryk Esc.",
          );
        }
        const lines = Math.max(1, Math.ceil((plan.overflowPt ?? 0) / Math.max(1, block.leading)));
        throw new EditWorkerError(
          "overflow",
          plan.reason === "cell-full"
            ? "Teksten kan ikke være i feltet/cellen. Forkort den, eller tryk Esc for at annullere."
            : `Teksten kan ikke være på siden: den går ca. ${lines} linje(r) ud over bundmargenen. Forkort den, eller tryk Esc for at annullere.`,
        );
      }
      const ids = r.ids;
      const hs = model.handles;
      const removed: BatchObject[] = plan.remove
        .map((z) => ({ h: hs[z]!, z, id: idOf(ids, r.page, hs[z]!) }))
        .sort((p, q) => p.z - q.z);
      const moves = plan.move.filter((mv) => Math.abs(mv.dy) > 0.001).map((mv) => ({ h: hs[mv.key]!, dy: mv.dy }));
      const first = removed[0]?.z ?? m.FPDFPage_CountObjects(r.pg);
      const added: BatchObject[] = handles.map((h, i) => ({ h, z: first + i, id: objId(r.page, ids.next++) }));
      // Det rettede objekts id følger med til den nye tekst.
      if (added[0] && removed.some((o) => o.id === id)) added[0].id = id;
      if (added.length === 0 && removed.length === 0 && moves.length === 0) {
        throw new EditWorkerError("unchanged", "Ingen ændring.");
      }
      const batch: Batch = { page: r.page, removed, added, moves, applied: false };
      this.switchBatch(r.pg, ids, batch, false);

      // Kontrol: kan de nye objekter læses tilbage? Ellers skrives stilen med en standardskrift.
      const bad = this.withTextPage(r.pg, (ref) => {
        const tp = this.textPage(ref);
        const squash = (t: string): string => t.replace(/\s+/g, "").replace(/[\u0002\u00ad\ufffe]/g, "-");
        const wanted = squash(text);
        const out = new Set<number>();
        added.forEach((o, i) => {
          const got = squash(tp ? (this.textOf(o.h, ref) ?? "") : "");
          if (!got || !(wanted.includes(got) || squash(block.text).includes(got))) out.add(built.styleOf[i]!);
        });
        return out;
      });
      const retry = [...bad].filter((st) => !forceStandard.has(st));
      if (retry.length > 0 && attempt < 2) {
        this.switchBatch(r.pg, ids, batch, true);
        for (const h of handles) m.FPDFPageObj_Destroy(h);
        for (const st of retry) forceStandard.add(st);
        continue;
      }
      if (bad.size > 0 || !m.FPDFPage_GenerateContent(r.pg)) {
        const err =
          bad.size > 0
            ? new EditWorkerError("invalid_text", "Teksten kan ikke skrives med skrifttypen.")
            : this.fail("internal", "FPDFPage_GenerateContent failed");
        this.switchBatch(r.pg, ids, batch, true);
        for (const h of handles) m.FPDFPageObj_Destroy(h);
        throw err;
      }
      s.edited.add(r.page);
      const token = `b${++s.detachSerial}`;
      s.batches.set(token, batch);
      return {
        changed: this.describeFrom(r.page, r.pg, ids, 0),
        detachToken: token,
        page: r.page,
        selectId: added[0]?.id ?? null,
        usedFallbackFont: built.usedFallbackFont,
        ...(plan.decorKept ? { decorKept: true } : {}),
        ...(built.mixedFont ? { mixedFont: true } : {}),
      };
    }
  }

  private toggleBlock(sessionId: string, token: string): BlockResult {
    const s = this.session(sessionId);
    const b = s.batches.get(token);
    if (!b) throw new EditWorkerError("internal", `Unknown batch ${token}`);
    const pg = this.page(s, b.page);
    const ids = this.ids(s, b.page, pg);
    this.switchBatch(pg, ids, b, b.applied);
    if (!this.m.FPDFPage_GenerateContent(pg)) {
      const err = this.fail("internal", "FPDFPage_GenerateContent failed");
      this.switchBatch(pg, ids, b, b.applied);
      throw err;
    }
    s.edited.add(b.page);
    return {
      changed: this.describeFrom(b.page, pg, ids, 0),
      detachToken: token,
      page: b.page,
      selectId: (b.applied ? b.added : b.removed)[0]?.id ?? null,
      usedFallbackFont: false,
    };
  }

  /** Skifter mellem før og efter. `revert` = fra efter til før. */
  private switchBatch(pg: number, ids: PageIds, b: Batch, revert: boolean): void {
    const m = this.m;
    const out = revert ? b.added : b.removed;
    const into = revert ? b.removed : b.added;
    for (const o of out) {
      if (!m.FPDFPage_RemoveObject(pg, o.h)) throw this.fail("internal", "FPDFPage_RemoveObject failed");
      unbindId(ids, o.id, o.h);
    }
    for (const o of into) {
      const z = Math.min(o.z, m.FPDFPage_CountObjects(pg));
      if (!m.FPDFPage_InsertObjectAtIndex(pg, o.h, z)) throw this.fail("internal", "FPDFPage_InsertObjectAtIndex failed");
      bindId(ids, o.id, o.h);
    }
    for (const mv of b.moves) {
      const dy = revert ? -mv.dy : mv.dy;
      m.FPDFPageObj_Transform(mv.h, 1, 0, 0, 1, 0, dy);
      if (m.FPDFPageObj_GetClipPath(mv.h)) m.FPDFPageObj_TransformClipPath(mv.h, 1, 0, 0, 1, 0, dy);
    }
    b.applied = !revert;
  }

  private access(s: Session, pg: number): PageAccess {
    return {
      m: this.m,
      doc: s.doc,
      pg,
      malloc: (n) => this.malloc(n),
      free: (p) => this.free(p),
      view: () => new DataView(this.heap().buffer),
      fontName: (h) => this.fontName(h),
      readMatrix: (h) => this.readMatrix(h),
      readColor: (get) => this.readColor(get),
      readFloat: (get) => this.readFloat(get),
      bounds: (h) => this.bounds(h),
      writeText: (h, t) => this.writeText(h, t),
      textOf: (h, tp) => this.textOf(h, { pg, tp, tried: true }) ?? "",
      standardFont,
      winAnsiMissing: unsupportedWinAnsi,
    };
  }

  /** Puts the detached object back in place of `id` (same z, same id); the replaced object gets a new token. */
  swap(sessionId: string, id: string, detachToken: string): DetachResult {
    const s = this.session(sessionId);
    const d = this.detachedEntry(s, detachToken);
    const r = this.resolve(s, id);
    if (d.page !== r.page || d.id !== id) {
      throw new EditWorkerError("internal", `Detached object ${detachToken} does not belong to ${id}`);
    }
    this.exchange(r.pg, r.h, d.handle, r.z);
    s.detached.delete(detachToken);
    s.edited.add(r.page);
    rebindId(r.ids, id, r.h, d.handle);
    const token = this.detach(s, { page: r.page, handle: r.h, id, z: r.z });
    return { changed: [this.describeOne(r, d.handle, r.z)], detachToken: token };
  }

  /** New pixels in the original's place (matrix and z); the original image is kept for undo. Clip paths are not carried over. */
  replaceImage(sessionId: string, id: string, width: number, height: number, rgba: Uint8Array): DetachResult {
    const m = this.m;
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width <= 0 ||
      height <= 0 ||
      rgba.length !== width * height * 4
    ) {
      throw new EditWorkerError("invalid_image", "The image data does not match its size.");
    }
    const s = this.session(sessionId);
    const r = this.resolve(s, id);
    if (objType(m.FPDFPageObj_GetType(r.h)) !== "image") {
      throw new EditWorkerError("wrong_type", "Only images can be replaced.");
    }
    const matrix = this.readMatrix(r.h);
    if (!matrix) throw this.fail("internal", "FPDFPageObj_GetMatrix failed");
    const img = this.newImage(s.doc, width, height, rgba);
    let placed = false;
    try {
      if (!this.writeMatrix(img, matrix)) throw this.fail("internal", "FPDFPageObj_SetMatrix failed");
      this.exchange(r.pg, r.h, img, r.z);
      placed = true;
    } finally {
      if (!placed) m.FPDFPageObj_Destroy(img);
    }
    s.edited.add(r.page);
    rebindId(r.ids, id, r.h, img);
    const detachToken = this.detach(s, { page: r.page, handle: r.h, id, z: r.z });
    return { changed: [this.describeOne(r, img, r.z)], detachToken };
  }

  /** v1.17: inserts a new standard-font text object on `page` (0-based) at PDF coordinates (x, y). */
  addText(
    sessionId: string,
    page: number,
    x: number,
    y: number,
    text: string,
    fontSize: number,
    color: Rgba,
  ): ApplyResult {
    const m = this.m;
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1e6 || Math.abs(y) > 1e6) {
      throw new EditWorkerError("invalid_transform", "Text position is out of range.");
    }
    if (!Number.isFinite(fontSize) || fontSize < 1 || fontSize > 500) {
      throw new EditWorkerError("invalid_text", "Font size must be between 1 and 500 pt.");
    }
    if (CONTROL_CHARS.test(text)) {
      throw new EditWorkerError("invalid_text", "The text contains unsupported control characters.");
    }
    if (text.length === 0 || text.length > 10_000) {
      throw new EditWorkerError("invalid_text", "Text must be between 1 and 10,000 characters.");
    }
    const badChars = unsupportedWinAnsi(text);
    if (badChars.length > 0) {
      throw new EditWorkerError("invalid_text", `Unsupported characters for standard PDF font: ${badChars.slice(0, 6).join(" ")}`);
    }
    const [r, g, b, a] = color;
    if (![r, g, b, a].every((c) => Number.isInteger(c) && c >= 0 && c <= 255)) {
      throw new EditWorkerError("invalid_text", "Invalid text color.");
    }
    const s = this.session(sessionId);
    const pg = this.page(s, page);
    const ids = this.ids(s, page, pg);
    const z = m.FPDFPage_CountObjects(pg);
    if (z < 0) throw this.fail("internal", "FPDFPage_CountObjects failed");
    const nh = m.FPDFPageObj_NewTextObj(s.doc, "Helvetica", fontSize);
    if (!nh) throw this.fail("internal", "FPDFPageObj_NewTextObj failed");
    let inserted = false;
    let placed = false;
    try {
      if (!this.writeText(nh, text)) throw this.fail("internal", "FPDFText_SetText failed");
      if (!this.writeMatrix(nh, [1, 0, 0, 1, x, y])) throw this.fail("internal", "FPDFPageObj_SetMatrix failed");
      m.FPDFPageObj_SetFillColor(nh, r, g, b, a);
      if (!m.FPDFPage_InsertObjectAtIndex(pg, nh, z)) throw this.fail("internal", "FPDFPage_InsertObjectAtIndex failed");
      inserted = true;
      if (!m.FPDFPage_GenerateContent(pg)) {
        const err = this.fail("internal", "FPDFPage_GenerateContent failed");
        m.FPDFPage_RemoveObject(pg, nh);
        inserted = false;
        throw err;
      }
      placed = true;
    } finally {
      if (!placed && !inserted) m.FPDFPageObj_Destroy(nh);
    }
    s.edited.add(page);
    return { changed: [this.describeOne({ page, pg, ids }, nh, z)], page, z };
  }

  /** v1.17: inserts a new RGBA image object on `page` (0-based) at (x, y) with size (drawWidth × drawHeight) in PDF points. */
  addImage(
    sessionId: string,
    page: number,
    width: number,
    height: number,
    rgba: Uint8Array,
    x: number,
    y: number,
    drawWidth: number,
    drawHeight: number,
  ): ApplyResult {
    const m = this.m;
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width <= 0 ||
      height <= 0 ||
      width > 4096 ||
      height > 4096 ||
      rgba.length !== width * height * 4
    ) {
      throw new EditWorkerError("invalid_image", "The image data does not match its size.");
    }
    if (
      ![x, y, drawWidth, drawHeight].every((v) => Number.isFinite(v)) ||
      drawWidth <= 0 ||
      drawHeight <= 0 ||
      drawWidth > 1e5 ||
      drawHeight > 1e5 ||
      Math.abs(x) > 1e6 ||
      Math.abs(y) > 1e6
    ) {
      throw new EditWorkerError("invalid_transform", "Image placement is out of range.");
    }
    const s = this.session(sessionId);
    const pg = this.page(s, page);
    const ids = this.ids(s, page, pg);
    const z = m.FPDFPage_CountObjects(pg);
    if (z < 0) throw this.fail("internal", "FPDFPage_CountObjects failed");
    const img = this.newImage(s.doc, width, height, rgba);
    let inserted = false;
    let placed = false;
    try {
      if (!this.writeMatrix(img, [drawWidth, 0, 0, drawHeight, x, y])) {
        throw this.fail("internal", "FPDFPageObj_SetMatrix failed");
      }
      if (!m.FPDFPage_InsertObjectAtIndex(pg, img, z)) throw this.fail("internal", "FPDFPage_InsertObjectAtIndex failed");
      inserted = true;
      if (!m.FPDFPage_GenerateContent(pg)) {
        const err = this.fail("internal", "FPDFPage_GenerateContent failed");
        m.FPDFPage_RemoveObject(pg, img);
        inserted = false;
        throw err;
      }
      placed = true;
    } finally {
      if (!placed && !inserted) m.FPDFPageObj_Destroy(img);
    }
    s.edited.add(page);
    return { changed: [this.describeOne({ page, pg, ids }, img, z)], page, z };
  }

    /**
   * v1.18: extracts full pixel data (RGBA) from an image object or text/font/color metadata from a text object,
   * so it can be cloned onto the same or another page (cross-page drag-and-drop and Ctrl+C/X/V).
   */
  extractObject(sessionId: string, id: string): ExtractedObject {
    const m = this.m;
    const s = this.session(sessionId);
    const r = this.resolve(s, id);
    const type = objType(m.FPDFPageObj_GetType(r.h));
    const bounds = this.bounds(r.h);
    if (!bounds) throw new EditWorkerError("wrong_type", `Object ${id} has no readable bounds.`);
    const matrix: Matrix6 = this.readMatrix(r.h) ?? [1, 0, 0, 1, bounds[0], bounds[1]];

    if (type === "image") {
      // M1 & M2: Brug GetBitmap for fuld originalopløsning; brug GetRenderedBitmap ved transparens/maske eller hvis rå bitmap er for stor/ukendt.
      const readBmp = (bmp: number): { width: number; height: number; rgba: Uint8Array } | null => {
        const width = m.FPDFBitmap_GetWidth(bmp);
        const height = m.FPDFBitmap_GetHeight(bmp);
        const stride = m.FPDFBitmap_GetStride(bmp);
        const fmt = m.FPDFBitmap_GetFormat(bmp);
        const bufPtr = m.FPDFBitmap_GetBuffer(bmp);
        if (width <= 0 || height <= 0 || width > 4096 || height > 4096 || stride <= 0 || !bufPtr || fmt < 1 || fmt > 5) {
          return null;
        }
        const heap = this.heap();
        const rgba = new Uint8Array(width * height * 4);
        for (let y = 0; y < height; y++) {
          const srcRow = bufPtr + y * stride;
          const dstRow = y * width * 4;
          if (fmt === 4) {
            for (let x = 0; x < width; x++) {
              const sp = srcRow + x * 4;
              const dp = dstRow + x * 4;
              rgba[dp] = heap[sp + 2]!;
              rgba[dp + 1] = heap[sp + 1]!;
              rgba[dp + 2] = heap[sp]!;
              rgba[dp + 3] = heap[sp + 3]!;
            }
          } else if (fmt === 5) {
            // FPDFBitmap_BGRA_Premul -> un-premultiply til lige RGBA
            for (let x = 0; x < width; x++) {
              const sp = srcRow + x * 4;
              const dp = dstRow + x * 4;
              const a = heap[sp + 3]!;
              if (a > 0 && a < 255) {
                rgba[dp] = Math.min(255, Math.round((heap[sp + 2]! * 255) / a));
                rgba[dp + 1] = Math.min(255, Math.round((heap[sp + 1]! * 255) / a));
                rgba[dp + 2] = Math.min(255, Math.round((heap[sp]! * 255) / a));
              } else {
                rgba[dp] = heap[sp + 2]!;
                rgba[dp + 1] = heap[sp + 1]!;
                rgba[dp + 2] = heap[sp]!;
              }
              rgba[dp + 3] = a;
            }
          } else if (fmt === 3) {
            for (let x = 0; x < width; x++) {
              const sp = srcRow + x * 4;
              const dp = dstRow + x * 4;
              rgba[dp] = heap[sp + 2]!;
              rgba[dp + 1] = heap[sp + 1]!;
              rgba[dp + 2] = heap[sp]!;
              rgba[dp + 3] = 255;
            }
          } else if (fmt === 2) {
            for (let x = 0; x < width; x++) {
              const sp = srcRow + x * 3;
              const dp = dstRow + x * 4;
              rgba[dp] = heap[sp + 2]!;
              rgba[dp + 1] = heap[sp + 1]!;
              rgba[dp + 2] = heap[sp]!;
              rgba[dp + 3] = 255;
            }
          } else {
            // fmt === 1 (FPDFBitmap_Gray)
            for (let x = 0; x < width; x++) {
              const g = heap[srcRow + x]!;
              const dp = dstRow + x * 4;
              rgba[dp] = g;
              rgba[dp + 1] = g;
              rgba[dp + 2] = g;
              rgba[dp + 3] = 255;
            }
          }
        }
        return { width, height, rgba };
      };

      const hasAlpha = !!m.FPDFPageObj_HasTransparency?.(r.h);
      const tryFirst = (): number => (hasAlpha ? m.FPDFImageObj_GetRenderedBitmap(s.doc, r.pg, r.h) : m.FPDFImageObj_GetBitmap(r.h));
      const trySecond = (): number => (hasAlpha ? m.FPDFImageObj_GetBitmap(r.h) : m.FPDFImageObj_GetRenderedBitmap(s.doc, r.pg, r.h));

      let decoded: { width: number; height: number; rgba: Uint8Array } | null = null;
      const bmp1 = tryFirst();
      if (bmp1) {
        try {
          decoded = readBmp(bmp1);
        } finally {
          m.FPDFBitmap_Destroy(bmp1);
        }
      }
      if (!decoded) {
        const bmp2 = trySecond();
        if (bmp2) {
          try {
            decoded = readBmp(bmp2);
          } finally {
            m.FPDFBitmap_Destroy(bmp2);
          }
        }
      }
      if (!decoded) {
        throw new EditWorkerError("invalid_image", "Unsupported image dimensions or format.");
      }
      return { type: "image", width: decoded.width, height: decoded.height, rgba: decoded.rgba, bounds, matrix };
    }

    if (type === "text") {
      const rm = m.FPDFTextObj_GetTextRenderMode(r.h);
      if (rm === TEXT_RENDER_INVISIBLE || rm === 7) {
        throw new EditWorkerError("invisible", "Invisible text cannot be copied or moved across pages.");
      }
      const text = this.withTextPage(r.pg, (tp) => this.textOf(r.h, tp)) ?? "";
      if (text.length === 0) {
        throw new EditWorkerError("invalid_text", "Empty text object cannot be copied.");
      }
      const rawSize = this.readFloat((p) => m.FPDFTextObj_GetFontSize(r.h, p)) ?? 14;
      const scaleY = Math.hypot(matrix[2], matrix[3]);
      const scaleX = Math.hypot(matrix[0], matrix[1]);
      const scale = scaleY > 0.01 ? scaleY : scaleX > 0.01 ? scaleX : 1;
      const fontSize = Math.min(400, Math.max(4, rawSize * scale));
      const color = this.readColor((cr, cg, cb, ca) => m.FPDFPageObj_GetFillColor(r.h, cr, cg, cb, ca)) ?? [31, 29, 26, 255];
      const fontName = this.fontName(r.h);
      return { type: "text", text, fontSize, fontName, color, bounds, matrix };
    }

    throw new EditWorkerError("wrong_type", `Objects of type "${type}" cannot be copied or moved across pages.`);
  }

  /** Destroys detached objects the history can no longer reach. Unknown tokens are ignored. */
  discardDetached(sessionId: string, tokens: readonly string[]): void {
    const s = this.session(sessionId);
    for (const token of tokens) {
      const b = s.batches.get(token);
      if (b) {
        s.batches.delete(token);
        for (const o of b.applied ? b.removed : b.added) this.m.FPDFPageObj_Destroy(o.h);
        continue;
      }
      const d = s.detached.get(token);
      if (!d) continue;
      s.detached.delete(token);
      this.m.FPDFPageObj_Destroy(d.handle);
    }
  }

  /**
   * D16, D24, D25: FPDF_GetSignatureCount ser kun felter på øverste niveau og tæller også tomme felter.
   * Derfor gennemgås hele felthierarkiet i filen (signatureScan). Kan strukturen ikke læses, prøves
   * PDFiums omskrevne udgave. Lykkes heller ikke det, bruges PDFiums tal og et rå /ByteRange-tjek.
   */
  private signatureCount(doc: number, bytes: Uint8Array): number {
    const m = this.m;
    // v1.27 (D17): i krypterede filer skal signaturer stadig findes, så brugeren får besked. Navne er ikke
    // krypteret, og en signaturordbog ligger uden for objektstrømme, så /ByteRange finder også underfelter.
    if (m.EPDF_IsEncrypted(doc)) {
      const own = this.pdfiumSignatures(doc);
      return own > 0 ? own : hasRawByteRange(bytes) ? 1 : own;
    }
    let n = scanSignatures(bytes);
    let alt: Uint8Array | null = null;
    if (n === null) {
      try {
        alt = new Uint8Array(this.saveDoc(doc, FPDF_NO_INCREMENTAL));
        n = scanSignatures(alt);
      } catch {
        n = null;
      }
    }
    if (n !== null && n > 0) return n;
    // PDFiums egen læsning af felterne på øverste niveau er et ekstra værn.
    const own = this.pdfiumSignatures(doc);
    if (own > 0) return own;
    // Den omskrevne fil har pakket objektstrømme ud, så /ByteRange kan ses dér.
    if (n === null) return hasRawByteRange(bytes) || (alt !== null && hasRawByteRange(alt)) ? 1 : 0;
    return 0;
  }

  /** Signaturer på øverste niveau ifølge PDFium. Ved tvivl tælles feltet som signeret. */
  private pdfiumSignatures(doc: number): number {
    const m = this.m;
    const total = m.FPDF_GetSignatureCount(doc);
    if (!(total > 0)) return total;
    const getSig = m.FPDF_GetSignatureObject;
    const getMdp = m.FPDFSignatureObj_GetDocMDPPermission;
    if (typeof getSig !== "function" || typeof getMdp !== "function") return total;
    const getters = [
      m.FPDFSignatureObj_GetContents,
      m.FPDFSignatureObj_GetByteRange,
      m.FPDFSignatureObj_GetSubFilter,
      m.FPDFSignatureObj_GetTime,
      m.FPDFSignatureObj_GetReason,
    ];
    const probes: ((sig: number, buf: number, len: number) => number)[] = [];
    for (const g of getters) {
      if (typeof g !== "function") return total;
      probes.push(g);
    }
    try {
      let signed = 0;
      for (let i = 0; i < total; i++) {
        const sig = getSig.call(m, doc, i);
        // Alt andet end et sikkert 0 tæller som "til stede".
        if (!sig || getMdp.call(m, sig) !== 0 || probes.some((f) => f.call(m, sig, 0, 0) !== 0)) signed++;
      }
      return signed;
    } catch {
      return total;
    }
  }

  save(sessionId: string): ArrayBuffer {
    return this.saveDoc(this.session(sessionId).doc, FPDF_INCREMENTAL);
  }

  /** v1.13 (RED-071): fuld omskrivning af et færdigt dokument (fx PDF.js' gemte udgave) til disk. */
  rewrite(bytes: Uint8Array, password?: string): ArrayBuffer {
    const m = this.m;
    const { doc, buf } = this.load(bytes, password);
    try {
      // D23: ret trailerens /Size. fixTrailerSize kaster aldrig og returnerer ellers input uændret.
      return fixTrailerSize(this.saveDoc(doc, FPDF_NO_INCREMENTAL));
    } finally {
      m.FPDF_CloseDocument(doc);
      this.free(buf);
    }
  }

  private saveDoc(doc: number, flags: number): ArrayBuffer {
    const m = this.m;
    const w = m.PDFiumExt_OpenFileWriter();
    if (!w) throw this.fail("internal", "PDFiumExt_OpenFileWriter failed");
    try {
      if (!m.FPDF_SaveAsCopy(doc, w, flags)) throw this.fail("internal", "FPDF_SaveAsCopy failed");
      const size = m.PDFiumExt_GetFileWriterSize(w);
      if (!(size > 0)) throw this.fail("internal", "FPDF_SaveAsCopy produced an empty file");
      const ptr = this.malloc(size);
      try {
        const copied = m.PDFiumExt_GetFileWriterData(w, ptr, size);
        const len = typeof copied === "number" && copied > 0 ? copied : size;
        if (len > size) throw new EditWorkerError("internal", "PDFiumExt_GetFileWriterData returned too many bytes");
        const out = new ArrayBuffer(len);
        const view = new Uint8Array(out);
        view.set(this.heap().subarray(ptr, ptr + len));
        if (!hasPdfHeader(view)) throw new EditWorkerError("internal", "Saved data is not a PDF");
        return out;
      } finally {
        this.free(ptr);
      }
    } finally {
      m.PDFiumExt_CloseFileWriter(w);
    }
  }

  close(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    this.sessions.delete(sessionId);
    // Detached objects may use document resources (fonts, images): destroy them while the document is open.
    for (const d of s.detached.values()) this.m.FPDFPageObj_Destroy(d.handle);
    s.detached.clear();
    for (const b of s.batches.values()) for (const o of b.applied ? b.removed : b.added) this.m.FPDFPageObj_Destroy(o.h);
    s.batches.clear();
    for (const pg of s.pages.values()) this.m.FPDF_ClosePage(pg);
    s.pages.clear();
    s.ids.clear();
    s.edited.clear();
    this.m.FPDF_CloseDocument(s.doc);
    this.free(s.buf);
  }

  private load(bytes: Uint8Array, password?: string): { doc: number; buf: number } {
    const buf = this.malloc(bytes.length);
    this.heap().set(bytes, buf);
    const doc = this.m.FPDF_LoadMemDocument(buf, bytes.length, password ?? "");
    if (!doc) {
      const code = this.m.FPDF_GetLastError();
      this.free(buf);
      throw loadError(code);
    }
    return { doc, buf };
  }

  private session(id: string): Session {
    const s = this.sessions.get(id);
    if (!s) throw new EditWorkerError("internal", `Unknown edit session ${id}`);
    return s;
  }

  private page(s: Session, index: number): number {
    const cached = s.pages.get(index);
    if (cached) {
      // Most recently used goes last.
      s.pages.delete(index);
      s.pages.set(index, cached);
      return cached;
    }
    const count = this.m.FPDF_GetPageCount(s.doc);
    if (!Number.isInteger(index) || index < 0 || index >= count) {
      throw new EditWorkerError("internal", `Page index ${index} is out of range (0..${count - 1})`);
    }
    const pg = this.m.FPDF_LoadPage(s.doc, index);
    if (!pg) throw this.fail("internal", `FPDF_LoadPage(${index}) failed`);
    s.pages.set(index, pg);
    this.evict(s, index);
    return pg;
  }

  /** Closes the least recently used unedited pages above MAX_LOADED_PAGES (never `keep`). */
  private evict(s: Session, keep: number): void {
    for (const [i, pg] of s.pages) {
      if (s.pages.size <= MAX_LOADED_PAGES) return;
      if (i === keep || s.edited.has(i)) continue;
      this.m.FPDF_ClosePage(pg);
      s.pages.delete(i);
      s.ids.delete(i);
    }
  }

  /** Id maps of a loaded page; a freshly indexed page numbers its objects by list position. */
  private ids(s: Session, page: number, pg: number): PageIds {
    let ids = s.ids.get(page);
    if (!ids) {
      const n = Math.max(0, this.m.FPDFPage_CountObjects(pg));
      ids = { handleToId: new Map(), idToHandle: new Map(), next: n };
      for (let z = 0; z < n; z++) {
        const h = this.m.FPDFPage_GetObject(pg, z);
        if (h) bindId(ids, objId(page, z), h);
      }
      s.ids.set(page, ids);
    }
    return ids;
  }

  private resolve(s: Session, id: string): ObjRef {
    const ref = ID_RE.exec(id);
    if (!ref) throw new EditWorkerError("internal", `Unknown object ${id}`);
    const page = Number(ref[1]);
    const pg = this.page(s, page);
    const ids = this.ids(s, page, pg);
    const h = ids.idToHandle.get(id);
    const z = h ? this.zOf(pg, h) : -1;
    if (!h || z < 0) {
      if (h) unbindId(ids, id, h);
      throw new EditWorkerError("internal", `Object ${id} is no longer on page ${page + 1}`);
    }
    return { id, page, pg, ids, h, z };
  }

  private zOf(pg: number, h: number): number {
    const n = this.m.FPDFPage_CountObjects(pg);
    for (let z = 0; z < n; z++) if (this.m.FPDFPage_GetObject(pg, z) === h) return z;
    return -1;
  }

  private detach(s: Session, entry: DetachedEntry): string {
    const token = `d${++s.detachSerial}`;
    s.detached.set(token, entry);
    return token;
  }

  private detachedEntry(s: Session, token: string): DetachedEntry {
    const d = s.detached.get(token);
    if (!d) throw new EditWorkerError("internal", `Unknown detached object ${token}`);
    return d;
  }

  /**
   * Puts `newH` at `z` in place of `oldH` and regenerates the content. On success the caller owns `oldH`; on failure
   * `oldH` is back on the page and the caller still owns `newH`.
   */
  private exchange(pg: number, oldH: number, newH: number, z: number): void {
    const m = this.m;
    if (!m.FPDFPage_RemoveObject(pg, oldH)) throw this.fail("internal", "FPDFPage_RemoveObject failed");
    if (!m.FPDFPage_InsertObjectAtIndex(pg, newH, z)) {
      const err = this.fail("internal", "FPDFPage_InsertObjectAtIndex failed");
      m.FPDFPage_InsertObjectAtIndex(pg, oldH, z);
      throw err;
    }
    if (!m.FPDFPage_GenerateContent(pg)) {
      const err = this.fail("internal", "FPDFPage_GenerateContent failed");
      m.FPDFPage_RemoveObject(pg, newH);
      m.FPDFPage_InsertObjectAtIndex(pg, oldH, z);
      throw err;
    }
  }

  /** Concatenates `t` onto the object (and its clip path); undone exactly through the saved matrix. */
  private transformBy(s: Session, r: ObjRef, t: Matrix6): MatrixResult {
    const m = this.m;
    const det = t[0] * t[3] - t[1] * t[2];
    const inRange =
      Math.abs(t[0]) <= 1e4 && Math.abs(t[1]) <= 1e4 && Math.abs(t[2]) <= 1e4 && Math.abs(t[3]) <= 1e4 &&
      Math.abs(t[4]) <= 1e6 && Math.abs(t[5]) <= 1e6 && Math.abs(det) >= 1e-8;
    const inv = inRange ? invertMatrix(t) : null;
    if (!inv) throw new EditWorkerError("invalid_transform", "The transformation is out of range or not invertible.");
    const before = this.readMatrix(r.h);
    if (!before) throw new EditWorkerError("wrong_type", `Object ${r.id} cannot be transformed.`);
    // #6: FPDFPageObj_Transform leaves the clip path in place; transform it too, or the object is cut off.
    const clipped = !!m.FPDFPageObj_GetClipPath(r.h);
    const undo = (): void => {
      this.writeMatrix(r.h, before);
      if (clipped) m.FPDFPageObj_TransformClipPath(r.h, ...inv);
    };
    m.FPDFPageObj_Transform(r.h, ...t);
    if (clipped) m.FPDFPageObj_TransformClipPath(r.h, ...t);
    // FPDFPageObj_Transform returns void; PDFium concatenates t onto the object matrix, so verify that.
    const after = this.readMatrix(r.h);
    if (!after || !sameMatrix(after, concatMatrix(before, t))) {
      undo();
      throw this.fail("internal", "FPDFPageObj_Transform did not transform the object");
    }
    if (!m.FPDFPage_GenerateContent(r.pg)) {
      undo();
      throw this.fail("internal", "FPDFPage_GenerateContent failed");
    }
    s.edited.add(r.page);
    return { changed: [this.describeOne(r, r.h, r.z)], beforeMatrix: before, afterMatrix: after };
  }

  /** New image object holding a copy of `rgba` (PDFium wants BGRA). */
  private newImage(doc: number, width: number, height: number, rgba: Uint8Array): number {
    const m = this.m;
    const size = width * height * 4;
    const buf = this.malloc(size);
    let bmp = 0;
    let img = 0;
    let ok = false;
    try {
      const heap = this.heap();
      heap.set(rgba, buf);
      const dv = new DataView(heap.buffer);
      for (let p = buf, end = buf + size; p < end; p += 4) {
        const v = dv.getUint32(p, true); // A B G R (little endian RGBA)
        dv.setUint32(p, ((v & 0xff00ff00) | ((v & 0xff) << 16) | ((v >>> 16) & 0xff)) >>> 0, true);
      }
      bmp = m.FPDFBitmap_CreateEx(width, height, FPDF_BITMAP_BGRA, buf, width * 4);
      if (!bmp) throw this.fail("internal", "FPDFBitmap_CreateEx failed");
      img = m.FPDFPageObj_NewImageObj(doc);
      if (!img) throw this.fail("internal", "FPDFPageObj_NewImageObj failed");
      if (!m.FPDFImageObj_SetBitmap(0, 0, img, bmp)) throw this.fail("internal", "FPDFImageObj_SetBitmap failed");
      ok = true;
      return img;
    } finally {
      if (!ok && img) m.FPDFPageObj_Destroy(img);
      // The bitmap only borrows `buf`: destroy it first, then free the pixels.
      if (bmp) m.FPDFBitmap_Destroy(bmp);
      this.free(buf);
    }
  }

  private withTextPage<T>(pg: number, fn: (tp: TextPageRef) => T): T {
    const ref: TextPageRef = { pg, tp: 0, tried: false };
    try {
      return fn(ref);
    } finally {
      if (ref.tp) this.m.FPDFText_ClosePage(ref.tp);
    }
  }

  private textPage(ref: TextPageRef): number {
    if (!ref.tried) {
      ref.tried = true;
      ref.tp = this.m.FPDFText_LoadPage(ref.pg);
    }
    return ref.tp;
  }

  /** Describes every object from list position `from` up. */
  private describeFrom(page: number, pg: number, ids: PageIds, from: number): ObjInfo[] {
    const n = this.m.FPDFPage_CountObjects(pg);
    return this.withTextPage(pg, (tp) => {
      const out: ObjInfo[] = [];
      for (let z = from; z < n; z++) {
        const h = this.m.FPDFPage_GetObject(pg, z);
        if (h) out.push(this.describe(page, ids, h, z, tp));
      }
      return out;
    });
  }

  private describeOne(at: { page: number; pg: number; ids: PageIds }, h: number, z: number): ObjInfo {
    return this.withTextPage(at.pg, (tp) => this.describe(at.page, at.ids, h, z, tp));
  }

  private describe(page: number, ids: PageIds, h: number, z: number, tp: TextPageRef): ObjInfo {
    const m = this.m;
    const type = objType(m.FPDFPageObj_GetType(h));
    const bounds = this.bounds(h);
    const info: ObjInfo = {
      id: idOf(ids, page, h),
      page,
      z,
      type,
      bounds: bounds ?? [0, 0, 0, 0],
      editable: bounds !== null && type !== "shading" && type !== "unknown",
    };
    const matrix = this.readMatrix(h);
    if (matrix) info.matrix = matrix;
    if (type === "text") {
      const text = this.textOf(h, tp);
      if (text !== undefined) info.text = text;
      const size = this.readFloat((p) => m.FPDFTextObj_GetFontSize(h, p));
      if (size !== null) info.fontSize = size;
      const font = this.fontName(h);
      if (font !== undefined) info.fontName = font;
      const rm = m.FPDFTextObj_GetTextRenderMode(h);
      info.invisible = rm === TEXT_RENDER_INVISIBLE || rm === 7;
    }
    return info;
  }

  private textOf(h: number, ref: TextPageRef): string | undefined {
    const m = this.m;
    const tp = this.textPage(ref);
    if (!tp) return undefined;
    const need = m.FPDFTextObj_GetText(h, tp, 0, 0);
    if (!(need > 2)) return "";
    const buf = this.malloc(need);
    try {
      const got = m.FPDFTextObj_GetText(h, tp, buf, need);
      const len = Math.min(got, need) & ~1; // bytes, including the UTF-16 terminator
      if (!(len > 0)) return "";
      return untilNul(utf16le.decode(this.heap().slice(buf, buf + len)));
    } finally {
      this.free(buf);
    }
  }

  private fontName(h: number): string | undefined {
    const m = this.m;
    const font = m.FPDFTextObj_GetFont(h);
    if (!font) return undefined;
    const need = m.FPDFFont_GetBaseFontName(font, 0, 0);
    if (!(need > 1)) return undefined;
    const buf = this.malloc(need);
    try {
      const got = m.FPDFFont_GetBaseFontName(font, buf, need);
      if (!(got > 0)) return undefined;
      const name = untilNul(utf8.decode(this.heap().slice(buf, buf + Math.min(got, need))));
      return name || undefined;
    } finally {
      this.free(buf);
    }
  }

  /** Writes `text` as NUL-terminated UTF-16LE; PDFium copies it. */
  private writeText(h: number, text: string): boolean {
    const buf = this.malloc((text.length + 1) * 2);
    try {
      const dv = new DataView(this.heap().buffer);
      for (let i = 0; i < text.length; i++) dv.setUint16(buf + 2 * i, text.charCodeAt(i), true);
      dv.setUint16(buf + 2 * text.length, 0, true);
      return !!this.m.FPDFText_SetText(h, buf);
    } finally {
      this.free(buf);
    }
  }

  private readMatrix(h: number): Matrix6 | null {
    const p = this.malloc(24);
    try {
      if (!this.m.FPDFPageObj_GetMatrix(h, p)) return null;
      const dv = new DataView(this.heap().buffer);
      const f = (i: number): number => dv.getFloat32(p + 4 * i, true);
      return [f(0), f(1), f(2), f(3), f(4), f(5)];
    } finally {
      this.free(p);
    }
  }

  private writeMatrix(h: number, matrix: Matrix6): boolean {
    const p = this.malloc(24);
    try {
      const dv = new DataView(this.heap().buffer);
      matrix.forEach((v, i) => dv.setFloat32(p + 4 * i, v, true));
      return !!this.m.FPDFPageObj_SetMatrix(h, p);
    } finally {
      this.free(p);
    }
  }

  private readFloat(get: (ptr: number) => number | boolean): number | null {
    const p = this.malloc(4);
    try {
      if (!get(p)) return null;
      return new DataView(this.heap().buffer).getFloat32(p, true);
    } finally {
      this.free(p);
    }
  }

  private readColor(get: (r: number, g: number, b: number, a: number) => number | boolean): Rgba | null {
    const p = this.malloc(16);
    try {
      if (!get(p, p + 4, p + 8, p + 12)) return null;
      const dv = new DataView(this.heap().buffer);
      return [dv.getUint32(p, true), dv.getUint32(p + 4, true), dv.getUint32(p + 8, true), dv.getUint32(p + 12, true)];
    } finally {
      this.free(p);
    }
  }

  private bounds(h: number): Bounds | null {
    const b = this.malloc(16);
    try {
      if (!this.m.FPDFPageObj_GetBounds(h, b, b + 4, b + 8, b + 12)) return null;
      const dv = new DataView(this.heap().buffer);
      return [dv.getFloat32(b, true), dv.getFloat32(b + 4, true), dv.getFloat32(b + 8, true), dv.getFloat32(b + 12, true)];
    } finally {
      this.free(b);
    }
  }

  private fail(code: string, message: string): EditWorkerError {
    return new EditWorkerError(code, `${message} (PDFium error ${this.m.FPDF_GetLastError()})`);
  }

  // Always take a fresh view: memory growth replaces the underlying buffer.
  private heap(): Uint8Array {
    const p = this.m.pdfium;
    if (p.HEAPU8 && p.HEAPU8.byteLength > 0) return p.HEAPU8;
    const mem = p.wasmMemory ?? p.wasmExports.memory;
    if (mem) return new Uint8Array(mem.buffer);
    throw new EditWorkerError("internal", "PDFium heap is not accessible");
  }

  private malloc(size: number): number {
    const ptr = this.m.pdfium.wasmExports.malloc(Math.max(1, size));
    if (!ptr) throw new EditWorkerError("internal", `Out of memory allocating ${size} bytes`);
    return ptr;
  }

  private free(ptr: number): void {
    if (ptr) this.m.pdfium.wasmExports.free(ptr);
  }
}

function hasPdfHeader(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length - 5, 1024);
  for (let i = 0; i <= end; i++) {
    if (bytes[i] === 0x25 && bytes[i + 1] === 0x50 && bytes[i + 2] === 0x44 && bytes[i + 3] === 0x46 && bytes[i + 4] === 0x2d) {
      return true;
    }
  }
  return false;
}
