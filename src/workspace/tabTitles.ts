/**
 * Tab titles for the footer (docs/DESIGN.md, Document tabs). A tab's name is
 * its file name; the footer shows it without the extension. The short title
 * is its first words, up to about 24 characters, so the footer stays calm; the
 * full title shows in the whisper after a switch.
 */

/** How long the whisper keeps the full title after a switch before the short title comes back. */
export const WHISPER_MS = 1000;

/** Short titles stop at the word that would pass this many characters. */
export const SHORT_TITLE_LIMIT = 24;

/** The tab name without its extension, with separators read as spaces. */
export function fullTitle(name: string): string {
  const bare = name.replace(/\.(pdf|epub)$/i, "");
  const spaced = bare.replace(/[_]+/g, " ").replace(/\s+/g, " ").trim();
  return spaced || name;
}

/** The first words of the full title, up to SHORT_TITLE_LIMIT characters; one long word is cut with an ellipsis. */
export function shortTitle(name: string): string {
  return shortened(fullTitle(name));
}

/** A tab, a closed tab or a switcher entry: its file name and, if known, its book's own title. */
export type Named = { name: string; title?: string | null };

/**
 * How a tab is named everywhere (footer, whisper, lists, previews, window
 * title, messages): the book's own title as it is, else the file name
 * without its extension and with separators read as spaces. Only file names
 * are cleaned: a real title keeps a `.epub` ending and its underscores.
 */
export function tabFullTitle(tab: Named): string {
  return tab.title || fullTitle(tab.name);
}

/** The short form of tabFullTitle. */
export function tabShortTitle(tab: Named): string {
  return shortened(tabFullTitle(tab));
}

/** `full` cut to its first words, up to SHORT_TITLE_LIMIT characters. */
export function shortened(full: string): string {
  if (full.length <= SHORT_TITLE_LIMIT) return full;
  let short = "";
  for (const word of full.split(" ")) {
    const next = short ? `${short} ${word}` : word;
    if (next.length > SHORT_TITLE_LIMIT) break;
    short = next;
  }
  // Drop a trailing joiner such as "-", "," or "and".
  short = short.replace(/[\s,;:–—-]+$/, "");
  return short || `${full.slice(0, SHORT_TITLE_LIMIT - 1)}…`;
}
