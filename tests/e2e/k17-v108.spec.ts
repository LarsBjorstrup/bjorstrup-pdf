// v1.08: Ø7 – hold mellemrum nede i dokumentvisningen = flyt (markør «move», træk flytter dokumentet).
import { test, expect, type Page } from "playwright/test";
import { FIX, launch, waitForDocument, state, closeApp, tmpDir, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

const viewer = (page: Page) => page.locator("#viewerContainer");
const cursorAt = (page: Page) =>
  page.evaluate(() => {
    const c = document.getElementById("viewerContainer")!;
    const r = c.getBoundingClientRect();
    const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) as HTMLElement;
    return { container: getComputedStyle(c).cursor, inner: getComputedStyle(el).cursor };
  });
const scrollPos = (page: Page) => viewer(page).evaluate((c) => ({ left: Math.round(c.scrollLeft), top: Math.round(c.scrollTop) }));

async function openZoomed(zoomSteps: number): Promise<Page> {
  l = await launch(tmpDir("folio-k17-"), [FIX("large-600.pdf")]);
  const page = l.page;
  await waitForDocument(page, "large-600.pdf");
  await viewer(page).focus();
  const before = (await state(page)).scale;
  for (let i = 0; i < zoomSteps; i++) await page.keyboard.press("Control+=");
  if (zoomSteps > 0) await expect.poll(async () => (await state(page)).scale).toBeGreaterThan(before * 1.3);
  if (zoomSteps > 0) await expect.poll(() => viewer(page).evaluate((c) => c.scrollWidth - c.clientWidth)).toBeGreaterThan(300);
  // Midt i dokumentet, så der kan flyttes i alle retninger.
  await viewer(page).evaluate((c) => { c.scrollTop = Math.round(c.scrollHeight / 3); c.scrollLeft = Math.round((c.scrollWidth - c.clientWidth) / 2); });
  await page.waitForTimeout(200);
  return page;
}

async function drag(page: Page, dx: number, dy: number): Promise<void> {
  const box = (await viewer(page).boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 5; i++) await page.mouse.move(x + (dx * i) / 5, y + (dy * i) / 5);
  await page.mouse.up();
}

for (const zoom of [0, 5]) {
  test(`Ø7: mellemrum giver flyttemarkør, træk flytter dokumentet, slip giver normal markør (zoomtrin ${zoom})`, async () => {
    const page = await openZoomed(zoom);
    expect((await cursorAt(page)).container).not.toBe("move");
    const p0 = await scrollPos(page);

    await page.keyboard.down(" ");
    await expect.poll(async () => (await cursorAt(page)).container).toBe("move");
    expect((await cursorAt(page)).inner).toBe("move");
    // Mellemrum alene ruller ikke siden ned.
    await page.waitForTimeout(250);
    expect(await scrollPos(page)).toEqual(p0);

    await drag(page, -120, -200); // træk op og til venstre = dokumentet flyttes, så man ser længere ned/til højre
    const p1 = await scrollPos(page);
    expect(p1.top - p0.top).toBeGreaterThan(150);
    if (zoom > 0) expect(p1.left - p0.left).toBeGreaterThan(80);
    expect((await cursorAt(page)).container).toBe("move");

    await page.keyboard.up(" ");
    await expect.poll(async () => (await cursorAt(page)).container).not.toBe("move");
    // Efter slip: træk med musen (vælg-værktøjet) flytter ikke dokumentet.
    const p2 = await scrollPos(page);
    await drag(page, 0, -200);
    expect(Math.abs((await scrollPos(page)).top - p2.top)).toBeLessThan(5);
    expect((await state(page)).tool).toBe("select");
    expect((await state(page)).dirty).toBe(false);
  });
}

test("Ø7: mellemrum i søgefeltet skriver et mellemrum og giver ikke flyttemarkør", async () => {
  const page = await openZoomed(0);
  await page.keyboard.press("Control+f");
  const input = page.getByRole("searchbox", { name: "Search in document" }).or(page.getByLabel("Search in document"));
  await expect(input.first()).toBeFocused();
  await page.keyboard.type("Page 1");
  await expect(input.first()).toHaveValue("Page 1");
  await page.keyboard.down(" ");
  expect((await cursorAt(page)).container).not.toBe("move");
  await page.keyboard.up(" ");
  await expect(input.first()).toHaveValue("Page 1 ");
});

test("Ø7: mellemrum i en dialog virker som normalt og giver ikke flyttemarkør", async () => {
  const page = await openZoomed(0);
  await page.keyboard.press("?");
  const dialog = page.getByRole("dialog");
  await expect(dialog.first()).toBeVisible();
  await page.keyboard.down(" ");
  expect((await cursorAt(page)).container).not.toBe("move");
  await page.keyboard.up(" ");
  await page.keyboard.press("Escape");
});

test("Ø7: med tegneværktøjet tegner et træk med mellemrum holdt nede ikke, men flytter", async () => {
  const page = await openZoomed(0);
  await page.evaluate(() => window.__folioTest!.edit.enter());
  await expect(page.locator(".tool-pill")).toBeVisible();
  await page.keyboard.press("d");
  await expect.poll(async () => (await state(page)).tool).toBe("draw");
  const editorsBefore = await page.evaluate(() => (window.__folioTest as unknown as { getEditorCount(): number }).getEditorCount());
  const p0 = await scrollPos(page);
  await viewer(page).focus();
  await page.keyboard.down(" ");
  await drag(page, 0, -200);
  await page.keyboard.up(" ");
  expect((await scrollPos(page)).top - p0.top).toBeGreaterThan(150);
  await page.keyboard.press("v");
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window.__folioTest as unknown as { getEditorCount(): number }).getEditorCount())).toBe(editorsBefore);
});
