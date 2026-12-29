import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { saveSignature } from "../lib/db";
import type { PdfRect } from "../lib/signatureGeometry";
import { liveCameraTrackCount, stopAllCameraTracks } from "./CameraCapture";
import { loadDataUrl } from "./process";
import SignatureDialog from "./SignatureDialog";
import type { SignatureResult } from "./SignatureDialog";
import SignaturePlacement from "./SignaturePlacement";
import type { SignaturePlacementHandle } from "./SignaturePlacement";
import { signatureTestRegistry } from "./types";
import type { SignatureFlowProps, SignatureTestRegistry } from "./types";
import "./signature.css";

type Phase = "closed" | "create" | "place";
type NotifyKind = "info" | "error" | "success";

/** How long the test hook waits for the placement overlay to mount. */
const HANDLE_WAIT_MS = 3000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/** create (SignatureDialog) -> place (SignaturePlacement) -> closed. Only Approve changes the document. */
export default function SignatureFlow({ host, open, onClose }: SignatureFlowProps) {
  const [phase, setPhaseState] = useState<Phase>("closed");
  const [signature, setSignature] = useState<SignatureResult | null>(null);
  const [session, setSession] = useState(0);
  const [busy, setBusy] = useState(false);
  const phaseRef = useRef<Phase>("closed");
  const signatureRef = useRef<SignatureResult | null>(null);
  const busyRef = useRef(false);
  const genRef = useRef(0);
  /** Igangværende godkendelser (også forældede efter en ny placering). */
  const approvalsRef = useRef<Set<Promise<boolean>>>(new Set());
  const placementRef = useRef<SignaturePlacementHandle | null>(null);
  const hostRef = useRef(host);
  const onCloseRef = useRef(onClose);
  useLayoutEffect(() => {
    hostRef.current = host;
    onCloseRef.current = onClose;
  });

  const setPhase = useCallback((next: Phase) => {
    // v1.27: en tidligere markeret annotering slippes, når en ny underskrift påbegyndes.
    // Andet kald, fordi pdf.js' første kun afslutter en fritekst, der er ved at blive skrevet.
    if (next !== "closed") {
      hostRef.current.viewer.unselectEditors();
      hostRef.current.viewer.unselectEditors();
    }
    phaseRef.current = next;
    setPhaseState(next);
  }, []);

  const notify = useCallback((msg: string, kind?: NotifyKind) => hostRef.current.notify(msg, kind), []);

  /** Cancel/finish at any phase: stops the camera and discards the signature. */
  const placedRef = useRef(false);
  const close = useCallback(() => {
    const placed = placedRef.current;
    placedRef.current = false;
    genRef.current++;
    stopAllCameraTracks();
    busyRef.current = false;
    setBusy(false);
    signatureRef.current = null;
    setSignature(null);
    setPhase("closed");
    onCloseRef.current(placed);
  }, [setPhase]);

  const startPlacement = useCallback(
    (sig: SignatureResult) => {
      stopAllCameraTracks();
      genRef.current++;
      // En forældet godkendelse (anden genRef) nulstiller ikke selv busy; ellers forbliver den nye placering deaktiveret.
      busyRef.current = false;
      setBusy(false);
      signatureRef.current = sig;
      setSignature(sig);
      setSession((n) => n + 1);
      setPhase("place");
    },
    [setPhase],
  );

  const runApprove = useCallback(
    async (pageIndex: number, rect: PdfRect): Promise<boolean> => {
      const sig = signatureRef.current;
      if (!sig || busyRef.current || phaseRef.current !== "place") return false;
      const gen = genRef.current;
      busyRef.current = true;
      setBusy(true);
      const signaturesBefore = hostRef.current.signaturesOn?.(pageIndex) ?? 0;
      try {
        await hostRef.current.viewer.addStampFromDataUrl({ pageIndex, rect, dataUrl: sig.dataUrl, altText: "Signature", ...(sig.ink ? { ink: sig.ink } : {}) });
        if (hostRef.current.isTest) {
          const list = signatureTestRegistry.approvedSignatures ?? [];
          list.push({ pageIndex, rect: [...rect] });
          signatureTestRegistry.approvedSignatures = list;
        }
      } catch (err) {
        if (gen === genRef.current) {
          busyRef.current = false;
          setBusy(false);
        }
        const detail = err instanceof Error && err.message ? ` ${err.message}` : "";
        notify(`The signature could not be added.${detail}`, "error");
        return false;
      }
      // Saved for reuse only now that the user approved and the stamp exists.
      if (sig.remember) {
        try {
          await saveSignature({ dataUrl: sig.dataUrl, width: sig.width, height: sig.height, savedAt: Date.now(), ...(sig.ink ? { ink: sig.ink } : {}) });
        } catch {
          notify("The signature was added, but it could not be saved for reuse.", "error");
        }
      }
      if (gen === genRef.current) {
        placedRef.current = true;
        hostRef.current.onPlaced?.(pageIndex, signaturesBefore);
      }
      notify("Signature added", "success");
      if (gen === genRef.current) close();
      return true;
    },
    [close, notify],
  );

  const approve = useCallback(
    (pageIndex: number, rect: PdfRect): Promise<boolean> => {
      const job = runApprove(pageIndex, rect);
      const approvals = approvalsRef.current;
      approvals.add(job);
      const forget = (): void => {
        approvals.delete(job);
      };
      void job.then(forget, forget);
      return job;
    },
    [runApprove],
  );

  useEffect(() => {
    if (open && phaseRef.current === "closed") setPhase("create");
    else if (!open && phaseRef.current === "create") {
      stopAllCameraTracks();
      setPhase("closed");
    }
  }, [open, setPhase]);

  useEffect(
    () =>
      host.viewer.onDocumentChange(() => {
        stopAllCameraTracks();
        if (phaseRef.current !== "closed") close();
      }),
    [host.viewer, close],
  );

  useEffect(
    () => () => {
      genRef.current++;
      stopAllCameraTracks();
    },
    [],
  );

  useEffect(() => {
    if (!host.isTest) return;
    const api: Required<Omit<SignatureTestRegistry, "approvedSignatures">> = {
      startSignatureFromTestImage: async (dataUrl: string) => {
        // Som en bruger, der venter på «Adding…»: en igangværende godkendelse afsluttes før næste placering.
        while (approvalsRef.current.size > 0) await Promise.allSettled([...approvalsRef.current]);
        const image = await loadDataUrl(dataUrl);
        startPlacement({ dataUrl, width: image.width, height: image.height, remember: false });
      },
      approveSignature: async () => {
        const deadline = Date.now() + HANDLE_WAIT_MS;
        while (phaseRef.current === "place" && !placementRef.current && Date.now() < deadline) await delay(16);
        const handle = placementRef.current;
        return phaseRef.current === "place" && handle ? handle.approve() : false;
      },
      cancelSignature: () => close(),
      cameraActive: () => liveCameraTrackCount(),
    };
    Object.assign(signatureTestRegistry, api);
    return () => {
      if (signatureTestRegistry.startSignatureFromTestImage === api.startSignatureFromTestImage) delete signatureTestRegistry.startSignatureFromTestImage;
      if (signatureTestRegistry.approveSignature === api.approveSignature) delete signatureTestRegistry.approveSignature;
      if (signatureTestRegistry.cancelSignature === api.cancelSignature) delete signatureTestRegistry.cancelSignature;
      if (signatureTestRegistry.cameraActive === api.cameraActive) delete signatureTestRegistry.cameraActive;
    };
  }, [host.isTest, close, startPlacement]);

  return (
    <>
      {phase === "create" && <SignatureDialog onUse={startPlacement} onCancel={close} notify={notify} />}
      {phase === "place" && signature && (
        <SignaturePlacement
          key={session}
          ref={placementRef}
          host={host}
          image={signature}
          busy={busy}
          onApprove={approve}
          onCancel={close}
        />
      )}
    </>
  );
}
