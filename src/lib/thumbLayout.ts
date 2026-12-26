// v1.24: rene hjælpefunktioner til skalerbare sideminiaturer i sidepanelet (enhedstestet i tests/unit/thumb-layout.test.ts).

/** Standardforhold højde/bredde (A4 stående), indtil sidens egne mål kendes. */
export const DEFAULT_ASPECT = 842 / 595;
/** Mindste bredde en miniature tegnes i (CSS-px). */
export const MIN_RENDER_WIDTH = 32;
/** Største bredde en miniature tegnes i (CSS-px), så lærrederne ikke bliver urimeligt store. */
export const MAX_RENDER_WIDTH = 640;
/** Gentegn skarpere, når den ønskede bredde er mere end 1,25 × den tegnede bredde. */
export const UPSCALE_LIMIT = 1.25;
/** Gentegn mindre, når den ønskede bredde er under halvdelen af den tegnede (sparer hukommelse ved mange små sider). */
export const DOWNSCALE_LIMIT = 0.5;
/** Ventetid (ms) efter sidste breddeændring, før synlige miniaturer gentegnes i ny opløsning. */
export const RESIZE_DEBOUNCE_MS = 180;

export interface ThumbMetrics {
  /** Vandret luft på hver side af miniaturen (plads til den aktive markering). */
  padX: number;
  /** Lodret luft over miniaturen og under sidetallet. */
  padY: number;
  /** Afstand mellem miniature og sidetal. */
  gap: number;
  /** Sidetallets højde inkl. luft. */
  label: number;
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * Math.min(1, Math.max(0, t));

/** Luft og sidetal skalerer blødt med panelets indre bredde, så intet overlapper ved meget smalle paneler. */
export function thumbMetrics(innerWidth: number): ThumbMetrics {
  const w = Number.isFinite(innerWidth) ? innerWidth : 184;
  return {
    // Ikke afrundet, så miniaturebredden vokser jævnt (monotont) med panelets bredde.
    padX: lerp(5, 16, (w - 56) / (184 - 56)),
    padY: 6,
    // Mindst 6 px, så den aktive markering (op til 3 px afstand + 2 px streg) ikke når ned i sidetallet.
    gap: Math.max(6, Math.round(lerp(2, 8, (w - 56) / (184 - 56)))),
    label: Math.round(lerp(12, 20, (w - 56) / (184 - 56))),
  };
}

/** Miniaturens bredde (CSS-px) ved en given indre bredde af rulleområdet. */
export function thumbWidthFor(innerWidth: number): number {
  const w = Number.isFinite(innerWidth) && innerWidth > 0 ? innerWidth : 184;
  return Math.max(16, Math.floor(w - 2 * thumbMetrics(w).padX));
}

/** Sidens eget forhold højde/bredde (ikke klemt), ellers A4. Bruges til loftet over lærredets pixelareal. */
export function rawAspect(width: number, height: number): number {
  if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) return DEFAULT_ASPECT;
  return height / width;
}

/** Gyldigt forhold højde/bredde, ellers A4. */
export function sanitizeAspect(width: number, height: number): number {
  if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) return DEFAULT_ASPECT;
  const a = height / width;
  // Ekstreme, men gyldige formater klemmes i stedet for at blive til A4, så lærred og ramme passer sammen.
  return clampAspect(a);
}

/** Klemmer et forhold til det område, rammen og rækkehøjden bruger (1:20 til 20:1). */
export function clampAspect(a: number): number {
  if (!Number.isFinite(a) || !(a > 0)) return DEFAULT_ASPECT;
  return Math.min(20, Math.max(0.05, a));
}

/** Rækkens højde: luft + miniature (bredde × forhold) + afstand + sidetal + luft. */
export function rowHeightFor(thumbWidth: number, aspect: number, innerWidth: number): number {
  const a = Number.isFinite(aspect) && aspect >= 0.05 && aspect <= 20 ? aspect : DEFAULT_ASPECT;
  const m = thumbMetrics(innerWidth);
  return Math.max(1, Math.ceil(2 * m.padY + thumbWidth * a + m.gap + m.label));
}

/** Kumulative topkanter: offsets[i] er toppen af række i, offsets[n] er den samlede højde. */
export function prefixOffsets(heights: readonly number[]): Float64Array {
  const out = new Float64Array(heights.length + 1);
  for (let i = 0; i < heights.length; i++) out[i + 1] = out[i] + heights[i];
  return out;
}

/** Rækken, der indeholder y (0-baseret). */
export function indexAtOffset(offsets: ArrayLike<number>, y: number): number {
  const n = offsets.length - 1;
  if (n <= 0) return 0;
  const target = Number.isFinite(y) ? Math.max(0, y) : 0;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid] <= target) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export interface RowRange {
  /** Første monterede række (0-baseret, inklusiv). */
  start: number;
  /** Sidste monterede række (eksklusiv). */
  end: number;
}

/** Synlige rækker ± buffer. */
export function visibleRange(offsets: ArrayLike<number>, scrollTop: number, viewHeight: number, buffer: number, pageCount: number): RowRange {
  if (pageCount <= 0) return { start: 0, end: 0 };
  const first = indexAtOffset(offsets, scrollTop);
  const last = indexAtOffset(offsets, scrollTop + Math.max(0, viewHeight));
  const start = Math.max(0, first - buffer);
  const end = Math.min(pageCount, last + 1 + buffer);
  return { start, end: Math.max(start, end) };
}

