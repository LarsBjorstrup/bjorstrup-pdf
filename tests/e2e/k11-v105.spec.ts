// v1.05: D6 (forældet markering efter gentag), D7 (Gem spørger før overskrivning) og Ø1 (zoom med musehjul).
import { test, expect, type Page } from "playwright/test";
import path from "node:path";
import { copyFileSync, existsSync } from "node:fs";
import { FIX, launch, waitForDocument, state, closeApp, tmpDir, sha256File, inspectPdf, count, testSignatureDataUrl, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

const signatures = (page: Page) => page.evaluate(() => window.__folioTest!.getSignatureCount());
const selectedEditors = (page: Page) => page.locator(".selectedEditor").count();
const focusWindow = (page: Page) => page.locator("body").click({ position: { x: 5, y: 5 } }).catch(() => undefined);

/** Åbner small.pdf med ét underskriftsstempel på side 1. */
async function openWithStamp(): Promise<Page> {
  l = await launch(tmpDir(), [FIX("small.pdf")]);
  const page = l.page;
  await waitForDocument(page, "small.pdf");
  const img = await testSignatureDataUrl(page);
  await page.evaluate((d) => window.__folioTest!.addStampRaw(0, [100, 600, 250, 650], d), img);
  await expect.poll(() => signatures(page)).toBe(1);
  await page.waitForTimeout(500);
  return page;
}

/** Kopierer small.pdf til `dir/name`, åbner kopien og laver en ikke-gemt ændring. */
async function openCopyWithHighlight(dir: string, name: string, extraEnv: Record<string, string> = {}): Promise<{ page: Page; file: string }> {
  const file = path.join(dir, name);
  copyFileSync(FIX("small.pdf"), file);
  l = await launch(tmpDir(), [file], extraEnv);
  const page = l.page;
  await waitForDocument(page, name);
  expect(await page.evaluate(() => window.__folioTest!.addTestHighlight(0))).toBe(true);
  await expect.poll(async () => (await state(page)).dirty, { timeout: 10_000 }).toBe(true);
  return { page, file };
}

test("D6: gentag af underskrift efterlader ingen markering", async () => {
  const page = await openWithStamp();
  await page.locator("#viewerContainer").click({ position: { x: 5, y: 5 } }).catch(() => undefined);
  await page.keyboard.press("Control+z");
  await expect.poll(() => signatures(page)).toBe(0);
  await page.keyboard.press("Control+y");
  await expect.poll(() => signatures(page)).toBe(1);
  await page.waitForTimeout(1500);
  expect(await selectedEditors(page)).toBe(0);
  expect(await signatures(page)).toBe(1);
  expect((await state(page)).tool).toBe("select");
});

test("D6: Esc fjerner markeringen uden at slette", async () => {
  const page = await openWithStamp();
  // I et redigeringsværktøj er en markering gyldig (i Select-tilstand fjernes den straks, D6).
  await page.evaluate(() => window.__folioTest!.setTool("draw"));
  await expect.poll(async () => (await state(page)).tool).toBe("draw");
  const stamp = page.locator(".stampEditor").first();
  await expect(stamp).toBeAttached();
  await stamp.evaluate((el) => HTMLElement.prototype.focus.call(el as HTMLElement));
  await expect.poll(() => selectedEditors(page), { timeout: 5000 }).toBe(1);

  await page.keyboard.press("Escape");
  await expect.poll(() => selectedEditors(page)).toBe(0);
  await page.waitForTimeout(300);
  expect(await signatures(page)).toBe(1);

  // Esc i Select-tilstand sletter heller ikke noget.
  await page.evaluate(() => window.__folioTest!.setTool("select"));
  await expect.poll(async () => (await state(page)).tool).toBe("select");
  await page.locator("#viewerContainer").click({ position: { x: 5, y: 5 } }).catch(() => undefined);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  expect(await signatures(page)).toBe(1);
  expect(await selectedEditors(page)).toBe(0);
});

test("D7: Gem spørger, og Annuller ændrer intet på disken", async () => {
  const { page, file } = await openCopyWithHighlight(tmpDir(), "spoerg.pdf");
  const before = sha256File(file);
  const dialog = page.getByTestId("overwrite-dialog");

  // Runde 1: Cancel-knappen (forvalgt).
  await focusWindow(page);
  await page.keyboard.press("Control+s");
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("overwrite-cancel")).toBeFocused();
  await page.getByTestId("overwrite-cancel").click();
  await expect(dialog).toBeHidden();

  // Runde 2: Esc = Cancel.
  await page.keyboard.press("Control+s");
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("overwrite-cancel")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await page.waitForTimeout(1000);
  expect(sha256File(file)).toBe(before);
  expect((await state(page)).dirty).toBe(true);
});

