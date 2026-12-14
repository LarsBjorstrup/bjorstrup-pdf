import { EditWorkerError, type ApplyResult, type Bounds, type ObjInfo, type ObjType, type ProbeResult } from "../protocol";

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
  FPDFPageObj_GetType(obj: number): number;
  FPDFPageObj_GetBounds(obj: number, left: number, bottom: number, right: number, top: number): number;
  FPDFPageObj_Transform(obj: number, a: number, b: number, c: number, d: number, e: number, f: number): void;
  FPDFPageObj_GetClipPath(obj: number): number;
  FPDFPageObj_TransformClipPath(obj: number, a: number, b: number, c: number, d: number, e: number, f: number): void;
  FPDFPage_GenerateContent(page: number): number;
  PDFiumExt_OpenFileWriter(): number;
  FPDF_SaveAsCopy(doc: number, writer: number, flags: number): number;
  PDFiumExt_GetFileWriterSize(writer: number): number;
  PDFiumExt_GetFileWriterData(writer: number, buf: number, size: number): number | undefined;
  PDFiumExt_CloseFileWriter(writer: number): void;
}

interface Session {
  doc: number;
  buf: number;
  /** Loaded pages, least recently used first. */
  pages: Map<number, number>;
  /** Pages whose content was regenerated: their handles must stay valid, so they are never closed. */
  edited: Set<number>;
}

const FPDF_INCREMENTAL = 1;
/** RED-071 (Bossman 14.12.2026): Gem og Gem som skriver hele filen igen, så fjernet indhold er fysisk væk. */
const FPDF_NO_INCREMENTAL = 2;
/** #12: unedited pages beyond this many are closed again (wasm memory otherwise grows with every page listed). */
const MAX_LOADED_PAGES = 32;

/**
 * Object ids are `p<page>-o<index in the page object list>`. Moves never reorder the list and edited pages stay
 * loaded; an unedited page parses identically when loaded again, so ids stay valid after its page was closed.
 */
const ID_RE = /^p(\d+)-o(\d+)$/;
const objId = (page: number, z: number): string => `p${page}-o${z}`;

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
        signatures: m.FPDF_GetSignatureCount(doc),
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
    this.sessions.set(id, { doc, buf, pages: new Map(), edited: new Set() });
    return id;
  }

  listPage(sessionId: string, page: number): ObjInfo[] {
    const s = this.session(sessionId);
    const pg = this.page(s, page);
    const n = this.m.FPDFPage_CountObjects(pg);
    if (n < 0) throw this.fail("internal", "FPDFPage_CountObjects failed");
    const out: ObjInfo[] = [];
    for (let z = 0; z < n; z++) {
      const h = this.m.FPDFPage_GetObject(pg, z);
      if (h) out.push(this.describe(page, h, z));
    }
    return out;
  }

  translate(sessionId: string, id: string, dx: number, dy: number): ApplyResult {
    const m = this.m;
    const s = this.session(sessionId);
    const ref = ID_RE.exec(id);
    if (!ref) throw new EditWorkerError("internal", `Unknown object ${id}`);
    const page = Number(ref[1]);
    const z = Number(ref[2]);
    const pg = this.page(s, page);
    const n = m.FPDFPage_CountObjects(pg);
    const h = z < n ? m.FPDFPage_GetObject(pg, z) : 0;
    if (!h) throw new EditWorkerError("internal", `Object ${id} is no longer on page ${page + 1}`);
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
    if (!m.FPDFPage_GenerateContent(pg)) {
      shift(-dx, -dy);
      throw this.fail("internal", "FPDFPage_GenerateContent failed");
    }
    s.edited.add(page);
    return { changed: [this.describe(page, h, z)] };
  }

  save(sessionId: string): ArrayBuffer {
    return this.saveDoc(this.session(sessionId).doc, FPDF_INCREMENTAL);
  }

  /** v1.13 (RED-071): fuld omskrivning af et færdigt dokument (fx PDF.js' gemte udgave) til disk. */
  rewrite(bytes: Uint8Array, password?: string): ArrayBuffer {
    const m = this.m;
    const { doc, buf } = this.load(bytes, password);
    try {
      return this.saveDoc(doc, FPDF_NO_INCREMENTAL);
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
    for (const pg of s.pages.values()) this.m.FPDF_ClosePage(pg);
    s.pages.clear();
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
    }
  }

  private describe(page: number, h: number, z: number): ObjInfo {
    const type = objType(this.m.FPDFPageObj_GetType(h));
    const bounds = this.bounds(h);
    return {
      id: objId(page, z),
      page,
      z,
      type,
      bounds: bounds ?? [0, 0, 0, 0],
      editable: bounds !== null && type !== "shading" && type !== "unknown",
    };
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
