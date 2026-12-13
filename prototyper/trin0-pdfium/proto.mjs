#!/usr/bin/env node
// Prototype: PDF-redigering med @embedpdf/pdfium (PDFium wasm)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { init } from '@embedpdf/pdfium';

const require = createRequire(import.meta.url);

const OBJ_TYPES = { 0: 'unknown', 1: 'text', 2: 'path', 3: 'image', 4: 'shading', 5: 'form' };
const FPDF_INCREMENTAL = 1;
const FPDF_NO_INCREMENTAL = 2;
const FPDF_FONT_TRUETYPE = 2;
const DEJAVU_PATH = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';
const PDF_ERRORS = { 0: 'SUCCESS', 1: 'UNKNOWN', 2: 'FILE', 3: 'FORMAT', 4: 'PASSWORD', 5: 'SECURITY', 6: 'PAGE' };

// ---------------------------------------------------------------- CLI-args
function parseArgs(argv) {
  const positional = [];
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        opts[key] = next;
        i++;
      } else {
        opts[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, opts };
}

// ---------------------------------------------------------------- Log
class StepLog {
  constructor(command) {
    this.command = command;
    this.started = new Date().toISOString();
    this.steps = [];
  }
  run(name, fn, { summarize } = {}) {
    const t0 = performance.now();
    const entry = { step: name, ok: false, ms: 0 };
    try {
      const result = fn();
      entry.ok = true;
      if (result !== undefined) entry.result = summarize ? summarize(result) : result;
      return result;
    } catch (err) {
      entry.error = err?.message ?? String(err);
      if (err?.details) entry.details = err.details;
      return undefined;
    } finally {
      entry.ms = +(performance.now() - t0).toFixed(3);
      this.steps.push(entry);
    }
  }
  async runAsync(name, fn, { summarize } = {}) {
    const t0 = performance.now();
    const entry = { step: name, ok: false, ms: 0 };
    try {
      const result = await fn();
      entry.ok = true;
      if (result !== undefined) entry.result = summarize ? summarize(result) : result;
      return result;
    } catch (err) {
      entry.error = err?.message ?? String(err);
      return undefined;
    } finally {
      entry.ms = +(performance.now() - t0).toFixed(3);
      this.steps.push(entry);
    }
  }
  toJSON() {
    return {
      command: this.command,
      started: this.started,
      ok: this.steps.every((s) => s.ok),
      failedSteps: this.steps.filter((s) => !s.ok).map((s) => s.step),
      steps: this.steps,
    };
  }
}

function fail(msg, details) {
  const e = new Error(msg);
  if (details) e.details = details;
  throw e;
}

const docSummary = (h) => ({ doc: h.doc, bytes: h.size });

// ---------------------------------------------------------------- PDFium-wrapper
class Pdfium {
  constructor(m) {
    this.m = m;
    this.p = m.pdfium;
    this.ex = m.pdfium.wasmExports;
  }

  static async create() {
    const wasmPath = require.resolve('@embedpdf/pdfium/pdfium.wasm');
    const wasmBinary = fs.readFileSync(wasmPath);
    const m = await init({ wasmBinary });
    m.PDFiumExt_Init();
    return new Pdfium(m);
  }

  // Hent altid et frisk view – bufferen kan blive udskiftet ved memory growth.
  heapU8() {
    const p = this.p;
    if (p.HEAPU8 && p.HEAPU8.byteLength > 0) return p.HEAPU8;
    if (p.wasmMemory?.buffer) return new Uint8Array(p.wasmMemory.buffer);
    if (this.ex?.memory?.buffer) return new Uint8Array(this.ex.memory.buffer);
    throw new Error('Kan ikke finde wasm-heap (HEAPU8/wasmMemory/wasmExports.memory)');
  }

  malloc(size) {
    const ptr = this.ex.malloc(Math.max(1, size));
    if (!ptr) throw new Error(`malloc(${size}) fejlede`);
    return ptr;
  }

  free(ptr) {
    if (ptr) this.ex.free(ptr);
  }

