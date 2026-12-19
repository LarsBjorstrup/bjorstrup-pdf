// v1.16 K26: regressionstest for defekt A6 (RED-055 / RED-056) – Fortryd- og Gendan-knapperne i den svævende værktøjspille virker i rette-tilstand.
import { test, expect } from "playwright/test";
import { copyFileSync } from "node:fs";
import path from "node:path";
import { FIX, closeApp, launch, tmpDir, waitForDocument, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => {
  await closeApp(l);
  l = null;
});

function copyFixture(name: string, dir: string): string {
  const dest = path.join(dir, path.basename(name));
  copyFileSync(FIX(name), dest);
  return dest;
}

async function openDoc(app: Launched, file: string): Promise<void> {
  expect(await app.page.evaluate((p) => window.__folioTest!.openPath(p), file)).toBe(true);
  await waitForDocument(app.page, path.basename(file));
}

test("A6 (RED-055 / RED-056): Fortryd- og Gendan-knapperne i værktøjspillen virker for tekstredigering i rette-tilstand", async () => {
  const dir = tmpDir();
  const file = copyFixture("korpus/01-almindelig-tekst.pdf", dir);
  l = await launch(tmpDir("folio-profile-"));
  await openDoc(l, file);
  const page = l.page;

  expect((await page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);

  const undoBtn = page.locator(".tool-pill").getByRole("button", { name: /^(Fortryd|Undo)/ });
  const redoBtn = page.locator(".tool-pill").getByRole("button", { name: /^(Gentag|Redo)/ });

  // Begge knapper starter deaktiveret, når historikken er tom
  await expect(undoBtn).toBeDisabled();
  await expect(redoBtn).toBeDisabled();

  // Ret en tekstlinje -> Undo bliver aktiv, Redo forbliver deaktiveret
  const objs = await page.evaluate(() => window.__folioTest!.edit.listObjects(1));
  const line = objs.find((o) => o.type === "text" && o.text?.includes("Rediger mig"))!;
  const origText = line.text!;
  const [x0, y0, x1, y1] = line.bounds;
  expect(await page.evaluate(({ x, y }) => window.__folioTest!.edit.selectAt(1, x, y), { x: (x0 + x1) / 2, y: (y0 + y1) / 2 })).toBe(line.id);
  expect(await page.evaluate(() => window.__folioTest!.edit.editTextSelected("A6 rettet tekst"))).toBe(true);
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());

  await expect(undoBtn).toBeEnabled();
  await expect(redoBtn).toBeDisabled();

  // Klik på Undo-knappen -> original tekst gendannes, Undo deaktiveres, Redo aktiveres
  await undoBtn.click();
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  let cur = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.id === line.id);
  expect(cur?.text).toBe(origText);
  await expect(undoBtn).toBeDisabled();
  await expect(redoBtn).toBeEnabled();

  // Klik på Redo-knappen -> rettet tekst genanvendes, Undo aktiveres, Redo deaktiveres
  await redoBtn.click();
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  cur = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.id === line.id);
  expect(cur?.text).toBe("A6 rettet tekst");
  await expect(undoBtn).toBeEnabled();
  await expect(redoBtn).toBeDisabled();
});

test("A6 (RED-055 / RED-056): Fortryd- og Gendan-knapperne i værktøjspillen virker for billedflyt i rette-tilstand", async () => {
  const dir = tmpDir();
  const file = copyFixture("korpus/06-billeder-figurer.pdf", dir);
  l = await launch(tmpDir("folio-profile-"));
  await openDoc(l, file);
  const page = l.page;

  expect((await page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
  const undoBtn = page.locator(".tool-pill").getByRole("button", { name: /^(Fortryd|Undo)/ });
  const redoBtn = page.locator(".tool-pill").getByRole("button", { name: /^(Gentag|Redo)/ });
  await expect(undoBtn).toBeDisabled();
  await expect(redoBtn).toBeDisabled();

  const img = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.type === "image")!;
  const origX = img.bounds[0];
  const [x0, y0, x1, y1] = img.bounds;
  expect(await page.evaluate(({ x, y }) => window.__folioTest!.edit.selectAt(1, x, y), { x: (x0 + x1) / 2, y: (y0 + y1) / 2 })).toBe(img.id);
  await page.evaluate(() => window.__folioTest!.edit.moveSelected(30, -10));
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());

  await expect(undoBtn).toBeEnabled();
  await undoBtn.click();
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  let cur = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.id === img.id)!;
  expect(cur.bounds[0]).toBeCloseTo(origX, 0);

  await expect(redoBtn).toBeEnabled();
  await redoBtn.click();
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  cur = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.id === img.id)!;
  expect(cur.bounds[0]).toBeCloseTo(origX + 30, 0);
});
