// Kriterie 2 (Lars): noter i en fil, gem, fortryd og gentag – virker gem-status, knapper og filen? (A2, A3)
import { test, expect, type Page } from "playwright/test";
import path from "node:path";
import { copyFileSync } from "node:fs";
import { FIX, launch, waitForDocument, state, closeApp, tmpDir, inspectPdf, count, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

/** Kroge, som ikke nødvendigvis står i de offentlige typer. */
type Extra = { saveInPlace(): Promise<boolean>; getEditorCount(): number };

interface EditState { dirty: boolean; canUndo: boolean; canRedo: boolean }

/** v1.05 (D7): Gem spørger før overskrivning; testen bekræfter i dialogen. */
const saveInPlace = async (page: Page): Promise<boolean> => {
  const [ok] = await Promise.all([
    page.evaluate(() => (window.__folioTest as unknown as Extra).saveInPlace()),
    page.getByTestId("overwrite-confirm").click(),
  ]);
  return ok;
};
const editorCount = (page: Page) => page.evaluate(() => (window.__folioTest as unknown as Extra).getEditorCount());

/** Gem-status og fortryd/gentag (asynkront beregnet) + værktøjslinjens knapper stemmer overens. */
async function expectEditState(page: Page, want: EditState, step: string): Promise<void> {
  await expect
    .poll(async () => {
      const s = await state(page);
      return { dirty: s.dirty, canUndo: s.canUndo, canRedo: s.canRedo };
    }, { message: step, timeout: 10_000 })
    .toEqual(want);
  // v1.17: i Læs-tilstand er .tool-pill skjult; hvis pillen er synlig, tjekkes Fortryd/Gentag-knapperne også.
  const pill = page.locator(".tool-pill");
  if (await pill.count()) {
    const undoButton = pill.getByRole("button", { name: /^(Fortryd|Undo)/ }).first();
    const redoButton = pill.getByRole("button", { name: /^(Gentag|Redo)/ }).first();
    if (want.canUndo) await expect(undoButton, `${step}: Fortryd-knap`).toBeEnabled();
    else await expect(undoButton, `${step}: Fortryd-knap`).toBeDisabled();
    if (want.canRedo) await expect(redoButton, `${step}: Gentag-knap`).toBeEnabled();
    else await expect(redoButton, `${step}: Gentag-knap`).toBeDisabled();
  }
}

async function annots(file: string): Promise<{ total: number; highlight: number; ink: number }> {
  const info = await inspectPdf(file);
  return { total: info.annots.length, highlight: count(info.annots, "Highlight"), ink: count(info.annots, "Ink") };
}

test("gem, fortryd og gentag: gem-status følger den gemte tilstand, filen følger det gemte", async () => {
  const dir = tmpDir();
  const file = path.join(dir, "noter.pdf");
  copyFileSync(FIX("small.pdf"), file);
  l = await launch(tmpDir(), [file]);
  const page = l.page;
  await waitForDocument(page, "noter.pdf");
  await expectEditState(page, { dirty: false, canUndo: false, canRedo: false }, "åbnet");

  expect(await page.evaluate(() => window.__folioTest!.addTestHighlight(0))).toBe(true);
  expect(await page.evaluate(() => window.__folioTest!.addTestInk(1))).toBe(true);
  await expectEditState(page, { dirty: true, canUndo: true, canRedo: false }, "to noter");

  expect(await saveInPlace(page)).toBe(true);
  await expectEditState(page, { dirty: false, canUndo: true, canRedo: false }, "gemt (1)");
  const first = await annots(file);
  console.log("GEM 1:", JSON.stringify(first));
  expect(first.highlight).toBe(1);
  expect(first.ink).toBe(1);

  // Fortryd: afviger fra det gemte. Gentag: tilbage til den gemte tilstand (A2).
  await page.evaluate(() => window.__folioTest!.undo());
  await expectEditState(page, { dirty: true, canUndo: true, canRedo: true }, "fortryd efter gem");
  expect(await editorCount(page)).toBe(1);
  await page.evaluate(() => window.__folioTest!.redo());
  await expectEditState(page, { dirty: false, canUndo: true, canRedo: false }, "gentag til gemt tilstand");
  expect(await editorCount(page)).toBe(2);

  // Fortryd igen og gem: filen mister tegningen.
  await page.evaluate(() => window.__folioTest!.undo());
  await expectEditState(page, { dirty: true, canUndo: true, canRedo: true }, "fortryd igen");
  expect(await saveInPlace(page)).toBe(true);
  await expectEditState(page, { dirty: false, canUndo: true, canRedo: true }, "gemt (2)");
  const second = await annots(file);
  console.log("GEM 2:", JSON.stringify(second));
  expect(second.total).toBe(first.total - 1);
  expect(second.ink).toBe(0);
  expect(second.highlight).toBe(1);

  // Gentag efter gem: afviger igen; gem giver begge noter i filen.
  await page.evaluate(() => window.__folioTest!.redo());
  await expectEditState(page, { dirty: true, canUndo: true, canRedo: false }, "gentag efter gem (2)");
  expect(await saveInPlace(page)).toBe(true);
  await expectEditState(page, { dirty: false, canUndo: true, canRedo: false }, "gemt (3)");
  const third = await annots(file);
  console.log("GEM 3:", JSON.stringify(third));
  expect(third.highlight).toBe(1);
  expect(third.ink).toBe(1);

  // Tastatur (A3): Ctrl+Z / Ctrl+Y med fokus i visningen gør det samme som krogene.
  await page.locator(".pdfViewer").click({ position: { x: 5, y: 5 } }).catch(() => undefined);
  await page.keyboard.press("Control+z");
  await expectEditState(page, { dirty: true, canUndo: true, canRedo: true }, "Ctrl+Z");
  expect(await editorCount(page)).toBe(1);
  await page.keyboard.press("Control+y");
  await expectEditState(page, { dirty: false, canUndo: true, canRedo: false }, "Ctrl+Y");
  expect(await editorCount(page)).toBe(2);
});

test("nyt dokument: tegning og fortryd giver den åbnede tilstand tilbage", async () => {
  l = await launch(tmpDir(), [FIX("small.pdf")]);
  const page = l.page;
  await waitForDocument(page, "small.pdf");
  await expectEditState(page, { dirty: false, canUndo: false, canRedo: false }, "åbnet");
  expect(await page.evaluate(() => window.__folioTest!.addTestInk(0))).toBe(true);
  await expectEditState(page, { dirty: true, canUndo: true, canRedo: false }, "tegning");
  await page.evaluate(() => window.__folioTest!.undo());
  await expectEditState(page, { dirty: false, canUndo: false, canRedo: true }, "fortrudt til åbnet tilstand");
  await page.evaluate(() => window.__folioTest!.redo());
  await expectEditState(page, { dirty: true, canUndo: true, canRedo: false }, "gentaget");
});
