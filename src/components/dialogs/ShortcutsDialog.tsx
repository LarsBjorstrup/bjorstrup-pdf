import { Modal } from "../Modal";

const GROUPS: Array<[string, Array<[string, string]>]> = [
  ["File", [["Ctrl+O", "Open"], ["Ctrl+S", "Save"], ["Ctrl+Shift+S", "Save as"], ["Ctrl+E", "Export a copy"], ["Ctrl+P", "Print"]]],
  ["Navigate", [["PageDown / PageUp", "Next / previous page"], ["Home / End", "First / last page"], ["Ctrl+F", "Search"],
    ["F3 / Shift+F3", "Next / previous match"], ["Enter / Shift+Enter", "Next / previous match (in search)"], ["Ctrl+B", "Thumbnails"], ["Hold Space + drag", "Move the document (pan)"]]],
  ["View", [["Ctrl+= / Ctrl+-", "Zoom in / out"], ["Ctrl+Wheel", "Zoom"], ["Ctrl+0", "Fit width"], ["R", "Rotate"], ["N", "Night reading"], ["F11", "Fullscreen"]]],
  ["Annotate", [["V", "Select"], ["H", "Highlight"], ["D", "Draw"], ["T", "Text"], ["G", "Sign"], ["Ctrl+Z", "Undo"],
    ["Ctrl+Y / Ctrl+Shift+Z", "Redo"], ["Delete", "Delete selected annotation"]]],
  ["General", [["?", "Keyboard shortcuts"], ["Esc", "Close dialog, search or fullscreen"]]],
];

export function ShortcutsDialog({ onClose }: { onClose(): void }) {
  return (
    <Modal title="Keyboard shortcuts" onCancel={onClose} className="wide"
      footer={<button type="button" className="btn primary" onClick={onClose}>Done</button>}>
      <div className="shortcut-groups">
        {GROUPS.map(([group, rows]) => (
          <section key={group}>
            <h3>{group}</h3>
            <dl className="shortcut-list">
              {rows.map(([keys, action]) => (
                <div key={keys} className="shortcut-row">
                  <dt>{action}</dt>
                  <dd><kbd>{keys}</kbd></dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <p className="muted small">Shortcuts are paused while typing in a text field or when a dialog is open.</p>
    </Modal>
  );
}
