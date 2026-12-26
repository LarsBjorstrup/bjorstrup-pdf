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
