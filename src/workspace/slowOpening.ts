/**
 * Saying that something is opening (docs/DESIGN.md, Opening): a document that
 * has not appeared OPENING_NOTICE_MS after it was chosen, or after its
 * sleeping tab was picked, is named in the footer until it does. The current
 * document stays on screen meanwhile. A fast open shows nothing.
 */
import { useEffect, useState } from "react";
import type { TabId } from "./tabs";
import type { ReaderSlot } from "./useWorkspaceTabs";

export const OPENING_NOTICE_MS = 150;

/** The PDF being opened under acquisition `generation` in the reader on screen or in a new tab: its file name. A tab's wake is `tabWaits`. */
export function openingSlot(slots: readonly ReaderSlot[], activeId: TabId | null, generation: number): string | null {
  const slot = slots.find(({ request, wakeGeneration, role, tabId }) => request?.generation === generation
    && wakeGeneration !== generation && (role !== "tab" || tabId === activeId));
  return slot?.request?.source.name ?? null;
}

/**
 * Whether the active tab has not appeared yet: another page is on screen
 * (`screenTab`), or its own reader has painted nothing and shows no picture of
 * it. A sleeping tab whose picture shows has appeared.
 */
export function tabWaits(activeId: TabId, screenTab: TabId | null, slots: readonly ReaderSlot[]): boolean {
  if (screenTab !== activeId) return true;
  const slot = slots.find(({ role, tabId }) => role === "tab" && tabId === activeId);
  // An EPUB tab on screen has no slot; a failed wake is no longer opening.
  if (!slot || slot.painted || (!slot.committed && slot.wakeGeneration === null && slot.request === null)) return false;
  return slot.picture === null || !!slot.outgoing;
}

/** `title` once it has been opening for OPENING_NOTICE_MS; `key` tells one open from the next. */
export function useSlowOpening(title: string | null, key: number): string | null {
  const [slow, setSlow] = useState<number | null>(null);
  const opening = title !== null;
  useEffect(() => {
    if (!opening) return;
    const timer = window.setTimeout(() => setSlow(key), OPENING_NOTICE_MS);
    return () => { window.clearTimeout(timer); setSlow(null); };
  }, [opening, key]);
  return opening && slow === key ? title : null;
}
