import { describe, expect, it } from "vitest";
import { inRect, inkNear, sameRect, type InkMaskLike } from "../../src/viewer/annotationHit";
import { fitImageRect } from "../../src/edit/EditController";

describe("v1.29 annotationHit helpers", () => {
  it("checks point inclusion with slack", () => {
    expect(inRect([10, 20, 30, 40], 10, 20, 0)).toBe(true);
    expect(inRect([10, 20, 30, 40], 8, 20, 2)).toBe(true);
    expect(inRect([10, 20, 30, 40], 7.9, 20, 2)).toBe(false);
    expect(inRect([10, 20, 30, 40], 32, 42, 2)).toBe(true);
    expect(inRect([10, 20, 30, 40], 32.1, 42, 2)).toBe(false);
  });

  it("compares rectangles within tolerance", () => {
    expect(sameRect([1, 2, 3, 4], [1.005, 1.995, 3, 4])).toBe(true);
    expect(sameRect([1, 2, 3, 4], [1.02, 2, 3, 4])).toBe(false);
  });

  it("detects ink pixels near point and clamps bounds safely", () => {
    const ink = new Uint8Array(20 * 20);
    ink[5 * 20 + 7] = 1;
    const mask: InkMaskLike = { width: 20, height: 20, ink, vp: { transform: [1, 0, 0, 1, 0, 0], scale: 1 } };
    const id = (_m: readonly number[], x: number, y: number): [number, number] => [x, y];
    expect(inkNear(mask, 7, 5, 2, id)).toBe(true);
    expect(inkNear(mask, 10, 5, 2, id)).toBe(true);
    expect(inkNear(mask, 19, 19, 2, id)).toBe(false);
    expect(inkNear(mask, -5, -5, 2, id)).toBe(false);
  });
});

describe("v1.29 fitImageRect", () => {
  it("scales large images to fit within 65% of page and centers them", () => {
    const r = fitImageRect(2000, 1000, [0, 0, 600, 800]);
    expect(r.drawWidth).toBeCloseTo(390, 5);
    expect(r.drawHeight).toBeCloseTo(195, 5);
    expect(r.x).toBeCloseTo((600 - 390) / 2, 5);
    expect(r.y).toBeCloseTo((800 - 195) / 2, 5);
  });

  it("boosts tiny images to at least 48pt on the longest side", () => {
    const r = fitImageRect(16, 8, [0, 0, 600, 800]);
    expect(r.drawWidth).toBeCloseTo(48, 5);
    expect(r.drawHeight).toBeCloseTo(24, 5);
  });
});

import { fromFirstPage, isPdfFile, originOf, viewFromEntry } from "../../src/app/appModel";
import { pendingTextNotice } from "../../src/app/messages";

describe("appModel & messages", () => {
  it("resolves document origin from PDF path or converted sourcePath", () => {
    expect(originOf({ path: "C:\\a.pdf", name: "a.pdf", size: 10, readOnly: false })).toBe("C:\\a.pdf");
    expect(originOf({
      path: null, name: "a.docx", size: 10, readOnly: false,
      converted: { sourcePath: "C:\\a.docx", sourceName: "a.docx", sourceSize: 10, moduleName: "Word", optionsLabel: "", options: [] },
    })).toBe("C:\\a.docx");
    expect(originOf({ path: null, name: "x.pdf", size: 10, readOnly: false })).toBeNull();
  });

  it("forces page 1 and top scroll on reopen", () => {
    expect(fromFirstPage({ page: 5, scale: 1.5, scrollTop: 320, scrollLeft: 40 })).toEqual({
      page: 1, scale: 1.5, scrollTop: 0, scrollLeft: 0,
    });
    expect(fromFirstPage(null)).toBeUndefined();
    const v = viewFromEntry({
      path: "a.pdf", name: "a.pdf", size: 1, lastOpened: 0,
      page: 7, scale: 1.25, rotation: 90, spread: true, thumbnail: null,
    });
    expect(v).toEqual({ page: 1, scale: 1.25, rotation: 90, spread: true });
  });

  it("identifies PDF files by MIME type or extension", () => {
    expect(isPdfFile({ type: "application/pdf", name: "doc" } as File)).toBe(true);
    expect(isPdfFile({ type: "", name: "Report.PDF" } as File)).toBe(true);
    expect(isPdfFile({ type: "image/png", name: "pic.png" } as File)).toBe(false);
  });

  it("formats pending-text notices consistently", () => {
    expect(pendingTextNotice({ skipped: true, open: true, paused: false, waiting: false, why: "tom" }))
      .toContain("Filen er ikke skrevet igen, men teksten i redigeringsfeltet er ikke lagt ind (tom)");
    expect(pendingTextNotice({ skipped: false, open: false, paused: true, waiting: false }))
      .toContain("Filen er gemt, men husket tekst fra redigeringsfeltet er ikke med.");
    expect(pendingTextNotice({ skipped: false, open: false, paused: false, waiting: true }))
      .toContain("Vis siden med afsnittet");
    expect(pendingTextNotice({ skipped: false, open: false, paused: false, waiting: false }))
      .toContain("Fortryd kan bringe afsnittet tilbage");
  });
});

