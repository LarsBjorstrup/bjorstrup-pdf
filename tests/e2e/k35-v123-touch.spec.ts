// v1.23: touch/pen i tegnetilstand (Opus-review last4): håndflade og anden finger uden for siden, hvilende håndflade, håndflade på markeret streg.
import { test, expect, type Page } from "playwright/test";
import { FIX, launch, waitForDocument, state, closeApp, tmpDir, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });
const stamps = (page: Page) => page.evaluate(() => window.__folioTest!.getSignatureCount());
const scroll = (page: Page) => page.evaluate(() => { const c = document.getElementById("viewerContainer")!; return { top: c.scrollTop, left: c.scrollLeft }; });

async function penMode(page: Page): Promise<void> {
  await page.evaluate(() => window.__folioTest!.edit.enter());
  await expect(page.locator(".tool-pill")).toBeVisible();
  await page.getByRole("button", { name: "Tegn", exact: true }).click();
  await expect.poll(async () => (await state(page)).tool).toBe("draw");
}

type Pt = { x: number; y: number };
async function ptr(page: Page, type: "pointerdown" | "pointermove" | "pointerup", pointerType: "pen" | "touch", id: number, p: Pt): Promise<void> {
  await page.evaluate(({ type, pointerType, id, p }) => {
    const el = document.elementFromPoint(p.x, p.y) ?? document.getElementById("viewerContainer")!;
    el.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, composed: true, pointerId: id, pointerType, isPrimary: true,
      clientX: p.x, clientY: p.y, button: type === "pointermove" ? -1 : 0, buttons: type === "pointerup" ? 0 : 1, pressure: 0.5,
    }));
  }, { type, pointerType, id, p });
}
async function line(page: Page, pointerType: "pen" | "touch", id: number, a: Pt, b: Pt, steps = 6): Promise<void> {
  for (let i = 1; i <= steps; i++) await ptr(page, "pointermove", pointerType, id, { x: a.x + (b.x - a.x) * i / steps, y: a.y + (b.y - a.y) * i / steps });
}

/** Zoomer ud, så der er grå margen ved siden af siden, og gør dokumentet rulbart. */
async function setup(): Promise<{ page: Page; box: { x: number; y: number; width: number; height: number }; margin: Pt }> {
  l = await launch(tmpDir(), [FIX("large-600.pdf")]);
  const page = l.page;
  page.setDefaultTimeout(15_000);
  await waitForDocument(page, "large-600.pdf");
  await penMode(page);
  for (let i = 0; i < 3; i++) await page.keyboard.press("Control+-");
  await page.waitForTimeout(500);
  const c = (await page.locator("#viewerContainer").boundingBox())!;
  const box = (await page.locator('.page[data-page-number="1"]').boundingBox())!;
  const margin = { x: (c.x + box.x) / 2, y: box.y + 120 };
  console.log("TOUCH container", JSON.stringify(c), "side", JSON.stringify(box), "margen", JSON.stringify(margin));
  expect(box.x - c.x, "grå margen til venstre for siden").toBeGreaterThan(20);
  expect(await page.evaluate(() => getComputedStyle(document.getElementById("viewerContainer")!).touchAction)).toBe("none");
  return { page, box, margin };
}

