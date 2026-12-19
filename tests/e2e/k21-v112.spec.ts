// v1.12: trækbare skillelinjer, standardskrift 18 px (med migrering) og ingen overlap mellem besked og værktøjspille.
import { test, expect } from "playwright/test";
import type { Page } from "playwright/test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { launch, closeApp, tmpDir, FIX, waitForDocument, waitForView, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

type Box = { x: number; y: number; width: number; height: number };
const st = (page: Page) => page.evaluate(() => window.__folioTest!.getState());
const boxOf = async (page: Page, sel: string): Promise<Box> => (await page.locator(sel).first().boundingBox())!;
const centre = (b: Box) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });
/** IndexedDB-skrivninger er asynkrone: giv dem tid før lukning. */
const settle = (page: Page) => page.waitForTimeout(500);

async function drag(page: Page, from: { x: number; y: number }, toX: number): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + (toX - from.x) / 2, from.y, { steps: 4 });
  await page.mouse.move(toX, from.y, { steps: 6 });
  await page.mouse.up();
}

async function openSmall(page: Page): Promise<void> {
  await waitForView(page, "library");
  await page.evaluate((p) => window.__folioTest!.openPath(p), FIX("small.pdf"));
  await waitForDocument(page);
}

test("standardskriften er 18 px på en ny profil", async () => {
  l = await launch(tmpDir());
  await waitForView(l.page, "library");
  expect(await l.page.evaluate(() => parseFloat(getComputedStyle(document.body).fontSize))).toBeCloseTo(18, 1);
  expect((await st(l.page)).uiFontSize).toBe(18);
});

for (const c of [
  { name: "v1.11-standarden 20 uden valg bliver 18", file: { version: 1, theme: "light", uiFont: "lars1", uiFontSize: 20 }, px: 18 },
  { name: "aktivt valgt 20 forbliver 20", file: { version: 1, theme: "light", uiFont: "lars1", uiFontSize: 20, uiFontSizeChosen: true }, px: 20 },
] as const) {
  test(`indstillingsfil fra v1.11: ${c.name}`, async () => {
    const profile = tmpDir();
    writeFileSync(path.join(profile, "folio-settings.json"), JSON.stringify(c.file));
    l = await launch(profile);
    await waitForView(l.page, "library");
    expect((await st(l.page)).uiFontSize).toBe(c.px);
    expect(await l.page.evaluate(() => parseFloat(getComputedStyle(document.body).fontSize))).toBeCloseTo(c.px, 1);
  });
}

test("miniaturernes skillelinje kan trækkes ud og ind og huskes efter genstart", async () => {
  const profile = tmpDir();
  l = await launch(profile);
  let page = l.page;
  await openSmall(page);
  const sep = page.getByRole("separator", { name: "Resize thumbnails" });
  await expect(page.locator(".sidebar")).toBeVisible();
  const w0 = (await boxOf(page, ".sidebar")).width;

  const c0 = centre((await sep.boundingBox())!);
  await drag(page, c0, c0.x + 120);
  await expect.poll(async () => (await boxOf(page, ".sidebar")).width).toBeGreaterThan(w0 + 110);
  const w1 = (await boxOf(page, ".sidebar")).width;
  expect(Math.abs(w1 - (w0 + 120))).toBeLessThanOrEqual(4);

  // Helt til venstre: miniaturerne forsvinder, kun skinnen står tilbage.
  const c1 = centre((await sep.boundingBox())!);
  await drag(page, c1, 2);
  await expect.poll(async () => (await st(page)).sidebarOpen).toBe(false);
  await expect(page.locator(".sidebar")).toBeHidden();
  expect((await boxOf(page, ".reading")).x).toBeLessThanOrEqual(14);
  const rail = page.locator(".splitter.for-sidebar.is-collapsed");
  await expect(rail).toBeVisible();
  await expect(rail).toHaveAttribute("title", "Drag to show thumbnails");

  // Træk skinnen ud igen.
  const rb = (await rail.boundingBox())!;
  await drag(page, centre(rb), 260);
  await expect.poll(async () => (await st(page)).sidebarOpen).toBe(true);
  await expect(page.locator(".sidebar")).toBeVisible();
  const w2 = (await boxOf(page, ".sidebar")).width;
  expect(Math.abs(w2 - (260 - rb.x))).toBeLessThanOrEqual(12);

  await settle(page);
  await closeApp(l);
  l = await launch(profile);
  page = l.page;
  await openSmall(page);
  await expect(page.locator(".sidebar")).toBeVisible();
  expect(Math.abs((await boxOf(page, ".sidebar")).width - w2)).toBeLessThanOrEqual(2);
});

test("sammenfoldede miniaturer forbliver skjult efter genstart, og «Thumbnails» genåbner i sidste bredde", async () => {
  const profile = tmpDir();
  l = await launch(profile);
  let page = l.page;
  await openSmall(page);
  const w0 = (await boxOf(page, ".sidebar")).width;
  const sep = page.getByRole("separator", { name: "Resize thumbnails" });
  await drag(page, centre((await sep.boundingBox())!), 2);
  await expect.poll(async () => (await st(page)).sidebarOpen).toBe(false);
  await settle(page);
  await closeApp(l);

  l = await launch(profile);
  page = l.page;
  await openSmall(page);
  await expect.poll(async () => (await st(page)).sidebarOpen).toBe(false);
  await expect(page.locator(".sidebar")).toBeHidden();
  await expect(page.locator(".splitter.for-sidebar.is-collapsed")).toBeVisible();
  await page.getByRole("button", { name: "Thumbnails", exact: true }).click();
  await expect(page.locator(".sidebar")).toBeVisible();
  expect(Math.abs((await boxOf(page, ".sidebar")).width - w0)).toBeLessThanOrEqual(2);
});

