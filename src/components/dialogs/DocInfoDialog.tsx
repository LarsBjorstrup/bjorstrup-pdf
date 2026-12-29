import { useEffect, useState } from "react";
import { formatBytes, formatDate, paperName } from "../../lib/format";
import type { DocumentInfo, ViewerController } from "../../viewer/ViewerController";
import { Modal } from "../Modal";

interface DocInfoDialogProps {
  controller: ViewerController;
  file: { name: string; path: string | null; size: number; converted?: { sourcePath: string; moduleName: string } };
  onClose(): void;
}

export function DocInfoDialog({ controller, file, onClose }: DocInfoDialogProps) {
  const [info, setInfo] = useState<DocumentInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    controller.getDocumentInfo().then(
      (i) => live && setInfo(i),
      () => live && setError("Document information could not be read."),
    );
    return () => {
      live = false;
    };
  }, [controller]);

  const size = (i: DocumentInfo): string => {
    const mm = (pt: number): number => Math.round((pt / 72) * 25.4);
    const paper = paperName(i.pageWidthPt, i.pageHeightPt);
    return `${Math.round(i.pageWidthPt)} × ${Math.round(i.pageHeightPt)} pt (${mm(i.pageWidthPt)} × ${mm(i.pageHeightPt)} mm)${paper ? ` · ${paper}` : ""}`;
  };
  const rows: Array<[string, string]> = [
    ["File name", file.name],
    ["Location", file.path ?? (file.converted ? "Not saved yet" : "Opened in the browser")],
    ["File size", formatBytes(file.size)],
  ];
  if (file.converted) rows.splice(2, 0, ["Converted from", `${file.converted.sourcePath} (${file.converted.moduleName})`]);
  if (info) {
    rows.push(
      ["Pages", String(info.pageCount)],
      ["PDF version", info.pdfVersion ?? "—"],
      ["Title", info.title ?? "—"],
      ["Author", info.author ?? "—"],
      ["Subject", info.subject ?? "—"],
      ["Created with", info.creator ?? "—"],
      ["PDF producer", info.producer ?? "—"],
      ["Created", formatDate(info.created)],
      ["Modified", formatDate(info.modified)],
      ["Password protected", info.encrypted ? "Yes" : "No"],
      [`Page size (page ${Math.max(1, controller.currentPageNumber)})`, size(info)],
    );
  }

  return (
    <Modal title="Document information" onCancel={onClose} className="wide"
      footer={<button type="button" className="btn primary" onClick={onClose}>Close</button>}>
      <dl className="info-grid">
        {rows.map(([k, v]) => (
          <div key={k} className="info-row">
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {!info && !error && <p className="muted">Reading document properties…</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </Modal>
  );
}