test("Touch: håndflade på margenen og anden finger uden for siden flytter ikke siden og tegner ikke", async () => {
  const { page, box, margin } = await setup();
  const s0 = await scroll(page);
  // Pennen tegner på siden, mens håndfladen hviler på den grå margen og glider.
  const a = { x: box.x + 60, y: box.y + 150 };
  await ptr(page, "pointerdown", "pen", 1, a);
  await ptr(page, "pointerdown", "touch", 2, margin);
  await line(page, "pen", 1, a, { x: a.x + 150, y: a.y });
  await line(page, "touch", 2, margin, { x: margin.x, y: margin.y + 80 });
  expect(await scroll(page), "håndflade på margen ruller ikke").toEqual(s0);
  await ptr(page, "pointerup", "pen", 1, { x: a.x + 150, y: a.y });
  await expect.poll(() => stamps(page)).toBe(1);
  await ptr(page, "pointerup", "touch", 2, { x: margin.x, y: margin.y + 80 });
  await expect(page.locator(".bj-pen-live")).toHaveCount(0);

  // Finger tegner på siden, anden finger lander i margenen: stregen bliver til panorering, ingen ny streg.
  await page.waitForTimeout(1700);
  const f = { x: box.x + 60, y: box.y + 250 };
  await ptr(page, "pointerdown", "touch", 3, f);
  await line(page, "touch", 3, f, { x: f.x + 60, y: f.y });
  const m2 = { x: margin.x, y: box.y + 300 };
  await ptr(page, "pointerdown", "touch", 4, m2);
  await expect(page.locator(".bj-pen-live"), "fingerstregen er afbrudt").toHaveCount(0);
  const s1 = await scroll(page);
  await line(page, "touch", 3, { x: f.x + 60, y: f.y }, { x: f.x + 60, y: f.y - 100 });
  await line(page, "touch", 4, m2, { x: m2.x, y: m2.y - 100 });
  const s2 = await scroll(page);
  console.log("TOUCH to fingre rulning", JSON.stringify(s1), JSON.stringify(s2));
  expect(s2.top, "to fingre panorerer").toBeGreaterThan(s1.top + 40);
  await ptr(page, "pointerup", "touch", 3, { x: f.x + 60, y: f.y - 100 });
  await ptr(page, "pointerup", "touch", 4, { x: m2.x, y: m2.y - 100 });
  await page.waitForTimeout(400);
  expect(await stamps(page), "ingen streg fra den afbrudte finger").toBe(1);

  // Enlig finger på margenen tegner ikke og laver ingen streg.
  await ptr(page, "pointerdown", "touch", 5, margin);
  await line(page, "touch", 5, margin, { x: margin.x, y: margin.y + 30 });
  await ptr(page, "pointerup", "touch", 5, { x: margin.x, y: margin.y + 30 });
  await page.waitForTimeout(300);
  expect(await stamps(page)).toBe(1);
});

test("Touch: hvilende håndflade flytter ikke siden efter 1,5 s, og håndflade på markeret streg flytter den ikke", async () => {
  const { page, box } = await setup();
  const a = { x: box.x + 80, y: box.y + 200 };
  // Pen ned og op: håndfladen lander lige efter og regnes som håndflade.
  await ptr(page, "pointerdown", "pen", 1, a);
  await line(page, "pen", 1, a, { x: a.x + 150, y: a.y });
  await ptr(page, "pointerup", "pen", 1, { x: a.x + 150, y: a.y });
  await expect.poll(() => stamps(page)).toBe(1);
  const palm = { x: box.x + 250, y: box.y + 380 };
  await ptr(page, "pointerdown", "touch", 2, palm);
  await page.waitForTimeout(1900);
  const s0 = await scroll(page);
  await line(page, "touch", 2, palm, { x: palm.x - 10, y: palm.y - 90 }, 8);
  const s1 = await scroll(page);
  console.log("TOUCH hvilende håndflade", JSON.stringify(s0), JSON.stringify(s1));
  expect(s1, "hvilende håndflade ruller ikke efter 1,5 s").toEqual(s0);
  await ptr(page, "pointerup", "touch", 2, { x: palm.x - 10, y: palm.y - 90 });
  await page.waitForTimeout(300);
  expect(await stamps(page)).toBe(1);

  // Markér stregen med et klik, læg derefter hånden (håndflade) på den.
  await page.mouse.click(a.x + 75, a.y);
  await expect(page.locator(".selectedEditor")).toHaveCount(1);
  const before = (await page.locator(".selectedEditor").boundingBox())!;
  await ptr(page, "pointerdown", "pen", 1, { x: box.x + 80, y: box.y + 300 });
  await ptr(page, "pointerup", "pen", 1, { x: box.x + 80, y: box.y + 300 });
  await expect.poll(() => stamps(page)).toBe(2);
  await page.mouse.click(a.x + 75, a.y);
  await expect(page.locator(".selectedEditor")).toHaveCount(1);
  const sel = (await page.locator(".selectedEditor").boundingBox())!;
  const onSel = { x: sel.x + sel.width / 2, y: sel.y + sel.height / 2 };
  await ptr(page, "pointerdown", "touch", 6, onSel);
  await line(page, "touch", 6, onSel, { x: onSel.x + 60, y: onSel.y + 60 });
  await ptr(page, "pointerup", "touch", 6, { x: onSel.x + 60, y: onSel.y + 60 });
  await page.waitForTimeout(300);
  const after = (await page.locator(".selectedEditor").boundingBox())!;
  console.log("TOUCH markeret", JSON.stringify(before), JSON.stringify(sel), JSON.stringify(after));
  expect(Math.abs(after.x - sel.x) + Math.abs(after.y - sel.y), "håndflade flytter ikke den markerede streg").toBeLessThan(2);
  expect(await stamps(page)).toBe(2);
});

