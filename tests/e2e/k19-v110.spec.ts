// v1.10: Ø7 R10 – et klik med tekstværktøjet lige efter åbning må aldrig miste tekstfeltet (Windows tabte det 5 af 7).
// Årsag A: klik før sidens redigeringslag er klar. Årsag B: «scalechanging» uden skalaskift fjernede det tomme felt.
// R10_N sætter antal friske starter (standard 100). Ingen ventetid før klikket, som Esthers test uden vent.
import { test, expect } from "playwright/test";
import { FIX, launch, waitForDocument, closeApp, tmpDir, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });
const N = Number(process.env.R10_N ?? 100);
const DELAYS = [0, 0, 30, 80, 150];

test(`R10 stram: tekstfelt findes, er synligt, har fokus og er ét (${N} friske starter, klik uden vent)`, async () => {
  test.setTimeout(60_000 + N * 15_000);
  const fails: string[] = [];
  for (let k = 1; k <= N; k++) {
    l = await launch(tmpDir("folio-k19-"), [FIX("small.pdf")]);
    const page = l.page;
    await waitForDocument(page, "small.pdf");
    await page.locator("#viewerContainer").focus();
    await page.evaluate(() => window.__folioTest!.setTool("text"));
    await page.waitForFunction(() => window.__folioTest!.getState().tool === "text");
    const delay = DELAYS[k % DELAYS.length];
    if (delay) await page.waitForTimeout(delay);
    const box = (await page.locator(".page").first().boundingBox())!;
    await page.mouse.click(box.x + box.width / 3, box.y + box.height / 4 /* v1.12: fri af værktøjspillen */);
    await page.waitForTimeout(500);
    const r = await page.evaluate(() => {
      const eds = [...document.querySelectorAll<HTMLElement>(".freeTextEditor")];
      const inner = document.querySelector<HTMLElement>(".freeTextEditor .internal, .freeTextEditor [contenteditable='true']");
      const rect = inner?.getBoundingClientRect();
      return { antal: eds.length, synlig: !!rect && rect.width > 0 && rect.height > 0, fokus: !!inner && document.activeElement === inner };
    });
    if (r.antal !== 1 || !r.synlig || !r.fokus) fails.push(`kørsel ${k} (vent ${delay} ms): felter ${r.antal}, synligt ${r.synlig}, fokus ${r.fokus}`);
    else {
      await page.keyboard.type("ab");
      await page.keyboard.down(" ");
      const pan = await page.evaluate(() => !!document.querySelector("#viewerContainer.space-pan"));
      await page.keyboard.up(" ");
      await page.keyboard.type("cd");
      const text = (await page.locator(".freeTextEditor .internal").first().innerText()).replace(/\u00a0/g, " ");
      if (pan || !text.includes("ab cd")) fails.push(`kørsel ${k}: flyt ${pan}, tekst «${text}»`);
    }
    await closeApp(l);
    l = null;
  }
  console.log("K19-R10-STRAM", JSON.stringify({ N, fails }));
  expect(fails).toEqual([]);
});

test("R10: ægte skalaskift fjerner stadig et tomt tekstfelt, og et felt med tekst bliver", async () => {
  l = await launch(tmpDir("folio-k19b-"), [FIX("small.pdf")]);
  const page = l.page;
  await waitForDocument(page, "small.pdf");
  await page.locator("#viewerContainer").focus();
  await page.evaluate(() => window.__folioTest!.setTool("text"));
  await page.waitForFunction(() => window.__folioTest!.getState().tool === "text");
  const antal = () => page.evaluate(() => document.querySelectorAll(".freeTextEditor").length);
  const zoomIn = async () => {
    const s0 = (await page.evaluate(() => window.__folioTest!.getState())).scale;
    // Ctrl + musehjul zoomer uden at flytte fokus fra tekstfeltet.
    const vb = (await page.locator("#viewerContainer").boundingBox())!;
    await page.mouse.move(vb.x + vb.width / 2, vb.y + vb.height / 2);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -300);
    await page.keyboard.up("Control");
    await page.waitForFunction((s) => window.__folioTest!.getState().scale !== s, s0);
    await page.waitForTimeout(300);
  };
  // Tomt felt: et ægte skalaskift fjerner det (pdf.js' egen adfærd er bevaret).
  let box = (await page.locator(".page").first().boundingBox())!;
  await page.mouse.click(box.x + box.width / 3, box.y + box.height / 4);
  await expect(page.locator(".freeTextEditor .internal").first()).toBeVisible();
  expect(await antal()).toBe(1);
  await zoomIn();
  expect(await antal()).toBe(0);
  // Felt med tekst: bliver stående efter skalaskift.
  box = (await page.locator(".page").first().boundingBox())!;
  await page.mouse.click(box.x + box.width / 3, Math.max(box.y + 40, 200));
  await expect(page.locator(".freeTextEditor .internal").first()).toBeVisible();
  await page.keyboard.type("hej");
  await zoomIn();
  expect(await antal()).toBe(1);
  expect((await page.locator(".freeTextEditor .internal").first().innerText()).trim()).toBe("hej");
});

