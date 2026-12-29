// v1.27 (D28): menuer og popups inde i dokumentet er helt synlige og klikbare, også ved værktøjslinjen og kanterne.
import { test, expect, type Page } from "playwright/test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { PDFDocument, PDFName, PDFString, StandardFonts } from "pdf-lib";
import { launch, waitForDocument, closeApp, tmpDir, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

const tool = (page: Page, name: string) => page.locator(".tool-pill").getByRole("button", { name, exact: true });
const box = async (page: Page, sel: string) => (await page.locator(sel).first().boundingBox())!;
const BAR = ".selectedEditor .editToolbar";
const DD = ".selectedEditor .dropdown:not(.hidden)";

async function makePdf(notes: boolean, limited = false, long = false): Promise<string> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 4; i++) {
    const p = doc.addPage([595, 842]);
    p.drawText("Linje til overstregning her", { x: 200, y: 420, size: 16, font });
    if (notes && i === 1) {
      const ctx = doc.context;
      const note = ctx.nextRef();
      const pop = ctx.register(ctx.obj({ Type: "Annot", Subtype: "Popup", Rect: [320, 250, 500, 350], Parent: note, F: 28 }));
      ctx.assign(note, ctx.obj({ Type: "Annot", Subtype: "Text", Rect: [300, 330, 320, 350], F: 28, T: PDFString.of("Tester"),
        Contents: PDFString.of("En kommentar i dokumentet med nok tekst til at fylde flere linjer i popuppen. ".repeat(long ? 60 : 1)), Popup: pop, C: [1, 1, 0] }));
      p.node.set(PDFName.of("Annots"), ctx.obj([note, pop]));
    }
  }
  if (limited) {
    // En XFA-formular åbner «Rediger» kun til annotering, hvor noter stadig kan åbnes i «Vælg».
    const ctx = doc.context;
    const xfa = ctx.register(ctx.stream("<xdp:xdp xmlns:xdp='http://ns.adobe.com/xdp/'></xdp:xdp>"));
    doc.catalog.set(PDFName.of("AcroForm"), ctx.obj({ Fields: [], XFA: [PDFString.of("template"), xfa] }));
  }
  const file = path.join(tmpDir(), "sider.pdf");
  writeFileSync(file, await doc.save());
  return file;
}

async function resize(page: Page, w: number, h: number): Promise<void> {
  const win = await l!.app.browserWindow(page);
  await win.evaluate((bw, [w, h]) => { bw.setContentSize(w, h); }, [w, h]);
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(w);
  await page.waitForTimeout(600);
}

async function open(w = 1400, h = 950, notes = false, edit = true, long = false): Promise<Page> {
  l = await launch(tmpDir(), [await makePdf(notes, notes && edit, long)]);
  const page = l.page;
  page.setDefaultTimeout(10_000);
  await waitForDocument(page, "sider.pdf");
  await resize(page, w, h);
  await expect(page.locator('.page[data-page-number="1"] canvas').first()).toBeVisible();
  await page.getByLabel("Zoom", { exact: true }).selectOption("page-fit");
  await page.waitForTimeout(600);
  if (edit) {
    await page.getByRole("button", { name: "Rediger", exact: true }).click();
    await expect(page.locator(".tool-pill")).toBeVisible();
    await page.waitForTimeout(800);
  }
  return page;
}

async function drag(page: Page, x1: number, y1: number, x2: number, y2: number): Promise<void> {
  await page.mouse.move(x1, y1);
  await page.mouse.down();
  await page.mouse.move(x2, y2, { steps: 12 });
  await page.mouse.up();
}

/** Ruller, så punktet (fx, fy) af elementet (0..1) står ved skærmpunktet (x, y). null lader aksen være. */
async function scrollTo(page: Page, sel: string, x: number | null, y: number | null, fx = 0.5, fy = 0.5): Promise<void> {
  await page.locator(sel).first().evaluate((e, [x, y, fx, fy]) => {
    const r = e.getBoundingClientRect();
    const c = document.getElementById("viewerContainer")!;
    if (x !== null) c.scrollLeft += r.left + r.width * fx - x;
    if (y !== null) c.scrollTop += r.top + r.height * fy - y;
  }, [x, y, fx, fy] as [number | null, number | null, number, number]);
  await page.waitForTimeout(250);
}

