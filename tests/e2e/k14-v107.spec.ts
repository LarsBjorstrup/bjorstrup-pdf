// v1.07 (v1.11: grundstørrelsen er hævet fra 13 px til 16 px efter Lars' ønske om meget stor standardfont): Lars 1 vises 20 % større end de øvrige brugerfladeskrifter, uden at layoutet klippes.
import { test, expect } from "playwright/test";
import path from "node:path";
import { FIX, launch, waitForView, waitForDocument, state, closeApp, tmpDir, type Launched } from "./helpers";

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
  expect(lars).toBeCloseTo(19.2, 1);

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
  expect(await bodySize(page)).toBeCloseTo(16, 1);
  await page.evaluate(() => window.__folioTest!.setUiFont("segoe"));
  await expect.poll(() => scaleVar(page)).toBe("1");
  expect(await bodySize(page)).toBeCloseTo(16, 1);
  await page.evaluate(() => window.__folioTest!.setUiFont("verdana"));
  await expect.poll(() => scaleVar(page)).toBe("1");
  expect(await bodySize(page)).toBeCloseTo(16, 1);

  await page.evaluate(() => window.__folioTest!.setUiFont("lars1"));
  await expect.poll(() => scaleVar(page)).toBe("1.2");
  expect(await bodySize(page)).toBeCloseTo(19.2, 1);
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
      // v1.11: knapper, der bevidst er skjult (flyttet ind i «More»), har ingen størrelse og tæller ikke.
      if (br.width === 0 && br.height === 0) return false;
      return br.bottom > r.bottom + 2 || br.top < r.top - 2 || br.right > r.right + 2 || br.left < r.left - 2;
    }).map((b) => (b as HTMLElement).getAttribute("aria-label") || (b as HTMLElement).textContent || "?");
  });
  expect(overflowed).toEqual([]);
  await page.screenshot({ path: path.join(shotDir, "efter-vaerktoejslinje.png") });
});


const sizeVar = (page: import("playwright/test").Page) =>
  page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--ui-font-size-scale").trim());

test("tekststørrelse: Normal er standard, valgene slår igennem straks, og Extra large klipper ikke", async () => {
  const profile = tmpDir();
  l = await launch(profile);
  const page = l.page;
  await waitForView(page, "library");
  await page.evaluate(async () => { await document.fonts.ready; });

  expect(await sizeVar(page)).toBe("1");
  expect((await state(page)).uiFontSize).toBe("normal");
  // Lars 1 + Normal = 16 × 1,2 (v1.11: grundstørrelse 16 px)
  expect(await bodySize(page)).toBeCloseTo(19.2, 1);

  await page.getByTestId("library-font").click();
  const dialog = page.getByTestId("font-dialog");
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("font-size-normal")).toBeChecked();

  await page.getByTestId("font-size-small").check();
  await expect.poll(() => sizeVar(page)).toBe("0.85");
  expect(await bodySize(page)).toBeCloseTo(16.32, 1); // 16 × 1,2 × 0,85
  await expect.poll(async () => (await state(page)).uiFontSize).toBe("small");

  await page.getByTestId("font-size-large").check();
  await expect.poll(() => sizeVar(page)).toBe("1.2");
  expect(await bodySize(page)).toBeCloseTo(23.04, 1); // 16 × 1,2 × 1,2

  await page.getByTestId("font-size-xlarge").check();
  await expect.poll(() => sizeVar(page)).toBe("1.4");
  expect(await bodySize(page)).toBeCloseTo(26.88, 1); // 16 × 1,2 × 1,4
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 2 && el.scrollHeight <= el.clientHeight + 2)).toBe(true);
  const hero = page.locator(".library-hero h1");
  expect(await hero.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const openBtn = page.getByRole("button", { name: /Open a PDF file/i });
  expect(await openBtn.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  await page.screenshot({ path: path.join(shotDir, "efter-ekstra-stor-startside.png"), fullPage: true });
  await page.getByTestId("font-close").click();

  // Uden Lars 1-korrektion: Arial + Extra large = 16 × 1,4
  await page.evaluate(() => window.__folioTest!.setUiFont("arial"));
  await expect.poll(() => bodySize(page)).toBeCloseTo(22.4, 1);

  await closeApp(l);
  l = await launch(profile);
  await waitForView(l.page, "library");
  expect((await state(l.page)).uiFontSize).toBe("xlarge");
  expect((await state(l.page)).uiFont).toBe("arial");
  expect(await sizeVar(l.page)).toBe("1.4");
  expect(await bodySize(l.page)).toBeCloseTo(22.4, 1);
});

