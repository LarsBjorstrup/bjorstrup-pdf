import { Logo } from "./Icon";
import { PRODUCT_NAME } from "../shared/api";

interface TitleBarProps {
  title: string | null;
  dirty: boolean;
}

/** Draggable custom title bar; native window controls are drawn by the Windows title bar overlay. */
export function TitleBar({ title, dirty }: TitleBarProps) {
  return (
    <header className="titlebar">
      <div className="titlebar-brand">
        <Logo size={22} />
        <span>{PRODUCT_NAME}</span>
      </div>
      {title && (
        <div className="titlebar-doc">
          <span className="titlebar-sep" aria-hidden="true" />
          <span className="titlebar-name" title={title}>{title}</span>
          {dirty && <span className="dirty-dot" role="img" aria-label="Unsaved changes" title="Unsaved changes" />}
          {/* v1.11: stille gemme-indikator ved siden af prikken (ingen popup). */}
          {dirty && <span className="save-state" aria-hidden="true">Unsaved</span>}
        </div>
      )}
    </header>
  );
}
