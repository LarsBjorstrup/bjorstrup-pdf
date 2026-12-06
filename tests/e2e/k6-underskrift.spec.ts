// Kriterie 6: underskrift kun efter «Approve and add signature»; annullering ændrer intet;
// gennemsigtighed, rotation og CropBox-placering korrekte.
import { test, expect, type Page } from "playwright/test";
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

/** Forsinkelse pr. createImageBitmap; genskabte på Linux både D1 og D2 før rettelsen. */
const SLOW_DECODE_MS = 400;

/** Gør billedafkodning i rendereren langsom (efterligner den pakkede Windows-build). */
async function slowImageDecoding(page: Page, ms = SLOW_DECODE_MS): Promise<void> {
  await page.evaluate((delayMs) => {
    const original = window.createImageBitmap.bind(window);
    const slowed = async (...args: Parameters<typeof createImageBitmap>): Promise<ImageBitmap> => {
      await new Promise((r) => setTimeout(r, delayMs));
      return original(...args);
    };
    window.createImageBitmap = slowed as typeof createImageBitmap;
  }, ms);
}

/** Forskellige testunderskrifter, så hver godkendelse rammer en (langsom) afkodning i stedet for cachen. */
async function signatureVariants(page: Page, n: number): Promise<string[]> {
  return page.evaluate((count) => {
    const out: string[] = [];
    for (let k = 0; k < count; k++) {
      const c = document.createElement("canvas");
      c.width = 300; c.height = 100;
      const g = c.getContext("2d")!;
      g.strokeStyle = "#111"; g.lineWidth = 6;
      g.beginPath(); g.moveTo(20, 70); g.bezierCurveTo(80, 10 + k * 8, 140, 110 - k * 8, 280, 30); g.stroke();
      out.push(c.toDataURL("image/png"));
    }
    return out;
  }, n);
}

const imageRefErrors = (launched: Launched): string[] => launched.logs.filter((m) => m.includes("imageRef"));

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
    // Den nyeste godkendte underskrift skal ligge på den side, placeringen viste (D1).
    await expect.poll(async () => (await l!.page.evaluate(() => window.__folioTest!.getApprovedSignatures())).length).toBe(i + 1);
    const approvedNow = await l.page.evaluate(() => window.__folioTest!.getApprovedSignatures());
    const newest = approvedNow[approvedNow.length - 1];
    expect(newest?.pageIndex, `underskrift ${i + 1} (${c.label}) landede på forkert side`).toBe(c.page - 1);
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

test("langsom billedafkodning: underskrift følger den aktuelle side på alle fire sidetyper", async () => {
  const dir = tmpDir();
  l = await launch(tmpDir(), [FIX("geometry.pdf")]);
  await waitForDocument(l.page, "geometry.pdf");
  const images = await signatureVariants(l.page, CASES.length);
  await slowImageDecoding(l.page);

  // Kun det en bruger ville vente på: siden vises, placeringen åbner, «Approve» klikkes, underskriften er der.
  for (const [i, c] of CASES.entries()) {
    await l.page.evaluate((n) => window.__folioTest!.goToPage(n), c.page);
    await expect.poll(async () => (await state(l!.page)).page).toBe(c.page);
    await l.page.evaluate((d) => window.__folioTest!.startSignatureFromTestImage(d), images[i]);
    await l.page.getByTestId("sig-approve").click();
    await expect.poll(() => l!.page.evaluate(() => window.__folioTest!.getSignatureCount())).toBe(i + 1);
  }

  const out = path.join(dir, "langsom.pdf");
  const res = await l.page.evaluate((p) => window.__folioTest!.exportTo(p), out);
  expect(res.result.ok, `eksport fejlede; log: ${imageRefErrors(l).join(" | ")}`).toBe(true);
  expect(imageRefErrors(l)).toEqual([]);

  await expect
    .poll(async () => (await l!.page.evaluate(() => window.__folioTest!.getApprovedSignatures())).map((a) => a.pageIndex))
    .toEqual([0, 1, 2, 3]);
  const approved = await l.page.evaluate(() => window.__folioTest!.getApprovedSignatures());
  const info = await inspectPdf(out);
  for (const c of CASES) {
    const got = stFor(info, c.page);
    const want = approved.find((a) => a.pageIndex === c.page - 1);
    console.log(`LANGSOM side ${c.page} (${c.label}): godkendt=${JSON.stringify(want?.rect)} gemt=${JSON.stringify(got.rect)}`);
    expect(want, `godkendt placering for side ${c.page} mangler`).toBeTruthy();
    want!.rect.forEach((v, k) => expect(got.rect[k]).toBeCloseTo(v, 1));
  }
});

