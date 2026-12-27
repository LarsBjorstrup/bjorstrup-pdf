import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { Modal } from "../components/Modal";
import { forgetSignature, getSavedSignature } from "../lib/db";
import type { SavedSignature } from "../lib/db";
import CameraCapture, { stopAllCameraTracks } from "./CameraCapture";
import { DrawPad, padOutline, PAD_EXPORT_SCALE, PAD_HEIGHT, PAD_WIDTH, type Stroke } from "./DrawPad";
import { PenOptions } from "../pen/PenOptions";
import { isPenInk, makeInk, renderInkCanvas } from "../pen/penInk";
import { loadPen, normalizePen, savePen, type PenSettings } from "../pen/penSettings";
import { transformOutline } from "../pen/strokeGeometry";
import { InkImage } from "./InkImage";
import { imageLikeToDataUrl, loadImageFile, processSignature } from "./process";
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

interface Adjust {
  threshold: number;
  contrast: number;
  flip: boolean;
  rotate: QuarterTurn;
}

type PreviewInput =
  | { kind: "strokes"; strokes: readonly Stroke[]; pen: PenSettings }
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
const PROCESS_DELAY_MS = 120;
const NEXT_TURN: Readonly<Record<QuarterTurn, QuarterTurn>> = { 0: 90, 90: 180, 180: 270, 270: 0 };
const IMPORT_ADJUST: Adjust = { threshold: 170, contrast: 0, flip: false, rotate: 0 };
/** Flip defaults on to correct the mirroring of user-facing cameras. */
const CAMERA_ADJUST: Adjust = { threshold: 150, contrast: 30, flip: true, rotate: 0 };
/** Tegnede underskrifter beskæres som processSignature: alfa over 8, 4 px luft. */
const DRAW_TRIM_ALPHA = 8;
const DRAW_TRIM_PADDING = 4;
const NO_INK = "No ink was found. Adjust the threshold or contrast, or try another image.";

/**
 * Tegnet underskrift: billedet plus penne-data, så den gemmes skarpt (vektor eller hårde pixels).
 * Beskæringen beregnes her og bruges både til billedet og til vektorens forskydning, så de to dækker
 * hinanden præcist (review P3-2). Før kom forskydningen fra autoTrim's box, som kunne afvige fra udsnittet.
 */
