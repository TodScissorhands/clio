/**
 * Serializable reader state (roadmap item 8).
 *
 * A ReaderSnapshot is a versioned, JSON-only description of "where I am" in a
 * document, used to hand a reader over (detach, replacement). It is not a
 * store: the durable position stays in Rust's reading-positions.json, and
 * preferences stay global (item 10). A snapshot carries no authority: it never
 * names a file, path, session or lease; the shell's canonical path or native
 * lease decides which document it applies to.
 *
 * Search results are not stored (they are rerun from the query), nor are live
 * DOM selections, highlight drafts or bookmark selections (deferred, 8D).
 *
 * parseReaderSnapshot treats its input as untrusted: wrong version, format or
 * required fields give null; out-of-range numbers are clamped; invalid
 * optional sections are dropped; unknown fields are dropped; any authority
 * field, at any depth, rejects the whole snapshot.
 */
import type { FitMode, ViewMode, ZoomState } from "./layout";
import { MAX_ZOOM, MIN_ZOOM } from "./layout";
import type { IndexMode } from "./clioIndex";

export const READER_SNAPSHOT_VERSION = 1;
/** Upper bound on a serialized snapshot, in UTF-8 bytes. */
export const MAX_SNAPSHOT_BYTES = 16 * 1024;
const MAX_TEXT = 1024;
const MAX_HISTORY = 16;
/** Pages are u32 in Rust's reading-position store. */
export const MAX_SNAPSHOT_PAGE = 2 ** 32 - 1;
/** The saved-location CFI pattern FoliateReader accepts on restore. */
const EPUB_CFI = /^epubcfi\(.+\)$/;
/** Keys that would carry document identity or authority; never accepted. */
const AUTHORITY_KEYS = new Set(["path", "canonicalPath", "file", "url", "uri", "sessionId", "session", "nativeId", "lease", "generation"]);

export type ReaderSnapshotPosition =
  | { kind: "pdf"; page: number; offset: number }
  /** `past`: how many pixels past the CFI's passage the page was, true only in the same `layout`. */
  | { kind: "epub"; cfi: string; cfiModel: "foliate-html-v1"; past?: { offset: number; layout: string } };
export type ReaderSnapshotView =
  | { kind: "pdf"; zoom: ZoomState; viewMode: ViewMode; continuous: boolean }
  | { kind: "epub"; flow: "paged" | "continuous" };
export type ReaderSnapshotIndexEntry = { screen: string; query: string; index: number; mode: IndexMode };
export type ReaderSnapshot = {
  version: 1;
  format: "pdf" | "epub";
  position: ReaderSnapshotPosition;
  view: ReaderSnapshotView;
  /** The query and active match; results are rerun on restore. */
  search?: { query: string; active: number };
  index?: { screen: string; query: string; selected: number; mode: IndexMode; history: ReaderSnapshotIndexEntry[] };
};

type Json = Record<string, unknown>;
const object = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const count = (value: unknown) => finite(value) ? Math.max(0, Math.trunc(value)) : null;
const text = (value: unknown) => typeof value === "string" && value.length <= MAX_TEXT ? value : null;
const fitModes: readonly FitMode[] = ["fit-width", "fit-page", "fit-spread"];
const indexModes: readonly IndexMode[] = ["normal", "filter", "command"];
const oneOf = <T extends string>(values: readonly T[], value: unknown): T | null =>
  values.includes(value as T) ? value as T : null;

function hasAuthority(value: unknown, depth = 0): boolean {
  if (depth > 8) return true;
  if (Array.isArray(value)) return value.some(item => hasAuthority(item, depth + 1));
  if (!object(value)) return false;
  return Object.entries(value).some(([key, item]) => AUTHORITY_KEYS.has(key) || hasAuthority(item, depth + 1));
}

function byteLength(value: unknown): number | null {
  try {
    const json = JSON.stringify(value);
    return json === undefined ? null : new TextEncoder().encode(json).length;
  } catch { return null; }
}

function position(format: "pdf" | "epub", value: unknown): ReaderSnapshotPosition | null {
  if (!object(value) || value.kind !== format) return null;
  if (format === "pdf") {
    if (!finite(value.page) || !finite(value.offset)) return null;
    return { kind: "pdf", page: clamp(Math.trunc(value.page), 1, MAX_SNAPSHOT_PAGE), offset: clamp(value.offset, 0, 1) };
  }
  if (typeof value.cfi !== "string" || value.cfi.length > MAX_TEXT || !EPUB_CFI.test(value.cfi)) return null;
  if (value.cfiModel !== "foliate-html-v1") return null;
  const past = object(value.past) ? value.past : null, layout = text(past?.layout);
  return {
    kind: "epub", cfi: value.cfi, cfiModel: "foliate-html-v1",
    ...(past && finite(past.offset) && layout !== null ? { past: { offset: past.offset, layout } } : {}),
  };
}

function zoom(value: unknown): ZoomState | null {
  if (!object(value)) return null;
  if (value.mode === "manual") {
    const basis = oneOf(fitModes, value.basis);
    if (!basis || !finite(value.factor)) return null;
    return { mode: "manual", basis, factor: clamp(value.factor, MIN_ZOOM, MAX_ZOOM) };
  }
  const mode = oneOf(fitModes, value.mode);
  return mode ? { mode } : null;
}

