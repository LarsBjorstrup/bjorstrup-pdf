// Kriterie 1 (åbne, læse, søge, navigere, printe) og kriterie 9 (store dokumenter).
import { test, expect } from "playwright/test";
import { FIX, launch, waitForDocument, waitForView, state, closeApp, tmpDir, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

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
  const page = l.page;
  const rounds: Array<{ firstPageMs: number; firstSearchMs: number; lastPageMs: number }> = [];
  let renderedRound1 = -1;
  for (let round = 1; round <= 3; round++) {
    if (round > 1) {
      await page.evaluate(() => (window.__folioTest as unknown as { goToLibrary(): Promise<void> }).goToLibrary());
      await waitForView(page, "library");
    }
    // Første side: fra openPath til dokumentet er sat op og mindst én side er tegnet.
    const t0 = Date.now();
    await page.evaluate((p) => window.__folioTest!.openPath(p), FIX("large-600.pdf"));
    await waitForDocument(page, "large-600.pdf");
    await expect.poll(() => page.evaluate(() => window.__folioTest!.renderedPageCount()), { timeout: 30_000, intervals: [20] }).toBeGreaterThan(0);
    const firstPageMs = Date.now() - t0;
    if (round === 1) renderedRound1 = await page.evaluate(() => window.__folioTest!.renderedPageCount());

    // Første søgning: tiden til hele søgningen er færdig (øvre grænse for første træf).
    const t1 = Date.now();
    const r = await page.evaluate(() => window.__folioTest!.search("Needle"));
    const firstSearchMs = Date.now() - t1;
    expect(r.total).toBe(12);

    // Sidste side.
    const t2 = Date.now();
    await page.evaluate(() => window.__folioTest!.goToPage(600));
    await expect.poll(async () => (await state(page)).page, { intervals: [20] }).toBe(600);
    const lastPageMs = Date.now() - t2;
    rounds.push({ firstPageMs, firstSearchMs, lastPageMs });
  }
  const firstPage = median(rounds.map((r) => r.firstPageMs));
  const firstSearch = median(rounds.map((r) => r.firstSearchMs));
  const lastPage = median(rounds.map((r) => r.lastPageMs));
  console.log(
    `MÅLING large-600 (median af 3): første side ${firstPage} ms, første søgning ${firstSearch} ms, sidste side ${lastPage} ms; runder: ${rounds
      .map((r, i) => `${i + 1}: ${r.firstPageMs}/${r.firstSearchMs}/${r.lastPageMs}`)
      .join(", ")}; renderede sider (runde 1) ${renderedRound1}`,
  );
  expect(renderedRound1).toBeLessThanOrEqual(20);
  expect(firstPage).toBeLessThanOrEqual(2000);
  expect(firstSearch).toBeLessThanOrEqual(2000);
  expect(lastPage).toBeLessThanOrEqual(1000);

  // Oprydning ved dokumentskift: åbn et andet dokument og kontrollér, at der ikke hænger sider fra det gamle
  await page.evaluate((p) => window.__folioTest!.openPath(p), FIX("small.pdf"));
  await waitForDocument(page, "small.pdf");
  expect((await state(page)).pageCount).toBe(5);
  expect(await page.locator(".pdfViewer .page").count()).toBe(5);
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
