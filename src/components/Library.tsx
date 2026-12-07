import type { RecentEntry } from "../lib/db";
import { folderOf, formatBytes, formatDate } from "../lib/format";
import { Icon, Logo } from "./Icon";
import { PRODUCT_NAME } from "../shared/api";

interface LibraryProps {
  recent: RecentEntry[];
  isDesktop: boolean;
  onOpen(): void;
  onOpenRecent(entry: RecentEntry): void;
  onRemove(entry: RecentEntry): void;
  /** v1.05: dialogen "Interface font" (værktøjslinjen vises ikke på startsiden). */
  onFont(): void;
}

/** Start screen: open / drop a PDF and reopen recent documents. */
export function Library({ recent, isDesktop, onOpen, onOpenRecent, onRemove, onFont }: LibraryProps) {
  return (
    <div className="library">
      <div className="library-inner">
        {/* L-341: seneste filer i venstre kolonne (over åbn-feltet i smalle vinduer). X fjerner kun fra listen. */}
        <aside className="library-recent" aria-labelledby="recent-heading">
          <h2 id="recent-heading">Recent</h2>
          {recent.length === 0 ? (
            <p className="muted empty-recent">Documents you open will appear here.</p>
          ) : (
            <ul className="recent-list">
              {recent.map((entry) => (
                <li key={entry.path} className="recent-item" data-testid="recent-item">
                  <button type="button" className="recent-open" data-testid="recent-open" onClick={() => onOpenRecent(entry)} title={entry.path}
                    aria-label={`Open ${entry.name}, page ${entry.page}`}>
                    <span className="recent-thumb">
                      {entry.thumbnail ? <img src={entry.thumbnail} alt="" draggable={false} /> : <Icon name="file" size={20} />}
                    </span>
                    <span className="recent-text">
                      <span className="recent-name">{entry.name}</span>
                      <span className="recent-meta muted">{folderOf(entry.path)}</span>
                      <span className="recent-meta muted">
                        {formatDate(entry.lastOpened)} · p. {entry.page}{entry.size ? ` · ${formatBytes(entry.size)}` : ""}
                      </span>
                    </span>
                  </button>
                  <button type="button" className="icon-btn small recent-remove" data-testid="recent-remove"
                    aria-label={`Remove ${entry.name} from recent`} title="Remove from list (the file is not deleted)"
                    onClick={() => onRemove(entry)}>
                    <Icon name="close" size={12} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>
        <section className="library-hero">
          <Logo size={36} />
          <h1>{PRODUCT_NAME}</h1>
          <p className="muted">Open a PDF to read, search, annotate and sign.</p>
          <button type="button" className="drop-zone" onClick={onOpen} aria-label="Open a PDF file (Ctrl+O)">
            <Icon name="folder" size={22} />
            <span className="drop-title">Open PDF…</span>
            <span className="muted">or drop a file anywhere in this window</span>
          </button>
          {!isDesktop && <p className="muted small">Files stay on this device; nothing is uploaded.</p>}
          <button type="button" className="btn small library-font" data-testid="library-font" onClick={onFont}>
            <Icon name="text" size={14} />
            <span>Interface font…</span>
          </button>
        </section>
      </div>
    </div>
  );
}