function view(format: "pdf" | "epub", value: unknown): ReaderSnapshotView | null {
  if (!object(value) || value.kind !== format) return null;
  if (format === "pdf") {
    const parsed = zoom(value.zoom), viewMode = oneOf<ViewMode>(["single", "spread"], value.viewMode);
    if (!parsed || !viewMode || typeof value.continuous !== "boolean") return null;
    return { kind: "pdf", zoom: parsed, viewMode, continuous: value.continuous };
  }
  const flow = oneOf(["paged", "continuous"] as const, value.flow);
  return flow ? { kind: "epub", flow } : null;
}

/**
 * Checks a saved view (reading-views.json) as a snapshot's is checked; null
 * means the reader's default. A zoom out of range is damage here, not clamped.
 */
export function parseReaderView<F extends "pdf" | "epub">(format: F, value: unknown): Extract<ReaderSnapshotView, { kind: F }> | null {
  const parsed = view(format, value);
  if (parsed?.kind === "pdf" && parsed.zoom.mode === "manual" && parsed.zoom.factor !== (value as { zoom: { factor: number } }).zoom.factor) return null;
  return parsed as Extract<ReaderSnapshotView, { kind: F }> | null;
}

function search(value: unknown): ReaderSnapshot["search"] | null {
  if (!object(value)) return null;
  const query = text(value.query), active = count(value.active);
  return query === null || active === null ? null : { query, active };
}

function indexEntry(value: unknown): ReaderSnapshotIndexEntry | null {
  if (!object(value)) return null;
  const screen = text(value.screen), query = text(value.query), index = count(value.index), mode = oneOf(indexModes, value.mode);
  return screen === null || query === null || index === null || !mode ? null : { screen, query, index, mode };
}

function index(value: unknown): ReaderSnapshot["index"] | null {
  if (!object(value) || !Array.isArray(value.history) || value.history.length > MAX_HISTORY) return null;
  const screen = text(value.screen), query = text(value.query), selected = count(value.selected), mode = oneOf(indexModes, value.mode);
  const history = value.history.map(indexEntry);
  if (screen === null || query === null || selected === null || !mode || history.some(entry => entry === null)) return null;
  return { screen, query, selected, mode, history: history as ReaderSnapshotIndexEntry[] };
}

/** Validates untrusted input; returns a normalized snapshot or null. */
export function parseReaderSnapshot(value: unknown): ReaderSnapshot | null {
  if (typeof value === "string") {
    if (new TextEncoder().encode(value).length > MAX_SNAPSHOT_BYTES) return null;
    try { value = JSON.parse(value); } catch { return null; }
  } else {
    const size = byteLength(value);
    if (size === null || size > MAX_SNAPSHOT_BYTES) return null;
  }
  if (!object(value) || value.version !== READER_SNAPSHOT_VERSION || hasAuthority(value)) return null;
  const format = oneOf(["pdf", "epub"] as const, value.format);
  if (!format) return null;
  const parsedPosition = position(format, value.position), parsedView = view(format, value.view);
  if (!parsedPosition || !parsedView) return null;
  const snapshot: ReaderSnapshot = { version: 1, format, position: parsedPosition, view: parsedView };
  const parsedSearch = value.search === undefined ? null : search(value.search);
  if (parsedSearch) snapshot.search = parsedSearch;
  const parsedIndex = value.index === undefined ? null : index(value.index);
  if (parsedIndex) snapshot.index = parsedIndex;
  return snapshot;
}

/** Normalizes and serializes; null when the snapshot is invalid or over the size limit. */
export function serializeReaderSnapshot(snapshot: ReaderSnapshot): string | null {
  const parsed = parseReaderSnapshot(snapshot);
  if (!parsed) return null;
  const json = JSON.stringify(parsed);
  return new TextEncoder().encode(json).length > MAX_SNAPSHOT_BYTES ? null : json;
}

/*
 * Restore-side clamps. The parser cannot know the document or the reader's
 * screens; these apply what only the restoring reader knows.
 */

/** Clamps a PDF position to the opened document's page count. */
export function clampPdfPosition(position: { page: number; offset: number }, numPages: number) {
  return { page: clamp(Math.trunc(position.page), 1, Math.max(1, numPages)), offset: clamp(position.offset, 0, 1) };
}

/** Clamps a restored active match to the rerun's result count (0 when there are none). */
export function clampSearchActive(active: number, matchCount: number): number {
  return clamp(Math.trunc(active), 0, Math.max(0, matchCount - 1));
}

/**
 * Checks Index state against the reader's real screens and row counts: an
 * unknown screen falls back to `root` (with no history), history entries for
 * unknown screens are dropped, and every row index is clamped to its screen.
 */
export function clampIndexState(
  index: NonNullable<ReaderSnapshot["index"]>,
  reader: { root: string; screens: readonly string[]; rows: (screen: string) => number },
): NonNullable<ReaderSnapshot["index"]> {
  const known = (screen: string) => screen === reader.root || reader.screens.includes(screen);
  const row = (screen: string, value: number) => clamp(Math.trunc(value), 0, Math.max(0, reader.rows(screen) - 1));
  if (!known(index.screen)) return { screen: reader.root, query: "", selected: 0, mode: index.mode, history: [] };
  return {
    ...index,
    selected: row(index.screen, index.selected),
    history: index.history.filter(entry => known(entry.screen)).map(entry => ({ ...entry, index: row(entry.screen, entry.index) })),
  };
}
