// v1.24: skalerbare sideminiaturer – miniaturerne følger sidepanelets bredde fra meget små til store.
import { test, expect } from "playwright/test";
import type { Page } from "playwright/test";
import { launch, closeApp, tmpDir, FIX, waitForDocument, waitForView, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

type Box = { x: number; y: number; width: number; height: number };
const st = (page: Page) => page.evaluate(() => window.__folioTest!.getState());
const boxOf = async (page: Page, sel: string): Promise<Box> => (await page.locator(sel).first().boundingBox())!;
const settle = (page: Page) => page.waitForTimeout(600);

async function openDoc(page: Page, file: string): Promise<void> {
  await waitForView(page, "library");
  await page.evaluate((p) => window.__folioTest!.openPath(p), FIX(file));
  await waitForDocument(page);
  await expect(page.locator(".thumb canvas").first()).toBeVisible();
}

/** Træk skillelinjen, så sidepanelet får bredden target (px fra vinduets venstre kant). */
async function dragSidebarTo(page: Page, target: number): Promise<void> {
  const sep = (await page.locator(".splitter.for-sidebar").boundingBox())!;
  const cx = sep.x + sep.width / 2;
  const cy = sep.y + Math.min(200, sep.height / 2);
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(target, cy, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(700);
}

interface ThumbInfo { label: string; fw: number; fh: number; cw: number; visible: boolean; numTop: number; frameBottom: number; numVisible: boolean }

async function thumbs(page: Page): Promise<ThumbInfo[]> {
  return page.evaluate(() => {
    const sc = document.querySelector(".sidebar-scroll")!.getBoundingClientRect();
    return [...document.querySelectorAll<HTMLElement>(".thumb")].map((t) => {
      const f = t.querySelector(".thumb-frame")!.getBoundingClientRect();
      const n = t.querySelector(".thumb-num")!.getBoundingClientRect();
      const c = t.querySelector("canvas");
      const r = t.getBoundingClientRect();
      return {
        label: t.getAttribute("aria-label") ?? "", fw: f.width, fh: f.height, cw: c ? c.width : 0,
        visible: r.bottom > sc.top && r.top < sc.bottom, numTop: n.top, frameBottom: f.bottom,
        numVisible: n.width > 0 && n.height > 0 && n.right <= sc.right + 1 && n.left >= sc.left - 1,
      };
    });
  });
}

const overflowX = (page: Page) => page.evaluate(() => {
  const sc = document.querySelector(".sidebar-scroll")!;
  return sc.scrollWidth - sc.clientWidth;
});

test("smalt panel: miniaturerne bliver meget små, mange sider ses på én gang, ingen vandret rulning", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await openDoc(page, "large-600.pdf");
  const before = (await thumbs(page)).filter((t) => t.visible).length;

  await dragSidebarTo(page, 60);
  expect((await st(page)).sidebarOpen).toBe(true);
  const sb = (await boxOf(page, ".sidebar")).width;
  expect(sb).toBeGreaterThanOrEqual(58);
  expect(sb).toBeLessThanOrEqual(64);
  await expect.poll(async () => (await thumbs(page)).filter((t) => t.visible && t.cw > 0).length).toBeGreaterThanOrEqual(8);

  const list = (await thumbs(page)).filter((t) => t.visible);
  expect(list.length).toBeGreaterThan(before * 2);
  for (const t of list) {
    expect(t.fw).toBeGreaterThanOrEqual(24);
    expect(t.fw).toBeLessThanOrEqual(50);
    expect(t.fh / t.fw).toBeCloseTo(842 / 595, 1);
    expect(t.numVisible).toBe(true);
    expect(t.numTop).toBeGreaterThanOrEqual(t.frameBottom - 1);
  }
  expect(await overflowX(page)).toBeLessThanOrEqual(0);
  // Små miniaturer tegnes i lille opløsning.
  const dprSmall = await page.evaluate(() => Math.min(window.devicePixelRatio || 1, 2));
  await expect.poll(async () => (await thumbs(page)).find((t) => t.label === "Page 1")!.cw / dprSmall).toBeLessThanOrEqual(80);

  // Klik på en miniature navigerer også ved meget små miniaturer.
  await page.getByRole("button", { name: "Page 5", exact: true }).click();
  await expect.poll(async () => (await st(page)).page).toBe(5);
});

test("bredt panel: miniaturerne bliver store og gentegnes skarpt i højere opløsning", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await openDoc(page, "large-600.pdf");
  const w0 = (await thumbs(page))[0];

  await dragSidebarTo(page, 520);
  const sb = (await boxOf(page, ".sidebar")).width;
  expect(sb).toBeGreaterThan(480);
  expect(sb).toBeLessThanOrEqual(520);
  const first = async () => (await thumbs(page)).find((t) => t.label === "Page 1")!;
  await expect.poll(async () => (await first()).fw).toBeGreaterThan(w0.fw * 2.5);
  const dpr = await page.evaluate(() => Math.min(window.devicePixelRatio || 1, 2));
  // Skarphed: lærredets pixelbredde dækker den viste bredde gange pixeltætheden (med lidt tolerance).
  await expect.poll(async () => { const t = await first(); return t.cw / (t.fw * dpr); }).toBeGreaterThan(0.9);
  const t = await first();
  expect(t.fh / t.fw).toBeCloseTo(842 / 595, 1);
  expect(await overflowX(page)).toBeLessThanOrEqual(0);

  await page.getByRole("button", { name: "Page 3", exact: true }).click();
  await expect.poll(async () => (await st(page)).page).toBe(3);
});

