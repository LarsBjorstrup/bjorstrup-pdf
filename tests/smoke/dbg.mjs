import { _electron } from "playwright";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const app = await _electron.launch({ executablePath: require("electron"), args: [".", "tests/fixtures/small.pdf"],
  env: { ...process.env, BJPDF_TEST: "1", BJPDF_TEST_FORCE_PROTOCOL: "1", BJPDF_TEST_USER_DATA: "/tmp/folio-dbg" } });
app.process().stdout.on("data", d => console.log("OUT", String(d)));
app.process().stderr.on("data", d => console.log("ERR", String(d).slice(0,500)));
const page = await app.firstWindow();
page.on("console", m => console.log("CONSOLE", m.type(), m.text()));
page.on("pageerror", e => console.log("PAGEERR", e.message));
await page.waitForTimeout(6000);
console.log("URL", page.url());
console.log("HTML", (await page.content()).slice(0, 800));
console.log("hooks", await page.evaluate(() => typeof window.__folioTest + " folio=" + typeof window.folio + " isTest=" + window.folio?.isTest));
await app.close();
