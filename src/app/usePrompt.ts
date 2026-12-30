import { useCallback, useRef, useState } from "react";

/** Generisk ask/answer-hook til modale bekræftelsesdialoger med ét ventende svar ad gangen. */
export function usePrompt<Req, Res>(fallback: Res) {
  const [request, setRequest] = useState<Req | null>(null);
  const resolver = useRef<((res: Res) => void) | null>(null);

  const ask = useCallback((req: Req): Promise<Res> =>
    new Promise((resolve) => {
      resolver.current?.(fallback);
      resolver.current = resolve;
      setRequest(req);
    }), [fallback]);

  const answer = useCallback((res: Res): void => {
    const resolve = resolver.current;
    resolver.current = null;
    setRequest(null);
    resolve?.(res);
  }, []);

  return { request, ask, answer };
}