test("under træk skaleres miniaturerne løbende med CSS uden gentegning for hver pixel", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await openDoc(page, "large-600.pdf");
  await page.evaluate(() => {
    const w = window as unknown as { __thumbWidths: number[]; __canvasIds: Set<HTMLCanvasElement> };
    w.__thumbWidths = [];
    w.__canvasIds = new Set();
    const tick = (): void => {
      const f = document.querySelector(".thumb-frame");
      const c = document.querySelector(".thumb canvas");
      if (f) w.__thumbWidths.push(f.getBoundingClientRect().width);
      if (c) w.__canvasIds.add(c as HTMLCanvasElement);
      if ((window as unknown as { __track?: boolean }).__track) requestAnimationFrame(tick);
    };
    (window as unknown as { __track?: boolean }).__track = true;
    requestAnimationFrame(tick);
  });
  const sep = (await page.locator(".splitter.for-sidebar").boundingBox())!;
  const cy = sep.y + 200;
  await page.mouse.move(sep.x + sep.width / 2, cy);
  await page.mouse.down();
  await page.mouse.move(480, cy, { steps: 40 });
  const during = await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>(".thumb canvas")!;
    return { fw: document.querySelector(".thumb-frame")!.getBoundingClientRect().width, cw: c.width };
  });
  await page.mouse.up();
  await page.waitForTimeout(800);
  const samples = await page.evaluate(() => {
    (window as unknown as { __track?: boolean }).__track = false;
    const w = window as unknown as { __thumbWidths: number[]; __canvasIds: Set<HTMLCanvasElement> };
    return { widths: w.__thumbWidths, canvases: w.__canvasIds.size };
  });
  const distinct = new Set(samples.widths.map((x) => Math.round(x))).size;
  expect(distinct).toBeGreaterThan(8); // bredden ændrer sig løbende under træk
  // Monotont: miniaturen bliver aldrig mindre, når panelet bliver bredere.
  for (let i = 1; i < samples.widths.length; i++) expect(samples.widths[i]).toBeGreaterThanOrEqual(samples.widths[i - 1] - 0.01);
  // Under trækket er lærredet endnu ikke gentegnet i den store bredde (kun CSS-skalering).
  const dprDrag = await page.evaluate(() => Math.min(window.devicePixelRatio || 1, 2));
  expect(during.cw / dprDrag).toBeLessThan(during.fw * 0.9);
  // Få lærreder i alt: ikke et nyt lærred pr. pixel.
  expect(samples.canvases).toBeLessThanOrEqual(4);
  const dpr = await page.evaluate(() => Math.min(window.devicePixelRatio || 1, 2));
  await expect.poll(async () => {
    const t = (await thumbs(page)).find((x) => x.label === "Page 1")!;
    return t.cw / (t.fw * dpr);
  }).toBeGreaterThan(0.9);
});

test("blandede sidestørrelser beholder hver sit format ved smal og bred bredde", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await openDoc(page, "v124/mixed-sizes.pdf");
  const ratios = async () => {
    const list = await thumbs(page);
    const get = (n: number) => list.find((t) => t.label === `Page ${n}`)!;
    return [1, 2, 3, 4].map((n) => { const t = get(n); return t.fh / t.fw; });
  };
  for (const target of [60, 184, 500]) {
    await dragSidebarTo(page, target);
    await expect.poll(async () => (await thumbs(page)).filter((t) => t.cw > 0).length).toBe(4);
    const [p1, land, p3, sq] = await ratios();
    expect(p1).toBeCloseTo(842 / 595, 1);
    expect(land).toBeCloseTo(595 / 842, 1);
    expect(p3).toBeCloseTo(842 / 595, 1);
    expect(sq).toBeCloseTo(1, 1);
    expect(await overflowX(page)).toBeLessThanOrEqual(0);
  }
});

test("bredden huskes efter genstart, også når panelet er meget smalt", async () => {
  const profile = tmpDir();
  l = await launch(profile);
  let page = l.page;
  await openDoc(page, "small.pdf");
  await dragSidebarTo(page, 64);
  const w = (await boxOf(page, ".sidebar")).width;
  expect(w).toBeLessThan(70);
  await settle(page);
  await closeApp(l);

  l = await launch(profile);
  page = l.page;
  await openDoc(page, "small.pdf");
  expect(Math.abs((await boxOf(page, ".sidebar")).width - w)).toBeLessThanOrEqual(2);
  const t = (await thumbs(page))[0];
  expect(t.fw).toBeLessThan(56);
});

