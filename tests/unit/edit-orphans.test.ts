// v1.13 (A11a / RED-020 / RED-071, Bossman 14.12.2026): efter Gem må gammelt sideindhold ikke ligge
// tilbage i filen som forældreløse objekter. Søger i de rå bytes og i alle dekomprimerede streams.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { inflateSync } from "node:zlib";
import { init } from "@embedpdf/pdfium";
import { PDFDocument, PDFRawStream } from "pdf-lib";
import { PdfiumEngine, type PdfiumModule } from "../../src/edit/worker/pdfiumDoc";

const require = createRequire(import.meta.url);
const MARK = "ORPHANMARK7731";

async function engine(): Promise<PdfiumEngine> {
  const wasmBinary = readFileSync(require.resolve("@embedpdf/pdfium/pdfium.wasm"));
  const m = await init({ wasmBinary } as never);
  (m as unknown as { PDFiumExt_Init(): void }).PDFiumExt_Init();
  return new PdfiumEngine(m as unknown as PdfiumModule);
}

async function fixture(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  page.drawRectangle({ x: 50, y: 50, width: 100, height: 60 });
  // Markøren står kun i den oprindelige indholdsstrøm (som kommentar). PDFium skriver siden om, så
  // efter Gem må den kun findes, hvis den gamle strøm er blevet liggende i filen.
  const extra = doc.context.flateStream(`% ${MARK}\nq Q\n`);
  const ref = doc.context.register(extra);
  page.node.addContentStream(ref);
  return doc.save({ useObjectStreams: false });
}

function allText(bytes: Uint8Array): string {
  const raw = Buffer.from(bytes).toString("latin1");
  const parts = [raw];
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length;
    const end = raw.indexOf("endstream", start);
    if (end < 0) break;
    const data = Buffer.from(raw.slice(start, end), "latin1");
    try { parts.push(inflateSync(data).toString("latin1")); } catch { /* ikke flate */ }
  }
  return parts.join("\n");
}

describe("fuld omskrivning efterlader ikke forældreløse objekter (A11a)", () => {
  it("markøren findes i originalen (testen kan se den)", async () => {
    expect(allText(await fixture())).toContain(MARK);
  });

  it("efter flyt og Gem er gammelt sideindhold fysisk væk", async () => {
    const e = await engine();
    const original = await fixture();
    const sid = e.open(original.slice());
    const objs = e.listPage(sid, 0);
    const target = objs.find((o) => o.type === "path");
    if (!target) console.log("OBJS", JSON.stringify(objs));
    expect(target).toBeTruthy();
    e.translate(sid, target!.id, 20, 10);
    const viewer = new Uint8Array(e.save(sid)); // inkrementel øjebliksfil til visningen
    e.close(sid);
    expect(allText(viewer)).toContain(MARK); // den gamle strøm ligger i den inkrementelle fil
    const saved = new Uint8Array(e.rewrite(viewer)); // samme kald som Gem (RED-071)
    expect(allText(saved)).not.toContain(MARK);
    // filen kan stadig åbnes, og objektet står det nye sted
    const sid2 = e.open(saved.slice());
    const moved = e.listPage(sid2, 0).find((o) => o.type === "path");
    e.close(sid2);
    expect(moved!.bounds[0]).toBeCloseTo(target!.bounds[0] + 20, 0);
    expect(PDFRawStream).toBeTruthy();
  });
});
