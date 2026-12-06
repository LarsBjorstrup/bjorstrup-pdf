import { memo, useEffect, useMemo, useRef, useState } from "react";
import { isAbortError } from "../viewer/ViewerController";
import type { ViewerController } from "../viewer/ViewerController";

const ROW = 190;
const THUMB_WIDTH = 120;
const BUFFER = 4;
const CACHE_LIMIT = 120;

/** LRU of rendered thumbnail canvases; evicted canvases release their backing store. */
class ThumbCache {
  private map = new Map<number, HTMLCanvasElement>();
  get(page: number): HTMLCanvasElement | undefined {
    const c = this.map.get(page);
    if (c) {
      this.map.delete(page);
      this.map.set(page, c);
    }
    return c;
  }
  set(page: number, canvas: HTMLCanvasElement): void {
    this.map.set(page, canvas);
    while (this.map.size > CACHE_LIMIT) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      const c = this.map.get(oldest);
      if (c) c.width = c.height = 0;
      this.map.delete(oldest);
    }
  }
  clear(): void {
    this.map.forEach((c) => (c.width = c.height = 0));
    this.map.clear();
  }
}

interface ThumbProps {
  page: number;
  controller: ViewerController;
  cache: ThumbCache;
  active: boolean;
  onSelect(page: number): void;
}

const Thumb = memo(function Thumb({ page, controller, cache, active, onSelect }: ThumbProps) {
  const slot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = slot.current;
    if (!el) return undefined;
    const cached = cache.get(page);
    if (cached) {
      el.replaceChildren(cached);
      return undefined;
    }
    const ac = new AbortController();
    // Short delay so rows flying past during fast scrolling never start rendering.
    const timer = window.setTimeout(() => {
      controller.renderThumbnail(page, THUMB_WIDTH, ac.signal).then(
        (canvas) => {
          if (ac.signal.aborted) return;
          cache.set(page, canvas);
          el.replaceChildren(canvas);
        },
        (err: unknown) => {
          if (!isAbortError(err)) console.warn("Bjorstrup-PDF: thumbnail failed", err);
        },
      );
    }, 60);
    return () => {
      window.clearTimeout(timer);
      ac.abort();
    };
  }, [page, controller, cache]);

  return (
    <button type="button" className={`thumb${active ? " is-active" : ""}`} style={{ top: (page - 1) * ROW }}
      aria-label={`Page ${page}`} aria-current={active ? "page" : undefined} onClick={() => onSelect(page)}>
      <div className="thumb-frame" ref={slot} />
      <span className="thumb-num">{page}</span>
    </button>
  );
});

interface SidebarProps {
  controller: ViewerController;
  docId: number;
  pageCount: number;
  currentPage: number;
  rotation: number;
  onSelect(page: number): void;
}

/** Virtualized thumbnails: only visible rows ± 4 are mounted and rendered. */
export const Sidebar = memo(function Sidebar({ controller, docId, pageCount, currentPage, rotation, onSelect }: SidebarProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ start: 0, end: 12 });
  const cache = useMemo(() => {
    void docId;
    void rotation;
    return new ThumbCache();
  }, [docId, rotation]);
  useEffect(() => () => cache.clear(), [cache]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return undefined;
    let raf = 0;
    const update = (): void => {
      raf = 0;
      const start = Math.max(0, Math.floor(el.scrollTop / ROW) - BUFFER);
      const end = Math.min(pageCount, Math.ceil((el.scrollTop + el.clientHeight) / ROW) + BUFFER);
      setRange((r) => (r.start === start && r.end === end ? r : { start, end }));
    };
    const schedule = (): void => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    el.addEventListener("scroll", schedule, { passive: true });
    const observer = new ResizeObserver(schedule);
    observer.observe(el);
    update();
    return () => {
      el.removeEventListener("scroll", schedule);
      observer.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [pageCount]);

  useEffect(() => {
    const el = scroller.current;
    if (!el || currentPage < 1) return;
    const top = (currentPage - 1) * ROW;
    if (top < el.scrollTop || top + ROW > el.scrollTop + el.clientHeight) el.scrollTop = top - el.clientHeight / 2 + ROW / 2;
  }, [currentPage]);

  const rows: number[] = [];
  for (let i = range.start; i < Math.min(range.end, pageCount); i++) rows.push(i + 1);

  return (
    <nav className="sidebar" aria-label="Page thumbnails">
      <div className="sidebar-scroll" ref={scroller}>
        <div className="sidebar-inner" style={{ height: pageCount * ROW }}>
          {rows.map((n) => (
            <Thumb key={`${docId}-${rotation}-${n}`} page={n} controller={controller} cache={cache} active={n === currentPage} onSelect={onSelect} />
          ))}
        </div>
      </div>
    </nav>
  );
});