test("rulning i det smalle panel indlæser senere sider, og rotation bevarer formatet", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await openDoc(page, "large-600.pdf");
  await dragSidebarTo(page, 60);
  await page.evaluate(() => { document.querySelector(".sidebar-scroll")!.scrollTop = 6000; });
  await expect.poll(async () => (await thumbs(page)).filter((t) => t.visible && t.cw > 0).length).toBeGreaterThanOrEqual(8);
  const labels = (await thumbs(page)).filter((t) => t.visible).map((t) => Number(t.label.replace("Page ", "")));
  expect(Math.min(...labels)).toBeGreaterThan(20);

  await dragSidebarTo(page, 300);
  await page.evaluate(() => { document.querySelector(".sidebar-scroll")!.scrollTop = 0; });
  const rot = page.getByRole("button", { name: "Rotate clockwise" }).first();
  await expect(rot).toBeVisible();
  {
    await rot.click();
    await expect.poll(async () => (await st(page)).rotation).toBe(90);
    await expect.poll(async () => { const t = (await thumbs(page)).find((x) => x.label === "Page 1"); return t ? t.fh / t.fw : 0; }).toBeCloseTo(595 / 842, 1);
  }
});

test("lille dokument: ingen flimren mellem rullebjælke til og fra ved nogen bredde", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await openDoc(page, "small.pdf");
  for (let target = 60; target <= 520; target += 20) {
    await dragSidebarTo(page, target);
    const a = await page.evaluate(() => document.querySelector(".sidebar-scroll")!.clientWidth);
    await page.waitForTimeout(250);
    const b = await page.evaluate(() => document.querySelector(".sidebar-scroll")!.clientWidth);
    expect(b).toBe(a);
    const widths = await page.evaluate(() => [...document.querySelectorAll(".thumb-frame")].map((f) => f.getBoundingClientRect().width));
    await page.waitForTimeout(150);
    const widths2 = await page.evaluate(() => [...document.querySelectorAll(".thumb-frame")].map((f) => f.getBoundingClientRect().width));
    expect(widths2).toEqual(widths);
  }
});

test("aktiv side holdes synlig i miniaturerne, når panelet skifter fra smalt til bredt", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await openDoc(page, "large-600.pdf");
  await dragSidebarTo(page, 60);
  await page.evaluate(() => window.__folioTest!.goToPage(40));
  await expect.poll(async () => (await st(page)).page).toBe(40);
  const activeVisible = () => page.evaluate(() => {
    const t = document.querySelector<HTMLElement>('.thumb[aria-label="Page 40"]');
    if (!t) return false;
    const sc = document.querySelector(".sidebar-scroll")!.getBoundingClientRect();
    const r = t.getBoundingClientRect();
    return r.top >= sc.top - 1 && r.bottom <= sc.bottom + 1;
  });
  await expect.poll(activeVisible).toBe(true);
  await dragSidebarTo(page, 500);
  await expect.poll(activeVisible).toBe(true);
  await dragSidebarTo(page, 64);
  await expect.poll(activeVisible).toBe(true);
});

test("aktiv markering og sidetal klippes ikke ved smalle og mellembrede paneler", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await openDoc(page, "small.pdf");
  for (const target of [60, 80, 100, 112, 125, 140, 184]) {
    await dragSidebarTo(page, target);
    const ok = await page.evaluate(() => {
      const t = document.querySelector<HTMLElement>(".thumb.is-active")!;
      const f = t.querySelector(".thumb-frame")!.getBoundingClientRect();
      const n = t.querySelector(".thumb-num")!.getBoundingClientRect();
      const r = t.getBoundingClientRect();
      const sc = document.querySelector(".sidebar-scroll")!.getBoundingClientRect();
      const outline = 5;
      return f.top - outline >= r.top - 0.5 && n.bottom <= r.bottom + 0.5 && n.top >= f.bottom + outline - 0.5
        && f.left - outline >= sc.left - 0.5 && f.right + outline <= sc.right + 0.5;
    });
    expect(ok, `bredde ${target}`).toBe(true);
  }
});

test("brugerens rulning i panelet bliver ikke trukket tilbage til den aktive side", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await openDoc(page, "large-600.pdf");
  const rowH = await page.evaluate(() => document.querySelector<HTMLElement>(".thumb")!.getBoundingClientRect().height);
  await page.evaluate((d) => { document.querySelector(".sidebar-scroll")!.scrollTop = d; }, rowH * 1.5);
  await page.waitForTimeout(300);
  const a = await page.evaluate(() => document.querySelector(".sidebar-scroll")!.scrollTop);
  expect(a).toBeGreaterThan(rowH);
  await page.waitForTimeout(1500);
  const b = await page.evaluate(() => document.querySelector(".sidebar-scroll")!.scrollTop);
  expect(Math.abs(b - a)).toBeLessThanOrEqual(1);
  expect((await st(page)).page).toBe(1);
});

test("tastatur: miniaturerne kan få fokus og vælges med Enter ved smalt og bredt panel", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await openDoc(page, "large-600.pdf");
  for (const target of [60, 480]) {
    await dragSidebarTo(page, target);
    const btn = page.getByRole("button", { name: "Page 2", exact: true });
    await btn.focus();
    await expect(btn).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Page 3", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await st(page)).page).toBe(3);
    await expect(page.getByRole("button", { name: "Page 3", exact: true })).toHaveAttribute("aria-current", "page");
    await page.evaluate(() => window.__folioTest!.goToPage(1));
    await expect.poll(async () => (await st(page)).page).toBe(1);
  }
});

