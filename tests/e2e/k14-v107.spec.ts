// v1.07: Lars 1 vises 20 % større end de øvrige brugerfladeskrifter, uden at layoutet klippes.
import { test, expect } from "playwright/test";
import path from "node:path";
import { FIX, launch, waitForView, waitForDocument, closeApp, tmpDir, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

const shotDir = process.env.PROBE_OUT || "/workspace/folio/probe-v107";

const bodySize = (page: import("playwright/test").Page) =>
  page.evaluate(() => parseFloat(getComputedStyle(document.body).fontSize));
const scaleVar = (page: import("playwright/test").Page) =>
  page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--ui-font-scale").trim());

test("Lars 1 er 20 % større end Arial, og de øvrige skrifttyper er uændrede", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await waitForView(page, "library");
  await page.evaluate(async () => { await document.fonts.ready; });

  expect(await scaleVar(page)).toBe("1.2");
  const lars = await bodySize(page);
  expect(lars).toBeCloseTo(15.6, 1);

  const hero = page.locator(".library-hero h1");
  const recent = page.locator(".library-recent");
  const openBtn = page.getByRole("button", { name: /Open a PDF file/i });
  await expect(hero).toBeVisible();
  await expect(openBtn).toBeVisible();
  // Teksten er ikke klippet i overskrift eller åbn-knap.
  expect(await hero.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const btnBox = await openBtn.boundingBox();
  expect(btnBox).not.toBeNull();
  expect(btnBox!.height).toBeGreaterThan(20);
  expect(await openBtn.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  // Listen til venstre er synlig og ruller internt, ikke ud over vinduet.
  const recBox = await recent.boundingBox();
  const win = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
  expect(recBox).not.toBeNull();
  expect(recBox!.x).toBeGreaterThanOrEqual(0);
  expect(recBox!.y + recBox!.height).toBeLessThanOrEqual(win.h + 1);

  await page.screenshot({ path: path.join(shotDir, "efter-startside.png"), fullPage: true });
  await page.getByTestId("library-font").click();
  const dialog = page.getByTestId("font-dialog");
  await expect(dialog).toBeVisible();
  // Dialogen rummer alle fire valg uden klip.
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 2 && el.scrollHeight <= el.clientHeight + 2)).toBe(true);
  await page.screenshot({ path: path.join(shotDir, "efter-fontdialog.png") });
  await page.getByTestId("font-close").click();

  await page.evaluate(() => window.__folioTest!.setUiFont("arial"));
  await expect.poll(() => scaleVar(page)).toBe("1");
  expect(await bodySize(page)).toBeCloseTo(13, 1);
  await page.evaluate(() => window.__folioTest!.setUiFont("segoe"));
  await expect.poll(() => scaleVar(page)).toBe("1");
  expect(await bodySize(page)).toBeCloseTo(13, 1);
  await page.evaluate(() => window.__folioTest!.setUiFont("verdana"));
  await expect.poll(() => scaleVar(page)).toBe("1");
  expect(await bodySize(page)).toBeCloseTo(13, 1);

  await page.evaluate(() => window.__folioTest!.setUiFont("lars1"));
  await expect.poll(() => scaleVar(page)).toBe("1.2");
  expect(await bodySize(page)).toBeCloseTo(15.6, 1);
});

test("værktøjslinjen klipper ikke ved Lars 1, når et dokument er åbent", async () => {
  l = await launch(tmpDir(), [FIX("small.pdf")]);
  const page = l.page;
  await waitForDocument(page, "small.pdf");
  await page.evaluate(async () => { await document.fonts.ready; });
  const toolbar = page.locator(".toolbar");
  await expect(toolbar).toBeVisible();
  expect(await toolbar.evaluate((el) => el.scrollHeight <= el.clientHeight + 2)).toBe(true);
  const overflowed = await toolbar.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return Array.from(el.querySelectorAll("button, .icon-btn, .btn")).filter((b) => {
      const br = (b as HTMLElement).getBoundingClientRect();
      return br.bottom > r.bottom + 2 || br.top < r.top - 2;
    }).map((b) => (b as HTMLElement).getAttribute("aria-label") || (b as HTMLElement).textContent || "?");
  });
  expect(overflowed).toEqual([]);
  await page.screenshot({ path: path.join(shotDir, "efter-vaerktoejslinje.png") });
});
