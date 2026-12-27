// v1.25: fortryd i underskriftsfeltet, husket pen, «Vælg og flyt» med pilekors og markeret underskrift efter placering.
import { test, expect } from "playwright/test";
import type { Page } from "playwright/test";
import { launch, closeApp, tmpDir, FIX, waitForDocument, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

const MOVE = "Vælg og flyt (underskrift og markeringer)";
const stamps = (page: Page) => page.locator(".stampEditor").count();
const selected = (page: Page) => page.locator(".selectedEditor").count();
const editSel = (page: Page) => page.evaluate(() => (window.__folioTest!.edit.state() as unknown as { selectedText: string | null }).selectedText);
const tool = (page: Page) => page.evaluate(() => (window.__folioTest!.getState() as unknown as { tool: string }).tool);

async function openEdit(profile = tmpDir()): Promise<Page> {
  l = await launch(profile, [FIX("small.pdf")]);
  const page = l.page;
  page.setDefaultTimeout(15_000);
  await waitForDocument(page, "small.pdf");
  await page.getByRole("button", { name: "Rediger", exact: true }).click();
  await expect(page.locator(".tool-pill")).toBeVisible();
  await page.waitForTimeout(1200);
  return page;
}

async function padStrokes(page: Page, n: number): Promise<void> {
  const p = (await page.getByTestId("sig-pad").boundingBox())!;
  for (let i = 0; i < n; i++) {
    await page.mouse.move(p.x + 40 + i * 150, p.y + 110);
    await page.mouse.down();
    await page.mouse.move(p.x + 100 + i * 150, p.y + 40, { steps: 8 });
    await page.mouse.move(p.x + 160 + i * 150, p.y + 130, { steps: 8 });
    await page.mouse.up();
  }
}

const padInk = (page: Page) => page.getByTestId("sig-pad").evaluate((c: HTMLCanvasElement) => {
  const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
  let n = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i]! > 20) n++;
  return n;
});

async function placeSignature(page: Page): Promise<void> {
  await page.keyboard.press("g");
  await expect(page.getByTestId("sig-pad")).toBeVisible();
  await padStrokes(page, 2);
  await page.getByTestId("sig-use").click();
  await page.getByTestId("sig-approve").click();
  await expect.poll(() => stamps(page)).toBe(1);
}

/** Ruller dokumentet, så underskriften (nederst på siden) er synlig. */
async function scrollToSignature(page: Page): Promise<{ x: number; y: number; width: number; height: number }> {
  await page.evaluate(() => { document.getElementById("viewerContainer")!.scrollTop = 700; });
  await page.waitForTimeout(600);
  const ed = page.locator(".stampEditor").first();
  if (await ed.count()) return (await ed.boundingBox())!;
  // I «Vælg» findes editoren ikke; beregn stedet ud fra den kendte placering (ca. 208–387 pt, 121–160 pt fra bunden).
  const pg = (await page.locator('.page[data-page-number="1"]').boundingBox())!;
  const scale = (pg.width - 18) / 595;
  return { x: pg.x + 9 + 208 * scale, y: pg.y + 9 + (842 - 160) * scale, width: 179 * scale, height: 39 * scale };
}

test("Underskriftsfelt: Ctrl+Z fortryder én streg ad gangen, Ctrl+Y/Ctrl+Shift+Z gentager, dialogen bliver åben", async () => {
  const page = await openEdit();
  await page.keyboard.press("g");
  await expect(page.getByTestId("sig-pad")).toBeVisible();
  await padStrokes(page, 3);
  const three = await padInk(page);
  await page.keyboard.press("Control+z");
  await expect.poll(() => padInk(page)).toBeLessThan(three * 0.8);
  const two = await padInk(page);
  expect(two).toBeGreaterThan(three * 0.5);
  await page.keyboard.press("Control+z");
  await expect.poll(() => padInk(page)).toBeLessThan(two * 0.7);
  const one = await padInk(page);
  expect(one).toBeGreaterThan(0);
  await page.keyboard.press("Control+y");
  await expect.poll(() => padInk(page)).toBe(two);
  await page.keyboard.press("Control+Shift+z");
  await expect.poll(() => padInk(page)).toBe(three);
  await page.keyboard.press("Control+z");
  await expect.poll(() => padInk(page)).toBe(two);
  await expect(page.getByTestId("sig-redo")).toBeEnabled();
  await page.getByTestId("sig-redo").click();
  await expect.poll(() => padInk(page)).toBe(three);
  await expect(page.getByTestId("sig-pad")).toBeVisible();
  await page.keyboard.press("Escape");
  // Ctrl+Z i dialogen må ikke have rørt dokumentet.
  expect(await stamps(page)).toBe(0);
  expect(await page.evaluate(() => (window.__folioTest!.getState() as unknown as { dirty: boolean }).dirty)).toBe(false);
});

