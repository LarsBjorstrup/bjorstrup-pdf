// v1.13 K22: indholdsredigering, levering 1 – rette tilstand (ind/ud, flyt billede, afvisninger, tagget PDF).
import { test, expect } from "playwright/test";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";
import { FIX, PASSWORD, closeApp, launch, sha256File, state, tmpDir, waitForDocument, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => {
  await closeApp(l);
  l = null;
});

function copyFixture(name: string, dir: string): string {
  const dest = path.join(dir, path.basename(name));
  copyFileSync(FIX(name), dest);
  return dest;
}
async function openDoc(app: Launched, file: string): Promise<void> {
  expect(await app.page.evaluate((p) => window.__folioTest!.openPath(p), file)).toBe(true);
  await waitForDocument(app.page, path.basename(file));
}
const enter = (app: Launched) => app.page.evaluate(() => window.__folioTest!.edit.enter());
const exit = (app: Launched) => app.page.evaluate(() => window.__folioTest!.edit.exit());
const listObjects = (app: Launched, page1: number) => app.page.evaluate((p) => window.__folioTest!.edit.listObjects(p), page1);

test("(a) enter and exit without changes leaves the file untouched", async () => {
  const dir = tmpDir();
  const file = copyFixture("korpus/01-almindelig-tekst.pdf", dir);
  const before = sha256File(file);
  l = await launch(tmpDir("folio-profile-"));
  await openDoc(l, file);
  expect((await enter(l)).ok).toBe(true);
  await exit(l);
  expect((await state(l.page)).dirty).toBe(false);
  expect(sha256File(file)).toBe(before);
});

test("(b) moving an image is saved as a full rewrite (RED-071)", async () => {
  const dir = tmpDir();
  const file = copyFixture("korpus/06-billeder-figurer.pdf", dir);
  const original = readFileSync(file);
  l = await launch(tmpDir("folio-profile-"));
  await openDoc(l, file);
  expect((await enter(l)).ok).toBe(true);
  const img = (await listObjects(l, 1)).find((o) => o.type === "image");
  expect(img).toBeTruthy();
  const [x0, y0, x1, y1] = img!.bounds;
  const id = await l.page.evaluate(({ x, y }) => window.__folioTest!.edit.selectAt(1, x, y), { x: (x0 + x1) / 2, y: (y0 + y1) / 2 });
  expect(id).toBe(img!.id);
  await l.page.evaluate(() => window.__folioTest!.edit.moveSelected(40, -30));
  await l.page.evaluate(() => window.__folioTest!.edit.waitIdle());
  expect((await state(l.page)).dirty).toBe(true);

  const out = await l.page.evaluate((p) => window.__folioTest!.saveAs(p), file);
  expect(out.result.ok).toBe(true);
  const saved = readFileSync(file);
  // RED-071 (Bossman 14.12.2026): hele filen skrives igen – ingen inkrementel opdatering oven på originalen.
  expect(saved.subarray(0, original.length).equals(original)).toBe(false);
  expect(saved.toString("latin1").match(/%%EOF/g)?.length).toBe(1);
  expect(saved.toString("latin1").match(/startxref/g)?.length).toBe(1);

  await exit(l);
  await openDoc(l, file);
  expect((await enter(l)).ok).toBe(true);
  const expected = [x0 + 40, y0 - 30, x1 + 40, y1 - 30];
  const moved = (await listObjects(l, 1)).find((o) => o.type === "image" && o.bounds.every((v, i) => Math.abs(v - (expected[i] ?? NaN)) <= 0.5));
  expect(moved, `no image at ${expected.join(", ")}`).toBeTruthy();
});

// v1.27 (D17): indholdsredigering er stadig utilgængelig, men Rediger åbner med annoteringer og underskrift.
test("(c) documents whose content can't be edited explain why and allow annotations only", async () => {
  const dir = tmpDir();
  l = await launch(tmpDir("folio-profile-"));
  const app = l;
  const expectRefused = async (pattern: RegExp): Promise<void> => {
    const r = await enter(app);
    expect(r.ok).toBe(true);
    expect((await state(app.page)).lastToast ?? "").toMatch(pattern);
    const s = await app.page.evaluate(() => window.__folioTest!.edit.state());
    expect(s.active).toBe(true);
    expect(s.annotOnly).toBeTruthy();
    expect(await listObjects(app, 1)).toEqual([]);
  };

  await openDoc(app, copyFixture("korpus/04-signeret.pdf", dir));
  await expectRefused(/sign/i);

  await openDoc(app, copyFixture("korpus/05a-krypteret-ejer-aes256.pdf", dir));
  await expectRefused(/permi|not allow|modif/i);

  const pw = copyFixture("password.pdf", dir);
  const opening = app.page.evaluate((p) => window.__folioTest!.openPath(p), pw);
  const input = app.page.locator('input[type="password"]');
  await input.fill(PASSWORD);
  await input.press("Enter");
  expect(await opening).toBe(true);
  await waitForDocument(app.page, "password.pdf");
  await expectRefused(/password-protected/i);

  const xfa = path.join(dir, "xfa.pdf");
  const doc = await PDFDocument.create();
  doc.addPage([300, 300]);
  doc.catalog.set(PDFName.of("AcroForm"), doc.context.obj({ Fields: [], XFA: PDFString.of("<xdp:xdp/>") }));
  writeFileSync(xfa, await doc.save());
  await openDoc(app, xfa);
  await expectRefused(/XFA/);
  expect((await state(app.page)).dirty).toBe(false);
});

test("(d) a tagged PDF can be edited", async () => {
  const dir = tmpDir();
  l = await launch(tmpDir("folio-profile-"));
  await openDoc(l, copyFixture("korpus/03-tagged.pdf", dir));
  expect((await enter(l)).ok).toBe(true);
  await exit(l);
});
