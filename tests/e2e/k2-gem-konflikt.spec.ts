// Kriterie 2 (review-fund 1 og 2): Gem overskriver ikke en fil, der er ændret af et andet program, og Gem nulstiller «ikke gemt».
import { test, expect } from "playwright/test";
import path from "node:path";
import { copyFileSync, utimesSync } from "node:fs";
import { FIX, launch, waitForDocument, state, closeApp, tmpDir, sha256File, inspectPdf, count, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

test("Gem: konflikt ved ekstern ændring afvises; ellers gemmes og status nulstilles", async () => {
  const dir = tmpDir();
  const src = path.join(dir, "konflikt.pdf");
  copyFileSync(FIX("small.pdf"), src);
  l = await launch(tmpDir(), [src]);
  await waitForDocument(l.page, "konflikt.pdf");
  expect(await l.page.evaluate(() => window.__folioTest!.addTestHighlight(0))).toBe(true);

  // Et andet program ændrer filen (ny ændringstid)
  const future = new Date(Date.now() + 120_000);
  utimesSync(src, future, future);
  const before = sha256File(src);
  await l.page.locator("body").click({ position: { x: 5, y: 5 } }).catch(() => undefined);
  await l.page.keyboard.press("Control+s");
  // v1.05 (D7): Gem spørger før overskrivning.
  await l.page.getByTestId("overwrite-confirm").click();
  await l.page.waitForTimeout(1500);
  expect(sha256File(src)).toBe(before);
  expect((await state(l.page)).dirty).toBe(true);

  // Normal Gem på en anden fil
  const src2 = path.join(dir, "normal.pdf");
  copyFileSync(FIX("small.pdf"), src2);
  const before2 = sha256File(src2);
  await l.page.evaluate((p) => window.__folioTest!.openPath(p), src2);
  await waitForDocument(l.page, "normal.pdf");
  expect(await l.page.evaluate(() => window.__folioTest!.addTestHighlight(0))).toBe(true);
  await l.page.keyboard.press("Control+s");
  await l.page.getByTestId("overwrite-confirm").click();
  await expect.poll(async () => (await state(l!.page)).dirty, { timeout: 10_000 }).toBe(false);
  expect(sha256File(src2)).not.toBe(before2);
  expect(count((await inspectPdf(src2)).annots, "Highlight")).toBe(1);
});