  // Kør fn med midlertidig buffer, som altid frigøres.
  withBuf(size, fn) {
    const ptr = this.malloc(size);
    try {
      return fn(ptr);
    } finally {
      this.free(ptr);
    }
  }

  copyIn(bytes) {
    const ptr = this.malloc(bytes.length);
    this.heapU8().set(bytes, ptr);
    return ptr;
  }

  copyOut(ptr, len) {
    return Buffer.from(this.heapU8().slice(ptr, ptr + len));
  }

  getF32(ptr) {
    return this.p.getValue(ptr, 'float');
  }

  // UTF-16LE nul-termineret streng i malloc-buffer (kalderen skal frigøre).
  allocUTF16(str) {
    const bytes = (str.length + 1) * 2;
    const ptr = this.malloc(bytes);
    this.p.stringToUTF16(str, ptr, bytes);
    return ptr;
  }

  readUTF16(ptr, byteLen) {
    if (byteLen <= 2) return '';
    return this.p.UTF16ToString(ptr, byteLen);
  }

  readCString(ptr, byteLen) {
    if (byteLen <= 1) return '';
    const raw = this.copyOut(ptr, byteLen);
    const end = raw.indexOf(0);
    return raw.subarray(0, end >= 0 ? end : raw.length).toString('utf8');
  }

  lastError() {
    const code = this.m.FPDF_GetLastError();
    return { code, name: PDF_ERRORS[code] ?? 'UNKNOWN' };
  }

  // ---- dokument
  openDocument(bytes, password) {
    const ptr = this.copyIn(bytes);
    const doc = this.m.FPDF_LoadMemDocument(ptr, bytes.length, password ?? '');
    if (!doc) {
      const err = this.lastError();
      this.free(ptr);
      fail(`FPDF_LoadMemDocument fejlede: ${err.name} (${err.code})`, err);
    }
    // Bufferen holdes i live indtil closeDocument.
    return { doc, dataPtr: ptr, size: bytes.length, pages: new Map(), textPages: new Map(), extraPtrs: [] };
  }

  closeDocument(h) {
    if (!h) return;
    for (const tp of h.textPages.values()) if (tp) this.m.FPDFText_ClosePage(tp);
    h.textPages.clear();
    for (const pg of h.pages.values()) if (pg) this.m.FPDF_ClosePage(pg);
    h.pages.clear();
    if (h.doc) this.m.FPDF_CloseDocument(h.doc);
    h.doc = 0;
    this.free(h.dataPtr);
    h.dataPtr = 0;
    for (const p of h.extraPtrs) this.free(p);
    h.extraPtrs = [];
  }

  pageCount(h) {
    return this.m.FPDF_GetPageCount(h.doc);
  }

  page(h, index) {
    if (h.pages.has(index)) return h.pages.get(index);
    const pg = this.m.FPDF_LoadPage(h.doc, index);
    if (!pg) fail(`FPDF_LoadPage(${index}) fejlede`, this.lastError());
    h.pages.set(index, pg);
    return pg;
  }

  textPage(h, index, { fresh = false } = {}) {
    if (fresh && h.textPages.has(index)) {
      const old = h.textPages.get(index);
      if (old) this.m.FPDFText_ClosePage(old);
      h.textPages.delete(index);
    }
    if (h.textPages.has(index)) return h.textPages.get(index);
    const tp = this.m.FPDFText_LoadPage(this.page(h, index));
    if (!tp) fail(`FPDFText_LoadPage(${index}) fejlede`);
    h.textPages.set(index, tp);
    return tp;
  }

  // ---- sideobjekter
  bounds(obj) {
    return this.withBuf(16, (b) => {
      const ok = this.m.FPDFPageObj_GetBounds(obj, b, b + 4, b + 8, b + 12);
      if (!ok) return null;
      return {
        left: this.getF32(b),
        bottom: this.getF32(b + 4),
        right: this.getF32(b + 8),
        top: this.getF32(b + 12),
      };
    });
  }

