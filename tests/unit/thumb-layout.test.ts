// v1.24: skalerbare sideminiaturer – rene hjælpefunktioner.
import { describe, expect, it } from "vitest";
import {
  DEFAULT_ASPECT,
  anchorScroll,
  indexAtOffset,
  needsRerender,
  prefixOffsets,
  renderWidthFor,
  rowHeightFor,
  sanitizeAspect,
  thumbMetrics,
  thumbWidthFor,
  visibleRange,
  visibleRangePx,
} from "../../src/lib/thumbLayout";
import { SIDEBAR_SPLIT, collapseThreshold } from "../../src/lib/splitter";

describe("miniaturer v1.24: bredde og luft", () => {
  it("sidepanelet kan blive 60 px bredt og op til 520 px / halvdelen af vinduet", () => {
    expect(SIDEBAR_SPLIT.min).toBe(60);
    expect(SIDEBAR_SPLIT.cap).toBe(520);
    expect(SIDEBAR_SPLIT.ratio).toBe(0.5);
    expect(collapseThreshold(SIDEBAR_SPLIT.min)).toBe(30);
  });

  it("miniaturebredden vokser jævnt med panelets bredde", () => {
    const widths = [60, 80, 100, 140, 184, 260, 360, 480, 520].map((w) => thumbWidthFor(w));
    for (let i = 1; i < widths.length; i++) expect(widths[i]).toBeGreaterThan(widths[i - 1]);
    expect(thumbWidthFor(60)).toBeGreaterThanOrEqual(38);
    expect(thumbWidthFor(60)).toBeLessThanOrEqual(52);
    expect(thumbWidthFor(520)).toBeGreaterThan(470);
  });

  it("luften er lille ved smalle paneler og større ved brede", () => {
    expect(thumbMetrics(60).padX).toBeLessThan(thumbMetrics(184).padX);
    expect(thumbMetrics(184).padX).toBe(16);
    expect(thumbMetrics(60).padX).toBeGreaterThanOrEqual(4);
  });

  it("ugyldige bredder giver en fornuftig standard", () => {
    expect(thumbWidthFor(Number.NaN)).toBeGreaterThan(100);
    expect(thumbWidthFor(0)).toBeGreaterThan(100);
  });
});

describe("miniaturer v1.24: format og rækker", () => {
  it("forholdet højde/bredde bevares; ugyldige mål giver A4", () => {
    expect(sanitizeAspect(595, 842)).toBeCloseTo(842 / 595, 6);
    expect(sanitizeAspect(842, 595)).toBeCloseTo(595 / 842, 6);
    expect(sanitizeAspect(0, 100)).toBe(DEFAULT_ASPECT);
    expect(sanitizeAspect(Number.NaN, 100)).toBe(DEFAULT_ASPECT);
  });

  it("rækkehøjden følger miniaturebredden og sidens format", () => {
    const portrait = rowHeightFor(200, 842 / 595, 240);
    const landscape = rowHeightFor(200, 595 / 842, 240);
    expect(portrait).toBeGreaterThan(landscape);
    expect(rowHeightFor(400, 842 / 595, 440)).toBeGreaterThan(portrait);
    const m = thumbMetrics(240);
    expect(portrait).toBe(Math.ceil(2 * m.padY + 200 * (842 / 595) + m.gap + m.label));
  });

  it("kumulative topkanter og opslag af række", () => {
    const offs = prefixOffsets([100, 50, 200]);
    expect(Array.from(offs)).toEqual([0, 100, 150, 350]);
    expect(indexAtOffset(offs, 0)).toBe(0);
    expect(indexAtOffset(offs, 99)).toBe(0);
    expect(indexAtOffset(offs, 100)).toBe(1);
    expect(indexAtOffset(offs, 149)).toBe(1);
    expect(indexAtOffset(offs, 150)).toBe(2);
    expect(indexAtOffset(offs, 9999)).toBe(2);
    expect(indexAtOffset(offs, -5)).toBe(0);
  });

  it("synlige rækker ± buffer, også når mange små rækker er synlige", () => {
    const offs = prefixOffsets(new Array<number>(600).fill(40));
    const r = visibleRange(offs, 0, 800, 4, 600);
    expect(r.start).toBe(0);
    expect(r.end).toBe(21 + 4); // rækken, der starter præcis ved underkanten, tages med
    const r2 = visibleRange(offs, 4000, 800, 4, 600);
    expect(r2.start).toBe(100 - 4);
    expect(r2.end).toBe(121 + 4);
    const r3 = visibleRange(offs, 23600, 800, 4, 600);
    expect(r3.end).toBe(600);
    expect(visibleRange(prefixOffsets([]), 0, 800, 4, 0)).toEqual({ start: 0, end: 0 });
  });

  it("rulningen forankres på samme side efter breddeændring", () => {
    const a = prefixOffsets(new Array<number>(100).fill(100));
    const b = prefixOffsets(new Array<number>(100).fill(250));
    expect(anchorScroll(a, b, 1050)).toBeCloseTo(2625, 6);
    expect(anchorScroll(a, b, 0)).toBe(0);
  });
});

describe("miniaturer v1.24: tegneopløsning", () => {
  it("tegnebredden følger visningen inden for 32–640 px", () => {
    expect(renderWidthFor(10)).toBe(32);
    expect(renderWidthFor(151.6)).toBe(152);
    expect(renderWidthFor(2000)).toBe(640);
  });

  it("gentegner kun ved væsentligt større eller meget mindre visning", () => {
    expect(needsRerender(0, 120)).toBe(true);
    expect(needsRerender(120, 140)).toBe(false);
    expect(needsRerender(120, 151)).toBe(true);
    expect(needsRerender(120, 61)).toBe(false);
    expect(needsRerender(120, 59)).toBe(true);
  });
});

describe("miniaturer v1.24: monoton bredde og pixelbuffer", () => {
  it("miniaturebredden falder aldrig, når panelet bliver bredere", () => {
    let prev = 0;
    for (let w = 40; w <= 600; w += 0.5) {
      const t = thumbWidthFor(w);
      expect(t).toBeGreaterThanOrEqual(prev);
      prev = t;
    }
  });

  it("afstanden til sidetallet er mindst 6 px, så den aktive markering ikke overlapper", () => {
    for (const w of [44, 60, 80, 100, 140, 184, 400]) expect(thumbMetrics(w).gap).toBeGreaterThanOrEqual(6);
  });

  it("bufferen er én panelhøjde over og under", () => {
    const offs = prefixOffsets(new Array<number>(600).fill(100));
    const r = visibleRangePx(offs, 5000, 700, 600);
    expect(r.start).toBe(43);
    expect(r.end).toBe(65);
    expect(visibleRangePx(offs, 0, 700, 600).start).toBe(0);
    expect(visibleRangePx(prefixOffsets([]), 0, 700, 0)).toEqual({ start: 0, end: 0 });
  });
});
