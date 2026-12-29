// v1.11: nyt design – værktøjspillen, mærket med brillerne, stor standardskrift og at ingen knapper eller menupunkter er forsvundet.
import { test, expect } from "playwright/test";
import { readFileSync } from "node:fs";
import { launch, closeApp, tmpDir, FIX, waitForDocument, waitForView, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

const before = JSON.parse(readFileSync(FIX("inventar-v1.10.json"), "utf8")) as { library: string[]; document: string[]; menu: string[]; shortcuts: string[] };
const labels = (page: import("playwright/test").Page, sel: string) =>
  page.$$eval(sel, (els) => els.map((e) => (e.getAttribute("aria-label") || e.textContent || "").trim()).filter(Boolean));

// v1.12: standarden er nu 18 px (før 20 px).
test("standardskriften er 18 px", async () => {
  l = await launch(tmpDir());
  await waitForView(l.page, "library");
  const size = await l.page.evaluate(() => parseFloat(getComputedStyle(document.body).fontSize));
  expect(size).toBeCloseTo(18, 1);
});

test("mærket med brillerne står i titellinjen, på startsiden og i Om-dialogen", async () => {
  l = await launch(tmpDir(), [FIX("small.pdf")]);
  const page = l.page;
  await waitForDocument(page, "small.pdf");
  await expect(page.locator(".titlebar .brand-mark")).toBeVisible();
  const tb = (await page.locator(".titlebar .brand-mark").boundingBox())!;
  expect(tb.width).toBeGreaterThanOrEqual(20);
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: /About/ }).click();
  await expect(page.locator(".modal .brand-mark")).toBeVisible();
  await expect(page.getByTestId("about-font-size")).toHaveText("18 px");
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.__folioTest!.goToLibrary());
  await waitForView(page, "library");
  await expect(page.locator(".library-hero .brand-mark")).toBeVisible();
});

