// v1.23: pennevalg (farve, størrelse, flad / taper off, antialiasing) til Tegn og underskrift, inkl. gem og genåbning.
import { test, expect, type Page } from "playwright/test";
import path from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFRawStream, PDFRef, PDFBool } from "pdf-lib";
import { FIX, launch, waitForDocument, state, closeApp, tmpDir, inspectPdf, count, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

type Rgb = [number, number, number];
const RED: Rgb = [192, 54, 44];
const BLUE: Rgb = [21, 101, 192];
const GREEN: Rgb = [46, 125, 50];

const stamps = (page: Page) => page.evaluate(() => window.__folioTest!.getSignatureCount());

async function open(file: string, name: string): Promise<Page> {
  l = await launch(tmpDir(), [file]);
  l.page.setDefaultTimeout(15_000);
  await waitForDocument(l.page, name);
  return l.page;
}

async function penMode(page: Page): Promise<void> {
  await page.evaluate(() => window.__folioTest!.edit.enter());
  await expect(page.locator(".tool-pill")).toBeVisible();
  await page.getByRole("button", { name: "Tegn", exact: true }).click();
  await expect.poll(async () => (await state(page)).tool).toBe("draw");
  await expect(page.getByTestId("pen-options-draw")).toBeVisible();
}

interface Pen { color: string; size: number; style: "flat" | "taper"; aa: boolean }
async function setPen(page: Page, pen: Pen): Promise<void> {
  const bar = page.locator(".pen-bar");
  await bar.getByRole("button", { name: pen.color, exact: true }).click();
  await bar.getByTestId("pen-size").fill(String(pen.size));
  await bar.getByTestId(`pen-style-${pen.style}`).click();
  await bar.getByTestId("pen-antialias").setChecked(pen.aa);
}

/** Punkter i css px relativt til sidens øverste venstre hjørne. */
async function drag(page: Page, points: Array<[number, number]>, pageNo = 1, steps = 8): Promise<void> {
  const box = (await page.locator(`.page[data-page-number="${pageNo}"]`).boundingBox())!;
  await page.mouse.move(box.x + 9 + points[0][0], box.y + 9 + points[0][1]);
  await page.mouse.down();
  for (const p of points.slice(1)) await page.mouse.move(box.x + 9 + p[0], box.y + 9 + p[1], { steps });
  await page.mouse.up();
}

async function stroke(page: Page, points: Array<[number, number]>, pageNo = 1): Promise<void> {
  const before = await stamps(page);
  await drag(page, points, pageNo);
  await expect.poll(() => stamps(page)).toBe(before + 1);
  await expect(page.locator(".bj-pen-live")).toHaveCount(0);
}

async function exportTo(page: Page, file: string): Promise<void> {
  const r = await page.evaluate((p) => window.__folioTest!.exportTo(p), file);
  expect(r.result.ok).toBe(true);
}

/** Pixeltal i et område af sidens lærred (css px relativt til sidens indhold). */
async function sample(page: Page, rect: [number, number, number, number], rgb: Rgb, pageNo = 1) {
  return page.evaluate(([r, c, n]) => {
    const canvas = document.querySelector<HTMLCanvasElement>(`.page[data-page-number="${n}"] .canvasWrapper canvas`);
    if (!canvas) return { exact: 0, white: 0, other: 0, columns: [] as number[] };
    const k = canvas.width / canvas.getBoundingClientRect().width;
    const [x, y, w, h] = r.map((v) => Math.round(v * k));
    const d = canvas.getContext("2d")!.getImageData(x!, y!, w!, h!).data;
    let exact = 0, white = 0, other = 0;
    const columns = new Array<number>(w!).fill(0);
    for (let i = 0; i < d.length; i += 4) {
      const near = (a: number, b: number) => Math.abs(a - b) <= 3;
      if (near(d[i]!, c[0]) && near(d[i + 1]!, c[1]) && near(d[i + 2]!, c[2])) { exact++; columns[(i / 4) % w!]!++; }
      else if (d[i]! > 252 && d[i + 1]! > 252 && d[i + 2]! > 252) white++;
      else other++;
    }
    return { exact, white, other, columns: columns.map((v) => v / k) };
  }, [rect, rgb, pageNo] as const);
}

/** Udseendet (/AP /N) for alle Stamp-annotationer: vektorsti eller billede. */
async function appearances(file: string) {
  const doc = await PDFDocument.load(readFileSync(file));
  const look = (o: unknown) => (o instanceof PDFRef ? doc.context.lookup(o) : o);
  const out: Array<{ content: string; image: boolean; hard: boolean }> = [];
  for (const page of doc.getPages()) {
    const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
    for (let i = 0; annots && i < annots.size(); i++) {
      const a = look(annots.get(i)) as PDFDict;
      if (String(a.get(PDFName.of("Subtype"))) !== "/Stamp") continue;
      const n = look((look(a.get(PDFName.of("AP"))) as PDFDict).get(PDFName.of("N"))) as PDFRawStream;
      const raw = Buffer.from(n.getContents());
      const content = (n.dict.get(PDFName.of("Filter")) ? inflateSync(raw) : raw).toString("latin1");
      const res = look(n.dict.get(PDFName.of("Resources"))) as PDFDict | undefined;
      const xo = res && (look(res.get(PDFName.of("XObject"))) as PDFDict | undefined);
      const img = xo && (look(xo.entries()[0]![1]) as PDFRawStream);
      out.push({ content, image: Boolean(img), hard: img?.dict.get(PDFName.of("BjHard")) === PDFBool.True });
    }
  }
  return out;
}

/** Alfaværdier i editorernes lærreder (før gem). */
const editorAlphas = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLCanvasElement>(".stampEditor canvas")].map((c) => {
  const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
  let partial = 0, full = 0;
  for (let i = 3; i < d.length; i += 4) { if (d[i] === 255) full++; else if (d[i] !== 0) partial++; }
  return { partial, full };
}));

