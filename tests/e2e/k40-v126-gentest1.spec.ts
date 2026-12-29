// v1.26 gentest 1: Esters D24, D25 og D26.
import { test, expect, type Page } from "playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { launch, waitForDocument, closeApp, tmpDir, inspectPdf, sha256File, type Launched } from "./helpers";
import { childSigned, seedValue } from "../sigFixtures";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

const OUT = process.env.BJPDF_SHOTS ?? "";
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
function write(name: string, b: Uint8Array): string {
  const file = path.join(tmpDir(), name);
  writeFileSync(file, b);
  return file;
}

test("D24: en digital signatur på et underfelt spærrer for indholdsredigering", async () => {
  const page = await open(write("underfelt.pdf", childSigned()));
  await page.getByRole("button", { name: "Rediger", exact: true }).click();
  await expect(page.getByText("This PDF is digitally signed.", { exact: false })).toBeVisible();
  // v1.27 (D17): kun annoteringer og underskrift.
  await expect(page.locator(".tool-pill").getByRole("button", { name: "Underskrift", exact: true })).toBeVisible();
  await expect(page.locator(".tool-pill").getByRole("button", { name: "Nyt billede", exact: true })).toHaveCount(0);
});

test("D25: et tomt signaturfelt med seed value kan underskrives", async () => {
  const file = write("seed.pdf", seedValue());
  const page = await open(file);
  await enterEdit(page);
  await placeSignature(page);
  await save(page, file);
  expect((await inspectPdf(file)).annots.filter((a) => a.subtype === "Stamp")).toHaveLength(1);
});

for (const z of ["page-fit", "0.5"]) {
  test("D26: underskriften vises i samme størrelse, som den gemmes (" + z + ")", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]);
    const file = write("d26.pdf", await doc.save());
    const page = await open(file);
    await zoom(page, z);
    await enterEdit(page);
    await placeSignature(page);
    await page.getByRole("button", { name: "Læs", exact: true }).click();
    await expect(page.locator(".tool-pill")).toHaveCount(0);
    await page.mouse.move(5, 500);
    await page.waitForTimeout(1500);
    const pg = (await page.locator(".page .canvasWrapper").first().boundingBox())!;
    const shown = (await page.locator(".stampEditor canvas").first().boundingBox())!;
    const ink = (await colorBox(page, grow(shown, 12), "dark"))!;
    expect(ink).not.toBeNull();
    await shot(page, "d26-foer-" + z);
    await save(page, file);
    const [x0, y0, x1, y1] = (await inspectPdf(file)).annots.find((a) => a.subtype === "Stamp")!.rect;
    const k = pg.width / 595;
    const want = { x: pg.x + x0 * k, y: pg.y + (842 - y1) * k, width: (x1 - x0) * k, height: (y1 - y0) * k };
    for (const key of ["x", "y", "width", "height"] as const) expect(Math.abs(shown[key] - want[key]), key + " " + JSON.stringify({ shown, want })).toBeLessThanOrEqual(1.5);

    // Samme blæk, når den gemte fil åbnes igen og tegnes af pdf.js.
    await closeApp(l);
    const again = await open(file);
    await zoom(again, z);
    await again.mouse.move(5, 500);
    const pg2 = (await again.locator(".page .canvasWrapper").first().boundingBox())!;
    const area = grow({ ...shown, x: shown.x - pg.x + pg2.x, y: shown.y - pg.y + pg2.y }, 12);
    await expect.poll(() => colorBox(again, area, "dark")).not.toBeNull();
    const saved = (await colorBox(again, area, "dark"))!;
    await shot(again, "d26-efter-" + z);
    expect(Math.abs(saved.width - ink.width), "bredde " + JSON.stringify({ ink, saved })).toBeLessThanOrEqual(2);
    expect(Math.abs(saved.height - ink.height), "højde " + JSON.stringify({ ink, saved })).toBeLessThanOrEqual(2);
  });
}

test("D26: overstregning og fritekst har den boksmodel, pdf.js regner med", async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([595, 842]).drawText("En lang tekstlinje til overstregning", { x: 80, y: 600, size: 22, font });
  const file = write("d26b.pdf", await doc.save());
  const page = await open(file);
  await zoom(page, "page-fit");
  await enterEdit(page);
  await pickTool(page, "Overstreg");
  const b = (await page.locator(".textLayer span").first().boundingBox())!;
  await drag(page, b.x + 2, b.y + b.height / 2, b.x + b.width - 2, b.y + b.height / 2);
  const hl = page.locator(".highlightEditor");
  await expect(hl).toHaveCount(1);
  // Overstregningen har ingen kant eller indre luft, så boksmodellen er uden betydning.
  expect(await hl.evaluate((e) => { const s = getComputedStyle(e); return [s.borderLeftWidth, s.borderTopWidth, s.paddingLeft, s.paddingTop]; })).toEqual(["0px", "0px", "0px", "0px"]);
  const pg = (await page.locator(".page .canvasWrapper").first().boundingBox())!;
  const shown = (await hl.boundingBox())!;
  await save(page, file);
  const [x0, y0, x1, y1] = (await inspectPdf(file)).annots.find((a) => a.subtype === "Highlight")!.rect;
  const k = pg.width / 595;
  expect(Math.abs(shown.width - (x1 - x0) * k)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(shown.height - (y1 - y0) * k)).toBeLessThanOrEqual(1.5);

  // Fritekst oprettes ikke længere fra værktøjspillen; boksmodellen aflæses på et prøveelement i laget.
  const models = await page.evaluate(() => {
    const layer = document.querySelector(".annotationEditorLayer")!;
    const model = (cls: string) => { const d = document.createElement("div"); d.className = cls; layer.append(d); const m = getComputedStyle(d).boxSizing; d.remove(); return m; };
    return [model("freeTextEditor"), model("stampEditor"), model("inkEditor draw"), model("signatureEditor draw")];
  });
  expect(models).toEqual(["content-box", "content-box", "border-box", "border-box"]);
});