test("D7: Overskriv skriver filen", async () => {
  const { page, file } = await openCopyWithHighlight(tmpDir(), "overskriv.pdf");
  const before = sha256File(file);
  await focusWindow(page);
  await page.keyboard.press("Control+s");
  await expect(page.getByTestId("overwrite-dialog")).toBeVisible();
  await page.getByTestId("overwrite-confirm").click();
  await expect(page.getByTestId("overwrite-dialog")).toBeHidden();
  await expect.poll(async () => (await state(page)).dirty, { timeout: 10_000 }).toBe(false);
  expect(sha256File(file)).not.toBe(before);
  expect(count((await inspectPdf(file)).annots, "Highlight")).toBe(1);
});

test("D7: Gem som laver en ny fil, og originalen er uændret", async () => {
  const dir = tmpDir();
  const target = path.join(dir, "kopi.pdf");
  // Gem som-dialogen svarer med BJPDF_TEST_SAVE_PATH (main.ts testSavePath), så hele Gem som-vejen bruges.
  const { page, file } = await openCopyWithHighlight(dir, "original.pdf", { BJPDF_TEST_SAVE_PATH: target });
  const before = sha256File(file);
  await focusWindow(page);
  await page.keyboard.press("Control+s");
  await expect(page.getByTestId("overwrite-dialog")).toBeVisible();
  await page.getByTestId("overwrite-save-as").click();
  await expect(page.getByTestId("overwrite-dialog")).toBeHidden();
  await expect.poll(async () => (await state(page)).dirty, { timeout: 10_000 }).toBe(false);
  await expect.poll(async () => (await state(page)).name).toBe("kopi.pdf");
  expect(existsSync(target)).toBe(true);
  expect(sha256File(file)).toBe(before);
  expect(count((await inspectPdf(target)).annots, "Highlight")).toBe(1);
});

