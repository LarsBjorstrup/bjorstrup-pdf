// Måler samspil PDFium (redigering) <-> PDF.js (visning): koordinater, genindlæsning og fortryd-omkostning.
import fs from 'node:fs'; import { createRequire } from 'node:module';
import { init } from '@embedpdf/pdfium';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
const require = createRequire(import.meta.url);
const m = await init({ wasmBinary: fs.readFileSync(require.resolve('@embedpdf/pdfium/pdfium.wasm')) }); m.PDFiumExt_Init();
const P = m.pdfium; const heap = () => new Uint8Array(P.wasmExports.memory.buffer);
const t0 = () => performance.now();
function load(bytes) { const p = P.wasmExports.malloc(bytes.length); heap().set(bytes, p); const d = m.FPDF_LoadMemDocument(p, bytes.length, ''); return { d, p }; }
function save(d, flags) { const w = m.PDFiumExt_OpenFileWriter(); const ok = flags == null ? m.PDFiumExt_SaveAsCopy(d, w) : m.FPDF_SaveAsCopy(d, w, flags);
  const n = m.PDFiumExt_GetFileWriterSize(w); const b = P.wasmExports.malloc(n); m.PDFiumExt_GetFileWriterData(w, b, n); const out = heap().slice(b, b + n); P.wasmExports.free(b); m.PDFiumExt_CloseFileWriter(w); return out; }
function bounds(o) { const f = P.wasmExports.malloc(16); m.FPDFPageObj_GetBounds(o, f, f + 4, f + 8, f + 12); const r = [0,1,2,3].map(i => P.getValue(f + 4*i, 'float')); P.wasmExports.free(f); return r; }
function objText(o, tp) { const n = m.FPDFTextObj_GetText(o, tp, 0, 0); if (n <= 2) return ''; const b = P.wasmExports.malloc(n); m.FPDFTextObj_GetText(o, tp, b, n); const s = P.UTF16ToString(b); P.wasmExports.free(b); return s; }
const res = {};
const src = new Uint8Array(fs.readFileSync('korpus/07-stor-60-sider.pdf'));
// 1) PDFium: åbn, ret linje på side 30, flyt billede, gem (fuld/inkrementel)
let t = t0(); const { d } = load(src); res.pdfium_aabn_ms = +(t0() - t).toFixed(1);
for (const rot of [0, 1]) {
  const pg = m.FPDF_LoadPage(d, 29); if (rot) m.FPDFPage_SetRotation(pg, 1);
  const tp = m.FPDFText_LoadPage(pg); const n = m.FPDFPage_CountObjects(pg);
  for (let i = 0; i < n; i++) { const o = m.FPDFPage_GetObject(pg, i); if (m.FPDFPageObj_GetType(o) === 1 && objText(o, tp).includes('linje 5 ')) { res['pdfium_bounds_linje5_rot' + rot*90] = bounds(o).map(v => +v.toFixed(2)); break; } }
  if (rot) { m.FPDFPage_GenerateContent(pg); } m.FPDFText_ClosePage(tp); m.FPDF_ClosePage(pg);
}
t = t0(); const pg = m.FPDF_LoadPage(d, 29); const n = m.FPDFPage_CountObjects(pg);
for (let i = 0; i < n; i++) { const o = m.FPDFPage_GetObject(pg, i); if (m.FPDFPageObj_GetType(o) === 3) { m.FPDFPageObj_Transform(o, 1, 0, 0, 1, -100, 200); break; } }
m.FPDFPage_GenerateContent(pg); m.FPDF_ClosePage(pg); res.pdfium_ret_og_generate_ms = +(t0() - t).toFixed(1);
t = t0(); const full = save(d); res.gem_fuld_ms = +(t0() - t).toFixed(1); res.gem_fuld_bytes = full.length;
t = t0(); const inkr = save(d, 1); res.gem_inkr_ms = +(t0() - t).toFixed(1); res.gem_inkr_bytes = inkr.length; res.original_bytes = src.length;
// 2) PDF.js: genindlæs fra bytes og find samme linje
async function pdfjsLoad(bytes) { const s = t0(); const doc = await pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: false, disableFontFace: true }).promise; const p = await doc.getPage(30); await p.getTextContent(); return { doc, p, ms: +(t0() - s).toFixed(1) }; }
const a = await pdfjsLoad(src); res.pdfjs_aabn_original_ms = a.ms;
const b = await pdfjsLoad(full); res.pdfjs_genindlaes_efter_ret_ms = b.ms; res.pdfjs_rotation_s30 = b.p.rotate;
const tc = await b.p.getTextContent(); const it = tc.items.find(x => x.str && x.str.includes('linje 5 '));
res.pdfjs_linje5_transform = it && it.transform.map(v => +v.toFixed(2)); res.pdfjs_linje5_bredde = it && +it.width.toFixed(2);
// koordinatomregning: PDF-punkt -> skærm (scale 1.5) med PDF.js viewport; sammenlign
const vp = b.p.getViewport({ scale: 1.5 }); const bb = res.pdfium_bounds_linje5_rot90;
res.viewport_rot90_hjoerner_px = bb && [vp.convertToViewportPoint(bb[0], bb[1]), vp.convertToViewportPoint(bb[2], bb[3])].map(p => p.map(v => +v.toFixed(1)));
res.tilbage_til_pdf = res.viewport_rot90_hjoerner_px && res.viewport_rot90_hjoerner_px.map(p => vp.convertToPdfPoint(p[0], p[1]).map(v => +v.toFixed(2)));
// 3) Fortryd som byte-øjebliksbillede: genåbn fuld kopi i PDFium
t = t0(); const r2 = load(full); res.pdfium_genaabn_snapshot_ms = +(t0() - t).toFixed(1); m.FPDF_CloseDocument(r2.d);
await (a.doc.destroy?.() ?? a.doc.cleanup?.()); await (b.doc.destroy?.() ?? b.doc.cleanup?.()); m.FPDF_CloseDocument(d);
fs.writeFileSync('ud/07-stor-efter-ret.pdf', full);
console.log(JSON.stringify(res, null, 1));
