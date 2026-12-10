// Global settings owned by Rust (roadmap item 10, PR 10B).
//
// In the app, the shell imports the old localStorage values once, then loads
// `settings.json` before any reader mounts, so readers read a ready cache
// synchronously and never paint defaults first. Outside the app (a plain
// browser, the WebKit test runner) settings stay in localStorage as before.
// The old localStorage keys are never removed: they are the rollback path.
import { invoke } from "@tauri-apps/api/core";
import { isTauriRuntime } from "../platform/tauriReaderFiles";
import { DEFAULT_RECOLOR_SETTINGS, loadRecolorSettings, normalizeRecolorSettings, saveRecolorSettings } from "../pdf/recolor";
import type { PdfRecolorSettings } from "../pdf/recolor";

export const LOCAL_SETTINGS_KEYS = ["clio:epub-reading-preferences", "clio:pdf-recolor-settings"] as const;

export type SettingsBackend = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

type Cache = { pdfRecolor: PdfRecolorSettings };
let cache: Cache | null = null;
let initialization: Promise<void> | null = null;
let backend: SettingsBackend | null = null;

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
  void backend("save_settings", { section: "pdfRecolor", value: normalized })
    .catch((error: unknown) => console.warn("PDF recolor settings were not saved; kept for this session", error));
}

/** Tests only: forget the initialized backend and cache. */
export function resetGlobalSettingsForTests(): void {
  cache = null; initialization = null; backend = null;
}
