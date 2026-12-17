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

/** One-time interface hints (the footer's Commands word until the palette has been opened). */
export type InterfaceHints = { commandsSeen: boolean };
export const DEFAULT_HINTS: InterfaceHints = { commandsSeen: false };

/** Mirrors `normalize_hints` in Rust. */
export function normalizeHints(input: unknown): InterfaceHints {
  const value = (typeof input === "object" && input !== null && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  return { commandsSeen: typeof value.commandsSeen === "boolean" ? value.commandsSeen : DEFAULT_HINTS.commandsSeen };
}

/**
 * The chrome size (docs/DESIGN.md, Typography): the chrome font's size in px,
 * one of CHROME_SIZES. 11 is the default and the smallest.
 */
export const CHROME_SIZES = [11, 12, 13, 14, 16] as const;
export type ChromeSize = (typeof CHROME_SIZES)[number];
export const DEFAULT_CHROME_SIZE: ChromeSize = 11;
export type ChromeSettings = { size: ChromeSize };

/** Mirrors `normalize_chrome_size` in Rust: a number goes to the nearest step (the smaller on a tie); anything else is 11. */
export function normalizeChromeSize(input: unknown): ChromeSize {
  if (typeof input !== "number" || !Number.isFinite(input)) return DEFAULT_CHROME_SIZE;
  let best: ChromeSize = CHROME_SIZES[0];
  for (const size of CHROME_SIZES) if (Math.abs(size - input) < Math.abs(best - input)) best = size;
  return best;
}

/** Mirrors `normalize_chrome` in Rust. */
export function normalizeChromeSettings(input: unknown): ChromeSettings {
  const value = (typeof input === "object" && input !== null && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  return { size: normalizeChromeSize(value.size) };
}

/** One step up (1) or down (-1), clamped at 11 and 16; 0 resets to 11. */
export function stepChromeSize(size: number, direction: 1 | -1 | 0): ChromeSize {
  if (direction === 0) return DEFAULT_CHROME_SIZE;
  const index = CHROME_SIZES.indexOf(normalizeChromeSize(size));
  return CHROME_SIZES[Math.max(0, Math.min(CHROME_SIZES.length - 1, index + direction))]!;
}

/** Palette choices (docs/DESIGN.md, Document tabs): the tab switcher's page preview. */
export type PaletteSettings = { tabPreview: boolean };
export const DEFAULT_PALETTE_SETTINGS: PaletteSettings = { tabPreview: false };

/** Mirrors `normalize_palette` in Rust. */
export function normalizePaletteSettings(input: unknown): PaletteSettings {
  const value = (typeof input === "object" && input !== null && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  return { tabPreview: typeof value.tabPreview === "boolean" ? value.tabPreview : DEFAULT_PALETTE_SETTINGS.tabPreview };
}

type Cache = { pdfRecolor: PdfRecolorSettings; idle: IdleScreenSettings; hints: InterfaceHints; chrome: ChromeSettings; palette?: PaletteSettings };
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
// Hints: like the idle screen, session-only outside the app.
let sessionHints: InterfaceHints = DEFAULT_HINTS;
let savingHints: Promise<void> | null = null;
// Palette choices: session-only outside the app.
let sessionPalette: PaletteSettings = DEFAULT_PALETTE_SETTINGS;
let savingPalette: Promise<void> | null = null;
let pendingPalette: PaletteSettings | null = null;
// Chrome size. An EPUB window (no settings backend) starts from its opening and
// saves its changes through its own session (`setChromeSessionSaver`).
let sessionChrome: ChromeSettings = { size: DEFAULT_CHROME_SIZE };
let chromeSessionSaver: ((size: ChromeSize) => Promise<unknown>) | null = null;
let pendingChrome: ChromeSettings | null = null;
let savingChrome: Promise<void> | null = null;
const chromeListeners = new Set<(size: ChromeSize) => void>();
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
      const loaded = await run("load_settings") as { pdfRecolor?: unknown; idle?: unknown; hints?: unknown; chrome?: unknown; palette?: unknown; warning?: string };
      if (loaded.warning) console.warn(loaded.warning);
      cache = { pdfRecolor: normalizeRecolorSettings(loaded.pdfRecolor), idle: normalizeIdleSettings(loaded.idle), hints: normalizeHints(loaded.hints), chrome: normalizeChromeSettings(loaded.chrome), palette: normalizePaletteSettings(loaded.palette) };
    } catch (error) {
      console.warn("Settings unavailable; using this window's old values for the session", error);
      cache = { pdfRecolor: loadRecolorSettings(), idle: DEFAULT_IDLE_SETTINGS, hints: DEFAULT_HINTS, chrome: { size: DEFAULT_CHROME_SIZE } };
    }
    // The idle screen and the metal ramp mount before the store loads and read
    // the defaults: hand them the loaded settings (nothing is saved).
    const idle = cache.idle;
    for (const listener of [...idleListeners]) listener({ ...idle });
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
  cache = { ...(cache ?? { pdfRecolor: normalized, idle: DEFAULT_IDLE_SETTINGS, hints: DEFAULT_HINTS, chrome: { size: DEFAULT_CHROME_SIZE } }), pdfRecolor: normalized };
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
  if (backend) cache = { ...(cache ?? { pdfRecolor: DEFAULT_RECOLOR_SETTINGS, idle: normalized, hints: DEFAULT_HINTS, chrome: { size: DEFAULT_CHROME_SIZE } }), idle: normalized };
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

/** The one-time interface hints: the Rust store in the app, the session's elsewhere. */
export function currentHints(): InterfaceHints {
  return { ...(backend ? cache?.hints ?? DEFAULT_HINTS : sessionHints) };
}

/**
 * Records that the command palette has been opened, so the footer stops
 * showing the word Commands. Saved once; a failed save keeps it for the session.
 */
export function markCommandsSeen(): void {
  if (currentHints().commandsSeen) return;
  const hints: InterfaceHints = { commandsSeen: true };
  if (!backend) { sessionHints = hints; return; }
  cache = { ...(cache ?? { pdfRecolor: DEFAULT_RECOLOR_SETTINGS, idle: DEFAULT_IDLE_SETTINGS, hints, chrome: { size: DEFAULT_CHROME_SIZE } }), hints };
  const run = backend;
  savingHints = run("save_settings", { section: "hints", value: hints })
    .then(() => undefined, (error: unknown) => console.warn("The commands hint was not saved; kept for this session", error))
    .finally(() => { savingHints = null; });
}

/** Palette choices: the Rust store in the app, the session's elsewhere. */
export function currentPaletteSettings(): PaletteSettings {
  return { ...(backend ? cache?.palette ?? DEFAULT_PALETTE_SETTINGS : sessionPalette) };
}

/** Turns the tab switcher's page preview on or off and saves it; a failed save keeps it for the session. */
export function setTabPreview(on: boolean): void {
  const settings: PaletteSettings = { tabPreview: on };
  if (!backend) { sessionPalette = settings; return; }
  cache = { ...(cache ?? { pdfRecolor: DEFAULT_RECOLOR_SETTINGS, idle: DEFAULT_IDLE_SETTINGS, hints: DEFAULT_HINTS, chrome: { size: DEFAULT_CHROME_SIZE } }), palette: settings };
  pendingPalette = settings;
  if (savingPalette) return;
  const run = backend;
  savingPalette = (async () => {
    for (;;) {
      const value = pendingPalette;
      if (!value) { savingPalette = null; return; }
      pendingPalette = null;
      await run("save_settings", { section: "palette", value })
        .catch((error: unknown) => console.warn("The tab preview choice was not saved; kept for this session", error));
    }
  })();
}

/** The chrome size: the Rust store in the shell app, this window's session elsewhere. */
export function currentChromeSize(): ChromeSize {
  return (backend ? cache?.chrome ?? { size: DEFAULT_CHROME_SIZE } : sessionChrome).size;
}

/** Called with the new chrome size whenever it changes; returns an unsubscribe. */
export function subscribeChromeSize(listener: (size: ChromeSize) => void): () => void {
  chromeListeners.add(listener);
  return () => { chromeListeners.delete(listener); };
}

/**
 * Takes a chrome size already in the store, without saving it again: an EPUB
 * window's opening or re-read, or (in the shell) a change an EPUB window saved.
 * Ignored while this window's own change is still being saved, so a stale read
 * cannot undo it.
 */
export function adoptChromeSize(input: unknown): void {
  if (savingChrome) return;
  const size = normalizeChromeSize(input);
  if (size === currentChromeSize()) return;
  if (backend) cache = { ...(cache ?? { pdfRecolor: DEFAULT_RECOLOR_SETTINGS, idle: DEFAULT_IDLE_SETTINGS, hints: DEFAULT_HINTS, chrome: { size } }), chrome: { size } };
  else sessionChrome = { size };
  for (const listener of [...chromeListeners]) listener(size);
}

/** How a window without the settings backend (an EPUB reader) saves its chrome-size changes; null to stop. */
export function setChromeSessionSaver(saver: ((size: ChromeSize) => Promise<unknown>) | null): void {
  chromeSessionSaver = saver;
}

/** Sets the chrome size (normalized) and saves it; the session keeps it if the save fails. Never changed automatically. */
export function persistChromeSize(input: unknown): ChromeSize {
  const settings: ChromeSettings = { size: normalizeChromeSize(input) };
  const changed = settings.size !== currentChromeSize();
  if (backend) cache = { ...(cache ?? { pdfRecolor: DEFAULT_RECOLOR_SETTINGS, idle: DEFAULT_IDLE_SETTINGS, hints: DEFAULT_HINTS, chrome: settings }), chrome: settings };
  else sessionChrome = settings;
  if (changed) for (const listener of [...chromeListeners]) listener(settings.size);
  const run = backend;
  const saver = chromeSessionSaver;
  const save = run ? (value: ChromeSettings) => run("save_settings", { section: "chrome", value })
    : saver ? (value: ChromeSettings) => saver(value.size) : null;
  if (!save || !changed) return settings.size;
  pendingChrome = settings;
  if (savingChrome) return settings.size;
  savingChrome = (async () => {
    for (;;) {
      const value = pendingChrome;
      if (!value) { savingChrome = null; return; }
      pendingChrome = null;
      await save(value)
        .catch((error: unknown) => console.warn("The chrome size was not saved; kept for this session", error));
    }
  })();
  return settings.size;
}

/** Steps the chrome size (Ctrl+Alt+= / Ctrl+Alt+- / Ctrl+Alt+0). */
export function changeChromeSize(direction: 1 | -1 | 0): ChromeSize {
  return persistChromeSize(stepChromeSize(currentChromeSize(), direction));
}

/** The chrome tokens on a document root: `--clio-chrome-size` and `--clio-chrome-scale` (size / 11). */
export function applyChromeSize(size: number, root: HTMLElement | null = typeof document === "undefined" ? null : document.documentElement): void {
  if (!root) return;
  const normalized = normalizeChromeSize(size);
  root.style.setProperty("--clio-chrome-size", `${normalized}px`);
  root.style.setProperty("--clio-chrome-scale", String(normalized / DEFAULT_CHROME_SIZE));
}

/** Tests only: settles once every queued save has been sent. */
export async function settledSettingsSavesForTests(): Promise<void> {
  while (saving || savingIdle || savingHints || savingChrome || savingPalette) await (saving ?? savingIdle ?? savingHints ?? savingChrome ?? savingPalette);
}

/** Tests only: forget the initialized backend and cache. */
export function resetGlobalSettingsForTests(): void {
  cache = null; initialization = null; backend = null; pendingRecolor = null; saving = null;
  sessionIdle = DEFAULT_IDLE_SETTINGS; pendingIdle = null; savingIdle = null;
  sessionHints = DEFAULT_HINTS; savingHints = null; idleListeners.clear(); recolorListeners.clear();
  sessionChrome = { size: DEFAULT_CHROME_SIZE }; pendingChrome = null; savingChrome = null; chromeListeners.clear(); chromeSessionSaver = null;
  sessionPalette = DEFAULT_PALETTE_SETTINGS; savingPalette = null; pendingPalette = null;
}
