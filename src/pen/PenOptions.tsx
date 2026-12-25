// v1.23: pennevalget (farve, størrelse, stregstil, antialiasing) — fælles for Tegn og underskrift.
import { useEffect, useId, useLayoutEffect, useMemo, useRef } from "react";
import { fillOutlineHard, fillOutlineSoft } from "./render";
import { buildOutline, transformOutline, type PenPoint, type PenStyle } from "./strokeGeometry";
import { normalizePen, PEN_COLOR_CHOICES, PEN_LIMITS, type PenKind, type PenSettings } from "./penSettings";
import "./pen.css";

// Tegn hører til den danske værktøjslinje, underskriften til den engelske underskriftsdialog.
const TEXT = {
  draw: { color: "Farve", custom: "Vælg egen farve", size: "Tykkelse", unit: " pt", style: "Stregstil", flat: "Flad", taper: "Aftagende", aa: "Kantudjævning", preview: "Prøvestreg" },
  sign: { color: "Color", custom: "Custom color", size: "Pen size", unit: "", style: "Stroke style", flat: "Flat", taper: "Taper off", aa: "Antialiasing", preview: "Stroke preview" },
} as const;

const NUMBER_FORMAT: Readonly<Record<PenKind, Intl.NumberFormat>> = {
  draw: new Intl.NumberFormat("da-DK", { maximumFractionDigits: 1 }),
  sign: new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 }),
};

const PREVIEW_W = 120;
const PREVIEW_H = 36;
const PREVIEW_SAMPLES = 49;

/** Prøvestregen i 1 px pr. pt: for tykke penne flades buen ud og enderne rykkes ind, så hele bredden ses. */
function sampleStroke(size: number): PenPoint[] {
  const amp = Math.max(0, Math.min(7, (PREVIEW_H - size) / 2 - 1));
  const x0 = Math.max(14, size / 2 + 2);
  return Array.from({ length: PREVIEW_SAMPLES }, (_, i) => {
    const t = i / (PREVIEW_SAMPLES - 1);
    return { x: x0 + t * (PREVIEW_W - 2 * x0), y: PREVIEW_H / 2 - Math.sin(t * Math.PI * 2) * amp };
  });
}

function Preview({ pen, label }: { pen: PenSettings; label: string }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(PREVIEW_W * dpr);
    canvas.height = Math.round(PREVIEW_H * dpr);
    const outline = transformOutline(buildOutline(sampleStroke(pen.size), pen.size, pen.style), dpr, 0, 0);
    if (pen.antialias) fillOutlineSoft(ctx, outline, pen.color);
    else fillOutlineHard(ctx, outline, pen.color, canvas.width, canvas.height);
  }, [pen]);
  return (
    <canvas ref={ref} className="pen-preview" role="img" aria-label={label} data-testid="pen-preview"
      style={{ width: PREVIEW_W, height: PREVIEW_H, imageRendering: pen.antialias ? "auto" : "pixelated" }} />
  );
}

export function PenOptions({ kind, value, onChange }: { kind: PenKind; value: PenSettings | undefined; onChange(next: PenSettings): void }) {
  const id = useId();
  const t = TEXT[kind];
  const limits = PEN_LIMITS[kind];
  // Defensivt: gemte værktøjsindstillinger fra før v1.23 har ingen pen.
  const pen = useMemo(() => normalizePen(value, kind), [value, kind]);
  const num = (n: number): string => NUMBER_FORMAT[kind].format(n);
  const set = (patch: Partial<PenSettings>): void => onChange(normalizePen({ ...pen, ...patch }, kind));
  const custom = !PEN_COLOR_CHOICES.some((c) => c.value === pen.color);
  // Egen farve: lyt direkte på input og change (eneste kilde; Reacts onChange nedenfor gør intet og
  // står der kun, så React ikke advarer om value uden onChange).
  // React sammenligner med sin egen huskede værdi, og sættes feltets værdi udefra (fx af et script
  // eller en hjælpefunktion), er den huskede værdi allerede ny, så Reacts onChange springer
  // ændringen over, og stregen ville få den gamle farve.
  const customRef = useRef<HTMLInputElement | null>(null);
  const latest = useRef({ pen, onChange });
  useLayoutEffect(() => {
    latest.current = { pen, onChange };
  });
  useLayoutEffect(() => {
    const el = customRef.current;
    if (!el) return;
    const apply = (): void => {
      const color = el.value.toLowerCase();
      const { pen: current, onChange: notify } = latest.current;
      if (color !== current.color) {
        const next = normalizePen({ ...current, color }, kind);
        // Husk farven straks, så input og change i samme tick ikke melder den samme farve to gange.
        latest.current = { ...latest.current, pen: next };
        notify(next);
      }
    };
    el.addEventListener("input", apply);
    el.addEventListener("change", apply);
    return () => {
      el.removeEventListener("input", apply);
      el.removeEventListener("change", apply);
    };
  }, [kind]);
  return (
    <div className={`pen-options pen-options-${kind}`} data-testid={`pen-options-${kind}`}>
      <div className="pen-group" role="group" aria-label={t.color}>
        {PEN_COLOR_CHOICES.map((c) => {
          const name = kind === "draw" ? c.da : c.name;
          return (
            <button key={c.value} type="button" className={`pen-swatch${c.value === pen.color ? " is-active" : ""}`} style={{ background: c.value }}
              aria-label={name} title={name} aria-pressed={c.value === pen.color} onClick={() => set({ color: c.value })} />
          );
        })}
        <input ref={customRef} type="color" className={`pen-custom${custom ? " is-active" : ""}`} value={pen.color} aria-label={t.custom} title={t.custom}
          onChange={() => undefined} />
      </div>
      <div className="pen-group pen-size">
        <label htmlFor={`${id}-size`} className="pen-label">{t.size} · {num(pen.size)}{t.unit}</label>
        <input id={`${id}-size`} type="range" min={limits.min} max={limits.max} step={limits.step} value={pen.size}
          aria-valuetext={`${num(pen.size)}${t.unit}`} data-testid="pen-size" onChange={(e) => set({ size: Number(e.currentTarget.value) })} />
        <span className="pen-presets">
          {limits.presets.map((s) => (
            <button key={s} type="button" className={`pen-chip${s === pen.size ? " is-active" : ""}`} aria-pressed={s === pen.size}
              aria-label={`${t.size} ${num(s)}${t.unit}`} onClick={() => set({ size: s })}>{num(s)}</button>
          ))}
        </span>
      </div>
      <div className="pen-group" role="group" aria-label={t.style}>
        {(["flat", "taper"] as const satisfies readonly PenStyle[]).map((s) => (
          <button key={s} type="button" className={`pen-chip${s === pen.style ? " is-active" : ""}`} aria-pressed={s === pen.style}
            data-testid={`pen-style-${s}`} onClick={() => set({ style: s })}>{s === "flat" ? t.flat : t.taper}</button>
        ))}
      </div>
      <label className="pen-group pen-aa">
        <input type="checkbox" checked={pen.antialias} data-testid="pen-antialias" onChange={(e) => set({ antialias: e.currentTarget.checked })} />
        {t.aa}
      </label>
      {kind === "draw" && <Preview pen={pen} label={t.preview} />}
    </div>
  );
}