test("værktøjspillen ligger nederst over dokumentet og har alle annoteringsværktøjer", async () => {
  l = await launch(tmpDir(), [FIX("small.pdf")]);
  const page = l.page;
  await waitForDocument(page, "small.pdf");
  // v1.17: værktøjspillen vises i Rediger-tilstand med samlede redigeringsværktøjer.
  expect((await page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
  const pill = page.getByRole("toolbar", { name: "Redigeringsværktøjer" });
  await expect(pill).toBeVisible();
  await expect(pill).toBeInViewport({ ratio: 1 });
  for (const name of ["Vælg", "Ny tekst", "Tekstindstillinger", "Nyt billede", "Overstreg", "Overstregningsfarve", "Tegn", "Tegneindstillinger", "Underskrift", "Slet", "Fortryd", "Gentag"]) {
    await expect(pill.getByRole("button", { name, exact: true })).toBeVisible();
  }
  const pb = (await pill.boundingBox())!;
  const vh = await page.evaluate(() => window.innerHeight);
  expect(pb.y).toBeGreaterThan(vh / 2);
  // Værktøjsvalg åbner opad i en slank popover, der står helt på skærmen.
  await pill.getByRole("button", { name: "Overstregningsfarve" }).click();
  const pop = page.getByRole("dialog", { name: "Overstregningsfarve" });
  await expect(pop).toBeInViewport({ ratio: 1 });
  const ob = (await pop.boundingBox())!;
  expect(ob.y + ob.height).toBeLessThanOrEqual(pb.y + 1);
  await page.keyboard.press("Escape");
  // Genvejstast og knap styrer samme værktøj.
  await page.keyboard.press("h");
  await expect(pill.getByRole("button", { name: "Overstreg", exact: true })).toHaveClass(/is-active/);
  await page.keyboard.press("v");
});

// Hver knap fra v1.10 skal enten være synlig eller kunne nås i menuen «More» – i normal størrelse og i smalle vinduer med stor skrift.
for (const v of [
  { w: 1280, h: 800, size: 20 },
  { w: 1280, h: 800, size: 14 },
  { w: 960, h: 720, size: 24 },
  { w: 700, h: 600, size: 24 },
] as const) {
  test(`ingen knapper, menupunkter eller genveje er forsvundet siden v1.10 (${v.w}×${v.h}, ${v.size})`, async () => {
    l = await launch(tmpDir());
    const page = l.page;
    await waitForView(page, "library");
    const lib = await labels(page, "button");
    for (const b of before.library) expect(lib).toContain(b);
    await page.evaluate((p) => window.__folioTest!.openPath(p), FIX("small.pdf"));
    await waitForDocument(page);
    const win = await l.app.browserWindow(page);
    await win.evaluate((w, s) => { w.setSize(s.w, s.h); }, v);
    await page.evaluate((s) => window.__folioTest!.setUiFontSize(s), v.size);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--ui-font-px").trim())).toBe(`${v.size}px`);
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(v.w);
    await page.waitForTimeout(150); // container-forespørgsler og layout
    await page.getByRole("button", { name: "More" }).click();
    const menu = await labels(page, '[role="menuitem"]');
    for (const m of before.menu) expect(menu).toContain(m);
    // Menuens nederste punkt skal kunne nås (lodret klipning).
    const lastItem = page.locator('[role="menuitem"]').filter({ visible: true }).last();
    await lastItem.scrollIntoViewIfNeeded();
    await expect(lastItem).toBeInViewport({ ratio: 1 });
    const menuVisible = await page.$$eval('[role="menuitem"]', (els) => els.filter((e) => (e as HTMLElement).offsetParent !== null).map((e) => (e.textContent || "").trim()));
    await page.keyboard.press("Escape");
    const missing: string[] = [];
    // v1.17: gå i Rediger-tilstand, så alle redigeringsknapper også kontrolleres for synlighed og klipning.
    expect((await page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
    const RENAMED: Record<string, string> = {
      Select: "Vælg",
      Highlight: "Overstreg",
      "Highlight color": "Overstregningsfarve",
      Draw: "Tegn",
      "Drawing options": "Tegneindstillinger",
      Text: "Ny tekst",
      "Text options": "Tekstindstillinger",
      Sign: "Underskrift",
      Undo: "Fortryd",
      Redo: "Gentag",
    };
    for (const rawName of before.document) {
      if (/^Page \d+$/.test(rawName)) continue; // miniaturer (sidebar)
      const name = RENAMED[rawName] ?? rawName;
      const loc = page.locator(`[aria-label="${name}"]`).filter({ visible: true });
      if (await loc.count()) {
        const box = await loc.first().boundingBox();
        const vw = await page.evaluate(() => window.innerWidth);
        const vh = await page.evaluate(() => window.innerHeight);
        if (!box || box.x < 0 || box.x + box.width > vw + 1 || box.y < 0 || box.y + box.height > vh + 1) missing.push(`${name} (uden for skærmen)`);
        continue;
      }
      const short = name.replace(/ \(.*\)$/, "").replace(/^Theme: .*/, "Theme:").replace("Print", "Print…");
      if (!menuVisible.some((t) => t.startsWith(short) || t.includes(short.replace("…", "")))) missing.push(name);
    }
    expect(missing).toEqual([]);
    await page.keyboard.press("?");
    const shortcuts = await page.$$eval(".shortcut-row", (rows) => rows.map((r) => (r.textContent || "").replace(/\s+/g, " ").trim()));
    // v1.26 (D21): oversigten er udvidet. Alle gamle genveje skal stadig stå der; kun «Delete» har fået ny tekst.
    const renamed: Record<string, string> = { "Delete selected annotationDelete": "Delete selected itemDelete" };
    expect(before.shortcuts.map((s) => renamed[s] ?? s).filter((s) => !shortcuts.includes(s))).toEqual([]);
  });
}

// v1.11: px-valget gemmes i indstillingsfilen (ikke kun i browserlageret), og gamle navne fra v1.10 oversættes.
test("px-valget står i indstillingsfilen efter genstart", async () => {
  const { readFileSync: read } = await import("node:fs");
  const path = await import("node:path");
  const profile = tmpDir();
  l = await launch(profile);
  await waitForView(l.page, "library");
  await l.page.getByTestId("library-font").click();
  await l.page.getByTestId("font-size-16").check();
  await expect.poll(() => l!.page.evaluate(() => window.__folioTest!.getState().uiFontSize)).toBe(16);
  await l.page.getByTestId("font-close").click();
  await closeApp(l);
  l = null;
  const file = JSON.parse(read(path.join(profile, "folio-settings.json"), "utf8")) as { uiFontSize: unknown };
  expect(file.uiFontSize).toBe(16);
  l = await launch(profile);
  await waitForView(l.page, "library");
  expect(await l.page.evaluate(() => window.__folioTest!.getState().uiFontSize)).toBe(16);
  expect(await l.page.evaluate(() => parseFloat(getComputedStyle(document.body).fontSize))).toBeCloseTo(16, 1);
});

for (const [old, px] of [["large", 22], ["xlarge", 24], ["small", 16]] as const) {
  test(`gammel indstilling «${old}» fra v1.10 bliver til ${px} px`, async () => {
    const { writeFileSync: write } = await import("node:fs");
    const path = await import("node:path");
    const profile = tmpDir();
    write(path.join(profile, "folio-settings.json"), JSON.stringify({ version: 1, theme: "light", uiFont: "lars1", uiFontSize: old }));
    l = await launch(profile);
    await waitForView(l.page, "library");
    expect(await l.page.evaluate(() => window.__folioTest!.getState().uiFontSize)).toBe(px);
    expect(await l.page.evaluate(() => parseFloat(getComputedStyle(document.body).fontSize))).toBeCloseTo(px, 1);
    await l.page.getByRole("button", { name: /Open a PDF file/i }).waitFor();
  });
}