test("R10 årsag A: klik hvor redigeringslaget først bliver klart, mens knappen er nede (og mens den slippes) giver ét tekstfelt", async () => {
  for (const hvornaar of ["klar-foer-slip", "klar-efter-slip"] as const) {
    l = await launch(tmpDir("folio-k19c-"), [FIX("small.pdf")]);
    const page = l.page;
    await waitForDocument(page, "small.pdf");
    await page.locator("#viewerContainer").focus();
    await page.evaluate(() => window.__folioTest!.setTool("text"));
    await page.waitForFunction(() => window.__folioTest!.getState().tool === "text");
    // Laget gøres midlertidigt «ikke klart», som det er på Windows lige efter åbning.
    await page.evaluate(() => { document.querySelectorAll<HTMLElement>(".annotationEditorLayer").forEach((d) => { d.hidden = true; }); });
    const box = (await page.locator(".page").first().boundingBox())!;
    await page.mouse.move(box.x + box.width / 3, box.y + box.height / 4 /* v1.12: fri af værktøjspillen */);
    await page.mouse.down();
    await page.waitForTimeout(100);
    const vis = () => page.evaluate(() => { document.querySelectorAll<HTMLElement>(".annotationEditorLayer").forEach((d) => { d.hidden = false; }); });
    if (hvornaar === "klar-foer-slip") { await vis(); await page.mouse.up(); }
    else { await page.mouse.up(); await page.waitForTimeout(100); await vis(); }
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => document.querySelectorAll(".freeTextEditor").length), hvornaar).toBe(1);
    await closeApp(l);
    l = null;
  }
});

test("R10: klik på et eksisterende tekstfelt opretter ikke et ekstra", async () => {
  l = await launch(tmpDir("folio-k19d-"), [FIX("small.pdf")]);
  const page = l.page;
  await waitForDocument(page, "small.pdf");
  await page.locator("#viewerContainer").focus();
  await page.evaluate(() => window.__folioTest!.setTool("text"));
  await page.waitForFunction(() => window.__folioTest!.getState().tool === "text");
  const box = (await page.locator(".page").first().boundingBox())!;
  await page.mouse.click(box.x + box.width / 3, box.y + box.height / 4);
  await expect(page.locator(".freeTextEditor .internal").first()).toBeVisible();
  await page.keyboard.type("x");
  const ed = (await page.locator(".freeTextEditor").first().boundingBox())!;
  await page.mouse.click(ed.x + ed.width / 2, ed.y + ed.height / 2);
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => document.querySelectorAll(".freeTextEditor").length)).toBe(1);
});

test("R10: det gemte klik lander på samme sted som et almindeligt klik (venstre, midt og højre kant)", async () => {
  const pos: Record<string, { x: number; y: number }> = {};
  for (const [navn, fx] of [["venstre", 0.03], ["midt", 0.5], ["hoejre", 0.9]] as const) {
    for (const skjult of [false, true]) {
      l = await launch(tmpDir("folio-k19e-"), [FIX("small.pdf")]);
      const page = l.page;
      await waitForDocument(page, "small.pdf");
      await page.locator("#viewerContainer").focus();
      await page.evaluate(() => window.__folioTest!.setTool("text"));
      await page.waitForFunction(() => window.__folioTest!.getState().tool === "text");
      if (skjult) await page.evaluate(() => { document.querySelectorAll<HTMLElement>(".annotationEditorLayer").forEach((d) => { d.hidden = true; }); });
      const box = (await page.locator(".page").first().boundingBox())!;
      const cx = box.x + box.width * fx, cy = box.y + box.height / 3;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      if (skjult) { await page.waitForTimeout(80); await page.evaluate(() => { document.querySelectorAll<HTMLElement>(".annotationEditorLayer").forEach((d) => { d.hidden = false; }); }); }
      await page.mouse.up();
      await expect(page.locator(".freeTextEditor").first()).toBeVisible();
      await page.waitForTimeout(400);
      const b = (await page.locator(".freeTextEditor").first().boundingBox())!;
      if (!skjult) pos[navn] = { x: b.x, y: b.y };
      else {
        expect(Math.abs(b.x - pos[navn].x), `${navn} x`).toBeLessThanOrEqual(2);
        expect(Math.abs(b.y - pos[navn].y), `${navn} y`).toBeLessThanOrEqual(2);
      }
      await closeApp(l);
      l = null;
    }
  }
});
