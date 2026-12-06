import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ChangeEvent, PointerEvent as ReactPointerEvent } from "react";
import { Modal } from "../components/Modal";
import { forgetSignature, getSavedSignature } from "../lib/db";
import type { SavedSignature } from "../lib/db";
import CameraCapture, { stopAllCameraTracks } from "./CameraCapture";
import { loadImageFile, processSignature } from "./process";
import type { ProcessOptions, ProcessedSignature, QuarterTurn } from "./process";

export interface SignatureResult extends ProcessedSignature {
  /** Persist for reuse — only after the placement is approved. */
  remember: boolean;
}

type NotifyKind = "info" | "error" | "success";

interface SignatureDialogProps {
  onUse(result: SignatureResult): void;
  onCancel(): void;
  notify(msg: string, kind?: NotifyKind): void;
}

type Tab = "draw" | "import" | "camera" | "saved";

interface StrokePoint {
  x: number;
  y: number;
  /** Line width in pad units (pressure-aware). */
  w: number;
}
type Stroke = readonly StrokePoint[];

interface Adjust {
  threshold: number;
  contrast: number;
  flip: boolean;
  rotate: QuarterTurn;
}

type PreviewInput =
  | { kind: "strokes"; strokes: readonly Stroke[] }
  | { kind: "image"; image: ImageData; options: ProcessOptions };

interface PreviewState {
  input: PreviewInput;
  result: ProcessedSignature | null;
  error: string | null;
}

/** Last computed preview per tab; kept on screen while a newer one is processed. */
type PreviewMap = Partial<Record<Tab, PreviewState>>;

const BASE_TABS: readonly Tab[] = ["draw", "import", "camera"];
const TAB_LABELS: Readonly<Record<Tab, string>> = { draw: "Draw", import: "Import", camera: "Camera", saved: "Saved" };
const PAD_WIDTH = 600;
const PAD_HEIGHT = 200;
const PAD_EXPORT_SCALE = 2;
const INK = "#1a1a1a";
const PROCESS_DELAY_MS = 120;
const NEXT_TURN: Readonly<Record<QuarterTurn, QuarterTurn>> = { 0: 90, 90: 180, 180: 270, 270: 0 };
const IMPORT_ADJUST: Adjust = { threshold: 170, contrast: 0, flip: false, rotate: 0 };
/** Flip defaults on to correct the mirroring of user-facing cameras. */
const CAMERA_ADJUST: Adjust = { threshold: 150, contrast: 30, flip: true, rotate: 0 };
const DRAW_OPTIONS: ProcessOptions = { removeBackground: false, threshold: 0, contrast: 0, flip: false, rotate: 0 };
const NO_INK = "No ink was found. Adjust the threshold or contrast, or try another image.";