test("træk frem og tilbage: miniaturer, der kom frem undervejs, bliver skarpe igen", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await openDoc(page, "large-600.pdf");
  const sep = (await page.locator(".splitter.for-sidebar").boundingBox())!;
  const cy = sep.y + 200;
  await page.mouse.move(sep.x + sep.width / 2, cy);
  await page.mouse.down();
  // Langsomt smallere, men ikke så meget, at den gamle tegnebredde bliver for stor (under halvdelen).
  for (let x = 180; x >= 112; x -= 4) {
    await page.mouse.move(x, cy);
    await page.waitForTimeout(40);
  }
  await expect.poll(async () => Math.round((await boxOf(page, ".sidebar")).width)).toBe(112);
  // Rul ned, mens panelet holdes smalt, så rækker, der ikke var tegnet før, monteres og tegnes.
  for (let i = 0; i < 6; i++) {
    await page.evaluate(() => { document.querySelector(".sidebar-scroll")!.scrollTop += 400; });
    await page.waitForTimeout(150);
  }
  await expect.poll(async () => (await thumbs(page)).filter((t) => t.visible && t.cw > 0).length).toBeGreaterThan(0);
  const mounted = (await thumbs(page)).filter((t) => t.visible).map((t) => t.label);
  expect(mounted.some((n) => Number(n.replace("Page ", "")) > 10)).toBe(true);
  // Tilbage til udgangsbredden.
  for (let x = 112; x <= 184; x += 4) {
    await page.mouse.move(x, cy);
    await page.waitForTimeout(40);
  }
  await page.mouse.up();
  await expect.poll(async () => Math.round((await boxOf(page, ".sidebar")).width)).toBe(184);
  const dpr = await page.evaluate(() => Math.min(window.devicePixelRatio || 1, 2));
  const sharpness = async () => {
    const list = (await thumbs(page)).filter((t) => t.visible);
    return list.length > 0 && list.every((t) => t.cw > 0) ? Math.min(...list.map((t) => t.cw / (t.fw * dpr))) : 0;
  };
  await expect.poll(sharpness, { timeout: 10_000 }).toBeGreaterThanOrEqual(0.8);
  await page.waitForTimeout(800);
  expect(await sharpness()).toBeGreaterThanOrEqual(0.8);
});

// ---- Regressionstests for Esters fund D1–D3 (gentest af v1.24) ----

test("D1: meget høj side (1:50) vises helt i miniaturen, og lærredet holder sig under 4 mio. pixel", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await openDoc(page, "v124/ekstrem.pdf");
  for (const target of [184, 520]) {
    await dragSidebarTo(page, target);
    await page.waitForTimeout(600);
    const info = await page.evaluate(() => {
      const t = document.querySelector<HTMLElement>('.thumb[aria-label="Page 1"]')!;
      const f = t.querySelector<HTMLElement>(".thumb-frame")!;
      const c = f.querySelector("canvas")!;
      const fr = f.getBoundingClientRect();
      // Hvor ligger sidens indhold i lærredet? Tegn lærredet i rammens størrelse med object-fit og find røde kantpixel.
      const cs = getComputedStyle(c);
      return {
        sb: Math.round(document.querySelector(".sidebar")!.getBoundingClientRect().width),
        fw: fr.width, fh: fr.height, cw: c.width, ch: c.height,
        objectFit: cs.objectFit, cssH: c.getBoundingClientRect().height, cssW: c.getBoundingClientRect().width,
        canvasAspect: c.height / c.width,
      };
    });
    expect(info.canvasAspect, "lærredet har sidens rigtige format 1:50").toBeGreaterThan(45);
    expect(info.cw * info.ch, "lærredets pixelareal ved bredde " + target).toBeLessThanOrEqual(4_000_000);
    expect(info.objectFit).toBe("contain");
    // Hele siden vises: lærredets indhold skaleres ind i rammen, så både top og bund er inden for rammen.
    const scale = Math.min(info.fw / info.cw, info.fh / info.ch);
    const shownH = info.ch * scale;
    const shownW = info.cw * scale;
    expect(shownH).toBeLessThanOrEqual(info.fh + 1);
    expect(shownW).toBeLessThanOrEqual(info.fw + 1);
    // Rammens element (lærredet) er ikke højere end rammen, så intet klippes af overflow: hidden.
    expect(info.cssH).toBeLessThanOrEqual(info.fh + 1);
    // Top- og bundkant af siden findes i lærredet.
    const edges = await page.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>('.thumb[aria-label="Page 1"] canvas')!;
      const ctx = c.getContext("2d")!;
      const red = (y0: number, y1: number): boolean => {
        const d = ctx.getImageData(0, y0, c.width, y1 - y0).data;
        for (let i = 0; i < d.length; i += 4) if (d[i] > 120 && d[i + 1] < 90 && d[i + 2] < 90) return true;
        return false;
      };
      const band = Math.max(2, Math.round(c.height * 0.01));
      return { top: red(0, band), bottom: red(c.height - band, c.height) };
    });
    expect(edges.top, "øverste kant ved bredde " + target).toBe(true);
    expect(edges.bottom, "nederste kant ved bredde " + target).toBe(true);
  }
  // Normale sider fylder stadig rammen helt (ingen synlig ændring).
  const normal = await page.evaluate(() => {
    const f = document.querySelector<HTMLElement>('.thumb[aria-label="Page 3"] .thumb-frame')!;
    const c = f.querySelector("canvas")!;
    const fr = f.getBoundingClientRect();
    const fit = Math.min(fr.width / c.width, fr.height / c.height);
    return { fw: fr.width, fh: fr.height, dw: c.width * fit, dh: c.height * fit };
  });
  expect(Math.abs(normal.dw - normal.fw)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(normal.dh - normal.fh)).toBeLessThanOrEqual(1.5);
});

