// v1.18 K28: Cross-page drag-and-drop af indsatte billeder + Ctrl+C / Ctrl+X / Ctrl+V for billeder og tekst (æøå ÆØÅ) på samme side og på tværs af sider + uforstyrret inline-tekstredigering.
import { test, expect } from "playwright/test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { closeApp, launch, tmpDir, waitForDocument, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => {
  await closeApp(l);
  l = null;
});

async function makeTwoPageFile(dir: string, name = "two-pages.pdf"): Promise<string> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p1 = doc.addPage([420, 260]);
  p1.drawText("Side 1 tekst: æøå ÆØÅ", { x: 48, y: 200, size: 16, font, color: rgb(0.1, 0.1, 0.1) });
  const p2 = doc.addPage([420, 260]);
  p2.drawText("Side 2 overskrift", { x: 48, y: 200, size: 16, font, color: rgb(0.1, 0.1, 0.1) });
  const bytes = await doc.save({ useObjectStreams: false });
  const dest = path.join(dir, name);
  writeFileSync(dest, bytes);
  return dest;
}

function solidRgba(w: number, h: number, r: number, g: number, b: number, a = 255): number[] {
  const arr: number[] = [];
  for (let i = 0; i < w * h; i++) arr.push(r, g, b, a);
  return arr;
}

async function openDoc(app: Launched, file: string): Promise<void> {
  expect(await app.page.evaluate((p) => window.__folioTest!.openPath(p), file)).toBe(true);
  await waitForDocument(app.page, path.basename(file));
}

async function enterEdit(app: Launched): Promise<void> {
  await app.page.locator(".mode-switch").getByRole("button", { name: "Rediger" }).click();
  await expect(app.page.locator(".tool-pill")).toBeVisible();
  await app.page.evaluate(() => window.__folioTest!.edit.waitIdle());
}

