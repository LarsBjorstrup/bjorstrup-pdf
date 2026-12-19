// v1.17 K27: Læs/Rediger-skifter, ren læsetilstand, én aktiv mørk værktøjslinje uden dubletter, Ny tekst (æøå ÆØÅ), Nyt billede og sømløst skift til Overstreg/Tegn.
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

test("v1.17: Læs-tilstand skjuler .tool-pill; Rediger viser én aktiv værktøjslinje uden dobbelt statusbjælke", async () => {
  const dir = tmpDir();
  const file = copyFixture("korpus/01-almindelig-tekst.pdf", dir);
  l = await launch(tmpDir("folio-profile-"));
  await openDoc(l, file);
  const page = l.page;

  // 1. Læs-tilstand: .tool-pill er skjult, Læs er aktiv og Rediger er inaktiv
  const readBtn = page.locator(".mode-switch").getByRole("button", { name: "Læs" });
  const editBtn = page.locator(".mode-switch").getByRole("button", { name: "Rediger" });
  await expect(readBtn).toHaveAttribute("aria-pressed", "true");
  await expect(editBtn).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".tool-pill")).toHaveCount(0);
  await expect(page.locator(".bjpdf-edit-status")).toHaveCount(0);

  // 2. Skift til Rediger via knappen i topbjælken
  await editBtn.click();
  await expect(editBtn).toHaveAttribute("aria-pressed", "true");
  await expect(readBtn).toHaveAttribute("aria-pressed", "false");

  const pill = page.locator(".tool-pill");
  await expect(pill).toBeVisible();
  // Ingen dobbelt .bjpdf-edit-status bjælke med duplikerede knapper
  await expect(page.locator(".bjpdf-edit-status")).toHaveCount(0);

  // Alle hovedværktøjer i .tool-pill er aktive (ikke disabled)
  for (const name of ["Vælg", "Ny tekst", "Nyt billede", "Overstreg", "Tegn", "Underskrift"]) {
    await expect(pill.getByRole("button", { name, exact: true })).toBeEnabled();
  }

  // 6. Skift til Overstreg og Tegn inde i Rediger, og tilbage til Vælg uden fejl
  await pill.getByRole("button", { name: "Overstreg", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__folioTest!.edit.state().paused)).toBe(true);
  await pill.getByRole("button", { name: "Tegn", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__folioTest!.edit.state().paused)).toBe(true);
  await pill.getByRole("button", { name: "Vælg", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__folioTest!.edit.state().paused)).toBe(false);

  // Tilbage til Læs -> .tool-pill skjules igen
  await readBtn.click();
  await expect(readBtn).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".tool-pill")).toHaveCount(0);
});

test("v1.17: Ny tekst (æøå ÆØÅ) indsættes som rigtigt PDF-tekstobjekt, kan flyttes, fortrydes/gentages og gemmes permanent", async () => {
  const dir = tmpDir();
  const file = copyFixture("korpus/01-almindelig-tekst.pdf", dir);
  l = await launch(tmpDir("folio-profile-"));
  await openDoc(l, file);
  const page = l.page;

  await page.locator(".mode-switch").getByRole("button", { name: "Rediger" }).click();
  const pill = page.locator(".tool-pill");
  await expect(pill).toBeVisible();

  // Indsæt ny tekst med æøå ÆØÅ
  const newText = "Ny dansk tekst: æøå ÆØÅ";
  const createdId = await page.evaluate((txt) => window.__folioTest!.edit.addText(1, 90, 520, txt, 18, [31, 29, 26, 255]), newText);
  expect(createdId).toBeTruthy();
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());

  // Flyt det nye tekstobjekt
  const beforeMove = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.id === createdId)!;
  expect(beforeMove.text).toBe(newText);
  await page.evaluate(() => window.__folioTest!.edit.moveSelected(40, -20));
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  const afterMove = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.id === createdId)!;
  expect(afterMove.bounds[0]).toBeCloseTo(beforeMove.bounds[0] + 40, 0);

  // Fortryd flyt + fortryd indsættelse -> tekst væk; Gentag -> tekst tilbage!
  const undoBtn = pill.getByRole("button", { name: /^Fortryd/ });
  const redoBtn = pill.getByRole("button", { name: /^Gentag/ });
  await undoBtn.click(); // fortryd flyt
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  await undoBtn.click(); // fortryd indsættelse
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  expect((await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.id === createdId)).toBeUndefined();

  await redoBtn.click(); // gentag indsættelse
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  await redoBtn.click(); // gentag flyt
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  expect((await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.id === createdId)?.text).toBe(newText);

  // Gem og genåbn -> den nye tekst er et ægte PDF-tekstobjekt i filen
  const saveP = page.evaluate(() => window.__folioTest!.saveInPlace());
  await page.getByRole("button", { name: /^Overwrite$/i }).click();
  expect(await saveP).toBe(true);
  await page.evaluate(() => window.__folioTest!.edit.exit());

  await openDoc(l, file);
  expect((await page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
  const reloaded = await page.evaluate(() => window.__folioTest!.edit.listObjects(1));
  expect(reloaded.some((o) => o.type === "text" && o.text === newText)).toBe(true);
});