// Fire streger i hver sin kombination, nedad på det tomme stykke af side 1.
const CASES: Array<{ pen: Pen; rgb: Rgb; y: number }> = [
  { pen: { color: "Rød", size: 10, style: "flat", aa: true }, rgb: RED, y: 260 },
  { pen: { color: "Blå", size: 10, style: "flat", aa: false }, rgb: BLUE, y: 320 },
  { pen: { color: "Grøn", size: 14, style: "taper", aa: true }, rgb: GREEN, y: 380 },
  { pen: { color: "Rød", size: 14, style: "taper", aa: false }, rgb: RED, y: 440 },
];

async function checkPage(page: Page, what: string): Promise<void> {
  for (const [i, c] of CASES.entries()) {
    await expect.poll(async () => (await sample(page, [80, c.y - 30, 320, 60], c.rgb)).exact, { message: `${what} streg ${i + 1}` }).toBeGreaterThan(500);
    const s = await sample(page, [80, c.y - 30, 320, 60], c.rgb);
    if (c.pen.aa) expect(s.other, `${what} streg ${i + 1}: udjævnede kanter`).toBeGreaterThan(50);
    else expect(s.other, `${what} streg ${i + 1}: ingen mellemtoner uden antialiasing`).toBe(0);
    const middle = s.columns[160]!, nearEnd = s.columns[26]!;
    if (c.pen.style === "taper") expect(nearEnd, `${what} streg ${i + 1}: spids ende`).toBeLessThan(middle * 0.6);
    else expect(nearEnd, `${what} streg ${i + 1}: flad streg`).toBeGreaterThan(middle * 0.85);
  }
}

test("Tegn: farve, størrelse, flad/taper og antialiasing — på siden, i PDF-filen og efter genåbning", async () => {
  const dir = tmpDir();
  const page = await open(FIX("small.pdf"), "small.pdf");
  await penMode(page);
  for (const c of CASES) {
    await setPen(page, c.pen);
    // Let skrå, så en udjævnet streg har bløde kanter.
    await stroke(page, [[100, c.y - 8], [380, c.y + 8]]);
  }
  expect((await state(page)).dirty).toBe(true);
  expect((await state(page)).tool).toBe("draw");
  await expect(page.locator(".selectedEditor")).toHaveCount(0);
  const alphas = await editorAlphas(page);
  expect(alphas.length).toBe(4);
  for (const [i, a] of alphas.entries()) {
    expect(a.full).toBeGreaterThan(100);
    if (CASES[i]!.pen.aa) expect(a.partial).toBeGreaterThan(20);
    else expect(a.partial).toBe(0);
  }

  const out = path.join(dir, "tegnet.pdf");
  await exportTo(page, out);
  expect(count((await inspectPdf(out)).annots, "Stamp")).toBe(4);
  const aps = await appearances(out);
  for (const [i, ap] of aps.entries()) {
    if (CASES[i]!.pen.aa) {
      expect(ap.image, "udjævnet streg gemmes som vektor").toBe(false);
      expect(ap.content).toMatch(/ rg\n[\s\S]* c[\s\S]*\nf Q$/);
    } else {
      expect(ap.image).toBe(true);
      expect(ap.hard, "hård streg er mærket").toBe(true);
    }
  }

  await closeApp(l);
  const again = await open(out, "tegnet.pdf");
  await checkPage(again, "genåbnet");
  // Gem igen efter genåbning (uden ændringer i stregerne) bevarer udseendet.
  await penMode(again);
  const twice = path.join(dir, "tegnet-igen.pdf");
  await exportTo(again, twice);
  expect((await appearances(twice)).map((a) => [a.image, a.hard])).toEqual(aps.map((a) => [a.image, a.hard]));
});

