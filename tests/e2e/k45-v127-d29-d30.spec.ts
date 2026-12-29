// v1.27 (D29, D30): pdf.js' ikoner og ressourcer følger med, og et ventende automatisk værktøjsskift vinder aldrig over brugeren.
import { test, expect, type Page } from "playwright/test";
import { readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PDFDocument, PDFName, PDFString, StandardFonts, type PDFRef } from "pdf-lib";
import { APP_DIR, launch, waitForDocument, closeApp, tmpDir, type Launched } from "./helpers";

let l: Launched | null = null;
test.afterEach(async () => { await closeApp(l); l = null; });

const btn = (page: Page, name: string) => page.locator(".tool-pill").getByRole("button", { name, exact: true });
const tool = (page: Page) => page.evaluate(() => (window.__folioTest!.getState() as unknown as { tool: string }).tool);
const ICONS = ["Note", "Comment", "Key", "Help", "NewParagraph", "Paragraph", "Insert", "Check"];

async function save(doc: PDFDocument, limited: boolean): Promise<string> {
  if (limited) {
    const ctx = doc.context;
    const xfa = ctx.register(ctx.stream("<xdp:xdp xmlns:xdp='http://ns.adobe.com/xdp/'></xdp:xdp>"));
    doc.catalog.set(PDFName.of("AcroForm"), ctx.obj({ Fields: [], XFA: [PDFString.of("template"), xfa] }));
  }
  const file = path.join(tmpDir(), "noter.pdf");
  writeFileSync(file, await doc.save());
  return file;
}

async function open(file: string, edit: boolean): Promise<Page> {
  l = await launch(tmpDir(), [file]);
  const page = l.page;
  page.setDefaultTimeout(10_000);
  await waitForDocument(page, "noter.pdf");
  const win = await l.app.browserWindow(page);
  await win.evaluate((bw) => { bw.setContentSize(1400, 950); });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1400);
  await page.getByLabel("Zoom", { exact: true }).selectOption("page-fit");
  await expect(page.locator(".annotationLayer section").first()).toBeAttached();
  await page.waitForTimeout(500);
  if (edit) {
    await page.getByRole("button", { name: "Rediger", exact: true }).click();
    await expect(page.locator(".tool-pill")).toBeVisible();
    await page.waitForTimeout(1200);
    await page.locator(".toast button").evaluateAll((bs) => bs.forEach((x) => (x as HTMLElement).click()));
  }
  return page;
}

test("D29: alle noteikoner og pdf.js' øvrige ressourcer kan hentes", async () => {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const p = doc.addPage([595, 842]);
  const annots: PDFRef[] = [];
  const at = (i: number) => [60 + (i % 5) * 100, 700 - Math.floor(i / 5) * 100, 82 + (i % 5) * 100, 722 - Math.floor(i / 5) * 100];
  const text = (i: number, extra: Record<string, unknown>) => annots.push(ctx.register(ctx.obj({ Type: "Annot", Subtype: "Text", Rect: at(i), F: 4,
    Contents: PDFString.of("En kommentar"), ...extra } as never)));
  ICONS.forEach((Name, i) => text(i, { Name }));
  text(8, { Name: "Star" }); // ukendt navn fra et andet program
  const ap = ctx.register(ctx.stream("1 0.8 0 rg 0 0 22 22 re f", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 22, 22] }));
  text(9, { AP: { N: ap } });
  for (const [i, Name] of [[10, "Paperclip"], [11, "PushPin"]] as const) {
    const ef = ctx.register(ctx.stream("hej", { Type: "EmbeddedFile" }));
    annots.push(ctx.register(ctx.obj({ Type: "Annot", Subtype: "FileAttachment", Rect: at(i), F: 4, Name, FS: { Type: "Filespec", F: PDFString.of("a.txt"), EF: { F: ef } } })));
  }
  p.node.set(PDFName.of("Annots"), ctx.obj(annots));
  const page = await open(await save(doc, false), false);
  const imgs = page.locator(".annotationLayer img");
  await expect(imgs).toHaveCount(12);
  await expect.poll(() => imgs.evaluateAll((es) => es.filter((e) => !(e as HTMLImageElement).naturalWidth).map((e) => e.getAttribute("src")))).toEqual([]);
  const names = await imgs.evaluateAll((es) => es.map((e) => (e as HTMLImageElement).src.split("/").pop()));
  expect(names.sort()).toEqual([...ICONS.map((n) => n.toLowerCase()), "note", "noicon", "paperclip", "pushpin"].map((n) => "annotation-" + n + ".svg").sort());

  const files: string[] = [];
  for (const d of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
    for (const f of readdirSync(path.join(APP_DIR, "node_modules/pdfjs-dist", d))) files.push("./pdfjs/" + d + "/" + f);
  }
  const missing = await page.evaluate(async (files) => {
    const out: string[] = [];
    for (const f of files) {
      const r = await fetch(f).catch(() => null);
      if (!r?.ok || !(await r.arrayBuffer()).byteLength) out.push(f);
    }
    return out;
  }, files);
  expect(missing).toEqual([]);
});

