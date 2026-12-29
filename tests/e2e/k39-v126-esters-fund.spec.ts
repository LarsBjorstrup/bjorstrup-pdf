// v1.26: Esters D14–D16 og D18–D23 fra den fulde regressionstest af Bjorstrup-PDF v1.25.
// Alt betjenes gennem den rigtige brugerflade og aflæses i DOM, på skærmbilleder og i gemte filer.
import { test, expect, type Page } from "playwright/test";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { PDFDocument, PDFName, PDFString, StandardFonts, degrees, rgb } from "pdf-lib";
import { FIX, launch, waitForDocument, closeApp, tmpDir, inspectPdf, sha256File, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

const OUT = process.env.BJPDF_SHOTS ?? "";
const MOVE = "Vælg og flyt (underskrift og markeringer)";
type Box = { x: number; y: number; width: number; height: number };

async function shot(page: Page, name: string): Promise<void> {
  if (!OUT) return;
  mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: path.join(OUT, name + ".png") });
}

async function open(file: string, w = 1400, h = 950): Promise<Page> {
  l = await launch(tmpDir(), [file]);
  const page = l.page;
  page.setDefaultTimeout(15_000);
  await waitForDocument(page, path.basename(file));
  const win = await l.app.browserWindow(page);
  await win.evaluate((bw, s) => { bw.setContentSize(s.w, s.h); }, { w, h });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(w);
  await expect(page.locator('.page[data-page-number="1"] canvas').first()).toBeVisible();
  return page;
}

function copyOf(name: string): string {
  const file = path.join(tmpDir(), path.basename(name));
  copyFileSync(FIX(name), file);
  return file;
}

async function zoom(page: Page, value: string): Promise<void> {
  await page.getByLabel("Zoom", { exact: true }).selectOption(value);
  await page.locator("#viewerContainer").focus();
  await page.waitForTimeout(700);
}

async function enterEdit(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Rediger", exact: true }).click();
  await expect(page.locator(".tool-pill")).toBeVisible();
  await page.waitForTimeout(1000);
}

async function pickTool(page: Page, name: string): Promise<void> {
  const b = page.locator(".tool-pill").getByRole("button", { name, exact: true });
  await b.click();
  await expect(b).toHaveClass(/is-active/);
  await expect(page.locator(".annotationEditorLayer").first()).toBeVisible();
  await page.waitForTimeout(400);
}

async function drag(page: Page, x1: number, y1: number, x2: number, y2: number): Promise<void> {
  await page.mouse.move(x1, y1);
  await page.mouse.down();
  await page.mouse.move(x2, y2, { steps: 12 });
  await page.mouse.up();
}

async function placeSignature(page: Page): Promise<void> {
  await page.locator(".tool-pill").getByRole("button", { name: "Underskrift", exact: true }).click();
  const p = (await page.getByTestId("sig-pad").boundingBox())!;
  await drag(page, p.x + 60, p.y + 120, p.x + 300, p.y + 50);
  await page.getByTestId("sig-use").click();
  await expect(page.getByTestId("sig-approve")).toBeVisible();
  await page.waitForTimeout(1000);
  await page.getByTestId("sig-approve").click();
  await expect(page.locator(".stampEditor")).toHaveCount(1);
}

async function save(page: Page, file: string): Promise<void> {
  const before = sha256File(file);
  await expect(page.locator(".save-state")).toBeVisible();
  await page.keyboard.press("Control+s");
  await page.getByTestId("overwrite-confirm").click();
  await expect.poll(() => sha256File(file), { timeout: 30_000 }).not.toBe(before);
  await expect(page.locator(".save-state")).toHaveCount(0, { timeout: 30_000 });
}

const editors = (page: Page) => page.locator(".annotationEditorLayer > :is(.stampEditor, .highlightEditor, .inkEditor, .freeTextEditor)");