test("Tegn: fortryd, gentag, prik, klik på streg markerer, flyt og slet", async () => {
  const dir = tmpDir();
  const page = await open(FIX("small.pdf"), "small.pdf");
  await penMode(page);
  await setPen(page, { color: "Blå", size: 8, style: "flat", aa: true });
  await stroke(page, [[100, 300], [300, 300]]);
  await stroke(page, [[150, 400], [150, 400]]); // prik
  // Ny streg oven i en eksisterende streg.
  await stroke(page, [[200, 260], [200, 360]]);
  await page.keyboard.press("Control+z");
  await expect.poll(() => stamps(page)).toBe(2);
  await page.keyboard.press("Control+y");
  await expect.poll(() => stamps(page)).toBe(3);
  await page.keyboard.press("Escape");
  await expect(page.locator(".selectedEditor")).toHaveCount(0);

  // Et klik på en streg markerer den (ingen ny prik).
  await drag(page, [[120, 300], [120, 300]]);
  await expect(page.locator(".selectedEditor")).toHaveCount(1);
  expect(await stamps(page)).toBe(3);
  const before = (await page.locator(".selectedEditor").boundingBox())!;
  // Træk i den markerede streg flytter den.
  await drag(page, [[120, 300], [160, 480]]);
  const after = (await page.locator(".selectedEditor").boundingBox())!;
  expect(after.y - before.y).toBeGreaterThan(150);
  expect(await stamps(page)).toBe(3);
  const moved = path.join(dir, "flyttet.pdf");
  await exportTo(page, moved);
  expect((await appearances(moved)).filter((a) => !a.image).length).toBe(3);

  await page.keyboard.press("Delete");
  await expect.poll(() => stamps(page)).toBe(2);
  await page.keyboard.press("Control+z");
  await expect.poll(() => stamps(page)).toBe(3);

  // Skift til Vælg og tilbage; Læs-tilstand; stregerne bliver.
  await page.keyboard.press("v");
  await expect.poll(async () => (await state(page)).tool).toBe("select");
  await expect(page.locator(".pen-bar")).toHaveCount(0);
  // Vælg er indholdsredigering: stregerne bages ind i siden og findes stadig.
  await expect.poll(async () => (await sample(page, [80, 270, 240, 60], BLUE)).exact).toBeGreaterThan(300);
  await page.keyboard.press("d");
  await expect.poll(async () => (await state(page)).tool).toBe("draw");
  await stroke(page, [[100, 200], [300, 220]]);
  await page.getByRole("button", { name: "Læs", exact: true }).click();
  await expect(page.locator(".bj-pen-on")).toHaveCount(0);
  // Den nye streg vises stadig (som editor oven på siden) i Læs-tilstand.
  await expect(page.locator(".stampEditor canvas")).toBeVisible();
  const all = path.join(dir, "alle.pdf");
  await exportTo(page, all);
  expect(count((await inspectPdf(all)).annots, "Stamp")).toBe(4);

  // Efter genåbning kan en gemt streg stadig markeres med et klik og slettes.
  await closeApp(l);
  const again = await open(all, "alle.pdf");
  await penMode(again);
  await expect(again.locator(".stampEditor")).toHaveCount(4);
  expect((await state(again)).dirty).toBe(false);
  await drag(again, [[200, 210], [200, 210]]);
  await expect(again.locator(".selectedEditor")).toHaveCount(1);
  await again.keyboard.press("Delete");
  const fewer = path.join(dir, "faerre.pdf");
  await exportTo(again, fewer);
  expect(count((await inspectPdf(fewer)).annots, "Stamp")).toBe(3);
});

