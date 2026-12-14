// v1.14 (RED-007): lav tests/fixtures/korpus/07-skygge.pdf – en side med tekst og et skyggeobjekt (sh), som ikke kan redigeres.
import { writeFileSync } from "node:fs";
const content = "BT /F1 18 Tf 72 700 Td (Skyggetest RED-007) Tj ET\nq 100 400 300 120 re W n /Sh1 sh Q\n";
const objs = [
  "<< /Type /Catalog /Pages 2 0 R >>",
  "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 6 0 R >> /Shading << /Sh1 5 0 R >> >> >>",
  "<< /Length " + content.length + " >>\nstream\n" + content + "endstream",
  "<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [100 0 400 0] /Function << /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [0 0 1] /N 1 >> /Extend [true true] >>",
  "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
];
let out = "%PDF-1.4\n";
const offs = [];
objs.forEach((o, i) => { offs.push(out.length); out += (i + 1) + " 0 obj\n" + o + "\nendobj\n"; });
const x = out.length;
out += "xref\n0 " + (objs.length + 1) + "\n0000000000 65535 f \n" + offs.map((o) => String(o).padStart(10, "0") + " 00000 n \n").join("");
out += "trailer\n<< /Size " + (objs.length + 1) + " /Root 1 0 R >>\nstartxref\n" + x + "\n%%EOF\n";
writeFileSync(new URL("../tests/fixtures/korpus/07-skygge.pdf", import.meta.url), out, "latin1");
console.log("07-skygge.pdf skrevet");
