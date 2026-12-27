import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
  clampAspect,
  rawAspect,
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
  /** Sidens eget forhold højde/bredde (ikke klemt): bruges til loftet over lærredets pixelareal. */
  renderAspect: number;
  /** Aktuel ønsket tegnebredde (CSS-px): bruges, når siden ikke er tegnet endnu. */
  wantedRef: { current: number };
  onSelect(page: number): void;
}

const Thumb = memo(function Thumb({ page, controller, cache, active, top, height, aspect, renderWidth, dprTick, resizing, buffered, renderAspect, wantedRef, onSelect }: ThumbProps) {
  const slot = useRef<HTMLDivElement>(null);
  const aspectRef = useRef(renderAspect);
  aspectRef.current = renderAspect;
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

/**
 * D7: sandt, når den aktive række er helt synlig. En række, der er højere end panelet, tæller som helt synlig,
 * når den fylder hele panelet, eller når dens top står øverst (som D3 stiller den).
 */
function activeFullyInView(offs: Float64Array, cur: number, scrollTop: number, clientHeight: number): boolean {
  if (cur < 1 || cur >= offs.length) return false;
  const top = offs[cur - 1];
  const bottom = offs[cur];
  if (bottom - top > clientHeight) {
    return (top <= scrollTop + 0.5 && bottom >= scrollTop + clientHeight - 0.5) || Math.abs(top - scrollTop) <= 0.5;
  }
  return top >= scrollTop - 0.5 && bottom <= scrollTop + clientHeight + 0.5;
}

/** Holder den aktive række i syne. Returnerer true, hvis rulningen blev ændret. */
function keepCurrentVisible(el: HTMLDivElement, offs: Float64Array, cur: number): boolean {
  if (cur < 1 || cur >= offs.length) return false;
  const top = offs[cur - 1];
  const bottom = offs[cur];
  if (bottom - top > el.clientHeight) {
    // Rækken er højere end panelet: flyt ikke, hvis rækken allerede fylder hele panelet (brugeren kan have rullet ned i den).
    // D3: er kun en del af rækken synlig (eller slet ingen), stilles rækkens top øverst.
    if (top <= el.scrollTop + 0.5 && bottom >= el.scrollTop + el.clientHeight - 0.5) return false;
    if (Math.abs(el.scrollTop - top) > 0.5) {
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
  const aspectsRef = useRef(aspects);
  aspectsRef.current = aspects;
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
      setAspects((prev) => (prev.length === pageCount ? prev.map((x) => rawAspect(x, 1)) : prev));
    } else if (!sameDoc) {
      setAspects(new Array<number>(pageCount).fill(DEFAULT_ASPECT));
      // Nyt dokument: glem bund og aktiv side fra det forrige dokument.
      atBottom.current = false;
      userAtBottom.current = false;
      followActiveFull.current = true;
      followFromUser.current = false;
      followWidth.current = -1;
      anchor.current = { index: 0, frac: 0 };
      scrollMemo.current = 0;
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
          next[i] = rawAspect(vp.width, vp.height);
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
    for (let i = 0; i < pageCount; i++) heights[i] = rowHeightFor(tw, clampAspect(aspects[i] ?? DEFAULT_ASPECT), w);
    return { innerWidth: w, offsets: prefixOffsets(heights) };
  }, [innerWidth, aspects, pageCount]);

  const layoutRef = useRef(layout);
  const prevLayout = useRef<Layout | null>(null);
  const prevStable = useRef(false);
  /** Sidst kendte rulning (før browseren evt. klemmer den, når indholdet bliver lavere). */
  const scrollMemo = useRef(0);
  /** Anker: øverste række og andelen af rækken over kanten. Opdateres kun ved brugerens egen rulning. */
  const anchor = useRef({ index: 0, frac: 0 });
  /** D2: sandt, når brugeren selv har rullet helt i bund. Så holdes panelet i bund ved breddeændringer. */
  const atBottom = useRef(false);
  /** D2: den rulning, layout-effekten selv sidst skrev eller så; afviger scrollTop herfra, har brugeren rullet. */
  const writtenScroll = useRef(0);
  /** D2: sandt fra en bredde-/layoutændring, til rulningen er faldet til ro (browserens klemte scroll-hændelser ignoreres). */
  const layoutChanging = useRef(false);
  const syncAnchorFromUser = useCallback((el: HTMLDivElement): void => {
    scrollMemo.current = el.scrollTop;
    writtenScroll.current = el.scrollTop;
    setAnchorFromScroll(layoutRef.current.offsets, el.scrollTop);
    atBottom.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
    userAtBottom.current = atBottom.current;
    followActiveFull.current = activeFullyInView(layoutRef.current.offsets, currentRef.current, el.scrollTop, el.clientHeight);
    followWidth.current = layoutRef.current.innerWidth;
    followFromUser.current = true;
  }, []);
  /** D2: sandt, mens brugeren selv ruller (hjul, rullebjælke, touch, tastatur). */
  const userGesture = useRef(false);
  /** D4: tæller layoutændringer, så kun den seneste ændrings oprydning rydder flaget. */
  const layoutSeq = useRef(0);
  /** D4: timer, der rydder en gestus, som ikke førte til rulning (fx klik på en synlig miniature). */
  const gestureTimer = useRef(0);
  const setAnchorFromScroll = (offs: Float64Array, scrollTop: number): void => {
    if (offs.length < 2) return;
    const i = indexAtOffset(offs, scrollTop);
    const h = offs[i + 1] - offs[i];
    anchor.current = { index: i, frac: h > 0 ? (scrollTop - offs[i]) / h : 0 };
  };
  const currentRef = useRef(currentPage);
  currentRef.current = currentPage;
  /** D7: sandt, når den aktive miniature var helt synlig efter brugerens seneste rulning eller sideskift. */
  const followActiveFull = useRef(true);
  /** D7: sandt, når bunden blev nået ved brugerens egen rulning (eller programmatisk rulning), ikke ved centrering af en side. */
  const userAtBottom = useRef(false);
  /** D7: panelbredden, da followActiveFull sidst blev fastsat ved brugerens rulning eller sideskift. */
  const followWidth = useRef(-1);
  /** D7: sandt, når followActiveFull sidst blev sat af brugerens egen rulning (ellers af et sideskift). */
  const followFromUser = useRef(false);
  /** D7: sandt fra klik på en miniature, til sideskiftet er behandlet; browserens fremrulning er da ikke brugerens rulning. */
  const selectPending = useRef(false);
  /** D11: mellemrum holdt nede på en miniature; markeringen ryddes 300 ms efter keyup (nødfald efter 10 s). */
  const spaceTimer = useRef(0);
  const spaceFallback = useRef(0);

  // Breddeændring: bevar den side, der står øverst, hold den aktive side synlig, og genberegn de synlige rækker.
  useLayoutEffect(() => {
    const el = scroller.current;
    layoutRef.current = layout;
    const prev = prevLayout.current;
    prevLayout.current = layout;
    if (!el) return;
    if (prev && prev.offsets !== layout.offsets) layoutChanging.current = true;
    if (prev && prev.offsets !== layout.offsets && prev.offsets.length === layout.offsets.length && atBottom.current) {
      // D2: stod panelet i bund, bliver det i bund, også når indholdet bliver lavere eller højere.
      const max = Math.max(0, el.scrollHeight - el.clientHeight);
      if (Math.abs(el.scrollTop - max) > 0.5) el.scrollTop = max;
    } else if (prev && prev.offsets !== layout.offsets && prev.offsets.length === layout.offsets.length && scrollMemo.current > 0) {
      const a = anchor.current;
      if (a.index + 1 < layout.offsets.length) {
        const next = layout.offsets[a.index] + a.frac * (layout.offsets[a.index + 1] - layout.offsets[a.index]);
        if (Math.abs(next - el.scrollTop) > 0.5) el.scrollTop = next;
      }
    }
    // D7: ved en ren forholdsændring (fx forhold indlæst i bidder eller rotation) flyttes rækkerne uden breddeændring.
    // Flaget opdateres da ud fra den gendannede rulning, men aldrig midt i et træk, hvor bredden ændrer sig.
    if (prev && prev.offsets !== layout.offsets && prev.innerWidth === layout.innerWidth && prevStable.current && layout.innerWidth === followWidth.current && followFromUser.current) {
      followActiveFull.current = activeFullyInView(layout.offsets, currentRef.current, el.scrollTop, el.clientHeight);
    }
    // Kun når bredden ændres (eller ved første stabile layout): forholdsændringer må ikke flytte brugerens rulning.
    if (prev && prev.offsets !== layout.offsets && (prev.innerWidth !== layout.innerWidth || !prevStable.current)) {
      const cur = currentRef.current;
      if (prev.offsets.length === layout.offsets.length && cur >= 1 && cur < prev.offsets.length) {
        // Var den aktive side helt synlig efter brugerens seneste rulning eller sideskift, holdes den helt synlig.
        // D7: står panelet i bund, efter at brugeren selv har rullet dertil, bliver det i bund.
        // D7: var den aktive miniature kun delvist synlig efter brugerens rulning, flyttes panelet ikke.
        // Er bunden nået ved centrering af en side, må den aktive miniature stadig holdes synlig.
        if (!(atBottom.current && userAtBottom.current) && (followActiveFull.current || !prevStable.current) && keepCurrentVisible(el, layout.offsets, currentRef.current)) {
          scrollMemo.current = el.scrollTop;
          setAnchorFromScroll(layout.offsets, el.scrollTop);
          atBottom.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
          userAtBottom.current = false;
        }
      }
    }
    if (innerWidth > 0) prevStable.current = true;
    // D2/D4: layoutændringen er først slut, når browserens eventuelle klemte scroll-hændelser er afleveret.
    // De kommer efter næste opgave (setTimeout 0), så flaget ryddes først efter to billeder.
    if (layoutChanging.current) {
      const seq = ++layoutSeq.current;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (seq === layoutSeq.current) layoutChanging.current = false;
      }));
    }
    // D2: ankeret overskrives ikke med en rulning, som browseren har klemt, fordi indholdet blev lavere.
    scrollMemo.current = el.scrollTop;
    writtenScroll.current = el.scrollTop;
    const r = visibleRangePx(layout.offsets, el.scrollTop, el.clientHeight, pageCount);
    setRange((old) => (old.start === r.start && old.end === r.end ? old : r));
  }, [layout, pageCount, innerWidth, syncAnchorFromUser]);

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
      // D2: scroll-hændelser lige efter en layoutændring kan være browserens egen klemning; de må ikke flytte ankeret.
      // D7: ekkoet af en rulning, som koden selv har skrevet (fx centrering af en side), er ikke brugerens rulning.
      const echo = Math.abs(el.scrollTop - writtenScroll.current) <= 0.5;
      if ((!layoutChanging.current || userGesture.current) && !echo) {
        syncAnchorFromUser(el);
        // D7: browserens fremrulning efter klik på en miniature er ikke brugerens rulning i bund.
        if (selectPending.current) userAtBottom.current = false;
      }
      if (!raf) raf = requestAnimationFrame(updateRange);
    };
    // Brugerens egen rulning (hjul, rullebjælke, touch, tastatur) gælder altid, også lige efter en layoutændring.
    // D4: «scrollend» fra brugerens tidligere rulning kan komme efter en ny layoutændring er begyndt;
    // den må ikke åbne for de klemte scroll-hændelser. Flaget ryddes af layout-effektens billeder.
    const onScrollEnd = (): void => { userGesture.current = false; };
    // D4: en gestus uden rulning giver ingen «scrollend». Ryd den kort efter, hvis der ikke er rullet,
    // så en senere klemt scroll-hændelse efter breddeændring ikke tages for brugerens rulning.
    const armGestureExpiry = (): void => {
      window.clearTimeout(gestureTimer.current);
      const start = el.scrollTop;
      gestureTimer.current = window.setTimeout(() => {
        if (Math.abs(el.scrollTop - start) < 0.5) userGesture.current = false;
      }, 150);
    };
    const onWheel = (): void => { userGesture.current = true; armGestureExpiry(); };
    const onPointerDown = (e: PointerEvent): void => {
      userGesture.current = true;
      // D7: tryk på en miniature vælger siden; browserens fremrulning af den er ikke brugerens rulning.
      if (e.target instanceof Element && e.target.closest(".thumb")) selectPending.current = true;
    };
    const onPointerUp = (e: PointerEvent): void => {
      if (userGesture.current) armGestureExpiry();
      // D9: afbrydes trykket (touch-rulning/panorering overtager), var det ikke et valg.
      if (e.type === "pointercancel") {
        selectPending.current = false;
        return;
      }
      // Et klik, der ikke skifter side, må ikke efterlade markeringen.
      if (selectPending.current) window.setTimeout(() => { selectPending.current = false; }, 300);
    };
    // D9: rulning mens fingeren er nede på en miniature er brugerens rulning, ikke et valg.
    const onTouchMove = (): void => { selectPending.current = false; };
    const onKeyDown = (e: KeyboardEvent): void => {
      const spaceOnThumb = e.key === " " && e.target instanceof Element && e.target.closest(".thumb") !== null;
      if (!spaceOnThumb && ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(e.key)) {
        userGesture.current = true;
        armGestureExpiry();
      }
      // D8: valg med tastaturet (Enter/mellemrum) giver intet pointerdown; det skal behandles som et museklik.
      if ((e.key === "Enter" || e.key === " ") && e.target instanceof Element && e.target.closest(".thumb")) {
        selectPending.current = true;
        // D11: mellemrum vælger først, når tasten slippes; markeringen ryddes derfor først efter keyup.
        if (e.key === "Enter") {
          window.clearTimeout(spaceTimer.current);
          spaceTimer.current = window.setTimeout(() => { selectPending.current = false; }, 300);
          return;
        }
        if (e.repeat) return;
        window.clearTimeout(spaceTimer.current);
        window.clearTimeout(spaceFallback.current);
        spaceFallback.current = window.setTimeout(() => { selectPending.current = false; }, 10000);
      }
    };
    const onKeyUp = (e: KeyboardEvent): void => {
      if (e.key !== " " || !selectPending.current) return;
      window.clearTimeout(spaceFallback.current);
      window.clearTimeout(spaceTimer.current);
      spaceTimer.current = window.setTimeout(() => { selectPending.current = false; }, 300);
    };
    // D11: mistes keyup (fx Alt+Tab), ryddes markeringen, så brugerens rulning bagefter tæller som hidtil.
    const onWindowBlur = (): void => {
      window.clearTimeout(spaceFallback.current);
      window.clearTimeout(spaceTimer.current);
      selectPending.current = false;
    };
    // Bredden opdateres synkront (før næste maling), så miniaturerne følger panelet uden at halte et billede.
    const observer = new ResizeObserver(() => {
      const w = el.clientWidth;
      if (w > 0) flushSync(() => setInnerWidth((old) => (old === w ? old : w)));
      if (!raf) raf = requestAnimationFrame(updateRange);
    });
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("scrollend", onScrollEnd);
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("pointerdown", onPointerDown, { passive: true });
    window.addEventListener("pointerup", onPointerUp, { passive: true });
    window.addEventListener("pointercancel", onPointerUp, { passive: true });
    el.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onWindowBlur);
    el.addEventListener("touchmove", onTouchMove, { passive: true });
    observer.observe(el);
    updateRange();
    return () => {
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("scrollend", onScrollEnd);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      window.clearTimeout(gestureTimer.current);
      el.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onWindowBlur);
      window.clearTimeout(spaceTimer.current);
      window.clearTimeout(spaceFallback.current);
      el.removeEventListener("touchmove", onTouchMove);
      observer.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [pageCount, syncAnchorFromUser]);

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
      writtenScroll.current = el.scrollTop;
      setAnchorFromScroll(offsetsRef.current, el.scrollTop);
      atBottom.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
      // Centrering af en side er ikke brugerens rulning i bund.
      userAtBottom.current = false;
    } else if (Math.abs(el.scrollTop - writtenScroll.current) > 0.5 || selectPending.current) {
      // D7: klik eller fokus på en miniature kan få browseren til selv at rulle den frem, evt. klemt til bunden.
      // Det er ikke brugerens rulning i bund.
      scrollMemo.current = el.scrollTop;
      writtenScroll.current = el.scrollTop;
      setAnchorFromScroll(offsetsRef.current, el.scrollTop);
      atBottom.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
      userAtBottom.current = false;
    }
    followActiveFull.current = activeFullyInView(offsetsRef.current, currentPage, el.scrollTop, el.clientHeight);
    followWidth.current = layoutRef.current.innerWidth;
    followFromUser.current = false;
    selectPending.current = false;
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
              top={layout.offsets[n - 1]} height={layout.offsets[n] - layout.offsets[n - 1]} aspect={clampAspect(aspects[n - 1] ?? DEFAULT_ASPECT)}
              renderWidth={renderWidth} dprTick={dprTick} resizing={resizing} buffered={n < visFirst || n > visLast}
              renderAspect={aspects[n - 1] ?? DEFAULT_ASPECT}
              wantedRef={wantedRef} onSelect={onSelect} />
          ))}
        </div>
      </div>
    </nav>
  );
});
