// v1.23 (review P2-2): underskriftens billede i forhåndsvisning og placering. Hårde streger (antialiasing fra)
// vises pixelskarpt. Når billedet er mindre end kilden, nedskaleres det dækningsbevarende i stedet for med
// nærmeste nabo, som springer rækker over og bryder tynde streger op.
import { useEffect, useRef } from "react";
import type { CSSProperties } from "react";

interface InkImageProps {
  src: string;
  alt: string;
  /** Hårde streger: kun disse tegnes på lærredet; ellers vises billedet som før. */
  hard: boolean;
  /** Som billedets object-fit: «contain» i forhåndsvisningen, «fill» i placeringsfeltet. */
  fit: "contain" | "fill";
  testId?: string;
  style?: CSSProperties;
}

/** Hver målpixel får kildepixlen med størst dækning (alfa) i sin blok, så ingen streg forsvinder. Kun nedskalering. */
function downscaleCoverage(src: ImageData, width: number, height: number): ImageData {
  const out = new ImageData(width, height);
  const s = src.data;
  const fx = src.width / width;
  const fy = src.height / height;
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor(y * fy);
    const y1 = Math.min(src.height, Math.max(y0 + 1, Math.ceil((y + 1) * fy)));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor(x * fx);
      const x1 = Math.min(src.width, Math.max(x0 + 1, Math.ceil((x + 1) * fx)));
      let best = -1;
      let bestA = 0;
      for (let yy = y0; yy < y1 && bestA < 255; yy++) {
        for (let i = (yy * src.width + x0) * 4, end = (yy * src.width + x1) * 4; i < end; i += 4) {
          const a = s[i + 3] ?? 0;
          if (a > bestA) {
            bestA = a;
            best = i;
          }
        }
      }
      if (best >= 0) out.data.set(s.subarray(best, best + 4), (y * width + x) * 4);
    }
  }
  return out;
}

export function InkImage({ src, alt, hard, fit, testId, style }: InkImageProps) {
  const crispRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = crispRef.current;
    const ctx = canvas?.getContext("2d");
    if (!hard || !canvas || !ctx) return undefined;
    let alive = true;
    let source: ImageData | null = null;
    let reduced: { w: number; h: number; canvas: HTMLCanvasElement } | null = null;
    let devW = 0;
    let devH = 0;
    const paint = (): void => {
      const s = source;
      if (!s || devW < 1 || devH < 1) return;
      canvas.width = devW;
      canvas.height = devH;
      let dw = devW;
      let dh = devH;
      if (fit === "contain") {
        const k = Math.min(devW / s.width, devH / s.height);
        dw = Math.max(1, Math.round(s.width * k));
        dh = Math.max(1, Math.round(s.height * k));
      }
      const rw = Math.min(dw, s.width);
      const rh = Math.min(dh, s.height);
      let r = reduced;
      if (!r || r.w !== rw || r.h !== rh) {
        const c = document.createElement("canvas");
        c.width = rw;
        c.height = rh;
        c.getContext("2d")?.putImageData(rw === s.width && rh === s.height ? s : downscaleCoverage(s, rw, rh), 0, 0);
        r = { w: rw, h: rh, canvas: c };
        reduced = r;
      }
      // Kun opskalering er tilbage; den må gerne være nærmeste nabo.
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(r.canvas, Math.floor((devW - dw) / 2), Math.floor((devH - dh) / 2), dw, dh);
      canvas.setAttribute("data-ready", "");
    };
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      const box = entry.devicePixelContentBoxSize[0];
      const dpr = window.devicePixelRatio || 1;
      devW = box ? box.inlineSize : Math.round(entry.contentRect.width * dpr);
      devH = box ? box.blockSize : Math.round(entry.contentRect.height * dpr);
      paint();
    });
    observer.observe(canvas, { box: "device-pixel-content-box" });
    const probe = new Image();
    probe.src = src;
    probe.decode().then(
      () => {
        if (!alive || !probe.naturalWidth || !probe.naturalHeight) return;
        const tmp = document.createElement("canvas");
        tmp.width = probe.naturalWidth;
        tmp.height = probe.naturalHeight;
        const tctx = tmp.getContext("2d", { willReadFrequently: true });
        if (!tctx) return;
        tctx.drawImage(probe, 0, 0);
        source = tctx.getImageData(0, 0, tmp.width, tmp.height);
        paint();
      },
      () => undefined,
    );
    return () => {
      alive = false;
      observer.disconnect();
      canvas.removeAttribute("data-ready");
    };
  }, [src, hard, fit]);

  return (
    <>
      {hard && <canvas ref={crispRef} className="sig-crisp" aria-hidden="true" />}
      <img src={src} alt={alt} data-testid={testId} draggable={false} style={{ ...style, imageRendering: hard ? "pixelated" : "auto" }} />
    </>
  );
}
