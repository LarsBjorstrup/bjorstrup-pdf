// Kriterie 5: natlæsning huskes til og fra efter fuld genstart og er uafhængig af temaet.
import { test, expect } from "playwright/test";
import { FIX, launch, waitForDocument, state, closeApp, tmpDir, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

test("natlæsning til/fra overlever genstart og påvirkes ikke af tema", async () => {
  const profile = tmpDir();
  l = await launch(profile, [FIX("small.pdf")]);
  await waitForDocument(l.page);
  await l.page.evaluate(() => window.__folioTest!.setNightReading(true));
  await l.page.evaluate(() => window.__folioTest!.setTheme("light"));
  expect((await state(l.page)).nightReading).toBe(true);
  await closeApp(l);

  l = await launch(profile, [FIX("small.pdf")]);
  await waitForDocument(l.page);
  let s = await state(l.page);
  expect(s.nightReading).toBe(true);
  expect(s.theme).toBe("light");
  expect(await l.page.evaluate(() => document.querySelector(".folio-night, .night-reading") !== null)).toBe(true);
  await l.page.evaluate(() => window.__folioTest!.setTheme("dark"));
  expect((await state(l.page)).nightReading).toBe(true);
  await l.page.evaluate(() => window.__folioTest!.setNightReading(false));
  await closeApp(l);

  l = await launch(profile, [FIX("small.pdf")]);
  await waitForDocument(l.page);
  s = await state(l.page);
  expect(s.nightReading).toBe(false);
  expect(s.theme).toBe("dark");
});
