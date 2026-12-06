// Kriterie 9: ressourcer ryddes op ved gentagne dokumentskift (hukommelse, DOM, canvas).
import { test, expect } from "playwright/test";
import { FIX, launch, waitForDocument, closeApp, tmpDir, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

test("10 skift mellem stort og lille dokument giver ikke voksende hukommelse eller DOM", async () => {
  l = await launch(tmpDir());
  const cdp = await l.page.context().newCDPSession(l.page);
  await cdp.send("HeapProfiler.enable");
  const heap = async (): Promise<number> => {
    await cdp.send("HeapProfiler.collectGarbage");
    const r = await cdp.send("Runtime.getHeapUsage");
    return r.usedSize;
  };
  const sizes: number[] = [];
  for (let i = 0; i < 10; i++) {
    for (const f of ["large-600.pdf", "small.pdf"]) {
      await l.page.evaluate((p) => window.__folioTest!.openPath(p), FIX(f));
      await waitForDocument(l.page, f);
      if (f === "large-600.pdf") await l.page.evaluate(() => window.__folioTest!.goToPage(300));
    }
    await l.page.waitForTimeout(200);
    sizes.push(await heap());
  }
  const dom = await l.page.evaluate(() => ({ pages: document.querySelectorAll(".pdfViewer .page").length, canvases: document.querySelectorAll("canvas").length }));
  const mb = sizes.map((s) => Math.round(s / 1e5) / 10);
  console.log(`RESSOURCER heap (MB) efter hver runde: ${mb.join(", ")}; sider i DOM ${dom.pages}, canvas ${dom.canvases}`);
  expect(dom.pages).toBe(5);
  expect(sizes[9]).toBeLessThan(sizes[1] * 1.5);
});
