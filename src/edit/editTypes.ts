// Delte typer mellem EditController og EditOverlay (bryder cirkulær afhængighed).

/** v1.21: udfaldet af én tekstrettelse. */
export type TextEditOutcome = "applied" | "rejected" | "unchanged";

export interface PageViewLike {
  div: HTMLDivElement;
  /** Live: follows pdf.js re-layout (zoom, rotation). */
  readonly viewport: {
    convertToPdfPoint(x: number, y: number): number[];
    convertToViewportPoint(x: number, y: number): number[];
    width: number;
    height: number;
  };
  /** false while pdf.js (re)draws the page; the geometry is valid regardless. */
  readonly rendered?: boolean;
}