test("Tegn: zoom, roteret visning og drejede/beskårne sider rammer samme sted efter genåbning", async () => {
  const dir = tmpDir();
  const page = await open(FIX("geometry.pdf"), "geometry.pdf");
  await penMode(page);
  await setPen(page, { color: "Rød", size: 8, style: "flat", aa: false });
  for (const n of [1, 2, 3, 4]) {
    await page.evaluate((p) => window.__folioTest!.goToPage(p), n);
    await expect.poll(async () => (await state(page)).page).toBe(n);
    await page.waitForTimeout(300);
    await stroke(page, [[120, 120], [220, 200]], n);
  }
  const out = path.join(dir, "sider.pdf");
  await exportTo(page, out);
  await closeApp(l);
  const again = await open(out, "sider.pdf");
  for (const n of [1, 2, 3, 4]) {
    await again.evaluate((p) => window.__folioTest!.goToPage(p), n);
    await again.waitForTimeout(400);
    // Midt på stregen og i begge ender; et felt ved siden af er tomt.
    for (const [x, y] of [[170, 160], [120, 120], [220, 200]]) {
      await expect.poll(async () => (await sample(again, [x! - 2, y! - 2, 4, 4], RED, n)).exact, { message: `side ${n} (${x},${y})` }).toBeGreaterThan(8);
    }
    expect((await sample(again, [200, 120, 8, 8], RED, n)).exact).toBe(0);
  }
});

async function padStroke(page: Page): Promise<void> {
  const pad = (await page.getByTestId("sig-pad").boundingBox())!;
  await page.mouse.move(pad.x + 40, pad.y + 110);
  await page.mouse.down();
  await page.mouse.move(pad.x + 200, pad.y + 40, { steps: 12 });
  await page.mouse.move(pad.x + 280, pad.y + 130, { steps: 12 });
  await page.mouse.move(pad.x + 460, pad.y + 60, { steps: 12 });
  await page.mouse.up();
}

for (const aa of [true, false]) {
  test(`Underskrift: grøn, taper off, antialiasing ${aa ? "til" : "fra"} — felt, placering, PDF og genåbning`, async () => {
    const dir = tmpDir();
    const page = await open(FIX("small.pdf"), "small.pdf");
    await page.evaluate(() => window.__folioTest!.edit.enter());
    await expect(page.locator(".tool-pill")).toBeVisible();
    await page.keyboard.press("g");
    const dialog = page.getByTestId("pen-options-sign");
    await dialog.getByRole("button", { name: "Green", exact: true }).click();
    await dialog.getByTestId("pen-size").fill("8");
    await dialog.getByTestId("pen-style-taper").click();
    await dialog.getByTestId("pen-antialias").setChecked(aa);
    await padStroke(page);
    await expect(page.getByTestId("sig-preview-img")).toBeVisible();
    const pad = await page.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>('[data-testid="sig-pad"]')!;
      const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      let partial = 0, full = 0, green = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] === 255) { full++; if (Math.abs(d[i]! - 46) < 3 && Math.abs(d[i + 1]! - 125) < 3) green++; } else if (d[i + 3] !== 0) partial++;
      }
      return { partial, full, green };
    });
    expect(pad.green).toBeGreaterThan(1000);
    if (aa) expect(pad.partial).toBeGreaterThan(100);
    else expect(pad.partial).toBe(0);
    // Valget kan ændres efter tegning: hele underskriften følger med.
    await dialog.getByTestId("pen-size").fill("10");
    await page.getByTestId("sig-use").click();
    await page.getByTestId("sig-approve").click();
    await expect.poll(() => stamps(page)).toBe(1);
    const out = path.join(dir, "underskrift.pdf");
    await exportTo(page, out);
    const [ap] = await appearances(out);
    expect(ap!.image).toBe(!aa);
    expect(ap!.hard).toBe(!aa);
    await closeApp(l);
    const again = await open(out, "underskrift.pdf");
    const info = await inspectPdf(out);
    const [x1, y1, x2, y2] = info.annots.find((a) => a.subtype === "Stamp")!.rect;
    await again.locator(".page .canvasWrapper canvas").first().waitFor();
    const k = await again.evaluate(() => document.querySelector(".page .canvasWrapper canvas")!.getBoundingClientRect().width / 595);
    const rect: [number, number, number, number] = [x1! * k - 4, (842 - y2!) * k - 4, (x2! - x1!) * k + 8, (y2! - y1!) * k + 8];
    await expect.poll(async () => (await sample(again, rect, GREEN)).exact).toBeGreaterThan(60);
    const s = await sample(again, rect, GREEN);
    if (aa) expect(s.other).toBeGreaterThan(20);
    else {
      // Kun underskriftens egen farve og hvidt papir (sidens sorte tekst ligger ikke her).
      expect(s.other).toBe(0);
    }
  });
}

