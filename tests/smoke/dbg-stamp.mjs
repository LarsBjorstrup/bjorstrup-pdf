// Måler: ønsket PDF-rect ind -> gemt rect ud, for alle samlede rotationer.
import { _electron } from "playwright";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
import { readFileSync } from "node:fs";
const app = await _electron.launch({ executablePath: require("electron"), args: [".", "tests/fixtures/geometry.pdf"],
  env: { ...process.env, BJPDF_TEST: "1", BJPDF_TEST_FORCE_PROTOCOL: "1", BJPDF_TEST_USER_DATA: "/tmp/folio-dbg-st-" + Date.now() } });
const page = await app.firstWindow();
page.on("pageerror", e => console.log("PAGEERR", e.message));
await page.waitForFunction(() => window.__folioTest?.getState().view === "document");
const img = await page.evaluate(() => { const c = document.createElement("canvas"); c.width = 300; c.height = 100; const g = c.getContext("2d"); g.fillRect(0,0,300,10); g.fillRect(0,0,10,100); return c.toDataURL(); });
const rects = { 0: [150, 200, 300, 250], 1: [150, 200, 300, 250], 2: [250, 300, 400, 350], 3: [250, 300, 400, 350] };
const vr = Number(process.argv[2] || 0);
await page.evaluate((d) => window.__folioTest.setViewRotation(d), vr);
await page.waitForTimeout(500);
for (const pi of [0, 1, 2, 3]) {
  await page.evaluate(({ pi, r, img }) => window.__folioTest.addStampRaw(pi, r, img), { pi, r: rects[pi], img });
}
const out = `/tmp/folio-dbg-stamp-${vr}.pdf`;
await page.evaluate((p) => window.__folioTest.exportTo(p), out);
const doc = await lib.getDocument({ data: new Uint8Array(readFileSync(out)) }).promise;
for (let i = 1; i <= 4; i++) { const p = await doc.getPage(i); const a = (await p.getAnnotations()).filter(x => x.subtype === "Stamp"); console.log(`view+${vr} side ${i} rotate=${p.rotate} ønsket=${JSON.stringify(rects[i-1])} gemt=${JSON.stringify(a.map(x => x.rect.map(n => Math.round(n))))} annotRot=${a.map(x=>x.rotation)}`); }
await page.evaluate(() => window.folio.setDirty(false));
await app.close();