test("Ø1: Ctrl+hjul zoomer om markøren, hjul alene ruller", async () => {
  l = await launch(tmpDir(), [FIX("small.pdf")]);
  const page = l.page;
  await waitForDocument(page, "small.pdf");
  await page.waitForTimeout(500); // lad "page-width" falde på plads
  const viewer = page.locator("#viewerContainer");
  const box = await viewer.boundingBox();
  if (!box) throw new Error("#viewerContainer has no bounding box");
  const x = box.x + box.width * 0.4;
  const y = box.y + box.height * 0.35;
  const scale = async () => (await state(page)).scale;
  const scrollTop = () => viewer.evaluate((el) => el.scrollTop);
  /** Siden under (x, y) og punktets lodrette placering som brøkdel af sidens højde. */
  const anchor = () => page.evaluate(([px, py]) => {
    const pg = document.elementFromPoint(px, py)?.closest<HTMLElement>(".page");
    if (!pg) return null;
    const r = pg.getBoundingClientRect();
    return { page: pg.dataset.pageNumber ?? "", fy: (py - r.top) / r.height };
  }, [x, y] as [number, number]);

  // Musehjul med Ctrl: ét trin ind, og punktet under markøren bliver stående.
  const s0 = await scale();
  await page.mouse.move(x, y);
  const a0 = await anchor();
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -100);
  await page.keyboard.up("Control");
  await expect.poll(scale).toBeGreaterThan(s0);
  await page.waitForTimeout(300);
  const a1 = await anchor();
  console.log("Ø1 anker:", JSON.stringify({ s0, s1: await scale(), a0, a1 }));
  // Review M3: tjekket er obligatorisk og strammere end et top-venstre-anker kan klare.
  expect(a0).not.toBeNull();
  expect(a1).not.toBeNull();
  expect(a1!.page).toBe(a0!.page);
  expect(Math.abs(a1!.fy - a0!.fy)).toBeLessThan(0.015);

  // Hjul uden Ctrl: ruller, zoomer ikke.
  const s1 = await scale();
  const t1 = await scrollTop();
  await page.mouse.wheel(0, 300);
  await expect.poll(scrollTop).toBeGreaterThan(t1);
  expect(await scale()).toBe(s1);

  // Touchpad-knib: lille pixel-delta med Ctrl → glidende zoom (ca. ×1,105).
  const s2 = await scale();
  await viewer.evaluate((el, [px, py]) => {
    el.dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, deltaY: -10, deltaMode: 0, clientX: px, clientY: py, bubbles: true, cancelable: true }));
  }, [x, y] as [number, number]);
  await expect.poll(scale).toBeGreaterThan(s2);
  expect(await scale()).toBeLessThan(s2 * 1.2);

  // Review 3: fysisk Ctrl + 10 små pixel-deltaer (touchpad-rulning/frit hjul) giver højst ét trin.
  await page.waitForTimeout(400);
  const s2b = await scale();
  await page.mouse.move(x, y);
  await page.keyboard.down("Control");
  await viewer.evaluate((el, [px, py]) => {
    for (let i = 0; i < 10; i++) {
      el.dispatchEvent(new WheelEvent("wheel", { ctrlKey: true, deltaY: -10, deltaMode: 0, clientX: px, clientY: py, bubbles: true, cancelable: true }));
    }
  }, [x, y] as [number, number]);
  await page.keyboard.up("Control");
  await expect.poll(scale).toBeGreaterThan(s2b);
  await page.waitForTimeout(300);
  const s2c = await scale();
  console.log("Ø1 akkumulering:", JSON.stringify({ s2b, s2c }));
  expect(s2c).toBeLessThan(s2b * 1.3);

  // Ctrl+hjul over værktøjslinjen zoomer hverken Electron-siden eller dokumentet.
  const dpr = await page.evaluate(() => window.devicePixelRatio);
  const s3 = await scale();
  const tb = await page.locator(".toolbar").boundingBox();
  if (!tb) throw new Error(".toolbar has no bounding box");
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -100);
  await page.keyboard.up("Control");
  await page.waitForTimeout(500);
  expect(await page.evaluate(() => window.devicePixelRatio)).toBe(dpr);
  expect(await scale()).toBe(s3);
});

test("D7 (review M6): ikke-gemte ændringer → Save → Cancel i overskriv-dialogen ændrer intet; Overwrite gemmer", async () => {
  const dir = tmpDir("folio-k11-m6-");
  const { page, file } = await openCopyWithHighlight(dir, "m6.pdf");
  const before = sha256File(file);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  const unsaved = page.getByRole("dialog").filter({ hasText: "Save changes to" });
  await expect(unsaved).toBeVisible();
  await unsaved.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("overwrite-dialog")).toBeVisible();
  // Kun én dialog ad gangen.
  await expect(unsaved).toBeHidden();
  await page.keyboard.press("Enter"); // Cancel er forvalgt
  await expect(page.getByTestId("overwrite-dialog")).toBeHidden();
  await expect(unsaved).toBeVisible();
  expect(sha256File(file)).toBe(before);
  expect((await state(page)).view).toBe("document");

  await unsaved.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByTestId("overwrite-confirm").click();
  await expect.poll(async () => (await state(page)).view, { timeout: 10_000 }).toBe("library");
  expect(sha256File(file)).not.toBe(before);
  expect(count((await inspectPdf(file)).annots, "Highlight")).toBe(1);
});
