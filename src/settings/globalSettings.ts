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
import { isIdleStyle, isIdleTheme } from "../ambient/idle/options";
import type { IdleStyle, IdleTheme } from "../ambient/idle/options";

// Only keys whose last writer has moved to Rust. Rust records each key per
// origin, so the EPUB key (added in 10C, once session readers stopped writing
// it) is still imported once.
export const LOCAL_SETTINGS_KEYS = ["clio:pdf-recolor-settings", "clio:epub-reading-preferences"] as const;

export type SettingsBackend = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

/** The requested idle screen (Motion v1): shown when no book is open. */
export type IdleScreenSettings = { enabled: boolean; style: IdleStyle; theme: IdleTheme };
export const DEFAULT_IDLE_SETTINGS: IdleScreenSettings = { enabled: true, style: "contours", theme: "steel" };

/** Mirrors `normalize_idle` in Rust: read as unknown, each field falls back on its own. */
export function normalizeIdleSettings(input: unknown): IdleScreenSettings {
  const value = (typeof input === "object" && input !== null && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  return {
    enabled: typeof value.enabled === "boolean" ? value.enabled : DEFAULT_IDLE_SETTINGS.enabled,
    style: isIdleStyle(value.style) ? value.style : DEFAULT_IDLE_SETTINGS.style,
    theme: isIdleTheme(value.theme) ? value.theme : DEFAULT_IDLE_SETTINGS.theme,
  };
}

type Cache = { pdfRecolor: PdfRecolorSettings; idle: IdleScreenSettings };
let cache: Cache | null = null;
let initialization: Promise<void> | null = null;
let backend: SettingsBackend | null = null;
// One save in flight at a time; while it runs only the newest value waits.
let pendingRecolor: PdfRecolorSettings | null = null;
let saving: Promise<void> | null = null;
// Idle screen: no localStorage predecessor, so outside the app it lives for the session only.
let sessionIdle: IdleScreenSettings = DEFAULT_IDLE_SETTINGS;
let pendingIdle: IdleScreenSettings | null = null;
let savingIdle: Promise<void> | null = null;
const idleListeners = new Set<(settings: IdleScreenSettings) => void>();
const recolorListeners = new Set<() => void>();

/** Called after each requested PDF recolor change (the reader has already rendered it). */
export function subscribeRecolorSettings(listener: () => void): () => void {
  recolorListeners.add(listener);
  return () => { recolorListeners.delete(listener); };
}
const notifyRecolor = () => { for (const listener of [...recolorListeners]) listener(); };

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
      const loaded = await run("load_settings") as { pdfRecolor?: unknown; idle?: unknown; warning?: string };
      if (loaded.warning) console.warn(loaded.warning);
      cache = { pdfRecolor: normalizeRecolorSettings(loaded.pdfRecolor), idle: normalizeIdleSettings(loaded.idle) };
    } catch (error) {
      console.warn("Settings unavailable; using this window's old values for the session", error);
      cache = { pdfRecolor: loadRecolorSettings(), idle: DEFAULT_IDLE_SETTINGS };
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
  notifyRecolor();
  if (!backend) { saveRecolorSettings(settings); return; }
  const normalized = normalizeRecolorSettings(settings);
  cache = { ...(cache ?? { pdfRecolor: normalized, idle: DEFAULT_IDLE_SETTINGS }), pdfRecolor: normalized };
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

/** The requested idle screen settings: the Rust store in the app, the session's elsewhere. */
export function currentIdleSettings(): IdleScreenSettings {
  return { ...(backend ? cache?.idle ?? DEFAULT_IDLE_SETTINGS : sessionIdle) };
}

/** Called with the new idle settings whenever they change; returns an unsubscribe. */
export function subscribeIdleSettings(listener: (settings: IdleScreenSettings) => void): () => void {
  idleListeners.add(listener);
  return () => { idleListeners.delete(listener); };
}

/**
 * Saves the requested idle screen settings (there is no picker yet; this is the
 * settings path one will use). The session keeps them even if the save fails.
 */
export function persistIdleSettings(settings: unknown): void {
  const normalized = normalizeIdleSettings(settings);
  if (backend) cache = { ...(cache ?? { pdfRecolor: DEFAULT_RECOLOR_SETTINGS, idle: normalized }), idle: normalized };
  else sessionIdle = normalized;
  for (const listener of [...idleListeners]) listener({ ...normalized });
  if (!backend) return;
  pendingIdle = normalized;
  if (savingIdle) return;
  const run = backend;
  // One save in flight at a time, as for recolor settings.
  savingIdle = (async () => {
    for (;;) {
      const value = pendingIdle;
      if (!value) { savingIdle = null; return; }
      pendingIdle = null;
      await run("save_settings", { section: "idle", value })
        .catch((error: unknown) => console.warn("Idle screen settings were not saved; kept for this session", error));
    }
  })();
}

/** Tests only: settles once every queued save has been sent. */
export async function settledSettingsSavesForTests(): Promise<void> {
  while (saving || savingIdle) await (saving ?? savingIdle);
}

/** Tests only: forget the initialized backend and cache. */
export function resetGlobalSettingsForTests(): void {
  cache = null; initialization = null; backend = null; pendingRecolor = null; saving = null;
  sessionIdle = DEFAULT_IDLE_SETTINGS; pendingIdle = null; savingIdle = null; idleListeners.clear(); recolorListeners.clear();
}
