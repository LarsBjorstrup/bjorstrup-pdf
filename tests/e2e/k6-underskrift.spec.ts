// Kriterie 6: underskrift kun efter «Approve and add signature»; annullering ændrer intet;
// gennemsigtighed, rotation og CropBox-placering korrekte.
import { test, expect } from "playwright/test";
import path from "node:path";
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFStream, PDFRef, PDFNumber } from "pdf-lib";
import { readFileSync } from "node:fs";
import { FIX, launch, waitForDocument, state, closeApp, tmpDir, inspectPdf, testSignatureDataUrl, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

/** Finder Stamp-annotationer og om deres udseende indeholder et billede med /SMask (gennemsigtighed). */
async function stampHasSMask(file: string): Promise<boolean[]> {
  const doc = await PDFDocument.load(readFileSync(file), { ignoreEncryption: true });
  const out: boolean[] = [];
  const look = (o: unknown): PDFDict | PDFStream | undefined => (o instanceof PDFRef ? doc.context.lookup(o) : o) as PDFDict | PDFStream | undefined;
  const hasSMask = (xobj: PDFStream | PDFDict | undefined, depth = 0): boolean => {
    if (!xobj || depth > 4) return false;
    const dict = xobj instanceof PDFStream ? xobj.dict : xobj;
    if (dict.get(PDFName.of("SMask"))) return true;
    const res = look(dict.get(PDFName.of("Resources"))) as PDFDict | undefined;
    const xo = res && (look(res.get(PDFName.of("XObject"))) as PDFDict | undefined);
    if (!xo) return false;
    return xo.entries().some(([, v]) => hasSMask(look(v), depth + 1));
  };
  for (const page of doc.getPages()) {
    const annots = page.node.lookup(PDFName.of("Annots"), PDFArray);
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      const a = look(annots.get(i)) as PDFDict;
      if (String(a.get(PDFName.of("Subtype"))) !== "/Stamp") continue;
      const ap = look(a.get(PDFName.of("AP"))) as PDFDict | undefined;
      out.push(hasSMask(ap && look(ap.get(PDFName.of("N")))));
    }
  }
  return out;
}


/** /Rotate på første Stamp-annotation på siden (0 hvis feltet mangler). */
async function stampRotateOnPage(file: string, pageNo: number): Promise<number> {
  const doc = await PDFDocument.load(readFileSync(file), { ignoreEncryption: true });
  const page = doc.getPages()[pageNo - 1];
  const annots = page.node.lookup(PDFName.of("Annots"), PDFArray);
  if (!annots) throw new Error("ingen annoteringer");
  for (let i = 0; i < annots.size(); i++) {
    const a = doc.context.lookup(annots.get(i)) as PDFDict;
    if (String(a.get(PDFName.of("Subtype"))) !== "/Stamp") continue;
    const r = a.get(PDFName.of("Rotate"));
    return r instanceof PDFNumber ? r.asNumber() : 0;
  }
  throw new Error(`intet stempel på side ${pageNo}`);
}

const stFor = (info: Awaited<ReturnType<typeof inspectPdf>>, page: number) => {
  const st = info.annots.filter((a) => a.page === page && a.subtype === "Stamp");
  if (st.length !== 1) throw new Error(`forventede 1 stempel på side ${page}, fandt ${st.length}`);
  return st[0];
};

const CASES = [
  { page: 1, label: "normal" },
  { page: 2, label: "/Rotate 90" },
  { page: 3, label: "CropBox [100,150,595,842]" },
  { page: 4, label: "CropBox + /Rotate 270" },
];

