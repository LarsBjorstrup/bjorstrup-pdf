import { useEffect, useState } from "react";
import { forgetSignature } from "../../lib/db";
import type { Platform } from "../../platform";
import type { AppInfo, Edition, Settings, UninstallInfo, UpdateStatus } from "../../shared/api";
import { Logo } from "../Icon";
import { Modal } from "../Modal";
import { displayVersion } from "../../lib/version";

interface AboutDialogProps {
  platform: Platform;
  dirty?: boolean;
  onClose(): void;
  notify(text: string, kind?: "info" | "success" | "error"): void;
}

const EDITIONS: Record<Edition, { label: string; note: string }> = {
  installed: { label: "Installed", note: "Updates install without the setup wizard. Windows may still show security or elevation (UAC) prompts." },
  portable: { label: "Portable", note: "Portable copies cannot update themselves. Download a new copy to upgrade." },
  development: { label: "Development build", note: "Development builds do not update themselves." },
  browser: { label: "Browser", note: "The browser edition is updated when the page is reloaded." },
};

// v1.26 (D22, RED-107/108): kort oversigt. De fulde tekster står i THIRD-PARTY-NOTICES og hentes først ved behov.
const THIRD_PARTY: Array<[string, string]> = [
  ["PDFium", "BSD-3-Clause, Apache-2.0"],
  ["@embedpdf/pdfium", "MIT"],
  ["Components inside PDFium (FreeType, zlib, libjpeg-turbo, libpng, ICU and others)", "various"],
  ["PDF.js with its decoders, CMaps and fonts", "Apache-2.0 and others"],
  ["React", "MIT"],
  ["electron-updater and its dependencies", "MIT and others"],
  ["Electron and Chromium", "MIT and others"],
];

function ThirdPartySection({ desktop }: { desktop: boolean }) {
  const [notices, setNotices] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const toggle = (): void => {
    setOpen(!open);
    if (notices === null) {
      import("../../../THIRD-PARTY-NOTICES.md?raw").then((m) => setNotices(m.default), () => setNotices("The license texts could not be loaded."));
    }
  };
  return (
    <section className="about-section" aria-labelledby="third-party-heading" data-testid="about-third-party">
      <h3 id="third-party-heading">Third-party software</h3>
      <ul className="muted small about-licenses">
        {THIRD_PARTY.map(([name, license]) => <li key={name}>{name} – {license}</li>)}
      </ul>
      <p className="muted small">
        {desktop
          ? "Full license texts and copyright notices are in THIRD-PARTY-NOTICES.txt in the application folder. "
          : "Full license texts and copyright notices are in THIRD-PARTY-NOTICES, shown below. "}
        Portions of this software are copyright © The FreeType Project (www.freetype.org). All rights reserved.
        This software is based in part on the work of the Independent JPEG Group.
      </p>
      <button type="button" className="btn small" aria-expanded={open} onClick={toggle}>{open ? "Hide license texts" : "Show license texts"}</button>
      {open && <pre className="about-notices" tabIndex={0} aria-label="THIRD-PARTY-NOTICES" data-testid="about-notices">{notices ?? "Loading…"}</pre>}
    </section>
  );
}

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

export function AboutDialog({ platform, dirty = false, onClose, notify }: AboutDialogProps) {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [feed, setFeed] = useState("");
  const [feedError, setFeedError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uninstallInfo, setUninstallInfo] = useState<UninstallInfo | null>(null);
  const [uninstallOpen, setUninstallOpen] = useState(false);
  const [uninstalling, setUninstalling] = useState(false);
  const [uninstallNotice, setUninstallNotice] = useState<string | null>(null);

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

  const openUninstallDialog = async (): Promise<void> => {
    setUninstallNotice(null);
    try {
      const ui = await platform.getUninstallInfo();
      setUninstallInfo(ui);
    } catch {
      setUninstallInfo({ mode: "unavailable", uninstallerPath: null, executablePath: null });
    }
    setUninstallOpen(true);
  };

  const confirmUninstall = async (): Promise<void> => {
    setUninstalling(true);
    setUninstallNotice(null);
    try {
      const res = await platform.uninstallApp();
      if (res.ok) {
        notify("Afinstallationsprogrammet er startet.", "info");
        setUninstallOpen(false);
      } else {
        setUninstallNotice(res.message ?? "Afinstallation kunne ikke gennemføres.");
      }
    } catch (err) {
      setUninstallNotice(err instanceof Error ? err.message : "Afinstallationsprogrammet kunne ikke startes.");
    } finally {
      setUninstalling(false);
    }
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
          <div className="info-row"><dt>Interface text size</dt><dd data-testid="about-font-size">{document.documentElement.dataset.uiFontSize ?? "18"} px</dd></div>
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

      <ThirdPartySection desktop={platform.isDesktop} />

      {platform.isDesktop && (
        <section className="about-section" aria-labelledby="program-heading">
          <h3 id="program-heading">Program</h3>
          <p className="muted small">
            Fjern Bjorstrup-PDF fra denne computer. Hvis du kører den installerede udgave, startes Windows-afinstallationsprogrammet.
          </p>
          <button type="button" className="btn" onClick={() => void openUninstallDialog()}>
            Afinstaller Bjorstrup-PDF…
          </button>
        </section>
      )}

      {uninstallOpen && (
        <Modal
          title="Afinstaller Bjorstrup-PDF"
          onCancel={() => !uninstalling && setUninstallOpen(false)}
          footer={
            uninstallInfo?.mode === "installed" ? (
              <>
                <button type="button" className="btn" disabled={uninstalling} onClick={() => setUninstallOpen(false)}>
                  Annuller
                </button>
                <button type="button" className="btn primary" disabled={uninstalling} onClick={() => void confirmUninstall()}>
                  {uninstalling ? "Starter…" : "Afinstaller nu"}
                </button>
              </>
            ) : (
              <button type="button" className="btn primary" onClick={() => setUninstallOpen(false)}>
                Forstået
              </button>
            )
          }
        >
          {uninstallInfo?.mode === "installed" ? (
            <>
              <p>
                Er du sikker på, at du vil afinstallere <strong>Bjorstrup-PDF</strong>? Programmet lukkes, og Windows-afinstallationsprogrammet startes.
              </p>
              {dirty && (
                <p className="form-error" role="alert">
                  Advarsel: Du har ugemte ændringer i det åbne dokument. Gem dem først, hvis du vil beholde dem.
                </p>
              )}
              {uninstallNotice && (
                <p className="form-error" role="alert">
                  {uninstallNotice}
                </p>
              )}
            </>
          ) : (
            <>
              <p>
                Dette er <strong>portable-udgaven</strong> af Bjorstrup-PDF (ikke installeret i Windows). Du fjerner programmet ved at lukke det og slette <code>.exe</code>-filen.
              </p>
              {uninstallInfo?.executablePath && (
                <p className="muted small" data-testid="portable-uninstall-path">
                  Filsti: <code>{uninstallInfo.executablePath}</code>
                </p>
              )}
            </>
          )}
        </Modal>
      )}
    </Modal>
  );
}