test("D2: panelet bliver i bunden, når bredden ændres frem og tilbage", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await openDoc(page, "large-600.pdf");
  await dragSidebarTo(page, 300);
  const pos = () => page.evaluate(() => {
    const el = document.querySelector(".sidebar-scroll")!;
    return { top: el.scrollTop, max: el.scrollHeight - el.clientHeight };
  });
  await page.evaluate(() => { const el = document.querySelector(".sidebar-scroll")!; el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(800);
  let p = await pos();
  expect(p.max - p.top).toBeLessThanOrEqual(2);
  for (const target of [120, 300, 520, 300]) {
    await dragSidebarTo(page, target);
    await page.waitForTimeout(600);
    p = await pos();
    expect(p.max - p.top, "afstand til bunden ved bredde " + target).toBeLessThanOrEqual(2);
  }
});

test("D3: aktiv miniature, der er højere end panelet og kun delvist synlig, rulles frem", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await openDoc(page, "large-600.pdf");
  await dragSidebarTo(page, 520);
  await l.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setBounds({ width: 1200, height: 420 }); });
  await page.waitForTimeout(800);
  const geo = () => page.evaluate(() => {
    const el = document.querySelector(".sidebar-scroll")!;
    const t = document.querySelector<HTMLElement>('.thumb[aria-label="Page 2"]');
    const sr = el.getBoundingClientRect();
    const r = t?.getBoundingClientRect();
    const n = t?.querySelector(".thumb-num")?.getBoundingClientRect();
    return {
      scrollTop: el.scrollTop, clientH: el.clientHeight,
      rowTop: r ? r.top - sr.top : NaN, rowBottom: r ? r.bottom - sr.top : NaN, rowH: r ? r.height : NaN,
      numVisible: !!n && n.top >= sr.top - 1 && n.bottom <= sr.bottom + 1,
    };
  });
  let g = await geo();
  expect(g.rowH).toBeGreaterThan(g.clientH);
  // Rul, så kun toppen af side 2 lige er synlig nederst i panelet.
  await page.evaluate((d) => { document.querySelector(".sidebar-scroll")!.scrollTop = d; }, g.scrollTop + g.rowTop - (g.clientH - 40));
  await page.waitForTimeout(500);
  g = await geo();
  expect(g.rowTop).toBeGreaterThan(0);
  expect(g.rowTop).toBeLessThan(g.clientH);
  expect(g.rowBottom).toBeGreaterThan(g.clientH);
  await page.evaluate(() => window.__folioTest!.goToPage(2));
  await expect.poll(async () => (await st(page)).page).toBe(2);
  await expect.poll(async () => Math.abs((await geo()).rowTop), { timeout: 5000 }).toBeLessThanOrEqual(2);
  g = await geo();
  expect(g.numVisible).toBe(false); // rækken er højere end panelet; toppen står øverst
});

const scrollPos = (page: Page) => page.evaluate(() => {
  const el = document.querySelector(".sidebar-scroll")!;
  return { top: el.scrollTop, max: el.scrollHeight - el.clientHeight };
});

async function wheelSidebarUp(page: Page, px: number): Promise<void> {
  const b = (await page.locator(".sidebar-scroll").boundingBox())!;
  await page.mouse.move(b.x + 40, b.y + 200);
  await page.mouse.wheel(0, -px);
  await page.waitForTimeout(800);
}

