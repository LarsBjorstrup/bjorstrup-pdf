import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { CssVars } from "./Splitter";
import { isAbortError } from "../viewer/ViewerController";
import type { ViewerController } from "../viewer/ViewerController";
import {
  DEFAULT_ASPECT,
  RESIZE_DEBOUNCE_MS,
  capRenderWidth,
  needsRerender,
  prefixOffsets,
  renderWidthFor,
  rowHeightFor,
  sanitizeAspect,
  thumbMetrics,
  thumbWidthFor,
  visibleRangePx,
  indexAtOffset,
  ThumbCache,
} from "../lib/thumbLayout";

interface ThumbProps {
  page: number;
  controller: ViewerController;
  cache: ThumbCache;
  active: boolean;
  top: number;
  height: number;
  aspect: number;
  /** Debounced tegnebredde (CSS-px): afgør, om et cachet lærred skal gentegnes. */
  renderWidth: number;
  /** Ændres, når skærmens pixeltæthed ændres, så miniaturerne gentegnes skarpt. */
  dprTick: number;
  /** Sandt mens panelets bredde ændrer sig: nye miniaturer venter til bredden er faldet til ro. */
  resizing: boolean;
  /** Sandt for rækker uden for synsfeltet (buffer): tegnes lidt senere end de synlige. */
  buffered: boolean;
  /** Aktuel ønsket tegnebredde (CSS-px): bruges, når siden ikke er tegnet endnu. */
  wantedRef: { current: number };
  onSelect(page: number): void;
}

const Thumb = memo(function Thumb({ page, controller, cache, active, top, height, aspect, renderWidth, dprTick, resizing, buffered, wantedRef, onSelect }: ThumbProps) {
  const slot = useRef<HTMLDivElement>(null);
  const aspectRef = useRef(aspect);
  aspectRef.current = aspect;
  useEffect(() => {
    const el = slot.current;
    if (!el) return undefined;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cached = cache.get(page);
    if (cached && cached.canvas.width > 0) el.replaceChildren(cached.canvas);
    const hasCached = !!cached && cached.canvas.width > 0;
    if (hasCached && cached && !needsRerender(cached.width, renderWidth) && cached.dpr === dpr) return undefined;
    if (!hasCached && resizing) return undefined;
    // Nye miniaturer tegnes i den aktuelle bredde; gentegning af cachede sker i den debouncede bredde.
    const requested = hasCached ? renderWidth : renderWidthFor(wantedRef.current);
    const target = capRenderWidth(requested, aspectRef.current, dpr);
    const ac = new AbortController();
    // Kort forsinkelse, så rækker, der flyver forbi ved hurtig rulning, aldrig begynder at tegne.
    const timer = window.setTimeout(() => {
      controller.renderThumbnail(page, target, ac.signal).then(
        (canvas) => {
          if (ac.signal.aborted) {
            canvas.width = canvas.height = 0;
            return;
          }
          const prev = cache.get(page);
          el.replaceChildren(canvas);
          // Den ønskede bredde gemmes (før loft), så høje sider ikke gentegnes ved hver genmontering.
          cache.set(page, { canvas, width: requested, dpr });
          if (prev && prev.canvas !== canvas) prev.canvas.width = prev.canvas.height = 0;
        },
        (err: unknown) => {
          if (!isAbortError(err)) console.warn("Bjorstrup-PDF: thumbnail failed", err);
        },
      );
    }, buffered ? 200 : 60);
    return () => {
      window.clearTimeout(timer);
      ac.abort();
    };
  }, [page, controller, cache, renderWidth, dprTick, resizing, buffered, wantedRef]);

  return (
    <button type="button" className={"thumb" + (active ? " is-active" : "")} style={{ top, height }}
      aria-label={"Page " + page} aria-current={active ? "page" : undefined} onClick={() => onSelect(page)}>
      <div className="thumb-frame" ref={slot} style={{ aspectRatio: "1 / " + aspect }} />
      <span className="thumb-num">{page}</span>
    </button>
  );
});

