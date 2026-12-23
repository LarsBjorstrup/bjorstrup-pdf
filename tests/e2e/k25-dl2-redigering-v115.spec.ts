// v1.15 K25: delleverance 2 af fuld PDF-redigering – flyt/skalér/slet/ret tekst & billeder, fortryd/gendan (Ctrl+Z/Ctrl+Y), ren gemning (FPDF_NO_INCREMENTAL) og A5-regression.
import { test, expect } from "playwright/test";
import { copyFileSync, readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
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

function dumpPdfStrings(bytes: Buffer): string {
  const raw = bytes.toString("latin1");
  const parts = [raw];
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length;
    const end = raw.indexOf("endstream", start);
    if (end < 0) break;
    try {
      parts.push(inflateSync(Buffer.from(raw.slice(start, end), "latin1")).toString("latin1"));
    } catch {
      /* ikke flate */
    }
  }
  return parts.join("\n");
}

function countEof(bytes: Buffer): number {
  return (bytes.toString("latin1").match(/%%EOF/g) ?? []).length;
}

test("A5 (RED-005 / T8a): træk der starter på en note må IKKE vælge tekstlinjen under mouse-up og skal vise notebesked", async () => {
  const dir = tmpDir();
  const file = copyFixture("korpus/01-almindelig-tekst.pdf", dir);
  l = await launch(tmpDir("folio-profile-"));
  await openDoc(l, file);
  const page = l.page;

  // Tilføj en markering/note på side 1 (dækker første tekstlinje)
  expect(await page.evaluate(() => window.__folioTest!.addTestHighlight(0))).toBe(true);
  expect((await page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);

  const texts = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).filter((o) => o.type === "text");
  expect(texts.length).toBeGreaterThanOrEqual(3);

  // Find skærmkoordinater for den første tekstlinje (under noten) og den sidste tekstlinje (uden note)
  const coords = await page.evaluate(
    ({ firstBounds, lastBounds }) => {
      const layer = document.querySelector<HTMLElement>('.page[data-page-number="1"] .bjpdf-edit-layer');
      if (!layer) return null;
      const r = layer.getBoundingClientRect();
      // PDF side 1 er 595 x 842 pt (standard A4)
      const toClient = (b: [number, number, number, number]) => {
        const cx = (b[0] + b[2]) / 2;
        const cy = (b[1] + b[3]) / 2;
        return {
          x: r.left + (cx / 595) * r.width,
          y: r.top + ((842 - cy) / 842) * r.height,
        };
      };
      return { start: toClient(firstBounds), end: toClient(lastBounds) };
    },
    { firstBounds: texts[0].bounds, lastBounds: texts[texts.length - 1].bounds },
  );
  expect(coords).toBeTruthy();

  // Start musetræk PÅ noten, træk ned til sidste tekstlinje, og slip musen der
  await page.mouse.move(coords!.start.x, coords!.start.y);
  await page.mouse.down();
  await page.mouse.move(coords!.end.x, coords!.end.y, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(200);

  const st = await page.evaluate(() => window.__folioTest!.edit.state());
  expect(st.selectedId).toBeNull();
  expect(await page.evaluate(() => document.body.innerText.includes("This is an annotation"))).toBe(true);
});

test("RED-019a / RED-055 / RED-056: ret tekstlinje (inline + API) og fortryd/gendan med Ctrl+Z / Ctrl+Y", async () => {
  const dir = tmpDir();
  const file = copyFixture("korpus/01-almindelig-tekst.pdf", dir);
  l = await launch(tmpDir("folio-profile-"));
  await openDoc(l, file);
  const page = l.page;

  expect((await page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
  const objs = await page.evaluate(() => window.__folioTest!.edit.listObjects(1));
  const line = objs.find((o) => o.type === "text" && o.text?.includes("Rediger mig"));
  expect(line).toBeTruthy();
  const origText = line!.text!;
  const [x0, y0, x1, y1] = line!.bounds;
  expect(await page.evaluate(({ x, y }) => window.__folioTest!.edit.selectAt(1, x, y), { x: (x0 + x1) / 2, y: (y0 + y1) / 2 })).toBe(line!.id);

  // Åbn inline tekstredigering via Enter-tasten, skriv dansk tekst og bekræft med Enter
  await page.keyboard.press("Enter");
  const input = page.locator(".bjpdf-edit-text-input");
  await expect(input).toBeVisible();
  await input.fill("Rettet linje æøå ÆØÅ");
  await input.press("Control+Enter"); // v1.19: Enter er ny linje i afsnitsfeltet
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());

  let after = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.id === line!.id);
  expect(after?.text).toBe("Rettet linje æøå ÆØÅ");
  expect((await page.evaluate(() => window.__folioTest!.edit.state())).canUndo).toBe(true);

  // Fortryd med Ctrl+Z -> tilbage til original tekst
  await page.keyboard.press("Control+z");
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  after = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.id === line!.id);
  expect(after?.text).toBe(origText);
  expect((await page.evaluate(() => window.__folioTest!.edit.state())).canRedo).toBe(true);

  // Gendan med Ctrl+Y -> rettet tekst er tilbage
  await page.keyboard.press("Control+y");
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  after = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.id === line!.id);
  expect(after?.text).toBe("Rettet linje æøå ÆØÅ");
});

