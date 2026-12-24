import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useReducer, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { clampBox, fitBoxInto, pdfRectToViewportBox, viewportBoxToPdfRect } from "../lib/signatureGeometry";
import type { Box, PdfRect, ViewportLike } from "../lib/signatureGeometry";
import { detectSignatureTargets, documentHasDigitalSignature } from "./signatureDetect";
import type { SignatureSuggestion } from "./signatureDetect";
import type { SignatureHost } from "./types";
import type { PenInk } from "../pen/penInk";
import { InkImage } from "./InkImage";

export interface PlacementImage {
  dataUrl: string;
  width: number;
  height: number;
  ink?: PenInk;
}

export interface SignaturePlacementHandle {
  /** Same as the "Approve and add signature" button; resolves true when the stamp was inserted. */
  approve(): Promise<boolean>;
}

interface SignaturePlacementProps {
  host: SignatureHost;
  image: PlacementImage;
  busy: boolean;
  onApprove(pageIndex: number, rect: PdfRect): Promise<boolean>;
  onCancel(): void;
}

/** Center as fractions of the viewport; size in unscaled units (CSS px / viewport.scale). Survives zoom and rotation. */
interface NormBox {
  cx: number;
  cy: number;
  w: number;
  h: number;
}

type Corner = "nw" | "ne" | "sw" | "se";

interface Drag {
  pointerId: number;
  mode: "move" | Corner;
  startX: number;
  startY: number;
  start: Box;
}

interface Detection {
  pageIndex: number;
  suggestions: SignatureSuggestion[];
  signed: boolean;
}

const CORNERS: readonly Corner[] = ["nw", "ne", "sw", "se"];
const MIN_SIDE = 12;
const SETTLE_MS = 300;
const VIEW_EVENTS: readonly string[] = ["scalechanging", "rotationchanging", "pagesinit", "pagerendered"];

function toPx(n: NormBox, vp: ViewportLike): Box {
  const width = n.w * vp.scale;
  const height = n.h * vp.scale;
  return clampBox({ x: n.cx * vp.width - width / 2, y: n.cy * vp.height - height / 2, width, height }, vp.width, vp.height);
}

function toNorm(b: Box, vp: ViewportLike): NormBox {
  const scale = vp.scale || 1;
  return {
    cx: (b.x + b.width / 2) / Math.max(1, vp.width),
    cy: (b.y + b.height / 2) / Math.max(1, vp.height),
    w: b.width / scale,
    h: b.height / scale,
  };
}

/** 30% of the page width, centered in the lower third. */
function defaultBox(vp: ViewportLike, aspect: number): Box {
  const third = vp.height / 3;
  return fitBoxInto({ x: 0, y: vp.height - third, width: vp.width, height: third }, vp.width * 0.3, third * 0.8, aspect);
}

function suggestionBox(vp: ViewportLike, s: SignatureSuggestion, aspect: number): Box {
  const field = pdfRectToViewportBox(vp, s.rect);
  return clampBox(fitBoxInto(field, field.width, field.height, aspect), vp.width, vp.height);
}

function resizeBox(start: Box, corner: Corner, dx: number, dy: number, keepAspect: boolean, areaW: number, areaH: number): Box {
  const west = corner === "nw" || corner === "sw";
  const north = corner === "nw" || corner === "ne";
  const maxW = west ? start.x + start.width : areaW - start.x;
  const maxH = north ? start.y + start.height : areaH - start.y;
  let width = Math.min(maxW, Math.max(MIN_SIDE, start.width + (west ? -dx : dx)));
  let height = Math.min(maxH, Math.max(MIN_SIDE, start.height + (north ? -dy : dy)));
  if (keepAspect && start.width > 0 && start.height > 0) {
    const aspect = start.width / start.height;
    if (Math.abs(width - start.width) / start.width >= Math.abs(height - start.height) / start.height) height = width / aspect;
    else width = height * aspect;
    const fit = Math.min(1, maxW / width, maxH / height);
    width *= fit;
    height *= fit;
  }
  return { x: west ? start.x + start.width - width : start.x, y: north ? start.y + start.height - height : start.y, width, height };
}