/** Holder den aktive række i syne. Returnerer true, hvis rulningen blev ændret. */
function keepCurrentVisible(el: HTMLDivElement, offs: Float64Array, cur: number): boolean {
  if (cur < 1 || cur >= offs.length) return false;
  const top = offs[cur - 1];
  const bottom = offs[cur];
  if (bottom - top > el.clientHeight) {
    // Rækken er højere end panelet: stil kun dens top øverst, hvis rækken slet ikke er i syne.
    if (bottom <= el.scrollTop || top >= el.scrollTop + el.clientHeight) {
      el.scrollTop = top;
      return true;
    }
    return false;
  }
  if (top < el.scrollTop || bottom > el.scrollTop + el.clientHeight) {
    el.scrollTop = top - el.clientHeight / 2 + (bottom - top) / 2;
    return true;
  }
  return false;
}

interface SidebarProps {
  controller: ViewerController;
  docId: number;
  pageCount: number;
  currentPage: number;
  rotation: number;
  onSelect(page: number): void;
}

interface Layout {
  innerWidth: number;
  offsets: Float64Array;
}

/**
 * v1.24: virtualiserede miniaturer, der følger sidepanelets bredde.
 * Synlige rækker plus mindst 4 rækker og én panelhøjde over og under er monteret. Under træk i skillelinjen skaleres lærrederne kun med CSS;
 * synlige miniaturer gentegnes i passende opløsning kort efter, at bredden er faldet til ro.
 */
