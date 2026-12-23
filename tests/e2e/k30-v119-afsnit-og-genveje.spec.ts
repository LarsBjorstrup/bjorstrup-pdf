// v1.19 K30: afsnitsredigering i den rigtige app – ombrydning, skub, Ctrl+A/C/X/V/Z/Y i feltet, fortryd, Gem, bundmargen.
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

const P1 = [
  "Dette er det første afsnit i dokumentet, og det handler om, hvordan",
  "tekst skal kunne redigeres uden at resten af siden bliver ødelagt.",
  "Når en sætning bliver længere, skal de følgende linjer flytte med",
  "ned, så intet ligger oven i noget andet.",
];
const P2 = "Andet afsnit står lige nedenunder og skal skubbes ned.";
const OUT = process.env.BJPDF_TESTPDF_DIR;

async function setup(y = 760): Promise<{ file: string }> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  P1.forEach((t, i) => page.drawText(t, { x: 72, y: y - i * 14.3, size: 11, font }));
  page.drawText(P2, { x: 72, y: y - 4 * 14.3 - 12, size: 11, font });
  const file = path.join(tmpDir(), "afsnit.pdf");
  writeFileSync(file, await doc.save({ useObjectStreams: false }));
  l = await launch(tmpDir("folio-profile-"));
  expect(await l.page.evaluate((p) => window.__folioTest!.openPath(p), file)).toBe(true);
  await waitForDocument(l.page, "afsnit.pdf");
  expect((await l.page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);
  return { file };
}
const objects = async () => {
  await l!.page.evaluate(() => window.__folioTest!.edit.waitIdle());
  const list = await l!.page.evaluate(() => window.__folioTest!.edit.listObjects(1));
  return (list as ((typeof list)[number] & { matrix: number[] })[]).filter((o) => o.type === "text");
};
const text = async () =>
  (await objects())
    .sort((a, b) => Math.round(b.matrix![5]) - Math.round(a.matrix![5]) || a.matrix![4] - b.matrix![4])
    .map((o) => o.text)
    .join(" ")
    .replace(/\s+/g, " ");
const y2 = async () => (await objects()).find((o) => o.text!.startsWith("Andet afsnit"))!.matrix![5];
async function openEditor() {
  const o = (await objects()).find((x) => x.text!.startsWith("tekst skal"))!;
  const [x0, y0, x1, y1] = o.bounds;
  await l!.page.evaluate(({ x, y }) => window.__folioTest!.edit.selectAt(1, x, y), { x: (x0 + x1) / 2, y: (y0 + y1) / 2 });
  await l!.page.keyboard.press("Enter");
  const area = l!.page.locator("textarea.bjpdf-edit-text-area");
  await expect(area).toBeVisible();
  await expect(area).toBeFocused();
  return area;
}
const selection = () =>
  l!.page.evaluate(() => {
    const a = document.activeElement as HTMLTextAreaElement;
    return [a.selectionStart, a.selectionEnd, a.value.length] as const;
  });
const clipboard = () => l!.app.evaluate(({ clipboard: c }) => c.readText());

