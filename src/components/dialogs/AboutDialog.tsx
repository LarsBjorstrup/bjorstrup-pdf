import { useEffect, useState } from "react";
import { forgetSignature } from "../../lib/db";
import type { Platform } from "../../platform";
import type { AppInfo, Edition, Settings, UpdateStatus } from "../../shared/api";
import { Logo } from "../Icon";
import { Modal } from "../Modal";
import { displayVersion } from "../../lib/version";

interface AboutDialogProps {
  platform: Platform;
  onClose(): void;
  notify(text: string, kind?: "info" | "success" | "error"): void;
}

const EDITIONS: Record<Edition, { label: string; note: string }> = {
  installed: { label: "Installed", note: "Updates install without the setup wizard. Windows may still show security or elevation (UAC) prompts." },
  portable: { label: "Portable", note: "Portable copies cannot update themselves. Download a new copy to upgrade." },
  development: { label: "Development build", note: "Development builds do not update themselves." },
  browser: { label: "Browser", note: "The browser edition is updated when the page is reloaded." },
};

function statusText(s: UpdateStatus | null): string {
  if (!s) return "";
  switch (s.state) {
    case "disabled": return "Automatic updates are off. You can still check manually.";
    case "checking": return "Checking for updates…";
    case "available": return `Version ${s.version ?? ""} is available.`;
    case "not-available": return "Bjorstrup-PDF is up to date.";
    case "downloading": return `Downloading update… ${Math.round(s.progress ?? 0)}%`;
    case "downloaded": return `Version ${s.version ?? ""} is ready. It installs when you close Bjorstrup-PDF, or restart now.`;
    case "error": return `Update failed: ${s.message ?? "unknown error"}. Check the feed address and your connection, then try again.`;
    case "unsupported": return s.message ?? "Updates are not available for this copy.";
    default: return "";
  }
}

export function AboutDialog({ platform, onClose, notify }: AboutDialogProps) {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [feed, setFeed] = useState("");
  const [feedError, setFeedError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    Promise.all([platform.getAppInfo(), platform.getSettings(), platform.getUpdateStatus()]).then(
      ([i, s, u]) => {
        if (!live) return;
        setInfo(i);
        setSettings(s);
        setStatus(u);
        setFeed(s.updateFeedUrl ?? "");
      },
      () => live && setStatus({ state: "error", message: "Could not read application information" }),
    );
    const off = platform.onUpdateStatus(setStatus);
    return () => {
      live = false;
      off();
    };
  }, [platform]);

  const run = async (fn: () => Promise<UpdateStatus>): Promise<void> => {
    setBusy(true);
    try {
      setStatus(await fn());
    } catch (err) {
      setStatus({ state: "error", message: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const setAuto = async (enabled: boolean): Promise<void> => {
    try {
      setSettings(await platform.setSettings({ autoUpdate: enabled }));
      setStatus(await platform.getUpdateStatus());
    } catch {
      notify("Could not save the update preference.", "error");
    }
  };

  const saveFeed = async (): Promise<void> => {
    const value = feed.trim();
    if (value && !/^https:\/\/[^\s]+$/i.test(value)) {
      setFeedError("Enter an https:// address, or leave it empty.");
      return;
    }
    try {
      setSettings(await platform.setSettings({ updateFeedUrl: value || null }));
      setInfo(await platform.getAppInfo());
      setStatus(await platform.getUpdateStatus());
      setFeedError(null);
      notify(value ? "Update feed saved." : "Update feed removed.", "success");
    } catch {
      setFeedError("This address was rejected. Use an https:// address of a generic update feed.");
    }
  };

  const forget = async (): Promise<void> => {
    await forgetSignature();
    notify("Saved signature removed from this computer.", "success");
  };

  const edition = info ? EDITIONS[info.edition] : null;
  const canSelfUpdate = info?.edition === "installed";
  const state = status?.state;

  return (
    <Modal title="About Bjorstrup-PDF" onCancel={onClose} className="wide"
      footer={<button type="button" className="btn primary" onClick={onClose}>Close</button>}>
      <div className="about-head">
        <Logo size={56} />
        <div>
          <div className="about-name">Bjorstrup-PDF {info ? displayVersion(info.version) : ""}</div>
          <div className="muted">{edition ? `${edition.label} edition` : "Loading…"}{info?.electronVersion ? ` · Electron ${info.electronVersion}` : ""}</div>
        </div>
      </div>

      {info && (
        <dl className="info-grid">
          <div className="info-row"><dt>Edition</dt><dd>{edition?.label}</dd></div>
          {/* v1.11: brugerfladens tekststørrelse i px (samme tal som i «Font…»). */}
          <div className="info-row"><dt>Interface text size</dt><dd data-testid="about-font-size">{document.documentElement.dataset.uiFontSize ?? "20"} px</dd></div>
          <div className="info-row">
            <dt>Location</dt>
            <dd className="with-action">
              <span>{info.installDir ?? "—"}</span>
              {info.installDir && platform.isDesktop && (
                <button type="button" className="btn small" onClick={() => void platform.openInstallFolder().then((ok) => !ok && notify("The folder could not be opened.", "error"))}>
                  Open installation folder
                </button>
              )}
            </dd>
          </div>
        </dl>
      )}

      <section className="about-section" aria-labelledby="updates-heading">
        <h3 id="updates-heading">Updates</h3>
        {edition && <p className="muted small">{edition.note}</p>}
        {canSelfUpdate && settings && (
          <>
            <label className="toggle">
              <input type="checkbox" checked={settings.autoUpdate} onChange={(e) => void setAuto(e.currentTarget.checked)} />
              <span>Automatic updates</span>
            </label>
            <p className="muted small">
              When on, Bjorstrup-PDF checks in the background, downloads updates and installs them silently when you close it.
              When off, nothing is checked or downloaded unless you ask.
            </p>
            <label className="field">
              <span>Update feed (https)</span>
              <div className="field-row">
                <input type="url" placeholder="https://example.com/folio/" value={feed} onChange={(e) => setFeed(e.currentTarget.value)} />
                <button type="button" className="btn" onClick={() => void saveFeed()}>Save</button>
              </div>
            </label>
            {feedError && <p className="form-error" role="alert">{feedError}</p>}
            {!info?.updateFeedConfigured && <p className="muted small">No update feed is configured, so Bjorstrup-PDF cannot look for updates.</p>}
            <div className="update-actions">
              <button type="button" className="btn" disabled={busy || !info?.updateSupported || state === "checking" || state === "downloading"}
                onClick={() => void run(() => platform.checkForUpdates(true))}>
                Check for updates
              </button>
              {state === "available" && (
                <button type="button" className="btn primary" disabled={busy} onClick={() => void run(() => platform.downloadUpdate())}>Download</button>
              )}
              {state === "downloaded" && (
                <button type="button" className="btn primary" onClick={() => void platform.quitAndInstall()}>Restart and update</button>
              )}
            </div>
          </>
        )}
        {status && (
          <p className={`update-status${state === "error" ? " form-error" : ""}`} aria-live="polite">{statusText(status)}</p>
        )}
        {state === "downloading" && (
          <progress className="progress" max={100} value={Math.round(status?.progress ?? 0)} aria-label="Update download progress" />
        )}
      </section>

      <section className="about-section" aria-labelledby="privacy-heading">
        <h3 id="privacy-heading">Privacy</h3>
        <p className="muted small">
          Documents and signatures are processed on this computer only. Bjorstrup-PDF sends no usage data; update checks contact only the feed you configure.
        </p>
        <button type="button" className="btn" onClick={() => void forget()}>Forget saved signature</button>
      </section>
    </Modal>
  );
}
