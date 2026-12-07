// Kriterie 1 (markere, eksportere) og 2 (gentagne eksporter, fortryd/gentag ødelægger ikke noter).
import { test, expect } from "playwright/test";
import path from "node:path";
import { FIX, launch, waitForDocument, state, closeApp, tmpDir, inspectPdf, sha256File, count, type Launched } from "./helpers";
import { copyFileSync } from "node:fs";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

test("markering + tegning, gentagne eksporter, fortryd/gentag, Gem som", async () => {
  const dir = tmpDir();
  const src = path.join(dir, "kilde.pdf");
  copyFileSync(FIX("small.pdf"), src);
  const before = sha256File(src);
  l = await launch(tmpDir(), [src]);
  await waitForDocument(l.page, "kilde.pdf");
  expect(await l.page.evaluate(() => window.__folioTest!.addTestHighlight(0))).toBe(true);
  expect(await l.page.evaluate(() => window.__folioTest!.addTestInk(1))).toBe(true);
  expect((await state(l.page)).dirty).toBe(true);

  const e1 = path.join(dir, "eksport1.pdf"), e2 = path.join(dir, "eksport2.pdf"), e3 = path.join(dir, "eksport3-fortryd.pdf"), e4 = path.join(dir, "eksport4-gentag.pdf");
  for (const f of [e1, e2]) {
    const o = await l.page.evaluate((p) => window.__folioTest!.exportTo(p), f);
    expect(o.result.ok).toBe(true);
  }
  const a1 = await inspectPdf(e1), a2 = await inspectPdf(e2);
  console.log("eksport1:", a1.annots.map((a) => `${a.page}:${a.subtype}`).join(","));
  expect(count(a1.annots, "Highlight")).toBe(1);
  expect(count(a1.annots, "Ink")).toBe(1);
  expect(a2.annots.length).toBe(a1.annots.length);
  expect((await state(l.page)).dirty).toBe(true); // eksport ændrer ikke gem-status

  await l.page.evaluate(() => window.__folioTest!.undo());
  await l.page.evaluate((p) => window.__folioTest!.exportTo(p), e3);
  const a3 = await inspectPdf(e3);
  expect(a3.annots.length).toBe(a1.annots.length - 1);

  await l.page.evaluate(() => window.__folioTest!.redo());
  await l.page.evaluate((p) => window.__folioTest!.exportTo(p), e4);
  const a4 = await inspectPdf(e4);
  expect(a4.annots.length).toBe(a1.annots.length);

  expect(sha256File(src)).toBe(before); // originalen er urørt

  const saved = path.join(dir, "gemt-som.pdf");
  const o = await l.page.evaluate((p) => window.__folioTest!.saveAs(p), saved);
  expect(o.result.ok).toBe(true);
  // Testtilstanden opdateres efter Reacts næste render; vent på den (v1.05: ustabil ved direkte læsning).
  await expect.poll(async () => (await state(l!.page)).path).toBe(saved);
  const s = await state(l.page);
  expect(s.dirty).toBe(false);
  expect(sha256File(src)).toBe(before);
  expect((await inspectPdf(saved)).annots.length).toBe(a1.annots.length);

  // Eksport af en fil, der allerede har noter, må ikke fordoble dem
  await l.page.evaluate((p) => window.__folioTest!.openPath(p), saved);
  await waitForDocument(l.page, "gemt-som.pdf");
  const e5 = path.join(dir, "eksport5-genaabnet.pdf");
  await l.page.evaluate((p) => window.__folioTest!.exportTo(p), e5);
  expect((await inspectPdf(e5)).annots.length).toBe(a1.annots.length);
});
