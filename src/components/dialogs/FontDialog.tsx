import { useRef } from "react";
import { UI_FONT_IDS, UI_FONT_LABELS, UI_FONT_STACKS, UI_FONT_SIZES } from "../../lib/uiFont";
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
              <span data-font-label={id} style={{ fontFamily: UI_FONT_STACKS[id], fontSize: "1.1em" }}>{UI_FONT_LABELS[id]}</span>
            </label>
          ))}
        </div>
        <div className="font-size-options" role="radiogroup" aria-label="Text size">
          <p className="font-size-legend">Text size (px)</p>
          {/* v1.11: størrelsen vises som heltal i px; v1.12: 18 px er standard. Valget gemmes og huskes ved næste start. */}
          <div className="font-size-row">
            {UI_FONT_SIZES.map((px) => (
              <label key={px} className="font-size-chip">
                <input type="radio" name="ui-font-size" value={px} checked={px === size} data-testid={`font-size-${px}`}
                  onChange={() => onChangeSize(px)} />
                <span data-font-size-label={px}>{px} px</span>
              </label>
            ))}
          </div>
        </div>
      </div>
    </Modal>
  );
}