test("Extra large klipper ikke værktøjslinje eller underskriftsdialog", async () => {
  l = await launch(tmpDir(), [FIX("small.pdf")]);
  const page = l.page;
  await waitForDocument(page, "small.pdf");
  await page.evaluate(() => window.__folioTest!.setUiFontSize("xlarge"));
  await expect.poll(() => sizeVar(page)).toBe("1.4");
  const toolbar = page.locator(".toolbar");
  expect(await toolbar.evaluate((el) => el.scrollHeight <= el.clientHeight + 2)).toBe(true);
  const overflowed = await toolbar.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return Array.from(el.querySelectorAll("button, .icon-btn, .btn")).filter((b) => {
      const br = (b as HTMLElement).getBoundingClientRect();
      // v1.11: knapper, der bevidst er skjult (flyttet ind i «More»), har ingen størrelse og tæller ikke.
      if (br.width === 0 && br.height === 0) return false;
      return br.bottom > r.bottom + 2 || br.top < r.top - 2 || br.right > r.right + 2 || br.left < r.left - 2;
    }).map((b) => (b as HTMLElement).getAttribute("aria-label") || "?");
  });
  expect(overflowed).toEqual([]);
  // v1.11: intet må skubbes ud til siden, og «More» skal altid kunne nås.
  expect(await toolbar.evaluate((el) => el.scrollWidth <= el.clientWidth + 2)).toBe(true);
  await expect(page.getByRole("button", { name: "More" })).toBeInViewport();
  await page.screenshot({ path: path.join(shotDir, "efter-ekstra-stor-vaerktoejslinje.png") });

  await page.keyboard.press("g");
  const pad = page.getByTestId("sig-pad");
  await expect(pad).toBeVisible();
  const sig = page.locator(".sig-dialog");
  await expect(sig).toBeVisible();
  const sigSize = await sig.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  // 16 × 1,2 × 1,4
  expect(sigSize).toBeCloseTo(26.88, 1);
  expect(await sig.evaluate((el) => el.scrollWidth <= el.clientWidth + 2 && el.scrollHeight <= el.clientHeight + 2)).toBe(true);
  const hint = page.locator(".sig-pad-hint");
  if (await hint.count()) {
    const padBox = await pad.boundingBox();
    const hintBox = await hint.boundingBox();
    expect(padBox && hintBox).toBeTruthy();
    if (padBox && hintBox) {
      expect(hintBox.x + 1).toBeGreaterThanOrEqual(padBox.x);
      expect(hintBox.x + hintBox.width).toBeLessThanOrEqual(padBox.x + padBox.width + 2);
    }
  }
  await page.screenshot({ path: path.join(shotDir, "efter-ekstra-stor-underskrift.png") });
});


test("sidetalsfelt og zoomfelt klipper ikke ved Extra large, og PDF-siden skifter ikke størrelse", async () => {
  l = await launch(tmpDir(), [FIX("large-600.pdf")]);
  const page = l.page;
  await waitForDocument(page, "large-600.pdf");
  const canvas = page.locator(".page canvas").first();
  await expect(canvas).toBeVisible();
  const before = await canvas.evaluate((el) => {
    const b = el.getBoundingClientRect();
    return { w: b.width, h: b.height, cw: (el as HTMLCanvasElement).width, ch: (el as HTMLCanvasElement).height };
  });

  await page.evaluate(() => window.__folioTest!.setUiFontSize("xlarge"));
  await expect.poll(() => sizeVar(page)).toBe("1.4");
  await page.evaluate(() => window.__folioTest!.goToPage(600));
  const input = page.getByLabel("Page number");
  await expect(input).toHaveValue("600");
  expect(await input.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const count = page.getByLabel("of 600 pages");
  await expect(count).toBeVisible();
  expect(await count.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const zoom = page.locator(".zoom-select");
  await expect(zoom).toBeVisible();
  // scrollWidth på <select> viser ikke option-teksten; mål den valgte tekst i forhold til feltet minus pil.
  expect(await zoom.evaluate((el) => {
    const sel = el as HTMLSelectElement;
    const cs = getComputedStyle(sel);
    const text = sel.options[sel.selectedIndex]?.text ?? "";
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) throw new Error("ingen canvas");
    ctx.font = cs.font;
    const tw = ctx.measureText(text).width;
    const pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    const border = parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
    const arrow = 22;
    return tw <= sel.clientWidth - pad - border - arrow + 1;
  })).toBe(true);

  const after = await canvas.evaluate((el) => {
    const b = el.getBoundingClientRect();
    return { w: b.width, h: b.height, cw: (el as HTMLCanvasElement).width, ch: (el as HTMLCanvasElement).height };
  });
  expect(after.w).toBeCloseTo(before.w, 0);
  expect(after.h).toBeCloseTo(before.h, 0);
  expect(after.cw).toBe(before.cw);
  expect(after.ch).toBe(before.ch);
});
