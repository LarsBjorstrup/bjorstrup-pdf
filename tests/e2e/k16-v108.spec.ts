// v1.08: D-K1 – søgning straks efter åbning må aldrig hænge i «pending» med 0 forekomster (også E10, 600 sider).
// Antal gentagelser kan sættes med K16_N (standard 25 pr. test).
import { test, expect } from "playwright/test";
import { FIX, launch, waitForDocument, waitForView, closeApp, tmpDir, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });
const N = Number(process.env.K16_N ?? 25);

test("D-K1: small.pdf fra kommandolinjen, søg «Lorem» straks efter åbning (5 forekomster, under 2 s)", async () => {
  test.setTimeout(60_000 + N * 20_000);
  const fails: string[] = [];
  for (let k = 1; k <= N; k++) {
    l = await launch(tmpDir("folio-k16-"), [FIX("small.pdf")]);
    await waitForDocument(l.page, "small.pdf");
    const t0 = Date.now();
    const r = await l.page.evaluate(() => window.__folioTest!.search("Lorem"));
    const ms = Date.now() - t0;
    if (r.total !== 5 || r.timedOut || ms >= 2000) fails.push(`kørsel ${k}: total ${r.total}, ${ms} ms, timedOut ${r.timedOut}`);
    // Rodrettelsen skal holde alene; sikkerhedsnettet (genudsendelse) må ikke være brugt.
    if (l.logs.some((x) => x.includes("D-K1:"))) fails.push(`kørsel ${k}: sikkerhedsnettet blev brugt`);
    await closeApp(l); l = null;
  }
  expect(fails, fails.join("\n")).toEqual([]);
});

test("D-K1: åbn via openPath og søg straks, også lige efter skift af tekststørrelse", async () => {
  test.setTimeout(60_000 + N * 20_000);
  const fails: string[] = [];
  for (let k = 1; k <= N; k++) {
    l = await launch(tmpDir("folio-k16b-"));
    await waitForView(l.page, "library");
    const size = ["small", "normal", "large", "xlarge"][k % 4];
    await l.page.evaluate((s) => (window.__folioTest as unknown as { setUiFontSize?: (x: string) => void }).setUiFontSize?.(s), size).catch(() => undefined);
    await l.page.evaluate((p) => window.__folioTest!.openPath(p), FIX("small.pdf"));
    await waitForDocument(l.page, "small.pdf");
    const t0 = Date.now();
    const r = await l.page.evaluate(() => window.__folioTest!.search("Lorem"));
    const ms = Date.now() - t0;
    if (r.total !== 5 || r.timedOut || ms >= 2000) fails.push(`kørsel ${k} (${size}): total ${r.total}, ${ms} ms, timedOut ${r.timedOut}`);
    if (l.logs.some((x) => x.includes("D-K1:"))) fails.push(`kørsel ${k}: sikkerhedsnettet blev brugt`);
    await closeApp(l); l = null;
  }
  expect(fails, fails.join("\n")).toEqual([]);
});

test("E10: 600 sider, søg «Page» straks efter åbning (1200 forekomster, ingen timeout)", async () => {
  test.setTimeout(60_000 + N * 20_000);
  const fails: string[] = [];
  for (let k = 1; k <= N; k++) {
    l = await launch(tmpDir("folio-k16e-"));
    await waitForView(l.page, "library");
    await l.page.evaluate((p) => window.__folioTest!.openPath(p), FIX("large-600.pdf"));
    await waitForDocument(l.page, "large-600.pdf");
    const t0 = Date.now();
    const r = await l.page.evaluate(() => window.__folioTest!.search("Page"));
    const ms = Date.now() - t0;
    if (r.total !== 1200 || r.timedOut || ms >= 2000) fails.push(`kørsel ${k}: total ${r.total}, ${ms} ms, timedOut ${r.timedOut}`);
    if (l.logs.some((x) => x.includes("D-K1:"))) fails.push(`kørsel ${k}: sikkerhedsnettet blev brugt`);
    await closeApp(l); l = null;
  }
  expect(fails, fails.join("\n")).toEqual([]);
});
