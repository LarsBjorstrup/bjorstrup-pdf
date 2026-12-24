/**
 * v1.22 (Opus v1.22 P3-1): tidspunktet, hvor den sidste dialog blev lukket. Et Esc-tryk lige efter (fx det andet tryk
 * i et dobbelttryk, eller gentagelse fra en holdt tast) må ikke kassere teksten i et tekstfelt, der netop har fået fokus.
 */
let lastModalClosedAt = -Infinity;
export const AFTER_MODAL_MS = 400;

export function noteModalClosed(): void {
  lastModalClosedAt = performance.now();
}

export function rightAfterModal(): boolean {
  return performance.now() - lastModalClosedAt < AFTER_MODAL_MS;
}