test("formular: eksport straks efter godkendelse lykkes, også ved langsom billedafkodning", async () => {
  const dir = tmpDir();
  l = await launch(tmpDir(), [FIX("form-signature.pdf")]);
  await waitForDocument(l.page, "form-signature.pdf");
  const img = await testSignatureDataUrl(l.page);
  await slowImageDecoding(l.page);

  await l.page.evaluate((d) => window.__folioTest!.startSignatureFromTestImage(d), img);
  // Brugeren ser forslaget, før der godkendes.
  await expect(l.page.getByText(/^Suggested: /)).toBeVisible();
  await l.page.getByTestId("sig-approve").click();
  await expect.poll(() => l!.page.evaluate(() => window.__folioTest!.getSignatureCount())).toBe(1);

  // Straks: ingen ventetid mellem godkendelse og eksport (D2).
  const out = path.join(dir, "form-straks.pdf");
  const res = await l.page.evaluate((p) => window.__folioTest!.exportTo(p), out);
  expect(res.result.ok, `eksport fejlede; log: ${imageRefErrors(l).join(" | ")}`).toBe(true);
  expect(imageRefErrors(l)).toEqual([]);

  // Én underskrift = ét fortryd-trin; gentag giver den tilbage, og eksport virker igen.
  await l.page.evaluate(() => window.__folioTest!.undo());
  await expect.poll(() => l!.page.evaluate(() => window.__folioTest!.getSignatureCount())).toBe(0);
  await expect.poll(async () => (await state(l!.page)).canUndo).toBe(false);
  await l.page.evaluate(() => window.__folioTest!.redo());
  await expect.poll(() => l!.page.evaluate(() => window.__folioTest!.getSignatureCount())).toBe(1);
  const out2 = path.join(dir, "form-gentag.pdf");
  expect((await l.page.evaluate((p) => window.__folioTest!.exportTo(p), out2)).result.ok).toBe(true);
  expect((await inspectPdf(out2)).annots.filter((a) => a.subtype === "Stamp").length).toBe(1);

  const st = (await inspectPdf(out)).annots.filter((a) => a.subtype === "Stamp");
  console.log("FORMULAR (langsom) stempel rect:", JSON.stringify(st[0]?.rect), "felt [130,180,350,230]");
  expect(st.length).toBe(1);
  const [x1, y1, x2, y2] = st[0].rect;
  const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
  expect(cx).toBeGreaterThan(130); expect(cx).toBeLessThan(350);
  expect(cy).toBeGreaterThan(180); expect(cy).toBeLessThan(230);
});

/** scrollTop for visningens rullebeholder (.pdfViewer's forælder; ellers den nærmeste forfader, der kan rulle). */
async function viewerScrollTop(page: Page): Promise<number> {
  return page.evaluate(() => {
    const viewer = document.querySelector<HTMLElement>(".pdfViewer");
    let scroller: HTMLElement | null = viewer?.parentElement ?? null;
    for (let n = scroller; n; n = n.parentElement) {
      const overflowY = getComputedStyle(n).overflowY;
      if (n.scrollHeight > n.clientHeight + 1 && overflowY !== "visible" && overflowY !== "hidden") {
        scroller = n;
        break;
      }
    }
    return scroller ? scroller.scrollTop : -1;
  });
}