export const Sidebar = memo(function Sidebar({ controller, docId, pageCount, currentPage, rotation, onSelect }: SidebarProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const [innerWidth, setInnerWidth] = useState(0);
  const [aspects, setAspects] = useState<number[]>([]);
  const [range, setRange] = useState({ start: 0, end: 12 });
  const [renderWidth, setRenderWidth] = useState(0);
  // P3-1: mens bredden ændrer sig, venter nye (ikke cachede) miniaturer med at blive tegnet.
  const [resizing, setResizing] = useState(false);
  const [dprTick, setDprTick] = useState(0);
  // Skifter vinduet til en skærm med anden pixeltæthed, gentegnes miniaturerne.
  useEffect(() => {
    let mq: MediaQueryList | null = null;
    const onChange = (): void => {
      setDprTick((n) => n + 1);
      arm();
    };
    const arm = (): void => {
      mq?.removeEventListener("change", onChange);
      mq = window.matchMedia("(resolution: " + (window.devicePixelRatio || 1) + "dppx)");
      mq.addEventListener("change", onChange);
    };
    arm();
    return () => mq?.removeEventListener("change", onChange);
  }, []);
  const cache = useMemo(() => {
    void docId;
    void rotation;
    return new ThumbCache();
  }, [docId, rotation]);
  useEffect(() => () => cache.clear(), [cache]);

  // Sidernes egne mål fra dokumentet (ikke pdf.js' sidevisninger, som bruger første sides mål, indtil siden er hentet).
  const docKey = useRef<{ docId: number; pageCount: number } | null>(null);
  const prevRotation = useRef(rotation);
  useEffect(() => {
    let alive = true;
    const doc = controller.pdfDocument;
    const sameDoc = docKey.current !== null && docKey.current.docId === docId && docKey.current.pageCount === pageCount;
    const delta = (((rotation - prevRotation.current) % 360) + 360) % 360;
    docKey.current = { docId, pageCount };
    prevRotation.current = rotation;
    if (sameDoc && (delta === 90 || delta === 270)) {
      // Rotation om 90/270 grader bytter bredde og højde: forholdene vendes straks.
      setAspects((prev) => (prev.length === pageCount ? prev.map((x) => sanitizeAspect(x, 1)) : prev));
    } else if (!sameDoc) {
      setAspects(new Array<number>(pageCount).fill(DEFAULT_ASPECT));
    }
    if (!doc || pageCount <= 0) return undefined;
    void (async () => {
      const next = new Array<number>(pageCount).fill(DEFAULT_ASPECT);
      const CHUNK = 40;
      for (let i = 0; i < pageCount; i++) {
        if (!alive || controller.pdfDocument !== doc) return;
        try {
          const pg = await doc.getPage(i + 1);
          const vp = pg.getViewport({ scale: 1, rotation: (((pg.rotate + rotation) % 360) + 360) % 360 });
          next[i] = sanitizeAspect(vp.width, vp.height);
        } catch {
          next[i] = DEFAULT_ASPECT;
        }
        if ((i + 1) % CHUNK === 0 && i + 1 < pageCount) {
          const partial = next.slice(0, i + 1);
          setAspects((prev) => {
            if (prev.length !== pageCount) return prev;
            let changed = false;
            const out = prev.slice();
            partial.forEach((x, k) => {
              if (Math.abs(out[k] - x) > 0.0005) {
                out[k] = x;
                changed = true;
              }
            });
            return changed ? out : prev;
          });
          await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
        }
      }
      if (alive && controller.pdfDocument === doc) {
        setAspects((prev) => {
          if (prev.length !== next.length) return next;
          return prev.every((x, i) => Math.abs(x - next[i]) <= 0.0005) ? prev : next;
        });
      }
    })();
    return () => {
      alive = false;
    };
  }, [controller, pageCount, rotation, docId]);

  const layout = useMemo<Layout>(() => {
    const w = innerWidth > 0 ? innerWidth : 184;
    const tw = thumbWidthFor(w);
    const heights = new Array<number>(pageCount);
    for (let i = 0; i < pageCount; i++) heights[i] = rowHeightFor(tw, aspects[i] ?? DEFAULT_ASPECT, w);
    return { innerWidth: w, offsets: prefixOffsets(heights) };
  }, [innerWidth, aspects, pageCount]);

  const layoutRef = useRef(layout);
  const prevLayout = useRef<Layout | null>(null);
  const prevStable = useRef(false);
  /** Sidst kendte rulning (før browseren evt. klemmer den, når indholdet bliver lavere). */
  const scrollMemo = useRef(0);
  /** Anker: øverste række og andelen af rækken over kanten. Opdateres kun ved brugerens egen rulning. */
  const anchor = useRef({ index: 0, frac: 0 });
  const setAnchorFromScroll = (offs: Float64Array, scrollTop: number): void => {
    if (offs.length < 2) return;
    const i = indexAtOffset(offs, scrollTop);
    const h = offs[i + 1] - offs[i];
    anchor.current = { index: i, frac: h > 0 ? (scrollTop - offs[i]) / h : 0 };
  };
  const currentRef = useRef(currentPage);
  currentRef.current = currentPage;

  // Breddeændring: bevar den side, der står øverst, hold den aktive side synlig, og genberegn de synlige rækker.
  useLayoutEffect(() => {
    const el = scroller.current;
    layoutRef.current = layout;
    const prev = prevLayout.current;
    prevLayout.current = layout;
    if (!el) return;
    if (prev && prev.offsets !== layout.offsets && prev.offsets.length === layout.offsets.length && scrollMemo.current > 0) {
      const a = anchor.current;
      if (a.index + 1 < layout.offsets.length) {
        const next = layout.offsets[a.index] + a.frac * (layout.offsets[a.index + 1] - layout.offsets[a.index]);
        if (Math.abs(next - el.scrollTop) > 0.5) el.scrollTop = next;
      }
    }
    // Kun når bredden ændres (eller ved første stabile layout): forholdsændringer må ikke flytte brugerens rulning.
    if (prev && prev.offsets !== layout.offsets && (prev.innerWidth !== layout.innerWidth || !prevStable.current)) {
      const cur = currentRef.current;
      if (prev.offsets.length === layout.offsets.length && cur >= 1 && cur < prev.offsets.length) {
        // Var den aktive side i syne før (helt eller delvist), holdes den i syne efter ændringen.
        const wasInView = prev.offsets[cur] > scrollMemo.current && prev.offsets[cur - 1] < scrollMemo.current + el.clientHeight;
        if (wasInView || !prevStable.current) if (keepCurrentVisible(el, layout.offsets, currentRef.current)) {
          scrollMemo.current = el.scrollTop;
          setAnchorFromScroll(layout.offsets, el.scrollTop);
        }
      }
    }
    if (innerWidth > 0) prevStable.current = true;
    scrollMemo.current = el.scrollTop;
    setAnchorFromScroll(layout.offsets, el.scrollTop);
    const r = visibleRangePx(layout.offsets, el.scrollTop, el.clientHeight, pageCount);
    setRange((old) => (old.start === r.start && old.end === r.end ? old : r));
  }, [layout, pageCount, innerWidth]);

  // Første måling sker før første tegning, så layoutet ikke starter fra reservebredden.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && el.clientWidth > 0) setInnerWidth(el.clientWidth);
  }, [pageCount]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return undefined;
    let raf = 0;
    const updateRange = (): void => {
      raf = 0;
      const r = visibleRangePx(layoutRef.current.offsets, el.scrollTop, el.clientHeight, pageCount);
      setRange((old) => (old.start === r.start && old.end === r.end ? old : r));
    };
    const onScroll = (): void => {
      scrollMemo.current = el.scrollTop;
      setAnchorFromScroll(layoutRef.current.offsets, el.scrollTop);
      if (!raf) raf = requestAnimationFrame(updateRange);
    };
    // Bredden opdateres synkront (før næste maling), så miniaturerne følger panelet uden at halte et billede.
    const observer = new ResizeObserver(() => {
      const w = el.clientWidth;
      if (w > 0) flushSync(() => setInnerWidth((old) => (old === w ? old : w)));
      if (!raf) raf = requestAnimationFrame(updateRange);
    });
    el.addEventListener("scroll", onScroll, { passive: true });
    observer.observe(el);
    updateRange();
    return () => {
      el.removeEventListener("scroll", onScroll);
      observer.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [pageCount]);

  // Ny tegneopløsning først når bredden har været i ro et øjeblik.
  const thumbWidth = thumbWidthFor(layout.innerWidth);
  const lastThumbWidth = useRef(thumbWidth);
  useEffect(() => {
    if (lastThumbWidth.current !== thumbWidth) {
      lastThumbWidth.current = thumbWidth;
      if (innerWidth > 0 && renderWidth !== 0) setResizing(true);
    }
  }, [thumbWidth, innerWidth, renderWidth]);
  const wantedRef = useRef(thumbWidth);
  wantedRef.current = thumbWidth;
  useEffect(() => {
    if (innerWidth <= 0) return undefined;
    const wanted = renderWidthFor(thumbWidth);
    if (renderWidth === 0) {
      setRenderWidth(wanted);
      return undefined;
    }
    if (wanted === renderWidth) {
      setResizing(false);
      return undefined;
    }
    const t = window.setTimeout(() => {
      setRenderWidth(wanted);
      setResizing(false);
    }, RESIZE_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [thumbWidth, innerWidth, renderWidth]);

  const offsetsRef = useRef(layout.offsets);
  offsetsRef.current = layout.offsets;
  useEffect(() => {
    const el = scroller.current;
    if (!el || currentPage < 1) return;
    if (keepCurrentVisible(el, offsetsRef.current, currentPage)) {
      scrollMemo.current = el.scrollTop;
      setAnchorFromScroll(offsetsRef.current, el.scrollTop);
    }
  }, [currentPage]);

  const visFirst = indexAtOffset(layout.offsets, scrollMemo.current) + 1;
  const visLast = indexAtOffset(layout.offsets, scrollMemo.current + (scroller.current?.clientHeight ?? 0)) + 1;
  const rows: number[] = [];
  for (let i = range.start; i < Math.min(range.end, pageCount); i++) rows.push(i + 1);
  const m = thumbMetrics(layout.innerWidth);
  const style = {
    "--thumb-w": `${thumbWidth}px`,
    "--thumb-pad-x": `${m.padX}px`,
    "--thumb-pad-y": `${m.padY}px`,
    "--thumb-gap": `${m.gap}px`,
    "--thumb-label": `${m.label}px`,
  } as CssVars;

  return (
    <nav className="sidebar" aria-label="Page thumbnails" style={style} data-compact={layout.innerWidth < 96 ? "true" : undefined}>
      <div className="sidebar-scroll" ref={scroller}>
        <div className="sidebar-inner" style={{ height: layout.offsets[pageCount] ?? 0 }}>
          {renderWidth > 0 && rows.map((n) => (
            <Thumb key={`${docId}-${rotation}-${n}`} page={n} controller={controller} cache={cache} active={n === currentPage}
              top={layout.offsets[n - 1]} height={layout.offsets[n] - layout.offsets[n - 1]} aspect={aspects[n - 1] ?? DEFAULT_ASPECT}
              renderWidth={renderWidth} dprTick={dprTick} resizing={resizing} buffered={n < visFirst || n > visLast}
              wantedRef={wantedRef} onSelect={onSelect} />
          ))}
        </div>
      </div>
    </nav>
  );
});
