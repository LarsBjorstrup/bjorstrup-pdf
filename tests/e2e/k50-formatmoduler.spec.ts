// K50: optional format modules (Word and plain text) through the real UI.
import { test, expect, type Page } from "playwright/test";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { FIX, launch, waitForDocument, waitForView, state, closeApp, tmpDir, inspectPdf, count, sha256File, testSignatureDataUrl, type Launched } from "./helpers";
import { findLibreOffice, FORMAT_FIX, installModules } from "../formatHelpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });
const hasLO = !!findLibreOffice();
const DA = "Rødgrød med fløde på Ærø.\r\nBlåbærgrød i Hørsholm.\r\n";

function setup(ids: string[]) {
  const dir = tmpDir("fmt-");
  const mods = installModules(path.join(dir, "mods"), ids);
  const docs = path.join(dir, "docs");
  mkdirSync(docs);
  const doc = (n: string, content?: string | Buffer): string => {
    const p = path.join(docs, n);
    if (content === undefined) copyFileSync(FORMAT_FIX(n), p); else writeFileSync(p, content);
    return p;
  };
  return { dir, mods, docs, doc, env: { BJPDF_TEST_MODULES_DIR: mods }, profile: path.join(dir, "profile") };
}

/** Replaces the native dialogs and records what the app asked for. */
async function stubDialogs(a: Launched, open: string | null, save: string | null = null) {
  await a.app.evaluate(({ dialog }, o) => {
    const g = globalThis as unknown as { seen: unknown[] };
    g.seen = [];
    dialog.showOpenDialog = (async (...args: unknown[]) => { g.seen.push(args.at(-1)); return { canceled: !o.open, filePaths: o.open ? [o.open] : [] }; }) as never;
    dialog.showSaveDialog = (async (...args: unknown[]) => { g.seen.push(args.at(-1)); return { canceled: !o.save, filePath: o.save ?? "" }; }) as never;
  }, { open, save });
}
const seen = (a: Launched) => a.app.evaluate(() => (globalThis as unknown as { seen: Array<{ defaultPath?: string; filters: Array<{ name: string; extensions: string[] }> }> }).seen);
const pageText = (p: Page) => p.locator(".page[data-page-number='1'] .textLayer");
const toast = (p: Page) => p.locator(".toast");

async function drop(p: Page, file: string) {
  const cdp = await p.context().newCDPSession(p);
  const data = { items: [], files: [file], dragOperationsMask: 1 };
  for (const type of ["dragEnter", "dragOver", "drop"] as const) await cdp.send("Input.dispatchDragEvent", { type, x: 400, y: 300, data });
  await cdp.detach();
}
async function menu(p: Page, name: string | RegExp) {
  await p.getByRole("button", { name: "More" }).click();
  await p.getByRole("menuitem", { name }).click();
}
async function shot(p: Page, n: string) {
  if (process.env.BJPDF_SHOTS) await p.screenshot({ path: path.join(process.env.BJPDF_SHOTS, n + ".png") });
}

test("without modules: PDF works as before and other formats explain what is missing", async () => {
  const s = setup([]);
  const docx = s.doc("rapport.docx");
  l = await launch(s.profile, [docx], s.env);
  await expect(toast(l.page)).toContainText("Microsoft Word module is not");
  await waitForView(l.page, "library");
  await shot(l.page, "missing");
  await stubDialogs(l, FIX("small.pdf"));
  await l.page.keyboard.press("Control+o");
  await waitForDocument(l.page, "small.pdf");
  expect((await seen(l))[0]!.filters).toEqual([{ name: "PDF documents", extensions: ["pdf"] }]);
  await l.page.getByRole("button", { name: "More" }).click();
  await expect(l.page.getByRole("menuitem", { name: /Text encoding/ })).toHaveCount(0);
  await l.page.keyboard.press("Escape");
  await drop(l.page, s.doc("a.txt", "hej"));
  await expect(toast(l.page).last()).toContainText("Plain text module is not");
  expect((await state(l.page)).name).toBe("small.pdf");
});

test("text: open from dialog, detect encoding, switch encoding, search and save as PDF", async () => {
  const s = setup(["text"]);
  const f = s.doc("noter.txt", Buffer.from(DA, "latin1"));
  const before = sha256File(f);
  const out = path.join(s.docs, "noter.pdf");
  l = await launch(s.profile, [], s.env);
  const p = l.page;
  await waitForView(p, "library");
  await stubDialogs(l, f, out);
  await p.getByRole("button", { name: /Open a PDF file/ }).click();
  await waitForDocument(p, "noter.pdf");
  expect((await seen(l))[0]!.filters[0]!.extensions).toEqual(["pdf", "txt"]);
  await expect(pageText(p)).toContainText("Rødgrød med fløde på Ærø.");
  expect((await state(p)).path).toBeNull();
  await expect(p.locator(".titlebar-doc")).toContainText("noter.txt");
  await shot(p, "text");

  await menu(p, "Text encoding and layout…");
  await expect(p.getByText("Detected: Western European (Windows-1252)")).toBeVisible();
  await shot(p, "encoding");
  await p.getByRole("combobox", { name: "Text encoding" }).selectOption("utf-8");
  await p.getByRole("button", { name: "Apply" }).click();
  await expect(pageText(p)).toContainText("med fl");
  await expect(pageText(p)).not.toContainText("Rødgrød");
  await menu(p, "Text encoding and layout…");
  await p.getByRole("combobox", { name: "Text encoding" }).selectOption("windows-1252");
  await p.getByRole("button", { name: "Apply" }).click();
  await expect(pageText(p)).toContainText("Rødgrød");

  await p.keyboard.press("Control+f");
  await p.getByLabel("Search in document").fill("Hørsholm");
  await p.keyboard.press("Enter");
  await expect.poll(async () => (await state(p)).search.total).toBe(1);
  await p.keyboard.press("Escape");

  await menu(p, "Document information");
  await expect(p.getByText("Not saved yet")).toBeVisible();
  await p.keyboard.press("Escape");

  await p.keyboard.press("Control+s");
  await expect.poll(async () => (await state(p)).path).toBe(out);
  expect((await seen(l)).at(-1)!.defaultPath).toBe(out);
  expect(readFileSync(out).subarray(0, 5).toString()).toBe("%PDF-");
  expect(sha256File(f)).toBe(before);
  expect(readdirSync(path.join(s.profile, "conversion"))).toEqual([]);
});

