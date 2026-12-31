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
import { isIdleStyle, readIdleTheme } from "../ambient/idle/options";
import type { IdleStyle, IdleTheme } from "../ambient/idle/options";

// Only keys whose last writer has moved to Rust. Rust records each key per
// origin, so the EPUB key (added in 10C, once session readers stopped writing
// it) is still imported once.
export const LOCAL_SETTINGS_KEYS = ["clio:pdf-recolor-settings", "clio:epub-reading-preferences"] as const;

export type SettingsBackend = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

/** The requested idle screen (Motion v1): shown when no book is open. */
export type IdleScreenSettings = { enabled: boolean; style: IdleStyle; theme: IdleTheme };
export const DEFAULT_IDLE_SETTINGS: IdleScreenSettings = { enabled: true, style: "contours", theme: "steel" };

/** Mirrors `normalize_idle` in Rust: read as unknown, each field falls back on its own; a removed theme becomes its nearest one. */
export function normalizeIdleSettings(input: unknown): IdleScreenSettings {
  const value = (typeof input === "object" && input !== null && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  return {
    enabled: typeof value.enabled === "boolean" ? value.enabled : DEFAULT_IDLE_SETTINGS.enabled,
    style: isIdleStyle(value.style) ? value.style : DEFAULT_IDLE_SETTINGS.style,
    theme: readIdleTheme(value.theme, DEFAULT_IDLE_SETTINGS.theme),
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
/**
 * Light/dark (`i`, the palette's Light/dark): "system" follows the desktop,
 * live, until the first toggle stores "light" or "dark"; then Clio always opens
 * in that choice. One app-wide choice, kept beside the size as `chrome.appearance`.
 */
export const APPEARANCES = ["system", "light", "dark"] as const;
export type Appearance = (typeof APPEARANCES)[number];
export type ChromeSettings = { size: ChromeSize; appearance: Appearance };
/** A partial chrome save: Rust merges it into the stored section. */
export type ChromeSettingsPatch = Partial<ChromeSettings>;
export const DEFAULT_CHROME_SETTINGS: ChromeSettings = { size: DEFAULT_CHROME_SIZE, appearance: "system" };

/** Mirrors `normalize_chrome_size` in Rust: a number goes to the nearest step (the smaller on a tie); anything else is 11. */
export function normalizeChromeSize(input: unknown): ChromeSize {
  if (typeof input !== "number" || !Number.isFinite(input)) return DEFAULT_CHROME_SIZE;
  let best: ChromeSize = CHROME_SIZES[0];
  for (const size of CHROME_SIZES) if (Math.abs(size - input) < Math.abs(best - input)) best = size;
  return best;
}

/** Mirrors the appearance rule of `normalize_chrome` in Rust: one of APPEARANCES, anything else "system". */
export function normalizeAppearance(input: unknown): Appearance {
  return typeof input === "string" && (APPEARANCES as readonly string[]).includes(input) ? input as Appearance : "system";
}

/** Mirrors `normalize_chrome` in Rust. */
export function normalizeChromeSettings(input: unknown): ChromeSettings {
  const value = (typeof input === "object" && input !== null && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  return { size: normalizeChromeSize(value.size), appearance: normalizeAppearance(value.appearance) };
}

/** Whether Clio shows dark: the stored choice, or with "system" the desktop's (`prefers-color-scheme: dark`). */
export function resolveNightMode(appearance: Appearance, prefersDark: boolean): boolean {
  return appearance === "system" ? prefersDark : appearance === "dark";
}

/** What the next Light/dark press stores: the opposite of what shows now. */
export function toggledAppearance(appearance: Appearance, prefersDark: boolean): Appearance {
  return resolveNightMode(appearance, prefersDark) ? "light" : "dark";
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

/**
 * Where a native EPUB opens: its own window (the default) or inside the main
 * window over the PDF tabs. Mirrors `EPUB_PLACEMENTS` in Rust. Only the shell
 * saves it; it applies to the next EPUB opened.
 */
export const EPUB_PLACEMENTS = ["window", "main"] as const;
export type EpubPlacement = typeof EPUB_PLACEMENTS[number];
export type WorkspaceSettings = { epubPlacement: EpubPlacement };
export const DEFAULT_WORKSPACE_SETTINGS: WorkspaceSettings = { epubPlacement: "main" };

/** Mirrors `normalize_workspace` in Rust. */
export function normalizeWorkspaceSettings(input: unknown): WorkspaceSettings {
  const value = (typeof input === "object" && input !== null && !Array.isArray(input) ? input : {}) as Record<string, unknown>;
  const placement = EPUB_PLACEMENTS.find(candidate => candidate === value.epubPlacement);
  return { epubPlacement: placement ?? DEFAULT_WORKSPACE_SETTINGS.epubPlacement };
}

type Cache = { pdfRecolor: PdfRecolorSettings; idle: IdleScreenSettings; hints: InterfaceHints; chrome: ChromeSettings; palette?: PaletteSettings; workspace?: WorkspaceSettings };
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
// Workspace choices: session-only outside the app.
let sessionWorkspace: WorkspaceSettings = DEFAULT_WORKSPACE_SETTINGS;
let savingWorkspace: Promise<void> | null = null;
let pendingWorkspace: WorkspaceSettings | null = null;
// Chrome size and appearance. An EPUB window (no settings backend) starts from
// its opening and saves its changes through its own session (`setChromeSessionSaver`).
let sessionChrome: ChromeSettings = DEFAULT_CHROME_SETTINGS;
let chromeSessionSaver: ((patch: ChromeSettingsPatch) => Promise<unknown>) | null = null;
let pendingChrome: ChromeSettingsPatch | null = null;
let savingChrome: Promise<void> | null = null;
const chromeListeners = new Set<(size: ChromeSize) => void>();
const appearanceListeners = new Set<(appearance: Appearance) => void>();
const idleListeners = new Set<(settings: IdleScreenSettings) => void>();
// Shown, never saved (previewIdleSettings).
let idlePreview: IdlePreview | null = null;
const idlePreviewListeners = new Set<() => void>();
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
      const loaded = await run("load_settings") as { pdfRecolor?: unknown; idle?: unknown; hints?: unknown; chrome?: unknown; palette?: unknown; workspace?: unknown; warning?: string };
      if (loaded.warning) console.warn(loaded.warning);
      cache = { pdfRecolor: normalizeRecolorSettings(loaded.pdfRecolor), idle: normalizeIdleSettings(loaded.idle), hints: normalizeHints(loaded.hints), chrome: normalizeChromeSettings(loaded.chrome), palette: normalizePaletteSettings(loaded.palette), workspace: normalizeWorkspaceSettings(loaded.workspace) };
    } catch (error) {
      console.warn("Settings unavailable; using this window's old values for the session", error);
      cache = { pdfRecolor: loadRecolorSettings(), idle: DEFAULT_IDLE_SETTINGS, hints: DEFAULT_HINTS, chrome: DEFAULT_CHROME_SETTINGS };
    }
    // The idle screen and the metal ramp mount before the store loads and read
    // the defaults: hand them the loaded settings (nothing is saved).
    const idle = cache.idle;
    for (const listener of [...idleListeners]) listener({ ...idle });
    // Light/dark followed the desktop until now: hand over the stored choice.
    const appearance = cache.chrome.appearance;
    for (const listener of [...appearanceListeners]) listener(appearance);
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
  cache = { ...(cache ?? { pdfRecolor: normalized, idle: DEFAULT_IDLE_SETTINGS, hints: DEFAULT_HINTS, chrome: DEFAULT_CHROME_SETTINGS }), pdfRecolor: normalized };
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

/** What the idle lists show without saving: `metal` (a Colors choice) also shows in the chrome over a book, which else has the book's colour. */
export type IdlePreview = { settings: IdleScreenSettings; metal: boolean };

/** The idle settings on screen: the ones previewed, if any, else the requested ones. */
export function shownIdleSettings(): IdleScreenSettings {
  return idlePreview ? { ...idlePreview.settings } : currentIdleSettings();
}

/** The preview on screen, or null. */
export function currentIdlePreview(): IdlePreview | null {
  return idlePreview;
}

/** Shows idle settings without saving them, until null, another preview or a save. Only the shell's art and chrome follow it. */
export function previewIdleSettings(preview: IdlePreview | null): void {
  idlePreview = preview && { settings: normalizeIdleSettings(preview.settings), metal: preview.metal };
  for (const listener of [...idlePreviewListeners]) listener();
}

/** Called whenever the idle settings on screen may have changed: previewed, put back or saved. */
export function subscribeShownIdleSettings(listener: () => void): () => void {
  const unsubscribe = subscribeIdleSettings(listener);
  idlePreviewListeners.add(listener);
  return () => { unsubscribe(); idlePreviewListeners.delete(listener); };
}

/**
 * Saves the requested idle screen settings (the palette's idle lists), which
 * ends a preview. The session keeps them even if the save fails.
 */
export function persistIdleSettings(settings: unknown): void {
  const normalized = normalizeIdleSettings(settings);
  idlePreview = null;
  if (backend) cache = { ...(cache ?? { pdfRecolor: DEFAULT_RECOLOR_SETTINGS, idle: normalized, hints: DEFAULT_HINTS, chrome: DEFAULT_CHROME_SETTINGS }), idle: normalized };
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
  cache = { ...(cache ?? { pdfRecolor: DEFAULT_RECOLOR_SETTINGS, idle: DEFAULT_IDLE_SETTINGS, hints, chrome: DEFAULT_CHROME_SETTINGS }), hints };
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
  cache = { ...(cache ?? { pdfRecolor: DEFAULT_RECOLOR_SETTINGS, idle: DEFAULT_IDLE_SETTINGS, hints: DEFAULT_HINTS, chrome: DEFAULT_CHROME_SETTINGS }), palette: settings };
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

/** Workspace choices: the Rust store in the app, the session's elsewhere. */
export function currentWorkspaceSettings(): WorkspaceSettings {
  return { ...(backend ? cache?.workspace ?? DEFAULT_WORKSPACE_SETTINGS : sessionWorkspace) };
}

/** Sets where the next EPUB opens and saves it; a failed save keeps it for the session. */
export function setEpubPlacement(epubPlacement: EpubPlacement): void {
  const settings: WorkspaceSettings = { epubPlacement };
  if (!backend) { sessionWorkspace = settings; return; }
  cache = { ...(cache ?? { pdfRecolor: DEFAULT_RECOLOR_SETTINGS, idle: DEFAULT_IDLE_SETTINGS, hints: DEFAULT_HINTS, chrome: DEFAULT_CHROME_SETTINGS }), workspace: settings };
  pendingWorkspace = settings;
  if (savingWorkspace) return;
  const run = backend;
  savingWorkspace = (async () => {
    for (;;) {
      const value = pendingWorkspace;
      if (!value) { savingWorkspace = null; return; }
      pendingWorkspace = null;
      await run("save_settings", { section: "workspace", value })
        .catch((error: unknown) => console.warn("The EPUB window choice was not saved; kept for this session", error));
    }
  })();
}

function currentChrome(): ChromeSettings {
  return backend ? cache?.chrome ?? DEFAULT_CHROME_SETTINGS : sessionChrome;
}

/** Sets the chrome section in this window and tells the listeners of what changed. */
function setChrome(next: ChromeSettings): void {
  const previous = currentChrome();
  if (backend) cache = { ...(cache ?? { pdfRecolor: DEFAULT_RECOLOR_SETTINGS, idle: DEFAULT_IDLE_SETTINGS, hints: DEFAULT_HINTS, chrome: next }), chrome: next };
  else sessionChrome = next;
  if (next.size !== previous.size) for (const listener of [...chromeListeners]) listener(next.size);
  if (next.appearance !== previous.appearance) for (const listener of [...appearanceListeners]) listener(next.appearance);
}

/**
 * Saves a chrome change: the shell through the store, an EPUB window through its
 * session. One save in flight; changes made meanwhile are merged into the next.
 */
function saveChrome(patch: ChromeSettingsPatch): void {
  const run = backend;
  const saver = chromeSessionSaver;
  const save = run ? (value: ChromeSettingsPatch) => run("save_settings", { section: "chrome", value })
    : saver ? (value: ChromeSettingsPatch) => saver(value) : null;
  if (!save) return;
  pendingChrome = { ...pendingChrome, ...patch };
  if (savingChrome) return;
  savingChrome = (async () => {
    for (;;) {
      const value = pendingChrome;
      if (!value) { savingChrome = null; return; }
      pendingChrome = null;
      await save(value)
        .catch((error: unknown) => console.warn("The chrome settings were not saved; kept for this session", error));
    }
  })();
}

/** The chrome size: the Rust store in the shell app, this window's session elsewhere. */
export function currentChromeSize(): ChromeSize {
  return currentChrome().size;
}

/** Light/dark as stored: the Rust store in the shell app, this window's session elsewhere. */
export function currentAppearance(): Appearance {
  return currentChrome().appearance;
}

/** Called with the new chrome size whenever it changes; returns an unsubscribe. */
export function subscribeChromeSize(listener: (size: ChromeSize) => void): () => void {
  chromeListeners.add(listener);
  return () => { chromeListeners.delete(listener); };
}

/** Called with the new appearance whenever it changes (also when the store loads); returns an unsubscribe. */
export function subscribeAppearance(listener: (appearance: Appearance) => void): () => void {
  appearanceListeners.add(listener);
  return () => { appearanceListeners.delete(listener); };
}

/**
 * Takes a chrome section already in the store, without saving it again: an EPUB
 * window's opening or re-read, or (in the shell) a change an EPUB window saved
 * (`chrome-changed`). Fields it lacks are kept. Ignored while this window's own
 * change is still being saved, so a stale read cannot undo it.
 */
export function adoptChromeSettings(input: unknown): void {
  if (savingChrome || typeof input !== "object" || input === null || Array.isArray(input)) return;
  const value = input as Record<string, unknown>;
  const current = currentChrome();
  setChrome({
    size: value.size === undefined ? current.size : normalizeChromeSize(value.size),
    appearance: value.appearance === undefined ? current.appearance : normalizeAppearance(value.appearance),
  });
}

/** Takes a chrome size already in the store, without saving it again (see adoptChromeSettings). */
export function adoptChromeSize(input: unknown): void {
  adoptChromeSettings({ size: normalizeChromeSize(input) });
}

/** How a window without the settings backend (an EPUB reader) saves its chrome changes; null to stop. */
export function setChromeSessionSaver(saver: ((patch: ChromeSettingsPatch) => Promise<unknown>) | null): void {
  chromeSessionSaver = saver;
}

/** Sets the chrome size (normalized) and saves it, keeping the stored appearance; the session keeps it if the save fails. Never changed automatically. */
export function persistChromeSize(input: unknown): ChromeSize {
  const size = normalizeChromeSize(input);
  if (size === currentChromeSize()) return size;
  setChrome({ ...currentChrome(), size });
  saveChrome({ size });
  return size;
}

/** Stores Light/dark (normalized) and saves it, keeping the stored size; the session keeps it if the save fails. */
export function persistAppearance(input: unknown): Appearance {
  const appearance = normalizeAppearance(input);
  if (appearance === currentAppearance()) return appearance;
  setChrome({ ...currentChrome(), appearance });
  saveChrome({ appearance });
  return appearance;
}

/** The Light/dark toggle: stores the opposite of what shows now, given the desktop's preference. */
export function toggleAppearance(prefersDark: boolean): Appearance {
  return persistAppearance(toggledAppearance(currentAppearance(), prefersDark));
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
  while (saving || savingIdle || savingHints || savingChrome || savingPalette || savingWorkspace) await (saving ?? savingIdle ?? savingHints ?? savingChrome ?? savingPalette ?? savingWorkspace);
}

/** Tests only: forget the initialized backend and cache. */
export function resetGlobalSettingsForTests(): void {
  cache = null; initialization = null; backend = null; pendingRecolor = null; saving = null;
  sessionIdle = DEFAULT_IDLE_SETTINGS; pendingIdle = null; savingIdle = null; idlePreview = null; idlePreviewListeners.clear();
  sessionHints = DEFAULT_HINTS; savingHints = null; idleListeners.clear(); recolorListeners.clear();
  sessionChrome = DEFAULT_CHROME_SETTINGS; pendingChrome = null; savingChrome = null; chromeListeners.clear(); appearanceListeners.clear(); chromeSessionSaver = null;
  sessionPalette = DEFAULT_PALETTE_SETTINGS; savingPalette = null; pendingPalette = null;
  sessionWorkspace = DEFAULT_WORKSPACE_SETTINGS; savingWorkspace = null; pendingWorkspace = null;
}
