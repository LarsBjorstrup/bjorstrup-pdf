import { useRef } from "react";
import { Modal } from "../Modal";

interface OverwriteDialogProps {
  name: string;
  onOverwrite(): void;
  onSaveAs(): void;
  onCancel(): void;
}

/** D7: Gem spørger, før en eksisterende fil overskrives. Cancel er forvalgt og fremhævet (primær, grøn stil; Lars v1.07); Esc/luk = Cancel. */
export function OverwriteDialog({ name, onOverwrite, onSaveAs, onCancel }: OverwriteDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <Modal
      title={`Overwrite “${name}”?`}
      onCancel={onCancel}
      initialFocus={cancelRef}
      describedBy="overwrite-desc"
      className="overwrite-dialog"
      footer={
        <>
          <button ref={cancelRef} type="button" className="btn primary" data-testid="overwrite-cancel" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn" data-testid="overwrite-save-as" onClick={onSaveAs}>Save as…</button>
          <button type="button" className="btn" data-testid="overwrite-confirm" onClick={onOverwrite}>Overwrite</button>
        </>
      }
    >
      <div data-testid="overwrite-dialog">
        <p id="overwrite-desc">The file on disk will be replaced with this version, including your annotations. Choose Save as… to keep the original.</p>
      </div>
    </Modal>
  );
}
