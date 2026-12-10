// Global settings owned by Rust (roadmap item 10, PR 10B).
//
// In the app, the shell imports the old localStorage values once per key, then loads
// `settings.json` before any reader mounts, so readers read a ready cache
// synchronously and never paint defaults first. Outside the app (a plain
// browser, the WebKit test runner) settings stay in localStorage as before.
// The old localStorage keys are never removed: they are the rollback path.
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../platform/tauriReaderFiles";
import { DEFAULT_RECOLOR_SETTINGS, loadRecolorSettings, normalizeRecolorSettings, saveRecolorSettings } from "../pdf/recolor";
import type { PdfRecolorSettings } from "../pdf/recolor";

// Only keys whose last writer has moved to Rust. Rust records each key per
// origin, so the EPUB key (added in 10C, once session readers stopped writing
// it) is still imported once.
export const LOCAL_SETTINGS_KEYS = ["clio:pdf-recolor-settings", "clio:epub-reading-preferences"] as const;

export type SettingsBackend = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

type Cache = { pdfRecolor: PdfRecolorSettings };
let cache: Cache | null = null;
let initialization: Promise<void> | null = null;
let backend: SettingsBackend | null = null;
// One save in flight at a time; while it runs only the newest value waits.
let pendingRecolor: PdfRecolorSettings | null = null;
let saving: Promise<void> | null = null;

function readLocal(storage: Storage | undefined): Record<string, string | null> {
  const entries: Record<string, string | null> = {};
  for (const key of LOCAL_SETTINGS_KEYS) {
    try { entries[key] = storage?.getItem(key) ?? null; } catch { entries[key] = null; }
  }
  return entries;
}

function localStorageOrUndefined(): Storage | undefined {
  try { return typeof window === "undefined" ? undefined : window.localStorage; } catch { return undefined; }
}

/**
 * Imports the old localStorage values once, then loads the Rust store.
 * Never rejects: if Rust is unavailable the session runs on the old
 * localStorage values (read-only fallback) and the failure is logged.
 */
export function initGlobalSettings(run: SettingsBackend | null = isTauriRuntime() ? (command, args) => invoke(command, args) : null): Promise<void> {
  if (initialization) return initialization;
  backend = run;
  if (!run) { initialization = Promise.resolve(); return initialization; }
  initialization = (async () => {
    try {
      const origin = typeof location === "undefined" ? "unknown" : location.origin;
      await run("migrate_local_settings", { origin, entries: readLocal(localStorageOrUndefined()) })
        .catch((error: unknown) => console.warn("Settings import from localStorage failed; will retry next launch", error));
      const loaded = await run("load_settings") as { pdfRecolor?: unknown; warning?: string };
      if (loaded.warning) console.warn(loaded.warning);
      cache = { pdfRecolor: normalizeRecolorSettings(loaded.pdfRecolor) };
    } catch (error) {
      console.warn("Settings unavailable; using this window's old values for the session", error);
      cache = { pdfRecolor: loadRecolorSettings() };
    }
  })();
  return initialization;
}

/** The requested PDF recolor settings: the Rust store in the app, localStorage elsewhere. */
export function currentRecolorSettings(): PdfRecolorSettings {
  if (backend) return { ...(cache?.pdfRecolor ?? DEFAULT_RECOLOR_SETTINGS) };
  return loadRecolorSettings();
}

/**
 * Saves the requested PDF recolor settings. The session keeps them even when
 * the store cannot be written, so a failed save survives a reader remount.
 */
export function persistRecolorSettings(settings: PdfRecolorSettings): void {
  if (!backend) { saveRecolorSettings(settings); return; }
  const normalized = normalizeRecolorSettings(settings);
  cache = { ...(cache ?? { pdfRecolor: normalized }), pdfRecolor: normalized };
  pendingRecolor = normalized;
  if (saving) return;
  const run = backend;
  saving = (async () => {
    // Rust serves each command on its own thread, so overlapping saves could
    // land out of order. Sending one at a time keeps the newest on disk.
    for (;;) {
      const value = pendingRecolor;
      // Cleared in the same turn as the last check, so a value queued after it
      // always starts a new drain.
      if (!value) { saving = null; return; }
      pendingRecolor = null;
      await run("save_settings", { section: "pdfRecolor", value })
        .catch((error: unknown) => console.warn("PDF recolor settings were not saved; kept for this session", error));
    }
  })();
}

/** Tests only: settles once every queued save has been sent. */
export async function settledSettingsSavesForTests(): Promise<void> {
  while (saving) await saving;
}

/** Tests only: forget the initialized backend and cache. */
export function resetGlobalSettingsForTests(): void {
  cache = null; initialization = null; backend = null; pendingRecolor = null; saving = null;
}