/** Omsluttende kasse (CSS-px i vinduet) for pixels af en bestemt farve i et område af det viste billede. */
async function colorBox(page: Page, clip: Box, color: "red" | "green" | "dark"): Promise<Box | null> {
  const c = { x: Math.max(0, Math.floor(clip.x)), y: Math.max(0, Math.floor(clip.y)), width: Math.ceil(clip.width), height: Math.ceil(clip.height) };
  const png = (await page.screenshot({ clip: c, scale: "css" })).toString("base64");
  const r = await page.evaluate(async ({ png, color }) => {
    const im = new Image();
    im.src = "data:image/png;base64," + png;
    await im.decode();
    const cv = document.createElement("canvas");
    cv.width = im.naturalWidth; cv.height = im.naturalHeight;
    const g = cv.getContext("2d")!;
    g.drawImage(im, 0, 0);
    const d = g.getImageData(0, 0, cv.width, cv.height).data;
    let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1;
    for (let y = 0; y < cv.height; y++) for (let x = 0; x < cv.width; x++) {
      const i = (y * cv.width + x) * 4, R = d[i], G = d[i + 1], B = d[i + 2];
      const hit = color === "red" ? R > 180 && G < 90 && B < 90 : color === "green" ? G > 150 && R < 90 && B < 90 : R < 100 && G < 100 && B < 100;
      if (!hit) continue;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    return x1 < 0 ? null : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
  }, { png, color });
  return r && { x: r.x + c.x, y: r.y + c.y, width: r.width, height: r.height };
}

const grow = (b: Box, m: number): Box => ({ x: b.x - m, y: b.y - m, width: b.width + 2 * m, height: b.height + 2 * m });
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

// ---- D14 ----
const LINK = { x: 380, y: 150, w: 140, h: 60 };
const TEXT = { x: 250, y: 260, size: 28, s: "HHHHHHHH" };

async function markerPdf(rotate = 0, crop = false): Promise<string> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  if (crop) page.setCropBox(40, 60, 520, 740);
  if (rotate) page.setRotation(degrees(rotate));
  // Grønne mærker i sidens synlige hjørner, så det viste sidebillede kan måles.
  const [cx, cy, cw, ch] = crop ? [40, 60, 520, 740] : [0, 0, 595, 842];
  page.drawRectangle({ x: cx, y: cy, width: 20, height: 20, color: rgb(0, 1, 0) });
  page.drawRectangle({ x: cx + cw - 20, y: cy + ch - 20, width: 20, height: 20, color: rgb(0, 1, 0) });
  page.drawRectangle({ x: LINK.x, y: LINK.y, width: LINK.w, height: LINK.h, color: rgb(1, 0, 0) });
  page.drawText(TEXT.s, { x: TEXT.x, y: TEXT.y, size: TEXT.size, font, color: rgb(0, 0, 0) });
  const link = doc.context.register(doc.context.obj({
    Type: "Annot", Subtype: "Link", Rect: [LINK.x, LINK.y, LINK.x + LINK.w, LINK.y + LINK.h], Border: [0, 0, 0],
    A: { Type: "Action", S: "URI", URI: PDFString.of("https://example.com/") },
  }));
  page.node.set(PDFName.of("Annots"), doc.context.obj([link]));
  const file = path.join(tmpDir(), "d14.pdf");
  writeFileSync(file, await doc.save());
  return file;
}

