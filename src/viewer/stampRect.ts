// Ren omregning (ingen pdf.js-afhængighed), enhedstestet i tests/unit/stampRect.test.ts.
/**
 * Omregner den ønskede PDF-rect (brugerrum, inkl. CropBox-origo) til den form, som pdf.js'
 * StampEditor.deserialize forventer. Målt på pdf.js 6.5.438 (tests/smoke/dbg-stamp.mjs):
 * - deserialize lægger sidens origo (CropBox x0,y0) til én gang ekstra -> træk det fra;
 * - ved samlet rotation 90 bevares (x1,y1), og bredde/højde byttes om;
 * - ved 270 bevares (x2,y2), og bredde/højde byttes om; 0 og 180 er uændrede.
 * Resultatet verificeres i e2e-test k6 (rect i eksporten = godkendt placering).
 */
export function stampDeserializeRect(rect: readonly number[], rotation: number, origin: readonly [number, number] = [0, 0]): [number, number, number, number] {
  const [ox, oy] = origin;
  const [x1, y1, x2, y2] = [rect[0] - ox, rect[1] - oy, rect[2] - ox, rect[3] - oy];
  const w = x2 - x1, h = y2 - y1;
  switch (((rotation % 360) + 360) % 360) {
    case 90: return [x1, y1, x1 + h, y1 + w];
    case 270: return [x2 - h, y2 - w, x2, y2];
    default: return [x1, y1, x2, y2];
  }
}