test("Indstillingerne huskes, og tegning er hurtig med mange punkter og streger", async () => {
  const page = await open(FIX("small.pdf"), "small.pdf");
  await penMode(page);
  await setPen(page, { color: "Grøn", size: 16, style: "taper", aa: false });
  // P2-12: observeren startes FØR strøgene, så den måler selve tegningen.
  await page.evaluate(() => {
    const w = window as unknown as { __penLong: number };
    w.__penLong = 0;
    new PerformanceObserver((list) => { for (const e of list.getEntries()) w.__penLong = Math.max(w.__penLong, e.duration); }).observe({ type: "longtask" });
  });
  // Ét langt strøg med mange punkter.
  const long: Array<[number, number]> = Array.from({ length: 30 }, (_, i) => [80 + (i % 2) * 500, 260 + i * 12]);
  let t = Date.now();
  await stroke(page, long);
  console.log(`PEN langt strøg (240 punkter, 16 pt, hård): ${Date.now() - t} ms`);
  await setPen(page, { color: "Blå", size: 2, style: "flat", aa: true });
  t = Date.now();
  for (let i = 0; i < 40; i++) await drag(page, [[60 + i * 12, 150], [70 + i * 12, 210]], 1, 4);
  await expect.poll(() => stamps(page)).toBe(41);
  const ms = Date.now() - t;
  console.log(`PEN 40 hurtige streger: ${ms} ms`);
  console.log(`PEN længste blokering: ${await page.evaluate(() => (window as unknown as { __penLong: number }).__penLong)} ms`);
  expect(ms).toBeLessThan(20_000);
  const longest = await page.evaluate(async () => {
    await new Promise((r) => setTimeout(r, 300));
    return (window as unknown as { __penLong: number }).__penLong;
  });
  expect(longest).toBeLessThan(200);
  expect(l!.logs.filter((x) => /pageerror|\[error\]/.test(x))).toEqual([]);
  await closeApp(l);
});

test("Tegn: fortryd lige efter pen-løft rammer den nye streg", async () => {
  const page = await open(FIX("small.pdf"), "small.pdf");
  await penMode(page);
  await setPen(page, { color: "Blå", size: 6, style: "flat", aa: true });
  await stroke(page, [[100, 300], [300, 300]]);
  await drag(page, [[100, 360], [300, 360]]);
  await page.keyboard.press("Control+z");
  await expect.poll(() => stamps(page)).toBe(1);
  await page.keyboard.press("Control+y");
  await expect.poll(() => stamps(page)).toBe(2);
});

test("Tegn: flyttet streg efter genåbning forbliver vektor hhv. hård", async () => {
  const dir = tmpDir();
  const page = await open(FIX("small.pdf"), "small.pdf");
  await penMode(page);
  await setPen(page, { color: "Rød", size: 10, style: "flat", aa: true });
  await stroke(page, [[100, 260], [300, 260]]);
  await setPen(page, { color: "Blå", size: 10, style: "flat", aa: false });
  await stroke(page, [[100, 340], [300, 340]]);
  const out = path.join(dir, "to.pdf");
  await exportTo(page, out);
  const first = await appearances(out);
  await closeApp(l);
  const again = await open(out, "to.pdf");
  await penMode(again);
  await expect(again.locator(".stampEditor")).toHaveCount(2);
  for (const y of [260, 340]) {
    await drag(again, [[200, y], [200, y]]);
    await expect(again.locator(".selectedEditor")).toHaveCount(1);
    await drag(again, [[200, y], [260, y + 150]]);
    await again.keyboard.press("Escape");
    await expect(again.locator(".selectedEditor")).toHaveCount(0);
  }
  const moved = path.join(dir, "flyttet.pdf");
  await exportTo(again, moved);
  const second = await appearances(moved);
  expect(second.map((a) => [a.image, a.hard])).toEqual(first.map((a) => [a.image, a.hard]));
  expect(second.map((a) => a.content)).toEqual(first.map((a) => a.content));
  const rects = async (f: string) => (await inspectPdf(f)).annots.filter((a) => a.subtype === "Stamp").map((a) => a.rect);
  expect(await rects(moved)).not.toEqual(await rects(out));
  console.log(`PEN filstørrelse med 2 streger: ${readFileSync(out).length - readFileSync(FIX("small.pdf")).length} bytes ekstra`);
});

test("Tegn: klik på streg i drejet visning markerer den", async () => {
  const page = await open(FIX("small.pdf"), "small.pdf");
  await penMode(page);
  await setPen(page, { color: "Grøn", size: 8, style: "flat", aa: true });
  await page.getByRole("button", { name: "Rotate clockwise" }).click();
  await expect.poll(async () => (await page.locator('.page[data-page-number="1"]').boundingBox())!.width > (await page.locator('.page[data-page-number="1"]').boundingBox())!.height).toBe(true);
  await page.waitForTimeout(500);
  await stroke(page, [[100, 120], [300, 200]]);
  await drag(page, [[200, 160], [200, 160]]);
  await expect(page.locator(".selectedEditor")).toHaveCount(1);
  expect(await stamps(page)).toBe(1);
  // Et klik ved siden af stregen (inde i dens felt) sætter en prik i stedet.
  await page.keyboard.press("Escape");
  await stroke(page, [[280, 130], [280, 130]]);
  expect(await stamps(page)).toBe(2);
});