/** "" når fladen er helt inde i visningen, fri af appens flader, og alle knapper kan rammes. */
function problem(page: Page, sel: string): Promise<string> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return "mangler";
    const r = el.getBoundingClientRect();
    if (!r.width) return "skjult";
    const c = document.getElementById("viewerContainer")!;
    const v = c.getBoundingClientRect();
    if (r.left < v.left - 1 || r.top < v.top - 1 || r.right > v.left + c.clientWidth + 1 || r.bottom > v.top + c.clientHeight + 1) return "uden for visningen";
    for (const o of document.querySelectorAll(".tool-pill, .toast, .sidebar, .search-panel, .sig-panel")) {
      const q = o.getBoundingClientRect();
      if (q.width && r.left < q.right && r.right > q.left && r.top < q.bottom && r.bottom > q.top) return "dækket af " + o.className;
    }
    if (el.getAttribute("role") === "tooltip") return "";
    const targets = el.querySelectorAll("button, input");
    for (const t of targets.length ? [...targets] : [el]) {
      const q = t.getBoundingClientRect();
      if (!q.width || getComputedStyle(t).visibility === "hidden") continue;
      const hit = document.elementFromPoint(q.left + q.width / 2, q.top + q.height / 2);
      if (!hit || !t.contains(hit)) return "kan ikke rammes: " + (hit?.className ?? "intet");
    }
    return "";
  }, sel);
}
const expectFree = (page: Page, sel: string, what = "") => expect.poll(() => problem(page, sel), { message: what + " " + sel, timeout: 3000 }).toBe("");

async function goPage2(page: Page): Promise<void> {
  await page.getByRole("textbox", { name: "Page number" }).fill("2");
  await page.keyboard.press("Enter");
  await expect(page.locator('.page[data-page-number="2"] .textLayer span').first()).toBeAttached();
  await page.waitForTimeout(500);
}

const HL = ".highlightEditor";
async function select(page: Page, sel: string): Promise<void> {
  if (await page.locator(sel + ".selectedEditor").count()) return;
  const b = await box(page, sel);
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await expect(page.locator(sel + ".selectedEditor")).toHaveCount(1);
}

async function highlight(page: Page): Promise<void> {
  await goPage2(page);
  await tool(page, "Overstreg").click();
  await page.waitForTimeout(600);
  const b = await box(page, '.page[data-page-number="2"] .textLayer span');
  await drag(page, b.x + 2, b.y + b.height / 2, b.x + b.width - 2, b.y + b.height / 2);
  await expect(page.locator(HL)).toHaveCount(1);
  await page.waitForTimeout(300);
  await select(page, HL);
}

async function openColors(page: Page): Promise<void> {
  await select(page, HL);
  await expectFree(page, BAR);
  const b = await box(page, BAR + " button.colorPicker");
  await page.mouse.click(b.x + 8, b.y + b.height / 2);
  await expect(page.locator(DD)).toBeVisible();
}
async function closeColors(page: Page): Promise<void> {
  await page.locator(DD + " button").last().focus();
  await page.keyboard.press("Escape");
  await expect(page.locator(DD)).toHaveCount(0);
}

for (const [w, h] of [[1400, 950], [1024, 700], [640, 420]]) {
  test(`D28: farvevælgeren er fri i alle afstande over værktøjslinjen (${w}×${h})`, async () => {
    const page = await open(w, h);
    await highlight(page);
    const pill = await box(page, ".tool-pill");
    for (const gap of [-10, 0, 20, 50, 80, 110, 140, 170, 220]) {
      if (h < 500 && gap > 140) continue;
      await scrollTo(page, HL, null, pill.y - gap, 0.5, 1);
      await openColors(page);
      await expectFree(page, DD, "afstand " + gap);
      if (gap === 110) {
        const last = page.locator(DD + " button").last();
        const b = (await last.boundingBox())!;
        await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
        await expect(page.locator(".selectedEditor .dropdown button").last()).toHaveAttribute("aria-selected", "true");
      }
      if (await page.locator(DD).count()) await closeColors(page);
    }
    // Rulning, mens vælgeren er åben.
    await scrollTo(page, HL, null, pill.y - 140, 0.5, 1);
    await openColors(page);
    for (const gap of [60, 10, 100]) {
      await scrollTo(page, HL, null, pill.y - gap, 0.5, 1);
      if (await page.locator(DD).count()) await expectFree(page, DD, "rullet til " + gap);
    }
    // Placeringen står stille bagefter.
    const moves = await page.locator("#viewerContainer").evaluate((c) => new Promise<number>((done) => {
      let n = 0;
      const o = new MutationObserver((rs) => { n += rs.filter((r) => (r.target as Element).closest(".editToolbar")).length; });
      o.observe(c, { attributes: true, subtree: true, attributeFilter: ["style"] });
      setTimeout(() => { o.disconnect(); done(n); }, 400);
    }));
    expect(moves).toBe(0);
  });
}