test("D4: panelet bliver, hvor brugeren rullede op fra bunden, når bredden ændres", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await openDoc(page, "large-600.pdf");
  await dragSidebarTo(page, 300);
  await page.evaluate(() => { const el = document.querySelector(".sidebar-scroll")!; el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(800);
  let p = await scrollPos(page);
  expect(p.max - p.top).toBeLessThanOrEqual(2);
  await wheelSidebarUp(page, 600);
  p = await scrollPos(page);
  const up = p.max - p.top;
  expect(up).toBeGreaterThan(400);
  const before = p.top;
  // Ved 120 px er indholdet så lavt, at positionen kan blive klemt til bunden; ankeret skal stadig bevares.
  await dragSidebarTo(page, 120);
  await page.waitForTimeout(600);
  await dragSidebarTo(page, 300);
  await page.waitForTimeout(600);
  p = await scrollPos(page);
  expect(p.max - p.top, "afstand til bunden efter 300 → 120 → 300").toBeGreaterThan(400);
  expect(Math.abs(p.top - before), "rulningen efter 300 → 120 → 300").toBeLessThanOrEqual(3);

  // Samme, når rulningen først sættes og derefter flyttes lidt med hjulet.
  await page.evaluate(() => { const el = document.querySelector(".sidebar-scroll")!; el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(800);
  // Sæt rulningen lidt op fra bunden og rul videre med hjulet (samme som «scrollTop sat + lille hjul»).
  await page.evaluate(() => { const el = document.querySelector(".sidebar-scroll")!; el.scrollTop = el.scrollHeight - el.clientHeight - 500; });
  await page.waitForTimeout(400);
  await wheelSidebarUp(page, 100);
  await page.waitForTimeout(600);
  p = await scrollPos(page);
  const keyBefore = p.top;
  expect(p.max - p.top).toBeGreaterThan(50);
  await dragSidebarTo(page, 120);
  await page.waitForTimeout(600);
  await dragSidebarTo(page, 300);
  await page.waitForTimeout(600);
  p = await scrollPos(page);
  expect(Math.abs(p.top - keyBefore), "rulningen efter lille hjul og 300 → 120 → 300").toBeLessThanOrEqual(3);

  // Klik på en synlig miniature (ingen rulning) må ikke få en senere klemt rulning til at gælde som brugerens.
  await page.evaluate(() => { const el = document.querySelector(".sidebar-scroll")!; el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(800);
  await wheelSidebarUp(page, 600);
  p = await scrollPos(page);
  const clickBefore = p.top;
  expect(p.max - p.top).toBeGreaterThan(400);
  const target = await page.evaluate(() => {
    const el = document.querySelector(".sidebar-scroll")!;
    const r = el.getBoundingClientRect();
    const t = [...el.querySelectorAll<HTMLElement>(".thumb")].find((x) => { const b = x.getBoundingClientRect(); return b.top >= r.top && b.bottom <= r.bottom; });
    return t?.getAttribute("aria-label") ?? null;
  });
  expect(target).not.toBeNull();
  await page.locator('.thumb[aria-label="' + target + '"]').click();
  await page.waitForTimeout(500);
  p = await scrollPos(page);
  const afterClick = p.top;
  await dragSidebarTo(page, 120);
  await page.waitForTimeout(600);
  await dragSidebarTo(page, 300);
  await page.waitForTimeout(600);
  p = await scrollPos(page);
  expect(p.max - p.top, "afstand til bunden efter klik og 300 → 120 → 300").toBeGreaterThan(100);
  expect(Math.abs(p.top - afterClick), "rulningen efter klik og 300 → 120 → 300 (før klik " + Math.round(clickBefore) + ")").toBeLessThanOrEqual(3);
});

test("D5: lærredsloftet holder ved første visning med gemt bredt panel", async () => {
  const dir = tmpDir();
  l = await launch(dir);
  let page = l.page;
  await openDoc(page, "large-600.pdf");
  await dragSidebarTo(page, 520);
  await page.waitForTimeout(800);
  await closeApp(l);
  l = null;
  l = await launch(dir, [FIX("v124/ekstrem.pdf")]);
  page = l.page;
  await waitForDocument(page);
  await expect.poll(async () => page.locator(".thumb canvas").count(), { timeout: 8000 }).toBeGreaterThanOrEqual(4);
  await page.waitForTimeout(1500);
  const sb = await page.evaluate(() => Math.round(document.querySelector(".sidebar")!.getBoundingClientRect().width));
  expect(sb).toBeGreaterThanOrEqual(500);
  const px = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".thumb")].map((t) => {
    const c = t.querySelector("canvas");
    return { l: t.getAttribute("aria-label"), px: c ? c.width * c.height : 0 };
  }));
  for (const t of px) expect(t.px, t.l + " pixel").toBeLessThanOrEqual(4_000_000);
  expect(px.find((t) => t.l === "Page 1")!.px).toBeGreaterThan(0);
});

test("D6: alle synlige miniaturer tegnes efter rotation ved bredt panel i dokument med ekstreme sider", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await openDoc(page, "v124/ekstrem.pdf");
  await dragSidebarTo(page, 520);
  await page.waitForTimeout(1000);
  const missing = () => page.evaluate(() => {
    const el = document.querySelector(".sidebar-scroll")!;
    const r = el.getBoundingClientRect();
    return [...el.querySelectorAll<HTMLElement>(".thumb")]
      .filter((t) => { const b = t.getBoundingClientRect(); return b.bottom > r.top && b.top < r.bottom; })
      .filter((t) => !t.querySelector("canvas"))
      .map((t) => t.getAttribute("aria-label"));
  });
  for (let i = 0; i < 2; i++) {
    await page.getByRole("button", { name: "Rotate clockwise" }).first().click();
    await page.waitForTimeout(6000);
    expect(await missing(), "miniaturer uden lærred efter rotation " + (i + 1) * 90).toEqual([]);
    const scales = await page.evaluate(() => window.__folioTest!.getState().scale);
    await page.waitForTimeout(700);
    expect(await page.evaluate(() => window.__folioTest!.getState().scale), "skalaen står stille").toBeCloseTo(scales, 4);
  }
});

const bottomState = (page: Page) => page.evaluate(() => {
  const el = document.querySelector(".sidebar-scroll")!;
  const r = el.getBoundingClientRect();
  const last = [...el.querySelectorAll<HTMLElement>(".thumb")].find((t) => t.getAttribute("aria-label") === "Page 600");
  const b = last?.getBoundingClientRect();
  return {
    page: window.__folioTest!.getState().page,
    fromBottom: el.scrollHeight - el.clientHeight - el.scrollTop,
    last600: !!b && b.bottom > r.top && b.top < r.bottom,
  };
});

test("D7: panelet bliver i bunden ved 300 → 120 → 300, når den aktuelle side er 598 eller 599", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await openDoc(page, "large-600.pdf");
  await dragSidebarTo(page, 300);
  for (const pg of [598, 599]) {
    await page.evaluate((n) => window.__folioTest!.goToPage(n), pg);
    await expect.poll(async () => (await st(page)).page).toBe(pg);
    await page.waitForTimeout(600);
    // Rul lidt op og derefter i bund med hjulet, så bunden nås ved brugerens egen rulning.
    await wheelSidebarUp(page, 600);
    expect((await bottomState(page)).fromBottom, "rullet op fra bunden").toBeGreaterThan(2);
    const bb = (await page.locator(".sidebar-scroll").boundingBox())!;
    await page.mouse.move(bb.x + 40, bb.y + 200);
    for (let i = 0; i < 4; i++) {
      await page.mouse.wheel(0, 20000);
      await page.waitForTimeout(150);
    }
    await page.waitForTimeout(800);
    let s = await bottomState(page);
    expect(s.fromBottom, "udgangspunkt i bund").toBeLessThanOrEqual(2);
    await dragSidebarTo(page, 120);
    await page.waitForTimeout(600);
    s = await bottomState(page);
    expect(s.fromBottom, "afstand til bunden ved 120 px, aktuel side " + pg).toBeLessThanOrEqual(2);
    await dragSidebarTo(page, 300);
    await page.waitForTimeout(600);
    s = await bottomState(page);
    expect(s.fromBottom, "afstand til bunden efter 300 → 120 → 300, aktuel side " + pg).toBeLessThanOrEqual(2);
    expect(s.last600, "side 600 synlig, aktuel side " + pg).toBe(true);
  }
  // Aktuel side 599, brugeren står 600 px over bunden: positionen bevares også.
  await wheelSidebarUp(page, 600);
  await page.waitForTimeout(600);
  const up = await page.evaluate(() => document.querySelector(".sidebar-scroll")!.scrollTop);
  expect((await bottomState(page)).fromBottom, "600 px over bunden").toBeGreaterThan(400);
  await dragSidebarTo(page, 120);
  await page.waitForTimeout(600);
  await dragSidebarTo(page, 300);
  await page.waitForTimeout(600);
  const after = await page.evaluate(() => document.querySelector(".sidebar-scroll")!.scrollTop);
  expect(Math.abs(after - up), "rulningen 600 px over bunden med aktuel side 599").toBeLessThanOrEqual(3);
});