  // FS_MATRIX = 6 x float (a b c d e f)
  matrix(obj) {
    return this.withBuf(24, (b) => {
      const ok = this.m.FPDFPageObj_GetMatrix(obj, b);
      if (!ok) return null;
      const v = [];
      for (let i = 0; i < 6; i++) v.push(this.getF32(b + i * 4));
      return { a: v[0], b: v[1], c: v[2], d: v[3], e: v[4], f: v[5] };
    });
  }

  setMatrix(obj, mx) {
    return this.withBuf(24, (b) => {
      [mx.a, mx.b, mx.c, mx.d, mx.e, mx.f].forEach((v, i) => this.p.setValue(b + i * 4, v, 'float'));
      return !!this.m.FPDFPageObj_SetMatrix(obj, b);
    });
  }

  textObjText(obj, textPage) {
    const len = this.m.FPDFTextObj_GetText(obj, textPage, 0, 0);
    if (!len) return '';
    return this.withBuf(len, (b) => {
      const got = this.m.FPDFTextObj_GetText(obj, textPage, b, len);
      return this.readUTF16(b, got);
    });
  }

  setText(obj, str) {
    const ptr = this.allocUTF16(str);
    try {
      return !!this.m.FPDFText_SetText(obj, ptr);
    } finally {
      this.free(ptr);
    }
  }

  fontInfo(obj) {
    const info = { fontName: null, embedded: null, fontSize: null };
    const font = this.m.FPDFTextObj_GetFont(obj);
    if (font) {
      const n = this.m.FPDFFont_GetBaseFontName(font, 0, 0);
      if (n > 0) info.fontName = this.withBuf(n, (b) => this.readCString(b, this.m.FPDFFont_GetBaseFontName(font, b, n)));
      // I denne build: FPDFFont_GetIsEmbedded(font) -> int (1/0, -1 ved fejl)
      const emb = this.m.FPDFFont_GetIsEmbedded(font);
      info.embedded = emb < 0 ? null : emb === 1;
    }
    const size = this.withBuf(4, (b) => (this.m.FPDFTextObj_GetFontSize(obj, b) ? this.getF32(b) : null));
    info.fontSize = size == null ? null : +size.toFixed(3);
    return info;
  }

  describeObject(obj, textPage) {
    const t = this.m.FPDFPageObj_GetType(obj);
    const d = {
      type: OBJ_TYPES[t] ?? `type${t}`,
      typeCode: t,
      bounds: round(this.bounds(obj)),
      matrix: round(this.matrix(obj)),
      mcid: this.m.FPDFPageObj_GetMarkedContentID(obj),
    };
    if (t === 1) {
      d.text = textPage ? this.textObjText(obj, textPage) : null;
      Object.assign(d, this.fontInfo(obj));
    }
    // Rekursér ind i form-XObjects hvis build'et eksporterer funktionerne
    if (t === 5 && typeof this.m.FPDFFormObj_CountObjects === 'function') {
      const n = this.m.FPDFFormObj_CountObjects(obj);
      d.children = [];
      for (let i = 0; i < n; i++) {
        const c = this.m.FPDFFormObj_GetObject(obj, i);
        if (c) d.children.push({ index: i, ...this.describeObject(c, textPage) });
      }
    }
    return d;
  }

  listPage(h, pageIndex) {
    const pg = this.page(h, pageIndex);
    let tp = 0;
    try {
      tp = this.textPage(h, pageIndex);
    } catch {
      tp = 0;
    }
    const n = this.m.FPDFPage_CountObjects(pg);
    const objects = [];
    for (let i = 0; i < n; i++) {
      const obj = this.m.FPDFPage_GetObject(pg, i);
      if (!obj) {
        objects.push({ index: i, error: 'FPDFPage_GetObject returnerede 0' });
        continue;
      }
      try {
        objects.push({ index: i, ...this.describeObject(obj, tp) });
      } catch (e) {
        objects.push({ index: i, error: e.message });
      }
    }
    return objects;
  }

  listAll(h) {
    const pages = [];
    const count = this.pageCount(h);
    for (let i = 0; i < count; i++) {
      try {
        pages.push({ page: i + 1, objectCount: this.m.FPDFPage_CountObjects(this.page(h, i)), objects: this.listPage(h, i) });
      } catch (e) {
        pages.push({ page: i + 1, error: e.message });
      }
    }
    return pages;
  }

