// v1.07 (ny bygning): Ø6 Cancel fremhævet i «Save changes to …?»; E10 søgning i stort dokument må ikke hænge.
import { test, expect } from "playwright/test";
import path from "node:path";
import { copyFileSync } from "node:fs";
import { FIX, launch, waitForDocument, waitForView, state, closeApp, tmpDir, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

async function makeDirty(page: import("playwright/test").Page): Promise<void> {
  expect(await page.evaluate(() => window.__folioTest!.addTestHighlight(0))).toBe(true);
  await expect.poll(async () => (await state(page)).dirty, { timeout: 10_000 }).toBe(true);
}

test("Ø6: Cancel er fremhævet og forvalgt i «Save changes to …?»; Enter og Esc annullerer", async () => {
  const dir = tmpDir("folio-k15-o6-");
  const file = path.join(dir, "k15-unsaved.pdf");
  copyFileSync(FIX("small.pdf"), file);
  l = await launch(tmpDir(), [file]);
  const page = l.page;
  await waitForDocument(page, "k15-unsaved.pdf");
  await makeDirty(page);

  await page.getByRole("button", { name: "Library", exact: true }).click();
  const unsaved = page.getByRole("dialog").filter({ hasText: "Save changes to" });
  await expect(unsaved).toBeVisible();
  const cancel = page.getByTestId("unsaved-cancel");
  const save = page.getByTestId("unsaved-save");
  const discard = page.getByTestId("unsaved-discard");
  await expect(cancel).toBeVisible();
  await expect(cancel).toBeFocused();
  await expect(cancel).toHaveClass(/primary/);
  await expect(save).not.toHaveClass(/primary/);
  await expect(discard).not.toHaveClass(/primary/);
  const bg = (loc: typeof cancel) => loc.evaluate((el) => getComputedStyle(el).backgroundColor);
  const accent = await page.evaluate(() => {
    const d = document.createElement("div");
    d.style.backgroundColor = "var(--accent)";
    document.body.appendChild(d);
    const c = getComputedStyle(d).backgroundColor;
    d.remove();
    return c;
  });
  expect(await bg(cancel)).toBe(accent);
  expect(await bg(save)).not.toBe(accent);

  // Enter vælger Cancel: dokumentet bliver åbent og er stadig beskidt.
  await page.keyboard.press("Enter");
  await expect(unsaved).toBeHidden();
  expect((await state(page)).view).toBe("document");
  expect((await state(page)).dirty).toBe(true);

  await page.getByRole("button", { name: "Library", exact: true }).click();
  await expect(unsaved).toBeVisible();
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(unsaved).toBeHidden();
  expect((await state(page)).view).toBe("document");
  expect((await state(page)).dirty).toBe(true);
});

test("Ø6: Save og Don’t save virker stadig", async () => {
  const dir = tmpDir("folio-k15-o6b-");
  const file = path.join(dir, "k15-save.pdf");
  copyFileSync(FIX("small.pdf"), file);
  l = await launch(tmpDir(), [file]);
  const page = l.page;
  await waitForDocument(page, "k15-save.pdf");
  await makeDirty(page);

  await page.getByRole("button", { name: "Library", exact: true }).click();
  const unsaved = page.getByRole("dialog").filter({ hasText: "Save changes to" });
  await expect(unsaved).toBeVisible();
  await page.getByTestId("unsaved-save").click();
  // Gem spørger om overskrivning; Cancel der er uændret (Ø2).
  const overwriteCancel = page.getByTestId("overwrite-cancel");
  await expect(overwriteCancel).toBeVisible();
  await expect(overwriteCancel).toBeFocused();
  await overwriteCancel.click();
  await expect(unsaved).toBeVisible();
  expect((await state(page)).dirty).toBe(true);

  await page.getByTestId("unsaved-discard").click();
  await expect(unsaved).toBeHidden();
  await waitForView(page, "library");
});

test("E10: søgning efter «Page» i 600 sider lykkes gentagne gange, også efter størrelsesskift", async () => {
  l = await launch(tmpDir(), [FIX("large-600.pdf")]);
  const page = l.page;
  await waitForDocument(page, "large-600.pdf");

  const run = async (): Promise<{ ms: number; total: number; current: number; timedOut: boolean }> => {
    const t0 = Date.now();
    const r = await page.evaluate(() => window.__folioTest!.search("Page"));
    return { ms: Date.now() - t0, total: r.total, current: r.current, timedOut: r.timedOut };
  };

  const times: number[] = [];
  for (let i = 0; i < 20; i++) {
    const r = await run();
    times.push(r.ms);
    expect(r.timedOut, `kørsel ${i + 1} timedOut efter ${r.ms} ms`).toBe(false);
    expect(r.total, `kørsel ${i + 1}: ${r.ms} ms, total ${r.total}`).toBe(1200);
    expect(r.ms, `kørsel ${i + 1} tog ${r.ms} ms`).toBeLessThan(2000);
  }

  // Skift størrelse midt i en igangværende søgning (genstartsstien i ViewerController).
  const midChange = await page.evaluate(async () => {
    const t = window.__folioTest!;
    const searchP = t.search("Page");
    await new Promise((r) => setTimeout(r, 50));
    await t.setUiFontSize("xlarge");
    const r = await searchP;
    return { total: r.total, current: r.current, timedOut: r.timedOut, size: t.getState().uiFontSize };
  });
  expect(midChange.size).toBe("xlarge");
  expect(midChange.timedOut, `midt i Extra large timedOut, total ${midChange.total}`).toBe(false);
  expect(midChange.total).toBe(1200);

  const afterLarge = await run();
  expect(afterLarge.timedOut, `efter Extra large timedOut efter ${afterLarge.ms} ms`).toBe(false);
  expect(afterLarge.total, `efter Extra large: ${afterLarge.ms} ms, total ${afterLarge.total}`).toBe(1200);
  expect(afterLarge.ms).toBeLessThan(2000);

  await page.evaluate(() => window.__folioTest!.setUiFontSize("small"));
  await expect.poll(async () => (await state(page)).uiFontSize).toBe("small");
  const afterSmall = await run();
  expect(afterSmall.timedOut, `efter Small timedOut efter ${afterSmall.ms} ms`).toBe(false);
  expect(afterSmall.total, `efter Small: ${afterSmall.ms} ms, total ${afterSmall.total}`).toBe(1200);
  expect(afterSmall.ms).toBeLessThan(2000);

  console.log("E10-gentag", JSON.stringify({ times, midChange, afterLarge, afterSmall }));
});
