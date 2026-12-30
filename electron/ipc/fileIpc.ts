import { app, dialog, type BrowserWindow, type OpenDialogOptions, type SaveDialogOptions } from "electron";
import { existsSync } from "node:fs";
import path from "node:path";
import { IPC, type PathResult, type ReadFileResult, type SaveResult } from "../../src/shared/api";
import { isSameFile, readPdf, savePdf } from "../files";
import type { Modules } from "../modules";
import { isCompiledTestBuild, testSavePath } from "../testModeCore";
import { validatePdfPath, validateSaveDialogRequest, validateSaveRequest } from "../validate";
import type { FileGrants } from "./fileGrants";

/** Kun wrapperen i main.ts (som validerer event.senderFrame) må implementere denne kontrakt. */
export interface IpcRegistrar {
  readonly __trustedSenderValidated: true;
  handle<T>(channel: string, fn: (...args: unknown[]) => T | Promise<T>): void;
  listen(channel: string, fn: (...args: unknown[]) => void): void;
}

interface FileIpcDeps {
  ipc: IpcRegistrar;
  liveWindow: () => BrowserWindow | null;
  formatModules: Modules;
  fileGrants: FileGrants;
  isTest: boolean;
  consumeLaunchFile: () => string | null;
}

export function registerFileIpc({ ipc, liveWindow, formatModules, fileGrants, isTest, consumeLaunchFile }: FileIpcDeps): void {
  ipc.handle(IPC.getLaunchFile, (): PathResult | null => {
    const launch = consumeLaunchFile();
    return launch ? { path: launch } : null;
  });

  ipc.handle(IPC.openFileDialog, async (): Promise<PathResult | null> => {
    const options: OpenDialogOptions = { ...(await formatModules.dialogOptions()), properties: ["openFile"] };
    const win = liveWindow();
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    const valid = result.canceled ? null : formatModules.validate(result.filePaths[0]);
    return valid ? { path: valid } : null;
  });

  ipc.handle(IPC.readFile, async (raw, options): Promise<ReadFileResult> => {
    // Converted files never enter docPaths, so the original cannot be overwritten.
    const conversion = formatModules.open(raw, options);
    if (conversion) return conversion;
    const filePath = validatePdfPath(raw);
    if (!filePath) return { ok: false, error: "invalid", message: "Only PDF files can be opened." };
    const result = await readPdf(filePath);
    if (result.ok) fileGrants.recordDoc(result.path);
    return result;
  });

  ipc.listen(IPC.cancelConversion, () => formatModules.cancel());

  ipc.handle(IPC.saveFile, async (raw): Promise<SaveResult> => {
    const request = validateSaveRequest(raw);
    if (!request) return { ok: false, error: "invalid", message: "The document could not be saved because the data was invalid." };
    // Review-fund 7: Gem som/Eksport må kun skrive til en sti, brugeren har valgt i dialogen.
    // Review 2, fund 1: Gem (overskriv) kun til en fil, Bjorstrup-PDF selv har åbnet eller gemt som.
    const testBypass = isTest && (!app.isPackaged || isCompiledTestBuild());
    const allowed = testBypass || fileGrants.consumeSaveGrant(request.path, request.mode);
    if (!allowed) return { ok: false, error: "invalid", message: "Choose the destination in the save dialog." };
    if (request.protectPath !== undefined && (await isSameFile(request.path, request.protectPath))) {
      return { ok: false, error: "invalid", message: "The original of a protected or signed PDF can't be replaced. Choose a new file name." };
    }
    const result = await savePdf(request.path, request.bytes, request.expectedMtimeMs);
    if (result.ok && request.mode !== "export") fileGrants.recordDoc(request.path);
    return result;
  });

  ipc.handle(IPC.saveDialog, async (raw): Promise<PathResult | null> => {
    const request = validateSaveDialogRequest(raw);
    if (!request) return null;
    const testPath = testSavePath(app.isPackaged, process.env);
    if (testPath) {
      const valid = validatePdfPath(testPath);
      if (valid) fileGrants.grantDialog(valid);
      return valid ? { path: valid } : null;
    }
    const options: SaveDialogOptions = {
      title: request.kind === "export" ? "Export a copy" : "Save As",
      defaultPath: path.join(request.defaultDirectory ?? app.getPath("documents"), request.defaultName),
      filters: [{ name: "PDF documents", extensions: ["pdf"] }],
      properties: ["showOverwriteConfirmation", "createDirectory"],
    };
    const win = liveWindow();
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return null;
    let chosen = result.filePath;
    if (!/\.pdf$/i.test(chosen)) {
      // Review-fund 6: ".pdf" tilføjes efter dialogens overskrivningsadvarsel, så spørg igen selv.
      chosen = `${chosen}.pdf`;
      if (existsSync(chosen)) {
        const box = { type: "warning" as const, buttons: ["Replace", "Cancel"], defaultId: 1, cancelId: 1, message: `${path.basename(chosen)} already exists. Replace it?` };
        const { response } = win ? await dialog.showMessageBox(win, box) : await dialog.showMessageBox(box);
        if (response !== 0) return null;
      }
    }
    const valid = validatePdfPath(chosen);
    if (valid) fileGrants.grantDialog(valid);
    return valid ? { path: valid } : null;
  });
}
