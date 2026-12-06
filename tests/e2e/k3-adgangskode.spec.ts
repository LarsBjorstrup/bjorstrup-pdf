// Kriterie 3: adgangskodebeskyttede PDF'er (forkert kode, nyt forsøg, annullering, eksport).
import { test, expect } from "playwright/test";
import path from "node:path";
import { FIX, PASSWORD, launch, waitForDocument, waitForView, state, closeApp, tmpDir, inspectPdf, needsPassword, count, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

test("forkert kode giver ny chance, annullering går til biblioteket uden fejl", async () => {
  l = await launch(tmpDir());
  void l.page.evaluate((p) => window.__folioTest!.openPath(p), FIX("password.pdf"));
  const dlg = l.page.getByRole("dialog", { name: "Password required" });
  await expect(dlg).toBeVisible();
  await dlg.locator("input[type=password]").fill("forkert");
  await dlg.getByRole("button", { name: "Open" }).click();
  await expect(dlg.getByText("Incorrect password, try again.")).toBeVisible();
  await dlg.getByRole("button", { name: "Cancel" }).click();
  await expect(dlg).toBeHidden();
  await waitForView(l.page, "library");
  expect(l.logs.filter((x) => x.startsWith("[pageerror]"))).toEqual([]);
});

test("rigtig kode åbner; eksport med noter og oplyst beskyttelse", async () => {
  const dir = tmpDir();
  l = await launch(tmpDir());
  void l.page.evaluate((p) => window.__folioTest!.openPath(p), FIX("password.pdf"));
  const dlg = l.page.getByRole("dialog", { name: "Password required" });
  await dlg.locator("input[type=password]").fill(PASSWORD);
  await dlg.getByRole("button", { name: "Open" }).click();
  await waitForDocument(l.page, "password.pdf");
  expect((await state(l.page)).encrypted).toBe(true);
  expect(await l.page.evaluate(() => window.__folioTest!.addTestInk(0))).toBe(true);
  const out = path.join(dir, "beskyttet-eksport.pdf");
  const o = await l.page.evaluate((p) => window.__folioTest!.exportTo(p), out);
  expect(o.result.ok).toBe(true);
  const prot = await needsPassword(out);
  console.log(`ADGANGSKODE: eksporten kræver stadig kode: ${prot} (outputProtected=${o.outputProtected})`);
  expect(o.outputProtected).toBe(prot);
  const info = await inspectPdf(out, prot ? PASSWORD : undefined);
  expect(count(info.annots, "Ink")).toBe(1);
  // Gentaget eksport må heller ikke fejle
  const out2 = path.join(dir, "beskyttet-eksport2.pdf");
  expect((await l.page.evaluate((p) => window.__folioTest!.exportTo(p), out2)).result.ok).toBe(true);
  expect(count((await inspectPdf(out2, prot ? PASSWORD : undefined)).annots, "Ink")).toBe(1);
});