test("v1.18 (1): Indsæt billede på side 1 -> træk-og-slip til side 2 med mus -> Ctrl+Z -> Ctrl+Y -> Gem + genindlæs", async () => {
  const dir = tmpDir();
  const file = await makeTwoPageFile(dir, "drag-cross-page.pdf");
  l = await launch(tmpDir("folio-profile-"));
  await openDoc(l, file);
  const page = l.page;

  // Zoom ud så både side 1 og side 2 er synlige samtidig i viewporten
  await page.keyboard.press("Control+-");
  await page.keyboard.press("Control+-");
  await page.keyboard.press("Control+-");
  await enterEdit(l);

  // Indsæt nyt billede på side 1
  const rgba = solidRgba(32, 24, 210, 50, 60, 255);
  const imgId = await page.evaluate((px) => window.__folioTest!.edit.addImage(1, 32, 24, px), rgba);
  expect(imgId).toBeTruthy();
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());

  // Sørg for at begge sider er renderede og har .bjpdf-edit-layer
  await expect(page.locator(".page[data-page-number='1'] .bjpdf-edit-layer")).toBeVisible();
  await expect(page.locator(".page[data-page-number='2'] .bjpdf-edit-layer")).toBeVisible();

  // Find valgrammen på side 1 og et slippunkt inde på side 2
  const selBox = await page.locator(".page[data-page-number='1'] .bjpdf-edit-sel").boundingBox();
  const p2Box = await page.locator(".page[data-page-number='2'] .bjpdf-edit-layer").boundingBox();
  expect(selBox).not.toBeNull();
  expect(p2Box).not.toBeNull();

  const startX = selBox!.x + selBox!.width / 2;
  const startY = selBox!.y + selBox!.height / 2;
  const endX = p2Box!.x + p2Box!.width * 0.5;
  const endY = p2Box!.y + p2Box!.height * 0.5;

  // Rigtig mus-drag fra side 1 ned på side 2
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX, startY + 20, { steps: 3 });
  await page.mouse.move(endX, endY, { steps: 10 });
  // Live drop-ghost skal være synlig på side 2 under træk
  await expect(page.locator(".page[data-page-number='2'] .bjpdf-edit-drop-ghost")).toBeVisible();
  await page.mouse.up();

  // Vent på at flytningen er gennemført
  await expect.poll(async () => {
    const p1 = await page.evaluate(() => window.__folioTest!.edit.listObjects(1));
    const p2 = await page.evaluate(() => window.__folioTest!.edit.listObjects(2));
    return { p1Imgs: p1.filter((o) => o.type === "image").length, p2Imgs: p2.filter((o) => o.type === "image").length };
  }).toEqual({ p1Imgs: 0, p2Imgs: 1 });
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());

  // Ctrl+Z flytter billedet tilbage til side 1 i ét samlet trin
  await page.keyboard.press("Control+z");
  await expect.poll(async () => {
    const p1 = await page.evaluate(() => window.__folioTest!.edit.listObjects(1));
    const p2 = await page.evaluate(() => window.__folioTest!.edit.listObjects(2));
    return { p1Imgs: p1.filter((o) => o.type === "image").length, p2Imgs: p2.filter((o) => o.type === "image").length };
  }).toEqual({ p1Imgs: 1, p2Imgs: 0 });

  // Ctrl+Y flytter billedet tilbage til side 2
  await page.keyboard.press("Control+y");
  await expect.poll(async () => {
    const p1 = await page.evaluate(() => window.__folioTest!.edit.listObjects(1));
    const p2 = await page.evaluate(() => window.__folioTest!.edit.listObjects(2));
    return { p1Imgs: p1.filter((o) => o.type === "image").length, p2Imgs: p2.filter((o) => o.type === "image").length };
  }).toEqual({ p1Imgs: 0, p2Imgs: 1 });
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());

  // Gem (FPDF_NO_INCREMENTAL) og genindlæs -> permanent på side 2, væk fra side 1
  const saveP = page.evaluate(() => window.__folioTest!.saveInPlace());
  await page.getByRole("button", { name: /^Overwrite$/i }).click();
  expect(await saveP).toBe(true);
  await page.evaluate(() => window.__folioTest!.edit.exit());

  await openDoc(l, file);
  expect((await page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
  expect((await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).filter((o) => o.type === "image")).toHaveLength(0);
  expect((await page.evaluate(() => window.__folioTest!.edit.listObjects(2))).filter((o) => o.type === "image")).toHaveLength(1);
});

test("v1.18 (2): Ctrl+C og Ctrl+V på et billede (samme side og side 1 -> side 2) + Gem + genindlæs + Ctrl+Z", async () => {
  const dir = tmpDir();
  const file = await makeTwoPageFile(dir, "copy-paste-img.pdf");
  l = await launch(tmpDir("folio-profile-"));
  await openDoc(l, file);
  const page = l.page;

  await enterEdit(l);
  const rgba = solidRgba(24, 24, 30, 140, 210, 255);
  const imgId = await page.evaluate((px) => window.__folioTest!.edit.addImage(1, 24, 24, px), rgba);
  expect(imgId).toBeTruthy();
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());

  // Ctrl+C på side 1, derefter Ctrl+V på side 1 -> nu 2 billeder på side 1
  await page.keyboard.press("Control+c");
  await expect(page.locator(".toast")).toContainText("Kopieret");
  await page.keyboard.press("Control+v");
  await expect.poll(async () =>
    (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).filter((o) => o.type === "image").length,
  ).toBe(2);

  // Skift til side 2 og tryk Ctrl+V -> nu også 1 billede på side 2
  await page.evaluate(() => window.__folioTest!.goToPage(2));
  await expect.poll(() => page.evaluate(() => window.__folioTest!.getState().page)).toBe(2);
  await page.keyboard.press("Control+v");
  await expect.poll(async () =>
    (await page.evaluate(() => window.__folioTest!.edit.listObjects(2))).filter((o) => o.type === "image").length,
  ).toBe(1);
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());

  // Ctrl+Z fortryder indsættelsen på side 2, og Ctrl+Y gendanner den
  await page.keyboard.press("Control+z");
  await expect.poll(async () =>
    (await page.evaluate(() => window.__folioTest!.edit.listObjects(2))).filter((o) => o.type === "image").length,
  ).toBe(0);
  await page.keyboard.press("Control+y");
  await expect.poll(async () =>
    (await page.evaluate(() => window.__folioTest!.edit.listObjects(2))).filter((o) => o.type === "image").length,
  ).toBe(1);
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());

  // Gem og genindlæs -> 2 billeder på side 1, 1 billede på side 2
  const saveP = page.evaluate(() => window.__folioTest!.saveInPlace());
  await page.getByRole("button", { name: /^Overwrite$/i }).click();
  expect(await saveP).toBe(true);
  await page.evaluate(() => window.__folioTest!.edit.exit());

  await openDoc(l, file);
  expect((await page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
  expect((await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).filter((o) => o.type === "image")).toHaveLength(2);
  expect((await page.evaluate(() => window.__folioTest!.edit.listObjects(2))).filter((o) => o.type === "image")).toHaveLength(1);
});

