// K51: D31 – seneste filer husker tegnsæt og layout for konverterede filer.
import { test, expect, type Page } from "playwright/test";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { launch, waitForDocument, waitForView, closeApp, tmpDir, sha256File, state, type Launched } from "./helpers";
import { installModules } from "../formatHelpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });
const DA = "Rødgrød med fløde på Ærø.\r\nBlåbærgrød i Hørsholm.\r\n";

function setup() {
  const dir = tmpDir("d31-");
  const mods = installModules(path.join(dir, "mods"), ["text"]);
  const docs = path.join(dir, "docs");
  mkdirSync(docs);
  const f = path.join(docs, "noter.txt");
  writeFileSync(f, Buffer.from(DA, "latin1"));
  return { docs, f, env: { BJPDF_TEST_MODULES_DIR: mods }, profile: path.join(dir, "profile") };
}
const pageText = (p: Page) => p.locator(".page[data-page-number='1'] .textLayer");
async function openOptions(p: Page) {
  await p.getByRole("button", { name: "More" }).click();
  await p.getByRole("menuitem", { name: "Text encoding and layout…" }).click();
  return p.getByRole("dialog");
}
async function options(p: Page) {
  const d = await openOptions(p);
  const v = {
    encoding: await d.getByRole("combobox", { name: "Text encoding" }).inputValue(),
    font: await d.getByRole("combobox", { name: "Font" }).inputValue(),
    orientation: await d.getByRole("combobox", { name: "Page orientation" }).inputValue(),
  };
  await d.getByRole("button", { name: "Cancel" }).click();
  return v;
}
async function library(p: Page) {
  await p.evaluate(() => window.__folioTest!.goToLibrary());
  await waitForView(p, "library");
}
async function recent(p: Page) {
  await p.getByRole("button", { name: /^Open noter\.txt/ }).click();
  await waitForDocument(p, "noter.pdf");
}
async function stored(p: Page) {
  return p.evaluate(() => new Promise<unknown>((resolve, reject) => {
    const r = indexedDB.open("folio");
    r.onsuccess = () => {
      const d = r.result;
      const q = d.transaction("recent").objectStore("recent").getAll();
      q.onsuccess = () => { resolve(q.result.map((x: { name: string; conversion?: unknown }) => ({ name: x.name, conversion: x.conversion }))); d.close(); };
      q.onerror = () => reject(q.error);
    };
    r.onerror = () => reject(r.error);
  }));
}
async function initial(s: ReturnType<typeof setup>) {
  l = await launch(s.profile, [s.f], s.env);
  await waitForDocument(l.page, "noter.pdf");
  await expect.poll(() => stored(l!.page)).toEqual([{ name: "noter.txt", conversion: { encoding: "auto", font: "mono", orientation: "portrait" } }]);
  await l.page.waitForTimeout(1200);
}
async function expectText(p: Page, chosen: { encoding: string }) {
  if (chosen.encoding === "utf-8") await expect(pageText(p)).not.toContainText("Rødgrød");
  else await expect(pageText(p)).toContainText("Rødgrød");
}

for (const wait of [0, 1500]) {
  test(`D31: recent files remember encoding and layout (${wait ? "after waiting" : "immediately"} and after restart)`, async () => {
    const s = setup();
    const before = sha256File(s.f);
    await initial(s);
    let p = l!.page;
    const d = await openOptions(p);
    const encoding = wait ? "windows-1252" : "utf-8";
    await d.getByRole("combobox", { name: "Text encoding" }).selectOption(encoding);
    await d.getByRole("combobox", { name: "Font" }).selectOption("sans");
    await d.getByRole("combobox", { name: "Page orientation" }).selectOption("landscape");
    await d.getByRole("button", { name: "Apply" }).click();
    const chosen = { encoding, font: "sans", orientation: "landscape" };
    await expect(async () => {
      const b = await p.locator(".page[data-page-number='1']").boundingBox();
      expect(b && b.width > b.height).toBe(true);
    }).toPass();
    await waitForDocument(p, "noter.pdf");
    if (wait) await p.waitForTimeout(wait);

    await library(p);
    await recent(p);
    expect(await stored(p)).toEqual([{ name: "noter.txt", conversion: chosen }]);
    expect(await options(p)).toEqual(chosen);
    await expectText(p, chosen);

    await closeApp(l);
    l = await launch(s.profile, [], s.env);
    p = l.page;
    await waitForView(p, "library");
    await recent(p);
    expect(await options(p)).toEqual(chosen);
    const box = await p.locator(".page[data-page-number='1']").boundingBox();
    expect(box && box.width > box.height).toBe(true);
    await expectText(p, chosen);

    // Changing back to the defaults is remembered too.
    const d2 = await openOptions(p);
    await d2.getByRole("combobox", { name: "Text encoding" }).selectOption("auto");
    await d2.getByRole("combobox", { name: "Font" }).selectOption("mono");
    await d2.getByRole("combobox", { name: "Page orientation" }).selectOption("portrait");
    await d2.getByRole("button", { name: "Apply" }).click();
    await expect(pageText(p)).toContainText("Rødgrød");
    await expect.poll(async () => {
      const b = await p.locator(".page[data-page-number='1']").boundingBox();
      return !!b && b.height > b.width;
    }).toBe(true);
    expect((await state(p)).name).toBe("noter.pdf");
    await library(p);
    await recent(p);
    expect(await options(p)).toEqual({ encoding: "auto", font: "mono", orientation: "portrait" });

    expect(sha256File(s.f)).toBe(before);
    expect(readdirSync(s.docs)).toEqual(["noter.txt"]);
  });
}
