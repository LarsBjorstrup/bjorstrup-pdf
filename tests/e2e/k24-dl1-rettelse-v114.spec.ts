// v1.14 K24: rettelser efter Esters test af Bjorstrup-PDF v1.13 (rette-tilstand dl1): A1 (blink), A2 (noter), A3 (værktøjer efter Done), RED-007.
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

test("A1 (RED-042): siden blinker ikke hvidt under genindlæsning efter et flyt", async () => {
  const dir = tmpDir();
  const file = copyFixture("korpus/06-billeder-figurer.pdf", dir);
  l = await launch(tmpDir("folio-profile-"));
  await openDoc(l, file);
  const page = l.page;
  expect((await page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
  const img = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).find((o) => o.type === "image")!;
  const [x0, y0, x1, y1] = img.bounds;
  expect(await page.evaluate(({ x, y }) => window.__folioTest!.edit.selectAt(1, x, y), { x: (x0 + x1) / 2, y: (y0 + y1) / 2 })).toBe(img.id);
  // Prøver hver billedramme: er side 1 dækket af enten stillbilledet eller en færdigtegnet side?
  await page.evaluate(() => {
    const w = window as unknown as { __frames: { covered: boolean; freeze: boolean }[]; __stop: boolean };
    w.__frames = [];
    w.__stop = false;
    const tick = (): void => {
      const pg = document.querySelector<HTMLElement>('.page[data-page-number="1"]');
      const cv = pg?.querySelector("canvas");
      const freeze = document.querySelector(".bj-freeze") !== null;
      const drawn = !!pg && !!cv && cv.width > 0 && !pg.classList.contains("loadingIcon") && !pg.querySelector(".loadingIcon");
      w.__frames.push({ covered: freeze || drawn, freeze });
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => window.__folioTest!.edit.moveSelected(30, -20));
    await page.evaluate(() => window.__folioTest!.edit.waitIdle());
    await page.waitForTimeout(500);
  }
  const res = await page.evaluate(() => {
    const w = window as unknown as { __frames: { covered: boolean; freeze: boolean }[]; __stop: boolean };
    w.__stop = true;
    return { total: w.__frames.length, uncovered: w.__frames.filter((f) => !f.covered).length, frozen: w.__frames.filter((f) => f.freeze).length, leftover: document.querySelectorAll(".bj-freeze").length };
  });
  console.log("A1:", JSON.stringify(res));
  expect(res.frozen).toBeGreaterThan(0); // stillbilledet blev brugt
  expect(res.uncovered).toBe(0); // aldrig en hvid side
  expect(res.leftover).toBe(0); // og er fjernet igen
});

test("A2 (RED-005): en note vinder over teksten under den, og beskeden vises", async () => {
  const dir = tmpDir();
  const file = copyFixture("korpus/01-almindelig-tekst.pdf", dir);
  l = await launch(tmpDir("folio-profile-"));
  await openDoc(l, file);
  const page = l.page;
  expect(await page.evaluate(() => window.__folioTest!.addTestHighlight(0))).toBe(true);
  expect((await page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
  const texts = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).filter((o) => o.type === "text");
  expect(texts.length).toBeGreaterThan(0);
  let annotated = 0;
  let selectedUnderNote = 0;
  for (const t of texts) {
    const [a, b, c, d] = t.bounds;
    const id = await page.evaluate(({ x, y }) => window.__folioTest!.edit.selectAt(1, x, y), { x: (a + c) / 2, y: (b + d) / 2 });
    const shown = await page.evaluate(() => document.body.innerText.includes("This is an annotation"));
    if (shown) {
      annotated++;
      if (id !== null) selectedUnderNote++;
    }
  }
  expect(annotated).toBeGreaterThan(0); // mindst én tekstlinje ligger under markeringen
  expect(selectedUnderNote).toBe(0); // og blev ikke valgt
});

test("A3 (RED-005): hurtige tryk på E giver altid noteværktøjerne tilbage efter Done", async () => {
  const dir = tmpDir();
  const file = copyFixture("korpus/01-almindelig-tekst.pdf", dir);
  l = await launch(tmpDir("folio-profile-"));
  await openDoc(l, file);
  const page = l.page;
  await page.locator("body").click({ position: { x: 5, y: 5 } }).catch(() => undefined);
  for (const gap of [0, 20, 60, 120, 250, 400, 120, 20]) {
    await page.keyboard.press("e");
    if (gap) await page.waitForTimeout(gap);
    await page.keyboard.press("e");
    // Hurtige tryk afvikles efter hinanden; vent til alt er faldet til ro (Edit-knappen vist, værktøjer slået til, ikke aktiv).
    await expect(page.getByRole("button", { name: /^Highlight/ }).first(), "pause " + gap).toBeEnabled({ timeout: 8000 });
    await page.waitForTimeout(400);
    expect((await page.evaluate(() => window.__folioTest!.edit.state())).active, "pause " + gap).toBe(false);
    await expect(page.getByRole("button", { name: /^Highlight/ }).first(), "pause " + gap).toBeEnabled();
    await expect(page.getByRole("button", { name: /^Edit/ }).first()).toBeVisible();
  }
});

test("RED-007: et skyggeobjekt kan ikke redigeres, og beskeden vises", async () => {
  const dir = tmpDir();
  const file = copyFixture("korpus/07-skygge.pdf", dir);
  l = await launch(tmpDir("folio-profile-"));
  await openDoc(l, file);
  const page = l.page;
  expect((await page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
  const objs = await page.evaluate(() => window.__folioTest!.edit.listObjects(1));
  console.log("RED-007 objekter:", JSON.stringify(objs.map((o) => [o.type, o.editable])));
  const sh = objs.find((o) => !o.editable);
  expect(sh).toBeTruthy();
  expect(sh!.type).toBe("shading");
  const [a, b, c, d] = sh!.bounds;
  const id = await page.evaluate(({ x, y }) => window.__folioTest!.edit.selectAt(1, x, y), { x: (a + c) / 2, y: (b + d) / 2 });
  expect(id).toBeNull();
  expect(await page.evaluate(() => document.body.innerText.includes("This element can't be edited."))).toBe(true);
});