  // ---- gem
  save(h, mode) {
    const w = this.m.PDFiumExt_OpenFileWriter();
    if (!w) fail('PDFiumExt_OpenFileWriter returnerede 0');
    try {
      let ok;
      let via;
      if (mode === 'full') {
        via = 'PDFiumExt_SaveAsCopy';
        ok = this.m.PDFiumExt_SaveAsCopy(h.doc, w);
        if (!ok) {
          via = 'FPDF_SaveAsCopy(FPDF_NO_INCREMENTAL) [fallback]';
          ok = this.m.FPDF_SaveAsCopy(h.doc, w, FPDF_NO_INCREMENTAL);
        }
      } else {
        via = 'FPDF_SaveAsCopy(FPDF_INCREMENTAL)';
        ok = this.m.FPDF_SaveAsCopy(h.doc, w, FPDF_INCREMENTAL);
      }
      if (!ok) fail(`${via} fejlede (retur ${ok})`, { lastError: this.lastError() });
      const size = this.m.PDFiumExt_GetFileWriterSize(w);
      if (!size) fail(`${via}: writer er tom`);
      const bytes = this.withBuf(size, (b) => {
        const copied = this.m.PDFiumExt_GetFileWriterData(w, b, size);
        return this.copyOut(b, copied || size);
      });
      return { via, returnValue: ok, size, bytes };
    } finally {
      this.m.PDFiumExt_CloseFileWriter(w);
    }
  }
}

function round(o, digits = 3) {
  if (!o) return o;
  const r = {};
  for (const [k, v] of Object.entries(o)) r[k] = typeof v === 'number' ? +v.toFixed(digits) : v;
  return r;
}

function findObjects(pdf, h, predicate, { exclude = new Set(), limit = Infinity } = {}) {
  const found = [];
  const count = pdf.pageCount(h);
  for (let p = 0; p < count && found.length < limit; p++) {
    const pg = pdf.page(h, p);
    const n = pdf.m.FPDFPage_CountObjects(pg);
    for (let i = 0; i < n && found.length < limit; i++) {
      const obj = pdf.m.FPDFPage_GetObject(pg, i);
      if (obj && !exclude.has(obj) && predicate(obj, p, i)) found.push({ pageIndex: p, objIndex: i, obj });
    }
  }
  return found;
}

function writeOut(file, bytes) {
  fs.writeFileSync(file, bytes);
  return { file: path.resolve(file), bytes: bytes.length };
}

// Genåbn en gemt fil og tjek tekster/antal objekter.
function verifySaved(pdf, file, password, expectTexts) {
  const h = pdf.openDocument(fs.readFileSync(file), password);
  try {
    const pages = pdf.listAll(h);
    const texts = [];
    let objects = 0;
    const collect = (objs) => {
      for (const o of objs ?? []) {
        objects++;
        if (o.type === 'text' && o.text) texts.push(o.text);
        if (o.children) collect(o.children);
      }
    };
    for (const p of pages) collect(p.objects);
    const found = {};
    for (const t of expectTexts) found[t] = texts.some((x) => x.includes(t));
    return {
      pages: pages.length,
      objects,
      imagesOnPage1: (pages[0]?.objects ?? []).filter((o) => o.type === 'image').length,
      expectedTextsFound: found,
    };
  } finally {
    pdf.closeDocument(h);
  }
}

// ---------------------------------------------------------------- kommandoer
async function cmdList(pdf, log, file, opts) {
  const bytes = log.run('readFile', () => fs.readFileSync(file), { summarize: (b) => ({ bytes: b.length }) });
  if (!bytes) return null;
  const h = log.run('FPDF_LoadMemDocument', () => pdf.openDocument(bytes, opts.password), { summarize: docSummary });
  if (!h) return null;
  try {
    const pageCount = log.run('FPDF_GetPageCount', () => pdf.pageCount(h));
    const pages = log.run('listObjects', () => pdf.listAll(h), { summarize: (p) => ({ pages: p.length }) });
    return { file: path.resolve(file), pageCount, pages };
  } finally {
    log.run('closeDocument', () => pdf.closeDocument(h));
  }
}

