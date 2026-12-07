import { useRef } from "react";
import { UI_FONT_IDS, UI_FONT_LABELS, UI_FONT_STACKS, uiFontScale } from "../../lib/uiFont";
import type { UiFont } from "../../shared/api";
import { Modal } from "../Modal";

interface FontDialogProps {
  value: UiFont;
  onChange(font: UiFont): void;
  onClose(): void;
}

/** v1.05: brugerfladens skrifttype. Valget slår igennem med det samme og gemmes; dokumentvisningen påvirkes ikke. */
export function FontDialog({ value, onChange, onClose }: FontDialogProps) {
  const checkedRef = useRef<HTMLInputElement>(null);
  return (
    <Modal
      title="Interface font"
      onCancel={onClose}
      initialFocus={checkedRef}
      describedBy="font-desc"
      className="font-dialog"
      footer={<button type="button" className="btn primary" data-testid="font-close" onClick={onClose}>Close</button>}
    >
      <div data-testid="font-dialog">
        <p id="font-desc" className="muted">Used for menus, buttons and dialogs. Documents are shown as before.</p>
        <div className="font-options" role="radiogroup" aria-label="Interface font">
          {UI_FONT_IDS.map((id) => (
            <label key={id} className="font-option">
              <input ref={id === value ? checkedRef : undefined} type="radio" name="ui-font" value={id} checked={id === value}
                onChange={() => onChange(id)} />
              <span data-font-label={id} style={{ fontFamily: UI_FONT_STACKS[id], fontSize: `calc(15px * ${uiFontScale(id)})` }}>{UI_FONT_LABELS[id]}</span>
            </label>
          ))}
        </div>
      </div>
    </Modal>
  );
}
