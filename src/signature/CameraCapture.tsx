import { useCallback, useEffect, useRef, useState } from "react";
import { imageToImageData } from "./process";

/** Every camera track Folio started and has not stopped (module-wide, used by cameraActive()). */
const liveTracks = new Set<MediaStreamTrack>();

export function liveCameraTrackCount(): number {
  let n = 0;
  for (const track of liveTracks) {
    if (track.readyState === "live") n++;
    else liveTracks.delete(track);
  }
  return n;
}

function stopStream(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    track.stop();
    liveTracks.delete(track);
  }
}

/** Safety net for document switches and flow teardown. */
export function stopAllCameraTracks(): void {
  for (const track of liveTracks) track.stop();
  liveTracks.clear();
}

export function cameraErrorMessage(err: unknown): string {
  const name = err instanceof DOMException || err instanceof Error ? err.name : "";
  switch (name) {
    case "NotFoundError":
    case "DevicesNotFoundError":
      return "No camera found. Connect a camera, or import a photo of your signature instead.";
    case "NotAllowedError":
    case "PermissionDeniedError":
    case "SecurityError":
      return "Camera permission denied. Allow camera access for Bjorstrup-PDF (Windows Settings › Privacy & security › Camera) and try again.";
    case "NotReadableError":
    case "TrackStartError":
      return "The camera is in use by another application or could not be started. Close the other app and try again.";
    case "OverconstrainedError":
    case "ConstraintNotSatisfiedError":
      return "The camera does not support the requested video settings.";
    case "AbortError":
      return "Starting the camera was interrupted. Try again.";
    default:
      return "The camera could not be started.";
  }
}

type Phase = "idle" | "starting" | "live" | "captured" | "error";

interface CameraCaptureProps {
  onCapture(image: ImageData): void;
  onRetake(): void;
}

/** Video-only capture. The stream is requested only after "Use camera" and stopped on capture/unmount. */
export default function CameraCapture({ onCapture, onRetake }: CameraCaptureProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const requestRef = useRef(0);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState<string | null>(null);

  const stop = useCallback(() => {
    requestRef.current++; // invalidates a pending getUserMedia
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) stopStream(stream);
    const video = videoRef.current;
    if (video) {
      video.pause();
      video.srcObject = null;
    }
  }, []);

  useEffect(() => stop, [stop]);

  const fail = useCallback((message: string) => {
    setError(message);
    setPhase("error");
  }, []);

  const start = useCallback(async () => {
    stop();
    const token = requestRef.current;
    setError(null);
    setPhase("starting");
    if (typeof navigator.mediaDevices?.getUserMedia !== "function") {
      fail("Camera capture is not available in this environment.");
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
    } catch (err) {
      if (token === requestRef.current) fail(cameraErrorMessage(err));
      return;
    }
    for (const track of stream.getTracks()) liveTracks.add(track);
    const video = videoRef.current;
    if (token !== requestRef.current || !video) {
      stopStream(stream);
      return;
    }
    streamRef.current = stream;
    stream.getVideoTracks()[0]?.addEventListener("ended", () => {
      if (streamRef.current !== stream) return;
      stop();
      fail("The camera was disconnected.");
    });
    video.srcObject = stream;
    try {
      await video.play();
    } catch {
      // A muted inline video normally plays; frames still arrive if play() was interrupted.
    }
    if (token === requestRef.current) setPhase("live");
  }, [stop, fail]);

  const capture = (): void => {
    const video = videoRef.current;
    if (!video || phase !== "live" || !video.videoWidth) return;
    let image: ImageData;
    try {
      image = imageToImageData(video, video.videoWidth, video.videoHeight);
    } catch {
      fail("The camera image could not be captured.");
      return;
    }
    stop();
    setPhase("captured");
    onCapture(image);
  };

  const retake = (): void => {
    onRetake();
    void start();
  };

  const cancelPreview = (): void => {
    stop();
    setPhase("idle");
  };

  return (
    <div className="sig-camera">
      <video ref={videoRef} className="sig-video" muted playsInline aria-label="Camera preview" hidden={phase !== "live"} />
      {(phase === "idle" || phase === "error") && (
        <>
          <p className="sig-muted">
            Hold your signature on white paper in front of the camera. Bjorstrup-PDF asks for video access only, and nothing leaves this computer.
          </p>
          {error && (
            <p className="sig-error" role="alert">
              {error}
            </p>
          )}
          <button type="button" className="sig-btn" data-testid="sig-use-camera" onClick={() => void start()}>
            {phase === "error" ? "Try again" : "Use camera"}
          </button>
        </>
      )}
      {phase === "starting" && <p className="sig-muted" role="status">Starting camera…</p>}
      {phase === "live" && (
        <div className="sig-row">
          <button type="button" className="sig-btn sig-btn-primary" data-testid="sig-capture" onClick={capture}>
            Capture
          </button>
          <button type="button" className="sig-btn" data-testid="sig-stop-camera" onClick={cancelPreview}>
            Stop camera
          </button>
        </div>
      )}
      {phase === "captured" && (
        <div className="sig-row">
          <p className="sig-muted">Captured. The camera is off. Adjust the threshold below, or retake.</p>
          <button type="button" className="sig-btn" data-testid="sig-retake" onClick={retake}>
            Retake
          </button>
        </div>
      )}
    </div>
  );
}
