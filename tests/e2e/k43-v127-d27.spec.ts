// v1.27 (D27): annoteringer ligger aldrig over appens menuer, værktøjslinjer eller paneler. O21 og O22: gemning uden ændringer.
import { test, expect, type Page } from "playwright/test";
import { copyFileSync, existsSync } from "node:fs";
import path from "node:path";
import { FIX, launch, waitForDocument, closeApp, tmpDir, sha256File, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

const tool = (page: Page, name: string) => page.locator(".tool-pill").getByRole("button", { name, exact: true });
const selected = (page: Page) => page.locator(".selectedEditor");

async function open(src: string, edit = true): Promise<Page> {
  const dir = tmpDir();
  const file = path.join(dir, "aftale.pdf");
  copyFileSync(FIX(src), file);
  l = await launch(tmpDir(), [file], { BJPDF_TEST_SAVE_PATH: path.join(dir, "ny.pdf") });
  const page = l.page;
  page.setDefaultTimeout(10_000);
  await waitForDocument(page, "aftale.pdf");
  const win = await l.app.browserWindow(page);
  await win.evaluate((bw) => { bw.setContentSize(1400, 950); });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1400);
  await expect(page.locator('.page[data-page-number="1"] canvas').first()).toBeVisible();
  await page.getByLabel("Zoom", { exact: true }).selectOption("page-fit");
  await page.waitForTimeout(700);
  dirOf = dir;
  if (edit) await enterEdit(page);
  return page;
}

let dirOf = "";
async function enterEdit(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Rediger", exact: true }).click();
  await expect(page.locator(".tool-pill")).toBeVisible();
  await page.waitForTimeout(800);
}

async function drag(page: Page, x1: number, y1: number, x2: number, y2: number): Promise<void> {
  await page.mouse.move(x1, y1);
  await page.mouse.down();
  await page.mouse.move(x2, y2, { steps: 12 });
  await page.mouse.up();
}

async function startSignature(page: Page): Promise<void> {
  await tool(page, "Underskrift").click();
  const p = (await page.getByTestId("sig-pad").boundingBox())!;
  await drag(page, p.x + 60, p.y + 120, p.x + 300, p.y + 50);
}

async function approve(page: Page, total: number): Promise<void> {
  await page.getByTestId("sig-approve").click();
  await expect(page.locator(".stampEditor")).toHaveCount(total);
  await expect(selected(page)).toHaveCount(1);
}

async function firstSignature(page: Page): Promise<void> {
  await startSignature(page);
  await page.getByTestId("sig-use").click();
  await expect(page.getByTestId("sig-approve")).toBeVisible();
  await page.waitForTimeout(1000);
  await approve(page, 1);
}

async function clearToasts(page: Page): Promise<void> {
  await page.locator(".toast button").evaluateAll((bs) => bs.forEach((x) => (x as HTMLElement).click()));
  await expect(page.locator(".toast")).toHaveCount(0);
}

const box = async (page: Page, sel: string) => (await page.locator(sel).first().boundingBox())!;

/** Punkter i fladen, hvor dokumentet ligger øverst, og om den markerede annotering ligger i samme område. */
function probe(page: Page, sel: string): Promise<{ covered: number; overlap: boolean }> {
  return page.locator(sel).first().evaluate((top) => {
    const r = top.getBoundingClientRect();
    const e = document.querySelector(".selectedEditor")?.getBoundingClientRect();
    let covered = 0;
    for (let x = r.left + 10; x < r.right - 10; x += 6) {
      for (let y = r.top + 10; y < r.bottom - 10; y += 6) {
        if (document.elementFromPoint(x, y)?.closest("#viewerContainer")) covered++;
      }
    }
    const overlap = !!e && e.left < r.right - 10 && e.right > r.left + 10 && e.top < r.bottom - 10 && e.bottom > r.top + 10;
    return { covered, overlap };
  });
}

async function expectOnTop(page: Page, sel: string): Promise<void> {
  await expect(selected(page)).toHaveCount(1);
  expect(await probe(page, sel), sel).toEqual({ covered: 0, overlap: true });
}

/** Ruller visningen, så underskriften står ved (x, y). */
async function scrollTo(page: Page, x: number, y: number): Promise<void> {
  await selected(page).evaluate((e, [x, y]) => {
    const r = e.getBoundingClientRect();
    const c = document.getElementById("viewerContainer")!;
    c.scrollLeft += r.left + r.width / 2 - x;
    c.scrollTop += r.top + r.height / 2 - y;
  }, [x, y]);
  await page.waitForTimeout(300);
}

async function moveTo(page: Page, x: number, y: number): Promise<void> {
  const e = await box(page, ".selectedEditor");
  await drag(page, e.x + e.width / 2, e.y + e.height / 2, x, y);
  await expect(selected(page)).toHaveCount(1);
  await page.waitForTimeout(300);
}

async function openMenu(page: Page, name: string) {
  await page.getByRole("button", { name, exact: true }).click();
  const menu = page.locator(`.popover[aria-label="${name}"]`);
  await expect(menu).toBeVisible();
  return menu;
}