/** Rulning efter breddeændring, så samme side (og samme andel af rækken) bliver øverst. */
export function anchorScroll(oldOffsets: ArrayLike<number>, newOffsets: ArrayLike<number>, scrollTop: number): number {
  if (oldOffsets.length !== newOffsets.length || oldOffsets.length < 2 || !(scrollTop > 0)) return Math.max(0, scrollTop || 0);
  const i = indexAtOffset(oldOffsets, scrollTop);
  const oldH = oldOffsets[i + 1] - oldOffsets[i];
  const frac = oldH > 0 ? (scrollTop - oldOffsets[i]) / oldH : 0;
  const newH = newOffsets[i + 1] - newOffsets[i];
  return Math.max(0, newOffsets[i] + frac * newH);
}

/** Bredde (CSS-px), en miniature skal tegnes i. */
export function renderWidthFor(thumbWidth: number): number {
  const w = Number.isFinite(thumbWidth) ? thumbWidth : 120;
  return Math.min(MAX_RENDER_WIDTH, Math.max(MIN_RENDER_WIDTH, Math.round(w)));
}

/** Skal lærredet tegnes igen i den ønskede bredde? renderedWidth 0 = intet tegnet endnu. */
export function needsRerender(renderedWidth: number, wantedWidth: number): boolean {
  if (!(renderedWidth > 0)) return true;
  if (!(wantedWidth > 0)) return false;
  return wantedWidth > renderedWidth * UPSCALE_LIMIT || wantedWidth < renderedWidth * DOWNSCALE_LIMIT;
}

/** Største pixelareal for ét miniaturelærred (ca. 16 MB ved 4 byte pr. pixel). */
export const MAX_RENDER_PIXELS = 4_000_000;

/** Begrænser tegnebredden, så lærredet (inkl. pixeltæthed) ikke overstiger MAX_RENDER_PIXELS ved høje sider. */
export function capRenderWidth(width: number, aspect: number, dpr: number): number {
  const w = renderWidthFor(width);
  // Sidens eget forhold, også uden for 1:20..20:1, så lærredet aldrig overstiger loftet (D1).
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : DEFAULT_ASPECT;
  const d = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const pixels = w * d * w * a * d;
  if (pixels <= MAX_RENDER_PIXELS) return w;
  return Math.max(8, Math.floor(w * Math.sqrt(MAX_RENDER_PIXELS / pixels)));
}

const CACHE_LIMIT = 240;
/** Samlet loft for lærredernes pixelhukommelse (ca. 4 byte pr. pixel). */
const CACHE_BYTES = 96 * 1024 * 1024;

export interface CacheEntry {
  canvas: HTMLCanvasElement;
  /** Den ønskede bredde (CSS-px) før loft, som lærredet blev tegnet til. */
  width: number;
  /** Pixeltætheden, lærredet blev tegnet ved. */
  dpr: number;
}

const entryBytes = (e: CacheEntry): number => e.canvas.width * e.canvas.height * 4;

/** LRU af tegnede miniaturelærreder; udgåede lærreder frigiver deres pixelhukommelse. */
export class ThumbCache {
  private map = new Map<number, CacheEntry>();
  private bytes = 0;
  constructor(private readonly limit = CACHE_LIMIT, private readonly byteLimit = CACHE_BYTES) {}
  get size(): number {
    return this.map.size;
  }
  get(page: number): CacheEntry | undefined {
    const c = this.map.get(page);
    if (c) {
      this.map.delete(page);
      this.map.set(page, c);
    }
    return c;
  }
  /** Gemmer lærredet. Siden selv smides aldrig ud, heller ikke før lærredet står i DOM'en. */
  set(page: number, entry: CacheEntry): void {
    const old = this.map.get(page);
    if (old) {
      this.bytes -= entryBytes(old);
      this.map.delete(page);
    }
    this.map.set(page, entry);
    this.bytes += entryBytes(entry);
    if (this.map.size <= this.limit && this.bytes <= this.byteLimit) return;
    // Kun lærreder, der ikke vises, smides ud; viste lærreder bliver, selv om loftet så overskrides kortvarigt.
    for (const [key, c] of [...this.map]) {
      if (this.map.size <= this.limit && this.bytes <= this.byteLimit) break;
      if (key === page || c.canvas.isConnected) continue;
      this.bytes -= entryBytes(c);
      c.canvas.width = c.canvas.height = 0;
      this.map.delete(key);
    }
  }
  clear(): void {
    this.map.forEach((c) => (c.canvas.width = c.canvas.height = 0));
    this.map.clear();
    this.bytes = 0;
  }
}

/** Synlige rækker plus en buffer på én panelhøjde over og under (i pixel, så bufferen passer ved alle størrelser). */
export function visibleRangePx(offsets: ArrayLike<number>, scrollTop: number, viewHeight: number, pageCount: number): RowRange {
  if (pageCount <= 0) return { start: 0, end: 0 };
  const h = Math.max(0, viewHeight);
  // Mindst 4 rækker ekstra (som før v1.24) og mindst én panelhøjde over og under.
  const base = visibleRange(offsets, scrollTop, h, 4, pageCount);
  const first = Math.min(base.start, indexAtOffset(offsets, Math.max(0, scrollTop - h)));
  const last = Math.max(base.end - 1, indexAtOffset(offsets, scrollTop + 2 * h));
  return { start: Math.max(0, first), end: Math.min(pageCount, Math.max(first + 1, last + 1)) };
}
