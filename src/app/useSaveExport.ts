import { useRef, type MutableRefObject } from "react";
import type { EditController } from "../edit/EditController";
import { afterCopyText, copyConsequences, copyName, type DocPolicy, type OutputFacts } from "../edit/docPolicy";
import { useStableCallback } from "../hooks/useStableCallback";
import { basename, saveErrorText, stem } from "../lib/format";
import type { Platform } from "../platform";
import type { SaveResult } from "../shared/api";
import { requiresPassword, type ViewerController } from "../viewer/ViewerController";
import { originOf, type FileMeta, type OverwriteChoice } from "./appModel";

interface CopyOrigin {
  seq: number;
  path: string | null;
  name: string;
  saved: boolean;
}

interface SaveExportInput {
  platform: Platform;
  ctrlRef: MutableRefObject<ViewerController | null>;
  editRef: MutableRefObject<EditController | null>;
  fileRef: MutableRefObject<FileMeta | null>;
  openSeq: MutableRefObject<number>;
  openAbort: MutableRefObject<AbortController | null>;
  copyOriginRef: MutableRefObject<CopyOrigin | null>;
  setFileMeta: (meta: FileMeta | null) => void;
  recordRecent: (meta: FileMeta, signal: AbortSignal) => Promise<void>;
  flushSession: (documentOpen: boolean) => Promise<void>;
  askOverwrite: (name: string) => Promise<OverwriteChoice>;
  askCopy: (name: string, lines: string[]) => Promise<boolean>;
  notify: (message: string, kind: "info" | "success" | "error", durationMs?: number) => void;
}

const failed = (r: SaveResult): r is Extract<SaveResult, { ok: false }> => !r.ok;