test("Ctrl+A/C/X/V/Z/Y virker i tekstfeltet, og indsat lang sætning ombrydes og skubber næste afsnit", async () => {
  const { file } = await setup();
  const page = l!.page;
  const startText = await text();
  const startY = await y2();
  const area = await openEditor();
  const original = await area.inputValue();
  expect(original).toBe(P1.join(" "));
  if (OUT) await page.screenshot({ path: path.join(OUT, "ui-1-felt-aabent.png") });

  await page.keyboard.press("Control+a");
  expect(await selection()).toEqual([0, original.length, original.length]);
  await page.keyboard.press("Control+c");
  expect(await clipboard()).toBe(original);
  await page.keyboard.press("Control+x");
  expect(await area.inputValue()).toBe("");
  expect(await clipboard()).toBe(original);
  await page.keyboard.press("Control+v");
  expect(await area.inputValue()).toBe(original);
  await page.keyboard.press("Control+z");
  expect(await area.inputValue()).toBe("");
  await page.keyboard.press("Control+y");
  expect(await area.inputValue()).toBe(original);
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+Shift+z");
  expect(await area.inputValue()).toBe(original);
  // Navigation og sletning bliver i feltet (ingen objekter flyttes eller slettes).
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Delete");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  expect(await area.inputValue()).toBe(original);

  // Indsæt en lang sætning fra udklipsholderen midt i afsnittet.
  const long = "Denne ekstra lange sætning er sat ind fra udklipsholderen med æøå og ÆØÅ, og den skal få resten af afsnittet til at flytte pænt ned. ";
  await l!.app.evaluate(({ clipboard: c }, t) => c.writeText(t), long);
  const at = original.indexOf("Når en");
  await area.evaluate((el, p) => (el as HTMLTextAreaElement).setSelectionRange(p, p), at);
  await page.keyboard.press("Control+v");
  const want = original.slice(0, at) + long + original.slice(at);
  expect(await area.inputValue()).toBe(want);
  if (OUT) await page.screenshot({ path: path.join(OUT, "ui-2-under-redigering.png") });
  await page.keyboard.press("Control+Enter");
  await expect(area).toHaveCount(0);
  expect(await text()).toBe(want + " " + P2);
  expect(await y2()).toBeLessThan(startY - 20);
  await page.waitForTimeout(800);
  if (OUT) await page.screenshot({ path: path.join(OUT, "ui-3-efter.png") });

  // Fortryd og gentag i ét trin.
  await page.keyboard.press("Control+z");
  expect(await text()).toBe(startText);
  expect(await y2()).toBeCloseTo(startY, 2);
  await page.keyboard.press("Control+y");
  expect(await text()).toBe(want + " " + P2);

  // Gem og genåbn: samme tekst i filen.
  await page.keyboard.press("Control+s");
  await page.getByRole("button", { name: /^Overwrite$/i }).click();
  await expect.poll(async () => (await page.evaluate(() => window.__folioTest!.getState())).dirty, { timeout: 30_000 }).toBe(false);
  await closeApp(l);
  l = await launch(tmpDir("folio-profile-"));
  await l.page.evaluate((p) => window.__folioTest!.openPath(p), file);
  await waitForDocument(l.page, "afsnit.pdf");
  await l.page.evaluate(() => window.__folioTest!.edit.enter());
  expect(await text()).toBe(want + " " + P2);
});

test("Ctrl+Y og Ctrl+Shift+Z gentager i feltet; feltet kan åbnes straks efter gem", async () => {
  await setup();
  const page = l!.page;
  let area = await openEditor();
  const original = await area.inputValue();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" Slut.");
  const typed = original + " Slut.";
  for (const redo of ["Control+y", "Control+Shift+Z"]) {
    for (let i = 0; i < 10 && (await area.inputValue()) !== original; i++) await page.keyboard.press("Control+z");
    expect(await area.inputValue()).toBe(original);
    for (let i = 0; i < 10 && (await area.inputValue()) !== typed; i++) await page.keyboard.press(redo);
    expect(await area.inputValue()).toBe(typed);
  }
  // Gem og tryk Enter igen med det samme: motoren må ikke stoppe, og feltet viser den gemte tekst.
  await page.keyboard.press("Control+Enter");
  await page.keyboard.press("Enter");
  await l!.page.evaluate(() => window.__folioTest!.edit.waitIdle());
  if ((await area.count()) === 0) area = await openEditor();
  await expect(area).toBeVisible();
  expect(await area.inputValue()).toBe(typed);
  await page.keyboard.press("Escape");
  expect(await text()).toContain("Slut.");
});

test("Esc annullerer, Enter giver ny linje, klik udenfor gemmer", async () => {
  await setup();
  const page = l!.page;
  const start = await text();
  let area = await openEditor();
  await area.fill("Noget helt andet");
  await page.keyboard.press("Escape");
  await expect(area).toHaveCount(0);
  expect(await text()).toBe(start);

  area = await openEditor();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Ny linje efter Enter.");
  await expect(area).toBeVisible();
  await page.mouse.click(5, 300);
  await expect(area).toHaveCount(0);
  const objs = await objects();
  expect(objs.some((o) => o.text === "Ny linje efter Enter.")).toBe(true);
});

test("sidebund: dansk advarsel, feltet åbnes igen med teksten, intet ændres", async () => {
  await setup(110);
  const page = l!.page;
  const start = await text();
  const area = await openEditor();
  const long = P1.join(" ").repeat(4);
  await area.fill(long);
  await page.keyboard.press("Control+Enter");
  await expect(page.getByText("ud over bundmargenen")).toBeVisible();
  await expect(area).toBeVisible();
  expect(await area.inputValue()).toBe(long);
  if (OUT) await page.screenshot({ path: path.join(OUT, "ui-4-bundmargen.png") });
  await page.keyboard.press("Escape");
  expect(await text()).toBe(start);
});
