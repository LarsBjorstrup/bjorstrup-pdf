// v1.11: nyt design – værktøjspillen, mærket med brillerne, stor standardskrift og at ingen knapper eller menupunkter er forsvundet.
import { test, expect } from "playwright/test";
import { readFileSync } from "node:fs";
import { launch, closeApp, tmpDir, FIX, waitForDocument, waitForView, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

const before = JSON.parse(readFileSync(FIX("inventar-v1.10.json"), "utf8")) as { library: string[]; document: string[]; menu: string[]; shortcuts: string[] };
const labels = (page: import("playwright/test").Page, sel: string) =>
  page.$$eval(sel, (els) => els.map((e) => (e.getAttribute("aria-label") || e.textContent || "").trim()).filter(Boolean));

test("standardskriften er stor: Lars 1 + Normal = 16 px × 1,2", async () => {
  l = await launch(tmpDir());
  await waitForView(l.page, "library");
  const size = await l.page.evaluate(() => parseFloat(getComputedStyle(document.body).fontSize));
  expect(size).toBeCloseTo(19.2, 1);
});

test("mærket med brillerne står i titellinjen, på startsiden og i Om-dialogen", async () => {
  l = await launch(tmpDir(), [FIX("small.pdf")]);
  const page = l.page;
  await waitForDocument(page, "small.pdf");
  await expect(page.locator(".titlebar .brand-mark")).toBeVisible();
  const tb = (await page.locator(".titlebar .brand-mark").boundingBox())!;
  expect(tb.width).toBeGreaterThanOrEqual(20);
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: /About/ }).click();
  await expect(page.locator(".modal .brand-mark")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.__folioTest!.goToLibrary());
  await waitForView(page, "library");
  await expect(page.locator(".library-hero .brand-mark")).toBeVisible();
});

test("værktøjspillen ligger nederst over dokumentet og har alle annoteringsværktøjer", async () => {
  l = await launch(tmpDir(), [FIX("small.pdf")]);
  const page = l.page;
  await waitForDocument(page, "small.pdf");
  const pill = page.getByRole("toolbar", { name: "Annotation toolbar" });
  await expect(pill).toBeVisible();
  await expect(pill).toBeInViewport({ ratio: 1 });
  for (const name of ["Select", "Highlight", "Highlight color", "Draw", "Drawing options", "Text", "Text options", "Sign", "Undo", "Redo"]) {
    await expect(pill.getByRole("button", { name, exact: true })).toBeVisible();
  }
  const pb = (await pill.boundingBox())!;
  const vh = await page.evaluate(() => window.innerHeight);
  expect(pb.y).toBeGreaterThan(vh / 2);
  // Værktøjsvalg åbner opad i en slank popover, der står helt på skærmen.
  await pill.getByRole("button", { name: "Highlight color" }).click();
  const pop = page.getByRole("dialog", { name: "Highlight color" });
  await expect(pop).toBeInViewport({ ratio: 1 });
  const ob = (await pop.boundingBox())!;
  expect(ob.y + ob.height).toBeLessThanOrEqual(pb.y + 1);
  await page.keyboard.press("Escape");
  // Genvejstast og knap styrer samme værktøj.
  await page.keyboard.press("h");
  await expect(pill.getByRole("button", { name: "Highlight", exact: true })).toHaveClass(/is-active/);
  await page.keyboard.press("v");
});

test("ingen knapper, menupunkter eller genveje er forsvundet siden v1.10", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await waitForView(page, "library");
  const lib = await labels(page, "button");
  for (const b of before.library) expect(lib).toContain(b);
  await page.evaluate((p) => window.__folioTest!.openPath(p), FIX("small.pdf"));
  await waitForDocument(page);
  const doc = await labels(page, "button, select, input");
  for (const b of before.document) expect(doc).toContain(b);
  await page.getByRole("button", { name: "More" }).click();
  const menu = await labels(page, '[role="menuitem"]');
  expect(menu).toEqual(before.menu);
  await page.keyboard.press("Escape");
  await page.keyboard.press("?");
  const shortcuts = await page.$$eval(".shortcut-row", (rows) => rows.map((r) => (r.textContent || "").replace(/\s+/g, " ").trim()));
  expect(shortcuts).toEqual(before.shortcuts);
});
