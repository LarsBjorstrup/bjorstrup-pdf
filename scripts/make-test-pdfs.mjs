// Genererer syntetiske test-PDF'er (aldrig rigtige brugerfiler) i tests/fixtures/.
import { PDFDocument, StandardFonts, degrees, PDFName, PDFString, PDFArray, rgb } from "pdf-lib";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";

const out = path.resolve("tests/fixtures");
mkdirSync(out, { recursive: true });

async function textDoc(pages, label) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i++) {
    const p = doc.addPage([595, 842]);
    p.drawText(`${label} page ${i}`, { x: 60, y: 780, size: 20, font });
    p.drawText(`Lorem ipsum folio sample text on page ${i}.`, { x: 60, y: 740, size: 12, font });
    if (i % 50 === 0) p.drawText(`Needle marker ${i}`, { x: 60, y: 700, size: 12, font });
  }
  return doc;
}

// 1) Lille dokument
const small = await textDoc(5, "Small");
writeFileSync(path.join(out, "small.pdf"), await small.save());

// 2) Stort dokument (600 sider)
const large = await textDoc(600, "Large");
writeFileSync(path.join(out, "large-600.pdf"), await large.save());

// 3) Roteret side og CropBox med origo forskelligt fra 0
const geo = await PDFDocument.create();
const f = await geo.embedFont(StandardFonts.Helvetica);
const p1 = geo.addPage([595, 842]); p1.drawText("Normal page. Signature:", { x: 60, y: 200, size: 14, font: f });
const p2 = geo.addPage([595, 842]); p2.setRotation(degrees(90)); p2.drawText("Rotated 90 page. Signature:", { x: 60, y: 200, size: 14, font: f });
const p3 = geo.addPage([800, 1000]); p3.setCropBox(100, 150, 595, 842); p3.drawText("CropBox offset page. Signature:", { x: 160, y: 300, size: 14, font: f });
const p4 = geo.addPage([800, 1000]); p4.setCropBox(100, 150, 595, 842); p4.setRotation(degrees(270)); p4.drawText("CropBox + rotate 270. Signature:", { x: 160, y: 300, size: 14, font: f });
writeFileSync(path.join(out, "geometry.pdf"), await geo.save());

// 4) Formular med usigneret underskriftsfelt
const form = await PDFDocument.create();
const ff = await form.embedFont(StandardFonts.Helvetica);
const fp = form.addPage([595, 842]);
fp.drawText("Application form", { x: 60, y: 780, size: 20, font: ff });
fp.drawText("Name:", { x: 60, y: 700, size: 12, font: ff });
const tf = form.getForm().createTextField("name"); tf.addToPage(fp, { x: 110, y: 692, width: 200, height: 20 });
fp.drawText("Signature:", { x: 60, y: 200, size: 12, font: ff });
fp.drawRectangle({ x: 130, y: 180, width: 220, height: 50, borderColor: rgb(0.6, 0.6, 0.6), borderWidth: 0.5 });
const ctx = form.context;
const sigWidget = ctx.obj({ Type: "Annot", Subtype: "Widget", FT: "Sig", T: PDFString.of("Signature1"), Rect: [130, 180, 350, 230], F: 4, P: fp.ref });
const sigRef = ctx.register(sigWidget);
fp.node.set(PDFName.of("Annots"), (fp.node.lookup(PDFName.of("Annots")) ?? ctx.obj([])));
fp.node.lookup(PDFName.of("Annots"), PDFArray).push(sigRef);
form.getForm().acroForm.addField(sigRef);
writeFileSync(path.join(out, "form-signature.pdf"), await form.save());

// 5) Adgangskodebeskyttet (qpdf, AES-256, bruger-kode "folio-test")
if (existsSync("/usr/bin/qpdf")) {
  execFileSync("qpdf", ["--encrypt", "folio-test", "folio-owner", "256", "--", path.join(out, "small.pdf"), path.join(out, "password.pdf")]);
} else {
  console.warn("qpdf mangler: password.pdf ikke genereret");
}
console.log("Fixtures skrevet til", out);
