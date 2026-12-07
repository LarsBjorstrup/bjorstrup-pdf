// v1.09: E9 – vinduet må aldrig lukke uden «Save changes to …?», når der er ugemte ændringer, uanset hvor kort
// tid der går mellem ændring og lukning. Desuden: rent vindue lukker straks, sikkerhedsnettet (siden svarer
// ikke) spørger i stedet for at tabe data, og en afbrudt app.quit() nulstiller «quitting».
// E9_N sætter antal gentagelser af den stramme test (standard 100).
import fs from "node:fs";
import path from "node:path";
import { test, expect, type ElectronApplication } from "playwright/test";
import { FIX, launch, waitForDocument, closeApp, tmpDir, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });
const N = Number(process.env.E9_N ?? 100);

async function openCopy(name: string, env: Record<string, string> = {}): Promise<Launched> {
  const file = path.join(tmpDir("folio-k18-"), name);
  fs.copyFileSync(FIX("small.pdf"), file);
  const launched = await launch(tmpDir("folio-k18-ud-"), [file], env);
  await waitForDocument(launched.page, name);
  return launched;
}
const exited = (app: ElectronApplication) => new Promise<void>((r) => app.process().once("exit", () => r()));
const unsavedDialog = (x: Launched) => x.page.getByRole("dialog").filter({ hasText: "Save changes to" });

/** Ændring og lukning i samme kald i hovedprocessen: lukningen kommer 0 ms efter, at siden er blevet ugemt. */
async function changeThenCloseAtOnce(app: ElectronApplication, how: "close" | "quit") {
  return app.evaluate(async ({ app: electronApp, BrowserWindow }, how) => {
    const w = BrowserWindow.getAllWindows()[0];
    const dirty = await w.webContents.executeJavaScript(
      `window.__folioTest.addTestHighlight(0).then(() => new Promise((r) => { const t0 = Date.now(); const t = () => { if (window.__folioTest.getState().dirty) r(true); else if (Date.now() - t0 > 3000) r(false); else setTimeout(t, 1); }; t(); }))`,
    );
    if (how === "close") w.close();
    else electronApp.quit();
    return { dirty };
  }, how);
}

test(`E9 stram: lukning 0 ms efter ændringen viser altid «Save changes to …?» (${N} friske starter)`, async () => {
  test.setTimeout(60_000 + N * 15_000);
  const fails: string[] = [];
  for (let k = 1; k <= N; k++) {
    l = await openCopy("k18-stram.pdf");
    const r = await changeThenCloseAtOnce(l.app, "close");
    const shown = await unsavedDialog(l).waitFor({ state: "visible", timeout: 5000 }).then(() => true, () => false);
    const windows = await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length).catch(() => 0);
    if (!r.dirty || !shown || windows !== 1) fails.push(`kørsel ${k}: sidens dirty ${r.dirty}, dialog ${shown}, vinduer ${windows}`);
    await closeApp(l);
    l = null;
  }
  console.log("K18-E9-STRAM", JSON.stringify({ N, fails }));
  expect(fails).toEqual([]);
});

test("E9: Cancel beholder vinduet, Don't save lukker; rent vindue lukker straks uden dialog", async () => {
  l = await openCopy("k18-valg.pdf");
  await changeThenCloseAtOnce(l.app, "close");
  await expect(unsavedDialog(l)).toBeVisible();
  await unsavedDialog(l).getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(unsavedDialog(l)).toBeHidden();
  // Ny lukning efter Cancel får en ny anmodning og viser dialogen igen.
  await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await expect(unsavedDialog(l)).toBeVisible();
  const gone = exited(l.app);
  await unsavedDialog(l).getByRole("button", { name: /Don.t save/ }).click();
  await gone;
  l = null;

  // Rent vindue: lukker uden dialog inden for 3 s.
  l = await openCopy("k18-rent.pdf");
  const gone2 = exited(l.app);
  const t0 = Date.now();
  await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await gone2;
  expect(Date.now() - t0).toBeLessThan(3000);
  l = null;
});

