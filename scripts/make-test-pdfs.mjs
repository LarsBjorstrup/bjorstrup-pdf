// Genererer syntetiske, byte-identiske test-PDF'er (aldrig rigtige brugerfiler) i tests/fixtures/.
import { PDFDocument, PDFHexString, StandardFonts, degrees, PDFName, PDFString, PDFArray, rgb } from "pdf-lib";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../tests/fixtures");
const checksumFile = path.join(out, "sha256.txt");
mkdirSync(out, { recursive: true });

const FIXED_DATE = new Date(Date.UTC(2026, 0, 1, 0, 0, 0));

function idFor(name) {
  const hex = createHash("sha256").update(`bjorstrup-pdf-fixtures-v1:${name}`).digest("hex").slice(0, 32);
  return PDFHexString.of(hex);
}

async function finalize(doc, name) {
  doc.setCreationDate(FIXED_DATE);
  doc.setModificationDate(FIXED_DATE);
  doc.setProducer("Bjorstrup-PDF fixtures");
  doc.setCreator("Bjorstrup-PDF fixtures");
  const id = idFor(name);
  doc.context.trailerInfo.ID = [id, id];
  return doc.save({ updateFieldAppearances: false });
}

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

const written = [];
async function writeNamed(name, bytes) {
  const dest = path.join(out, name);
  writeFileSync(dest, bytes);
  written.push(name);
}

// 1) Lille dokument
await writeNamed("small.pdf", await finalize(await textDoc(5, "Small"), "small.pdf"));

// 2) Stort dokument (600 sider)
await writeNamed("large-600.pdf", await finalize(await textDoc(600, "Large"), "large-600.pdf"));

// 3) Roteret side og CropBox med origo forskelligt fra 0
const geo = await PDFDocument.create();
const f = await geo.embedFont(StandardFonts.Helvetica);
const p1 = geo.addPage([595, 842]); p1.drawText("Normal page. Signature:", { x: 60, y: 200, size: 14, font: f });
const p2 = geo.addPage([595, 842]); p2.setRotation(degrees(90)); p2.drawText("Rotated 90 page. Signature:", { x: 60, y: 200, size: 14, font: f });
const p3 = geo.addPage([800, 1000]); p3.setCropBox(100, 150, 595, 842); p3.drawText("CropBox offset page. Signature:", { x: 160, y: 300, size: 14, font: f });
const p4 = geo.addPage([800, 1000]); p4.setCropBox(100, 150, 595, 842); p4.setRotation(degrees(270)); p4.drawText("CropBox + rotate 270. Signature:", { x: 160, y: 300, size: 14, font: f });
await writeNamed("geometry.pdf", await finalize(geo, "geometry.pdf"));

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
await writeNamed("form-signature.pdf", await finalize(form, "form-signature.pdf"));

// 5) Adgangskodebeskyttet (qpdf, AES-256, bruger-kode "folio-test")
const passwordDest = path.join(out, "password.pdf");
if (existsSync("/usr/bin/qpdf")) {
  // AES-256 (R6) bruger et tilfældigt salt og kan ikke gøres byte-identisk med qpdf 12.
  // 128-bit AES med --static-id og --static-aes-iv er identisk ved hver kørsel (kun testdata).
  execFileSync("qpdf", [
    "--static-id",
    "--static-aes-iv",
    "--allow-weak-crypto",
    "--encrypt", "folio-test", "folio-owner", "128", "--use-aes=y", "--",
    path.join(out, "small.pdf"),
    passwordDest,
  ]);
  written.push("password.pdf");
} else {
  console.warn("qpdf mangler: password.pdf ikke genereret");
}

const lines = written.map((name) => {
  const sum = createHash("sha256").update(readFileSync(path.join(out, name))).digest("hex");
  return `${sum}  ${name}`;
});
const payload = `${lines.join("\n")}\n`;

if (process.env.BJPDF_FIXTURES_WRITE_CHECKSUMS === "1" || !existsSync(checksumFile)) {
  writeFileSync(checksumFile, payload);
  console.log("Fixtures og sha256.txt skrevet til", out);
} else {
  const expected = readFileSync(checksumFile, "utf8").replace(/\r\n/g, "\n");
  if (expected !== payload) {
    console.error("Fixture-kontrolsummer passer ikke (forventet ens byteindhold ved hver kørsel):");
    console.error("forventet:\n" + expected);
    console.error("faktisk:\n" + payload);
    process.exit(1);
  }
  console.log("Fixtures skrevet til", out, "(sha256 OK)");
}
