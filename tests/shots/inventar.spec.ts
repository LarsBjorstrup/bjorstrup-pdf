// v1.11: liste over alle knapper, menupunkter og genveje (før/efter nyt design). Ikke en del af testpakken.
import { test } from "playwright/test";
import path from "node:path";
import { writeFileSync, mkdirSync } from "node:fs";
import { launch, closeApp, tmpDir, FIX, waitForDocument, waitForView } from "../e2e/helpers";

const OUT = process.env.SHOT_DIR ?? path.resolve("shots-out");
mkdirSync(OUT, { recursive: true });

test("inventar", async () => {
  const l = await launch(tmpDir("bjpdf-inv-"));
  const labels = (sel: string) => l.page.$$eval(sel, (els) => els.map((e) => (e.getAttribute("aria-label") || e.textContent || "").trim()).filter(Boolean));
  try {
    await waitForView(l.page, "library");
    const library = await labels("button");
    await l.page.evaluate((p) => window.__folioTest!.openPath(p), FIX("small.pdf"));
    await waitForDocument(l.page);
    const document = await labels("button, select, input");
    await l.page.getByRole("button", { name: "More" }).click();
    const menu = await labels('[role="menuitem"]');
    await l.page.keyboard.press("Escape");
    await l.page.keyboard.press("?");
    await l.page.waitForTimeout(300);
    const shortcuts = await l.page.$$eval(".shortcut-row", (rows) => rows.map((r) => (r.textContent || "").replace(/\s+/g, " ").trim()));
    await l.page.keyboard.press("Escape");
    const uniq = (a: string[]) => Array.from(new Set(a)).sort();
    writeFileSync(path.join(OUT, "inventar.json"), JSON.stringify({ library: uniq(library), document: uniq(document), menu, shortcuts }, null, 2));
  } finally {
    await closeApp(l);
  }
});