async function cmdEdit(pdf, log, file, prefix, opts) {
  const findStr = typeof opts.find === 'string' ? opts.find : null;
  const replaceStr = typeof opts.replace === 'string' ? opts.replace : 'RETTET tekstlinje æøå';
  const helvText = 'Ny tekst Helvetica';
  const dejavuText = 'Ny tekst DejaVu æøå ÆØÅ';
  const changedPages = new Set();
  const added = new Set();

  const bytes = log.run('readFile', () => fs.readFileSync(file), { summarize: (b) => ({ bytes: b.length }) });
  if (!bytes) return null;
  const h = log.run('FPDF_LoadMemDocument', () => pdf.openDocument(bytes, opts.password), { summarize: docSummary });
  if (!h) return null;

  try {
    const pageCount = log.run('FPDF_GetPageCount', () => {
      const n = pdf.pageCount(h);
      if (n < 1) fail('Dokumentet har ingen sider');
      return n;
    });
    if (!pageCount) return null;

    const images =
      log.run('findImages', () => findObjects(pdf, h, (o) => pdf.m.FPDFPageObj_GetType(o) === 3, { limit: 2 }), {
        summarize: (r) => r.map(({ pageIndex, objIndex }) => ({ page: pageIndex + 1, objIndex })),
      }) ?? [];

    // 1) flyt første billede 50pt til højre og 30pt ned
    log.run('moveFirstImage', () => {
      if (!images[0]) return { skipped: 'ingen billeder i dokumentet' };
      const { obj, pageIndex, objIndex } = images[0];
      const before = round(pdf.bounds(obj));
      pdf.m.FPDFPageObj_Transform(obj, 1, 0, 0, 1, 50, -30);
      const after = round(pdf.bounds(obj));
      changedPages.add(pageIndex);
      const dx = after.left - before.left;
      const dy = after.bottom - before.bottom;
      if (Math.abs(dx - 50) > 0.01 || Math.abs(dy + 30) > 0.01) fail('Bounds flyttede sig ikke som forventet', { before, after });
      return { page: pageIndex + 1, objIndex, before, after, matrixAfter: round(pdf.matrix(obj)) };
    });

    // 2) slet andet billede
    log.run('deleteSecondImage', () => {
      if (!images[1]) return { skipped: 'intet andet billede – intet slettet' };
      const { obj, pageIndex, objIndex } = images[1];
      const pg = pdf.page(h, pageIndex);
      const countBefore = pdf.m.FPDFPage_CountObjects(pg);
      const removed = pdf.m.FPDFPage_RemoveObject(pg, obj);
      if (!removed) fail('FPDFPage_RemoveObject returnerede false');
      pdf.m.FPDFPageObj_Destroy(obj);
      changedPages.add(pageIndex);
      return { page: pageIndex + 1, objIndex, removeReturn: removed, countBefore, countAfter: pdf.m.FPDFPage_CountObjects(pg) };
    });

    const page0 = pdf.page(h, 0);

    // 3a) Helvetica (standardfont)
    log.run('addTextHelvetica', () => {
      const obj = pdf.m.FPDFPageObj_NewTextObj(h.doc, 'Helvetica', 12);
      if (!obj) fail('FPDFPageObj_NewTextObj returnerede 0');
      if (!pdf.setText(obj, helvText)) {
        pdf.m.FPDFPageObj_Destroy(obj);
        fail('FPDFText_SetText fejlede');
      }
      pdf.m.FPDFPageObj_Transform(obj, 1, 0, 0, 1, 72, 72);
      pdf.m.FPDFPage_InsertObject(page0, obj);
      added.add(obj);
      changedPages.add(0);
      return { obj, text: helvText, bounds: round(pdf.bounds(obj)), ...pdf.fontInfo(obj) };
    });

    // 3b) DejaVuSans TTF (CID)
    log.run('addTextDejaVu', () => {
      const ttf = fs.readFileSync(DEJAVU_PATH);
      const fontPtr = pdf.copyIn(ttf);
      h.extraPtrs.push(fontPtr); // holdes i live til dokumentet lukkes
      const font = pdf.m.FPDFText_LoadFont(h.doc, fontPtr, ttf.length, FPDF_FONT_TRUETYPE, true);
      if (!font) fail('FPDFText_LoadFont returnerede 0', pdf.lastError());
      try {
        const obj = pdf.m.FPDFPageObj_CreateTextObj(h.doc, font, 12);
        if (!obj) fail('FPDFPageObj_CreateTextObj returnerede 0');
        if (!pdf.setText(obj, dejavuText)) {
          pdf.m.FPDFPageObj_Destroy(obj);
          fail('FPDFText_SetText fejlede');
        }
        pdf.m.FPDFPageObj_Transform(obj, 1, 0, 0, 1, 72, 100);
        pdf.m.FPDFPage_InsertObject(page0, obj);
        added.add(obj);
        changedPages.add(0);
        return { obj, font, fontBytes: ttf.length, text: dejavuText, bounds: round(pdf.bounds(obj)), ...pdf.fontInfo(obj) };
      } finally {
        pdf.m.FPDFFont_Close(font); // tekstobjektet holder sin egen reference
      }
    });

    // 4) ret eksisterende tekstlinje (nye objekter udelukkes)
    log.run('replaceText', () => {
      let original = null;
      const hits = findObjects(
        pdf,
        h,
        (o, p) => {
          if (pdf.m.FPDFPageObj_GetType(o) !== 1) return false;
          const txt = pdf.textObjText(o, pdf.textPage(h, p));
          if (findStr === null || txt.includes(findStr)) {
            original = txt;
            return true;
          }
          return false;
        },
        { exclude: added, limit: 1 }
      );
      if (!hits.length) fail(findStr === null ? 'Ingen tekstobjekter fundet' : `Intet tekstobjekt indeholder "${findStr}"`);
      const { obj, pageIndex, objIndex } = hits[0];
      const fi = pdf.fontInfo(obj);
      const ok = pdf.setText(obj, replaceStr);
      if (!ok) fail('FPDFText_SetText returnerede false');
      changedPages.add(pageIndex);
      const warnings = [];
      if (fi.embedded) warnings.push('Fonten er indlejret (evt. subset) – nye tegn kan mangle glyffer');
      return { page: pageIndex + 1, objIndex, find: findStr, original, replacement: replaceStr, setTextReturn: ok, font: fi, warnings };
    });

    // 5) GenerateContent på ændrede sider
    for (const p of [...changedPages].sort((a, b) => a - b)) {
      log.run(`FPDFPage_GenerateContent(page ${p + 1})`, () => {
        const ok = pdf.m.FPDFPage_GenerateContent(pdf.page(h, p));
        if (!ok) fail('FPDFPage_GenerateContent returnerede false');
        return { returnValue: ok };
      });
    }

    // Kontrol: frisk text page efter GenerateContent
    log.run('verifyInMemoryText', () => {
      const tp = pdf.textPage(h, 0, { fresh: true });
      const n = pdf.m.FPDFText_CountChars(tp);
      const all = n > 0 ? pdf.withBuf((n + 1) * 2, (b) => pdf.readUTF16(b, pdf.m.FPDFText_GetText(tp, 0, n, b) * 2)) : '';
      return { page1Chars: n, containsHelvetica: all.includes(helvText), containsDejaVu: all.includes(dejavuText) };
    });

    // 6) gem fuld og inkrementelt
    const fullFile = `${prefix}-fuld.pdf`;
    const incrFile = `${prefix}-inkr.pdf`;
    const full = log.run('saveFull', () => {
      const r = pdf.save(h, 'full');
      return { via: r.via, returnValue: r.returnValue, ...writeOut(fullFile, r.bytes) };
    });
    const incr = log.run('saveIncremental', () => {
      const r = pdf.save(h, 'incremental');
      const originalIsPrefix = r.bytes.length >= bytes.length && Buffer.compare(r.bytes.subarray(0, bytes.length), bytes) === 0;
      return {
        via: r.via,
        returnValue: r.returnValue,
        originalBytes: bytes.length,
        appendedBytes: r.bytes.length - bytes.length,
        originalIsPrefix,
        ...writeOut(incrFile, r.bytes),
      };
    });

    const expect = [helvText, dejavuText, replaceStr];
    if (full) log.run('verifyFull', () => verifySaved(pdf, fullFile, opts.password, expect));
    if (incr) log.run('verifyIncremental', () => verifySaved(pdf, incrFile, opts.password, expect));

    return { outputs: { full: full ? fullFile : null, incremental: incr ? incrFile : null } };
  } finally {
    log.run('closeDocument', () => pdf.closeDocument(h));
  }
}

