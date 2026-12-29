// v1.27: en markeret annotering må ikke ligge over dialoger eller blokere for en underskrift nummer to.
import { test, expect, type Page } from "playwright/test";
import { copyFileSync } from "node:fs";
import path from "node:path";
import { FIX, launch, waitForDocument, closeApp, tmpDir, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

const tool = (page: Page, name: string) => page.locator(".tool-pill").getByRole("button", { name, exact: true });
const selected = (page: Page) => page.locator(".selectedEditor");

async function open(src: string): Promise<Page> {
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
  await page.getByRole("button", { name: "Rediger", exact: true }).click();
  await expect(page.locator(".tool-pill")).toBeVisible();
  await page.waitForTimeout(800);
  return page;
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

/** Antal punkter i fladen, hvor noget andet end fladen selv ligger øverst. Beskeder må gerne ligge over en dialog. */
function covered(page: Page, sel: string): Promise<number> {
  return page.locator(sel).evaluate((top) => {
    const r = top.getBoundingClientRect();
    let n = 0;
    for (let x = r.left + 12; x < r.right - 12; x += 8) {
      for (let y = r.top + 12; y < r.bottom - 12; y += 8) {
        const e = document.elementFromPoint(x, y);
        if (!e || !(top.contains(e) || e.closest(".toast"))) n++;
      }
    }
    return n;
  });
}

for (const src of ["korpus/01-almindelig-tekst.pdf", "korpus/04-signeret.pdf"]) {
  test("Underskrift nummer to kan tilføjes og flyttes, mens den første er markeret (" + src + ")", async () => {
    const page = await open(src);
    await firstSignature(page);
    await startSignature(page);
    await expect(selected(page)).toHaveCount(0);
    expect(await covered(page, ".modal")).toBe(0);
    await page.getByTestId("sig-use").click();
    const box = page.getByTestId("sig-place-box");
    await expect(box).toBeVisible();
    await page.waitForTimeout(1000);
    expect(await covered(page, ".sig-place-box")).toBe(0);

    const old = (await page.locator(".stampEditor").first().boundingBox())!;
    const b = (await box.boundingBox())!;
    await drag(page, b.x + b.width / 2, b.y + b.height / 2, b.x + b.width / 2, b.y + b.height / 2 - 200);
    expect(b.y - (await box.boundingBox())!.y).toBeGreaterThan(150);
    expect((await page.locator(".stampEditor").first().boundingBox())!.y).toBeCloseTo(old.y, 0);
    await approve(page, 2);

    if (src.includes("signeret")) {
      // Også en fritekst, der er ved at blive skrevet, slippes og bevares.
      await tool(page, "Ny tekst").click();
      await page.waitForTimeout(600);
      const pg = (await page.locator(".page canvas").first().boundingBox())!;
      await page.mouse.click(pg.x + pg.width * 0.3, pg.y + pg.height * 0.35);
      await expect(page.locator(".freeTextEditor .internal")).toBeFocused();
      await page.keyboard.type("29.12.2026");
      await tool(page, "Underskrift").click();
      await expect(page.getByTestId("sig-pad")).toBeVisible();
      await expect(selected(page)).toHaveCount(0);
      await page.getByTestId("sig-cancel").click();
      await expect(page.locator(".freeTextEditor")).toHaveText("29.12.2026");
    }
  });

  test("En markeret underskrift ligger under gemmedialogen (" + src + ")", async () => {
    const page = await open(src);
    await firstSignature(page);
    await page.locator(".toast button").evaluateAll((bs) => bs.forEach((x) => (x as HTMLElement).click()));
    await expect(page.locator(".toast")).toHaveCount(0);
    await expect(selected(page)).toHaveCount(1);
    const e = (await selected(page).boundingBox())!;
    await drag(page, e.x + e.width / 2, e.y + e.height * 0.3, 700, 475);
    await expect(selected(page)).toHaveCount(1);
    const m = (await selected(page).boundingBox())!;
    await page.keyboard.press("Control+s");
    const dlg = page.locator(".modal");
    await expect(dlg).toBeVisible();
    await page.waitForTimeout(400);
    await expect(selected(page)).toHaveCount(1);
    const d = (await dlg.boundingBox())!;
    expect(m.y + m.height / 2).toBeGreaterThan(d.y);
    expect(m.y + m.height / 2).toBeLessThan(d.y + d.height);
    expect(await covered(page, ".modal")).toBe(0);
    await page.keyboard.press("Escape");
    await expect(dlg).toHaveCount(0);
  });
}
