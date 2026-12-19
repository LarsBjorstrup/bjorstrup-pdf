// Defekt D5: visningen hopper, når pennen slippes. Skrivefeltet og forhåndsvisningen skal blive
// stående (samme getBoundingClientRect og scrollTop) efter flere penstrøg med forskellig form.
import { test, expect, type Page } from "playwright/test";
import { FIX, launch, waitForDocument, closeApp, tmpDir, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

interface Layout { pad: number[]; preview: number[]; modal: number[]; bodyScroll: number; docScroll: number }

async function layout(page: Page): Promise<Layout> {
  return page.evaluate(() => {
    const r = (sel: string, optional = false): number[] => {
      const el = document.querySelector(sel);
      if (!el && optional) return [];
      if (!el) throw new Error(`mangler ${sel}`);
      const b = el.getBoundingClientRect();
      return [b.left, b.top, b.width, b.height].map((v) => Math.round(v * 10) / 10);
    };
    const body = document.querySelector(".sig-dialog .modal-body") ?? document.querySelector(".modal-body");
    return {
      pad: r('[data-testid="sig-pad"]', true),
      preview: r('[data-testid="sig-preview"], .sig-preview'),
      modal: r(".sig-dialog"),
      bodyScroll: body ? body.scrollTop : -1,
      docScroll: document.scrollingElement ? document.scrollingElement.scrollTop : 0,
    };
  });
}

/** Tegner et strøg fra (x1,y1) til (x2,y2) i brøkdele af feltet, i små skridt som en pen. */
async function stroke(page: Page, pts: Array<[number, number]>): Promise<void> {
  const box = await page.getByTestId("sig-pad").boundingBox();
  if (!box) throw new Error("intet skrivefelt");
  const at = ([fx, fy]: [number, number]): [number, number] => [box.x + fx * box.width, box.y + fy * box.height];
  const [sx, sy] = at(pts[0]);
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  for (const p of pts.slice(1)) {
    const [x, y] = at(p);
    await page.mouse.move(x, y, { steps: 8 });
  }
  await page.mouse.up();
}

test("D5: skrivefelt og forhåndsvisning flytter sig ikke, når pennen slippes", async () => {
  l = await launch(tmpDir(), [FIX("small.pdf")]);
  await waitForDocument(l.page, "small.pdf");
  await l.page.evaluate(() => window.__folioTest!.edit.enter());
  await expect(l.page.locator(".tool-pill")).toBeVisible();
  await l.page.keyboard.press("g");
  await expect(l.page.getByTestId("sig-pad")).toBeVisible();
  await l.page.waitForTimeout(400);
  const before = await layout(l.page);
  expect(before.pad, "skrivefeltet findes").toHaveLength(4);

  // Strøg med vidt forskellig form, så en forhåndsvisning uden faste mål ville skifte højde.
  const strokes: Array<Array<[number, number]>> = [
    [[0.1, 0.5], [0.9, 0.52]],               // fladt
    [[0.5, 0.05], [0.52, 0.95]],             // højt
    [[0.2, 0.2], [0.3, 0.8], [0.4, 0.2]],    // zigzag
    [[0.6, 0.9], [0.95, 0.1]],
    [[0.05, 0.05], [0.06, 0.06]],            // prik i hjørnet
  ];
  for (const [i, s] of strokes.entries()) {
    await stroke(l.page, s);
    // Mål både straks og efter at forhåndsvisningen er opdateret.
    for (const wait of [0, 50, 300]) {
      if (wait) await l.page.waitForTimeout(wait);
      const now = await layout(l.page);
      expect(now, `strøg ${i + 1}, efter ${wait} ms`).toEqual(before);
    }
  }
  await expect(l.page.getByTestId("sig-preview-img")).toBeVisible();
  // Fortryd strøg og ryd må heller ikke flytte feltet.
  await l.page.getByTestId("sig-undo").click();
  await l.page.waitForTimeout(300);
  expect(await layout(l.page), "efter fortryd strøg").toEqual(before);
  await l.page.getByTestId("sig-clear").click();
  await l.page.waitForTimeout(300);
  expect(await layout(l.page), "efter ryd").toEqual(before);
});

test("Å2: skrivefeltet er tydeligt markeret, og forhåndsvisningen har ensfarvet lys baggrund", async () => {
  l = await launch(tmpDir(), [FIX("small.pdf")]);
  await waitForDocument(l.page, "small.pdf");
  await l.page.evaluate(() => window.__folioTest!.edit.enter());
  await expect(l.page.locator(".tool-pill")).toBeVisible();
  await l.page.keyboard.press("g");
  await expect(l.page.getByTestId("sig-pad")).toBeVisible();
  await expect(l.page.getByTestId("sig-pad-hint")).toHaveText(/Skriv her|Sign here/i);
  const style = await l.page.evaluate(() => {
    const pad = getComputedStyle(document.querySelector('[data-testid="sig-pad"]')!);
    const prev = getComputedStyle(document.querySelector('[data-testid="sig-preview"]')!);
    return { padBorderStyle: pad.borderTopStyle, padBorderWidth: parseFloat(pad.borderTopWidth), prevImage: prev.backgroundImage, prevColor: prev.backgroundColor };
  });
  expect(style.padBorderStyle).toBe("solid");
  expect(style.padBorderWidth).toBeGreaterThanOrEqual(2);
  expect(style.prevImage).toBe("none");
  expect(style.prevColor).not.toBe("rgba(0, 0, 0, 0)");
});

/** Laver et lille PNG med "blæk" på hvid baggrund i rendereren (ingen rigtige dokumenter). */
async function inkPng(page: Page, w: number, h: number): Promise<Buffer> {
  const dataUrl = await page.evaluate(([cw, ch]) => {
    const c = document.createElement("canvas");
    c.width = cw; c.height = ch;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cw, ch);
    ctx.strokeStyle = "#000"; ctx.lineWidth = 6;
    ctx.beginPath(); ctx.moveTo(cw * 0.1, ch * 0.6); ctx.lineTo(cw * 0.9, ch * 0.4); ctx.stroke();
    return c.toDataURL("image/png");
  }, [w, h]);
  return Buffer.from(dataUrl.split(",")[1], "base64");
}