function drawnSignature(strokes: readonly Stroke[], pen: PenSettings): ProcessedSignature | null {
  const width = PAD_WIDTH * PAD_EXPORT_SCALE;
  const height = PAD_HEIGHT * PAD_EXPORT_SCALE;
  const outline = padOutline(strokes, pen);
  const ctx = renderInkCanvas(outline, width, height, pen.color, pen.antialias).getContext("2d");
  if (!ctx) throw new Error("Canvas is unavailable.");
  const { data } = ctx.getImageData(0, 0, width, height);
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0, i = y * width * 4 + 3; x < width; x++, i += 4) {
      if ((data[i] ?? 0) <= DRAW_TRIM_ALPHA) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;
  const bx = Math.max(0, minX - DRAW_TRIM_PADDING);
  const by = Math.max(0, minY - DRAW_TRIM_PADDING);
  const box = {
    x: bx,
    y: by,
    width: Math.min(width, maxX + 1 + DRAW_TRIM_PADDING) - bx,
    height: Math.min(height, maxY + 1 + DRAW_TRIM_PADDING) - by,
  };
  const image = ctx.getImageData(box.x, box.y, box.width, box.height);
  const ink = makeInk(transformOutline(outline, 1, -box.x, -box.y), box.width, box.height, pen.color, pen.antialias);
  return { dataUrl: imageLikeToDataUrl(image), width: box.width, height: box.height, box, ink };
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
  const [pen, setPen] = useState<PenSettings>(() => loadPen("sign"));
  const changePen = (next: PenSettings): void => {
    const valid = normalizePen(next, "sign");
    setPen(valid);
    savePen("sign", valid);
  };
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
        return strokes.length ? { kind: "strokes", strokes, pen } : null;
      case "import":
        return importSource ? { kind: "image", image: importSource, options: { removeBackground: true, ...importAdjust } } : null;
      case "camera":
        return cameraSource ? { kind: "image", image: cameraSource, options: { removeBackground: true, ...cameraAdjust } } : null;
      case "saved":
        return null;
    }
  }, [tab, strokes, pen, importSource, importAdjust, cameraSource, cameraAdjust]);

  useEffect(() => {
    if (!input) return;
    if (previews[tab]?.input === input) return;
    const target = tab;
    const timer = window.setTimeout(
      () => {
        let next: PreviewState;
        try {
          const result =
            input.kind === "strokes" ? drawnSignature(input.strokes, input.pen) : processSignature(input.image, input.options);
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
    strokesRef.current = next;
    setStrokes(next);
    // v1.25: en ny streg (eller «Clear») gør de fortrudte streger forældede.
    redoStrokes.current = [];
    setRedoCount(0);
    if (!next.length) dropPreview("draw");
  };

  // v1.25: fortryd/gentag én streg ad gangen i skrivefeltet (Ctrl+Z, Ctrl+Y, Ctrl+Shift+Z og knapperne).
  const redoStrokes = useRef<readonly Stroke[]>([]);
  const padRef = useRef<HTMLDivElement>(null);
  const [redoCount, setRedoCount] = useState(0);
  const strokesRef = useRef(strokes);
  const undoStroke = (): void => {
    const cur = strokesRef.current;
    if (!cur.length) return;
    const last = cur[cur.length - 1]!;
    redoStrokes.current = [...redoStrokes.current, last];
    setRedoCount(redoStrokes.current.length);
    const next = cur.slice(0, -1);
    strokesRef.current = next;
    setStrokes(next);
    if (!next.length) dropPreview("draw");
  };
  const redoStroke = (): void => {
    const redo = redoStrokes.current;
    if (!redo.length) return;
    const last = redo[redo.length - 1]!;
    redoStrokes.current = redo.slice(0, -1);
    setRedoCount(redoStrokes.current.length);
    const next = [...strokesRef.current, last];
    strokesRef.current = next;
    setStrokes(next);
  };
  const undoRef = useRef(undoStroke);
  const redoRef = useRef(redoStroke);
  useLayoutEffect(() => {
    undoRef.current = undoStroke;
    redoRef.current = redoStroke;
    strokesRef.current = strokes;
  });
  useEffect(() => {
    // Capture-fase på window: tasten stoppes, før pdf.js eller dokumentets genveje kan se den,
    // så Ctrl+Z i underskriftsdialogen aldrig fortryder noget i PDF-dokumentet bagved.
    const onKey = (e: KeyboardEvent): void => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      const t = e.target;
      if (t instanceof HTMLElement && (t.isContentEditable || t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && t.type !== "range" && t.type !== "checkbox" && t.type !== "color"))) {
        // Tekstfelter beholder deres egen fortryd; dokumentet bag dialogen må stadig ikke få tasten.
        e.stopImmediatePropagation();
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!padRef.current) return;
      if (key === "y" || e.shiftKey) redoRef.current();
      else undoRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const savedResult: ProcessedSignature | null = saved
    ? { dataUrl: saved.dataUrl, width: saved.width, height: saved.height, ...(isPenInk(saved.ink) ? { ink: saved.ink } : {}) }
    : null;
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
    <Modal title="Add signature" onCancel={cancel} className="sig-dialog" describedBy={noteId} footer={footer} passUndoKeysFromBody onBodyUndoKey={(e) => {
        if (!padRef.current) return;
        const key = e.key.toLowerCase();
        if (key === "y" || e.shiftKey) redoRef.current();
        else undoRef.current();
      }}>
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
        {tab === "draw" && (
          <div ref={padRef} className="sig-draw-tab">
            <PenOptions kind="sign" value={pen} onChange={changePen} />
            <DrawPad pen={pen} strokes={strokes} onChange={changeStrokes} onUndo={undoStroke} onRedo={redoStroke} canRedo={redoCount > 0} />
          </div>
        )}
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
          <InkImage src={shownResult.dataUrl} alt="Signature preview" testId="sig-preview-img" hard={shownResult.ink?.aa === false} fit="contain" />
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
