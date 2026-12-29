// v1.27 (D17, L-356): annotering og underskrift på beskyttede, signerede og XFA-PDF'er gennem den rigtige brugerflade.
import { test, expect, type Page } from "playwright/test";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PDFDocument, PDFName, PDFString, StandardFonts } from "pdf-lib";
import { FIX, PASSWORD, launch, waitForDocument, waitForView, closeApp, tmpDir, inspectPdf, needsPassword, sha256File, count, type Launched } from "./helpers";
import { SIG, WIDGET, childSigned, sigPdf } from "../sigFixtures";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });
const OUT = process.env.BJPDF_SHOTS ?? "";

async function shot(page: Page, name: string): Promise<void> {
  if (!OUT) return;
  mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: path.join(OUT, name + ".png") });
}

interface Doc { page: Page; file: string; out: string; before: string }

async function open(src: string | Uint8Array, opts: { password?: string; target?: "original" } = {}): Promise<Doc> {
  const dir = tmpDir();
  const file = path.join(dir, "aftale.pdf");
  if (typeof src === "string") copyFileSync(FIX(src), file); else writeFileSync(file, src);
  const out = opts.target === "original" ? file : path.join(dir, "ny.pdf");
  l = await launch(tmpDir(), [file], { BJPDF_TEST_SAVE_PATH: out });
  const page = l.page;
  page.setDefaultTimeout(15_000);
  if (opts.password) {
    const dlg = page.getByRole("dialog", { name: "Password required" });
    await dlg.locator("input[type=password]").fill(opts.password);
    await dlg.getByRole("button", { name: "Open" }).click();
  }
  await waitForDocument(page, "aftale.pdf");
  const win = await l.app.browserWindow(page);
  await win.evaluate((bw) => { bw.setContentSize(1400, 950); });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1400);
  await expect(page.locator('.page[data-page-number="1"] canvas').first()).toBeVisible();
  await page.getByLabel("Zoom", { exact: true }).selectOption("page-fit");
  await page.waitForTimeout(700);
  return { page, file, out, before: sha256File(file) };
}

const tool = (page: Page, name: string) => page.locator(".tool-pill").getByRole("button", { name, exact: true });
const MOVE = "Vælg og flyt (underskrift og markeringer)";

async function enter(page: Page, notice: string): Promise<void> {
  await page.getByRole("button", { name: "Rediger", exact: true }).click();
  await expect(page.locator(".tool-pill")).toBeVisible();
  await expect(page.locator(".toast").filter({ hasText: notice })).toBeVisible();
  await expect(tool(page, "Vælg")).toHaveClass(/is-active/);
  for (const n of [MOVE, "Ny tekst", "Overstreg", "Tegn", "Underskrift"]) await expect(tool(page, n)).toBeEnabled();
  await expect(tool(page, "Nyt billede")).toHaveCount(0);
  await expect(tool(page, "Udskift billede")).toHaveCount(0);
  await page.locator(".toast").getByRole("button").first().click();
}

async function pick(page: Page, name: string): Promise<void> {
  await tool(page, name).click();
  await expect(tool(page, name)).toHaveClass(/is-active/);
  await expect(page.locator(".annotationEditorLayer").first()).toBeVisible();
  await page.waitForTimeout(400);
}

async function drag(page: Page, x1: number, y1: number, x2: number, y2: number): Promise<void> {
  await page.mouse.move(x1, y1);
  await page.mouse.down();
  await page.mouse.move(x2, y2, { steps: 12 });
  await page.mouse.up();
}

async function draw(page: Page): Promise<void> {
  await pick(page, "Tegn");
  const pg = (await page.locator(".page canvas").first().boundingBox())!;
  const y = pg.y + pg.height * 0.42;
  await drag(page, pg.x + pg.width * 0.2, y, pg.x + pg.width * 0.5, y + 10);
  await expect(page.locator(".save-state")).toBeVisible();
  await expect(page.locator(".stampEditor")).toHaveCount(1);
}

async function highlight(page: Page): Promise<void> {
  await pick(page, "Overstreg");
  const b = (await page.locator(".textLayer span").first().boundingBox())!;
  await drag(page, b.x + 2, b.y + b.height / 2, b.x + b.width - 2, b.y + b.height / 2);
  await expect(page.locator(".highlightEditor")).toHaveCount(1);
}

async function sign(page: Page): Promise<void> {
  const n = await page.locator(".stampEditor").count();
  await tool(page, "Underskrift").click();
  const p = (await page.getByTestId("sig-pad").boundingBox())!;
  await drag(page, p.x + 60, p.y + 120, p.x + 300, p.y + 50);
  await page.getByTestId("sig-use").click();
  await expect(page.getByTestId("sig-approve")).toBeVisible();
  await page.waitForTimeout(1000);
  await page.getByTestId("sig-approve").click();
  await expect(page.locator(".stampEditor")).toHaveCount(n + 1);
  await expect(tool(page, MOVE)).toHaveClass(/is-active/);
}