async function expectAligned(page: Page, what: string): Promise<void> {
  const link = page.locator(".annotationLayer .linkAnnotation").first();
  const span = page.locator(".textLayer span", { hasText: TEXT.s }).first();
  await expect(link).toBeAttached();
  await expect(span).toBeAttached();
  await link.evaluate((e) => e.scrollIntoView({ block: "center", inline: "center" }));
  await page.waitForTimeout(600);
  const lb = (await link.boundingBox())!;
  await expect.poll(() => colorBox(page, grow(lb, 30), "red"), { message: what }).not.toBeNull();
  const red = (await colorBox(page, grow(lb, 30), "red"))!;
  const diff = Math.max(Math.abs(red.x - lb.x), Math.abs(red.y - lb.y), Math.abs(red.x + red.width - lb.x - lb.width), Math.abs(red.y + red.height - lb.y - lb.height));
  expect(diff, what + ": link mod vist billede " + JSON.stringify({ lb, red })).toBeLessThanOrEqual(2.5);
  // Klikpunktet lige inden for hjørnet af det viste mærke skal ramme linket.
  for (const [fx, fy] of [[0, 0], [1, 1]]) {
    const hit = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest(".linkAnnotation"),
      [red.x + 4 + fx * (red.width - 8), red.y + 4 + fy * (red.height - 8)]);
    expect(hit, what + ": hjørne af vist link").toBe(true);
  }
  await span.evaluate((e) => e.scrollIntoView({ block: "center", inline: "center" }));
  await page.waitForTimeout(500);
  const sb = (await span.boundingBox())!;
  const ink = (await colorBox(page, grow(sb, 30), "dark"))!;
  expect(ink, what).not.toBeNull();
  const off = Math.max(Math.abs(ink.x + ink.width / 2 - sb.x - sb.width / 2), Math.abs(ink.y + ink.height / 2 - sb.y - sb.height / 2));
  expect(off, what + ": tekstlag mod vist tekst " + JSON.stringify({ sb, ink })).toBeLessThanOrEqual(Math.max(4, Math.min(sb.width, sb.height) * 0.2));
}

test("D14: tekstlag, links og lag ligger oven på det viste sidebillede", async () => {
  const page = await open(await markerPdf());
  await zoom(page, "page-fit");
  await shot(page, "d14-fit");
  // Hele det viste sidebillede (grønne hjørner) skal dække samme flade som lagene.
  const layer = (await page.locator(".annotationLayer").first().boundingBox())!;
  await expect.poll(() => colorBox(page, grow(layer, 8), "green")).not.toBeNull();
  const green = (await colorBox(page, grow(layer, 8), "green"))!;
  for (const k of ["x", "y", "width", "height"] as const) expect(Math.abs(green[k] - layer[k]), "sidebillede " + k).toBeLessThanOrEqual(2.5);
  await expectAligned(page, "Fit page");
  await zoom(page, "2");
  await expectAligned(page, "200 %");
  await zoom(page, "page-fit");
  await page.keyboard.press("r");
  await page.waitForTimeout(800);
  await expectAligned(page, "drejet visning");
});

test("D14: også på en roteret og beskåret side", async () => {
  const page = await open(await markerPdf(90, true));
  await zoom(page, "page-fit");
  await expectAligned(page, "roteret og beskåret");
});

test("D14: en tegnet streg gemmes dér, hvor den blev tegnet på det viste billede", async () => {
  const file = await markerPdf();
  const page = await open(file);
  await zoom(page, "page-fit");
  await enterEdit(page);
  await pickTool(page, "Tegn");
  const pg = (await page.locator(".page").first().boundingBox())!;
  const green = (await colorBox(page, { x: pg.x, y: pg.y, width: pg.width, height: Math.min(pg.height, 950 - pg.y) }, "green"))!;
  const kx = green.width / 595, ky = green.height / 842;
  const x1 = green.x + 300 * kx, x2 = green.x + 540 * kx, y = green.y + (842 - 400) * ky;
  await drag(page, x1, y, x2, y);
  await expect(page.locator(".stampEditor")).toHaveCount(1);
  await page.waitForTimeout(400);
  // Stregens plads på siden, som brugeren ser den i forhold til det viste sidebillede.
  const shown = (await page.locator(".stampEditor").boundingBox())!;
  const seenX = (shown.x + shown.width / 2 - green.x) / kx, seenY = 842 - (shown.y + shown.height / 2 - green.y) / ky;
  expect(Math.abs(seenY - 400)).toBeLessThanOrEqual(5);
  await save(page, file);
  const st = (await inspectPdf(file)).annots.find((a) => a.subtype === "Stamp")!;
  const [ax, ay, bx, by] = st.rect;
  expect(Math.abs((ay + by) / 2 - seenY), "lodret i filen mod skærmen").toBeLessThanOrEqual(2.5);
  expect(Math.abs((ax + bx) / 2 - seenX), "vandret i filen mod skærmen").toBeLessThanOrEqual(2.5);
});

