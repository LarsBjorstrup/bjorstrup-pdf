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

export function UnsavedDialog({ name, reason, busy, onSave, onDiscard, onCancel }: UnsavedDialogProps) {
  const saveRef = useRef<HTMLButtonElement>(null);
  return (
    <Modal
      title={`Save changes to “${name}”?`}
      onCancel={busy ? () => undefined : onCancel}
      initialFocus={saveRef}
      describedBy="unsaved-desc"
      footer={
        <>
          <button type="button" className="btn" disabled={busy} onClick={onCancel}>Cancel</button>
          <button type="button" className="btn danger-text" disabled={busy} onClick={onDiscard}>Don’t save</button>
          <button ref={saveRef} type="button" className="btn primary" disabled={busy} onClick={onSave}>
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <p id="unsaved-desc">{DETAIL[reason]}</p>
    </Modal>
  );
}