async function saveNew(d: Doc, expected: RegExp[], name?: string): Promise<void> {
  await d.page.keyboard.press("Control+s");
  const dlg = d.page.getByTestId("save-copy-dialog");
  await expect(dlg).toBeVisible();
  await expect(d.page.getByTestId("overwrite-dialog")).toHaveCount(0);
  for (const e of expected) await expect(dlg).toContainText(e);
  if (name) await shot(d.page, name);
  await d.page.getByTestId("save-copy-confirm").click();
  await expect.poll(() => existsSync(d.out), { timeout: 30_000 }).toBe(true);
  await expect(d.page.locator(".save-state")).toHaveCount(0, { timeout: 30_000 });
  expect(sha256File(d.file)).toBe(d.before);
  const a = readFileSync(d.file), b = readFileSync(d.out);
  expect(b.length).toBeGreaterThan(a.length);
  expect(b.subarray(0, a.length).equals(a)).toBe(true);
}

test("D17: adgangskodebeskyttet PDF kan annoteres og underskrives, og kopien er stadig beskyttet", async () => {
  const d = await open("v127/krypteret-aes256.pdf", { password: PASSWORD });
  await enter(d.page, "This PDF is password-protected.");
  await highlight(d.page);
  await draw(d.page);
  await sign(d.page);
  await shot(d.page, "d17-annoteret");
  await saveNew(d, [/still be password-protected with the same password/], "d17-gem-beskyttet");
  await expect(d.page.locator(".toast").filter({ hasText: "still password-protected with the same password" })).toBeVisible();
  expect(await needsPassword(d.out)).toBe(true);
  const { annots } = await inspectPdf(d.out, PASSWORD);
  expect(count(annots, "Highlight")).toBe(1);
  expect(count(annots, "Stamp")).toBe(2);

  // Kopien kan opdateres bagefter; originalen er stadig urørt.
  const first = sha256File(d.out);
  await pick(d.page, "Tegn");
  const pg = (await d.page.locator(".page canvas").first().boundingBox())!;
  await drag(d.page, pg.x + pg.width * 0.2, pg.y + pg.height * 0.3, pg.x + pg.width * 0.5, pg.y + pg.height * 0.3);
  await expect(d.page.locator(".stampEditor")).toHaveCount(3);
  await d.page.keyboard.press("Control+s");
  await d.page.getByTestId("overwrite-confirm").click();
  await expect.poll(() => sha256File(d.out), { timeout: 30_000 }).not.toBe(first);
  expect(count((await inspectPdf(d.out, PASSWORD)).annots, "Stamp")).toBe(3);
  expect(sha256File(d.file)).toBe(d.before);
});

test("D17: digitalt signeret PDF kan annoteres, og brugeren får besked om signaturen", async () => {
  const d = await open("korpus/04-signeret.pdf");
  await enter(d.page, "This PDF is digitally signed.");
  await draw(d.page);
  await sign(d.page);
  await saveNew(d, [/digital signature is not carried over as valid/], "d17-gem-signeret");
  await expect(d.page.locator(".toast").filter({ hasText: "digital signature is not valid" })).toBeVisible();
  expect(count((await inspectPdf(d.out)).annots, "Stamp")).toBe(2);
});

test("D17: signatur på et underfelt og både krypteret og signeret fil", async () => {
  const d = await open(childSigned());
  await enter(d.page, "This PDF is digitally signed.");
  await sign(d.page);
  await saveNew(d, [/digital signature/]);
  await closeApp(l);
  const e = await open("v127/krypteret-signeret.pdf", { password: PASSWORD });
  await enter(e.page, "This PDF is digitally signed. This PDF is password-protected.");
  await draw(e.page);
  await saveNew(e, [/digital signature/, /still be password-protected/]);
  expect(await needsPassword(e.out)).toBe(true);
});

test("D17: fil med begrænsede rettigheder kan annoteres og underskrives", async () => {
  const d = await open("v127/krypteret-begraenset.pdf");
  await enter(d.page, "permissions do not allow editing");
  await highlight(d.page);
  await draw(d.page);
  await sign(d.page);
  await saveNew(d, [/keep the same protection and permissions/, /do not allow annotations/], "d17-gem-begraenset");
  expect(readFileSync(d.out, "latin1")).toMatch(/\/Encrypt/);
  const { annots } = await inspectPdf(d.out);
  expect(count(annots, "Highlight")).toBe(1);
  expect(count(annots, "Stamp")).toBe(2);
});

for (const withData of [false, true]) test("D17: XFA-formular kan annoteres og underskrives (" + (withData ? "med" : "uden") + " datasets)", async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([595, 842]).drawText("Formularens faste side", { x: 80, y: 700, size: 22, font });
  const xfa = doc.context.register(doc.context.stream("<xdp:xdp xmlns:xdp='http://ns.adobe.com/xdp/'></xdp:xdp>"));
  const data = doc.context.register(doc.context.stream("<xfa:datasets xmlns:xfa='http://www.xfa.org/schema/xfa-data/1.0/'><xfa:data/></xfa:datasets>"));
  doc.catalog.set(PDFName.of("AcroForm"), doc.context.obj({ Fields: [], XFA: withData ? [PDFString.of("template"), xfa, PDFString.of("datasets"), data] : [PDFString.of("template"), xfa] }));
  const d = await open(await doc.save());
  await enter(d.page, "This PDF is an XFA form.");
  await draw(d.page);
  await sign(d.page);
  await saveNew(d, [/XFA form/]);
  expect(count((await inspectPdf(d.out)).annots, "Stamp")).toBe(2);
});