test("Tegn: ældre blækannotering kan markeres og slettes", async () => {
  const dir = tmpDir();
  const doc = await PDFDocument.load(readFileSync(FIX("small.pdf")));
  const sheet = doc.getPages()[0]!;
  const h = sheet.getHeight();
  const ap = doc.context.stream("0 0 1 RG 6 w 1 J 100 " + (h - 300) + " m 300 " + (h - 300) + " l S", { Type: "XObject", Subtype: "Form", BBox: [97, h - 303, 303, h - 297] });
  const annot = doc.context.obj({ Type: "Annot", Subtype: "Ink", F: 4, Rect: [97, h - 303, 303, h - 297], InkList: [[100, h - 300, 300, h - 300]], C: [0, 0, 1], BS: { W: 6 }, AP: { N: doc.context.register(ap) } });
  sheet.node.set(PDFName.of("Annots"), doc.context.obj([doc.context.register(annot)]));
  const file = path.join(dir, "blaek.pdf");
  writeFileSync(file, await doc.save());
  const page = await open(file, "blaek.pdf");
  await penMode(page);
  await expect(page.locator(".inkEditor")).toHaveCount(1);
  const k = await page.evaluate(() => document.querySelector(".page .canvasWrapper canvas")!.getBoundingClientRect().width / 595);
  await drag(page, [[200 * k - 9 + 9, 300 * k], [200 * k, 300 * k]]);
  await expect(page.locator(".selectedEditor")).toHaveCount(1);
  await page.keyboard.press("Delete");
  const out = path.join(dir, "uden.pdf");
  await exportTo(page, out);
  expect(count((await inspectPdf(out)).annots, "Ink")).toBe(0);
});

// ---- Esters gentest af v1.23: D1 («Alt text» ved markeret pennestreg) og egen farve ----
const CUSTOM: Rgb = [0, 160, 255]; // #00a0ff

const altButton = (page: Page) => page.evaluate(() => {
  const sel = document.querySelector<HTMLElement>(".selectedEditor");
  const b = sel?.querySelector<HTMLElement>(".editToolbar .altText");
  const d = b?.nextElementSibling as HTMLElement | null | undefined;
  const shown = (el: HTMLElement | null | undefined) => Boolean(el && el.checkVisibility() && getComputedStyle(el).display !== "none");
  return {
    selected: sel?.className ?? null,
    penStroke: sel?.classList.contains("bj-pen-stroke") ?? false,
    tip: b?.querySelector(".tooltip")?.textContent ?? null,
    altShown: shown(b),
    altDisplay: b ? getComputedStyle(b).display : null,
    dividerShown: d?.classList.contains("divider") ? shown(d) : null,
  };
});

/** Sætter egen farve, som et script kan gøre det: værdien sættes, og input + change sendes. */
async function setCustomByEvents(page: Page, scope: string, color: string): Promise<void> {
  const input = page.getByTestId(scope).locator('input[type="color"]');
  await input.evaluate((el: HTMLInputElement, c: string) => {
    el.value = c;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }, color);
  await expect(input).toHaveClass(/is-active/);
}

/** Farver på stempel-editorernes egne lærreder (før gem). */
const editorColors = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLCanvasElement>(".stampEditor canvas")].map((c) => {
  const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
  let blue = 0, dark = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3]! < 250) continue;
    if (d[i]! < 8 && Math.abs(d[i + 1]! - 160) <= 4 && d[i + 2]! > 250) blue++;
    else if (d[i]! < 60 && d[i + 1]! < 60 && d[i + 2]! < 60) dark++;
  }
  return { blue, dark };
}));