function arrowDelta(key: string, step: number): readonly [number, number] | null {
  switch (key) {
    case "ArrowLeft":
      return [-step, 0];
    case "ArrowRight":
      return [step, 0];
    case "ArrowUp":
      return [0, -step];
    case "ArrowDown":
      return [0, step];
    default:
      return null;
  }
}

/** Placement overlay: suggested or manual box on a page, inserted only after explicit approval. */
const SignaturePlacement = forwardRef<SignaturePlacementHandle, SignaturePlacementProps>(function SignaturePlacement(
  { host, image, busy, onApprove, onCancel },
  ref,
) {
  const { viewer } = host;
  const [pageIndex, setPageIndex] = useState(() => Math.max(0, viewer.currentPageNumber - 1));
  const [currentPage, setCurrentPage] = useState(() => viewer.currentPageNumber);
  const [norm, setNorm] = useState<NormBox | null>(null);
  const [detection, setDetection] = useState<Detection | null>(null);
  const [pinned, setPinned] = useState(false);
  const [, bumpView] = useReducer((n: number) => n + 1, 0);
  const [hostEl] = useState(() => {
    const el = document.createElement("div");
    el.className = "sig-place-host";
    el.style.position = "absolute";
    el.style.inset = "0";
    return el;
  });
  const pinnedRef = useRef(false);
  /** D1: side og felt er låst, mens en godkendelse kører (sat synkront i approve, før busy-prop'en når frem). */
  const approvingRef = useRef(false);
  /** Visningens aktuelle side (også mens placeringen er låst), så en mislykket godkendelse kan følge med igen. */
  const currentPageRef = useRef(viewer.currentPageNumber);
  const busyRef = useRef(busy);
  const drag = useRef<Drag | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const aspect = image.width > 0 && image.height > 0 ? image.width / image.height : 3;

  useLayoutEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  const pageView = viewer.getPageView(pageIndex);
  const vp: ViewportLike | null = pageView ? pageView.viewport : null;
  const pageDiv = pageView?.div ?? null;
  const box = vp ? (norm ? toPx(norm, vp) : defaultBox(vp, aspect)) : null;
  const active = detection && detection.pageIndex === pageIndex ? detection : null;

  const pin = (): void => {
    pinnedRef.current = true;
    setPinned(true);
  };
  const isLocked = (): boolean => approvingRef.current || busyRef.current;

  // Follow page changes until the user positions the box; re-render on zoom/rotation/re-render.
  useEffect(() => {
    const bus = viewer.eventBus;
    const onPage = (e: { pageNumber: number }): void => {
      setCurrentPage(e.pageNumber);
      currentPageRef.current = e.pageNumber;
      // D1: et sent pdf.js-sideskift (fokus/rul fra et tidligere stempel) må ikke flytte en placering under godkendelse.
      if (pinnedRef.current || approvingRef.current || busyRef.current) return;
      setPageIndex(Math.max(0, e.pageNumber - 1));
      setNorm(null);
    };
    const onView = (): void => bumpView();
    bus.on("pagechanging", onPage);
    for (const name of VIEW_EVENTS) bus.on(name, onView);
    return () => {
      bus.off("pagechanging", onPage);
      for (const name of VIEW_EVENTS) bus.off(name, onView);
    };
  }, [viewer]);

  // pdf.js clears foreign children of the page div on re-render; re-attach the portal host.
  useLayoutEffect(() => {
    if (!pageDiv) return;
    const attach = (): void => {
      if (hostEl.parentElement !== pageDiv) pageDiv.append(hostEl);
    };
    attach();
    const observer = new MutationObserver(attach);
    observer.observe(pageDiv, { childList: true });
    return () => {
      observer.disconnect();
      hostEl.remove();
    };
  }, [pageDiv, hostEl]);

  useEffect(() => {
    const ac = new AbortController();
    const run = async (): Promise<void> => {
      const doc = viewer.pdfDocument;
      if (!doc) return;
      try {
        if (await documentHasDigitalSignature(doc)) {
          if (!ac.signal.aborted) setDetection({ pageIndex, suggestions: [], signed: true });
          return;
        }
        if (ac.signal.aborted) return;
        const page = viewer.getPageView(pageIndex)?.pdfPage ?? (await doc.getPage(pageIndex + 1));
        const result = await detectSignatureTargets(page, ac.signal);
        if (ac.signal.aborted) return;
        const suggestions = result.hasDigitalSignature ? [] : result.suggestions;
        setDetection({ pageIndex, suggestions, signed: result.hasDigitalSignature });
        const first = suggestions[0];
        const view = viewer.getPageView(pageIndex)?.viewport;
        if (first && view && !pinnedRef.current && !approvingRef.current && !busyRef.current) setNorm(toNorm(suggestionBox(view, first, aspect), view));
      } catch {
        if (!ac.signal.aborted) setDetection({ pageIndex, suggestions: [], signed: false });
      }
    };
    const timer = window.setTimeout(() => void run(), SETTLE_MS);
    return () => {
      window.clearTimeout(timer);
      ac.abort();
    };
  }, [viewer, pageIndex, aspect]);

  const approve = useCallback(async (): Promise<boolean> => {
    if (approvingRef.current || busyRef.current) return false;
    const pv = viewer.getPageView(pageIndex);
    if (!pv) return false;
    const view: ViewportLike = pv.viewport;
    const b = norm ? toPx(norm, view) : defaultBox(view, aspect);
    if (b.width <= 0 || b.height <= 0) return false;
    // Side og felt fastfryses her: præcis det, brugeren ser ved godkendelsen, indsættes.
    approvingRef.current = true;
    let ok = false;
    try {
      ok = await onApprove(pageIndex, viewportBoxToPdfRect(view, b));
      return ok;
    } finally {
      approvingRef.current = false;
      // Mislykket godkendelse på en ufastlåst placering: følg igen visningens side (review fund 8).
      if (!ok && !pinnedRef.current && currentPageRef.current - 1 !== pageIndex && currentPageRef.current >= 1) {
        setPageIndex(currentPageRef.current - 1);
        setNorm(null);
      }
    }
  }, [viewer, pageIndex, norm, aspect, onApprove]);

  useImperativeHandle(ref, () => ({ approve }), [approve]);

  const startDrag = (e: ReactPointerEvent<HTMLElement>, mode: "move" | Corner): void => {
    if (!box || busy || isLocked() || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.preventDefault();
    e.stopPropagation();
    pin();
    const el = boxRef.current;
    el?.setPointerCapture(e.pointerId);
    el?.focus({ preventScroll: true });
    drag.current = { pointerId: e.pointerId, mode, startX: e.clientX, startY: e.clientY, start: box };
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const d = drag.current;
    if (!d || d.pointerId !== e.pointerId || !vp || isLocked()) return;
    e.preventDefault();
    e.stopPropagation();
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    const next =
      d.mode === "move"
        ? { ...d.start, x: d.start.x + dx, y: d.start.y + dy }
        : resizeBox(d.start, d.mode, dx, dy, !e.shiftKey, vp.width, vp.height);
    setNorm(toNorm(clampBox(next, vp.width, vp.height), vp));
  };

  const endDrag = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (drag.current?.pointerId === e.pointerId) drag.current = null;
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (!busy) onCancel();
      return;
    }
    const delta = arrowDelta(e.key, e.shiftKey ? 10 : 1);
    if (!delta || !box || !vp || isLocked()) return;
    e.preventDefault();
    e.stopPropagation();
    pin();
    setNorm(toNorm(clampBox({ ...box, x: box.x + delta[0], y: box.y + delta[1] }, vp.width, vp.height), vp));
  };

  const applySuggestion = (s: SignatureSuggestion): void => {
    if (!vp || isLocked()) return;
    pin();
    setNorm(toNorm(suggestionBox(vp, s, aspect), vp));
  };

  const moveToCurrentPage = (): void => {
    if (isLocked()) return;
    pin();
    setPageIndex(Math.max(0, currentPage - 1));
  };

  const suggestions = active && !active.signed ? active.suggestions : [];
  const canMove = pinned && currentPage >= 1 && currentPage - 1 !== pageIndex;

  return (
    <>
      {vp &&
        box &&
        createPortal(
          <>
            {suggestions.map((s, i) => {
              const r = pdfRectToViewportBox(vp, s.rect);
              return (
                <button
                  key={`${i}-${s.label}`}
                  type="button"
                  className="sig-suggestion"
                  style={{ position: "absolute", left: r.x, top: r.y, width: r.width, height: r.height }}
                  title={`Suggested: ${s.label}`}
                  aria-label={`Use suggested position: ${s.label}`}
                  disabled={busy}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => applySuggestion(s)}
                />
              );
            })}
            <div
              ref={boxRef}
              className="sig-place-box"
              data-testid="sig-place-box"
              role="group"
              tabIndex={0}
              aria-label="Signature position. Drag to move, drag a corner to resize, or use the arrow keys."
              style={{ position: "absolute", left: box.x, top: box.y, width: box.width, height: box.height, touchAction: "none" }}
              onPointerDown={(e) => startDrag(e, "move")}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onKeyDown={onKeyDown}
            >
              <InkImage src={image.dataUrl} alt="Signature" hard={image.ink?.aa === false} fit="fill"
                style={{ display: "block", width: "100%", height: "100%", pointerEvents: "none" }} />
              {CORNERS.map((c) => (
                <span key={c} className={`sig-handle sig-handle-${c}`} aria-hidden="true" onPointerDown={(e) => startDrag(e, c)} />
              ))}
            </div>
          </>,
          hostEl,
        )}
      <div className="sig-panel" role="region" aria-label="Place signature">
        <div className="sig-panel-head">Place signature</div>
        {vp ? (
          <p className="sig-muted">
            Page {pageIndex + 1}: drag the box to position it, drag a corner to resize (hold Shift to change proportions), or use the arrow keys (Shift
            moves 10 px).
          </p>
        ) : (
          <p className="sig-error">Open a document to place the signature.</p>
        )}
        {active?.signed && (
          <p className="sig-warning" role="alert">
            This document contains digital signatures. Editing may invalidate them.
          </p>
        )}
        {vp && !active && <p className="sig-muted">Looking for signature fields…</p>}
        {active && !active.signed && (
          <p className="sig-muted">
            {suggestions.length
              ? `Suggested: ${suggestions[0]?.label ?? "signature field"}. Outlined areas are other suggestions; click one to move the signature there.`
              : "No signature field was found on this page. Place the signature manually."}
          </p>
        )}
        {canMove && (
          <button type="button" className="sig-btn" data-testid="sig-move-page" disabled={busy} onClick={moveToCurrentPage}>
            Move to page {currentPage}
          </button>
        )}
        <p className="sig-note">Visual signatures are not cryptographic digital certificates.</p>
        <p className="sig-muted">Field detection uses form fields and text labels; no OCR.</p>
        <div className="sig-actions">
          <button type="button" className="sig-btn" data-testid="sig-place-cancel" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="sig-btn sig-btn-primary" data-testid="sig-approve" disabled={busy || !vp} onClick={() => void approve()}>
            {busy ? "Adding…" : "Approve and add signature"}
          </button>
        </div>
      </div>
    </>
  );
});

export default SignaturePlacement;