// ---- D15 ----
async function typeInSearch(page: Page, count: number): Promise<void> {
  await page.keyboard.press("Control+f");
  const s = page.getByLabel("Search in document", { exact: true });
  await expect(s).toBeFocused();
  await page.keyboard.type("zebrx");
  await page.keyboard.press("Backspace");
  await expect(s).toHaveValue("zebr");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Delete");
  await expect(s).toHaveValue("zeb");
  await page.keyboard.press("Control+z");
  await expect(s).not.toHaveValue("zeb");
  await page.keyboard.press("Control+y");
  await expect(s).toHaveValue("zeb");
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Control+x");
  await expect(s).toHaveValue("");
  await page.keyboard.press("Control+v");
  await expect(s).toHaveValue("zeb");
  await page.waitForTimeout(400);
  await expect(editors(page)).toHaveCount(count);
  await page.keyboard.press("Escape");
  await expect(s).toHaveCount(0);
}

async function drawTwo(page: Page): Promise<Box[]> {
  await pickTool(page, "Tegn");
  const pg = (await page.locator(".page canvas").first().boundingBox())!;
  const out: Box[] = [];
  for (let i = 0; i < 2; i++) {
    const y = pg.y + pg.height * (0.45 + i * 0.1);
    await drag(page, pg.x + pg.width * 0.3, y, pg.x + pg.width * 0.6, y);
    await expect(editors(page)).toHaveCount(i + 1);
    out.push((await editors(page).nth(i).boundingBox())!);
  }
  return out;
}

test("D15: taster i søgefeltet i «Tegn» rører ikke stregerne; uden for feltet virker de stadig", async () => {
  const page = await open(FIX("small.pdf"));
  await zoom(page, "page-fit");
  await enterEdit(page);
  await drawTwo(page);
  await typeInSearch(page, 2);
  await page.locator("#viewerContainer").focus();
  await page.keyboard.press("Control+z");
  await expect(editors(page)).toHaveCount(1);
});

test("D15: taster i søgefeltet i «Overstreg» rører ikke overstregningen", async () => {
  const page = await open(FIX("small.pdf"));
  await zoom(page, "page-fit");
  await enterEdit(page);
  await pickTool(page, "Overstreg");
  const spans = page.locator('.page[data-page-number="1"] .textLayer span');
  const n = await spans.count();
  let b: Box | null = null;
  for (let i = 0; i < n; i++) { const c = await spans.nth(i).boundingBox(); if (c && (!b || c.width > b.width)) b = c; }
  await drag(page, b!.x + 2, b!.y + b!.height / 2, b!.x + b!.width - 2, b!.y + b!.height / 2);
  await expect(page.locator(".highlightEditor")).toHaveCount(1);
  await typeInSearch(page, 1);
});

test("D15: Backspace i søgefeltet sletter ikke en nylagt underskrift", async () => {
  const file = copyOf("small.pdf");
  const page = await open(file);
  await zoom(page, "page-fit");
  await enterEdit(page);
  await placeSignature(page);
  await expect(page.locator(".selectedEditor")).toHaveCount(1);
  await expect(page.getByRole("button", { name: MOVE, exact: true })).toHaveAttribute("aria-pressed", "true");
  await typeInSearch(page, 1);
  await save(page, file);
  expect((await inspectPdf(file)).annots.filter((a) => a.subtype === "Stamp")).toHaveLength(1);
});

// ---- D16 ----
test("D16: en formular med tomt signaturfelt kan underskrives", async () => {
  const file = copyOf("form-signature.pdf");
  const page = await open(file);
  await enterEdit(page);
  await placeSignature(page);
  await save(page, file);
  expect((await inspectPdf(file)).annots.filter((a) => a.subtype === "Stamp")).toHaveLength(1);
});