test("v1.17: Nyt billede indsættes som rigtigt PDF-billedeobjekt, kan skaleres/flyttes, fortrydes/gentages og gemmes permanent", async () => {
  const dir = tmpDir();
  const file = copyFixture("korpus/01-almindelig-tekst.pdf", dir);
  l = await launch(tmpDir("folio-profile-"));
  await openDoc(l, file);
  const page = l.page;

  await page.locator(".mode-switch").getByRole("button", { name: "Rediger" }).click();
  const pill = page.locator(".tool-pill");
  await expect(pill).toBeVisible();

  // Lav et 24×16 RGBA-billede (skovgrønt) og indsæt det
  const w = 24;
  const h = 16;
  const rgba: number[] = [];
  for (let i = 0; i < w * h; i++) rgba.push(45, 90, 67, 255);
  const imgId = await page.evaluate(({ w, h, rgba }) => window.__folioTest!.edit.addImage(1, w, h, rgba), { w, h, rgba });
  expect(imgId).toBeTruthy();
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());

  // Kontekstknappen "Udskift billede" vises når et billede er markeret
  await expect(pill.getByRole("button", { name: /^Udskift billede/ })).toBeVisible();

  // Flyt og skaler billedet
  const before = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.id === imgId)!;
  expect(before.type).toBe("image");
  await page.evaluate(() => window.__folioTest!.edit.moveSelected(20, 15));
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  const moved = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.id === imgId)!;
  expect(moved.bounds[0]).toBeCloseTo(before.bounds[0] + 20, 0);

  await page.evaluate(({ ax, ay }) => window.__folioTest!.edit.scaleSelected(1.5, 1.5, ax, ay), { ax: moved.bounds[0], ay: moved.bounds[1] });
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  const scaled = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.id === imgId)!;
  expect(scaled.bounds[2] - scaled.bounds[0]).toBeCloseTo((moved.bounds[2] - moved.bounds[0]) * 1.5, 0);

  // Fortryd og gentag indsættelsen
  const undoBtn = pill.getByRole("button", { name: /^Fortryd/ });
  const redoBtn = pill.getByRole("button", { name: /^Gentag/ });
  await undoBtn.click(); // fortryd skalering
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  await undoBtn.click(); // fortryd flyt
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  await undoBtn.click(); // fortryd indsæt billede
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  expect((await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).filter((o) => o.type === "image")).toHaveLength(0);

  await redoBtn.click(); // gentag indsæt billede
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  expect((await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).filter((o) => o.type === "image")).toHaveLength(1);

  // Gem og genåbn -> billedet findes permanent i den gemte PDF
  const saveP = page.evaluate(() => window.__folioTest!.saveInPlace());
  await page.getByRole("button", { name: /^Overwrite$/i }).click();
  expect(await saveP).toBe(true);
  await page.evaluate(() => window.__folioTest!.edit.exit());

  await openDoc(l, file);
  expect((await page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
  const reloadedImgs = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).filter((o) => o.type === "image");
  expect(reloadedImgs).toHaveLength(1);
});
