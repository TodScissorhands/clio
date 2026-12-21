/**
 * The palette's EPUB window list (docs/DESIGN.md, Commands and focus): where
 * the next EPUB opens, its own window or inside the main window. Pure: each
 * entry says what it shows and the placement it saves; the reader runs it
 * with setEpubPlacement. A book already open stays where it is.
 */
import type { EpubPlacement } from "../settings/globalSettings";

export type EpubPlacementEntry = { key: string; label: string; current: boolean; placement: EpubPlacement };

/** What typing finds the EPUB window list by, besides its label. */
export const EPUB_WINDOW_ALIASES = ["epub", "open epub in main window", "own window", "main window", "epub placement"];

/** The dim value on the EPUB window row: where EPUBs open now. */
export function epubPlacementName(placement: EpubPlacement): string {
  return placement === "main" ? "main" : "own";
}

/** The EPUB window list: Own window, then Main window, the current one marked. */
export function epubPlacementEntries(placement: EpubPlacement): EpubPlacementEntry[] {
  return [
    { key: "epub-window:window", label: "Own window", current: placement === "window", placement: "window" },
    { key: "epub-window:main", label: "Main window", current: placement === "main", placement: "main" },
  ];
}
