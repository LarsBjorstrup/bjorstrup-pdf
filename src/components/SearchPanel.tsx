import { useEffect, useRef, useState } from "react";
import { isAbortError } from "../viewer/ViewerController";
import type { FindStatus, SearchResult, ViewerController } from "../viewer/ViewerController";
import { IconButton } from "./Icon";

interface SearchPanelProps {
  controller: ViewerController;
  docId: number;
  /** Changes when Ctrl+F is pressed again: refocus and select the query. */
  focusTick: number;
  onClose(): void;
  onInfo(query: string, results: number): void;
}

const MAX_RESULTS = 500;

/** Find bar + results list. Highlighting uses pdf.js; the list is built in yielding batches. */
export function SearchPanel({ controller, docId, focusTick, onClose, onInfo }: SearchPanelProps) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<FindStatus>(() => controller.getFindStatus());
  const [results, setResults] = useState<SearchResult[]>([]);
  const [scanning, setScanning] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => controller.events.on("findstate", setStatus), [controller]);
  useEffect(() => () => controller.clearFind(), [controller]);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusTick]);

  useEffect(() => {
    const q = query.trim();
    const ac = new AbortController();
    const findTimer = window.setTimeout(() => (q ? controller.find(q) : controller.clearFind()), 150);
    let listTimer = 0;
    if (!q) {
      listTimer = window.setTimeout(() => {
        setResults([]);
        setScanning(false);
      }, 0);
    } else {
      listTimer = window.setTimeout(() => {
        setScanning(true);
        controller.searchResults(q, ac.signal, (batch) => setResults(batch)).then(
          () => setScanning(false),
          (err: unknown) => {
            if (!isAbortError(err)) setScanning(false);
          },
        );
      }, 250);
    }
    return () => {
      window.clearTimeout(findTimer);
      window.clearTimeout(listTimer);
      ac.abort();
    };
  }, [query, controller, docId]);

  useEffect(() => onInfo(query, results.length), [onInfo, query, results.length]);

  const q = query.trim();
  const step = (previous: boolean): void => {
    if (!q) return;
    if (status.query !== q) controller.find(q, { previous });
    else if (previous) controller.findPrevious();
    else controller.findNext();
  };

  let summary = "";
  if (q) {
    if (status.phase === "notfound") summary = "No results";
    else if (status.phase === "pending" && status.total === 0) summary = "Searching…";
    else if (status.total > 0) summary = `${Math.max(status.current, 1)} of ${status.total}`;
  }
  const noResults = Boolean(q) && status.phase === "notfound" && !scanning && results.length === 0;

  return (
    <aside className="search-panel" role="search" aria-label="Search document">
      <div className="search-bar">
        <input
          ref={input}
          type="search"
          className="search-input"
          placeholder="Search in document"
          aria-label="Search in document"
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              step(e.shiftKey);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            }
          }}
        />
        <IconButton icon="chevronUp" label="Previous match" shortcut="Shift+F3" disabled={!q || status.total === 0} onClick={() => step(true)} />
        <IconButton icon="chevronDown" label="Next match" shortcut="F3" disabled={!q || status.total === 0} onClick={() => step(false)} />
        <IconButton icon="close" label="Close search" onClick={onClose} />
      </div>
      <div className="search-summary" aria-live="polite">
        <span className={noResults ? "no-results" : ""}>{summary}</span>
        {q && results.length > 0 && (
          <span className="muted">
            {results.length >= MAX_RESULTS ? `First ${MAX_RESULTS} results` : `${results.length} result${results.length === 1 ? "" : "s"}`}
            {scanning ? " · scanning…" : ""}
          </span>
        )}
      </div>
      {noResults && <p className="search-empty">No matches for “{q}”. Check the spelling or try fewer words.</p>}
      {results.length > 0 && (
        <ul className="search-results" aria-label="Search results">
          {results.map((r, i) => (
            <li key={`${r.pageNumber}-${i}`}>
              <button type="button" className="search-result" onClick={() => controller.goToPage(r.pageNumber)}>
                <span className="result-page">Page {r.pageNumber}</span>
                <span className="result-snippet">
                  {r.before}
                  <mark>{r.match}</mark>
                  {r.after}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}
