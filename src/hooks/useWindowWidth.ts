import { useEffect, useState } from "react";

/** v1.12: vinduets bredde (højst én opdatering pr. billede), så skillelinjerne holdes inden for vinduet. */
export function useWindowWidth(): number {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    let raf = 0;
    const update = (): void => {
      raf = 0;
      setWidth(window.innerWidth);
    };
    const onResize = (): void => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      cancelAnimationFrame(raf);
    };
  }, []);
  return width;
}