test("D16: en ægte digital signatur spærrer stadig for indholdsredigering", async () => {
  const page = await open(FIX("korpus/04-signeret.pdf"));
  await page.getByRole("button", { name: "Rediger", exact: true }).click();
  await expect(page.getByText("This PDF is digitally signed.", { exact: false })).toBeVisible();
  // v1.27 (D17): kun annoteringer og underskrift.
  await expect(page.locator(".tool-pill").getByRole("button", { name: "Underskrift", exact: true })).toBeVisible();
  await expect(page.locator(".tool-pill").getByRole("button", { name: "Nyt billede", exact: true })).toHaveCount(0);
});

// ---- D18 ----
test("D18: sletteikonet ved en markeret annotering er synligt", async () => {
  const page = await open(FIX("small.pdf"));
  await zoom(page, "page-fit");
  await enterEdit(page);
  const [a] = await drawTwo(page);
  await pickTool(page, MOVE);
  await page.mouse.click(a.x + a.width / 2, a.y + a.height / 2);
  const del = page.locator(".selectedEditor .editToolbar .deleteButton");
  await expect(del).toBeVisible();
  await page.mouse.move(5, 500);
  await page.waitForTimeout(300);
  await shot(page, "d18-slet");
  const b = (await del.boundingBox())!;
  const png = (await page.screenshot({ clip: b, scale: "css" })).toString("base64");
  const contrast = await page.evaluate(async (png) => {
    const im = new Image(); im.src = "data:image/png;base64," + png; await im.decode();
    const cv = document.createElement("canvas"); cv.width = im.naturalWidth; cv.height = im.naturalHeight;
    const g = cv.getContext("2d")!; g.drawImage(im, 0, 0);
    const d = g.getImageData(0, 0, cv.width, cv.height).data;
    const lum = (i: number) => (d[i] + d[i + 1] + d[i + 2]) / 3;
    const bg = lum(4 * (2 * cv.width + 2));
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (Math.abs(lum(i) - bg) > 80) n++;
    return n;
  }, png);
  expect(contrast, "synlige ikonpixels").toBeGreaterThan(20);
  await del.click();
  await expect(editors(page)).toHaveCount(1);
});

// ---- D19 ----
async function toolbarClashes(page: Page): Promise<string[]> {
  const t = (await page.locator(".selectedEditor .editToolbar").boundingBox())!;
  const out: string[] = [];
  for (const sel of [".tool-pill", ".toast"]) {
    for (const o of await page.locator(sel).all()) {
      const b = await o.boundingBox();
      if (b && overlaps(t, b)) out.push(sel);
    }
  }
  return out;
}

test("D19: underskriftens værktøjslinje ligger fri af værktøjspillen og beskeden", async () => {
  const page = await open(FIX("small.pdf"), 1200, 800);
  await zoom(page, "page-fit");
  await enterEdit(page);
  await placeSignature(page);
  const bar = page.locator(".selectedEditor .editToolbar");
  await expect(bar).toBeVisible();
  await expect.poll(() => toolbarClashes(page), { timeout: 3000 }).toEqual([]);
  await shot(page, "d19-signatur");
  // Flyttes underskriften helt ned til pillen, skal linjen stadig ligge frit.
  const e = (await page.locator(".selectedEditor").boundingBox())!;
  const pill = (await page.locator(".tool-pill").boundingBox())!;
  await drag(page, e.x + e.width / 2, e.y + e.height / 2, e.x + e.width / 2, pill.y - e.height / 2 - 12);
  await page.waitForTimeout(300);
  await expect.poll(() => toolbarClashes(page), { timeout: 3000 }).toEqual([]);
  await shot(page, "d19-flyttet");
  await bar.locator(".deleteButton").click();
  await expect(editors(page)).toHaveCount(0);
});