test("Opus-fund: afbrudt app.quit() (Cmd+Q) nulstiller «quitting»; anden instans fokuserer i stedet for at genstarte", async () => {
  l = await openCopy("k18-quit.pdf");
  await l.app.evaluate(({ app }) => {
    const g = globalThis as unknown as { __k18Relaunch: number };
    g.__k18Relaunch = 0;
    app.relaunch = () => { g.__k18Relaunch++; };
  });
  const r = await changeThenCloseAtOnce(l.app, "quit");
  expect(r.dirty).toBe(true);
  await expect(unsavedDialog(l)).toBeVisible();
  await unsavedDialog(l).getByRole("button", { name: "Cancel", exact: true }).click();
  const relaunches = await l.app.evaluate(({ app }) => {
    app.emit("second-instance", {}, [process.execPath], process.cwd());
    return (globalThis as unknown as { __k18Relaunch: number }).__k18Relaunch;
  });
  expect(relaunches).toBe(0);
  expect(await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  // Opus-fund B: Cmd+Q igen og «Don't save» afslutter hele appen.
  await l.app.evaluate(({ app }) => app.quit());
  await expect(unsavedDialog(l)).toBeVisible();
  const gone = exited(l.app);
  await unsavedDialog(l).getByRole("button", { name: /Don.t save/ }).click();
  await gone;
  l = null;
});

test("Opus-fund A: en blokeret navigation slår ikke vagten fra", async () => {
  l = await openCopy("k18-nav.pdf");
  await l.page.evaluate(() => { location.href = "https://example.com/"; });
  await l.page.waitForTimeout(800);
  expect(await l.page.evaluate(() => window.__folioTest!.getState().name)).toBe("k18-nav.pdf");
  await changeThenCloseAtOnce(l.app, "close");
  // Playwrights locator venter på den blokerede navigation, der aldrig afsluttes; læs derfor DOM'en direkte.
  await expect.poll(() => l!.page.evaluate(() => [...document.querySelectorAll("[role=dialog]")].some((d) => (d.textContent ?? "").includes("Save changes to"))), { timeout: 5000 }).toBe(true);
  expect(await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
});

test("Sikkerhedsnet: siden svarer ikke -> systemdialog; «Keep open» beholder vinduet, «Close anyway» lukker", async () => {
  test.setTimeout(120_000);
  l = await openCopy("k18-net.pdf", { BJPDF_TEST_CLOSE_TIMEOUT_MS: "300" });
  await l.app.evaluate(({ dialog }) => {
    const g = globalThis as unknown as { __k18Asks: string[]; __k18Answer: number };
    g.__k18Asks = []; g.__k18Answer = 0;
    dialog.showMessageBox = (async (...args: unknown[]) => {
      const opts = (args.length > 1 ? args[1] : args[0]) as { message?: string };
      g.__k18Asks.push(String(opts.message));
      return { response: g.__k18Answer, checkboxChecked: false };
    }) as typeof dialog.showMessageBox;
  });
  expect(await l.page.evaluate(() => window.__folioTest!.addTestHighlight(0))).toBe(true);
  const block = (app: ElectronApplication) => app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    void w.webContents.executeJavaScript("{ const t = Date.now(); while (Date.now() - t < 2000) {} } true");
    await new Promise((r) => setTimeout(r, 100));
    w.close();
  });
  // «Keep open»
  await block(l.app);
  await l.page.waitForTimeout(2500);
  const asks = await l.app.evaluate(() => (globalThis as unknown as { __k18Asks: string[] }).__k18Asks);
  expect(asks).toHaveLength(1);
  expect(asks[0]).toContain("not responding");
  expect(await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  await expect(unsavedDialog(l)).toBeHidden(); // sent svar på en afsluttet anmodning viser ingen dialog
  // Normal lukning bagefter virker stadig.
  await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await expect(unsavedDialog(l)).toBeVisible();
  await unsavedDialog(l).getByRole("button", { name: "Cancel", exact: true }).click();
  // «Close anyway»
  await l.app.evaluate(() => { (globalThis as unknown as { __k18Answer: number }).__k18Answer = 1; });
  const gone = exited(l.app);
  await block(l.app);
  await gone;
  l = null;
});

test("Sikkerhedsnet: svarer siden, mens systemdialogen er åben, lukkes den, og sidens «Save changes to …?» vises", async () => {
  l = await openCopy("k18-sent.pdf", { BJPDF_TEST_CLOSE_TIMEOUT_MS: "300" });
  await l.app.evaluate(({ dialog }) => {
    const g = globalThis as unknown as { __k18Aborted: number };
    g.__k18Aborted = 0;
    dialog.showMessageBox = ((...args: unknown[]) => {
      const opts = (args.length > 1 ? args[1] : args[0]) as { signal?: AbortSignal; cancelId?: number };
      return new Promise((resolve) => {
        opts.signal?.addEventListener("abort", () => { g.__k18Aborted++; resolve({ response: opts.cancelId ?? 0, checkboxChecked: false }); });
      });
    }) as typeof dialog.showMessageBox;
  });
  expect(await l.page.evaluate(() => window.__folioTest!.addTestHighlight(0))).toBe(true);
  await l.app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    void w.webContents.executeJavaScript("{ const t = Date.now(); while (Date.now() - t < 1500) {} } true");
    await new Promise((r) => setTimeout(r, 100));
    w.close();
  });
  await expect(unsavedDialog(l)).toBeVisible({ timeout: 10_000 });
  expect(await l.app.evaluate(() => (globalThis as unknown as { __k18Aborted: number }).__k18Aborted)).toBe(1);
  expect(await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
});

