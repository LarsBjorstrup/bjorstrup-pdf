import { useLayoutEffect, useRef, useState } from "react";
import type { ThemePreference, ToolName } from "../shared/api";
import { HIGHLIGHT_COLORS } from "../viewer/ViewerController";
import type { ToolParams } from "../viewer/ViewerController";
import { Icon, IconButton } from "./Icon";
import type { IconName } from "./Icon";
import { Popover } from "./Popover";
import { PenOptions } from "../pen/PenOptions";

export interface ToolbarActions {
  open(): void;
  save(): void;
  saveAs(): void;
  exportCopy(): void;
  print(): void;
  library(): void;
  toggleSidebar(): void;
  goToPage(page: number): void;
  previousPage(): void;
  nextPage(): void;
  zoomIn(): void;
  zoomOut(): void;
  setScale(value: string): void;
  rotate(): void;
  toggleSpread(): void;
  tool(name: ToolName): void;
  addImage(): void;
  replaceImage(): void;
  deleteSelection(): void;
  param<K extends keyof ToolParams>(key: K, value: ToolParams[K]): void;
  undo(): void;
  redo(): void;
  toggleSearch(): void;
  toggleNight(): void;
  cycleTheme(): void;
  toggleFullscreen(): void;
  info(): void;
  shortcuts(): void;
  about(): void;
  /** v1.05: dialogen "Interface font" (aktiv også uden åbent dokument). */
  font(): void;
  /** Options of the format module that opened this document, e.g. text encoding. */
  conversionOptions?(): void;
}

export interface ToolbarProps {
  enabled: boolean;
  page: number;
  pageCount: number;
  scale: number;
  preset: string | null;
  spread: boolean;
  sidebarOpen: boolean;
  searchOpen: boolean;
  tool: ToolName;
  params: ToolParams;
  canUndo: boolean;
  canRedo: boolean;
  dirty: boolean;
  night: boolean;
  theme: ThemePreference;
  fullscreen: boolean;
  printing: boolean;
  actions: ToolbarActions;
  /** v1.17: Rediger-tilstand (true) vs. Læs-tilstand (false). */
  editActive: boolean;
  /** v1.17: PDFium-overlay er midlertidigt sat på pause for Overstreg/Tegn/Underskrift. */
  editPaused: boolean;
  /** v1.27 (D17): kun annoteringer og underskrift; værktøjer til indholdet vises ikke. */
  annotOnly?: boolean;
  /** v1.17: "select" eller "addText" i PDFium-redigering. */
  editInsertMode: "select" | "addText";
  /** v1.17: et PDFium-billede er markeret (viser kontekstknappen Udskift billede). */
  imageSelected: boolean;
  conversionLabel?: string;
  /** v1.17: noget er markeret (objekt eller annotering) og kan slettes. */
  canDelete: boolean;
  onToggleEdit(): void;
}

const TEXT_COLORS = [
  { name: "Ink black", value: "#1F1D1A" },
  { name: "Forest", value: "#2D5A43" },
  { name: "Blue", value: "#234B6E" },
  { name: "Red", value: "#A8443A" },
  { name: "Orange", value: "#C07A2E" },
] as const;
const TEXT_SIZES = [8, 10, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48];
const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
const PRESET_LABELS: Record<string, string> = { "page-width": "Fit width", "page-fit": "Fit page", auto: "Automatic" };
const THEME_INFO: Record<ThemePreference, { icon: IconName; label: string; next: string }> = {
  light: { icon: "sun", label: "Light", next: "dark" },
  dark: { icon: "moon", label: "Dark", next: "system" },
  system: { icon: "contrast", label: "System", next: "light" },
};

function Swatches({ colors, value, onChange }: { colors: ReadonlyArray<{ name: string; value: string }>; value: string; onChange(v: string): void }) {
  return (
    <div className="swatches" role="group" aria-label="Color">
      {colors.map((c) => (
        <button key={c.value} type="button" className={`swatch${c.value.toLowerCase() === value.toLowerCase() ? " is-active" : ""}`}
          style={{ background: c.value }} aria-label={c.name} title={c.name} aria-pressed={c.value.toLowerCase() === value.toLowerCase()}
          onClick={() => onChange(c.value)} />
      ))}
    </div>
  );
}

