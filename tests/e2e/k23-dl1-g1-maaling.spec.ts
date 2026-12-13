// v1.13 K23 (G1): genindlæsningstid efter en flytning i et dokument på 600 sider.
import { test, expect } from "playwright/test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { PDFDocument } from "pdf-lib";
import { APP_DIR, FIX, closeApp, launch, tmpDir, waitForDocument, type Launched } from "./helpers";

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
/** 16x16 RGB-PNG (farveforløb), lavet uden afhængigheder. */
function png16(): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(16, 0);
  ihdr.writeUInt32BE(16, 4);
  ihdr[8] = 8; // bitdybde
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc(16 * (1 + 16 * 3));
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const o = y * 49 + 1 + x * 3;
      raw[o] = x * 16;
      raw[o + 1] = y * 16;
      raw[o + 2] = 160;
    }
  }
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

let l: Launched | null = null;
test.afterEach(async () => {
  await closeApp(l);
  l = null;
});

test("G1: reload time after moving an image on page 300 of 600", async () => {
  test.setTimeout(180_000);
  const dir = tmpDir();
  const file = path.join(dir, "large-600.pdf");
  const src = await PDFDocument.load(readFileSync(FIX("large-600.pdf")));
  const image = await src.embedPng(png16());
  src.getPage(299).drawImage(image, { x: 100, y: 100, width: 100, height: 100 });
  writeFileSync(file, await src.save());

  l = await launch(tmpDir("folio-profile-"));
  const page = l.page;
  expect(await page.evaluate((p) => window.__folioTest!.openPath(p), file)).toBe(true);
  await waitForDocument(page, "large-600.pdf");
  await page.evaluate(() => window.__folioTest!.goToPage(300));
  expect((await page.evaluate(() => window.__folioTest!.edit.enter())).ok).toBe(true);

  const objs = await page.evaluate(() => window.__folioTest!.edit.listObjects(300));
  const img = objs.find((o) => o.type === "image" && Math.abs(o.bounds[0] - 100) < 1 && Math.abs(o.bounds[3] - 200) < 1)
    ?? objs.find((o) => o.type === "image");
  expect(img).toBeTruthy();
  const [x0, y0, x1, y1] = img!.bounds;
  const id = await page.evaluate(({ x, y }) => window.__folioTest!.edit.selectAt(300, x, y), { x: (x0 + x1) / 2, y: (y0 + y1) / 2 });
  expect(id).toBe(img!.id);

  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => window.__folioTest!.edit.moveSelected(10, 10));
    await page.evaluate(() => window.__folioTest!.edit.waitIdle());
  }
  const runs = (await page.evaluate(() => window.__folioTest!.edit.state())).reloadMs.slice(-3);
  const sorted = [...runs].sort((a, b) => a - b);
  const result = { pages: 600, runs, median: sorted[1] ?? null };
  const outDir = path.join(APP_DIR, "test-results");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, "g1-maaling.json"), JSON.stringify(result, null, 2));
  console.log(`G1: ${JSON.stringify(result)}`);
  expect(runs).toHaveLength(3);
  for (const ms of runs) expect(Number.isFinite(ms)).toBe(true);
});
