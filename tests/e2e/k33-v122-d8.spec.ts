// v1.22 K33: Esters fund D8 (klik på baggrunden i «Save changes»), dobbelt bundmargensbesked og småting fra Opus-review.
import { test, expect } from "playwright/test";
import { chmodSync, existsSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { closeApp, launch, tmpDir, waitForDocument, type Launched } from "./helpers";

let l: Launched | null = null;
let currentFile = "";
test.afterEach(async () => {
  await closeApp(l);
  l = null;
});

async function pdf(): Promise<string> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText("Overskrift", { x: 72, y: 780, size: 11, font });
  page.drawText("Et afsnit øverst på siden.", { x: 72, y: 700, size: 11, font });
  ["Dette afsnit står nederst på siden og har kun lidt plads", "tilbage under sig."].forEach((t, i) => page.drawText(t, { x: 72, y: 150 - i * 14, size: 11, font }));
  const file = path.join(tmpDir(), "v122.pdf");
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  return file;
}
async function open(extraEnv: Record<string, string> = {}): Promise<void> {
  const file = await pdf();
  currentFile = file;
  l = await launch(tmpDir("folio-profile-"), [], extraEnv);
  expect(await l.page.evaluate((p) => window.__folioTest!.openPath(p), file)).toBe(true);
  await waitForDocument(l.page, path.basename(file));
  expect((await l.page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
}
async function textOf(f: string): Promise<string> {
  const { execFileSync } = await import("node:child_process");
  return execFileSync("pdftotext", [f, "-"]).toString();
}
const overwriteBtn = () => l!.page.getByTestId("overwrite-confirm");
const objects = async () => {
  await l!.page.evaluate(() => window.__folioTest!.edit.waitIdle());
  const list = await l!.page.evaluate(() => window.__folioTest!.edit.listObjects(1));
  return list.filter((o) => o.type === "text");
};
const area = () => l!.page.locator("textarea.bjpdf-edit-text-area");
const dialog = () => l!.page.locator('[aria-modal="true"]');
const dirty = () => l!.page.evaluate(() => window.__folioTest!.getState().dirty);
async function openAt(start: string) {
  const o = (await objects()).find((x) => x.text!.startsWith(start))!;
  const [x0, y0, x1, y1] = o.bounds;
  await l!.page.evaluate(({ x, y }) => window.__folioTest!.edit.selectAt(1, x, y), { x: x0 + (x1 - x0) / 4, y: (y0 + y1) / 2 });
  await l!.page.keyboard.press("Enter");
  await expect(area()).toBeFocused();
  return area();
}
async function validChange(): Promise<string> {
  await openAt("Et afsnit");
  await l!.page.keyboard.press("Control+End");
  await l!.page.keyboard.type(" Tilføjet.");
  const v = "Et afsnit øverst på siden. Tilføjet.";
  await expect(area()).toHaveValue(v);
  return v;
}
async function rejectAtBottom(): Promise<string> {
  const field = await openAt("Dette");
  const long = (await field.inputValue()) + "\nx".repeat(30);
  await field.fill(long);
  await l!.page.keyboard.press("Control+Enter");
  await expect(l!.page.getByText("ud over bundmargenen").first()).toBeVisible();
  await expect(area()).toHaveValue(long);
  return long;
}
const closeWindow = () => l!.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
async function clickBackdrop(): Promise<void> {
  const bb = (await l!.page.locator(".modal-backdrop").first().boundingBox())!;
  await l!.page.mouse.click(bb.x + 10, bb.y + bb.height / 2);
}

type Way = "baggrund" | "Esc" | "X" | "Cancel";
async function dismiss(way: Way): Promise<void> {
  if (way === "baggrund") await clickBackdrop();
  else if (way === "Esc") await l!.page.keyboard.press("Escape");
  else if (way === "X") await dialog().getByRole("button", { name: "Close" }).click();
  else await dialog().getByTestId("unsaved-cancel").click();
}

for (const kind of ["gyldig", "afvist"] as const) {
  for (const way of ["baggrund", "Esc", "X", "Cancel"] as const) {
    test("D8: " + kind + " tekst i åbent felt – «Save changes» lukket med " + way + " bevarer feltet, teksten og fokus", async () => {
      await open();
      const text = kind === "gyldig" ? await validChange() : await rejectAtBottom();
      const before = (await objects()).length;
      await closeWindow();
      await expect(dialog()).toBeVisible();
      await expect(area()).toHaveValue(text);
      await dismiss(way);
      await expect(dialog()).toHaveCount(0);
      await l!.page.waitForTimeout(300);
      await expect(area()).toHaveCount(1);
      await expect(area()).toHaveValue(text);
      await expect(area()).toBeFocused();
      expect(await dirty()).toBe(false);
      // Backspace retter i feltet og sletter ikke afsnittet.
      await l!.page.keyboard.press("Backspace");
      await expect(area()).toHaveValue(text.slice(0, -1));
      expect((await objects()).length).toBe(before);
      expect(l!.app.windows().length).toBe(1);
    });
  }
}

test("Dobbelt besked: «Save» på afvist sidebundsrettelse viser kun én besked om teksten", async () => {
  await open();
  const long = await rejectAtBottom();
  // Vent til den første bundmargensbesked er væk.
  await expect(l!.page.getByText("ud over bundmargenen")).toHaveCount(0, { timeout: 15_000 });
  await closeWindow();
  await expect(dialog()).toBeVisible();
  await dialog().getByTestId("unsaved-save").click();
  const ow = l!.page.getByRole("dialog", { name: /^Overwrite/ }).getByRole("button", { name: /^Overwrite$/i });
  await expect(ow).toBeVisible();
  await ow.click();
  await expect(l!.page.getByText("teksten i redigeringsfeltet er ikke lagt ind").first()).toBeVisible();
  await l!.page.waitForTimeout(500);
  // v1.22 (runde 2, P3-5): årsagen står nu i den ene samlede besked, men kun én gang (ingen dublet).
  await expect(l!.page.getByText("ud over bundmargenen")).toHaveCount(1);
  await expect(l!.page.locator(".toast")).toHaveCount(1);
  await expect(l!.page.getByText("teksten i redigeringsfeltet er ikke lagt ind")).toHaveCount(1);
  await expect(l!.page.getByText(/^Saved /)).toHaveCount(0);
  await expect(dialog()).toHaveCount(0);
  await expect(area()).toHaveValue(long);
  await expect(area()).toBeFocused();
  expect(await dirty()).toBe(false);
});

test("Save → Overwrite → Cancel lægger ikke en gyldig tekst i feltet ind i dokumentet", async () => {
  await open();
  const text = await validChange();
  await closeWindow();
  await expect(dialog()).toBeVisible();
  await dialog().getByTestId("unsaved-save").click();
  const cancel = l!.page.getByRole("dialog", { name: /^Overwrite/ }).getByTestId("overwrite-cancel");
  await expect(cancel).toBeVisible();
  await cancel.click();
  await expect(l!.page.getByRole("dialog", { name: /^Overwrite/ })).toHaveCount(0);
  await l!.page.waitForTimeout(300);
  // Lukkedialogen står stadig, og feltet står åbent bag den med teksten.
  await expect(dialog()).toHaveCount(1);
  await expect(area()).toHaveValue(text);
  expect(await dirty()).toBe(false);
  await l!.page.keyboard.press("Escape");
  await expect(dialog()).toHaveCount(0);
  await expect(area()).toHaveValue(text);
  await expect(area()).toBeFocused();
  expect(await dirty()).toBe(false);
});

test("Holdt Esc (gentagelse) lige efter lukket dialog kasserer ikke teksten i feltet", async () => {
  await open();
  const text = await validChange();
  await closeWindow();
  await expect(dialog()).toBeVisible();
  await l!.page.keyboard.press("Escape");
  await expect(dialog()).toHaveCount(0);
  await expect(area()).toBeFocused();
  // Esc holdes nede: Playwright sender repeat: true på gentagne keydown.
  await l!.page.keyboard.down("Escape");
  await l!.page.keyboard.down("Escape");
  await l!.page.keyboard.down("Escape");
  await l!.page.waitForTimeout(200);
  await expect(area()).toHaveValue(text);
  // Også efter spærretiden på 400 ms må gentagelsen ikke kassere teksten.
  await l!.page.waitForTimeout(500);
  await l!.page.keyboard.down("Escape");
  await l!.page.keyboard.up("Escape");
  await l!.page.waitForTimeout(200);
  await expect(area()).toHaveValue(text);
  // Et nyt, bevidst Esc lidt efter (uden for de 400 ms) annullerer som før.
  await l!.page.waitForTimeout(600);
  await l!.page.keyboard.press("Escape");
  await expect(area()).toHaveCount(0);
});

test("Forlad Rediger med afvist tekst: Rediger bliver slået til, og teksten bliver i feltet", async () => {
  await open();
  const long = await rejectAtBottom();
  await l!.page.evaluate(() => window.__folioTest!.edit.exit());
  await l!.page.waitForTimeout(500);
  expect((await l!.page.evaluate(() => window.__folioTest!.edit.state())).active).toBe(true);
  await expect(area()).toHaveValue(long);
  await expect(l!.page.getByText("Rediger er stadig slået til").first()).toBeVisible();
  // Esc annullerer teksten; derefter kan Rediger forlades.
  await area().focus();
  await l!.page.keyboard.press("Escape");
  await expect(area()).toHaveCount(0);
  await l!.page.evaluate(() => window.__folioTest!.edit.exit());
  await expect.poll(async () => (await l!.page.evaluate(() => window.__folioTest!.edit.state())).active).toBe(false);
});

test("Forlad Rediger med gyldig tekst i åbent felt: teksten lægges ind", async () => {
  await open();
  await validChange();
  await l!.page.evaluate(() => window.__folioTest!.edit.exit());
  await expect.poll(async () => (await l!.page.evaluate(() => window.__folioTest!.edit.state())).active).toBe(false);
  // Objektlisten findes kun i Rediger: slå det til igen for at læse teksten.
  expect((await l!.page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
  expect((await objects()).some((o) => o.text!.includes("Tilføjet."))).toBe(true);
});

test("Noter mens et felt har gyldig tekst: teksten lægges ind; afvist tekst huskes og vises igen", async () => {
  await open();
  await validChange();
  await l!.page.evaluate(() => window.__folioTest!.edit.pauseForAnnotations());
  await expect.poll(async () => (await l!.page.evaluate(() => window.__folioTest!.edit.state())).paused).toBe(true);
  await l!.page.evaluate(() => window.__folioTest!.edit.resumeFromAnnotations());
  await expect.poll(async () => (await l!.page.evaluate(() => window.__folioTest!.edit.state())).paused).toBe(false);
  expect((await objects()).some((o) => (o.text ?? "").replace(/\s+/g, " ").includes("Tilføjet."))).toBe(true);

  const long = await rejectAtBottom();
  await l!.page.evaluate(() => window.__folioTest!.edit.pauseForAnnotations());
  await expect.poll(async () => (await l!.page.evaluate(() => window.__folioTest!.edit.state())).paused).toBe(true);
  await l!.page.evaluate(() => window.__folioTest!.edit.resumeFromAnnotations());
  await expect.poll(async () => (await l!.page.evaluate(() => window.__folioTest!.edit.state())).paused).toBe(false);
  await expect(area()).toHaveValue(long);
});

// ---- v1.22: dækning af Opus-gennemgangens fund ----

test("P1-1: gyldig tekst i åbent felt → «Save» → «Overwrite» gemmer teksten i filen på disk og lukker", async () => {
  await open();
  await validChange();
  await closeWindow();
  await expect(dialog()).toBeVisible();
  await dialog().getByTestId("unsaved-save").click();
  await expect(overwriteBtn()).toBeVisible();
  await overwriteBtn().click();
  await expect.poll(() => l!.app.windows().length, { timeout: 30_000 }).toBe(0);
  expect(await textOf(currentFile)).toContain("Tilføjet.");
});

test("P1-1: gyldig tekst → Esc i lukkedialogen → luk igen → «Save» → «Overwrite» gemmer teksten i filen", async () => {
  await open();
  await validChange();
  await closeWindow();
  await expect(dialog()).toBeVisible();
  await l!.page.keyboard.press("Escape");
  await expect(dialog()).toHaveCount(0);
  await closeWindow();
  await expect(dialog()).toBeVisible();
  await dialog().getByTestId("unsaved-save").click();
  await expect(overwriteBtn()).toBeVisible();
  await overwriteBtn().click();
  await expect.poll(() => l!.app.windows().length, { timeout: 30_000 }).toBe(0);
  expect(await textOf(currentFile)).toContain("Tilføjet.");
});

test("P2-1: «Save» → «Save as…» → annulleret filvælger lægger ikke teksten i feltet ind", async () => {
  await open({ BJPDF_TEST_SAVE_PATH: "annulleret" } /* ikke en gyldig absolut .pdf-sti: testkrogen svarer som en annulleret filvælger */);
  const text = await validChange();
  await closeWindow();
  await expect(dialog()).toBeVisible();
  await dialog().getByTestId("unsaved-save").click();
  await l!.page.getByTestId("overwrite-save-as").click();
  await l!.page.waitForTimeout(500);
  await expect(dialog()).toHaveCount(1);
  await expect(area()).toHaveValue(text);
  expect(await dirty()).toBe(false);
  expect(await textOf(currentFile)).not.toContain("Tilføjet.");
});

test("P2-1: «Save» → «Save as…» → valgt sti gemmer den åbne tekst i den nye fil", async () => {
  const target = path.join(tmpDir(), "kopi-v122.pdf");
  await open({ BJPDF_TEST_SAVE_PATH: target });
  await validChange();
  await closeWindow();
  await expect(dialog()).toBeVisible();
  await dialog().getByTestId("unsaved-save").click();
  await l!.page.getByTestId("overwrite-save-as").click();
  await expect.poll(() => l!.app.windows().length, { timeout: 30_000 }).toBe(0);
  expect(existsSync(target)).toBe(true);
  expect(await textOf(target)).toContain("Tilføjet.");
  expect(await textOf(currentFile)).not.toContain("Tilføjet.");
});

test("P2-1: skrivebeskyttet fil → «Save» → annulleret filvælger lægger ikke teksten i feltet ind", async () => {
  const file = await pdf();
  currentFile = file;
  chmodSync(file, 0o444);
  l = await launch(tmpDir("folio-profile-"), [], { BJPDF_TEST_SAVE_PATH: "annulleret" } /* ikke en gyldig absolut .pdf-sti: testkrogen svarer som en annulleret filvælger */);
  expect(await l.page.evaluate((p) => window.__folioTest!.openPath(p), file)).toBe(true);
  await waitForDocument(l.page, path.basename(file));
  expect((await l.page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
  const text = await validChange();
  await closeWindow();
  await expect(dialog()).toBeVisible();
  const sizeBefore = statSync(file).size;
  await dialog().getByTestId("unsaved-save").click();
  // Beskeden om skrivebeskyttelse viser, at filen faktisk blev behandlet som skrivebeskyttet.
  await expect(l!.page.getByText("read-only").first()).toBeVisible();
  await l!.page.waitForTimeout(800);
  await expect(l!.page.getByRole("dialog", { name: /^Save changes/ })).toBeVisible();
  await expect(l!.page.getByTestId("overwrite-dialog")).toHaveCount(0);
  await expect(area()).toHaveValue(text);
  expect(await dirty()).toBe(false);
  expect(statSync(file).size).toBe(sizeBefore);
});

test("P3-4: «Don’t save» med åben tekst kasserer teksten uden at røre udklipsholderen", async () => {
  await open();
  await l!.app.evaluate(({ clipboard: c }) => c.writeText("BRUGERENS UDKLIP"));
  await validChange();
  // Luk dokumentet via biblioteket, så appen bliver åben, og udklipsholderen kan læses bagefter.
  await l!.page.getByRole("button", { name: "Library", exact: true }).click();
  await expect(dialog()).toBeVisible();
  await dialog().getByTestId("unsaved-discard").click();
  await expect(dialog()).toHaveCount(0);
  await l!.page.waitForTimeout(800);
  expect(await l!.app.evaluate(({ clipboard: c }) => c.readText())).toBe("BRUGERENS UDKLIP");
  await expect(l!.page.getByText("udklipsholderen")).toHaveCount(0);
  expect(await textOf(currentFile)).not.toContain("Tilføjet.");
});

test("P2-2: afvist tekst vises igen efter noter, også når der er lavet en tegning under pausen", async () => {
  await open();
  const long = await rejectAtBottom();
  await l!.page.evaluate(() => window.__folioTest!.edit.pauseForAnnotations());
  await expect.poll(async () => (await l!.page.evaluate(() => window.__folioTest!.edit.state())).paused).toBe(true);
  expect(await l!.page.evaluate(() => window.__folioTest!.addTestInk(0))).toBe(true);
  await l!.page.evaluate(() => window.__folioTest!.edit.resumeFromAnnotations());
  await expect.poll(async () => (await l!.page.evaluate(() => window.__folioTest!.edit.state())).paused).toBe(false);
  await expect(area()).toHaveValue(long);
});

test("P3-1: to hurtige, separate Esc-tryk lige efter lukket dialog kasserer ikke teksten", async () => {
  await open();
  const text = await validChange();
  await closeWindow();
  await expect(dialog()).toBeVisible();
  await l!.page.keyboard.press("Escape");
  await expect(dialog()).toHaveCount(0);
  await l!.page.keyboard.press("Escape");
  await l!.page.waitForTimeout(200);
  await expect(area()).toHaveValue(text);
  await expect(area()).toBeFocused();
});

test("D8: klik på baggrunden over siden ved siden af «Save changes» bevarer feltet og teksten", async () => {
  await open();
  const text = await validChange();
  await closeWindow();
  await expect(dialog()).toBeVisible();
  const bb = (await l!.page.locator(".modal-backdrop").first().boundingBox())!;
  const dlg = (await dialog().boundingBox())!;
  const before = (await objects()).length;
  await l!.page.mouse.click(bb.x + bb.width / 2, Math.max(bb.y + 5, dlg.y - 20));
  await expect(dialog()).toHaveCount(0);
  await l!.page.waitForTimeout(300);
  await expect(area()).toHaveValue(text);
  await expect(area()).toBeFocused();
  expect(await dirty()).toBe(false);
  await l!.page.keyboard.press("Backspace");
  await expect(area()).toHaveValue(text.slice(0, -1));
  expect((await objects()).length).toBe(before);
});

// ---- v1.22: dækning af Opus-gennemgang runde 2 ----

test("Runde 2 P3-7: dobbeltklik på baggrunden ved «Save changes» lægger ikke teksten ind", async () => {
  await open();
  const text = await validChange();
  await closeWindow();
  await expect(dialog()).toBeVisible();
  const bb = (await l!.page.locator(".modal-backdrop").first().boundingBox())!;
  const dlg = (await dialog().boundingBox())!;
  await l!.page.mouse.dblclick(bb.x + bb.width / 2, Math.max(bb.y + 5, dlg.y - 20));
  await expect(dialog()).toHaveCount(0);
  await l!.page.waitForTimeout(400);
  await expect(area()).toHaveValue(text);
  await expect(area()).toBeFocused();
  expect(await dirty()).toBe(false);
});

test("Runde 2 P3-10: skrivebeskyttet fil viser lukkedialogen og ikke overskrivningsspørgsmålet", async () => {
  const file = await pdf();
  chmodSync(file, 0o444);
  l = await launch(tmpDir("folio-profile-"), [], { BJPDF_TEST_SAVE_PATH: "annulleret" } /* ikke en gyldig absolut .pdf-sti: testkrogen svarer som en annulleret filvælger */);
  expect(await l.page.evaluate((p) => window.__folioTest!.openPath(p), file)).toBe(true);
  await waitForDocument(l.page, path.basename(file));
  expect((await l.page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
  await validChange();
  await closeWindow();
  await expect(l!.page.getByRole("dialog", { name: /^Save changes/ })).toBeVisible();
  await dialog().getByTestId("unsaved-save").click();
  await expect(l!.page.getByText("read-only").first()).toBeVisible();
  await l!.page.waitForTimeout(500);
  await expect(l!.page.getByTestId("overwrite-dialog")).toHaveCount(0);
  await expect(l!.page.getByRole("dialog", { name: /^Save changes/ })).toBeVisible();
});

test("Runde 2 P3-2: «Save» → «Save as…» med afvist tekst skriver den nye fil og siger ikke, at intet blev skrevet forkert", async () => {
  const target = path.join(tmpDir(), "kopi-afvist.pdf");
  await open({ BJPDF_TEST_SAVE_PATH: target });
  await rejectAtBottom();
  await expect(l!.page.getByText("ud over bundmargenen")).toHaveCount(0, { timeout: 15_000 });
  await closeWindow();
  await expect(dialog()).toBeVisible();
  await dialog().getByTestId("unsaved-save").click();
  await l!.page.getByTestId("overwrite-save-as").click();
  await expect(l!.page.getByText("teksten i redigeringsfeltet er ikke lagt ind").first()).toBeVisible();
  expect(existsSync(target)).toBe(true);
  await expect(l!.page.getByText("Filen er ikke skrevet igen")).toHaveCount(0);
  await expect(l!.page.getByText("Filen er gemt, men teksten i redigeringsfeltet er ikke lagt ind").first()).toBeVisible();
});

test("Runde 2 P3-6: forlad Rediger, mens det er på pause med afvist tekst, viser teksten igen", async () => {
  await open();
  const long = await rejectAtBottom();
  await l!.page.evaluate(() => window.__folioTest!.edit.pauseForAnnotations());
  await expect.poll(async () => (await l!.page.evaluate(() => window.__folioTest!.edit.state())).paused).toBe(true);
  await l!.page.evaluate(() => window.__folioTest!.edit.exit());
  await l!.page.waitForTimeout(800);
  const st = await l!.page.evaluate(() => window.__folioTest!.edit.state());
  expect(st.active).toBe(true);
  expect(st.paused).toBe(false);
  await expect(area()).toHaveValue(long);
});

test("Runde 2 P3-4: afvist tekst på side 1 vises igen efter noter, selv om side 1 ikke er tegnet", async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p1 = doc.addPage([595, 842]);
  ["Dette afsnit står nederst på siden og har kun lidt plads", "tilbage under sig."].forEach((t, i) => p1.drawText(t, { x: 72, y: 150 - i * 14, size: 11, font }));
  for (let i = 0; i < 4; i++) doc.addPage([595, 842]).drawText("Side " + (i + 2), { x: 72, y: 700, size: 11, font });
  const file = path.join(tmpDir(), "v122-fler.pdf");
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  l = await launch(tmpDir("folio-profile-"));
  expect(await l.page.evaluate((p) => window.__folioTest!.openPath(p), file)).toBe(true);
  await waitForDocument(l.page, path.basename(file));
  expect((await l.page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
  const long = await rejectAtBottom();
  await l!.page.evaluate(() => window.__folioTest!.edit.pauseForAnnotations());
  await expect.poll(async () => (await l!.page.evaluate(() => window.__folioTest!.edit.state())).paused).toBe(true);
  await l!.page.evaluate(() => window.__folioTest!.goToPage(5));
  await expect.poll(async () => (await l!.page.evaluate(() => window.__folioTest!.getState())).page).toBe(5);
  await l!.page.waitForTimeout(500);
  expect(await l!.page.evaluate(() => window.__folioTest!.addTestInk(4))).toBe(true);
  await l!.page.evaluate(() => window.__folioTest!.edit.resumeFromAnnotations());
  await expect.poll(async () => (await l!.page.evaluate(() => window.__folioTest!.edit.state())).paused).toBe(false);
  await l!.page.waitForTimeout(500);
  await l!.page.evaluate(() => window.__folioTest!.goToPage(1));
  await expect(area()).toHaveValue(long, { timeout: 10_000 });
});

test("Runde 2 P2-1: to huskede udkast vises igen på deres egne afsnit efter noter med tegning", async () => {
  await open();
  // En gyldig rettelse først, så objekt-id'erne skifter ved sessionsskiftet efter tegningen.
  await validChange();
  await l!.page.keyboard.press("Control+Enter");
  await expect(area()).toHaveCount(0);
  await expect.poll(async () => (await objects()).some((o) => (o.text ?? "").includes("Tilføjet."))).toBe(true);
  const longA = await rejectAtBottom();
  // Åbn overskriften, mens det afviste felt står åbent: A bliver et husket udkast.
  await openAt("Overskrift");
  await l!.page.waitForTimeout(400);
  await expect(area()).toHaveValue("Overskrift");
  const longB = "Overskrift" + "\ny".repeat(60);
  await area().fill(longB);
  await l!.page.keyboard.press("Control+Enter");
  await l!.page.waitForTimeout(800);
  await expect(area()).toHaveValue(longB);
  await l!.page.evaluate(() => window.__folioTest!.edit.pauseForAnnotations());
  await expect.poll(async () => (await l!.page.evaluate(() => window.__folioTest!.edit.state())).paused).toBe(true);
  expect(await l!.page.evaluate(() => window.__folioTest!.addTestInk(0))).toBe(true);
  await l!.page.evaluate(() => window.__folioTest!.edit.resumeFromAnnotations());
  await expect.poll(async () => (await l!.page.evaluate(() => window.__folioTest!.edit.state())).paused).toBe(false);
  await expect(area()).toHaveCount(1);
  const first = await area().inputValue();
  expect([longA, longB]).toContain(first);
  await area().focus();
  await l!.page.keyboard.press("Escape");
  await expect(area()).toHaveCount(0);
  await openAt(first === longA ? "Overskrift" : "Dette");
  await l!.page.waitForTimeout(400);
  await expect(area()).toHaveValue(first === longA ? longB : longA);
});
