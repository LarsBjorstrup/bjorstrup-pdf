// v1.20 K31: Esters fund D1–D6 i den rigtige app.
import { test, expect } from "playwright/test";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { closeApp, launch, tmpDir, waitForDocument, type Launched } from "./helpers";

const fixture = (n: string): string => path.join(path.dirname(fileURLToPath(import.meta.url)), "../fixtures/v119", n);
const ESTER = "Beløb 12.500 kr. pr. 1. januar 2011 og 10 procent";

let l: Launched | null = null;
test.afterEach(async () => {
  await closeApp(l);
  l = null;
});

async function open(file: string): Promise<void> {
  l = await launch(tmpDir("folio-profile-"));
  expect(await l.page.evaluate((p) => window.__folioTest!.openPath(p), file)).toBe(true);
  await waitForDocument(l.page, path.basename(file));
  expect((await l.page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
}
async function helvetica(y: number, lines: string[], pages = 1): Promise<string> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText("Overskrift", { x: 72, y: 780, size: 11, font });
  lines.forEach((t, i) => page.drawText(t, { x: 72, y: y - i * 14, size: 11, font }));
  for (let i = 1; i < pages; i++) doc.addPage([595, 842]).drawText("Næste side", { x: 72, y: 780, size: 11, font });
  const file = path.join(tmpDir(), "v120.pdf");
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  return file;
}
const objects = async () => {
  await l!.page.evaluate(() => window.__folioTest!.edit.waitIdle());
  const list = await l!.page.evaluate(() => window.__folioTest!.edit.listObjects(1));
  return (list as ((typeof list)[number] & { matrix: number[] })[]).filter((o) => o.type === "text");
};
const area = () => l!.page.locator("textarea.bjpdf-edit-text-area");
const dirty = () => l!.page.evaluate(() => window.__folioTest!.getState().dirty);
const canUndo = () => l!.page.evaluate(() => window.__folioTest!.getState().canUndo);
async function openAt(start: string) {
  const o = (await objects()).find((x) => x.text!.startsWith(start))!;
  const [x0, y0, x1, y1] = o.bounds;
  await l!.page.evaluate(({ x, y }) => window.__folioTest!.edit.selectAt(1, x, y), { x: x0 + (x1 - x0) / 4, y: (y0 + y1) / 2 });
  await l!.page.keyboard.press("Enter");
  await expect(area()).toBeFocused();
  return area();
}
async function save(): Promise<void> {
  await l!.page.keyboard.press("Control+s");
  await l!.page.getByRole("button", { name: /^Overwrite$/i }).click();
  await expect.poll(dirty, { timeout: 30_000 }).toBe(false);
}
const pdftext = (file: string): string => execFileSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8" });

test("D1: Helvetica – feltet, Ctrl+C og den gemte PDF har ingen falske mellemrum i tal", async () => {
  const file = await helvetica(700, [ESTER]);
  await open(file);
  const field = await openAt("Beløb");
  expect(await field.inputValue()).toBe(ESTER);
  await l!.page.keyboard.press("Control+a");
  await l!.page.keyboard.press("Control+c");
  expect(await l!.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(ESTER);
  await l!.page.keyboard.press("Control+End");
  await l!.page.keyboard.type(" i alt.");
  await l!.page.keyboard.press("Control+Enter");
  await objects();
  await save();
  expect(pdftext(file).replace(/\s+/g, " ")).toContain(ESTER + " i alt.");
  expect(await (await openAt("Beløb")).inputValue()).toBe(ESTER + " i alt.");
});

test("D1 + D2: LibreOffice 08 – afsnittet omskrives ensartet i Helvetica uden falske mellemrum", async () => {
  const file = path.join(tmpDir(), "libre.pdf");
  copyFileSync(fixture("libreoffice.pdf"), file);
  await open(file);
  const field = await openAt("Projektet");
  const before = await field.inputValue();
  const want = before.replace("rykke", "rykke (" + ESTER + ", QXZ 789 Æ Ø)");
  await field.fill(want);
  await l!.page.keyboard.press("Control+Enter");
  const list = await objects();
  const top = list.find((o) => o.text!.startsWith("Projektet"))!;
  const next = list.find((o) => o.text!.startsWith("Andet afsnit"))!;
  // (LibreOffices løse mellemrumsobjekter har intet blæk og bliver stående.)
  const block = list.filter((o) => o.text!.trim() !== "" && o.matrix[5] <= top.matrix[5] + 0.1 && o.matrix[5] > next.matrix[5] + 1);
  expect(block.map((o) => o.fontName!).filter((n) => !n.startsWith("Helvetica"))).toEqual([]);
  const bases = [...new Set(block.map((o) => Math.round(o.matrix[5] * 100) / 100))].sort((a, b) => b - a);
  const gaps = bases.slice(1).map((y, i) => bases[i]! - y);
  expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(0.1);
  expect(await (await openAt("Projektet")).inputValue()).toBe(want);
});

test("D3: dobbeltklik åbner tekstfeltet på Chromes PDF med ét objekt pr. tegn", async () => {
  const file = path.join(tmpDir(), "chrome.pdf");
  copyFileSync(fixture("chrome-spalter.pdf"), file);
  const size = (await PDFDocument.load(readFileSync(file))).getPage(0).getSize();
  await open(file);
  const list = await objects();
  const letters = list.filter((o) => /^[a-zæøå]\s*$/.test(o.text!));
  const pick = [...letters.filter((o) => o.bounds[2] < 280).slice(20, 23), ...letters.filter((o) => o.bounds[0] > 300).slice(20, 23)];
  expect(pick.length).toBe(6);
  for (const [i, o] of pick.entries()) {
    const r = await l!.page.locator('.page[data-page-number="1"] canvas').first().boundingBox();
    const x = r!.x + (((o.bounds[0] + o.bounds[2]) / 2) / size.width) * r!.width;
    const y = r!.y + ((size.height - (o.bounds[1] + o.bounds[3]) / 2) / size.height) * r!.height;
    await l!.page.mouse.dblclick(x, y, { delay: i % 2 ? 120 : 0 });
    await expect(area()).toBeVisible();
    await l!.page.keyboard.press("Escape");
    await expect(area()).toHaveCount(0);
    await l!.page.keyboard.press("Escape");
    await l!.page.waitForTimeout(700); // næste dobbeltklik må ikke tælle med i det forrige
  }
  expect(await dirty()).toBe(false);
});

test("D4 + D6: afvist rettelse ved bundmargenen ændrer hverken dirty eller fortryd", async () => {
  await open(await helvetica(150, ["Dette afsnit står nederst på siden og har kun lidt plads", "tilbage under sig."]));
  const field = await openAt("Dette");
  expect(await dirty()).toBe(false);
  const text = await field.inputValue();
  // Topmargen ca. 54 pt: 7 nye linjer ville ende ca. 40 pt fra kanten – tilladt i v1.19, afvist nu.
  await field.fill(text + "\nx".repeat(7));
  await l!.page.keyboard.press("Control+Enter");
  await expect(l!.page.getByText("ud over bundmargenen")).toBeVisible();
  await expect(area()).toBeVisible();
  expect(await dirty()).toBe(false);
  expect(await canUndo()).toBe(false);
  await l!.page.keyboard.press("Escape");
  expect(await dirty()).toBe(false);
  // En gyldig rettelse markerer stadig dokumentet; en afvist bagefter rydder ikke markeringen.
  await (await openAt("Dette")).fill(text + " Kort.");
  await l!.page.keyboard.press("Control+Enter");
  await objects();
  expect(await dirty()).toBe(true);
  await (await openAt("Dette")).fill(text + "\nx".repeat(30));
  await l!.page.keyboard.press("Control+Enter");
  await expect(area()).toBeVisible();
  expect(await dirty()).toBe(true);
});

test("D5: PageDown og PageUp i tekstfeltet ruller ikke dokumentet", async () => {
  await open(await helvetica(700, ["Et afsnit på side et."], 3));
  const field = await openAt("Et afsnit");
  const where = () => l!.page.evaluate(() => [document.querySelector('.page[data-page-number="1"]')!.getBoundingClientRect().top, window.__folioTest!.getState().page]);
  const start = await where();
  for (const key of ["PageDown", "PageDown", "PageUp", "Shift+PageDown"]) {
    await l!.page.keyboard.press(key);
    await l!.page.waitForTimeout(400);
    expect(await where()).toEqual(start);
    await expect(field).toBeFocused();
  }
  await l!.page.keyboard.press("PageUp");
  expect(await field.evaluate((e) => (e as HTMLTextAreaElement).selectionStart)).toBe(0);
});

test("D6: en afvist tekst går ikke tabt ved lukning, selv om dokumentet er uændret", async () => {
  await open(await helvetica(150, ["Dette afsnit står nederst på siden og har kun lidt plads", "tilbage under sig."]));
  const field = await openAt("Dette");
  const long = (await field.inputValue()) + "\nx".repeat(30);
  await field.fill(long);
  await l!.page.keyboard.press("Control+Enter");
  await expect(l!.page.getByText("ud over bundmargenen")).toBeVisible();
  expect(await dirty()).toBe(false);
  await l!.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  const dialog = l!.page.locator('[aria-modal="true"]');
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: /cancel/i }).click();
  await expect(area()).toHaveValue(long);
  await l!.page.keyboard.press("Escape");
});
