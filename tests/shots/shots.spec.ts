// v1.11: skærmbilleder af hovedskærmene (før/efter nyt design). Ikke en del af testpakken.
import { test } from "playwright/test";
import path from "node:path";
import { mkdirSync, copyFileSync } from "node:fs";
import { launch, closeApp, tmpDir, FIX, waitForDocument, waitForView, type Launched } from "../e2e/helpers";

const OUT = process.env.SHOT_DIR ?? path.resolve("shots-out");
mkdirSync(OUT, { recursive: true });

async function shot(l: Launched, name: string): Promise<void> {
  await l.page.waitForTimeout(700);
  await l.page.screenshot({ path: path.join(OUT, `${name}.png`) });
}

async function prep(l: Launched, theme: "light" | "dark"): Promise<void> {
  await l.page.evaluate(async (t) => { await window.__folioTest!.setTheme(t); }, theme);
  const win = await l.app.browserWindow(l.page);
  await win.evaluate((w) => { w.setSize(1280, 820); });
  await l.page.waitForTimeout(400);
}

for (const theme of ["light", "dark"] as const) {
  test(`skærmbilleder ${theme}`, async () => {
    test.setTimeout(180_000);
    const dir = tmpDir("bjpdf-shots-");
    // Kopiér fixtures med pæne navne, så seneste-listen ligner virkeligheden.
    const docA = path.join(dir, "Kontrakt 2026.pdf");
    const docB = path.join(dir, "Testplan ISTQB.pdf");
    copyFileSync(FIX("small.pdf"), docA);
    copyFileSync(FIX("geometry.pdf"), docB);
    let l: Launched | null = await launch(path.join(dir, "ud"));
    try {
      await prep(l, theme);
      await waitForView(l.page, "library");
      await shot(l, `1-tom-start-${theme}`);
      await l.page.evaluate((p) => window.__folioTest!.openPath(p), docB);
      await waitForDocument(l.page);
      await l.page.evaluate(() => window.__folioTest!.goToLibrary());
      await l.page.evaluate((p) => window.__folioTest!.openPath(p), docA);
      await waitForDocument(l.page);
      await l.page.evaluate(() => window.__folioTest!.goToLibrary());
      await waitForView(l.page, "library");
      await shot(l, `2-start-seneste-${theme}`);
      await l.page.evaluate((p) => window.__folioTest!.openPath(p), docA);
      await waitForDocument(l.page);
      await shot(l, `3-dokument-${theme}`);
      await l.page.evaluate(() => window.__folioTest!.setTool("highlight"));
      await l.page.evaluate(() => window.__folioTest!.addTestHighlight(0));
      await l.page.evaluate(() => window.__folioTest!.setTool("draw"));
      await l.page.evaluate(() => window.__folioTest!.addTestInk(0));
      await shot(l, `4-annotering-${theme}`);
      await l.page.getByRole("button", { name: /more/i }).first().click();
      await shot(l, `5-menu-more-${theme}`);
      await l.page.getByRole("menuitem", { name: /about/i }).click();
      await shot(l, `6-om-${theme}`);
      await l.page.keyboard.press("Escape");
      await l.page.keyboard.press("Escape");
      await l.page.evaluate(() => window.__folioTest!.setTool("select"));
      if (theme === "light") {
        await l.page.evaluate(() => window.__folioTest!.setUiFontSize(24));
        await shot(l, `7-ekstra-stor-${theme}`);
        await l.page.evaluate(() => window.__folioTest!.setUiFontSize(18));
        const win = await l.app.browserWindow(l.page);
        await win.evaluate((w) => { w.setSize(960, 720); });
        await shot(l, `8-smalt-vindue-${theme}`);
      }
      await l.page.evaluate(() => window.__folioTest!.goToLibrary()).catch(() => undefined);
    } finally {
      await closeApp(l);
      l = null;
    }
  });
}

// v1.12: skillelinjen – miniaturer og seneste-listen trukket helt ind (skjult) og en bredere liste.
test("skærmbilleder skillelinje (lys)", async () => {
  test.setTimeout(180_000);
  const dir = tmpDir("bjpdf-shots-split-");
  const docA = path.join(dir, "Kontrakt 2026.pdf");
  copyFileSync(FIX("small.pdf"), docA);
  let l: Launched | null = await launch(path.join(dir, "ud"));
  try {
    await prep(l, "light");
    await l.page.evaluate((p) => window.__folioTest!.openPath(p), docA);
    await waitForDocument(l.page);
    const sep = l.page.getByRole("separator", { name: "Resize thumbnails" });
    const b = (await sep.boundingBox())!;
    await l.page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await l.page.mouse.down();
    await l.page.mouse.move(b.x + 140, b.y + b.height / 2, { steps: 8 });
    await l.page.mouse.up();
    await shot(l, "9-miniaturer-bredere-light");
    const b2 = (await sep.boundingBox())!;
    await l.page.mouse.move(b2.x + b2.width / 2, b2.y + b2.height / 2);
    await l.page.mouse.down();
    await l.page.mouse.move(2, b2.y + b2.height / 2, { steps: 10 });
    await l.page.mouse.up();
    await shot(l, "10-miniaturer-skjult-light");
    await l.page.evaluate(() => window.__folioTest!.goToLibrary());
    await waitForView(l.page, "library");
    const ls = l.page.getByRole("separator", { name: "Resize recent list" });
    const c = (await ls.boundingBox())!;
    await l.page.mouse.move(c.x + c.width / 2, c.y + c.height / 2);
    await l.page.mouse.down();
    await l.page.mouse.move(2, c.y + c.height / 2, { steps: 10 });
    await l.page.mouse.up();
    await shot(l, "11-startside-liste-skjult-light");
  } finally {
    await closeApp(l);
    l = null;
  }
});