test("D7: aktiv side nær slutningen, centreret i smalt panel, holdes synlig når panelet bliver bredt", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await openDoc(page, "large-600.pdf");
  await dragSidebarTo(page, 120);
  await page.evaluate(() => window.__folioTest!.goToPage(598));
  await expect.poll(async () => (await st(page)).page).toBe(598);
  await page.waitForTimeout(600);
  const activeVisible = () => page.evaluate(() => {
    const t = document.querySelector<HTMLElement>('.thumb[aria-label="Page 598"]');
    if (!t) return false;
    const sc = document.querySelector(".sidebar-scroll")!.getBoundingClientRect();
    const r = t.getBoundingClientRect();
    return r.top >= sc.top - 1 && r.bottom <= sc.bottom + 1;
  });
  expect(await activeVisible()).toBe(true);
  await dragSidebarTo(page, 300);
  await expect.poll(activeVisible, { timeout: 5000 }).toBe(true);
  await dragSidebarTo(page, 500);
  await expect.poll(activeVisible, { timeout: 5000 }).toBe(true);
});

test("D7: klik på en miniature nær bunden i smalt panel holder den valgte side synlig, når panelet bliver bredt", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await openDoc(page, "large-600.pdf");
  await dragSidebarTo(page, 120);
  await page.evaluate(() => window.__folioTest!.goToPage(596));
  await expect.poll(async () => (await st(page)).page).toBe(596);
  await page.waitForTimeout(1500);
  const target = page.locator('.thumb[aria-label="Page 599"]');
  await expect(target).toBeVisible();
  await target.click();
  await expect.poll(async () => (await st(page)).page).toBe(599);
  await page.waitForTimeout(800);
  const activeVisible = () => page.evaluate(() => {
    const t = document.querySelector<HTMLElement>('.thumb[aria-label="Page 599"]');
    if (!t) return false;
    const sc = document.querySelector(".sidebar-scroll")!.getBoundingClientRect();
    const r = t.getBoundingClientRect();
    return r.top >= sc.top - 1 && r.bottom <= sc.bottom + 1;
  });
  expect(await activeVisible()).toBe(true);
  await dragSidebarTo(page, 500);
  await expect.poll(activeVisible, { timeout: 5000 }).toBe(true);
});

