// Rene hjælpefunktioner til hit-test af annoteringer og pennestreg-masker (D12).

export type PdfRect = [number, number, number, number];

export interface InkMaskLike {
  width: number;
  height: number;
  ink: Uint8Array;
  vp: { transform: readonly number[]; scale: number };
}

export function inRect(r: PdfRect, x: number, y: number, slack: number): boolean {
  return x >= r[0] - slack && x <= r[2] + slack && y >= r[1] - slack && y <= r[3] + slack;
}

export function sameRect(a: PdfRect, b: PdfRect, eps = 0.01): boolean {
  return (
    Math.abs(a[0] - b[0]) < eps
    && Math.abs(a[1] - b[1]) < eps
    && Math.abs(a[2] - b[2]) < eps
    && Math.abs(a[3] - b[3]) < eps
  );
}

/** Tjekker om der findes blækpixels tæt på (x, y) i PDF-brugerrum med afgrænsede løkker. */
export function inkNear(
  mask: InkMaskLike,
  x: number,
  y: number,
  slackPt: number,
  applyT: (m: readonly number[], x: number, y: number) => [number, number],
): boolean {
  const [mx, my] = applyT(mask.vp.transform, x, y);
  const rad = Math.max(2, Math.ceil((slackPt + 2) * (mask.vp.scale || 1)));
  const cx = Math.round(mx);
  const cy = Math.round(my);
  const y0 = Math.max(0, cy - rad);
  const y1 = Math.min(mask.height - 1, cy + rad);
  const x0 = Math.max(0, cx - rad);
  const x1 = Math.min(mask.width - 1, cx + rad);
  const { ink, width } = mask;
  for (let yy = y0; yy <= y1; yy++) {
    const row = yy * width;
    for (let xx = x0; xx <= x1; xx++) {
      if (ink[row + xx]) return true;
    }
  }
  return false;
}