test("v1.18 (3): Ctrl+X og Ctrl+V på et billede fra side 1 til side 2 + Gem + genindlæs", async () => {
  const dir = tmpDir();
  const file = await makeTwoPageFile(dir, "cut-paste-img.pdf");
  l = await launch(tmpDir("folio-profile-"));
  await openDoc(l, file);
  const page = l.page;

  await enterEdit(l);
  const rgba = solidRgba(20, 20, 180, 90, 20, 255);
  expect(await page.evaluate((px) => window.__folioTest!.edit.addImage(1, 20, 20, px), rgba)).toBeTruthy();
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());

  // Ctrl+X på side 1 -> billedet forsvinder fra side 1
  await page.keyboard.press("Control+x");
  await expect.poll(async () =>
    (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).filter((o) => o.type === "image").length,
  ).toBe(0);

  // Skift til side 2 og Ctrl+V -> billedet lander på side 2
  await page.evaluate(() => window.__folioTest!.goToPage(2));
  await expect.poll(() => page.evaluate(() => window.__folioTest!.getState().page)).toBe(2);
  await page.keyboard.press("Control+v");
  await expect.poll(async () =>
    (await page.evaluate(() => window.__folioTest!.edit.listObjects(2))).filter((o) => o.type === "image").length,
  ).toBe(1);
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());

  const saveP = page.evaluate(() => window.__folioTest!.saveInPlace());
  await page.getByRole("button", { name: /^Overwrite$/i }).click();
  expect(await saveP).toBe(true);
  await page.evaluate(() => window.__folioTest!.edit.exit());

  await openDoc(l, file);
  expect((await page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
  expect((await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).filter((o) => o.type === "image")).toHaveLength(0);
  expect((await page.evaluate(() => window.__folioTest!.edit.listObjects(2))).filter((o) => o.type === "image")).toHaveLength(1);
});