function drawStroke(ctx: CanvasRenderingContext2D, stroke: Stroke, from: number): void {
  ctx.strokeStyle = INK;
  ctx.fillStyle = INK;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const first = stroke[0];
  if (!first) return;
  if (stroke.length === 1) {
    ctx.beginPath();
    ctx.arc(first.x, first.y, first.w / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  for (let i = Math.max(1, from); i < stroke.length; i++) {
    const a = stroke[i - 1];
    const b = stroke[i];
    if (!a || !b) continue;
    ctx.lineWidth = (a.w + b.w) / 2;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
}

function drawStrokes(ctx: CanvasRenderingContext2D, strokes: readonly Stroke[]): void {
  for (const stroke of strokes) drawStroke(ctx, stroke, 0);
}

/** Renders strokes on a transparent canvas at export resolution. */
function strokesToImageData(strokes: readonly Stroke[]): ImageData {
  const canvas = document.createElement("canvas");
  canvas.width = PAD_WIDTH * PAD_EXPORT_SCALE;
  canvas.height = PAD_HEIGHT * PAD_EXPORT_SCALE;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas is unavailable.");
  ctx.scale(PAD_EXPORT_SCALE, PAD_EXPORT_SCALE);
  drawStrokes(ctx, strokes);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

function toPoint(canvas: HTMLCanvasElement, e: PointerEvent): StrokePoint {
  const r = canvas.getBoundingClientRect();
  // Map against the content box: the pad border is not part of the drawing surface.
  const bx = canvas.clientLeft;
  const by = canvas.clientTop;
  const width = r.width - 2 * bx;
  const height = r.height - 2 * by;
  const pressure = e.pointerType !== "mouse" && e.pressure > 0 ? e.pressure : 0.5;
  return {
    x: ((e.clientX - r.left - bx) * PAD_WIDTH) / Math.max(1, width),
    y: ((e.clientY - r.top - by) * PAD_HEIGHT) / Math.max(1, height),
    w: 0.8 + pressure * 4.4,
  };
}

interface DrawPadProps {
  strokes: readonly Stroke[];
  onChange(next: readonly Stroke[]): void;
}

function DrawPad({ strokes, onChange }: DrawPadProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const active = useRef<{ pointerId: number; points: StrokePoint[] } | null>(null);
  const [inking, setInking] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    canvas.width = Math.round(PAD_WIDTH * dpr);
    canvas.height = Math.round(PAD_HEIGHT * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawStrokes(ctx, strokes);
  }, [strokes]);

  const onPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>): void => {
    if (active.current || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.preventDefault();
    const canvas = e.currentTarget;
    // Defekt D5: fokus uden at rulle, så et klik på feltet aldrig flytter visningen.
    canvas.focus({ preventScroll: true });
    canvas.setPointerCapture(e.pointerId);
    const point = toPoint(canvas, e.nativeEvent);
    active.current = { pointerId: e.pointerId, points: [point] };
    setInking(true);
    const ctx = canvas.getContext("2d");
    if (ctx) drawStroke(ctx, [point], 0);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>): void => {
    const stroke = active.current;
    if (!stroke || stroke.pointerId !== e.pointerId) return;
    const canvas = e.currentTarget;
    const native = e.nativeEvent;
    const batch = typeof native.getCoalescedEvents === "function" ? native.getCoalescedEvents() : [];
    const from = stroke.points.length;
    for (const ev of batch.length ? batch : [native]) stroke.points.push(toPoint(canvas, ev));
    const ctx = canvas.getContext("2d");
    if (ctx) drawStroke(ctx, stroke.points, from);
  };

  const finish = (e: ReactPointerEvent<HTMLCanvasElement>): void => {
    const stroke = active.current;
    if (!stroke || stroke.pointerId !== e.pointerId) return;
    active.current = null;
    setInking(false);
    onChange([...strokes, stroke.points]);
  };

  const showHint = !strokes.length && !inking;

  return (
    <>
      <div className="sig-pad-wrap">
        <canvas
          ref={canvasRef}
          className="sig-pad"
          width={PAD_WIDTH}
          height={PAD_HEIGHT}
          style={{ touchAction: "none" }}
          tabIndex={0}
          role="img"
          aria-label="Signature drawing area. Draw with a mouse, pen or finger."
          data-testid="sig-pad"
          onMouseDown={(e) => e.preventDefault()}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={finish}
          onPointerCancel={finish}
        />
        <span className="sig-pad-hint" data-testid="sig-pad-hint" aria-hidden="true" style={{ visibility: showHint ? "visible" : "hidden" }}>
          Sign here
        </span>
      </div>
      <div className="sig-row">
        <button type="button" className="sig-btn" data-testid="sig-undo" disabled={!strokes.length} onClick={() => onChange(strokes.slice(0, -1))}>
          Undo stroke
        </button>
        <button type="button" className="sig-btn" data-testid="sig-clear" disabled={!strokes.length} onClick={() => onChange([])}>
          Clear
        </button>
      </div>
    </>
  );
}

interface AdjustControlsProps {
  value: Adjust;
  onChange(next: Adjust): void;
  /** Vises altid (fast layout, defekt D5), men er slået fra uden kilde. */
  disabled?: boolean;
}

function AdjustControls({ value, onChange, disabled = false }: AdjustControlsProps) {
  const id = useId();
  return (
    <fieldset className="sig-controls" disabled={disabled}>
      <label className="sig-label" htmlFor={`${id}-threshold`}>
        Threshold ({value.threshold})
      </label>
      <input
        id={`${id}-threshold`}
        type="range"
        min={0}
        max={255}
        value={value.threshold}
        data-testid="sig-threshold"
        onChange={(e) => onChange({ ...value, threshold: Number(e.target.value) })}
      />
      <label className="sig-label" htmlFor={`${id}-contrast`}>
        Contrast ({value.contrast})
      </label>
      <input
        id={`${id}-contrast`}
        type="range"
        min={-100}
        max={100}
        value={value.contrast}
        data-testid="sig-contrast"
        onChange={(e) => onChange({ ...value, contrast: Number(e.target.value) })}
      />
      <div className="sig-row">
        <label className="sig-label">
          <input type="checkbox" checked={value.flip} data-testid="sig-flip" onChange={(e) => onChange({ ...value, flip: e.target.checked })} /> Flip horizontal
        </label>
        <button type="button" className="sig-btn" data-testid="sig-rotate" onClick={() => onChange({ ...value, rotate: NEXT_TURN[value.rotate] })}>
          Rotate 90°
        </button>
      </div>
    </fieldset>
  );
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/** Create a signature: draw, import a local image, photograph it, or reuse the saved one. */
export default function SignatureDialog({ onUse, onCancel, notify }: SignatureDialogProps) {
  const baseId = useId();
  const noteId = `${baseId}-note`;
  const [tab, setTab] = useState<Tab>("draw");
  const [saved, setSaved] = useState<SavedSignature | null>(null);
  const [strokes, setStrokes] = useState<readonly Stroke[]>([]);
  const [importSource, setImportSource] = useState<ImageData | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importAdjust, setImportAdjust] = useState<Adjust>(IMPORT_ADJUST);
  const [cameraSource, setCameraSource] = useState<ImageData | null>(null);
  const [cameraAdjust, setCameraAdjust] = useState<Adjust>(CAMERA_ADJUST);
  const [remember, setRemember] = useState(false);
  const [previews, setPreviews] = useState<PreviewMap>({});
  const importToken = useRef(0);

  useEffect(() => {
    let alive = true;
    getSavedSignature().then(
      (sig) => {
        if (alive) setSaved(sig);
      },
      () => undefined,
    );
    const tokens = importToken;
    return () => {
      alive = false;
      tokens.current++;
      stopAllCameraTracks();
    };
  }, []);

  const input = useMemo<PreviewInput | null>(() => {
    switch (tab) {
      case "draw":
        return strokes.length ? { kind: "strokes", strokes } : null;
      case "import":
        return importSource ? { kind: "image", image: importSource, options: { removeBackground: true, ...importAdjust } } : null;
      case "camera":
        return cameraSource ? { kind: "image", image: cameraSource, options: { removeBackground: true, ...cameraAdjust } } : null;
      case "saved":
        return null;
    }
  }, [tab, strokes, importSource, importAdjust, cameraSource, cameraAdjust]);

  useEffect(() => {
    if (!input) return;
    if (previews[tab]?.input === input) return;
    const target = tab;
    const timer = window.setTimeout(
      () => {
        let next: PreviewState;
        try {
          const result =
            input.kind === "strokes" ? processSignature(strokesToImageData(input.strokes), DRAW_OPTIONS) : processSignature(input.image, input.options);
          next = { input, result, error: result ? null : NO_INK };
        } catch (err) {
          next = { input, result: null, error: errorMessage(err, "The signature could not be processed.") };
        }
        setPreviews((prev) => ({ ...prev, [target]: next }));
      },
      input.kind === "strokes" ? 0 : PROCESS_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
    // previews læses kun som vagt; at tilføje den ville starte effekten igen efter hvert resultat.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, input]);

  /** Forget a tab's last preview once its source is gone, so it never reappears as stale. */
  const dropPreview = (t: Tab): void =>
    setPreviews((prev) => {
      if (!prev[t]) return prev;
      const next = { ...prev };
      delete next[t];
      return next;
    });

  const changeStrokes = (next: readonly Stroke[]): void => {
    setStrokes(next);
    if (!next.length) dropPreview("draw");
  };

  const savedResult: ProcessedSignature | null = saved ? { dataUrl: saved.dataUrl, width: saved.width, height: saved.height } : null;
  // May be stale while a newer preview is processed; only `current` may be used.
  const entry = tab === "saved" || !input ? null : (previews[tab] ?? null);
  const current = entry && entry.input === input ? entry : null;
  const processed: ProcessedSignature | null = tab === "saved" ? savedResult : (current?.result ?? null);
  const shownResult: ProcessedSignature | null = tab === "saved" ? savedResult : (entry?.result ?? null);
  const previewError = tab === "saved" ? null : (entry?.error ?? null);
  const tabs: readonly Tab[] = saved ? [...BASE_TABS, "saved"] : BASE_TABS;

  const switchTab = (next: Tab): void => {
    if (next === tab) return;
    stopAllCameraTracks();
    setTab(next);
  };

  const cancel = (): void => {
    importToken.current++;
    stopAllCameraTracks();
    onCancel();
  };

  const use = (): void => {
    if (!processed) return;
    stopAllCameraTracks();
    onUse({ ...processed, remember: tab !== "saved" && remember });
  };

  const forget = async (): Promise<void> => {
    try {
      await forgetSignature();
      setSaved(null);
      if (tab === "saved") setTab("draw");
      notify("Saved signature forgotten.", "info");
    } catch {
      notify("The saved signature could not be removed.", "error");
    }
  };

  const onFile = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const el = e.currentTarget;
    const file = el.files?.[0];
    el.value = "";
    if (!file) return;
    const token = ++importToken.current;
    setImportError(null);
    try {
      const image = await loadImageFile(file);
      if (token === importToken.current) setImportSource(image);
    } catch (err) {
      if (token !== importToken.current) return;
      setImportSource(null);
      dropPreview("import");
      setImportError(errorMessage(err, "The image could not be read."));
    }
  };

  const retakePhoto = (): void => {
    setCameraSource(null);
    dropPreview("camera");
  };

  const placeholder =
    tab === "draw" ? "Draw your signature above." : tab === "import" ? "Choose an image to see the preview." : "Capture a photo to see the preview.";

  const footer = (
    <div className="sig-actions">
      <button type="button" className="sig-btn" data-testid="sig-cancel" onClick={cancel}>
        Cancel
      </button>
      <button type="button" className="sig-btn sig-btn-primary" data-testid="sig-use" disabled={!processed} onClick={use}>
        Use signature
      </button>
    </div>
  );

  return (
    <Modal title="Add signature" onCancel={cancel} className="sig-dialog" describedBy={noteId} footer={footer}>
      <div className="sig-tabs" role="tablist" aria-label="Signature source">
        {tabs.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            id={`${baseId}-tab-${t}`}
            aria-selected={tab === t}
            aria-controls={`${baseId}-panel`}
            className="sig-tab"
            data-testid={`sig-tab-${t}`}
            onClick={() => switchTab(t)}
          >
            {TAB_LABELS[t]}
          </button>
        ))}
      </div>
      <div className="sig-tabpanel" role="tabpanel" id={`${baseId}-panel`} aria-labelledby={`${baseId}-tab-${tab}`}>
        {tab === "draw" && <DrawPad strokes={strokes} onChange={changeStrokes} />}
        {tab === "import" && (
          <>
            <label className="sig-file">
              <span>Choose a PNG or JPEG image</span>
              <input type="file" accept="image/png,image/jpeg" data-testid="sig-file" onChange={(e) => void onFile(e)} />
            </label>
            <p className="sig-muted">The image is read locally and never uploaded. The paper background is removed automatically.</p>
            <p className="sig-error sig-error-line" role="alert">
              {importError ?? "\u00a0"}
            </p>
            <AdjustControls value={importAdjust} onChange={setImportAdjust} disabled={!importSource} />
          </>
        )}
        {tab === "camera" && (
          <>
            <CameraCapture onCapture={(image) => setCameraSource(image)} onRetake={retakePhoto} />
            <AdjustControls value={cameraAdjust} onChange={setCameraAdjust} disabled={!cameraSource} />
          </>
        )}
        {tab === "saved" && saved && (
          <p className="sig-muted">Saved signature{saved.savedAt ? ` from ${new Date(saved.savedAt).toLocaleString()}` : ""}.</p>
        )}
      </div>
      <div className="sig-preview" data-testid="sig-preview" aria-live="polite">
        {shownResult ? (
          <img src={shownResult.dataUrl} alt="Signature preview" data-testid="sig-preview-img" />
        ) : previewError ? (
          <p className="sig-error">
            {previewError}
          </p>
        ) : (
          <span className="sig-muted">{placeholder}</span>
        )}
      </div>
      <label className="sig-remember">
        <input type="checkbox" data-testid="sig-remember" checked={remember} disabled={tab === "saved"} onChange={(e) => setRemember(e.target.checked)} /> Remember
        this signature
      </label>
      <p className="sig-note">Saved signature images are stored locally on this computer and are not encrypted.</p>
      <div className="sig-row">
        <button type="button" className="sig-btn sig-btn-danger" data-testid="sig-forget" onClick={() => void forget()}>
          Forget saved signature
        </button>
      </div>
      <p className="sig-note" id={noteId}>
        Visual signatures are not cryptographic digital certificates.
      </p>
    </Modal>
  );
}
