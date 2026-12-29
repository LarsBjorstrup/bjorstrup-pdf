import { useCallback, useEffect, useRef, useState } from "react";

export type ToastKind = "info" | "success" | "error";
export interface Toast {
  id: number;
  text: string;
  kind: ToastKind;
}

const MAX_VISIBLE = 4;

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const timers = useRef(new Map<number, number>());
  const seq = useRef(0);
  const lastToast = useRef<string | null>(null);

  const dismiss = useCallback((id: number) => {
    window.clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setToasts((list) => list.filter((t) => t.id !== id));
  }, []);

  const notify = useCallback(
    (text: string, kind: ToastKind = "info", durationMs?: number) => {
      const id = ++seq.current;
      lastToast.current = text;
      setToasts((list) => [...list.slice(-(MAX_VISIBLE - 1)), { id, text, kind }]);
      timers.current.set(id, window.setTimeout(() => dismiss(id), durationMs ?? (kind === "error" ? 7000 : 3500)));
    },
    [dismiss],
  );

  useEffect(() => {
    const map = timers.current;
    return () => {
      map.forEach((t) => window.clearTimeout(t));
      map.clear();
    };
  }, []);

  return { toasts, notify, dismiss, lastToast };
}