export function useSaveExport({
  platform, ctrlRef, editRef, fileRef, openSeq, openAbort, copyOriginRef,
  setFileMeta, recordRecent, flushSession, askOverwrite, askCopy, notify,
}: SaveExportInput) {
  const getSnapshot = async (): Promise<{ bytes: Uint8Array; seq: number } | null> => {
    try {
      const snap = (await ctrlRef.current?.saveSnapshot()) ?? null;
      // v1.13 (RED-071): efter indholdsredigering skrives hele filen igen.
      if (snap && editRef.current) return { ...snap, bytes: await editRef.current.prepareSave(snap.bytes) };
      return snap;
    } catch (err) {
      notify(`The document could not be prepared for saving${err instanceof Error ? `: ${err.message}` : "."}`, "error");
      return null;
    }
  };

  const reportProtection = (bytes: Uint8Array): void => {
    if (!ctrlRef.current?.encrypted) return;
    void requiresPassword(bytes).then((stays) =>
      notify(stays ? "The written file is still password-protected with the same password." : "Note: the written file is not password-protected.", "info"),
    );
  };

  const adoptSavedAs = useStableCallback((path: string, mtimeMs?: number) => {
    const meta = fileRef.current;
    if (!meta) return;
    const next: FileMeta = { ...meta, path, name: basename(path), readOnly: false, mtimeMs, converted: undefined };
    setFileMeta(next);
    void recordRecent(next, openAbort.current?.signal ?? new AbortController().signal);
    void flushSession(true);
  });

  /** null = gem som hidtil. */
  const copyRule = async (): Promise<{ policy: DocPolicy; origin: CopyOrigin } | null> => {
    const c = ctrlRef.current;
    const meta = fileRef.current;
    const ec = editRef.current;
    if (!c?.pdfDocument || !meta || !ec?.needsCopyCheck()) return null;
    const seq = openSeq.current;
    let policy: DocPolicy | null;
    try {
      policy = await ec.copyPolicy();
    } catch {
      if (seq !== openSeq.current) return null;
      throw new Error("The document could not be checked for protection or digital signatures. Nothing was saved.");
    }
    if (!policy || seq !== openSeq.current) return null;
    if (copyOriginRef.current?.seq !== seq) copyOriginRef.current = { seq, path: meta.path, name: meta.name, saved: false };
    return { policy, origin: copyOriginRef.current };
  };

  const prepareCopy = async (c: ViewerController): Promise<{ bytes: Uint8Array; seq: number; facts: OutputFacts } | null> => {
    const snap = await getSnapshot();
    if (!snap) return null;
    try {
      const m = await c.measureOutput(snap.bytes, c.hasPendingAnnotations());
      return { ...m, seq: snap.seq };
    } catch (err) {
      notify(`The document could not be prepared for saving${err instanceof Error ? `: ${err.message}` : "."}`, "error");
      return null;
    }
  };

  const reportCopy = (policy: DocPolicy, facts: OutputFacts): void => {
    const text = afterCopyText(policy, facts);
    if (text) notify(text, "info", 7000);
  };

  const writeCopy = async (kind: "saveAs" | "export", rule: { policy: DocPolicy; origin: CopyOrigin }): Promise<boolean> => {
    const c = ctrlRef.current;
    const meta = fileRef.current;
    if (!c?.pdfDocument || !meta) return false;
    const seq = openSeq.current;
    const stale = (): boolean => seq !== openSeq.current || fileRef.current !== meta;
    const out = await prepareCopy(c);
    if (!out || stale()) return false;
    const lines = out.facts.changed ? copyConsequences(rule.policy, out.facts) : [];
    if (lines.length > 0 && (!(await askCopy(rule.origin.name, lines)) || stale())) return false;
    const name = !out.facts.changed ? `${stem(meta.name)} (copy).pdf` : copyName(rule.origin.name);
    const result = platform.writeCopy
      ? await platform.writeCopy(kind, out.bytes, name, originOf(meta), rule.origin.path)
      : await (kind === "export" ? platform.exportCopy(out.bytes, name, meta.path) : platform.saveAs(out.bytes, name, meta.path));
    if (!result) return false;
    if (failed(result)) {
      notify(saveErrorText(result), "error");
      return false;
    }
    if (kind === "export") {
      notify(platform.isDesktop ? `Exported a copy to ${basename(result.path)}` : `Downloaded ${result.path}`, "success");
    } else {
      if (stale()) return true;
      c.markSaved(out.seq);
      if (platform.isDesktop) {
        // En uændret kopi er gemt uden oplysning om følgerne, så den første ændring skal stadig igennem dialogen.
        rule.origin.saved = out.facts.changed;
        adoptSavedAs(result.path, result.mtimeMs);
      }
      notify(platform.isDesktop ? `Saved as ${basename(result.path)}` : `Downloaded ${result.path}`, "success");
    }
    reportCopy(rule.policy, out.facts);
    return true;
  };

  const saveAsInner = useStableCallback(async (chosenPath?: string): Promise<boolean> => {
    const c = ctrlRef.current;
    const meta = fileRef.current;
    if (!c?.pdfDocument || !meta) return false;
    if (chosenPath === undefined) {
      const before = openSeq.current;
      const rule = await copyRule();
      if (before !== openSeq.current) return false;
      if (rule) return writeCopy("saveAs", rule);
    }
    // v1.22 (runde 2, P3-9): samme tegn på «andet dokument» som i saveInner (genindlæsning udskifter pdf.js-dokumentet).
    const seq = openSeq.current;
    const snap = await getSnapshot();
    if (!snap) return false;
    const bytes = snap.bytes;
    const result = chosenPath !== undefined ? await platform.writeTo(chosenPath, bytes, "saveAs") : await platform.saveAs(bytes, meta.name, originOf(meta));
    if (!result) return false;
    if (failed(result)) {
      notify(saveErrorText(result), "error");
      return false;
    }
    // Review 2, fund 3: et andet dokument kan være åbnet, mens der blev gemt.
    if (seq !== openSeq.current || fileRef.current !== meta) return true;
    c.markSaved(snap.seq);
    if (platform.isDesktop) adoptSavedAs(result.path, result.mtimeMs);
    notify(platform.isDesktop ? `Saved as ${basename(result.path)}` : `Downloaded ${result.path}`, "success");
    reportProtection(bytes);
    return true;
  });

  const commitOpenForDialog = useStableCallback(async (seq: number): Promise<boolean> => {
    await editRef.current?.commitOpenTextQuietly();
    await editRef.current?.applyPendingNow();
    return seq === openSeq.current && ctrlRef.current?.pdfDocument != null && fileRef.current !== null;
  });

  // D7/O22: originalen overskrives aldrig ved konverterede/beskyttede kopier; stale-tjek mod openSeq sikrer at nyt dokument ikke forurenes.
  const saveInner = useStableCallback(async (commitOpenText = false, info?: { skipped: boolean }): Promise<boolean> => {
    const c = ctrlRef.current;
    const meta = fileRef.current;
    if (!c?.pdfDocument || !meta) return false;
    const seq = openSeq.current;
    const rule = await copyRule();
    if (seq !== openSeq.current || fileRef.current !== meta) return false;
    if (rule && !c.hasUnsavedChanges()) {
      notify("There are no changes to save.", "info");
      return true;
    }
    if (rule && (!rule.origin.saved || !meta.path || meta.readOnly)) return writeCopy("saveAs", rule);
    if (!meta.path || meta.readOnly) {
      if (meta.path) notify("This file is read-only. Choose where to save a copy.", "info");
      let chosen: string | undefined;
      if (commitOpenText && platform.chooseSaveAsPath) {
        const picked = await platform.chooseSaveAsPath(meta.name, originOf(meta));
        if (picked === null || seq !== openSeq.current || fileRef.current !== meta) return false;
        chosen = picked;
      }
      if (commitOpenText && !(await commitOpenForDialog(seq))) return false;
      return saveAsInner(chosen);
    }
    const choice = await askOverwrite(meta.name);
    if (choice === "cancel" || seq !== openSeq.current || fileRef.current !== meta) return false;
    let chosen: string | undefined;
    if (choice === "saveAs" && commitOpenText && platform.chooseSaveAsPath) {
      const picked = await platform.chooseSaveAsPath(meta.name, meta.path);
      if (picked === null || seq !== openSeq.current || fileRef.current !== meta) return false;
      chosen = picked;
    }
    if (commitOpenText) {
      if (!(await commitOpenForDialog(seq))) return false;
      if (choice !== "saveAs" && editRef.current?.hasPendingText() && !c.hasUnsavedChanges()) {
        if (info) info.skipped = true;
        return true;
      }
    }
    if (rule) {
      if (choice === "saveAs") return writeCopy("saveAs", rule);
      const out = await prepareCopy(c);
      if (!out || seq !== openSeq.current || fileRef.current !== meta) return false;
      const res = await platform.save(meta.path, out.bytes, meta.name, meta.mtimeMs);
      if (failed(res)) {
        notify(saveErrorText(res), "error");
        return false;
      }
      if (seq !== openSeq.current || fileRef.current !== meta) return true;
      c.markSaved(out.seq);
      setFileMeta({ ...meta, mtimeMs: res.mtimeMs });
      notify(`Saved ${meta.name}`, "success");
      reportCopy(rule.policy, out.facts);
      return true;
    }
    if (choice === "saveAs") return saveAsInner(chosen);
    const snap = await getSnapshot();
    if (!snap) return false;
    const bytes = snap.bytes;
    const result = await platform.save(meta.path, bytes, meta.name, meta.mtimeMs);
    if (failed(result)) {
      notify(saveErrorText(result), "error");
      return false;
    }
    if (seq !== openSeq.current || fileRef.current !== meta) return true; // review 2, fund 3
    c.markSaved(snap.seq);
    setFileMeta({ ...meta, mtimeMs: result.mtimeMs }); // review 2, fund 7: undefined slår tjekket fra
    notify(`Saved ${meta.name}`, "success");
    reportProtection(bytes);
    return true;
  });

  const exportCopyInner = useStableCallback(async () => {
    const meta = fileRef.current;
    if (!ctrlRef.current?.pdfDocument || !meta) return;
    const before = openSeq.current;
    const rule = await copyRule();
    if (before !== openSeq.current) return;
    if (rule) {
      await writeCopy("export", rule);
      return;
    }
    const bytes = (await getSnapshot())?.bytes;
    if (!bytes) return;
    const result = await platform.exportCopy(bytes, `${stem(meta.name)} (copy).pdf`, originOf(meta));
    if (!result) return;
    if (failed(result)) {
      notify(saveErrorText(result), "error");
      return;
    }
    notify(platform.isDesktop ? `Exported a copy to ${basename(result.path)}` : `Downloaded ${result.path}`, "success");
    reportProtection(bytes);
  });

  // Review-fund 1: kun én gem/gem som/eksport ad gangen (ingen samtidige skrivninger til samme fil).
  // Review 2, fund 4: en anmodning under en igangværende skrivning venter og køres bagefter (kø, ikke afvisning).
  const writeQueue = useRef<Promise<unknown>>(Promise.resolve());
  const enqueueWrite = useStableCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const run = writeQueue.current.catch(() => undefined).then(fn);
    writeQueue.current = run;
    return run;
  });
  // v1.13 (#1/#2): synkroniser indholdsredigering før gem/eksport/print så aktive tekstfelter forpligtes.
  const withEdit = useStableCallback(<T,>(fn: () => Promise<T>): Promise<T> => (editRef.current ? editRef.current.hold(fn) : fn()));
  const editFailed = (err: unknown): false => {
    notify(`The document could not be prepared for saving${err instanceof Error ? `: ${err.message}` : "."}`, "error");
    return false;
  };
  const saveAs = useStableCallback(() => enqueueWrite(() => withEdit(saveAsInner).catch(editFailed)));
  const save = useStableCallback(() => enqueueWrite(() => withEdit(saveInner).catch(editFailed)));
  /** v1.22: gemning fra «Save» i lukkedialogen; teksten i et åbent felt tages med, efter at overskrivning er bekræftet. */
  const saveFromDialog = useStableCallback(async (): Promise<{ ok: boolean; skipped: boolean }> => {
    const info = { skipped: false };
    const ok = await enqueueWrite(() => withEdit(() => saveInner(true, info)).catch(editFailed));
    return { ok, skipped: info.skipped };
  });
  const exportCopy = useStableCallback(() => enqueueWrite(() => withEdit(exportCopyInner).catch((err: unknown) => { editFailed(err); })));

  return { save, saveAs, saveFromDialog, exportCopy, adoptSavedAs, withEdit };
}