import { FileGrants } from "../../electron/ipc/fileGrants";

describe("FileGrants", () => {
  it("allows save only for recorded documents and matches case-insensitively on win32", () => {
    const g = new FileGrants("win32");
    expect(g.consumeSaveGrant("D:\\Docs\\A.pdf", "save")).toBe(false);
    g.recordDoc("D:\\Docs\\A.pdf");
    expect(g.consumeSaveGrant("d:\\docs\\a.pdf", "save")).toBe(true);
    expect(g.consumeSaveGrant("D:\\Docs\\B.pdf", "save")).toBe(false);
  });

  it("grants saveAs/export once per dialog selection", () => {
    const g = new FileGrants("linux");
    expect(g.consumeSaveGrant("/tmp/out.pdf", "saveAs")).toBe(false);
    g.grantDialog("/tmp/out.pdf");
    expect(g.consumeSaveGrant("/tmp/out.pdf", "saveAs")).toBe(true);
    expect(g.consumeSaveGrant("/tmp/out.pdf", "saveAs")).toBe(false);
    g.grantDialog("/tmp/copy.pdf");
    expect(g.consumeSaveGrant("/tmp/copy.pdf", "export")).toBe(true);
    expect(g.consumeSaveGrant("/tmp/copy.pdf", "export")).toBe(false);
  });

  it("distinguishes case on non-Windows platforms", () => {
    const g = new FileGrants("linux");
    g.recordDoc("/tmp/Doc.pdf");
    expect(g.consumeSaveGrant("/tmp/Doc.pdf", "save")).toBe(true);
    expect(g.consumeSaveGrant("/tmp/doc.pdf", "save")).toBe(false);
  });
});

import { parsePdfDate } from "../../src/viewer/documentInfo";
import { UndoStack } from "../../src/edit/undoStack";

describe("parsePdfDate", () => {
  it("parses PDF dates with UTC and timezone offsets", () => {
    expect(parsePdfDate("D:20261230101500Z")?.toISOString()).toBe("2026-12-30T10:15:00.000Z");
    expect(parsePdfDate("D:20261230111500+01'00'")?.toISOString()).toBe("2026-12-30T10:15:00.000Z");
    expect(parsePdfDate(null)).toBeNull();
    expect(parsePdfDate("not-a-date")).toBeNull();
  });
});

describe("UndoStack", () => {
  it("caps undo history, clears redo on push, and returns dropped entries", () => {
    const s = new UndoStack<string>(2);
    expect(s.hasUndo).toBe(false);
    expect(s.push("a")).toEqual([]);
    expect(s.push("b")).toEqual([]);
    expect(s.push("c")).toEqual(["a"]);
    expect(s.pop(true)).toBe("c");
    s.pushOpposite(true, "c");
    expect(s.hasRedo).toBe(true);
    expect(s.push("d")).toEqual(["c"]);
    expect(s.hasRedo).toBe(false);
    s.clear();
    expect(s.hasUndo).toBe(false);
  });
});
