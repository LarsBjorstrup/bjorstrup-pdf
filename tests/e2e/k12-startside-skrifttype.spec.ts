// v1.05 del 2 (K12): L-341 startside med seneste filer og valg af brugerfladens skrifttype.
// Filer kopieres til tmp-mapper; testene sletter aldrig filer (flytning sker med renameSync).
import { test, expect, type Page } from "playwright/test";
import { copyFileSync, existsSync, renameSync } from "node:fs";
import path from "node:path";
import { FIX, launch, waitForDocument, waitForView, state, closeApp, tmpDir, sha256File, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

const recentItem = (page: Page, name: string) => page.getByTestId("recent-item").filter({ hasText: name });
const recentPaths = (page: Page): Promise<string[]> =>
  page.evaluate(async () => {
    const hooks = window.__folioTest as unknown as { getRecent(): Promise<Array<{ path: string }>> };
    return (await hooks.getRecent()).map((e) => e.path);
  });
const uiFontAttr = (page: Page) => page.evaluate(() => document.documentElement.dataset.uiFont ?? null);

/** Åbner en fil, lader seneste-listen blive skrevet og går tilbage til startsiden. */
async function openThenLibrary(page: Page, file: string): Promise<void> {
  await page.evaluate((p) => window.__folioTest!.openPath(p), file);
  await waitForDocument(page, path.basename(file));
  await page.waitForTimeout(1200); // miniature og session skrives forsinket
  await page.evaluate(() => window.__folioTest!.goToLibrary());
  await waitForView(page, "library");
}

test("L-341 (a+b): X fjerner kun fra listen; genstart uden fil viser startsiden med de øvrige filer", async () => {
  const profile = tmpDir();
  const dir = tmpDir("folio-k12-files-");
  const keep = path.join(dir, "k12-keep.pdf");
  const removed = path.join(dir, "k12-remove.pdf");
  copyFileSync(FIX("small.pdf"), keep);
  copyFileSync(FIX("small.pdf"), removed);
  const hashBefore = sha256File(removed);

  l = await launch(profile);
  await waitForView(l.page, "library");
  await openThenLibrary(l.page, keep);
  await openThenLibrary(l.page, removed);
  await expect(recentItem(l.page, "k12-keep.pdf")).toHaveCount(1);
  await expect(recentItem(l.page, "k12-remove.pdf")).toHaveCount(1);

  // (a) X er altid synligt – også uden hover – og fjerner kun elementet fra listen.
  await l.page.mouse.move(1, 1);
  const x = recentItem(l.page, "k12-remove.pdf").getByTestId("recent-remove");
  await expect(x).toBeVisible();
  await expect(x).toHaveAttribute("aria-label", "Remove k12-remove.pdf from recent");
  expect(await x.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");

  await x.click();
  await expect(recentItem(l.page, "k12-remove.pdf")).toHaveCount(0);
  await expect(recentItem(l.page, "k12-keep.pdf")).toHaveCount(1);
  await expect.poll(() => recentPaths(l!.page)).not.toContain(removed);
  expect(await recentPaths(l.page)).toContain(keep);
  expect((await state(l.page)).view).toBe("library");
  expect(existsSync(removed)).toBe(true);
  expect(sha256File(removed)).toBe(hashBefore);
  await closeApp(l);

  // (b) Genstart med samme profil og uden fil-argument: startsiden, ingen åben fil, listen er bevaret.
  l = await launch(profile);
  await waitForView(l.page, "library");
  await l.page.waitForTimeout(2000); // Å1: intet må åbne af sig selv
  const s = await state(l.page);
  expect(s.view).toBe("library");
  expect(s.path).toBeNull();
  await expect(recentItem(l.page, "k12-keep.pdf")).toHaveCount(1);
  await expect(recentItem(l.page, "k12-remove.pdf")).toHaveCount(0);

  // Listen står i venstre side, åbn-feltet til højre (kun i brede vinduer).
  if ((await l.page.evaluate(() => window.innerWidth)) >= 700) {
    const list = await l.page.locator(".library-recent").boundingBox();
    const hero = await l.page.locator(".library-hero").boundingBox();
    expect(Boolean(list && hero && list.x + list.width <= hero.x + 1)).toBe(true);
  }

  // Klik på elementet åbner filen.
  await recentItem(l.page, "k12-keep.pdf").getByTestId("recent-open").click();
  await waitForDocument(l.page, "k12-keep.pdf");
  expect(sha256File(removed)).toBe(hashBefore);
});

test("L-341 (c): flyttet fil giver 'File not found'; Keep beholder, Remove from list fjerner", async () => {
  const profile = tmpDir();
  const dir = tmpDir("folio-k12-files-");
  const file = path.join(dir, "k12-moved.pdf");
  const elsewhere = path.join(dir, "flyttet.pdf");
  copyFileSync(FIX("small.pdf"), file);

  l = await launch(profile);
  await waitForView(l.page, "library");
  await openThenLibrary(l.page, file);
  renameSync(file, elsewhere);

  const item = recentItem(l.page, "k12-moved.pdf");
  const dialog = l.page.getByTestId("missing-dialog");
  await item.getByTestId("recent-open").click();
  await expect(dialog).toBeVisible();
  await expect(l.page.getByRole("dialog", { name: "File not found" })).toBeVisible();
  await expect(dialog).toContainText("“k12-moved.pdf” could not be found");
  await expect(l.page.getByTestId("missing-keep")).toBeFocused();
  await expect(l.page.locator(".toast.error")).toHaveCount(0);

  // Keep lader elementet stå.
  await l.page.getByTestId("missing-keep").click();
  await expect(dialog).toHaveCount(0);
  await expect(item).toHaveCount(1);
  expect((await state(l.page)).view).toBe("library");

  // Esc = Keep.
  await item.getByTestId("recent-open").click();
  await expect(dialog).toBeVisible();
  await l.page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(item).toHaveCount(1);

  // Remove from list fjerner det – og ingen fil røres.
  await item.getByTestId("recent-open").click();
  await expect(dialog).toBeVisible();
  await l.page.getByTestId("missing-remove").click();
  await expect(dialog).toHaveCount(0);
  await expect(item).toHaveCount(0);
  await expect.poll(() => recentPaths(l!.page)).not.toContain(file);
  await expect(l.page.locator(".toast.error")).toHaveCount(0);
  expect(existsSync(elsewhere)).toBe(true);
});

test("Skrifttype (d): standard er Lars 1, og den pakkede font indlæses", async () => {
  l = await launch(tmpDir());
  await waitForView(l.page, "library");
  expect(await uiFontAttr(l.page)).toBe("lars1");
  expect((await state(l.page)).uiFont).toBe("lars1");
  expect(await l.page.evaluate(() => getComputedStyle(document.body).fontFamily)).toContain("Lars 1");

  await l.page.evaluate(async () => { await document.fonts.ready; });
  await expect.poll(() => l!.page.evaluate(() => document.fonts.check('13px "Lars 1"')), { timeout: 15_000 }).toBe(true);
  // check() er også sand, hvis ingen @font-face matcher; derfor kontrolleres selve fonten også.
  await expect
    .poll(() => l!.page.evaluate(() =>
      Array.from(document.fonts as unknown as Iterable<FontFace>).some((f) => f.family.replace(/["']/g, "") === "Lars 1" && f.status === "loaded"),
    ), { timeout: 15_000 })
    .toBe(true);

  // Dokumentvisningen følger ikke brugerfladens skrift.
  expect(await l.page.evaluate(() => getComputedStyle(document.querySelector(".pdfViewer")!).fontFamily)).not.toContain("Lars 1");

  // Testkrogen går samme vej som dialogen.
  await l.page.evaluate(() => window.__folioTest!.setUiFont("verdana"));
  await expect.poll(() => uiFontAttr(l!.page)).toBe("verdana");
  await expect.poll(async () => (await state(l!.page)).uiFont).toBe("verdana");
});

test("Skrifttype (e): Arial vælges i dialogen, slår igennem straks og huskes efter genstart", async () => {
  const profile = tmpDir();
  l = await launch(profile);
  await waitForView(l.page, "library");

  await l.page.getByTestId("library-font").click();
  const dialog = l.page.getByTestId("font-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('input[type="radio"][value="lars1"]')).toBeChecked();
  // Hver etiket vises i sin egen skrift.
  expect(await dialog.locator('[data-font-label="arial"]').evaluate((el) => getComputedStyle(el).fontFamily)).toContain("Arial");
  expect(await dialog.locator('[data-font-label="verdana"]').evaluate((el) => getComputedStyle(el).fontFamily)).toContain("Verdana");

  await dialog.locator('input[type="radio"][value="arial"]').check();
  await expect.poll(() => uiFontAttr(l!.page)).toBe("arial");
  expect(await l.page.evaluate(() => getComputedStyle(document.body).fontFamily)).toContain("Arial");
  await expect.poll(() => l!.page.evaluate(async () => (await window.folio!.getSettings()).uiFont)).toBe("arial");

  await l.page.getByTestId("font-close").click();
  await expect(dialog).toHaveCount(0);
  await closeApp(l);

  l = await launch(profile);
  await waitForView(l.page, "library");
  expect(await uiFontAttr(l.page)).toBe("arial");
  expect((await state(l.page)).uiFont).toBe("arial");
  expect(await l.page.evaluate(() => getComputedStyle(document.body).fontFamily)).toContain("Arial");
});
