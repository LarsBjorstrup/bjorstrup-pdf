// Kriterie 1 (åbne, læse, søge, navigere, printe) og kriterie 9 (store dokumenter).
import { test, expect } from "playwright/test";
import { FIX, launch, waitForDocument, state, closeApp, tmpDir, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

test("åbner small.pdf fra kommandolinjen, søger og navigerer", async () => {
  l = await launch(tmpDir(), [FIX("small.pdf")]);
  await waitForDocument(l.page, "small.pdf");
  expect((await state(l.page)).pageCount).toBe(5);
  const r = await l.page.evaluate(() => window.__folioTest!.search("Lorem"));
  expect(r.total).toBe(5);
  await l.page.evaluate(() => window.__folioTest!.goToPage(4));
  await expect.poll(async () => (await state(l!.page)).page).toBe(4);
  const none = await l.page.evaluate(() => window.__folioTest!.search("zzzqqq"));
  expect(none.total).toBe(0);
});

test("stort dokument (600 sider) er hurtigt og renderer kun synlige sider", async () => {
  l = await launch(tmpDir());
  const t0 = Date.now();
  await l.page.evaluate((p) => window.__folioTest!.openPath(p), FIX("large-600.pdf"));
  await waitForDocument(l.page, "large-600.pdf");
  const openMs = Date.now() - t0;
  const rendered = await l.page.evaluate(() => window.__folioTest!.renderedPageCount());
  const t1 = Date.now();
  await l.page.evaluate(() => window.__folioTest!.goToPage(600));
  await expect.poll(async () => (await state(l!.page)).page).toBe(600);
  const navMs = Date.now() - t1;
  const t2 = Date.now();
  const r = await l.page.evaluate(() => window.__folioTest!.search("Needle"));
  const searchMs = Date.now() - t2;
  console.log(`MÅLING large-600: åbn ${openMs} ms, til side 600 ${navMs} ms, søg ${searchMs} ms, renderede sider ${rendered}`);
  expect(openMs).toBeLessThan(5000);
  expect(rendered).toBeLessThanOrEqual(20);
  expect(r.total).toBe(12);
  // Oprydning ved dokumentskift: åbn et andet dokument og kontrollér, at der ikke hænger sider fra det gamle
  await l.page.evaluate((p) => window.__folioTest!.openPath(p), FIX("small.pdf"));
  await waitForDocument(l.page, "small.pdf");
  expect((await state(l.page)).pageCount).toBe(5);
  expect(await l.page.locator(".pdfViewer .page").count()).toBe(5);
  expect((await state(l.page)).dirty).toBe(true); // print ændrer ikke gem-status
});

test("print forbereder alle sider med noter (window.print stubbet)", async () => {
  l = await launch(tmpDir(), [FIX("small.pdf")]);
  await waitForDocument(l.page, "small.pdf");
  await l.page.evaluate(() => window.__folioTest!.addTestInk(0));
  await l.page.evaluate(() => {
    (window as unknown as { __printed: number }).__printed = -1;
    window.print = () => { (window as unknown as { __printed: number }).__printed = document.querySelectorAll("#print-root img").length; };
  });
  await l.page.locator(".pdfViewer").click({ position: { x: 5, y: 5 } }).catch(() => undefined);
  await l.page.keyboard.press("Control+p");
  await expect.poll(() => l!.page.evaluate(() => (window as unknown as { __printed: number }).__printed), { timeout: 20_000 }).toBe(5);
  expect((await state(l.page)).dirty).toBe(true); // print ændrer ikke gem-status
});