test("D1: «Alt text» er skjult ved markeret pennestreg — i Tegn, efter forladt Tegn og efter genåbning", async () => {
  const dir = tmpDir();
  const page = await open(FIX("small.pdf"), "small.pdf");
  await penMode(page);
  await setPen(page, { color: "Blå", size: 8, style: "flat", aa: true });
  await stroke(page, [[100, 300], [300, 300]]);
  await page.keyboard.press("Escape");
  await expect(page.locator(".selectedEditor")).toHaveCount(0);
  await drag(page, [[200, 300], [200, 300]]);
  await expect(page.locator(".selectedEditor")).toHaveCount(1);
  await expect(page.locator(".selectedEditor .editToolbar .altText")).toHaveCount(1);
  await expect.poll(async () => (await altButton(page)).penStroke).toBe(true);
  let a = await altButton(page);
  expect(a.tip).toBe("Drawing");
  expect(a.altDisplay, "Tegn: «Alt text» display").toBe("none");
  expect(a.altShown, "Tegn: «Alt text» skjult").toBe(false);
  expect(a.dividerShown, "Tegn: skillelinjen efter «Alt text» skjult").toBe(false);
  await expect(page.locator(".selectedEditor .editToolbar .altText")).toBeHidden();
  // Slet-knappen er der stadig.
  await expect(page.locator(".selectedEditor .editToolbar .deleteButton")).toBeVisible();

  // Forlad Tegn (Overstreg) og markér pennestregen igen.
  await page.keyboard.press("Escape");
  await page.keyboard.press("h");
  await expect.poll(async () => (await state(page)).tool).toBe("highlight");
  await expect(page.locator(".bj-pen-on")).toHaveCount(0);
  await page.locator(".stampEditor").click();
  await expect(page.locator(".selectedEditor")).toHaveCount(1);
  await expect.poll(async () => (await altButton(page)).penStroke).toBe(true);
  a = await altButton(page);
  expect(a.altDisplay, "Overstreg: «Alt text» display").toBe("none");
  expect(a.dividerShown).toBe(false);

  // En indsat underskrift er ikke en pennestreg: den markeres ikke, og dens «Alt text» vises stadig.
  await page.keyboard.press("Escape");
  await page.keyboard.press("g");
  await padStroke(page);
  await page.getByTestId("sig-use").click();
  await page.getByTestId("sig-approve").click();
  await expect.poll(() => stamps(page)).toBe(2);
  // Markér underskriften: rul den frem, og klik på blæk i dens felt.
  const sigEd = page.locator(".stampEditor:not(.bj-pen-stroke)");
  await expect(sigEd).toHaveCount(1);
  await sigEd.scrollIntoViewIfNeeded();
  const sb = (await sigEd.boundingBox())!;
  for (const [fx, fy] of [[0.5, 0.5], [0.3, 0.5], [0.7, 0.5], [0.5, 0.3], [0.5, 0.7], [0.2, 0.35], [0.8, 0.65], [0.4, 0.65], [0.6, 0.35]] as const) {
    await page.mouse.click(sb.x + sb.width * fx, sb.y + sb.height * fy);
    if ((await page.locator(".selectedEditor").count()) === 1) break;
  }
  await expect(page.locator(".selectedEditor")).toHaveCount(1);
  a = await altButton(page);
  expect(a.tip).toBe("Signature");
  expect(a.penStroke).toBe(false);
  expect(a.altDisplay, "underskrift: «Alt text» display").not.toBe("none");
  expect(a.altShown, "underskrift: «Alt text» vises stadig").toBe(true);
  await expect(page.locator(".selectedEditor .editToolbar .altText")).toBeVisible();

  const out = path.join(dir, "d1.pdf");
  await exportTo(page, out);
  await closeApp(l);

  // Efter gem og genåbning.
  const again = await open(out, "d1.pdf");
  await penMode(again);
  await expect(again.locator(".stampEditor")).toHaveCount(2);
  await drag(again, [[200, 300], [200, 300]]);
  await expect(again.locator(".selectedEditor")).toHaveCount(1);
  await expect.poll(async () => (await altButton(again)).penStroke).toBe(true);
  a = await altButton(again);
  expect(a.tip).toBe("Drawing");
  expect(a.altDisplay, "genåbnet: «Alt text» display").toBe("none");
  expect(a.dividerShown).toBe(false);
  // Andre stempler end pennestreger markeres ikke (underskriftens alt-tekst gemmes ikke i PDF-filen).
  await again.keyboard.press("Escape");
  const tips = await again.evaluate(() => [...document.querySelectorAll(".stampEditor")].map((e) => [e.querySelector(".altText .tooltip")?.textContent ?? "", e.classList.contains("bj-pen-stroke")]));
  expect(tips.filter(([t]) => t === "Drawing").every(([, m]) => m === true)).toBe(true);
  expect(tips.filter(([t]) => t !== "Drawing").every(([, m]) => m === false)).toBe(true);
  expect(tips.filter(([t]) => t !== "Drawing").length).toBe(1);
  // Markér underskriften efter genåbning: den er ikke en pennestreg, og «Alt text» vises.
  const sigAgain = again.locator(".stampEditor:not(.bj-pen-stroke)");
  await sigAgain.scrollIntoViewIfNeeded();
  const sb2 = (await sigAgain.boundingBox())!;
  for (const [fx, fy] of [[0.5, 0.5], [0.3, 0.5], [0.7, 0.5], [0.5, 0.3], [0.5, 0.7], [0.2, 0.35], [0.8, 0.65], [0.4, 0.65], [0.6, 0.35]] as const) {
    await again.mouse.click(sb2.x + sb2.width * fx, sb2.y + sb2.height * fy);
    if ((await again.locator(".selectedEditor").count()) === 1) break;
  }
  await expect(again.locator(".selectedEditor")).toHaveCount(1);
  a = await altButton(again);
  expect(a.penStroke).toBe(false);
  expect(a.altShown, "genåbnet underskrift: «Alt text» vises").toBe(true);
});

