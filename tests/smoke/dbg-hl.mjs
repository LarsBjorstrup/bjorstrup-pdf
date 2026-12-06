import { _electron } from "playwright";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const app = await _electron.launch({ executablePath: require("electron"), args: [".", "tests/fixtures/small.pdf"],
  env: { ...process.env, BJPDF_TEST: "1", BJPDF_TEST_FORCE_PROTOCOL: "1", BJPDF_TEST_USER_DATA: "/tmp/folio-dbg-hl-" + Date.now() } });
const page = await app.firstWindow();
page.on("console", m => console.log("CONSOLE", m.type(), m.text()));
page.on("pageerror", e => console.log("PAGEERR", e.message));
await page.waitForFunction(() => window.__folioTest?.getState().view === "document");
await page.waitForTimeout(800);
console.log(await page.evaluate(() => {
  const spans = document.querySelectorAll(".page[data-page-number='1'] .textLayer span");
  return { spans: spans.length, first: spans[0]?.textContent, layers: document.querySelectorAll(".annotationEditorLayer").length };
}));
console.log("hl", await page.evaluate(() => window.__folioTest.addTestHighlight(0)));
console.log("editors", await page.evaluate(() => window.__folioTest.getEditorCount()), await page.evaluate(() => document.querySelectorAll(".highlightEditor").length));
console.log("ink", await page.evaluate(() => window.__folioTest.addTestInk(1)));
console.log("editors", await page.evaluate(() => window.__folioTest.getEditorCount()), await page.evaluate(() => document.querySelectorAll(".inkEditor").length));
await page.evaluate(() => window.folio.setDirty(false));
await app.close();
