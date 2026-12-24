/**
 * Which matches a search shows, for both readers: those at the start of a word.
 * "hell" finds hell, hello and hell-bent, not shell; a hyphen, an apostrophe, a
 * quote, a dash or any other sign that is no letter or digit ends a word, so
 * "shell" finds star-shells. A book with none shows the matches inside words
 * instead (SearchFrom.add), as a PDF with badly spaced text needs.
 */

/** Scripts written without spaces between words: a match may start at any letter. */
const UNSPACED = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Bopomofo}\p{scx=Yi}\p{scx=Thai}\p{scx=Lao}\p{scx=Khmer}\p{scx=Myanmar}\p{scx=Tibetan}]/u;
const WORD = /[\p{L}\p{N}]/u;
/** Signs within a word: combining marks, soft hyphens and joiners (a zero-width space does end a word). */
const WITHIN = /(?:(?!\u200b)[\p{M}\p{Cf}])+$/u;

/** How much text before a match the rule may need. */
export const BEFORE_LENGTH = 32;

/** Whether a match of `query` begins a word, given the text right before it (its last BEFORE_LENGTH characters are enough). */
export function startsWord(before: string, query: string): boolean {
  const first = [...query][0] ?? "";
  if (!WORD.test(first) || UNSPACED.test(first)) return true;
  const last = [...before.slice(-BEFORE_LENGTH).replace(WITHIN, "")].pop() ?? "";
  return !WORD.test(last) || UNSPACED.test(last);
}
