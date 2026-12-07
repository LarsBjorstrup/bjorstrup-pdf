import { useRef } from "react";
import { Modal } from "../Modal";

interface MissingFileDialogProps {
  name: string;
  onRemove(): void;
  onKeep(): void;
}

/** L-341: en fil fra listen over seneste filer findes ikke længere. Keep er forvalgt; Esc/luk = Keep. Filen selv røres aldrig. */
export function MissingFileDialog({ name, onRemove, onKeep }: MissingFileDialogProps) {
  const keepRef = useRef<HTMLButtonElement>(null);
  return (
    <Modal
      title="File not found"
      onCancel={onKeep}
      initialFocus={keepRef}
      describedBy="missing-desc"
      className="missing-dialog"
      footer={
        <>
          <button type="button" className="btn" data-testid="missing-remove" onClick={onRemove}>Remove from list</button>
          <button ref={keepRef} type="button" className="btn primary" data-testid="missing-keep" onClick={onKeep}>Keep</button>
        </>
      }
    >
      <div data-testid="missing-dialog">
        <p id="missing-desc">“{name}” could not be found. It may have been moved, renamed or deleted.</p>
        <p className="muted small">Removing it from the list does not change any files.</p>
      </div>
    </Modal>
  );
}
