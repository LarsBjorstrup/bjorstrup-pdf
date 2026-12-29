import { useRef } from "react";
import { Modal } from "../Modal";

interface SaveCopyDialogProps {
  name: string;
  lines: string[];
  onContinue(): void;
  onCancel(): void;
}

/** v1.27 (D17): viser, hvad der gælder for den nye fil, før en beskyttet eller signeret PDF gemmes. */
export function SaveCopyDialog({ name, lines, onContinue, onCancel }: SaveCopyDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <Modal
      title="Save as a new file"
      onCancel={onCancel}
      initialFocus={cancelRef}
      describedBy="save-copy-desc"
      className="overwrite-dialog"
      footer={
        <>
          <button ref={cancelRef} type="button" className="btn primary" data-testid="save-copy-cancel" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn" data-testid="save-copy-confirm" onClick={onContinue}>Save new file…</button>
        </>
      }
    >
      <div id="save-copy-desc" data-testid="save-copy-dialog">
        <p>Your changes will be saved in a new file. “{name}” stays unchanged.</p>
        <ul className="save-copy-list">
          {lines.map((line) => <li key={line}>{line}</li>)}
        </ul>
      </div>
    </Modal>
  );
}