function PageInput({ page, count, enabled, onGo }: { page: number; count: number; enabled: boolean; onGo(n: number): void }) {
  const [text, setText] = useState(String(page || ""));
  const [editing, setEditing] = useState(false);
  const commit = (): void => {
    const n = Number.parseInt(text, 10);
    if (Number.isFinite(n) && n >= 1 && n <= count) onGo(n);
    else setText(String(page));
    setEditing(false);
  };
  return (
    <div className="page-input">
      <input type="text" inputMode="numeric" aria-label="Page number" title="Page number" value={editing ? text : (page ? String(page) : "")} disabled={!enabled}
        onFocus={(e) => { setText(page ? String(page) : ""); setEditing(true); e.currentTarget.select(); }}
        onChange={(e) => setText(e.currentTarget.value.replace(/[^\d]/g, ""))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          else if (e.key === "Escape") { setText(String(page)); setEditing(false); e.currentTarget.blur(); }
        }} />
      <span className="page-count" aria-label={`of ${count} pages`}>/ {count || "–"}</span>
    </div>
  );
}

export function Toolbar(p: ToolbarProps) {
  const a = p.actions;
  const on = p.enabled;
  const pct = `${Math.round(p.scale * 100)}%`;
  const zoomValue = p.preset ?? (ZOOM_STEPS.includes(p.scale) ? String(p.scale) : "custom");
  const theme = THEME_INFO[p.theme];
  return (
    <div className="toolbar" role="toolbar" aria-label="Document toolbar">
      {/* v1.12: tre zoner – filer til venstre, side og zoom som én tonal «ø» i midten, visning til højre (samme rækkefølge i DOM). */}
      <div className="tb-zone tb-start">
        <div className="tb-group">
          <IconButton icon="library" label="Library" onClick={a.library} />
          <IconButton icon="folder" label="Open" shortcut="Ctrl+O" onClick={a.open} />
          <IconButton icon="save" label={p.dirty ? "Save (unsaved changes)" : "Save"} shortcut="Ctrl+S" disabled={!on} onClick={a.save}
            className={p.dirty ? "has-changes" : ""} />
          <IconButton icon="export" label="Save as…" shortcut="Ctrl+Shift+S" className="tb-secondary" disabled={!on} onClick={a.saveAs} />
          <IconButton icon="sidebar" label="Thumbnails" shortcut="Ctrl+B" active={p.sidebarOpen} disabled={!on} onClick={a.toggleSidebar} />
        </div>
      </div>
      <div className="tb-island">
        <div className="tb-group">
          <IconButton icon="chevronLeft" label="Previous page" shortcut="PageUp" className="tb-wide" disabled={!on || p.page <= 1} onClick={a.previousPage} />
          <PageInput page={p.page} count={p.pageCount} enabled={on} onGo={a.goToPage} />
          <IconButton icon="chevronRight" label="Next page" shortcut="PageDown" className="tb-wide" disabled={!on || p.page >= p.pageCount} onClick={a.nextPage} />
        </div>
        <span className="tb-divider" aria-hidden="true" />
        <div className="tb-group">
          <IconButton icon="minus" label="Zoom out" shortcut="Ctrl+-" disabled={!on} onClick={a.zoomOut} />
          <select className="zoom-select" aria-label="Zoom" title={`Zoom ${pct}`} value={zoomValue} disabled={!on}
            onChange={(e) => a.setScale(e.currentTarget.value)}>
            <option value="custom" hidden>{pct}</option>
            {Object.entries(PRESET_LABELS).map(([value, label]) => (
              <option key={value} value={value}>{p.preset === value ? `${label} · ${pct}` : label}</option>
            ))}
            {ZOOM_STEPS.map((s) => <option key={s} value={String(s)}>{Math.round(s * 100)}%</option>)}
          </select>
          <IconButton icon="plus" label="Zoom in" shortcut="Ctrl+=" disabled={!on} onClick={a.zoomIn} />
        </div>
      </div>
      <div className="tb-zone tb-end">
        <div className="tb-group tb-secondary">
          <IconButton icon="rotate" label="Rotate clockwise" shortcut="R" className="tb-secondary" disabled={!on} onClick={a.rotate} />
          <IconButton icon="spread" label="Two-page spread" active={p.spread} className="tb-secondary" disabled={!on} onClick={a.toggleSpread} />
        </div>
        <div className="tb-group">
          <div className="mode-switch" role="group" aria-label="Tilstand">
            <button type="button" className={`mode-btn${!p.editActive ? " is-active" : ""}`}
              aria-pressed={!p.editActive} aria-keyshortcuts="E" title="Læs (E)" disabled={!on}
              onClick={() => { if (p.editActive) p.onToggleEdit(); }}>
              Læs
            </button>
            <button type="button" className={`mode-btn${p.editActive ? " is-active" : ""}`}
              aria-pressed={p.editActive} aria-keyshortcuts="E" title="Rediger (E)" disabled={!on}
              onClick={() => { if (!p.editActive) p.onToggleEdit(); }}>
              Rediger
            </button>
          </div>
          <IconButton icon="search" label="Search" shortcut="Ctrl+F" active={p.searchOpen} disabled={!on} onClick={a.toggleSearch} />
        </div>
        <div className="tb-group tb-secondary">
          <IconButton icon="moon" label="Night reading" shortcut="N" active={p.night} onClick={a.toggleNight} />
          <IconButton icon={theme.icon} label={`Theme: ${theme.label} (switch to ${theme.next})`} onClick={a.cycleTheme} />
          <IconButton icon="expand" label={p.fullscreen ? "Exit fullscreen" : "Fullscreen"} shortcut="F11" active={p.fullscreen} onClick={a.toggleFullscreen} />
          <IconButton icon="print" label="Print" shortcut="Ctrl+P" disabled={!on || p.printing} onClick={a.print} />
        </div>
        <Popover label="More" icon="more" role="menu" align="right">
          {(close) => {
            const item = (label: string, icon: IconName, fn: () => void, opts: { shortcut?: string; disabled?: boolean; narrow?: boolean; narrower?: boolean } = {}) => (
              <button type="button" role="menuitem" className={`menu-item${opts.narrow ? " menu-narrow" : ""}${opts.narrower ? " menu-narrower" : ""}`} disabled={opts.disabled}
                onClick={() => { close(); fn(); }}>
                <Icon name={icon} size={16} />
                <span>{label}</span>
                {opts.shortcut && <kbd>{opts.shortcut}</kbd>}
              </button>
            );
            return (
              <>
                {item("Save as…", "save", a.saveAs, { shortcut: "Ctrl+Shift+S", disabled: !on })}
                {item("Export a copy…", "export", a.exportCopy, { shortcut: "Ctrl+E", disabled: !on })}
                {item("Print…", "print", a.print, { shortcut: "Ctrl+P", disabled: !on || p.printing, narrow: true })}
                {/* v1.11: forrige/næste side står i menuen, når knapperne er skjult i et meget smalt vindue. */}
                {item("Previous page", "chevronLeft", a.previousPage, { shortcut: "PageUp", disabled: !on || p.page <= 1, narrower: true })}
                {item("Next page", "chevronRight", a.nextPage, { shortcut: "PageDown", disabled: !on || p.page >= p.pageCount, narrower: true })}
                <div className="menu-sep menu-narrow" role="separator" />
                {item("Rotate clockwise", "rotate", a.rotate, { shortcut: "R", disabled: !on, narrow: true })}
                {item(p.spread ? "Single pages" : "Two-page spread", "spread", a.toggleSpread, { disabled: !on, narrow: true })}
                {item(p.night ? "Turn off night reading" : "Night reading", "moon", a.toggleNight, { shortcut: "N", narrow: true })}
                {item(`Theme: ${theme.label}`, theme.icon, a.cycleTheme, { narrow: true })}
                {item(p.fullscreen ? "Exit fullscreen" : "Fullscreen", "expand", a.toggleFullscreen, { shortcut: "F11", narrow: true })}
                <div className="menu-sep" role="separator" />
                {p.conversionLabel && a.conversionOptions && item(`${p.conversionLabel}…`, "file", a.conversionOptions, { disabled: !on })}
                {item("Font…", "text", a.font)}
                {item("Document information", "info", a.info, { disabled: !on })}
                {item("Keyboard shortcuts", "keyboard", a.shortcuts, { shortcut: "?" })}
                {item("About Bjorstrup-PDF", "file", a.about)}
              </>
            );
          }}
        </Popover>
      </div>
    </div>
  );
}

