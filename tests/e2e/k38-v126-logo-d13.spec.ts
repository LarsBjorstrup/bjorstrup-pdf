// v1.26 (D13): logoet inde i appen skal være programikonet build/icon.png på startskærmen,
// i topbjælken og i Om-dialogen, i både lyst og mørkt tema. Sammenligningen sker mod den
// aktuelle build/icon.png, ikke mod en bestemt farve, så et senere ikon kan skiftes samlet.
import { test, expect } from "playwright/test";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { APP_DIR, FIX, launch, waitForDocument, waitForView, closeApp, tmpDir, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

const OUT = process.env.BJPDF_LOGO_SHOTS ?? "";
const ICON = readFileSync(path.join(APP_DIR, "build/icon.png")).toString("base64");

interface Cmp { meanDiff: number; width: number; height: number; shot: string }

/** Tegner elementets skærmbillede og programikonet i samme størrelse oven på samme baggrund og måler middelforskellen pr. kanal (0-255). */
async function compare(page: Launched["page"], selector: string): Promise<Cmp> {
  const loc = page.locator(selector);
  await expect(loc).toBeVisible();
  const buf = await loc.screenshot({ animations: "disabled" });
  const res = await page.evaluate(async ({ shot, icon }) => {
    const load = (b64: string) => new Promise<HTMLImageElement>((ok, fail) => {
      const im = new Image();
      im.onload = () => ok(im);
      im.onerror = () => fail(new Error("billede kunne ikke læses"));
      im.src = "data:image/png;base64," + b64;
    });
    const [a, b] = await Promise.all([load(shot), load(icon)]);
    const w = a.naturalWidth, h = a.naturalHeight;
    const c0 = document.createElement("canvas");
    c0.width = w; c0.height = h;
    const g0 = c0.getContext("2d")!;
    g0.drawImage(a, 0, 0);
    const pa = g0.getImageData(0, 0, w, h).data;
    // Baggrund: gennemsnit af skærmbilledets fire hjørner (ikonet er gennemsigtigt i hjørnerne).
    const corners = [0, (w - 1) * 4, (h - 1) * w * 4, ((h - 1) * w + w - 1) * 4];
    const bg = [0, 1, 2].map((k) => corners.reduce((s, i) => s + pa[i + k], 0) / 4);
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const g = c.getContext("2d")!;
    g.fillStyle = "rgb(" + bg[0] + "," + bg[1] + "," + bg[2] + ")";
    g.fillRect(0, 0, w, h);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = "high";
    g.drawImage(b, 0, 0, w, h);
    const pb = g.getImageData(0, 0, w, h).data;
    let sum = 0;
    for (let i = 0; i < pa.length; i += 4) for (let k = 0; k < 3; k++) sum += Math.abs(pa[i + k] - pb[i + k]);
    return { meanDiff: sum / (w * h * 3), width: w, height: h };
  }, { shot: buf.toString("base64"), icon: ICON });
  return { ...res, shot: buf.toString("base64") };
}

for (const theme of ["light", "dark"] as const) {
  test("D13: logoet er programikonet på startskærm, i topbjælke og i Om-dialog (" + theme + ")", async () => {
    l = await launch(tmpDir(), [FIX("small.pdf")]);
    const page = l.page;
    await waitForDocument(page, "small.pdf");
    await page.evaluate((t) => window.__folioTest!.setTheme(t), theme);
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme);

    const results: Record<string, Cmp> = {};
    results.titlebar = await compare(page, ".titlebar .brand-mark");
    if (OUT) { mkdirSync(OUT, { recursive: true }); await page.screenshot({ path: path.join(OUT, "dokument-" + theme + ".png") }); }

    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: /About/ }).click();
    results.about = await compare(page, ".modal .brand-mark");
    if (OUT) await page.screenshot({ path: path.join(OUT, "om-dialog-" + theme + ".png") });
    {
      const box = (await page.locator(".modal .brand-mark").boundingBox())!;
      expect(Math.abs(box.width - 56)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(box.height - 56)).toBeLessThanOrEqual(0.5);
    }
    await page.keyboard.press("Escape");

    await page.evaluate(() => window.__folioTest!.goToLibrary());
    await waitForView(page, "library");
    results.library = await compare(page, ".library-hero .brand-mark");
    if (OUT) await page.screenshot({ path: path.join(OUT, "startskaerm-" + theme + ".png") });

    // Størrelserne bevares: topbjælke 22, Om-dialog 56, startskærm 72 (CSS-px).
    // Størrelsen måles på elementets boks (skærmbilledet kan runde 1 px op).
    for (const [sel, size] of [[".titlebar .brand-mark", 22], [".library-hero .brand-mark", 72]] as const) {
      const box = (await page.locator(sel).boundingBox())!;
      expect(Math.abs(box.width - size), sel).toBeLessThanOrEqual(0.5);
      expect(Math.abs(box.height - size), sel).toBeLessThanOrEqual(0.5);
    }

    for (const [where, r] of Object.entries(results)) {
      console.log("D13 " + theme + " " + where + ": middelforskel " + r.meanDiff.toFixed(2) + " (" + r.width + "x" + r.height + ")");
      if (OUT) writeFileSync(path.join(OUT, where + "-" + theme + ".png"), Buffer.from(r.shot, "base64"));
      expect.soft(r.meanDiff, where + " (" + theme + ") ligner ikke build/icon.png").toBeLessThan(20);
    }
  });
}
