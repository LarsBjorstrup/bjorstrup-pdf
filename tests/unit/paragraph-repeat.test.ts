// v1.19: gentagne rettelser af samme afsnit – afsnittet genkendes igen, intet tekst går tabt, intet overlapper, fortryd går helt tilbage.
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { init } from "@embedpdf/pdfium";
import { PdfiumEngine, type PdfiumModule } from "../../src/edit/worker/pdfiumDoc";
import type { ObjInfo } from "../../src/edit/protocol";

const require = createRequire(import.meta.url);
const squash = (t: string) => t.replace(/\s/g, "");

function overlaps(objs: ObjInfo[]): string[] {
  const t = objs.filter((o) => o.type === "text" && o.text!.trim() !== "");
  const out: string[] = [];
  for (let i = 0; i < t.length; i++)
    for (let j = i + 1; j < t.length; j++) {
      const a = t[i]!.bounds;
      const b = t[j]!.bounds;
      if (Math.min(a[2], b[2]) - Math.max(a[0], b[0]) > 1 && Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > 1.5) out.push(t[i]!.text + " <> " + t[j]!.text);
    }
  return out;
}

it.each(["libreoffice.pdf", "chrome-spalter.pdf"])("%s: seks rettelser i træk", async (name) => {
  const e = new PdfiumEngine((await init({ wasmBinary: readFileSync(require.resolve("@embedpdf/pdfium/pdfium.wasm")) } as never)) as unknown as PdfiumModule);
  const sid = e.open(new Uint8Array(readFileSync(new URL("../fixtures/v119/" + name, import.meta.url))));
  const start = e.listPage(sid, 0);
  const shot = (l: ObjInfo[]) => l.map((o) => `${o.type}|${o.text ?? ""}|${o.bounds.map((n) => n.toFixed(1)).join()}`).sort();
  const find = () => {
    for (const o of e.listPage(sid, 0)) {
      if (o.type !== "text" || !o.text!.trim()) continue;
      const info = e.blockAt(sid, o.id);
      if (info?.text.startsWith("Projektet")) return { id: o.id, info };
    }
    throw new Error("afsnittet findes ikke");
  };
  const lines = find().info.lines.length;
  const tokens: string[] = [];
  const inserted = " en tydelig og grundig forklaring på, hvordan det virker i praksis,";
  for (let i = 0; i < 6; i++) {
    const { id, info } = find();
    const before = e.listPage(sid, 0);
    const next = i % 2 === 0 ? info.text.replace(" at gøre", inserted + " at gøre") : info.text.replace(inserted, "");
    const res = e.apply(sid, { op: "editParagraph", id, text: next }) as { changed: ObjInfo[]; detachToken: string };
    tokens.push(res.detachToken);
    expect(squash(find().info.text), "runde " + i).toBe(squash(next));
    expect(overlaps(res.changed), "runde " + i).toEqual([]);
    // Alt andet tekst på siden er uændret i indhold.
    expect(squash(res.changed.map((o) => o.text ?? "").join("")).length - squash(before.map((o) => o.text ?? "").join("")).length).toBe(squash(next).length - squash(info.text).length);
  }
  expect(find().info.lines.length).toBeLessThanOrEqual(lines + 1);
  for (const t of tokens.reverse()) e.apply(sid, { op: "toggleBlock", detachToken: t });
  expect(shot(e.listPage(sid, 0))).toEqual(shot(start));
  e.close(sid);
});