/** En note, en firkant og en overstregning, der kan redigeres. */
async function mixed(limited: boolean): Promise<string> {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const p = doc.addPage([595, 842]);
  p.drawText("Linje til overstregning", { x: 150, y: 600, size: 18, font });
  const annots = [
    ctx.register(ctx.obj({ Type: "Annot", Subtype: "Text", Rect: [200, 450, 222, 472], F: 4, Contents: PDFString.of("En kommentar") })),
    ctx.register(ctx.obj({ Type: "Annot", Subtype: "Square", Rect: [300, 400, 400, 480], F: 4, C: [1, 0, 0] })),
  ];
  annots.push(ctx.register(ctx.obj({ Type: "Annot", Subtype: "Highlight", Rect: [150, 595, 350, 620], F: 4, C: [1, 1, 0],
    QuadPoints: [150, 620, 350, 620, 150, 595, 350, 595] })));
  p.node.set(PDFName.of("Annots"), ctx.obj(annots));
  return save(doc, limited);
}

async function center(page: Page, sel: string): Promise<[number, number]> {
  const b = (await page.locator(sel).first().boundingBox())!;
  return [b.x + b.width / 2, b.y + b.height / 2];
}

/** Husker, om «Vælg og flyt» har været slået til. */
const watchMove = (page: Page) => page.evaluate(() => {
  const c = document.getElementById("viewerContainer")!;
  const w = window as unknown as { moved: boolean };
  w.moved = false;
  new MutationObserver(() => { if (c.classList.contains("bj-move-on")) w.moved = true; }).observe(c, { attributes: true, attributeFilter: ["class"] });
});
const moved = (page: Page) => page.evaluate(() => (window as unknown as { moved: boolean }).moved);

for (const limited of [true, false]) {
  const kind = limited ? "begrænset PDF" : "almindelig PDF";
  test("D30: klik på en note, der ikke kan redigeres, skifter ikke værktøj (" + kind + ")", async () => {
    const page = await open(await mixed(limited), true);
    await watchMove(page);
    const [x, y] = await center(page, ".textAnnotation");
    await page.mouse.click(x, y);
    await page.mouse.move(1300, 300);
    await page.waitForTimeout(700);
    expect(await moved(page)).toBe(false);
    expect(await tool(page)).toBe("select");
    if (limited) await expect(page.locator(".popupAnnotation:not([hidden]) .popup")).toBeVisible();
    await page.mouse.click(...await center(page, ".squareAnnotation"));
    await page.waitForTimeout(700);
    expect(await moved(page)).toBe(false);
    // En overstregning kan stadig vælges med et klik.
    await page.mouse.click(...await center(page, ".highlightAnnotation"));
    await expect.poll(() => tool(page)).toBe("move");
    await expect(page.locator(".highlightEditor.selectedEditor")).toHaveCount(1);
  });

  test("D30: et ventende automatisk skift tilsidesætter ikke brugerens valg (" + kind + ")", async () => {
    const page = await open(await mixed(limited), true);
    // Lige uden for overstregningen: skiftet begynder, men intet kan markeres.
    const edge = async () => {
      await expect(page.locator(".highlightAnnotation")).toBeAttached();
      await page.waitForTimeout(600);
      const b = (await page.locator(".highlightAnnotation").boundingBox())!;
      await page.mouse.click(b.x + b.width / 2, b.y + b.height + 1);
      await expect.poll(() => tool(page), { intervals: [20] }).toBe("move");
    };
    await edge();
    await btn(page, "Overstreg").click();
    await expect.poll(() => tool(page)).toBe("highlight");
    await page.waitForTimeout(1800);
    expect(await tool(page)).toBe("highlight");
    // Overstregning virker stadig.
    const b = (await page.locator(".highlightEditor").boundingBox())!;
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    await expect(page.locator(".highlightEditor.selectedEditor")).toHaveCount(1);

    await btn(page, "Vælg").click();
    await expect.poll(() => tool(page)).toBe("select");
    await edge();
    await btn(page, "Tegn").click();
    await page.waitForTimeout(1800);
    expect(await tool(page)).toBe("draw");

    await btn(page, "Vælg").click();
    await expect.poll(() => tool(page)).toBe("select");
    await edge();
    await btn(page, "Ny tekst").click();
    await page.waitForTimeout(1800);
    expect(await tool(page)).toBe(limited ? "text" : "select");

    await btn(page, "Vælg").click();
    await expect.poll(() => tool(page)).toBe("select");
    // Uden et valg fra brugeren går skiftet tilbage som før.
    await edge();
    await expect.poll(() => tool(page), { timeout: 6000 }).toBe("select");
  });
}

test("D30: «Vælg» valgt i samme øjeblik, som skiftet begynder, bliver stående", async () => {
  const page = await open(await mixed(true), true);
  await page.evaluate(() => {
    const c = document.getElementById("viewerContainer")!;
    const o = new MutationObserver(() => {
      if (!c.classList.contains("bj-move-on")) return;
      o.disconnect();
      window.__folioTest!.setTool("select");
    });
    o.observe(c, { attributes: true, attributeFilter: ["class"] });
  });
  await page.mouse.click(...await center(page, ".highlightAnnotation"));
  await page.waitForTimeout(1500);
  expect(await tool(page)).toBe("select");
  await expect(page.locator("#viewerContainer")).not.toHaveClass(/bj-move-on/);
  await expect(page.locator(".selectedEditor")).toHaveCount(0);
});
