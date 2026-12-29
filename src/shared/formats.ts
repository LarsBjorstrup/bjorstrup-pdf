// Types shared by the main process and the UI for files opened through an optional format module.
import type { ModuleOption } from "../../modules/contract";

export interface ConvertedInfo {
  /** The original file. It is only read, never written. */
  sourcePath: string;
  sourceName: string;
  sourceSize: number;
  moduleName: string;
  optionsLabel: string;
  options: Array<ModuleOption & { value: string; note?: string }>;
  notice?: string;
}

export const isPdfPath = (p: string): boolean => /\.pdf$/i.test(p);

/** "Report.docx" -> "Report.pdf". */
export function pdfNameFor(name: string): string {
  const stem = name.replace(/\.[^.\\/]+$/, "") || "document";
  return `${stem}.pdf`;
}
