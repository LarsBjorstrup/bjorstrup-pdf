// Kriterie 8: indstillingen for automatiske opdateringer huskes, og slået fra virker.
import { test, expect } from "playwright/test";
import { launch, closeApp, tmpDir, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

test("standard er slået fra; indstillingen overlever genstart; ingen netværkskald", async () => {
  const profile = tmpDir();
  l = await launch(profile);
  expect(await l.page.evaluate(() => window.folio!.getSettings().then((s) => s.autoUpdate))).toBe(false);
  const info = await l.page.evaluate(() => window.folio!.getAppInfo());
  expect(["development", "installed"]).toContain(info.edition);
  expect(info.updateSupported).toBe(false);
  const st = await l.page.evaluate(() => window.folio!.checkForUpdates(true));
  expect(["unsupported", "disabled"]).toContain(st.state);
  await l.page.evaluate(() => window.folio!.setSettings({ autoUpdate: true }));
  await closeApp(l);

  l = await launch(profile);
  expect(await l.page.evaluate(() => window.folio!.getSettings().then((s) => s.autoUpdate))).toBe(true);
  await l.page.evaluate(() => window.folio!.setSettings({ autoUpdate: false }));
  await closeApp(l);

  l = await launch(profile);
  expect(await l.page.evaluate(() => window.folio!.getSettings().then((s) => s.autoUpdate))).toBe(false);
  expect(await l.page.evaluate(() => window.folio!.getUpdateStatus().then((s) => s.state))).not.toBe("downloading");
});

test("ugyldig opdateringskilde (http) afvises", async () => {
  l = await launch(tmpDir());
  const res = await l.page.evaluate(() => window.folio!.setSettings({ updateFeedUrl: "http://example.com/feed" }).then(() => "accepteret", () => "afvist"));
  expect(res).toBe("afvist");
});