async function expectBarFree(page: Page): Promise<void> {
  await expect.poll(() => page.locator(".selectedEditor .editToolbar").evaluate((bar) => {
    const r = bar.getBoundingClientRect();
    const pill = document.querySelector(".tool-pill")!.getBoundingClientRect();
    if (r.left < pill.right && r.right > pill.left && r.top < pill.bottom && r.bottom > pill.top) return "overlap";
    const e = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return e && bar.contains(e) ? "fri" : "dækket";
  })).toBe("fri");
}

for (const src of ["korpus/01-almindelig-tekst.pdf", "korpus/04-signeret.pdf"]) {
  test("D27: menuerne i værktøjslinjen ligger over en markeret underskrift (" + src + ")", async () => {
    const page = await open(src);
    await firstSignature(page);
    await clearToasts(page);
    for (const name of ["Overstregningsfarve", "Tekstindstillinger", "Tegneindstillinger"]) {
      const menu = await openMenu(page, name);
      await expectOnTop(page, ".popover");
      const swatch = menu.locator('.swatch[aria-pressed="false"]').first();
      if (await swatch.count()) {
        const label = (await swatch.getAttribute("aria-label"))!;
        const b = (await swatch.boundingBox())!;
        await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
        await expect(menu.locator(`.swatch[aria-label="${label}"]`)).toHaveAttribute("aria-pressed", "true");
      }
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
    }
    // Annoteringens egen lille værktøjslinje ligger fri og virker stadig.
    await expectBarFree(page);
    await page.locator(".selectedEditor .editToolbar .deleteButton").click();
    await expect(page.locator(".stampEditor")).toHaveCount(0);
  });
}

test("D27: værktøjslinjen, «More» og sidepanelet ligger over en markeret underskrift", async () => {
  const page = await open("korpus/01-almindelig-tekst.pdf");
  await firstSignature(page);
  await clearToasts(page);
  await page.getByLabel("Zoom", { exact: true }).selectOption("2");
  await page.waitForTimeout(800);
  // Værktøjslinjen nederst.
  const pill = await box(page, ".tool-pill");
  await scrollTo(page, pill.x + pill.width / 2, 450);
  await moveTo(page, pill.x + pill.width / 2, 400);
  await scrollTo(page, pill.x + pill.width / 2, pill.y);
  await expectOnTop(page, ".tool-pill");
  // D19: ligger linjens naturlige plads på pillen, flyttes den fri.
  const e = await box(page, ".selectedEditor");
  await scrollTo(page, pill.x + pill.width / 2, pill.y - e.height / 2 - 10);
  await expectBarFree(page);

  // «More» i toppen.
  const menu = await openMenu(page, "More");
  const m = (await menu.boundingBox())!;
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await scrollTo(page, 800, 450);
  await moveTo(page, 1250, 250);
  await scrollTo(page, m.x + m.width / 2, m.y + m.height / 2);
  await openMenu(page, "More");
  await expectOnTop(page, ".popover");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  // I et smalt vindue ligger miniaturerne over dokumentet.
  const win = await l!.app.browserWindow(page);
  await win.evaluate((bw) => { bw.setContentSize(800, 800); });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(800);
  await page.waitForTimeout(800);
  const side = await box(page, ".sidebar");
  await scrollTo(page, 600, 400);
  await moveTo(page, 450, 400);
  await scrollTo(page, side.x + side.width, 400);
  await expectOnTop(page, ".sidebar");
});

const nothing = (page: Page) => page.locator(".toast").filter({ hasText: "There are no changes to save." });
async function expectNothingToSave(page: Page): Promise<void> {
  await clearToasts(page);
  await page.keyboard.press("Control+s");
  await expect(nothing(page)).toBeVisible();
  await expect(page.locator(".modal")).toHaveCount(0);
}

test("O22: Ctrl+S uden ændringer gemmer intet, både før Rediger og lige efter en gemt kopi", async () => {
  const page = await open("korpus/04-signeret.pdf", false);
  const file = path.join(dirOf, "aftale.pdf");
  const before = sha256File(file);
  await expectNothingToSave(page);
  await enterEdit(page);
  await firstSignature(page);
  await page.keyboard.press("Control+s");
  await page.getByTestId("save-copy-confirm").click();
  await expect(page.locator(".save-state")).toHaveCount(0, { timeout: 20_000 });
  await expectNothingToSave(page);
  expect(sha256File(file)).toBe(before);
});

test("O21: originalen er beskyttet, også når en uændret kopi blev gemt først", async () => {
  const page = await open("korpus/04-signeret.pdf", false);
  const file = path.join(dirOf, "aftale.pdf");
  const before = sha256File(file);
  await page.keyboard.press("Control+Shift+s");
  await expect.poll(() => existsSync(path.join(dirOf, "ny.pdf"))).toBe(true);
  await expect(page.locator(".toast").filter({ hasText: "Saved as ny.pdf" })).toBeVisible();
  await enterEdit(page);
  await firstSignature(page);
  await l!.app.evaluate((_e, p) => { process.env.BJPDF_TEST_SAVE_PATH = p; }, file);
  await page.keyboard.press("Control+s");
  await expect(page.getByTestId("save-copy-dialog")).toContainText("aftale.pdf");
  await page.getByTestId("save-copy-confirm").click();
  await expect(page.locator(".toast").filter({ hasText: "can't be replaced" })).toBeVisible();
  expect(sha256File(file)).toBe(before);
});
