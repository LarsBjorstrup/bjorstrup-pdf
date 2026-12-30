// IndexedDB persistence with a single cached connection. All helpers fail soft (log + fallback).
import type { PenInk } from "../pen/penInk";

export type ScaleSetting = number | string;

export interface RecentEntry {
  path: string;
  name: string;
  lastOpened: number;
  page: number;
  scale: ScaleSetting;
  rotation: number;
  spread: boolean;
  /** Small JPEG data URL (≤ 30 KB) or null. */
  thumbnail: string | null;
  size: number;
  /** Choices made for a file opened through a format module. */
  conversion?: Record<string, string>;
}

export interface SessionState {
  path: string | null;
  page: number;
  scale: ScaleSetting;
  rotation: number;
  scrollTop: number;
  scrollLeft: number;
  sidebarOpen: boolean;
  spread: boolean;
  /** false once the user returns to the library, so the document is not reopened. */
  documentOpen: boolean;
}

export interface SavedSignature {
  dataUrl: string;
  width: number;
  height: number;
  savedAt: number;
  /** v1.23: penne-data for en tegnet underskrift. */
  ink?: PenInk;
}

type StoreName = "recent" | "session" | "prefs" | "signature";

const DB_NAME = "folio";
const DB_VERSION = 1;
export const MAX_RECENT = 30;

const DEFAULT_SESSION: SessionState = {
  path: null, page: 1, scale: "page-width", rotation: 0, scrollTop: 0, scrollLeft: 0, sidebarOpen: true, spread: false, documentOpen: false,
};

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  dbPromise ??= new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("recent")) db.createObjectStore("recent", { keyPath: "path" });
      for (const name of ["session", "prefs", "signature"] as const) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      console.warn("Bjorstrup-PDF: IndexedDB unavailable", req.error);
      dbPromise = null;
      resolve(null);
    };
  });
  return dbPromise;
}

async function runTx<T>(store: StoreName, mode: IDBTransactionMode, op: (s: IDBObjectStore) => void | (() => T)): Promise<T | undefined> {
  const db = await openDb();
  if (!db) return undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const getResult = op(tx.objectStore(store));
      tx.oncomplete = () => resolve((getResult ? getResult() : undefined) as T);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "InvalidStateError") dbPromise = null;
    console.warn("Bjorstrup-PDF: storage operation failed", err);
    return undefined;
  }
}

function run<T>(store: StoreName, mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  return runTx(store, mode, (s) => {
    const req = op(s);
    return () => req.result;
  });
}

function isRecent(v: unknown): v is RecentEntry {
  const o = v as Partial<RecentEntry> | null;
  return typeof o === "object" && o !== null && typeof o.path === "string" && typeof o.name === "string" && typeof o.lastOpened === "number";
}

function trimRecentInTx(store: IDBObjectStore): void {
  const allReq = store.getAll();
  allReq.onsuccess = () => {
    const all = (Array.isArray(allReq.result) ? allReq.result : []).filter(isRecent).sort((a, b) => b.lastOpened - a.lastOpened);
    for (const stale of all.slice(MAX_RECENT)) store.delete(stale.path);
  };
}

function parseSession(v: unknown): SessionState | null {
  const o = v as Partial<SessionState> | null | undefined;
  if (!o || typeof o !== "object" || typeof o.page !== "number") return null;
  return {
    path: typeof o.path === "string" ? o.path : null,
    page: o.page,
    scale: typeof o.scale === "number" || typeof o.scale === "string" ? o.scale : "page-width",
    rotation: typeof o.rotation === "number" ? o.rotation : 0,
    scrollTop: typeof o.scrollTop === "number" ? o.scrollTop : 0,
    scrollLeft: typeof o.scrollLeft === "number" ? o.scrollLeft : 0,
    sidebarOpen: o.sidebarOpen !== false,
    spread: o.spread === true,
    documentOpen: o.documentOpen === true,
  };
}

export async function getRecent(): Promise<RecentEntry[]> {
  const all = (await run<unknown[]>("recent", "readonly", (s) => s.getAll())) ?? [];
  return all.filter(isRecent).sort((a, b) => b.lastOpened - a.lastOpened);
}

export async function getRecentEntry(path: string): Promise<RecentEntry | null> {
  const v = await run<unknown>("recent", "readonly", (s) => s.get(path));
  return isRecent(v) ? v : null;
}

export async function putRecent(entry: RecentEntry): Promise<void> {
  await runTx("recent", "readwrite", (store) => {
    store.put(entry);
    trimRecentInTx(store);
  });
}

/** Atomisk læsning, opdatering og trimning i én transaktion (bevarer bl.a. miniature og konverteringsvalg). */
export async function upsertRecent(path: string, build: (prev: RecentEntry | null) => RecentEntry): Promise<void> {
  await runTx("recent", "readwrite", (store) => {
    const req = store.get(path);
    req.onsuccess = () => {
      const prev: unknown = req.result;
      store.put(build(isRecent(prev) ? prev : null));
      trimRecentInTx(store);
    };
  });
}

export async function updateRecent(path: string, patch: Partial<Omit<RecentEntry, "path">>): Promise<void> {
  // D31: læsning og skrivning i samme transaktion, så en ældre post ikke overskriver en nyere
  // (fx tegnsæt og layout, når en konverteret fil åbnes igen med andre valg).
  await runTx("recent", "readwrite", (store) => {
    const req = store.get(path);
    req.onsuccess = () => {
      const current: unknown = req.result;
      if (isRecent(current)) store.put({ ...current, ...patch });
    };
  });
}

export async function removeRecent(path: string): Promise<void> {
  await run("recent", "readwrite", (s) => s.delete(path));
}

export async function getSession(): Promise<SessionState | null> {
  return parseSession(await run<unknown>("session", "readonly", (s) => s.get("last")));
}

export async function saveSession(state: SessionState): Promise<void> {
  await run("session", "readwrite", (s) => s.put(state, "last"));
}

export async function patchSession(patch: Partial<SessionState>): Promise<void> {
  await runTx("session", "readwrite", (store) => {
    const req = store.get("last");
    req.onsuccess = () => {
      const base = parseSession(req.result) ?? DEFAULT_SESSION;
      store.put({ ...base, ...patch }, "last");
    };
  });
}

export async function getPref<T>(key: string, fallback: T): Promise<T> {
  const v = await run<unknown>("prefs", "readonly", (s) => s.get(key));
  return v === undefined ? fallback : (v as T);
}

export async function setPref(key: string, value: unknown): Promise<void> {
  await run("prefs", "readwrite", (s) => s.put(value, key));
}

export async function getSavedSignature(): Promise<SavedSignature | null> {
  const v = (await run<unknown>("signature", "readonly", (s) => s.get("saved"))) as Partial<SavedSignature> | undefined;
  return v && typeof v.dataUrl === "string" ? (v as SavedSignature) : null;
}

export async function saveSignature(sig: SavedSignature): Promise<void> {
  const key = await run("signature", "readwrite", (s) => s.put(sig, "saved"));
  if (key === undefined) throw new Error("The signature could not be stored."); // review-fund 12
}

export async function forgetSignature(): Promise<void> {
  await run("signature", "readwrite", (s) => s.delete("saved"));
}
