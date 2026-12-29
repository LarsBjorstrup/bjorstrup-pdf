// v1.26 gentest 1 (D24, D25): genererede PDF'er med signaturfelter i mange varianter.
// Objekter: 1 katalog, 2 sider, 3 side, 4 indhold, 5 skrift. Øvrige fra 6.

export interface SigPdf {
  fields?: string;
  annots?: string;
  objs?: Record<number, string>;
  /** Ekstra nøgler i kataloget. */
  cat?: string;
  /** Ekstra nøgler i /AcroForm. */
  form?: string;
  noForm?: boolean;
}

export const SIG = "<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /ByteRange [0 100 200 300] /Contents <3082" + "00".repeat(40) + "> /M (D:20261229170000Z) >>";
/** Signaturværdi uden /ByteRange, så kun gennemgangen af felterne kan finde den. */
export const SIG_NOBR = "<< /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /Contents <308200> >>";
export const WIDGET = " /Type /Annot /Subtype /Widget /Rect [72 300 272 360] /F 4 /P 3 0 R ";

export function sigPdf(o: SigPdf): Uint8Array {
  const content = "BT /F1 16 Tf 72 700 Td (Aftaletekst linje et) Tj ET BT /F1 16 Tf 72 600 Td (Anden linje i aftalen) Tj ET";
  const form = o.noForm ? "" : ` /AcroForm << /Fields [${o.fields ?? ""}] /SigFlags 3 ${o.form ?? ""} >>`;
  const objs: Record<number, string> = {
    1: `<< /Type /Catalog /Pages 2 0 R${form} ${o.cat ?? ""} >>`,
    2: "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    3: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> /Annots [${o.annots ?? ""}] >>`,
    4: `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    5: "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...o.objs,
  };
  const n = Math.max(...Object.keys(objs).map(Number)) + 1;
  let out = "%PDF-1.7\n";
  let xref = "0000000000 65535 f \n";
  for (let i = 1; i < n; i++) {
    if (objs[i] === undefined) { xref += "0000000000 65535 f \n"; continue; }
    xref += String(out.length).padStart(10, "0") + " 00000 n \n";
    out += `${i} 0 obj\n${objs[i]}\nendobj\n`;
  }
  out += `xref\n0 ${n}\n${xref}trailer\n<< /Size ${n} /Root 1 0 R >>\nstartxref\n${out.length}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}

/** Tilføjer en inkrementel opdatering. */
export function appendUpdate(base: Uint8Array, objs: Record<number, string>): Uint8Array {
  let out = Buffer.from(base).toString("latin1");
  const prev = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(out)![1];
  let size = Number(/\/Size (\d+)/.exec(out)![1]);
  let xref = "xref\n";
  for (const [k, v] of Object.entries(objs)) {
    xref += `${k} 1\n${String(out.length).padStart(10, "0")} 00000 n \n`;
    out += `${k} 0 obj\n${v}\nendobj\n`;
    size = Math.max(size, Number(k) + 1);
  }
  out += `${xref}trailer\n<< /Size ${size} /Root 1 0 R /Prev ${prev} >>\nstartxref\n${out.length}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}

export const childSigned = (sig = SIG) => sigPdf({ fields: "6 0 R", annots: "8 0 R", objs: {
  6: "<< /T (Gruppe) /Kids [8 0 R] >>", 7: sig, 8: `<< /FT /Sig /T (S1) /Parent 6 0 R /V 7 0 R${WIDGET}>>` } });

export const seedValue = () => sigPdf({ fields: "6 0 R", annots: "6 0 R", objs: {
  6: `<< /FT /Sig /T (S1) /SV << /Type /SV /Filter /Adobe.PPKLite /SubFilter [/adbe.pkcs7.detached] >>${WIDGET}>>` } });
