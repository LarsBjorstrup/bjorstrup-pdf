// Kriterie 7: kameraet bruges kun efter brugerens valg og lukkes helt bagefter (simuleret kamera).
import { test, expect } from "playwright/test";
import { FIX, launch, waitForDocument, closeApp, tmpDir, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

test("kamera starter først ved klik og stopper ved annullering, fanebytte og luk (SIMULERET enhed)", async () => {
  l = await launch(tmpDir(), [FIX("small.pdf")]);
  await waitForDocument(l.page);
  const active = () => l!.page.evaluate(() => window.__folioTest!.cameraActive());
  await l.page.evaluate(() => window.__folioTest!.edit.enter());
  // v1.26: testkrogen vender tilbage, før React har tegnet Rediger-tilstanden. Vent som i de øvrige tests.
  await expect(l.page.locator(".tool-pill")).toBeVisible();
  await l.page.keyboard.press("g");
  await expect(l.page.getByTestId("sig-tab-camera")).toBeVisible();
  await l.page.getByTestId("sig-tab-camera").click();
  expect(await active()).toBe(0); // intet kamera før brugerens valg
  await l.page.getByTestId("sig-use-camera").click();
  await expect.poll(active).toBeGreaterThan(0);
  await l.page.getByTestId("sig-tab-draw").click(); // fanebytte stopper kameraet
  await expect.poll(active).toBe(0);
  await l.page.getByTestId("sig-tab-camera").click();
  await l.page.getByTestId("sig-use-camera").click();
  await expect.poll(active).toBeGreaterThan(0);
  await l.page.getByTestId("sig-cancel").click(); // annullér dialogen
  await expect.poll(active).toBe(0);
  expect(await l.page.evaluate(() => window.__folioTest!.getSignatureCount())).toBe(0);
  // Lyd-adgang afvises altid
  const audio = await l.page.evaluate(() => navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => { s.getTracks().forEach((t) => t.stop()); return "tilladt"; }, () => "afvist"));
  expect(audio).toBe("afvist");
});
