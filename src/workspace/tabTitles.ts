/**
 * Tab titles for the footer (docs/DESIGN.md, Document tabs). A tab's name is
 * its file name; the footer shows it without the extension. The short title
 * is its first words, up to about 24 characters, so the footer stays calm; the
 * full title shows in the whisper after a switch.
 */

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
  const full = fullTitle(name);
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

/** Two initials for a tab when the Alt list runs out of room. */
export function titleInitials(name: string): string {
  const words = fullTitle(name).split(/[\s-]+/).filter(word => /[\p{L}\p{N}]/u.test(word));
  const letters = words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? name).slice(0, 2);
  return letters.toUpperCase();
}
