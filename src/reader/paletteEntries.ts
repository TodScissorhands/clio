/**
 * Palette entries as the readers build them: a row to show and what running it
 * does, ranked by the filter (paletteModel.rankEntries).
 */
import { commandAliases } from "./clioIndex";
import { rankEntries } from "./paletteModel";
import type { ReaderCommand } from "./interactions";
import type { PaletteRow } from "./ReaderCommandPalette";

export type PaletteEntry = {
  row: PaletteRow;
  run: () => void;
  /** Shows the choice without keeping it, in a list that previews (livePreview.ts); without it what is saved shows. */
  show?: () => void;
  /** Names the filter matches besides the label (command names, older labels); a matched one shows dim after the name. */
  aliases?: readonly string[];
  /** Names the filter matches and ranks by but never shows (command ids). */
  matchOnly?: readonly string[];
  /** The direct key behind this command, for the one-time "Next time" hint. */
  hint?: { id: string; key: string };
};

/** Filters and ranks entries, marking the matched letters of each label and the alias an entry was found by. */
export function rankPalette(query: string, entries: readonly PaletteEntry[]): PaletteEntry[] {
  if (!query.trim()) return [...entries];
  return rankEntries(query, entries, entry => ({ label: entry.row.label, aliases: entry.aliases, matchOnly: entry.matchOnly }))
    .map(({ item, ranges, alias, aliasRanges }) => ({ ...item, row: { ...item.row, ranges, ...(alias ? { alias, aliasRanges } : {}) } }));
}

/**
 * The names a catalog command is found by. Its `:` alias and its label are
 * aliases (shown when matched); its id and the id with spaces match and rank
 * but never show. A `:` alias that is only the id with spaces (the default
 * for commands without an authored alias) is match-only too; one that is the
 * id itself (`search`) is an authored alias and may show.
 */
export function commandNames(command: ReaderCommand): { aliases: string[]; matchOnly: string[] } {
  const label = (command.label ?? "").replace(/…$/, "");
  const spaced = command.id.replace(/_/g, " ");
  return {
    aliases: [...commandAliases(command).map(alias => alias === spaced && alias !== command.id ? "" : alias), label].filter(Boolean),
    matchOnly: [command.id, spaced],
  };
}

/** The first key of a catalog shortcut ("/ · Ctrl+F" → "/"), or "". */
export function firstKey(shortcut: string): string {
  return shortcut.split(" · ")[0]!.trim();
}
