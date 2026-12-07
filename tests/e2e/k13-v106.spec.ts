// v1.06: genåbnet fil starter altid på side 1 (Lars, punkt 3), og «Cancel» er den fremhævede knap i overskrivningsspørgsmålet (punkt 6).
import { test, expect, type Page } from "playwright/test";
import path from "node:path";
import { copyFileSync } from "node:fs";
import { FIX, launch, waitForDocument, waitForView, state, closeApp, tmpDir, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

async function goTo(page: Page, n: number): Promise<void> {
  await page.evaluate((p) => window.__folioTest!.goToPage(p), n);
  await expect.poll(async () => (await state(page)).page).toBe(n);
  await page.waitForTimeout(1200); // seneste-listen og session skrives forsinket
}

test("Punkt 3: genåbnet fil starter på side 1 (fra startsidens liste, via Åbn/åbn-sti og efter genstart)", async () => {
  const profile = tmpDir();
  const dir = tmpDir("folio-k13-");
  const file = path.join(dir, "k13-side.pdf");
  copyFileSync(FIX("geometry.pdf"), file);

  l = await launch(profile, [file]);
  await waitForDocument(l.page, "k13-side.pdf");
  expect((await state(l.page)).pageCount).toBeGreaterThanOrEqual(3);
  await goTo(l.page, 3);

  // Tilbage til startsiden og åbn fra ikonlisten: side 1.
  await l.page.evaluate(() => window.__folioTest!.goToLibrary());
  await waitForView(l.page, "library");
  await l.page.getByTestId("recent-item").filter({ hasText: "k13-side.pdf" }).getByTestId("recent-open").click();
  await waitForDocument(l.page, "k13-side.pdf");
  await l.page.waitForTimeout(800);
  expect((await state(l.page)).page).toBe(1);

  // Åbn samme fil igen med en almindelig åbning (åbn sti): også side 1.
  await goTo(l.page, 2);
  await l.page.evaluate((p) => window.__folioTest!.openPath(p), file);
  await waitForDocument(l.page, "k13-side.pdf");
  await l.page.waitForTimeout(800);
  expect((await state(l.page)).page).toBe(1);

  // Genstart med filen som argument (dobbeltklik i Windows), efter at siden 3 er gemt: side 1.
  await goTo(l.page, 3);
  await closeApp(l);
  l = await launch(profile, [file]);
  await waitForDocument(l.page, "k13-side.pdf");
  await l.page.waitForTimeout(800);
  expect((await state(l.page)).page).toBe(1);
});

test("Punkt 6: «Cancel» er fremhævet (primær, grøn) og forvalgt i overskrivningsspørgsmålet; Overwrite er almindelig", async () => {
  const dir = tmpDir("folio-k13b-");
  const file = path.join(dir, "k13-gem.pdf");
  copyFileSync(FIX("small.pdf"), file);
  l = await launch(tmpDir(), [file]);
  const page = l.page;
  await waitForDocument(page, "k13-gem.pdf");
  expect(await page.evaluate(() => window.__folioTest!.addTestHighlight(0))).toBe(true);
  await expect.poll(async () => (await state(page)).dirty, { timeout: 10_000 }).toBe(true);
  await page.locator("body").click({ position: { x: 5, y: 5 } }).catch(() => undefined);
  await page.keyboard.press("Control+s");
  const cancel = page.getByTestId("overwrite-cancel");
  const overwrite = page.getByTestId("overwrite-confirm");
  await expect(cancel).toBeVisible();
  await expect(cancel).toBeFocused();
  await expect(cancel).toHaveClass(/primary/);
  await expect(overwrite).not.toHaveClass(/primary/);
  await expect(page.getByTestId("overwrite-save-as")).not.toHaveClass(/primary/);
  // Annuller-knappen har den grønne accentbaggrund; Overwrite har den ikke.
  const bg = (loc: typeof cancel) => loc.evaluate((el) => getComputedStyle(el).backgroundColor);
  const accent = await page.evaluate(() => {
    const d = document.createElement("div");
    d.style.backgroundColor = "var(--accent)";
    document.body.appendChild(d);
    const c = getComputedStyle(d).backgroundColor;
    d.remove();
    return c;
  });
  expect(await bg(cancel)).toBe(accent);
  expect(await bg(overwrite)).not.toBe(accent);
  await cancel.click();
  await expect(cancel).toBeHidden();
});

test("Punkt 6: samme fremhævning, når overskrivningsspørgsmålet kommer fra «Save» i beskeden om ikke-gemte ændringer", async () => {
  const dir = tmpDir("folio-k13c-");
  const file = path.join(dir, "k13-luk.pdf");
  copyFileSync(FIX("small.pdf"), file);
  l = await launch(tmpDir(), [file]);
  const page = l.page;
  await waitForDocument(page, "k13-luk.pdf");
  expect(await page.evaluate(() => window.__folioTest!.addTestHighlight(0))).toBe(true);
  await expect.poll(async () => (await state(page)).dirty, { timeout: 10_000 }).toBe(true);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  const unsaved = page.getByRole("dialog").filter({ hasText: "Save changes to" });
  await expect(unsaved).toBeVisible();
  await unsaved.getByRole("button", { name: "Save", exact: true }).click();
  const cancel = page.getByTestId("overwrite-cancel");
  await expect(cancel).toBeVisible();
  await expect(cancel).toBeFocused();
  await expect(cancel).toHaveClass(/primary/);
  await expect(page.getByTestId("overwrite-confirm")).not.toHaveClass(/primary/);
  await cancel.click();
  await expect(unsaved).toBeVisible();
});