function compareLists(a, b) {
  const diffs = [];
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i];
    const y = b[i];
    if (!x || !y) {
      diffs.push({ index: i, before: x ?? null, after: y ?? null });
      continue;
    }
    for (const k of ['type', 'text', 'fontName', 'mcid']) {
      if (x[k] !== y[k]) diffs.push({ index: i, field: k, before: x[k], after: y[k] });
    }
    for (const k of ['bounds', 'matrix']) {
      const bx = x[k] ?? {};
      const by = y[k] ?? {};
      for (const kk of Object.keys({ ...bx, ...by })) {
        const missing = (bx[kk] == null) !== (by[kk] == null);
        if (missing || Math.abs(bx[kk] - by[kk]) > 0.01) diffs.push({ index: i, field: `${k}.${kk}`, before: bx[kk], after: by[kk] });
      }
    }
  }
  return { identical: diffs.length === 0, diffCount: diffs.length, diffs: diffs.slice(0, 50) };
}

async function cmdUndoTest(pdf, log, file, opts) {
  const bytes = log.run('readFile', () => fs.readFileSync(file), { summarize: (b) => ({ bytes: b.length }) });
  if (!bytes) return null;
  const h = log.run('FPDF_LoadMemDocument', () => pdf.openDocument(bytes, opts.password), { summarize: docSummary });
  if (!h) return null;
  const out = path.join(path.dirname(file), `${path.basename(file, path.extname(file))}-undo.pdf`);
  const summary = { output: out };

  try {
    const pg = log.run('FPDF_LoadPage(0)', () => pdf.page(h, 0));
    if (!pg) return summary;
    const before = log.run('listBefore', () => pdf.listPage(h, 0), { summarize: (l) => ({ objects: l.length }) });
    if (!before?.length) {
      log.run('selectObject', () => fail('Side 1 har ingen objekter'));
      return summary;
    }

    // Vælg første billede, ellers et objekt i midten (så indeks ≠ sidste)
    const target = log.run('selectObject', () => {
      let idx = before.findIndex((o) => o.type === 'image');
      if (idx < 0) idx = Math.floor((before.length - 1) / 2);
      const obj = pdf.m.FPDFPage_GetObject(pg, idx);
      if (!obj) fail('FPDFPage_GetObject returnerede 0');
      return { index: idx, obj, type: before[idx].type };
    });
    if (!target) return summary;
    const { index, obj } = target;

    // Fortryd sletning: Remove -> InsertObjectAtIndex på samme indeks
    const removed = log.run('FPDFPage_RemoveObject', () => {
      const ok = pdf.m.FPDFPage_RemoveObject(pg, obj);
      if (!ok) fail('RemoveObject returnerede false');
      return { returnValue: ok, countAfterRemove: pdf.m.FPDFPage_CountObjects(pg) };
    });
    if (removed) {
      log.run('FPDFPage_InsertObjectAtIndex', () => {
        const ok = pdf.m.FPDFPage_InsertObjectAtIndex(pg, obj, index);
        if (!ok) {
          pdf.m.FPDFPage_InsertObject(pg, obj); // undgå leak: indsæt sidst i stedet
          fail('InsertObjectAtIndex returnerede false – indsat sidst i stedet');
        }
        const back = pdf.m.FPDFPage_GetObject(pg, index);
        return { returnValue: ok, countAfterInsert: pdf.m.FPDFPage_CountObjects(pg), sameHandleAtIndex: back === obj };
      });
    }
    summary.afterRemoveInsert = log.run('compareAfterRemoveInsert', () => compareLists(before, pdf.listPage(h, 0)));

    // Fortryd transform: GetMatrix -> Transform -> SetMatrix(gammel)
    const oldMatrix = log.run('FPDFPageObj_GetMatrix', () => {
      const mx = pdf.matrix(obj);
      if (!mx) fail('GetMatrix fejlede');
      return mx;
    });
    log.run('FPDFPageObj_Transform', () => {
      pdf.m.FPDFPageObj_Transform(obj, 1, 0, 0, 1, 50, -30);
      return { matrixAfterTransform: round(pdf.matrix(obj)), boundsAfterTransform: round(pdf.bounds(obj)) };
    });
    if (oldMatrix) {
      log.run('FPDFPageObj_SetMatrix(old)', () => {
        const ok = pdf.setMatrix(obj, oldMatrix);
        if (!ok) fail('SetMatrix returnerede false');
        return { returnValue: ok, matrixRestored: round(pdf.matrix(obj)), boundsRestored: round(pdf.bounds(obj)) };
      });
    }
    summary.afterTransformUndo = log.run('compareAfterTransformUndo', () => compareLists(before, pdf.listPage(h, 0)));

    log.run('FPDFPage_GenerateContent', () => {
      const ok = pdf.m.FPDFPage_GenerateContent(pg);
      if (!ok) fail('GenerateContent returnerede false');
      return { returnValue: ok };
    });
    const saved = log.run('saveFull', () => {
      const r = pdf.save(h, 'full');
      return { via: r.via, returnValue: r.returnValue, ...writeOut(out, r.bytes) };
    });
    if (saved) {
      summary.savedVsOriginal = log.run('compareSavedFile', () => {
        const h2 = pdf.openDocument(fs.readFileSync(out), opts.password);
        try {
          return compareLists(before, pdf.listPage(h2, 0));
        } finally {
          pdf.closeDocument(h2);
        }
      });
    }
    summary.undoWorks = !!(
      summary.afterRemoveInsert?.identical &&
      summary.afterTransformUndo?.identical &&
      summary.savedVsOriginal?.identical
    );
    return summary;
  } finally {
    log.run('closeDocument', () => pdf.closeDocument(h));
  }
}

