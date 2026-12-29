// Generic editor for the options a format module declares (e.g. text encoding). Loaded on demand.
import { useRef, useState } from "react";
import { Modal } from "../components/Modal";
import type { ConvertedInfo } from "../shared/formats";
import "./options.css";

interface Props {
  info: ConvertedInfo;
  onApply(options: Record<string, string>): void;
  onClose(): void;
}

export default function ConversionOptionsDialog({ info, onApply, onClose }: Props) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(info.options.map((o) => [o.id, o.value])));
  const first = useRef<HTMLSelectElement>(null);
  const changed = info.options.some((o) => values[o.id] !== o.value);
  return (
    <Modal title={info.optionsLabel} onCancel={onClose} initialFocus={first} describedBy="conv-desc"
      footer={<>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" disabled={!changed} onClick={() => onApply(values)}>Apply</button>
      </>}>
      <p id="conv-desc" className="muted">Changes how “{info.sourceName}” is shown. The original file is not changed.</p>
      <div className="conv-options">
        {info.options.map((o, i) => (
          <div key={o.id} className="conv-option">
            <label htmlFor={`conv-${o.id}`}>{o.label}</label>
            <select id={`conv-${o.id}`} ref={i === 0 ? first : undefined} value={values[o.id]} onChange={(e) => setValues({ ...values, [o.id]: e.target.value })}>
              {o.choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
            {o.note && <span className="muted conv-note">{o.note}</span>}
          </div>
        ))}
      </div>
    </Modal>
  );
}
