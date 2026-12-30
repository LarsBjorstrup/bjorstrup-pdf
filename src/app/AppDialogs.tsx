import { Component, lazy, Suspense, type ReactNode } from "react";
import { MissingFileDialog } from "../components/dialogs/MissingFileDialog";
import { OverwriteDialog } from "../components/dialogs/OverwriteDialog";
import { PasswordDialog } from "../components/dialogs/PasswordDialog";
import { RecoveredTextDialog } from "../components/dialogs/RecoveredTextDialog";
import { SaveCopyDialog } from "../components/dialogs/SaveCopyDialog";
import { UnsavedDialog } from "../components/dialogs/UnsavedDialog";
import { Toasts } from "../components/Toasts";
import type { Toast } from "../hooks/useToasts";
import type { RecentEntry } from "../lib/db";
import type { Platform } from "../platform";
import type { UiFont, UiFontSize } from "../shared/api";
import type { SignatureHost } from "../signature/types";
import type { ViewerController } from "../viewer/ViewerController";
import type { DialogName, FileMeta, OverwriteChoice, PasswordPrompt, Pending } from "./appModel";

const AboutDialog = lazy(() => import("../components/dialogs/AboutDialog").then((m) => ({ default: m.AboutDialog })));
const DocInfoDialog = lazy(() => import("../components/dialogs/DocInfoDialog").then((m) => ({ default: m.DocInfoDialog })));
const FontDialog = lazy(() => import("../components/dialogs/FontDialog").then((m) => ({ default: m.FontDialog })));
const ShortcutsDialog = lazy(() => import("../components/dialogs/ShortcutsDialog").then((m) => ({ default: m.ShortcutsDialog })));
const SignatureFlow = lazy(() => import("../signature/SignatureFlow"));
const ConversionOptionsDialog = lazy(() => import("../conversion/ConversionOptionsDialog"));

interface LazyDialogProps {
  onError: () => void;
  children: ReactNode;
}

class LazyDialogBoundary extends Component<LazyDialogProps, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch() {
    this.props.onError();
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

function LazyDialog({ onError, children }: LazyDialogProps) {
  return (
    <LazyDialogBoundary onError={onError}>
      <Suspense fallback={null}>{children}</Suspense>
    </LazyDialogBoundary>
  );
}

interface AppDialogsProps {
  platform: Platform;
  controller: ViewerController | null;
  file: FileMeta | null;
  docOpen: boolean;
  dialog: DialogName;
  onCloseDialog: () => void;
  onApplyConversion: (options: Record<string, string>) => void;
  notify: (message: string, kind: "info" | "success" | "error") => void;
  toasts: Toast[];
  onDismissToast: (id: number) => void;
  printing: { done: number; total: number } | null;
  onCancelPrint: () => void;
  passwordPrompt: PasswordPrompt | null;
  onAnswerPassword: (pw: string | null) => void;
  uiFont: UiFont;
  uiFontSize: UiFontSize;
  onChangeUiFont: (f: UiFont) => void;
  onChangeUiFontSize: (sz: UiFontSize) => void;
  missing: RecentEntry | null;
  onKeepMissing: () => void;
  onRemoveMissing: (entry: RecentEntry) => void;
  pending: Pending | null;
  pendingBusy: boolean;
  onResolvePending: (choice: "save" | "discard" | "cancel") => void;
  recoveredText: string | null;
  onCloseRecoveredText: () => void;
  copyPrompt: { name: string; lines: string[] } | null;
  onAnswerCopy: (ok: boolean) => void;
  overwriteName: string | null;
  onAnswerOverwrite: (choice: OverwriteChoice) => void;
  signatureHost: SignatureHost | null;
  signatureOpen: boolean;
  onCloseSignature: (placed: boolean) => void;
}

export function AppDialogs(p: AppDialogsProps) {
  const onDialogLoadError = () => {
    p.onCloseDialog();
    p.notify("The dialog could not be loaded.", "error");
  };
  const onSignatureLoadError = () => {
    p.onCloseSignature(false);
    p.notify("The signature dialog could not be loaded.", "error");
  };

  return (
    <>
      <Toasts toasts={p.toasts} onDismiss={p.onDismissToast} printing={p.printing} onCancelPrint={p.onCancelPrint} />
      {p.passwordPrompt && (
        <PasswordDialog
          key={p.passwordPrompt.attempt}
          name={p.passwordPrompt.name}
          reason={p.passwordPrompt.reason}
          checking={p.passwordPrompt.checking}
          onSubmit={(pw) => p.onAnswerPassword(pw)}
          onCancel={() => p.onAnswerPassword(null)}
        />
      )}
      {p.dialog === "info" && p.controller && p.file && p.docOpen && (
        <LazyDialog onError={onDialogLoadError}>
          <DocInfoDialog controller={p.controller} file={p.file} onClose={p.onCloseDialog} />
        </LazyDialog>
      )}
      {p.dialog === "conversion" && p.file?.converted && p.docOpen && (
        <LazyDialog onError={onDialogLoadError}>
          <ConversionOptionsDialog info={p.file.converted} onClose={p.onCloseDialog} onApply={p.onApplyConversion} />
        </LazyDialog>
      )}
      {p.dialog === "shortcuts" && (
        <LazyDialog onError={onDialogLoadError}>
          <ShortcutsDialog onClose={p.onCloseDialog} />
        </LazyDialog>
      )}
      {p.dialog === "about" && (
        <LazyDialog onError={onDialogLoadError}>
          <AboutDialog platform={p.platform} dirty={p.controller?.isDirty() ?? false} notify={p.notify} onClose={p.onCloseDialog} />
        </LazyDialog>
      )}
      {p.dialog === "font" && (
        <LazyDialog onError={onDialogLoadError}>
          <FontDialog value={p.uiFont} size={p.uiFontSize} onChange={p.onChangeUiFont} onChangeSize={p.onChangeUiFontSize} onClose={p.onCloseDialog} />
        </LazyDialog>
      )}
      {p.missing && (
        <MissingFileDialog
          name={p.missing.name}
          onKeep={p.onKeepMissing}
          onRemove={() => p.onRemoveMissing(p.missing!)}
        />
      )}
      {p.pending && p.overwriteName === null && p.copyPrompt === null && (
        <UnsavedDialog
          name={p.file?.name ?? "this document"}
          reason={p.pending.kind}
          busy={p.pendingBusy}
          onSave={() => p.onResolvePending("save")}
          onDiscard={() => p.onResolvePending("discard")}
          onCancel={() => p.onResolvePending("cancel")}
        />
      )}
      {p.recoveredText !== null && <RecoveredTextDialog text={p.recoveredText} onClose={p.onCloseRecoveredText} />}
      {p.copyPrompt !== null && (
        <SaveCopyDialog name={p.copyPrompt.name} lines={p.copyPrompt.lines} onContinue={() => p.onAnswerCopy(true)} onCancel={() => p.onAnswerCopy(false)} />
      )}
      {p.overwriteName !== null && (
        <OverwriteDialog
          name={p.overwriteName}
          onOverwrite={() => p.onAnswerOverwrite("overwrite")}
          onSaveAs={() => p.onAnswerOverwrite("saveAs")}
          onCancel={() => p.onAnswerOverwrite("cancel")}
        />
      )}
      {p.docOpen && p.signatureHost && (
        <LazyDialog onError={onSignatureLoadError}>
          <SignatureFlow host={p.signatureHost} open={p.signatureOpen} onClose={p.onCloseSignature} />
        </LazyDialog>
      )}
    </>
  );
}
