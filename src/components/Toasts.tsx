import type { Toast } from "../hooks/useToasts";
import { Icon } from "./Icon";

interface ToastsProps {
  toasts: Toast[];
  onDismiss(id: number): void;
  printing: { done: number; total: number } | null;
  onCancelPrint(): void;
}

export function Toasts({ toasts, onDismiss, printing, onCancelPrint }: ToastsProps) {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {printing && (
        <div className="toast info">
          <span>{printing.done < printing.total ? `Preparing to print… ${printing.done} of ${printing.total}` : "Opening print dialog…"}</span>
          <button type="button" className="btn small" onClick={onCancelPrint}>Cancel</button>
        </div>
      )}
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`}>
          <span>{t.text}</span>
          <button type="button" className="icon-btn small" aria-label="Dismiss notification" onClick={() => onDismiss(t.id)}>
            <Icon name="close" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
