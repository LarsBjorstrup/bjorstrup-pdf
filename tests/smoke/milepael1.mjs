// Milepæl 1 røgtest: starter Folio (isoleret profil), åbner PDF, søger og navigerer.
import { _electron } from "playwright";
import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import os from "node:os"; import path from "node:path";
const require = createRequire(import.meta.url);
const electronPath = require("electron");
const pdf = path.resolve(process.argv[2] || "tests/fixtures/small.pdf");
const shot = process.argv[3] || path.join(os.tmpdir(), "folio-m1.png");
const userData = mkdtempSync(path.join(os.tmpdir(), "folio-m1-"));
const t0 = Date.now();
const app = await _electron.launch({ executablePath: electronPath, args: [".", pdf],
  env: { ...process.env, BJPDF_TEST: "1", BJPDF_TEST_FORCE_PROTOCOL: "1", BJPDF_TEST_USER_DATA: userData } });
const logs = [];
try {
  const page = await app.firstWindow();
  page.on("console", m => logs.push(`[${m.type()}] ${m.text()}`));
  page.on("pageerror", e => logs.push(`[pageerror] ${e.message}`));
  await page.waitForFunction(() => !!window.__folioTest, null, { timeout: 30000 });
  await page.waitForFunction(() => window.__folioTest.getState().view === "document" && window.__folioTest.getState().pageCount > 0, null, { timeout: 30000 });
  const opened = Date.now() - t0;
  const s1 = await page.evaluate(() => window.__folioTest.getState());
  const q = process.argv[4] || "Lorem";
  const found = await page.evaluate((q) => window.__folioTest.search(q), q);
  const target = Math.min(3, s1.pageCount);
  await page.evaluate((n) => window.__folioTest.goToPage(n), target);
  await page.waitForTimeout(500);
  const s2 = await page.evaluate(() => window.__folioTest.getState());
  const rendered = await page.evaluate(() => window.__folioTest.renderedPageCount());
  await page.screenshot({ path: shot });
  console.log(JSON.stringify({ openedMs: opened, view: s1.view, name: s1.name, pageCount: s1.pageCount, search: { q, ...found }, pageAfterNav: s2.page, target, rendered, shot }, null, 1));
  const ok = s1.view === "document" && found.total > 0 && s2.page === target;
  console.log(ok ? "MILEPÆL1: OK" : "MILEPÆL1: AFVIGELSE");
} catch (e) { console.log("FEJL i røgtest:", e.message); }
finally { console.log(logs.slice(0, 30).join("\n")); await app.close(); }