test("Genindlæsning og nedbrud: efter genindlæsning spørger vagten stadig; nedbrudt side lukker straks", async () => {
  l = await openCopy("k18-reload.pdf");
  const file = (await l.page.evaluate(() => window.__folioTest!.getState().path))!;
  await l.page.reload();
  await l.page.waitForFunction(() => !!window.__folioTest, null, { timeout: 30_000 });
  if ((await l.page.evaluate(() => window.__folioTest!.getState().name)) !== "k18-reload.pdf") {
    await l.page.evaluate((p) => window.__folioTest!.openPath(p), file);
  }
  await waitForDocument(l.page, "k18-reload.pdf");
  await changeThenCloseAtOnce(l.app, "close");
  await expect(unsavedDialog(l)).toBeVisible();
  await unsavedDialog(l).getByRole("button", { name: "Cancel", exact: true }).click();
  // Nedbrud: ingen side at spørge, vinduet lukker straks.
  const gone = exited(l.app);
  const t0 = Date.now();
  await l.app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    const crashed = new Promise((r) => w.webContents.once("render-process-gone", r));
    w.webContents.forcefullyCrashRenderer();
    await crashed;
    w.close();
  });
  await gone;
  expect(Date.now() - t0).toBeLessThan(3000);
  l = null;
});

test("Afbrudt quit og anden instans: dialogen bliver stående; næste rene quit afslutter appen", async () => {
  l = await openCopy("k18-anden.pdf");
  const other = path.join(tmpDir("folio-k18-"), "k18-anden-2.pdf");
  fs.copyFileSync(FIX("small.pdf"), other);
  await changeThenCloseAtOnce(l.app, "close");
  await expect(unsavedDialog(l)).toBeVisible();
  // En anden instans med en fil, mens lukkedialogen står åben, må ikke fjerne den.
  await l.app.evaluate(({ app }, f) => { app.emit("second-instance", {}, [process.execPath, f], process.cwd()); }, other);
  await l.page.waitForTimeout(800);
  await expect(unsavedDialog(l)).toBeVisible();
  // Endnu et klik på krydset sender samme anmodning igen; dialogen er der stadig.
  await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await l.page.waitForTimeout(300);
  await expect(unsavedDialog(l)).toBeVisible();
  await unsavedDialog(l).getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(unsavedDialog(l)).toBeHidden();
  // Fortryd ændringen, så dokumentet er rent; et rent app.quit() afslutter appen (quitting sad ikke fast).
  await l.page.evaluate(() => window.__folioTest!.undo());
  await expect.poll(async () => (await l!.page.evaluate(() => window.__folioTest!.getState().dirty)), { timeout: 5000 }).toBe(false);
  const gone = exited(l.app);
  await l.app.evaluate(({ app }) => app.quit());
  await gone;
  l = null;
});