test("v1.18 (4): Ctrl+C, Ctrl+X og Ctrl+V på tekstobjekt (æøå ÆØÅ) på tværs af sider + Gem + genindlæs", async () => {
  const dir = tmpDir();
  const file = await makeTwoPageFile(dir, "clipboard-text.pdf");
  l = await launch(tmpDir("folio-profile-"));
  await openDoc(l, file);
  const page = l.page;

  await enterEdit(l);
  const p1Objs = await page.evaluate(() => window.__folioTest!.edit.listObjects(1));
  const txt = p1Objs.find((o) => o.type === "text" && o.text?.includes("æøå"))!;
  expect(txt).toBeTruthy();
  await page.evaluate(
    ([x, y]) => window.__folioTest!.edit.selectAt(1, x, y),
    [(txt.bounds[0] + txt.bounds[2]) / 2, (txt.bounds[1] + txt.bounds[3]) / 2] as const,
  );

  // Ctrl+X klipper teksten fra side 1
  await page.keyboard.press("Control+x");
  await expect.poll(async () =>
    (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).some((o) => o.text?.includes("æøå")),
  ).toBe(false);

  // Skift til side 2 og Ctrl+V -> ægte PDF-tekst på side 2
  await page.evaluate(() => window.__folioTest!.goToPage(2));
  await expect.poll(() => page.evaluate(() => window.__folioTest!.getState().page)).toBe(2);
  await page.keyboard.press("Control+v");
  await expect.poll(async () =>
    (await page.evaluate(() => window.__folioTest!.edit.listObjects(2))).some((o) => o.text === "Side 1 tekst: æøå ÆØÅ"),
  ).toBe(true);

  // Ctrl+C + Ctrl+V igen på side 2 -> nu 2 kopier af den danske tekst på side 2
  await page.keyboard.press("Control+c");
  await page.keyboard.press("Control+v");
  await expect.poll(async () =>
    (await page.evaluate(() => window.__folioTest!.edit.listObjects(2))).filter((o) => o.text === "Side 1 tekst: æøå ÆØÅ").length,
  ).toBe(2);
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());

  const saveP = page.evaluate(() => window.__folioTest!.saveInPlace());
  await page.getByRole("button", { name: /^Overwrite$/i }).click();
  expect(await saveP).toBe(true);
  await page.evaluate(() => window.__folioTest!.edit.exit());

  await openDoc(l, file);
  expect((await page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
  expect((await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).some((o) => o.text?.includes("æøå"))).toBe(false);
  expect((await page.evaluate(() => window.__folioTest!.edit.listObjects(2))).filter((o) => o.text === "Side 1 tekst: æøå ÆØÅ")).toHaveLength(2);
});

test("v1.18 (5): Normal Ctrl+C/Ctrl+V inde i inline-tekstredigering (tekstfeltet) opsnappes ikke af objekt-clipboard", async () => {
  const dir = tmpDir();
  const file = await makeTwoPageFile(dir, "inline-clipboard.pdf");
  l = await launch(tmpDir("folio-profile-"));
  await openDoc(l, file);
  const page = l.page;

  await enterEdit(l);
  const p1Objs = await page.evaluate(() => window.__folioTest!.edit.listObjects(1));
  const txt = p1Objs.find((o) => o.type === "text" && o.text?.includes("æøå"))!;
  await page.evaluate(
    ([x, y]) => window.__folioTest!.edit.selectAt(1, x, y),
    [(txt.bounds[0] + txt.bounds[2]) / 2, (txt.bounds[1] + txt.bounds[3]) / 2] as const,
  );
  const beforeCount = p1Objs.length;

  // Åbn inline tekstredigering -> hele teksten er valgt i <input>
  expect(await page.evaluate(() => window.__folioTest!.edit.startInlineTextEdit())).toBe(true);
  const input = page.locator("textarea.bjpdf-edit-text-input");
  await expect(input).toBeVisible();
  await expect(input).toBeFocused();

  // Ctrl+C inde i <input>, gå til slutningen, skriv " + " og Ctrl+V -> tekst indsættes i input, intet ekstra PDF-objekt!
  await page.keyboard.press("Control+c");
  await page.keyboard.press("End");
  await page.keyboard.type(" + ");
  await page.keyboard.press("Control+v");
  await expect(input).toHaveValue("Side 1 tekst: æøå ÆØÅ + Side 1 tekst: æøå ÆØÅ");
  await page.keyboard.press("Control+Enter");
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());

  const afterObjs = await page.evaluate(() => window.__folioTest!.edit.listObjects(1));
  // v1.19: den lange linje ombrydes nu inden for siden (to linjer i stedet for én ud over kanten).
  expect(afterObjs.length).toBe(beforeCount + 1);
  expect(afterObjs.map((o) => o.text).join(" ")).toBe("Side 1 tekst: æøå ÆØÅ + Side 1 tekst: æøå ÆØÅ");
  for (const o of afterObjs) expect(o.bounds[2]).toBeLessThanOrEqual(420 - 36);
});