test("gentag af underskrift ruller ikke visningen (A1)", async () => {
  l = await launch(tmpDir(), [FIX("small.pdf")]);
  await waitForDocument(l.page, "small.pdf");
  const img = await testSignatureDataUrl(l.page);
  const signatures = () => l!.page.evaluate(() => window.__folioTest!.getSignatureCount());

  await l.page.evaluate((d) => window.__folioTest!.addStampRaw(0, [100, 600, 250, 650], d), img);
  await expect.poll(signatures).toBe(1);
  await l.page.evaluate(() => window.__folioTest!.undo());
  await expect.poll(signatures).toBe(0);
  await expect.poll(async () => (await state(l!.page)).canRedo).toBe(true);

  await l.page.evaluate(() => window.__folioTest!.goToPage(4));
  await expect.poll(async () => (await state(l!.page)).page).toBe(4);
  await l.page.waitForTimeout(500); // lad rulning og tegning falde til ro
  const before = await viewerScrollTop(l.page);
  expect(before).toBeGreaterThan(0);

  await l.page.evaluate(() => window.__folioTest!.redo());
  await expect.poll(signatures).toBe(1);
  await expect.poll(async () => (await state(l!.page)).canRedo).toBe(false);
  await l.page.waitForTimeout(1500); // pdf.js henter billedet igen asynkront og fokuserer stemplet bagefter

  const after = await viewerScrollTop(l.page);
  console.log(`GENTAG UNDERSKRIFT: scrollTop før ${before}, efter ${after}`);
  expect((await state(l.page)).page).toBe(4);
  expect(Math.abs(after - before)).toBeLessThan(2);
});

test("N8: bladrer man videre, før underskriften er tilføjet, bliver visningen og placeringen på den nye side", async () => {
  const dir = tmpDir();
  l = await launch(tmpDir(), [FIX("small.pdf")]);
  await waitForDocument(l.page, "small.pdf");
  const images = await signatureVariants(l.page, 2);
  await slowImageDecoding(l.page, 1500);
  const signatures = () => l!.page.evaluate(() => window.__folioTest!.getSignatureCount());
  const page = async () => (await state(l!.page)).page;

  // 1) Underskrift på side 2; straks efter «Approve» bladres til side 4 (afkodningen er ikke færdig).
  await l.page.evaluate(() => window.__folioTest!.goToPage(2));
  await expect.poll(page).toBe(2);
  await l.page.evaluate((d) => window.__folioTest!.startSignatureFromTestImage(d), images[0]);
  await l.page.getByTestId("sig-approve").click();
  await l.page.evaluate(() => window.__folioTest!.goToPage(4));
  await expect.poll(page).toBe(4);
  expect(await signatures()).toBe(0); // stadig ikke tilføjet: det er N8-forløbet
  await expect.poll(signatures, { timeout: 15_000 }).toBe(1);
  await l.page.waitForTimeout(2500); // pdf.js tegner og fokuserer stemplet asynkront bagefter
  const after1 = await page();
  console.log(`N8: side efter tilføjelse: ${after1} (forventet 4)`);
  expect(after1).toBe(4);

  // 2) Næste underskrift placeres på den side, man står på (4), ikke på side 1 eller 2.
  await l.page.evaluate((d) => window.__folioTest!.startSignatureFromTestImage(d), images[1]);
  await l.page.getByTestId("sig-approve").click();
  await expect.poll(signatures, { timeout: 15_000 }).toBe(2);
  await l.page.waitForTimeout(2000);
  expect(await page()).toBe(4);
  await expect
    .poll(async () => (await l!.page.evaluate(() => window.__folioTest!.getApprovedSignatures())).map((a) => a.pageIndex))
    .toEqual([1, 3]);
  const out = path.join(dir, "n8.pdf");
  expect((await l.page.evaluate((p) => window.__folioTest!.exportTo(p), out)).result.ok).toBe(true);
  const info = await inspectPdf(out);
  const stampPages = info.annots.filter((a) => a.subtype === "Stamp").map((a) => a.page).sort();
  console.log(`N8: stempler på sider ${stampPages.join(",")}`);
  expect(stampPages).toEqual([2, 4]);
});