test("text: drop, second instance, recent files, long lines and errors", async () => {
  const s = setup(["text"]);
  const a = s.doc("u16.txt", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(DA, "utf16le")]));
  const b = s.doc("lang.txt", "Start " + "abcdefghij".repeat(5000) + "\n" + "linje\n".repeat(300));
  l = await launch(s.profile, [], s.env);
  const p = l.page;
  await waitForView(p, "library");
  await drop(p, a);
  await waitForDocument(p, "u16.pdf");
  await expect(pageText(p)).toContainText("Blåbærgrød");
  await l.app.evaluate(({ app }, f) => { app.emit("second-instance", {}, [process.execPath, f], process.cwd()); }, b);
  await waitForDocument(p, "lang.pdf");
  expect((await state(p)).pageCount).toBeGreaterThan(5);
  await drop(p, s.doc("tom.txt", ""));
  await expect(toast(p).last()).toContainText("This text file is empty.");
  expect((await state(p)).name).toBe("lang.pdf");
  await p.evaluate(() => window.__folioTest!.goToLibrary());
  await p.getByRole("button", { name: /^Open u16\.txt/ }).click();
  await waitForDocument(p, "u16.pdf");
});

test("word: convert, annotate, sign and save as PDF without touching the original", async () => {
  test.skip(!hasLO, "LibreOffice not found");
  const s = setup(["word", "text"]);
  const f = s.doc("rapport.docx");
  const before = sha256File(f);
  const out = path.join(s.docs, "rapport.pdf");
  l = await launch(s.profile, [f], s.env);
  const p = l.page;
  await waitForDocument(p, "rapport.pdf");
  expect((await state(p)).pageCount).toBe(3);
  await expect(pageText(p)).toContainText("Ærøskøbing");
  await shot(p, "word");
  expect(await p.evaluate(() => window.__folioTest!.addTestInk(0))).toBe(true);
  const img = await testSignatureDataUrl(p);
  await p.evaluate((d) => window.__folioTest!.startSignatureFromTestImage(d), img);
  await p.getByTestId("sig-approve").click();
  await expect.poll(() => p.evaluate(() => window.__folioTest!.getSignatureCount())).toBe(1);
  await stubDialogs(l, null, out);
  await p.keyboard.press("Control+Shift+s");
  await expect.poll(async () => (await state(p)).path).toBe(out);
  expect((await seen(l)).at(-1)!.defaultPath).toBe(out);
  const info = await inspectPdf(out);
  expect(count(info.annots, "Ink")).toBe(1);
  expect(count(info.annots, "Stamp")).toBe(1);
  expect(sha256File(f)).toBe(before);
  expect(readdirSync(s.docs).sort()).toEqual(["rapport.docx", "rapport.pdf"]);

  await drop(p, s.doc("rapport.doc"));
  await waitForDocument(p, "rapport.pdf");
  await expect.poll(async () => (await state(p)).path).toBeNull();
  await drop(p, s.doc("protected.docx"));
  await expect(toast(p).last()).toContainText("password-protected");
  await drop(p, s.doc("bad.docx", readFileSync(f).subarray(0, 4000)));
  await expect(toast(p).last()).toContainText("damaged");
});

test("progress is shown and Cancel stops the conversion", async () => {
  const s = setup([]);
  const m = path.join(s.mods, "slow");
  mkdirSync(m);
  writeFileSync(path.join(m, "module.json"), JSON.stringify({ apiVersion: 1, id: "slow", name: "Slow", version: "1", entry: "module.cjs", formats: [{ id: "s", label: "Slow", extensions: ["slow"] }] }));
  writeFileSync(path.join(m, "module.cjs"), `exports.convert=(r,h)=>h.run(process.execPath,["-e","setTimeout(()=>{},60000)"],{env:{ELECTRON_RUN_AS_NODE:"1"}});`);
  l = await launch(s.profile, [FIX("small.pdf")], s.env);
  const p = l.page;
  await waitForDocument(p, "small.pdf");
  await drop(p, s.doc("vent.slow", "x"));
  await expect(p.getByText("Converting vent.slow to PDF…")).toBeVisible();
  await shot(p, "progress");
  await p.getByRole("button", { name: "Cancel" }).click();
  await waitForDocument(p, "small.pdf");
  expect(existsSync(path.join(s.profile, "conversion")) ? readdirSync(path.join(s.profile, "conversion")) : []).toEqual([]);
});
