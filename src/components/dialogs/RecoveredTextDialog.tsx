import { useRef } from "react";
import { Modal } from "../Modal";

interface RecoveredTextDialogProps {
  text: string;
  onClose(): void;
}

/** v1.22 (Opus P3-5): tekst, der ikke kunne lægges ind og ikke kunne kopieres, vises i sin helhed, så den kan markeres og kopieres. */
export function RecoveredTextDialog({ text, onClose }: RecoveredTextDialogProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  return (
    <Modal
      title="Din tekst kunne ikke lægges ind"
      onCancel={onClose}
      initialFocus={ref}
      describedBy="recovered-desc"
      footer={
        <button type="button" className="btn primary" data-testid="recovered-close" onClick={onClose}>
          Luk
        </button>
      }
    >
      <p id="recovered-desc">Teksten kunne ikke kopieres til udklipsholderen. Markér den her og kopiér den med Ctrl+C.</p>
      <textarea
        ref={ref}
        readOnly
        value={text}
        data-testid="recovered-text"
        aria-label="Tekst, der ikke blev lagt ind"
        rows={8}
        style={{ width: "100%", boxSizing: "border-box", userSelect: "text" }}
        onFocus={(e) => e.currentTarget.select()}
      />
    </Modal>
  );
}
