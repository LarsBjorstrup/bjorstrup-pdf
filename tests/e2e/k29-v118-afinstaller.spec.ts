// v1.18 K29: Afinstaller Bjorstrup-PDF inde fra About-dialogen (installeret-flow m. advarsel ved ugemte ændringer + portable-flow m. filsti).
import { test, expect } from "playwright/test";
import { copyFileSync } from "node:fs";
import path from "node:path";
import { FIX, closeApp, launch, tmpDir, waitForDocument, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => {
  await closeApp(l);
  l = null;
});

test("v1.18: Afinstaller i installeret udgave viser dansk bekræftelsesdialog, advarer om ugemte ændringer og starter uninstaller (mock i testtilstand)", async () => {
  const dir = tmpDir();
  const file = path.join(dir, "01-almindelig-tekst.pdf");
  copyFileSync(FIX("korpus/01-almindelig-tekst.pdf"), file);
  l = await launch(tmpDir("folio-profile-"), [], { BJPDF_TEST_UNINSTALL_MODE: "installed" });
  const page = l.page;

  // Åbn et dokument og lav en ugemt ændring, så dirty=true
  expect(await page.evaluate((p) => window.__folioTest!.openPath(p), file)).toBe(true);
  await waitForDocument(page, path.basename(file));
  await page.locator(".mode-switch").getByRole("button", { name: "Rediger" }).click();
  await expect(page.locator(".tool-pill")).toBeVisible();
  expect(await page.evaluate(() => window.__folioTest!.edit.addText(1, 90, 500, "Ugemt tekst", 16, [31, 29, 26, 255]))).toBeTruthy();
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());

  // Åbn «About Bjorstrup-PDF» via More-menuen
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "About Bjorstrup-PDF" }).click();

  // Kun ét sted: knappen «Afinstaller Bjorstrup-PDF…» i «Program»-sektionen
  const uninstallBtn = page.getByRole("button", { name: "Afinstaller Bjorstrup-PDF…" });
  await expect(uninstallBtn).toHaveCount(1);
  await uninstallBtn.click();

  // Bekræftelsesdialogen viser dansk tekst og advarsel om ugemte ændringer
  await expect(page.getByRole("heading", { name: "Afinstaller Bjorstrup-PDF" })).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("ugemte ændringer");

  // Klik «Afinstaller nu» -> kalder IPC.uninstallApp sikkert i testtilstand og viser bekræftelses-toast
  await page.getByRole("button", { name: "Afinstaller nu" }).click();
  await expect(page.locator(".toast")).toContainText("Afinstallationsprogrammet er startet.");
});

test("v1.18: Afinstaller i portable-udgaven viser tydelig dansk besked og filsti uden at starte uninstaller", async () => {
  l = await launch(tmpDir("folio-profile-"), [], {
    BJPDF_TEST_UNINSTALL_MODE: "portable",
    PORTABLE_EXECUTABLE_FILE: "D:\\Tools\\Bjorstrup-PDF-1.0.18-portable.exe",
  });
  const page = l.page;

  const dir = tmpDir();
  const file = path.join(dir, "01-almindelig-tekst.pdf");
  copyFileSync(FIX("korpus/01-almindelig-tekst.pdf"), file);
  expect(await page.evaluate((p) => window.__folioTest!.openPath(p), file)).toBe(true);
  await waitForDocument(page, path.basename(file));
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "About Bjorstrup-PDF" }).click();

  await page.getByRole("button", { name: "Afinstaller Bjorstrup-PDF…" }).click();
  await expect(page.getByRole("heading", { name: "Afinstaller Bjorstrup-PDF" })).toBeVisible();
  await expect(page.getByText(/portable-udgaven/i)).toBeVisible();
  await expect(page.getByTestId("portable-uninstall-path")).toContainText("Bjorstrup-PDF-1.0.18-portable.exe");
  await expect(page.getByRole("button", { name: "Afinstaller nu" })).toHaveCount(0);
  await page.getByRole("button", { name: "Forstået" }).click();
});