test("annullér ændrer intet; godkend tilføjer gennemsigtig stempel korrekt placeret på alle sidetyper", async () => {
  const dir = tmpDir();
  l = await launch(tmpDir(), [FIX("geometry.pdf")]);
  await waitForDocument(l.page, "geometry.pdf");
  const img = await testSignatureDataUrl(l.page);

  // Annullering
  await l.page.evaluate((d) => window.__folioTest!.startSignatureFromTestImage(d), img);
  await expect(l.page.getByTestId("sig-approve")).toBeVisible();
  l.page.evaluate(() => window.__folioTest!.cancelSignature());
  await expect(l.page.getByTestId("sig-approve")).toBeHidden();
  let s = await state(l.page);
  expect(await l.page.evaluate(() => window.__folioTest!.getSignatureCount())).toBe(0);
  expect(s.dirty).toBe(false);

  // Ingen underskrift uden godkendelse: start, vent, kontrollér at intet er tilføjet
  await l.page.evaluate((d) => window.__folioTest!.startSignatureFromTestImage(d), img);
  await l.page.waitForTimeout(1000);
  expect(await l.page.evaluate(() => window.__folioTest!.getSignatureCount())).toBe(0);
  await l.page.getByTestId("sig-place-cancel").click();

  for (const [i, c] of CASES.entries()) {
    await l.page.evaluate((n) => window.__folioTest!.goToPage(n), c.page);
    await expect.poll(async () => (await state(l!.page)).page).toBe(c.page);
    await l.page.waitForTimeout(400);
    await l.page.evaluate((d) => window.__folioTest!.startSignatureFromTestImage(d), img);
    await expect(l.page.getByTestId("sig-approve")).toBeVisible();
    await l.page.getByTestId("sig-approve").click();
    await expect.poll(() => l!.page.evaluate(() => window.__folioTest!.getSignatureCount())).toBe(i + 1);
  }
  s = await state(l.page);
  expect(s.dirty).toBe(true);

  const out = path.join(dir, "underskrevet.pdf");
  expect((await l.page.evaluate((p) => window.__folioTest!.exportTo(p), out)).result.ok).toBe(true);
  const info = await inspectPdf(out);
  for (const c of CASES) {
    const st = info.annots.filter((a) => a.page === c.page && a.subtype === "Stamp");
    const view = info.pages[c.page - 1].view;
    console.log(`UNDERSKRIFT side ${c.page} (${c.label}): view=${JSON.stringify(view)} rect=${JSON.stringify(st[0]?.rect)}`);
    expect(st.length).toBe(1);
    const [x1, y1, x2, y2] = st[0].rect;
    expect(x1).toBeGreaterThanOrEqual(view[0] - 0.5);
    expect(y1).toBeGreaterThanOrEqual(view[1] - 0.5);
    expect(x2).toBeLessThanOrEqual(view[2] + 0.5);
    expect(y2).toBeLessThanOrEqual(view[3] + 0.5);
    expect(x2 - x1).toBeGreaterThan(20);
  }
  const approved = await l.page.evaluate(() => window.__folioTest!.getApprovedSignatures());
  const rot90 = CASES.find((c) => c.page === 2)!;
  const want90 = approved.find((a) => a.pageIndex === rot90.page - 1);
  const got90 = stFor(info, rot90.page);
  expect(want90, "godkendt placering for /Rotate 90 mangler").toBeTruthy();
  const rot90Value = await stampRotateOnPage(out, rot90.page);
  console.log(`UNDERSKRIFT /Rotate 90: godkendt=${JSON.stringify(want90?.rect)} gemt=${JSON.stringify(got90.rect)} /Rotate=${rot90Value}`);
  expect(rot90Value).toBe(90);
  want90!.rect.forEach((v, k) => expect(got90.rect[k]).toBeCloseTo(v, 1));

  const smask = await stampHasSMask(out);
  console.log("UNDERSKRIFT gennemsigtighed (SMask pr. stempel):", smask.join(","));
  expect(smask.length).toBe(4);
  expect(smask.every(Boolean)).toBe(true);

  // Fortryd fjerner sidste underskrift
  await l.page.evaluate(() => window.__folioTest!.undo());
  await expect.poll(() => l!.page.evaluate(() => window.__folioTest!.getSignatureCount())).toBe(3);
});

test("formular med usigneret underskriftsfelt: forslag lander i feltet", async () => {
  const dir = tmpDir();
  l = await launch(tmpDir(), [FIX("form-signature.pdf")]);
  await waitForDocument(l.page, "form-signature.pdf");
  const img = await testSignatureDataUrl(l.page);
  await l.page.waitForTimeout(500);
  await l.page.evaluate((d) => window.__folioTest!.startSignatureFromTestImage(d), img);
  await expect(l.page.getByTestId("sig-approve")).toBeVisible();
  await l.page.waitForTimeout(1200); // detektering kører efter 300 ms
  await l.page.getByTestId("sig-approve").click();
  await expect.poll(() => l!.page.evaluate(() => window.__folioTest!.getSignatureCount())).toBe(1);
  const out = path.join(dir, "form-underskrevet.pdf");
  await l.page.evaluate((p) => window.__folioTest!.exportTo(p), out);
  const st = (await inspectPdf(out)).annots.filter((a) => a.subtype === "Stamp");
  console.log("FORMULAR stempel rect:", JSON.stringify(st[0]?.rect), "felt [130,180,350,230]");
  const [x1, y1, x2, y2] = st[0].rect;
  const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
  expect(cx).toBeGreaterThan(130); expect(cx).toBeLessThan(350);
  expect(cy).toBeGreaterThan(180); expect(cy).toBeLessThan(230);
});

test("præcis placering: ønsket PDF-rect = gemt rect for sidens /Rotate × visningsrotation × CropBox", async () => {
  const dir = tmpDir();
  l = await launch(tmpDir(), [FIX("geometry.pdf")]);
  await waitForDocument(l.page, "geometry.pdf");
  const img = await testSignatureDataUrl(l.page);
  const want: Record<number, number[]> = { 0: [150, 200, 300, 250], 1: [150, 200, 300, 250], 2: [250, 300, 400, 350], 3: [250, 300, 400, 350] };
  for (const vr of [0, 90, 180, 270]) {
    if (vr > 0) {
      await closeApp(l);
      l = await launch(tmpDir(), [FIX("geometry.pdf")]);
      await waitForDocument(l.page, "geometry.pdf");
    }
    await l.page.evaluate((d) => window.__folioTest!.setViewRotation(d), vr);
    await l.page.waitForTimeout(400);
    for (const pi of [0, 1, 2, 3]) {
      await l.page.evaluate(({ pi, r, img }) => window.__folioTest!.addStampRaw(pi, r, img), { pi, r: want[pi], img });
    }
    const out = path.join(dir, `rot-${vr}.pdf`);
    await l.page.evaluate((p) => window.__folioTest!.exportTo(p), out);
    const info = await inspectPdf(out);
    for (const pi of [0, 1, 2, 3]) {
      const st = info.annots.filter((a) => a.page === pi + 1 && a.subtype === "Stamp");
      expect(st.length).toBe(1);
      st[0].rect.forEach((v, k) => expect(v).toBeCloseTo(want[pi][k], 1));
    }
  }
});
