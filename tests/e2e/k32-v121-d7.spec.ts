// v1.21 K32: Esters fund D7 (Esc i lukkedialogen) og gemte udkast.
import { test, expect } from "playwright/test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { closeApp, launch, tmpDir, waitForDocument, type Launched } from "./helpers";

let l: Launched | null = null;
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
  const file = path.join(tmpDir(), "v121.pdf");
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  return file;
}
async function open(): Promise<void> {
  const file = await pdf();
  l = await launch(tmpDir("folio-profile-"));
  expect(await l.page.evaluate((p) => window.__folioTest!.openPath(p), file)).toBe(true);
  await waitForDocument(l.page, path.basename(file));
  expect((await l.page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
}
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

test("D7: Esc i «Save changes» lukker dialogen og bevarer tekstfeltet med den afviste tekst", async () => {
  await open();
  const long = await rejectAtBottom();
  await closeWindow();
  await expect(dialog()).toBeVisible();
  // Dialogen har fokus og tastaturet; feltet står stadig åbent bag den.
  await expect(l!.page.getByTestId("unsaved-cancel")).toBeFocused();
  await expect(area()).toHaveValue(long);
  // Taster, mens dialogen er åben, ændrer ikke teksten i feltet.
  await l!.page.keyboard.type("zzz");
  await l!.page.keyboard.press("Backspace");
  await expect(area()).toHaveValue(long);
  await l!.page.keyboard.press("Escape");
  await expect(dialog()).toHaveCount(0);
  await expect(area()).toHaveValue(long);
  await expect(area()).toBeFocused();
  expect(await dirty()).toBe(false);
  // v1.22: Esc lige efter, at dialogen blev lukket, ignoreres (dobbelttryk/holdt tast). Et bevidst Esc lidt efter annullerer som før.
  await l!.page.waitForTimeout(600);
  await l!.page.keyboard.press("Escape");
  await expect(area()).toHaveCount(0);
  expect(l!.app.windows().length).toBe(1);
});

test("D7: Cancel i «Save changes» bevarer tekstfeltet med den afviste tekst", async () => {
  await open();
  const long = await rejectAtBottom();
  await closeWindow();
  await expect(dialog()).toBeVisible();
  await dialog().getByTestId("unsaved-cancel").click();
  await expect(dialog()).toHaveCount(0);
  await expect(area()).toHaveValue(long);
  expect(await dirty()).toBe(false);
});

test("D7: Esc i «Save changes» med gyldig, ikke gemt tekst i feltet bevarer teksten, og Save tager den med", async () => {
  await open();
  await openAt("Et afsnit");
  await l!.page.keyboard.press("Control+End");
  await l!.page.keyboard.type(" Tilføjet.");
  await closeWindow();
  await expect(dialog()).toBeVisible();
  await expect(area()).toHaveValue("Et afsnit øverst på siden. Tilføjet.");
  await l!.page.keyboard.press("Escape");
  await expect(dialog()).toHaveCount(0);
  await expect(area()).toHaveValue("Et afsnit øverst på siden. Tilføjet.");
  await closeWindow();
  await expect(dialog()).toBeVisible();
  await dialog().getByTestId("unsaved-save").click();
  const ow = l!.page.getByRole("button", { name: /^Overwrite$/i });
  await expect(ow).toBeVisible();
  await ow.click();
  await expect.poll(() => l!.app.windows().length, { timeout: 30_000 }).toBe(0);
});

test("D7: Save i «Save changes» efter afvist rettelse bliver i dokumentet og bevarer teksten", async () => {
  await open();
  const long = await rejectAtBottom();
  await closeWindow();
  await expect(dialog()).toBeVisible();
  await dialog().getByTestId("unsaved-save").click();
  const ow = l!.page.getByRole("dialog", { name: /^Overwrite/ }).getByRole("button", { name: /^Overwrite$/i });
  await expect(ow).toBeVisible();
  await ow.click();
  await expect(l!.page.getByText("teksten i redigeringsfeltet er ikke lagt ind").first()).toBeVisible();
  await expect(dialog()).toHaveCount(0);
  await expect(area()).toHaveValue(long);
  await expect(area()).toBeFocused();
  expect(l!.app.windows().length).toBe(1);
});

// v1.21 (Opus runde 4, P2-1): afvisningen kommer først, efter at lukkedialogen er vist.
// Svar fra redigerings-workeren holdes tilbage, indtil dialogen står åben.
test("P2-1: felt, der åbnes igen bag «Save changes», får fokus, når Esc lukker dialogen", async () => {
  const file = await pdf();
  l = await launch(tmpDir("folio-profile-"));
  const page = l.page;
  await page.evaluate(() => {
    const w = window as unknown as { __hold: boolean; __held: (() => void)[] };
    const Orig = window.Worker;
    w.__hold = false;
    w.__held = [];
    window.Worker = class extends Orig {
      constructor(url: string | URL, opts?: WorkerOptions) {
        super(url, opts);
        const edit = String(url).includes("editWorker");
        const add = this.addEventListener.bind(this);
        this.addEventListener = ((type: string, cb: EventListenerOrEventListenerObject, o?: boolean | AddEventListenerOptions) => {
          if (type === "message" && edit && typeof cb === "function") {
            const wrapped = (e: Event) => {
              if (w.__hold) w.__held.push(() => cb.call(this, e));
              else cb.call(this, e);
            };
            return add(type, wrapped, o);
          }
          return add(type, cb, o);
        }) as typeof this.addEventListener;
      }
    } as typeof Worker;
  });
  expect(await page.evaluate((p) => window.__folioTest!.openPath(p), file)).toBe(true);
  await waitForDocument(page, path.basename(file));
  expect((await page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
  const countBefore = (await objects()).length;
  const long = await rejectAtBottomFor(page);
  // Ny rettelse, hvis svar holdes tilbage: feltet lukkes, og svaret (afvisning) kommer senere.
  await page.evaluate(() => {
    (window as unknown as { __hold: boolean }).__hold = true;
  });
  await page.keyboard.press("Control+Enter");
  await expect(area()).toHaveCount(0);
  await closeWindow();
  await expect(dialog()).toBeVisible();
  await page.evaluate(() => {
    const w = window as unknown as { __hold: boolean; __held: (() => void)[] };
    w.__hold = false;
    w.__held.splice(0).forEach((f) => f());
  });
  // Feltet åbnes igen med teksten, mens dialogen er åben, og dialogen beholder fokus.
  await expect(area()).toHaveValue(long);
  await expect(l.page.getByTestId("unsaved-cancel")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog()).toHaveCount(0);
  await expect(area()).toHaveValue(long);
  await expect(area()).toBeFocused();
  // Backspace redigerer teksten i feltet i stedet for at slette afsnittet.
  await page.keyboard.press("Backspace");
  await expect(area()).toHaveValue(long.slice(0, -1));
  expect((await objects()).length).toBe(countBefore);
});

async function rejectAtBottomFor(page: Launched["page"]): Promise<string> {
  await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  const list = (await page.evaluate(() => window.__folioTest!.edit.listObjects(1))).filter((o) => o.type === "text");
  const o = list.find((x) => x.text!.startsWith("Dette"))!;
  const [x0, y0, x1, y1] = o.bounds;
  await page.evaluate(({ x, y }) => window.__folioTest!.edit.selectAt(1, x, y), { x: x0 + (x1 - x0) / 4, y: (y0 + y1) / 2 });
  await page.keyboard.press("Enter");
  await expect(area()).toBeFocused();
  const long = (await area().inputValue()) + "\n" + "x\n".repeat(30);
  await area().fill(long);
  await page.keyboard.press("Control+Enter");
  await expect(page.getByText("ud over bundmargenen").first()).toBeVisible();
  await expect(area()).toHaveValue(long);
  return long;
}
