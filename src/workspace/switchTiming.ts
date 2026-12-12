/**
 * Dev-only tab switch timing: key handled -> slot shown -> first visible page
 * rendered, tagged "awake" (the target had a live reader) or "wake" (it was
 * asleep and reopens). Logged with console.debug.
 *
 * Off unless the build is a development build and
 * `localStorage["clio.tabTiming"] === "1"`; production builds drop the body.
 */
import type { TabId } from "./tabs";

export type SwitchKind = "awake" | "wake";

type Pending = { tabId: TabId; kind: SwitchKind; picture: boolean; start: number; shown: number | null };

let pending: Pending | null = null;

function enabled(): boolean {
  if (!import.meta.env.DEV) return false;
  try { return globalThis.localStorage?.getItem("clio.tabTiming") === "1"; } catch { return false; }
}

/** A tab key was handled and is switching to `tabId`; `picture`: it has a picture to show while waking. */
export function beginSwitch(tabId: TabId, kind: SwitchKind, picture: boolean): void {
  if (!enabled()) return;
  pending = { tabId, kind, picture, start: performance.now(), shown: null };
}

/** The slot of `tabId` is the shown slot in the DOM. */
export function markShown(tabId: TabId | null): void {
  if (!pending || pending.tabId !== tabId || pending.shown !== null) return;
  pending.shown = performance.now();
  // A live reader keeps its visible page: it is on screen with the next frame.
  if (pending.kind === "awake") {
    const current = pending;
    requestAnimationFrame(() => { if (pending === current) finish(current); });
  }
}

/** The first page of `tabId`'s reader has rendered. */
export function markPainted(tabId: TabId | null): void {
  if (pending && pending.tabId === tabId && pending.shown !== null) finish(pending);
}

function finish(entry: Pending): void {
  pending = null;
  const shown = (entry.shown ?? entry.start) - entry.start;
  const painted = performance.now() - entry.start;
  const picture = entry.kind === "wake" && entry.picture;
  console.debug(`[clio:tab-switch] ${entry.kind}${picture ? " +picture" : ""} shown=${shown.toFixed(1)}ms painted=${painted.toFixed(1)}ms`,
    { kind: entry.kind, picture, shown, painted });
}