test("Egen farve #00a0ff i Tegn: input/change og fill giver blå streg på siden og i PDF-filen", async () => {
  const dir = tmpDir();
  const page = await open(FIX("small.pdf"), "small.pdf");
  await penMode(page);
  const input = page.getByTestId("pen-options-draw").locator('input[type="color"]');
  await setCustomByEvents(page, "pen-options-draw", "#00a0ff");
  await expect(input).toHaveValue("#00a0ff");
  await stroke(page, [[100, 300], [300, 300]]);
  // Playwrights fill (som browserens egen farvevælger) med en anden egen farve og tilbage.
  await input.fill("#ff00a0");
  await expect(input).toHaveClass(/is-active/);
  await input.fill("#00a0ff");
  await expect(input).toHaveValue("#00a0ff");
  await stroke(page, [[100, 360], [300, 360]]);
  const colors = await editorColors(page);
  expect(colors.length).toBe(2);
  for (const c of colors) {
    expect(c.blue).toBeGreaterThan(100);
    expect(c.dark).toBe(0);
  }
  const out = path.join(dir, "egen-farve.pdf");
  await exportTo(page, out);
  const aps = await appearances(out);
  expect(aps.length).toBe(2);
  for (const ap of aps) expect(ap.content).toMatch(/^q 0 0\.6(27\d*|3) 1 rg/);
  await closeApp(l);
  const again = await open(out, "egen-farve.pdf");
  for (const y of [300, 360]) {
    await expect.poll(async () => (await sample(again, [80, y - 20, 240, 40], CUSTOM)).exact).toBeGreaterThan(200);
  }
});

test("Egen farve #00a0ff i Underskrift: input/change giver blå underskrift på siden og i PDF-filen", async () => {
  const dir = tmpDir();
  const page = await open(FIX("small.pdf"), "small.pdf");
  await page.evaluate(() => window.__folioTest!.edit.enter());
  await expect(page.locator(".tool-pill")).toBeVisible();
  await page.keyboard.press("g");
  await expect(page.getByTestId("pen-options-sign")).toBeVisible();
  await setCustomByEvents(page, "pen-options-sign", "#00a0ff");
  await page.getByTestId("pen-options-sign").getByTestId("pen-size").fill("8");
  await padStroke(page);
  const pad = await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="sig-pad"]')!;
    const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    let blue = 0, dark = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3]! < 250) continue;
      if (d[i]! < 8 && Math.abs(d[i + 1]! - 160) <= 4 && d[i + 2]! > 250) blue++;
      else if (d[i]! < 60 && d[i + 1]! < 60 && d[i + 2]! < 60) dark++;
    }
    return { blue, dark };
  });
  expect(pad.blue).toBeGreaterThan(500);
  expect(pad.dark).toBe(0);
  await page.getByTestId("sig-use").click();
  await page.getByTestId("sig-approve").click();
  await expect.poll(() => stamps(page)).toBe(1);
  const colors = await editorColors(page);
  expect(colors.length).toBe(1);
  expect(colors[0]!.blue).toBeGreaterThan(100);
  expect(colors[0]!.dark).toBe(0);
  const out = path.join(dir, "egen-farve-underskrift.pdf");
  await exportTo(page, out);
  const [ap] = await appearances(out);
  expect(ap!.content).toMatch(/0 0\.6(27\d*|3) 1 rg/);
  await closeApp(l);
  const again = await open(out, "egen-farve-underskrift.pdf");
  const info = await inspectPdf(out);
  const [x1, y1, x2, y2] = info.annots.find((a) => a.subtype === "Stamp")!.rect;
  await again.locator(".page .canvasWrapper canvas").first().waitFor();
  const k = await again.evaluate(() => document.querySelector(".page .canvasWrapper canvas")!.getBoundingClientRect().width / 595);
  const rect: [number, number, number, number] = [x1! * k - 4, (842 - y2!) * k - 4, (x2! - x1!) * k + 8, (y2! - y1!) * k + 8];
  await expect.poll(async () => (await sample(again, rect, CUSTOM)).exact).toBeGreaterThan(60);
});