test("RED-020 / RED-062 / RED-071: slet tekstlinje, ren gemning (FPDF_NO_INCREMENTAL) fjerner tekst fysisk, fortryd efter Gem virker", async () => {
  const dir = tmpDir();
  const file = copyFixture("korpus/01-almindelig-tekst.pdf", dir);
  const savedCopy = path.join(dir, "gem-som-ren.pdf");
  l = await launch(tmpDir("folio-profile-"));
  await openDoc(l, file);
  const page = l.page;

  expect((await page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
  const objs = await page.evaluate(() => window.__folioTest!.edit.listObjects(1));
  const line = objs.find((o) => o.type === "text" && o.text?.includes("Rediger mig"));
  expect(line).toBeTruthy();
  const [x0, y0, x1, y1] = line!.bounds;
  expect(await page.evaluate(({ x, y }) => window.__folioTest!.edit.selectAt(1, x, y), { x: (x0 + x1) / 2, y: (y0 + y1) / 2 })).toBe(line!.id);

  // Slet via Delete-tasten
  await page.keyboard.press("Delete");
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  const afterDel = await page.evaluate(() => window.__folioTest!.edit.listObjects(1));
  expect(afterDel.find((o) => o.id === line!.id)).toBeUndefined();

  // Gem på stedet (Save, bekræft Overskriv-dialog D7) + Gem som (Save As) – begge bruger FPDF_NO_INCREMENTAL
  const saveP = page.evaluate(() => window.__folioTest!.saveInPlace());
  await page.getByRole("button", { name: /^Overwrite$/i }).click();
  expect(await saveP).toBe(true);
  const saveAsRes = await page.evaluate((p) => window.__folioTest!.saveAs(p), savedCopy);
  expect(saveAsRes.result.ok).toBe(true);

  for (const outPath of [file, savedCopy]) {
    const raw = readFileSync(outPath);
    expect(countEof(raw)).toBe(1);
    const dumped = dumpPdfStrings(raw);
    expect(dumped).not.toContain("Rediger mig");
    expect(dumped.toUpperCase()).not.toContain(Buffer.from("Rediger mig", "latin1").toString("hex").toUpperCase());
  }

  // RED-062: Fortryd efter Gem gendanner linjen og markerer dokumentet som dirty igen
  await page.keyboard.press("Control+z");
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  const afterUndo = await page.evaluate(() => window.__folioTest!.edit.listObjects(1));
  expect(afterUndo.find((o) => o.text?.includes("Rediger mig"))).toBeTruthy();
  expect((await page.evaluate(() => window.__folioTest!.getState())).dirty).toBe(true);
});

test("RED-042 / RED-043 / RED-055 / RED-056: billede – flyt, skalér, erstat, slet + fuld fortryd/gendan og ren gemning", async () => {
  const dir = tmpDir();
  const file = copyFixture("korpus/06-billeder-figurer.pdf", dir);
  l = await launch(tmpDir("folio-profile-"));
  await openDoc(l, file);
  const page = l.page;

  expect((await page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
  const img = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.type === "image");
  expect(img).toBeTruthy();
  const origBounds = [...img!.bounds];
  const [x0, y0, x1, y1] = img!.bounds;
  expect(await page.evaluate(({ x, y }) => window.__folioTest!.edit.selectAt(1, x, y), { x: (x0 + x1) / 2, y: (y0 + y1) / 2 })).toBe(img!.id);

  // 1. Flyt billede
  await page.evaluate(() => window.__folioTest!.edit.moveSelected(25, -15));
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  let cur = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.id === img!.id)!;
  expect(cur.bounds[0]).toBeCloseTo(origBounds[0] + 25, 0);

  // 2. Skalér billede 1.25x omkring nederste venstre hjørne
  const ax = cur.bounds[0], ay = cur.bounds[1];
  const wBefore = cur.bounds[2] - cur.bounds[0];
  expect(await page.evaluate(({ ax, ay }) => window.__folioTest!.edit.scaleSelected(1.25, 1.25, ax, ay), { ax, ay })).toBe(true);
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  cur = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.id === img!.id)!;
  expect(cur.bounds[2] - cur.bounds[0]).toBeCloseTo(wBefore * 1.25, 0);

  // 3. Erstat billede med 2x2 rødt RGBA-billede
  const rgba = [220, 30, 30, 255, 220, 30, 30, 255, 220, 30, 30, 255, 220, 30, 30, 255];
  expect(await page.evaluate((px) => window.__folioTest!.edit.replaceImageSelected(2, 2, px), rgba)).toBe(true);
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());

  // 4. Slet billede
  expect(await page.evaluate(() => window.__folioTest!.edit.deleteSelected())).toBe(true);
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  expect((await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.id === img!.id)).toBeUndefined();

  // Fortryd alle 4 trin -> billedet er tilbage i oprindelig position og størrelse
  for (let i = 0; i < 4; i++) {
    expect(await page.evaluate(() => window.__folioTest!.edit.undo())).toBe(true);
    await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  }
  const restored = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.id === img!.id);
  expect(restored).toBeTruthy();
  expect(restored!.bounds[0]).toBeCloseTo(origBounds[0], 0);
  expect(restored!.bounds[2]).toBeCloseTo(origBounds[2], 0);

  // Gendan alle 4 trin -> billedet er slettet igen, gem rent og genåbn
  for (let i = 0; i < 4; i++) {
    expect(await page.evaluate(() => window.__folioTest!.edit.redo())).toBe(true);
    await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  }
  const saveP = page.evaluate(() => window.__folioTest!.saveInPlace());
  await page.getByRole("button", { name: /^Overwrite$/i }).click();
  expect(await saveP).toBe(true);
  expect(countEof(readFileSync(file))).toBe(1);
});

test("RED-057: fortryd-historik håndterer mindst 50 trin", async () => {
  const dir = tmpDir();
  const file = copyFixture("korpus/06-billeder-figurer.pdf", dir);
  l = await launch(tmpDir("folio-profile-"));
  await openDoc(l, file);
  const page = l.page;

  expect((await page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
  const img = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.type === "image")!;
  const origX = img.bounds[0];
  const [x0, y0, x1, y1] = img.bounds;
  expect(await page.evaluate(({ x, y }) => window.__folioTest!.edit.selectAt(1, x, y), { x: (x0 + x1) / 2, y: (y0 + y1) / 2 })).toBe(img.id);

  for (let i = 0; i < 51; i++) {
    await page.evaluate(() => window.__folioTest!.edit.moveSelected(1, 0));
  }
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  let cur = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.id === img.id)!;
  expect(cur.bounds[0]).toBeCloseTo(origX + 51, 0);

  for (let i = 0; i < 51; i++) {
    expect(await page.evaluate(() => window.__folioTest!.edit.undo())).toBe(true);
  }
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  cur = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.id === img.id)!;
  expect(cur.bounds[0]).toBeCloseTo(origX, 0);
});
