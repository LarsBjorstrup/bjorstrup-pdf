// Word module: .docx and .doc to PDF through the private LibreOffice engine.
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ConvertRequest, ConvertResult, ModuleHost } from "../../contract";
import { fail } from "../../common/fail";
import { libreOfficeToPdf } from "../../common/libreoffice";
import { inspectWord } from "./inspect";
import { stripExternalLinks } from "./links";

const DAMAGED = "This Word document is damaged or could not be read.";
// Fixed import filters, so a disguised file is never opened as something else (e.g. HTML).
const ROUTES = {
  ooxml: { ext: "docx", infilter: "MS Word 2007 XML" },
  binary: { ext: "doc", infilter: "MS Word 97" },
  rtf: { ext: "rtf", infilter: "Rich Text Format" },
  legacy: { ext: "doc", infilter: undefined },
};

export async function convert(req: ConvertRequest, host: ModuleHost): Promise<ConvertResult> {
  const bytes = await readFile(req.inputPath);
  if (bytes.length === 0) fail("empty", "This file is empty.");
  const kind = inspectWord(bytes);
  if (kind === "encrypted") fail("protected", "This Word document is password-protected. Remove the password in Word and try again.");
  if (kind === "corrupt") fail("corrupt", DAMAGED);
  if (kind === "toolarge") fail("toolarge", "This Word document is too large to open.");
  if (kind === "other") fail("unsupported", "This file is not a valid Word document, or it is damaged.");
  const route = ROUTES[kind];
  // LibreOffice only ever sees a private copy with a short, plain name.
  const input = path.join(req.workDir, `document.${route.ext}`);
  const copy = kind === "ooxml" ? stripExternalLinks(bytes) : bytes;
  if (!copy) fail("corrupt", DAMAGED);
  await writeFile(input, copy);
  const { pdfPath, crashed } = await libreOfficeToPdf(host, { engineDir: req.engineDir, workDir: req.workDir, input, infilter: route.infilter });
  if (!pdfPath && crashed) fail("engine", "The converter stopped unexpectedly. Try again. If no Word documents open, run the Bjorstrup-PDF setup again to repair the Word module.");
  if (!pdfPath) fail("corrupt", DAMAGED);
  return { pdfPath };
}