test("D28: farvevælgeren er fri ved alle kanter, i et smalt vindue og i drejet visning", async () => {
  const page = await open();
  await highlight(page);
  await page.getByLabel("Zoom", { exact: true }).selectOption("3");
  await page.waitForTimeout(800);
  const edges = async (label: string) => {
    const v = await box(page, "#viewerContainer");
    const side = await page.locator(".sidebar").boundingBox();
    const left = side ? Math.max(v.x, side.x + side.width) : v.x;
    const right = v.x + v.width - 16, bottom = v.y + v.height - 16;
    const spots: [string, number, number][] = [["top", (left + right) / 2, v.y + 15], ["bund", left + 60, bottom - 10], ["venstre", left + 10, v.y + 300],
      ["højre", right - 10, v.y + 300], ["hjørne", right - 10, bottom - 10], ["hjørne øverst", left + 10, v.y + 15]];
    for (const [name, x, y] of spots) {
      await scrollTo(page, HL, x, y);
      await openColors(page);
      await expectFree(page, DD, label + " " + name);
      await closeColors(page);
    }
  };
  await edges("bred");
  await resize(page, 800, 600);
  await edges("smal");
  // Søgepanelet ligger også over dokumentet i et smalt vindue.
  await page.keyboard.press("Control+f");
  await expect(page.locator(".search-panel")).toBeVisible();
  const search = await box(page, ".search-panel");
  await scrollTo(page, HL, search.x - 10, 250);
  await openColors(page);
  await expectFree(page, DD, "søgepanel");
  await closeColors(page);
  await page.keyboard.press("Control+f");
  await page.keyboard.press("Escape");
  await expect(page.locator(".search-panel")).toHaveCount(0);
  await resize(page, 1400, 950);
  await page.getByRole("button", { name: "Rotate clockwise" }).click();
  await page.waitForTimeout(800);
  await scrollTo(page, HL, 700, 450);
  await select(page, HL);
  const pill = await box(page, ".tool-pill");
  await scrollTo(page, HL, pill.x + pill.width / 2, pill.y - 60, 0.5, 1);
  await openColors(page);
  await expectFree(page, DD, "drejet");
});

test("D28: værktøjstippet til alt-tekst er frit ved værktøjslinjen og kanterne", async () => {
  const page = await open();
  await goPage2(page);
  await tool(page, "Underskrift").click();
  const p = await box(page, '[data-testid="sig-pad"]');
  await drag(page, p.x + 60, p.y + 120, p.x + 300, p.y + 50);
  await page.getByTestId("sig-use").click();
  await expect(page.getByTestId("sig-approve")).toBeVisible();
  await page.waitForTimeout(1000);
  await page.getByTestId("sig-approve").click();
  await expect(page.locator(".selectedEditor")).toHaveCount(1);
  await page.locator(".toast button").evaluateAll((bs) => bs.forEach((x) => (x as HTMLElement).click()));
  const pill = await box(page, ".tool-pill");
  const tip = async (what: string) => {
    await expectFree(page, BAR, what);
    const b = await box(page, BAR + " .altText");
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await expect(page.locator(BAR + " .tooltip.show")).toBeVisible();
    await expectFree(page, BAR + " .tooltip.show", what);
    await page.mouse.move(300, 300);
    await expect(page.locator(BAR + " .tooltip.show")).toHaveCount(0);
  };
  for (const gap of [0, 30, 50, 60]) {
    await scrollTo(page, ".stampEditor", null, pill.y - gap, 0.5, 1);
    await tip("afstand " + gap);
  }
  await page.getByLabel("Zoom", { exact: true }).selectOption("3");
  await page.waitForTimeout(800);
  const v = await box(page, "#viewerContainer");
  await scrollTo(page, ".stampEditor", v.x + v.width - 40, v.y + 300);
  await tip("højre kant");
  await scrollTo(page, ".stampEditor", v.x + 60, v.y + v.height - 50, 0.5, 1);
  await tip("nederste kant");
});