test("D5: fanebytte og import flytter hverken forhåndsvisning eller dialog (også i lille vindue)", async () => {
  l = await launch(tmpDir(), [FIX("small.pdf")]);
  await waitForDocument(l.page, "small.pdf");
  await l.app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.unmaximize();
    w.setContentSize(800, 600);
  });
  await l.page.waitForTimeout(300);
  await l.page.evaluate(() => window.__folioTest!.edit.enter());
  await expect(l.page.locator(".tool-pill")).toBeVisible();
  await l.page.keyboard.press("g");
  await expect(l.page.getByTestId("sig-pad")).toBeVisible();
  await l.page.waitForTimeout(400);
  const fixed = async (): Promise<{ preview: number[]; modalTop: number; bodyScroll: number }> => {
    const x = await layout(l!.page);
    return { preview: x.preview, modalTop: x.modal[1], bodyScroll: x.bodyScroll };
  };
  const before = await fixed();
  await stroke(l.page, [[0.1, 0.5], [0.9, 0.52]]);
  await l.page.waitForTimeout(300);
  expect(await fixed(), "lille vindue, efter strøg").toEqual(before);

  await l.page.getByTestId("sig-tab-import").click();
  await l.page.waitForTimeout(300);
  expect(await fixed(), "fanen Import uden billede").toEqual(before);
  for (const [w, h] of [[400, 100], [120, 400]]) {
    await l.page.getByTestId("sig-file").setInputFiles({ name: `blaek-${w}x${h}.png`, mimeType: "image/png", buffer: await inkPng(l.page, w, h) });
    await expect(l.page.getByTestId("sig-preview-img")).toBeVisible();
    await l.page.waitForTimeout(400);
    expect(await fixed(), `import ${w}x${h}`).toEqual(before);
  }
  await l.page.getByTestId("sig-tab-draw").click();
  await l.page.waitForTimeout(300);
  expect(await fixed(), "tilbage til Tegn").toEqual(before);
});

test("D5: kamerafanen (falsk kamera) flytter hverken forhåndsvisning, dialog eller fanepanelets bredde", async () => {
  l = await launch(tmpDir(), [FIX("small.pdf")], { BJPDF_TEST_FAKE_CAMERA: "1" });
  await waitForDocument(l.page, "small.pdf");
  await l.page.evaluate(() => window.__folioTest!.edit.enter());
  await expect(l.page.locator(".tool-pill")).toBeVisible();
  await l.page.keyboard.press("g");
  await expect(l.page.getByTestId("sig-pad")).toBeVisible();
  await l.page.waitForTimeout(400);
  const fixed = async (): Promise<{ preview: number[]; modalTop: number; panelWidth: number }> => {
    const x = await layout(l!.page);
    const panelWidth = await l!.page.evaluate(() => (document.querySelector(".sig-tabpanel") as HTMLElement).clientWidth);
    return { preview: x.preview, modalTop: x.modal[1], panelWidth };
  };
  const before = await fixed();
  await l.page.getByTestId("sig-tab-camera").click();
  await l.page.waitForTimeout(300);
  expect(await fixed(), "fanen Kamera før start").toEqual(before);
  await l.page.getByTestId("sig-use-camera").click();
  await expect(l.page.getByTestId("sig-capture")).toBeVisible({ timeout: 10_000 });
  await l.page.waitForTimeout(800);
  expect(await fixed(), "kamera kører").toEqual(before);
  await l.page.getByTestId("sig-capture").click();
  await l.page.waitForTimeout(1000);
  expect(await fixed(), "efter billede").toEqual(before);
  await l.page.getByTestId("sig-tab-draw").click();
  await l.page.waitForTimeout(300);
  expect(await fixed(), "tilbage til Tegn").toEqual(before);
});