test("D17: tekst, fortryd, gentag, flyt og slet virker, og historikken overlever Læs/Rediger", async () => {
  const d = await open("v127/krypteret-rc4.pdf", { password: PASSWORD });
  const { page } = d;
  await enter(page, "This PDF is password-protected.");
  await draw(page);
  await tool(page, "Fortryd").click();
  await expect(page.locator(".stampEditor")).toHaveCount(0);
  await tool(page, "Gentag").click();
  await expect(page.locator(".stampEditor")).toHaveCount(1);

  await page.getByRole("button", { name: "Læs", exact: true }).click();
  await expect(page.locator(".tool-pill")).toHaveCount(0);
  await enter(page, "This PDF is password-protected.");
  await expect(tool(page, "Fortryd")).toBeEnabled();

  // Et klik på stregen i «Vælg» skifter til «Vælg og flyt».
  const s = (await page.locator(".stampEditor").first().boundingBox())!;
  await page.mouse.click(s.x + s.width / 2, s.y + s.height / 2);
  await expect(tool(page, MOVE)).toHaveClass(/is-active/);
  await expect(tool(page, "Slet")).toBeEnabled();
  await tool(page, "Slet").click();
  await expect(page.locator(".stampEditor")).toHaveCount(0);

  await pick(page, "Ny tekst");
  const pg = (await page.locator(".page canvas").first().boundingBox())!;
  await page.mouse.click(pg.x + pg.width * 0.3, pg.y + pg.height * 0.5);
  await expect(page.locator(".freeTextEditor .internal")).toBeFocused();
  await page.keyboard.type("29.12.2026");
  await tool(page, "Vælg").click();
  await expect(tool(page, "Vælg")).toHaveClass(/is-active/);
  await shot(page, "d17-tekst");
  await saveNew(d, [/still be password-protected/]);
  const { annots } = await inspectPdf(d.out, PASSWORD);
  expect(count(annots, "FreeText")).toBe(1);
  expect(count(annots, "Stamp")).toBe(0);
});

test("D17: originalen kan ikke vælges som mål", async () => {
  const d = await open("korpus/04-signeret.pdf", { target: "original" });
  await enter(d.page, "This PDF is digitally signed.");
  await draw(d.page);
  for (const key of ["Control+s", "Control+Shift+s", "Control+e"]) {
    await d.page.keyboard.press(key);
    await d.page.getByTestId("save-copy-confirm").click();
    const err = d.page.locator(".toast").filter({ hasText: "can't be replaced" });
    await expect(err).toBeVisible();
    await err.getByRole("button").click();
    await expect(d.page.locator(".save-state")).toBeVisible();
    expect(sha256File(d.file)).toBe(d.before);
  }
});

test("D17: Gem i lukkedialogen gemmer en ny fil; Annullér bevarer ændringerne", async () => {
  const d = await open("korpus/04-signeret.pdf");
  await enter(d.page, "This PDF is digitally signed.");
  await draw(d.page);
  await d.page.getByRole("button", { name: "Library", exact: true }).click();
  await d.page.getByTestId("unsaved-save").click();
  await d.page.getByTestId("save-copy-cancel").click();
  await d.page.getByTestId("unsaved-save").click();
  await d.page.getByTestId("save-copy-confirm").click();
  await waitForView(d.page, "library");
  expect(sha256File(d.file)).toBe(d.before);
  expect(count((await inspectPdf(d.out)).annots, "Stamp")).toBe(1);
});

test("D17: udfyldt formularfelt i en signeret PDF gemmes også som ny fil fra Læs", async () => {
  const d = await open(sigPdf({ fields: "6 0 R 8 0 R", annots: "6 0 R 8 0 R", form: "/DA (/Helv 0 Tf 0 g)", objs: {
    6: `<< /FT /Sig /T (S1) /V 7 0 R${WIDGET}>>`, 7: SIG,
    8: "<< /FT /Tx /T (Navn) /Type /Annot /Subtype /Widget /Rect [72 450 300 480] /F 4 /P 3 0 R /DA (/Helv 12 Tf 0 g) >>",
  } }));
  await d.page.locator(".annotationLayer input").fill("Lars");
  await saveNew(d, [/digital signature/]);
});

test("D17: en almindelig PDF har stadig alle værktøjer og kan overskrives", async () => {
  const d = await open("small.pdf");
  await d.page.getByRole("button", { name: "Rediger", exact: true }).click();
  await expect(tool(d.page, "Nyt billede")).toBeVisible();
  await d.page.waitForTimeout(800);
  await draw(d.page);
  await d.page.keyboard.press("Control+s");
  await d.page.getByTestId("overwrite-confirm").click();
  await expect.poll(() => sha256File(d.file), { timeout: 30_000 }).not.toBe(d.before);
  expect(existsSync(d.out)).toBe(false);
});
