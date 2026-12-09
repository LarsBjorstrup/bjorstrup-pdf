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
        await l.page.evaluate(() => window.__folioTest!.setUiFontSize("xlarge"));
        await shot(l, `7-ekstra-stor-${theme}`);
        await l.page.evaluate(() => window.__folioTest!.setUiFontSize("normal"));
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