test("listen på startsiden kan trækkes ud og ind og huskes efter genstart", async () => {
  const profile = tmpDir();
  l = await launch(profile);
  let page = l.page;
  await openSmall(page);
  await page.evaluate(() => window.__folioTest!.goToLibrary());
  await waitForView(page, "library");
  await expect(page.getByTestId("recent-item").first()).toBeVisible();
  const sep = page.getByRole("separator", { name: "Resize recent list" });
  const w0 = (await boxOf(page, ".library-recent")).width;

  const c0 = centre((await sep.boundingBox())!);
  await drag(page, c0, c0.x + 120);
  await expect.poll(async () => (await boxOf(page, ".library-recent")).width).toBeGreaterThan(w0 + 110);
  expect(Math.abs((await boxOf(page, ".library-recent")).width - (w0 + 120))).toBeLessThanOrEqual(4);

  await drag(page, centre((await sep.boundingBox())!), 2);
  await expect.poll(async () => (await st(page)).libraryListOpen).toBe(false);
  await expect(page.locator(".library-recent")).toBeHidden();
  expect((await boxOf(page, ".library-hero")).x).toBeLessThanOrEqual(14);
  const rail = page.locator(".splitter.for-library.is-collapsed");
  await expect(rail).toBeVisible();

  const rb = (await rail.boundingBox())!;
  await drag(page, centre(rb), 300);
  await expect.poll(async () => (await st(page)).libraryListOpen).toBe(true);
  const w2 = (await boxOf(page, ".library-recent")).width;
  expect(Math.abs(w2 - (300 - rb.x))).toBeLessThanOrEqual(12);
  await settle(page);
  await closeApp(l);

  l = await launch(profile);
  page = l.page;
  await waitForView(page, "library");
  await expect(page.locator(".library-recent")).toBeVisible();
  expect(Math.abs((await boxOf(page, ".library-recent")).width - w2)).toBeLessThanOrEqual(2);

  // Sammenfoldet huskes også.
  await drag(page, centre((await page.getByRole("separator", { name: "Resize recent list" }).boundingBox())!), 2);
  await expect.poll(async () => (await st(page)).libraryListOpen).toBe(false);
  await settle(page);
  await closeApp(l);
  l = await launch(profile);
  page = l.page;
  await waitForView(page, "library");
  expect((await st(page)).libraryListOpen).toBe(false);
  await expect(page.locator(".library-recent")).toBeHidden();
  await expect(page.locator(".splitter.for-library.is-collapsed")).toBeVisible();
});

test("tastatur på skillelinjen: ArrowRight +16, Home folder sammen, Enter genåbner", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await openSmall(page);
  const sep = page.getByRole("separator", { name: "Resize thumbnails" });
  await sep.focus();
  const w0 = (await st(page)).sidebarWidth;
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await st(page)).sidebarWidth).toBe(w0 + 16);
  await expect(sep).toHaveAttribute("aria-valuenow", String(w0 + 16));
  await page.keyboard.press("Home");
  await expect.poll(async () => (await st(page)).sidebarOpen).toBe(false);
  await expect(page.locator(".sidebar")).toBeHidden();
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await st(page)).sidebarOpen).toBe(true);
  expect((await st(page)).sidebarWidth).toBe(w0 + 16);
});

// E-v1.11: beskeden må aldrig dække værktøjspillen, heller ikke når pillen fylder flere rækker.
for (const v of [
  { w: 960, h: 720, size: 24 },
  { w: 960, h: 720, size: 20 },
  { w: 960, h: 720, size: 14 },
  { w: 700, h: 600, size: 24 },
] as const) {
  test(`besked og værktøjspille overlapper ikke (${v.w}×${v.h}, ${v.size} px, miniaturer og søgning åbne)`, async () => {
    l = await launch(tmpDir());
    const page = l.page;
    await openSmall(page);
    expect((await page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
    await page.evaluate((s) => window.__folioTest!.setUiFontSize(s), v.size);
    const win = await l.app.browserWindow(page);
    await win.evaluate((w, s) => w.setSize(s.w, s.h), { w: v.w, h: v.h });
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(v.w);
    expect((await st(page)).sidebarOpen).toBe(true);
    await page.keyboard.press("Control+f");
    await expect(page.locator(".search-panel")).toBeVisible();

    await page.evaluate(() => { void Promise.resolve(window.__folioTest!.openPath("/findes-ikke/x.pdf")).catch(() => undefined); });
    await expect(page.locator(".toast").first()).toBeVisible();
    await waitForDocument(page);
    // En besked mere: stakken vokser opad.
    await page.evaluate(() => { void Promise.resolve(window.__folioTest!.openPath("/findes-ikke/y.pdf")).catch(() => undefined); });
    await waitForDocument(page);
    await page.waitForTimeout(300);

    const pill = page.getByRole("toolbar", { name: "Redigeringsværktøjer" });
    await expect(pill).toBeVisible();
    await expect.poll(async () => {
      const pb = await pill.boundingBox();
      const bottoms = await page.locator(".toast").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().bottom));
      if (!pb || bottoms.length === 0) return -999;
      return pb.y - Math.max(...bottoms);
    }).toBeGreaterThanOrEqual(7);

    const pb = (await pill.boundingBox())!;
    const published = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--pill-h")));
    expect(Math.abs(published - pb.height)).toBeLessThanOrEqual(1);
    const vw = await page.evaluate(() => window.innerWidth);
    const vh = await page.evaluate(() => window.innerHeight);
    expect(pb.x).toBeGreaterThanOrEqual(0);
    expect(pb.x + pb.width).toBeLessThanOrEqual(vw + 1);
    expect(pb.y + pb.height).toBeLessThanOrEqual(vh + 1);
  });
}