// ---- v1.25: Esters D8 og D9 (testrapport Bjorstrup-PDF v1.24 v1.03) ----
const visible598 = (page: Page) => page.evaluate(() => {
  const t = document.querySelector<HTMLElement>('.thumb[aria-label="Page 598"]');
  if (!t) return false;
  const sc = document.querySelector(".sidebar-scroll")!.getBoundingClientRect();
  const r = t.getBoundingClientRect();
  return r.top >= sc.top - 1 && r.bottom <= sc.bottom + 1;
});

async function bottomByWheel(page: Page): Promise<void> {
  const bb = (await page.locator(".sidebar-scroll").boundingBox())!;
  await page.mouse.move(bb.x + 40, bb.y + 200);
  for (let i = 0; i < 4; i++) {
    await page.mouse.wheel(0, 20000);
    await page.waitForTimeout(150);
  }
  await page.waitForTimeout(800);
}

test("D8: valg af miniature med Enter holder den valgte side synlig, når panelet bliver bredt", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await openDoc(page, "large-600.pdf");
  await dragSidebarTo(page, 120);
  await page.evaluate(() => window.__folioTest!.goToPage(590));
  await expect.poll(async () => (await st(page)).page).toBe(590);
  await page.waitForTimeout(800);
  await bottomByWheel(page);
  expect((await bottomState(page)).fromBottom, "udgangspunkt i bund").toBeLessThanOrEqual(2);
  const target = page.locator('.thumb[aria-label="Page 598"]');
  await expect(target).toBeVisible();
  await target.focus();
  await expect(target).toBeFocused();
  // Fokus må ikke selv have rullet panelet.
  expect((await bottomState(page)).fromBottom, "stadig i bund efter fokus").toBeLessThanOrEqual(2);
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await st(page)).page).toBe(598);
  await page.waitForTimeout(800);
  expect(await visible598(page)).toBe(true);
  await dragSidebarTo(page, 500);
  await expect.poll(visible598.bind(null, page), { timeout: 5000 }).toBe(true);
});

test("D9: touch-rulning i bund i smalt panel fastholdes, når panelet udvides", async () => {
  l = await launch(tmpDir());
  const page = l.page;
  await openDoc(page, "large-600.pdf");
  await dragSidebarTo(page, 120);
  await page.evaluate(() => window.__folioTest!.goToPage(598));
  await expect.poll(async () => (await st(page)).page).toBe(598);
  await page.waitForTimeout(800);
  // Start lidt over bunden, så fingeren kan rulle nedad til bunden.
  await wheelSidebarUp(page, 400);
  expect((await bottomState(page)).fromBottom).toBeGreaterThan(100);
  const thumb = await page.evaluate(() => {
    const sc = document.querySelector(".sidebar-scroll")!.getBoundingClientRect();
    const t = [...document.querySelectorAll<HTMLElement>(".thumb")].map((e) => e.getBoundingClientRect())
      .find((r) => r.top > sc.top + 150 && r.bottom < sc.bottom - 20)!;
    return { x: t.left + t.width / 2, y: t.top + t.height / 2 };
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: thumb.x, y: thumb.y }] });
  for (let i = 1; i <= 12; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: thumb.x, y: thumb.y - i * 60 }] });
    await page.waitForTimeout(16);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForTimeout(1200);
  const s = await bottomState(page);
  console.log("D9 efter touch", JSON.stringify(s), "startside", (await st(page)).page);
  expect(s.fromBottom, "touch rullede i bund").toBeLessThanOrEqual(2);
  await dragSidebarTo(page, 500);
  await page.waitForTimeout(800);
  const after = await bottomState(page);
  console.log("D9 ved 500", JSON.stringify(after));
  expect(after.fromBottom, "panelet bliver i bunden efter touch-rulning").toBeLessThanOrEqual(2);
});

// ---- Gentest 1: Esters D11 (testrapport Bjorstrup-PDF v1.25 v1.00) ----
for (const holdMs of [600, 1000]) {
  test(`D11: mellemrum holdt ${holdMs} ms på miniature 598 holder den valgte side synlig, når panelet bliver bredt`, async () => {
    l = await launch(tmpDir());
    const page = l.page;
    await openDoc(page, "large-600.pdf");
    await dragSidebarTo(page, 120);
    await page.evaluate(() => window.__folioTest!.goToPage(590));
    await expect.poll(async () => (await st(page)).page).toBe(590);
    await page.waitForTimeout(800);
    await bottomByWheel(page);
    expect((await bottomState(page)).fromBottom, "udgangspunkt i bund").toBeLessThanOrEqual(2);
    const target = page.locator('.thumb[aria-label="Page 598"]');
    await expect(target).toBeVisible();
    await target.focus();
    await expect(target).toBeFocused();
    await page.keyboard.down(" ");
    await page.waitForTimeout(holdMs);
    await page.keyboard.up(" ");
    await expect.poll(async () => (await st(page)).page).toBe(598);
    await page.waitForTimeout(800);
    expect(await visible598(page)).toBe(true);
    await dragSidebarTo(page, 500);
    await expect.poll(visible598.bind(null, page), { timeout: 5000 }).toBe(true);
  });
}