/**
 * v1.11: annoteringsværktøjer og fortryd/gentag i en kompakt, flydende pille nederst over dokumentet
 * (skillen «Redaktionelt og taktilt app-design», afsnit 3). App lægger den i dokumentfladen (.reading),
 * så den centreres over siderne og ikke dækker miniaturer eller søgepanel.
 */
export function ToolPill(p: ToolbarProps) {
  const a = p.actions;
  const on = p.enabled && p.editActive;
  // v1.12 (E-v1.11): pillens faktiske højde (også over flere rækker) udgives som --pill-h på <html>,
  // så beskeder, popovers og luften under sidste side aldrig regner med én række.
  const pillRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = pillRef.current;
    if (!el) return undefined;
    const rootEl = document.documentElement;
    let last = -1;
    const publish = (): void => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      if (h === last) return;
      last = h;
      rootEl.style.setProperty("--pill-h", `${h}px`);
    };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(el);
    return () => {
      observer.disconnect();
      rootEl.style.removeProperty("--pill-h");
    };
  }, []);

  const isSelect = p.annotOnly ? p.tool === "select" : !p.editPaused && p.editInsertMode === "select";
  // v1.25: «Vælg og flyt» – underskrifter og markeringer kan markeres og flyttes.
  const isMove = p.editPaused && p.tool === "move";
  const isAddText = p.annotOnly ? p.tool === "text" : !p.editPaused && p.editInsertMode === "addText";
  const isHighlight = p.editPaused && p.tool === "highlight";
  const isDraw = p.editPaused && p.tool === "draw";
  const isSign = p.tool === "signature";

  return (
    <div ref={pillRef} className="tool-pill" role="toolbar" aria-label="Redigeringsværktøjer">
      {isDraw && on && (
        <div className="pen-bar" role="group" aria-label="Pen">
          <PenOptions kind="draw" value={p.params.pen} onChange={(v) => a.param("pen", v)} />
        </div>
      )}
      <div className="tb-group tools" aria-label={p.annotOnly ? "Valg og tekst" : "Indholdsværktøjer"} role="group">
        <IconButton icon="cursor" label="Vælg" shortcut="V" active={isSelect} disabled={!on}
          onClick={() => a.tool("select")} />
        <div className="tool-split">
          <IconButton icon="text" label="Ny tekst" shortcut="T" active={isAddText} disabled={!on}
            onClick={() => a.tool(isAddText ? "select" : "text")} />
          <Popover label="Tekstindstillinger" disabled={!on}>
            {() => (
              <div className="tool-options">
                <span className="opt-label">Farve</span>
                <Swatches colors={TEXT_COLORS} value={p.params.textColor} onChange={(v) => a.param("textColor", v)} />
                <label className="opt-label" htmlFor="text-size">Størrelse</label>
                <select id="text-size" value={p.params.textSize} onChange={(e) => a.param("textSize", Number(e.currentTarget.value))}>
                  {TEXT_SIZES.map((s) => <option key={s} value={s}>{s} pt</option>)}
                </select>
              </div>
            )}
          </Popover>
        </div>
        {!p.annotOnly && <IconButton icon="image" label="Nyt billede" shortcut="I" disabled={!on} onClick={a.addImage} />}
      </div>
      <span className="pill-divider" aria-hidden="true" />
      <div className="tb-group tools" aria-label="Markeringer og underskrift" role="group">
        <IconButton icon="move" label="Vælg og flyt (underskrift og markeringer)" active={isMove} disabled={!on}
          onClick={() => a.tool(isMove ? "select" : "move")} />
        <div className="tool-split">
          <IconButton icon="highlight" label="Overstreg" shortcut="H" active={isHighlight} disabled={!on}
            onClick={() => a.tool(isHighlight ? "select" : "highlight")} />
          <Popover label="Overstregningsfarve" disabled={!on}>
            {() => (
              <div className="tool-options">
                <span className="opt-label">Overstregningsfarve</span>
                <Swatches colors={HIGHLIGHT_COLORS} value={p.params.highlightColor} onChange={(v) => a.param("highlightColor", v)} />
              </div>
            )}
          </Popover>
        </div>
        <div className="tool-split">
          <IconButton icon="pen" label="Tegn" shortcut="D" active={isDraw} disabled={!on}
            onClick={() => a.tool(isDraw ? "select" : "draw")} />
          {/* v1.23: mens Tegn er valgt, står pennevalget i .pen-bar; popoveren dubleres ikke. */}
          <Popover label="Tegneindstillinger" disabled={!on || isDraw}>
            {() => <PenOptions kind="draw" value={p.params.pen} onChange={(v) => a.param("pen", v)} />}
          </Popover>
        </div>
        <IconButton icon="sign" label="Underskrift" shortcut="G" active={isSign} disabled={!on}
          onClick={() => a.tool(isSign ? "select" : "signature")} />
      </div>
      <span className="pill-divider" aria-hidden="true" />
      <div className="tb-group">
        {p.imageSelected && (
          <IconButton icon="replaceImage" label="Udskift billede" disabled={!on} onClick={a.replaceImage} />
        )}
        <IconButton icon="trash" label="Slet" shortcut="Del" className="is-danger" disabled={!on || !p.canDelete}
          onClick={a.deleteSelection} />
      </div>
      <span className="pill-divider" aria-hidden="true" />
      <div className="tb-group">
        <IconButton icon="undo" label="Fortryd" shortcut="Ctrl+Z" disabled={!on || !p.canUndo} onClick={a.undo} />
        <IconButton icon="redo" label="Gentag" shortcut="Ctrl+Y" disabled={!on || !p.canRedo} onClick={a.redo} />
      </div>
    </div>
  );
}
