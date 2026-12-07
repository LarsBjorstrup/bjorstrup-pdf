import { useRef } from "react";
import { UI_FONT_IDS, UI_FONT_LABELS, UI_FONT_STACKS, UI_FONT_SIZE_IDS, UI_FONT_SIZE_LABELS, uiFontScale } from "../../lib/uiFont";
import type { UiFont, UiFontSize } from "../../shared/api";
import { Modal } from "../Modal";

interface FontDialogProps {
  value: UiFont;
  size: UiFontSize;
  onChange(font: UiFont): void;
  onChangeSize(size: UiFontSize): void;
  onClose(): void;
}

/** v1.05/v1.07: brugerfladens skrifttype og størrelse. Valget slår igennem med det samme og gemmes; dokumentvisningen påvirkes ikke. */
export function FontDialog({ value, size, onChange, onChangeSize, onClose }: FontDialogProps) {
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
              <span data-font-label={id} style={{ fontFamily: UI_FONT_STACKS[id], fontSize: `calc(15px * ${uiFontScale(id)} * var(--ui-font-size-scale))` }}>{UI_FONT_LABELS[id]}</span>
            </label>
          ))}
        </div>
        <div className="font-size-options" role="radiogroup" aria-label="Text size">
          <p className="font-size-legend">Text size</p>
          {UI_FONT_SIZE_IDS.map((id) => (
            <label key={id} className="font-option">
              <input type="radio" name="ui-font-size" value={id} checked={id === size} data-testid={`font-size-${id}`}
                onChange={() => onChangeSize(id)} />
              <span data-font-size-label={id}>{UI_FONT_SIZE_LABELS[id]}</span>
            </label>
          ))}
        </div>
      </div>
    </Modal>
  );
}
