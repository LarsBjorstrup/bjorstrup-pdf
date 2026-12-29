import type { RecentEntry } from "../lib/db";
import { folderOf, formatBytes, formatDate } from "../lib/format";
import { LIBRARY_SPLIT } from "../lib/splitter";
import type { SplitState } from "../lib/splitter";
import { Icon, Logo } from "./Icon";
import { Splitter } from "./Splitter";
import type { CssVars } from "./Splitter";
import { PRODUCT_NAME } from "../shared/api";

interface LibraryProps {
  recent: RecentEntry[];
  isDesktop: boolean;
  onOpen(): void;
  onOpenRecent(entry: RecentEntry): void;
  onRemove(entry: RecentEntry): void;
  /** v1.05: dialogen "Interface font" (værktøjslinjen vises ikke på startsiden). */
  onFont(): void;
  /** v1.12: listens bredde (px, sidste åbne bredde) og om den vises. */
  listWidth: number;
  listOpen: boolean;
  listMax: number;
  onListChange(state: SplitState): void;
  onListCommit(state: SplitState): void;
}

/** Start screen: open / drop a PDF and reopen recent documents. */
export function Library({ recent, isDesktop, onOpen, onOpenRecent, onRemove, onFont, listWidth, listOpen, listMax, onListChange, onListCommit }: LibraryProps) {
  const style: CssVars = { "--list-w": `${listWidth}px` };
  return (
    <div className="library">
      <div className={`library-inner${listOpen ? "" : " list-collapsed"}`} style={style}>
        {/* L-341: seneste filer i venstre kolonne (over åbn-feltet i smalle vinduer). X fjerner kun fra listen. */}
        <aside className="library-recent" aria-labelledby="recent-heading">
          <div className="recent-head">
            <h2 id="recent-heading">Recent</h2>
            {recent.length > 0 && <span className="recent-count" aria-hidden="true">{recent.length}</span>}
          </div>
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
                      {/* v1.11: metadata i monospace med et lille filtype-mærke. */}
                      <span className="recent-meta recent-mono muted">
                        <span className="type-badge" aria-hidden="true">{/\.pdf$/i.test(entry.path) ? "PDF" : (entry.path.split(".").pop() ?? "").toUpperCase()}</span>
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
        {/* v1.12: trækbar skillelinje; helt til venstre skjules listen. Under 700 px står listen over (ingen træk). */}
        <Splitter className="for-library" label="Resize recent list" railTitle="Drag to show recent list" open={listOpen} width={listWidth}
          min={LIBRARY_SPLIT.min} max={listMax} onChange={onListChange} onCommit={onListCommit} />
        <section className="library-hero">
          {/* v1.11: rolig tom tilstand med mærket (ikonvariant D) og én tydelig handling. */}
          <Logo size={72} />
          <h1>{PRODUCT_NAME}</h1>
          <p className="muted library-tagline">Read, search, annotate and sign.</p>
          {/* v1.12: et tydeligt afgrænset slipfelt med én primær handling og tippet indeni. */}
          <div className="drop-area">
            <span className="drop-icon" aria-hidden="true"><Icon name="folder" size={24} /></span>
            <button type="button" className="drop-zone" onClick={onOpen} aria-label="Open a PDF file (Ctrl+O)">
              <span className="drop-title">Open PDF…</span>
            </button>
            <p className="muted drop-hint">or drop a file anywhere in this window · <kbd>Ctrl+O</kbd></p>
          </div>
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