// ---- D20 ----
for (const [w, h] of [[1400, 950], [800, 600]]) {
  test("D20: «Capture» er helt synlig uden at rulle (" + w + "×" + h + ")", async () => {
    const page = await open(FIX("small.pdf"), w, h);
    await enterEdit(page);
    await page.locator(".tool-pill").getByRole("button", { name: "Underskrift", exact: true }).click();
    await page.getByTestId("sig-tab-camera").click();
    await page.getByTestId("sig-use-camera").click();
    const cap = page.getByTestId("sig-capture");
    await expect(cap).toBeVisible();
    await expect.poll(() => page.locator(".sig-video").evaluate((v: HTMLVideoElement) => v.videoHeight)).toBeGreaterThan(0);
    await page.waitForTimeout(300);
    await shot(page, "d20-kamera-" + w);
    const panel = (await page.locator(".sig-tabpanel").boundingBox())!;
    const b = (await cap.boundingBox())!;
    expect(await page.locator(".sig-tabpanel").evaluate((e) => e.scrollTop)).toBe(0);
    expect(b.y + b.height).toBeLessThanOrEqual(panel.y + panel.height + 0.5);
    await cap.click();
    await expect(page.getByTestId("sig-retake")).toBeVisible();
  });
}

// ---- D21 ----
test("D21: genvejsoversigten viser E og I og at værktøjerne kun virker i «Rediger»", async () => {
  const page = await open(FIX("small.pdf"));
  await page.locator("#viewerContainer").focus();
  await page.keyboard.press("?");
  const keys = page.locator(".shortcut-row kbd");
  await expect(keys.first()).toBeVisible();
  await shot(page, "d21-genveje");
  const all = await keys.allTextContents();
  expect(all).toContain("E");
  expect(all).toContain("I");
  for (const k of ["V", "H", "D", "T", "G", "I"]) {
    const group = page.locator(".shortcut-groups section").filter({ has: page.locator("kbd", { hasText: new RegExp("^" + k + "$") }) });
    await expect(group.locator("h3")).toContainText(/only in Rediger/i);
  }
});

// ---- D22 ----
test("D22: «About» viser tredjepartsoversigt og henviser til THIRD-PARTY-NOTICES", async () => {
  const page = await open(FIX("small.pdf"));
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: /About/ }).click();
  const modal = page.locator(".modal");
  await expect(modal).toContainText("THIRD-PARTY-NOTICES");
  await expect(modal).toContainText("PDFium");
  await page.getByRole("button", { name: "Show license texts" }).click();
  await expect(page.getByTestId("about-notices")).toContainText("Copyright 2014 PDFium Authors");
  await shot(page, "d22-about");
});

// ---- D23 ----
test("D23: en gemt fil med flyttet indhold har korrekt /Size", async () => {
  const file = copyOf("geometry.pdf");
  const page = await open(file);
  await zoom(page, "page-fit");
  const span = (await page.locator('.page[data-page-number="1"] .textLayer span').first().boundingBox())!;
  const layer = (await page.locator('.page[data-page-number="1"] .textLayer').boundingBox())!;
  await enterEdit(page);
  // Klik på teksten i selve sidebilledet, uafhængigt af D14.
  const cv = (await page.locator('.page[data-page-number="1"] canvas').first().boundingBox())!;
  await page.mouse.click(cv.x + ((span.x + span.width / 2 - layer.x) / layer.width) * cv.width, cv.y + ((span.y + span.height / 2 - layer.y) / layer.height) * cv.height);
  await expect(page.locator(".bjpdf-edit-sel").first()).toBeVisible();
  await page.keyboard.press("Shift+ArrowDown");
  await save(page, file);
  const raw = readFileSync(file).toString("latin1");
  const tail = raw.slice(raw.lastIndexOf("\nxref"));
  const size = Number(/\/Size\s+(\d+)/.exec(tail)![1]);
  let next = 0, max = 0;
  for (const line of tail.split(/\r?\n/).slice(1)) {
    if (line.startsWith("trailer")) break;
    const head = /^(\d+) (\d+)$/.exec(line.trim());
    if (head) { next = Number(head[1]); continue; }
    if (/ n\s*$/.test(line)) max = Math.max(max, next);
    next++;
  }
  expect(max).toBeGreaterThan(0);
  expect(size).toBe(max + 1);
  const q = spawnSync("qpdf", ["--check", file], { encoding: "utf8" });
  if (!q.error) expect(q.stdout + q.stderr).not.toContain("WARNING");
});
