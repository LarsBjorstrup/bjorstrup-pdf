// Kriterie 4 ændret i v1.04 (Å1, Lars 6.12.2026): start uden fil er altid ren – sidste fil genåbnes ikke.
// En fil åbnet direkte åbnes stadig.
import { test, expect } from "playwright/test";
import { FIX, launch, waitForDocument, waitForView, state, closeApp, tmpDir, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

test("Å1: genstart uden fil åbner ingen fil; direkte fil åbnes; bibliotek genåbner ikke", async () => {
  const profile = tmpDir();
  l = await launch(profile, [FIX("small.pdf")]);
  await waitForDocument(l.page, "small.pdf");
  await l.page.evaluate(() => window.__folioTest!.goToPage(4));
  await expect.poll(async () => (await state(l!.page)).page).toBe(4);
  await l.page.waitForTimeout(1200); // gemning af session er forsinket 500 ms
  await closeApp(l);

  l = await launch(profile);
  await waitForView(l.page, "library");
  await l.page.waitForTimeout(2500);
  expect((await state(l.page)).view).toBe("library");
  expect((await state(l.page)).path).toBeNull();
  await closeApp(l);

  l = await launch(profile, [FIX("geometry.pdf")]);
  await waitForDocument(l.page, "geometry.pdf");
  await l.page.evaluate(() => window.__folioTest!.goToLibrary());
  await waitForView(l.page, "library");
  await l.page.waitForTimeout(800);
  await closeApp(l);

  l = await launch(profile);
  await l.page.waitForTimeout(2500);
  expect((await state(l.page)).view).toBe("library");
});