// ---------------------------------------------------------------- main
function usage() {
  return [
    'Brug:',
    '  node proto.mjs list <in.pdf> [--password x]',
    '  node proto.mjs edit <in.pdf> <out-prefix> [--password x] [--find "tekst"] [--replace "ny tekst"]',
    '  node proto.mjs undo-test <in.pdf> [--password x]',
  ].join('\n');
}

async function main() {
  const { positional, opts } = parseArgs(process.argv.slice(2));
  const [cmd, a1, a2] = positional;
  if (!cmd || !['list', 'edit', 'undo-test'].includes(cmd) || !a1 || (cmd === 'edit' && !a2)) {
    console.error(usage());
    process.exit(2);
  }
  if (opts.password === true) opts.password = '';

  const log = new StepLog(cmd);
  const pdf = await log.runAsync('init', () => Pdfium.create(), { summarize: () => ({ initialized: true }) });
  let result = null;
  if (pdf) {
    try {
      if (cmd === 'list') result = await cmdList(pdf, log, a1, opts);
      else if (cmd === 'edit') result = await cmdEdit(pdf, log, a1, a2, opts);
      else result = await cmdUndoTest(pdf, log, a1, opts);
    } catch (e) {
      log.steps.push({ step: 'uncaught', ok: false, ms: 0, error: e?.stack ?? String(e) });
    }
  }
  const out = { ...log.toJSON(), result };
  process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  process.exitCode = out.ok ? 0 : 1;
}

main().catch((e) => {
  process.stdout.write(JSON.stringify({ ok: false, fatal: e?.stack ?? String(e) }, null, 2) + '\n');
  process.exit(1);
});