for (const edit of [true, false]) {
  test("D28: en note i PDF'en er helt synlig (" + (edit ? "Rediger" : "Læs") + ")", async () => {
    const page = await open(1400, 950, true, edit);
    await goPage2(page);
    await page.locator(".toast button").evaluateAll((bs) => bs.forEach((x) => (x as HTMLElement).click()));
    const note = ".annotationLayer .textAnnotation";
    const pop = ".popupAnnotation:not([hidden]) .popup";
    await expect(page.locator(note)).toBeAttached();
    const v = await box(page, "#viewerContainer");
    const floor = edit ? (await box(page, ".tool-pill")).y : v.y + v.height;
    for (const gap of [5, 30, 60]) {
      await scrollTo(page, note, null, floor - gap, 0.5, 1);
      const b = await box(page, note);
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await expect(page.locator(pop)).toBeVisible();
      await expectFree(page, pop, "afstand " + gap);
      await page.mouse.move(v.x + 20, v.y + 20);
      await expect(page.locator(pop)).toHaveCount(0);
    }
  });
}

test("D28: en lang note og en note i drejet visning er helt synlige", async () => {
  const page = await open(800, 600, true, true, true);
  await goPage2(page);
  await page.locator(".toast button").evaluateAll((bs) => bs.forEach((x) => (x as HTMLElement).click()));
  const note = ".annotationLayer .textAnnotation";
  const pop = ".popupAnnotation:not([hidden]) .popup";
  const check = async (what: string) => {
    const b = await box(page, note);
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await expect(page.locator(pop)).toBeVisible();
    await expectFree(page, pop, what);
    await page.waitForTimeout(300);
    await expect(page.locator(pop)).toBeVisible();
    await page.mouse.move(790, 5);
    await expect(page.locator(pop)).toHaveCount(0);
  };
  await scrollTo(page, note, null, 250);
  await check("lang note");
  await page.getByLabel("Zoom", { exact: true }).selectOption("3");
  await page.waitForTimeout(800);
  await scrollTo(page, note, 500, 250);
  await check("lang note ved 300 %");
  await resize(page, 1200, 800);
  await page.getByRole("button", { name: "Rotate clockwise" }).click();
  await page.waitForTimeout(800);
  const pill = await box(page, ".tool-pill");
  await scrollTo(page, note, pill.x + pill.width / 2, pill.y - 20, 0.5, 1);
  await check("drejet");
  // Fastgjort med et klik.
  const b = await box(page, note);
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.move(1190, 5);
  await expect(page.locator(pop)).toBeVisible();
  await expectFree(page, pop, "fastgjort");
});

test("D28: en lang note blinker ikke i det mindste vindue", async () => {
  const page = await open(640, 420, true, true, true);
  await goPage2(page);
  await page.locator(".toast button").evaluateAll((bs) => bs.forEach((x) => (x as HTMLElement).click()));
  const note = ".annotationLayer .textAnnotation";
  const pop = ".popupAnnotation:not([hidden]) .popup";
  const pill = await box(page, ".tool-pill");
  for (const y of [120, 220, pill.y - 15]) {
    await scrollTo(page, note, null, y);
    const b = await box(page, note);
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await expect(page.locator(pop)).toBeVisible();
    await expectFree(page, pop, "y " + y);
    const changes = await page.locator(".popupAnnotation").evaluate((e) => new Promise<number>((done) => {
      let n = 0;
      const o = new MutationObserver((rs) => { n += rs.length; });
      o.observe(e, { attributes: true, attributeFilter: ["hidden"] });
      setTimeout(() => { o.disconnect(); done(n); }, 500);
    }));
    expect(changes).toBe(0);
    await page.mouse.move(630, 5);
    await expect(page.locator(pop)).toHaveCount(0);
  }
});