test("Touch: håndflade lagt på margenen før pennen flytter ikke siden efter pause, og anden finger efter finger på markeret streg tegner ikke", async () => {
  const { page, box, margin } = await setup();
  await page.waitForTimeout(1700);
  // Hånden lægges på margenen, før pennen er i brug.
  await ptr(page, "pointerdown", "touch", 2, margin);
  // Pennen skriver.
  const a = { x: box.x + 80, y: box.y + 200 };
  await ptr(page, "pointerdown", "pen", 1, a);
  await line(page, "pen", 1, a, { x: a.x + 150, y: a.y });
  await ptr(page, "pointerup", "pen", 1, { x: a.x + 150, y: a.y });
  await expect.poll(() => stamps(page)).toBe(1);
  // Pause på mere end 1,5 s med hånden liggende.
  await page.waitForTimeout(1900);
  const s0 = await scroll(page);
  await line(page, "touch", 2, margin, { x: margin.x, y: margin.y - 90 }, 8);
  const s1 = await scroll(page);
  console.log("TOUCH håndflade før pen", JSON.stringify(s0), JSON.stringify(s1));
  expect(s1, "håndflade lagt før pennen ruller ikke efter pause").toEqual(s0);
  await ptr(page, "pointerup", "touch", 2, { x: margin.x, y: margin.y - 90 });

  // Markér stregen; finger 1 på den markerede streg, finger 2 på siden.
  await page.waitForTimeout(1700);
  await page.mouse.click(a.x + 75, a.y);
  await expect(page.locator(".selectedEditor")).toHaveCount(1);
  const sel = (await page.locator(".selectedEditor").boundingBox())!;
  const onSel = { x: sel.x + sel.width / 2, y: sel.y + sel.height / 2 };
  await ptr(page, "pointerdown", "touch", 7, onSel);
  const f2 = { x: box.x + 120, y: box.y + 420 };
  await ptr(page, "pointerdown", "touch", 8, f2);
  await line(page, "touch", 8, f2, { x: f2.x + 120, y: f2.y + 20 });
  const live = await page.locator(".bj-pen-live").count();
  await ptr(page, "pointerup", "touch", 8, { x: f2.x + 120, y: f2.y + 20 });
  await ptr(page, "pointerup", "touch", 7, onSel);
  await page.waitForTimeout(500);
  console.log("TOUCH anden finger efter markeret streg: live", live, "stempler", await stamps(page));
  expect(live, "anden finger tegner ikke").toBe(0);
  expect(await stamps(page)).toBe(1);
});

test("Touch: håndflade der startede en fingerstreg før pennen spores videre, så et nyt håndfladepunkt efter pause ikke tegner", async () => {
  const { page, box } = await setup();
  await page.waitForTimeout(1700);
  // Håndfladen lander på siden, før pennen er i brug, og starter en fingerstreg.
  const h = { x: box.x + 300, y: box.y + 500 };
  await ptr(page, "pointerdown", "touch", 2, h);
  await expect(page.locator(".bj-pen-live")).toHaveCount(1);
  // Pennen lander og vinder.
  const a = { x: box.x + 80, y: box.y + 200 };
  await ptr(page, "pointerdown", "pen", 1, a);
  await expect(page.locator(".bj-pen-live")).toHaveCount(1);
  await line(page, "pen", 1, a, { x: a.x + 150, y: a.y });
  await ptr(page, "pointerup", "pen", 1, { x: a.x + 150, y: a.y });
  await expect.poll(() => stamps(page)).toBe(1);
  await page.waitForTimeout(1900);
  const s0 = await scroll(page);
  await line(page, "touch", 2, h, { x: h.x, y: h.y - 60 });
  expect(await scroll(page), "håndfladen ruller ikke").toEqual(s0);
  // Hånden ruller: endnu et kontaktpunkt lander.
  const h2 = { x: box.x + 340, y: box.y + 560 };
  await ptr(page, "pointerdown", "touch", 3, h2);
  await line(page, "touch", 3, h2, { x: h2.x + 40, y: h2.y + 10 });
  const live = await page.locator(".bj-pen-live").count();
  await ptr(page, "pointerup", "touch", 3, { x: h2.x + 40, y: h2.y + 10 });
  await ptr(page, "pointerup", "touch", 2, { x: h.x, y: h.y - 60 });
  await page.waitForTimeout(500);
  console.log("TOUCH nyt håndfladepunkt: live", live, "stempler", await stamps(page));
  expect(live, "nyt håndfladepunkt tegner ikke").toBe(0);
  expect(await stamps(page)).toBe(1);
  expect(await scroll(page)).toEqual(s0);
});
