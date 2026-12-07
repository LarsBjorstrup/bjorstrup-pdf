import { useRef } from "react";
import { Modal } from "../Modal";

interface UnsavedDialogProps {
  name: string;
  reason: "close" | "update" | "action";
  busy: boolean;
  onSave(): void;
  onDiscard(): void;
  onCancel(): void;
}

const DETAIL: Record<UnsavedDialogProps["reason"], string> = {
  close: "Your annotations will be lost if you close without saving.",
  update: "Bjorstrup-PDF restarts to install the update. Unsaved annotations will be lost.",
  action: "Your annotations will be lost if you continue without saving.",
};

/** Ø6: Cancel er fremhævet og forvalgt (Enter/Esc = Cancel), som i overskrivningsspørgsmålet (Ø2). */
export function UnsavedDialog({ name, reason, busy, onSave, onDiscard, onCancel }: UnsavedDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  return (
    <Modal
      title={`Save changes to “${name}”?`}
      onCancel={busy ? () => undefined : onCancel}
      initialFocus={cancelRef}
      describedBy="unsaved-desc"
      footer={
        <>
          <button ref={cancelRef} type="button" className="btn primary" data-testid="unsaved-cancel" disabled={busy} onClick={onCancel}>Cancel</button>
          <button type="button" className="btn danger-text" data-testid="unsaved-discard" disabled={busy} onClick={onDiscard}>Don’t save</button>
          <button type="button" className="btn" data-testid="unsaved-save" disabled={busy} onClick={onSave}>
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <p id="unsaved-desc">{DETAIL[reason]}</p>
    </Modal>
  );
}
