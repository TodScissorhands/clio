/**
 * Palette entries as the readers build them: a row to show and what running it
 * does, ranked by the filter (paletteModel.rankEntries).
 */
import { commandAlias } from "./clioIndex";
import { rankEntries } from "./paletteModel";
import type { ReaderCommand } from "./interactions";
import type { PaletteRow } from "./ReaderCommandPalette";

export type PaletteEntry = {
  row: PaletteRow;
  run: () => void;
  /** Names the filter matches besides the label (command names, older labels). */
  aliases?: readonly string[];
  /** The direct key behind this command, for the one-time "Next time" hint. */
  hint?: { id: string; key: string };
};

/** Filters and ranks entries, marking the matched letters of each label and the alias an entry was found by. */
export function rankPalette(query: string, entries: readonly PaletteEntry[]): PaletteEntry[] {
  if (!query.trim()) return [...entries];
  return rankEntries(query, entries, entry => ({ label: entry.row.label, aliases: entry.aliases }))
    .map(({ item, ranges, alias, aliasRanges }) => ({ ...item, row: { ...item.row, ranges, ...(alias ? { alias, aliasRanges } : {}) } }));
}

/** The names a catalog command is found by: its `:` alias, its id and its label. */
export function commandAliases(command: ReaderCommand): string[] {
  const label = (command.label ?? "").replace(/…$/, "");
  return [commandAlias(command), command.id, command.id.replace(/_/g, " "), label].filter(Boolean);
}

/** The first key of a catalog shortcut ("/ · Ctrl+F" → "/"), or "". */
export function firstKey(shortcut: string): string {
  return shortcut.split(" · ")[0]!.trim();
}
