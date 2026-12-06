// Kriterie 10: alt lokalt – ingen http/https-kald under åbn, søg, markér og eksportér.
import { test, expect } from "playwright/test";
import path from "node:path";
import { FIX, launch, waitForDocument, closeApp, tmpDir, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

test("ingen netværkstrafik ud af huset", async () => {
  l = await launch(tmpDir(), [FIX("small.pdf")]);
  await waitForDocument(l.page);
  await l.page.evaluate(() => window.__folioTest!.search("Lorem"));
  await l.page.evaluate(() => window.__folioTest!.addTestHighlight(0));
  await l.page.evaluate((p) => window.__folioTest!.exportTo(p), path.join(tmpDir(), "x.pdf"));
  const remote = l.requests.filter((u) => /^https?:/i.test(u));
  console.log(`PRIVATLIV: ${l.requests.length} forespørgsler i alt, ${remote.length} til http/https`);
  expect(remote).toEqual([]);
  // Et forsøg på at hente noget udefra blokeres af appen
  const blocked = await l.page.evaluate(() => fetch("https://example.com/").then(() => "hentet", () => "blokeret"));
  expect(blocked).toBe("blokeret");
});