test("Efter placering er underskriften markeret i «Vælg og flyt», kan flyttes, og Ctrl+Z fortryder placeringen", async () => {
  const page = await openEdit();
  await expect(page.getByRole("button", { name: MOVE, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: MOVE, exact: true }).locator("svg path")).toHaveAttribute("d", /^M12 3v18M3 12h18/);
  await placeSignature(page);
  await expect.poll(() => tool(page)).toBe("move");
  await expect.poll(() => selected(page)).toBe(1);
  await expect(page.getByRole("button", { name: MOVE, exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.locator(".selectedEditor").scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  const before = (await page.locator(".selectedEditor").boundingBox())!;
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width / 2 + 40, before.y + before.height / 2 - 120, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  const moved = (await page.locator(".stampEditor").first().boundingBox())!;
  expect(before.y - moved.y).toBeGreaterThan(80);
  await page.keyboard.press("Control+z");
  await expect.poll(async () => Math.round((await page.locator(".stampEditor").first().boundingBox())!.y)).toBe(Math.round(before.y));
  await page.keyboard.press("Control+z");
  await expect.poll(() => stamps(page)).toBe(0);
  await page.keyboard.press("Control+Shift+z");
  await expect.poll(() => stamps(page)).toBe(1);
});

test("«Vælg»: klik på en lagt underskrift skifter til «Vælg og flyt» og markerer den; træk i «Vælg og flyt» overstreger ikke", async () => {
  const page = await openEdit();
  await placeSignature(page);
  await page.getByRole("button", { name: "Vælg", exact: true }).click();
  await expect.poll(() => tool(page)).toBe("select");
  await page.waitForTimeout(1200);
  const sb = await scrollToSignature(page);
  await page.mouse.click(sb.x + sb.width * 0.3, sb.y + sb.height * 0.5);
  await expect.poll(() => tool(page)).toBe("move");
  await expect.poll(() => selected(page)).toBe(1);
  await page.keyboard.press("Escape");
  const t = (await page.getByText("Lorem ipsum folio sample text on page 1.").boundingBox())!;
  await page.mouse.move(t.x + 2, t.y + t.height / 2);
  await page.mouse.down();
  await page.mouse.move(t.x + t.width - 2, t.y + t.height / 2, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  expect(await page.locator(".highlightEditor").count()).toBe(0);
  expect(await tool(page)).toBe("move");
});

test("Pennen (Tegn og underskrift) huskes efter genstart, også uden localStorage", async () => {
  const profile = tmpDir();
  let page = await openEdit(profile);
  await page.keyboard.press("d");
  const bar = page.locator(".pen-bar");
  await expect(bar).toBeVisible();
  await bar.getByRole("button", { name: "Rød", exact: true }).click();
  await bar.getByTestId("pen-size").fill("8");
  await bar.getByTestId("pen-style-taper").click();
  await page.keyboard.press("g");
  await expect(page.getByTestId("sig-pad")).toBeVisible();
  await page.getByTestId("pen-options-sign").getByRole("button", { name: "Blue", exact: true }).click();
  await page.getByTestId("pen-options-sign").getByTestId("pen-size").fill("6");
  await page.waitForTimeout(900);
  await page.keyboard.press("Escape");
  await closeApp(l);
  l = null;

  page = await openEdit(profile);
  await page.keyboard.press("d");
  await expect(page.locator(".pen-bar").getByRole("button", { name: "Rød", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(await page.locator(".pen-bar").getByTestId("pen-size").inputValue()).toBe("8");
  await expect(page.locator(".pen-bar").getByTestId("pen-style-taper")).toHaveClass(/is-active/);
  await page.keyboard.press("g");
  await expect(page.getByTestId("sig-pad")).toBeVisible();
  await expect(page.getByTestId("pen-options-sign").getByRole("button", { name: "Blue", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(await page.getByTestId("pen-options-sign").getByTestId("pen-size").inputValue()).toBe("6");
  await page.keyboard.press("Escape");
  // localStorage ryddes: prefs i IndexedDB genskaber pennen ved næste start.
  await page.evaluate(() => { localStorage.removeItem("bj.pen.draw"); localStorage.removeItem("bj.pen.sign"); });
  await closeApp(l);
  l = null;

  page = await openEdit(profile);
  await page.keyboard.press("d");
  await expect(page.locator(".pen-bar").getByRole("button", { name: "Rød", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(await page.locator(".pen-bar").getByTestId("pen-size").inputValue()).toBe("8");
});

test("Skift fra «Vælg og flyt» til Overstreg virker, og træk i margenen i «Vælg og flyt» laver ingen overstregning", async () => {
  const page = await openEdit();
  const move = page.getByRole("button", { name: MOVE, exact: true });
  await move.click();
  await expect.poll(() => tool(page)).toBe("move");
  await page.getByRole("button", { name: "Overstreg", exact: true }).click();
  await expect.poll(() => tool(page)).toBe("highlight");
  await expect(page.getByRole("button", { name: "Overstreg", exact: true })).toHaveAttribute("aria-pressed", "true");
  await move.click();
  await expect.poll(() => tool(page)).toBe("move");
  const pg = (await page.locator('.page[data-page-number="1"]').boundingBox())!;
  await page.mouse.move(pg.x + 60, pg.y + 600);
  await page.mouse.down();
  await page.mouse.move(pg.x + 300, pg.y + 640, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  expect(await page.locator(".highlightEditor").count()).toBe(0);
  await page.keyboard.press("h");
  await expect.poll(() => tool(page)).toBe("highlight");
});

// ---- Gentest 1: Esters D10 og D12 (testrapport Bjorstrup-PDF v1.25 v1.00) ----
test("D10: Ctrl+Z/Ctrl+Y i underskriftsfeltet virker, når fokus er faldet til body (efter «Redo stroke» blev slået fra)", async () => {
  const page = await openEdit();
  await page.keyboard.press("g");
  await expect(page.getByTestId("sig-pad")).toBeVisible();
  await padStrokes(page, 3);
  const three = await padInk(page);
  await page.keyboard.press("Control+z");
  await expect.poll(() => padInk(page)).toBeLessThan(three * 0.8);
  const two = await padInk(page);
  await page.getByTestId("sig-redo").click();
  await expect.poll(() => padInk(page)).toBe(three);
  await expect(page.getByTestId("sig-redo")).toBeDisabled();
  await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await page.keyboard.press("Control+z");
  await expect.poll(() => padInk(page)).toBe(two);
  // Fokus fjernet fra tegnefeltet på anden vis.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await page.keyboard.press("Control+y");
  await expect.poll(() => padInk(page)).toBe(three);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Control+Shift+z");
  await page.waitForTimeout(300);
  expect(await padInk(page)).toBe(three);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Control+z");
  await expect.poll(() => padInk(page)).toBe(two);
  await expect(page.getByTestId("sig-pad")).toBeVisible();
  await page.keyboard.press("Escape");
  // Intet er gået videre til dokumentet.
  expect(await stamps(page)).toBe(0);
  expect(await page.evaluate(() => (window.__folioTest!.getState() as unknown as { dirty: boolean }).dirty)).toBe(false);
});

test("D12: «Vælg»: træk hen over tekst inde i en tegnet ramme markerer teksten og bliver i «Vælg»; klik på rammen skifter stadig", async () => {
  const page = await openEdit();
  await page.getByRole("button", { name: "Tegn", exact: true }).click();
  await expect.poll(() => tool(page)).toBe("draw");
  await page.waitForTimeout(800);
  const t = (await page.getByText("Lorem ipsum folio sample text on page 1.").boundingBox())!;
  const x1 = t.x - 12, x2 = t.x + t.width + 12, y1 = t.y - 10, y2 = t.y + t.height + 10;
  await page.mouse.move(x1, y1);
  await page.mouse.down();
  await page.mouse.move(x2, y1, { steps: 8 });
  await page.mouse.move(x2, y2, { steps: 8 });
  await page.mouse.move(x1, y2, { steps: 8 });
  await page.mouse.move(x1, y1, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => page.locator(".bj-pen-stroke").count()).toBe(1);
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: "Vælg", exact: true }).click();
  await expect.poll(() => tool(page)).toBe("select");
  await page.waitForTimeout(1200);
  const t2 = (await page.getByText("Lorem ipsum folio sample text on page 1.").boundingBox())!;
  await page.mouse.move(t2.x + 2, t2.y + t2.height / 2);
  await page.mouse.down();
  await page.mouse.move(t2.x + t2.width - 2, t2.y + t2.height / 2, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(600);
  expect(await tool(page)).toBe("select");
  expect(await selected(page)).toBe(0);
  // Træk markerer ikke tekst (heller ikke uden for en ramme); et klik på teksten inde i rammen markerer tekstlinjen.
  await page.mouse.click(t2.x + 60, t2.y + t2.height / 2);
  await expect.poll(() => editSel(page)).toBe("Lorem ipsum folio sample text on page 1.");
  expect(await tool(page)).toBe("select");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  // Klik (uden træk) på selve rammens streg skifter til «Vælg og flyt» og markerer den.
  await page.mouse.click(t2.x + t2.width / 2, t2.y - 10);
  await expect.poll(() => tool(page)).toBe("move");
  await expect.poll(() => selected(page)).toBe(1);
});
