import type { FooterMessage } from "./footerMessages";

/**
 * Search from where reading is, for both readers: the first match at or after
 * here, wrapping to the start of the book, and its true number.
 *
 * The book is searched section by section (PDF pages, EPUB sections):
 *   1. from here on, until a match: the reader goes to it at once;
 *   2. the sections before here: once they are known, so is its number;
 *   3. the rest, while the total still grows.
 * Nothing found from here on: the first match of the book is the one, number 1.
 *
 * The matches are those at the start of a word (wordStart.ts). A book with none
 * at all has the matches inside words instead, from the same place.
 */
export class SearchFrom<T> {
  /** The match to go to, as soon as it is known. */
  target: T | null = null;
  private readonly found = new Map<number, T[]>();
  /** The matches inside words, kept until one at the start of a word is found. */
  private readonly inside = new Map<number, T[]>();
  private readonly searched = new Set<number>();
  /** The place of here's section in `sections`. */
  private readonly start: number;

  /**
   * `sections`: the searchable ones in book order. `here`: the section being
   * read. `isBefore`: whether a match of that section lies before here.
   */
  constructor(private readonly sections: readonly number[], here: number, private readonly isBefore: (match: T) => boolean) {
    const start = sections.findIndex(section => section >= here);
    this.start = start < 0 ? sections.length : start;
  }

  /** The sections in the order to search them; read lazily, as `add` reports each one's matches. */
  *order(): Generator<number, void, undefined> {
    let next = this.start;
    while (next < this.sections.length && this.target === null) yield this.sections[next++]!;
    for (let index = 0; index < this.start; index++) yield this.sections[index]!;
    while (next < this.sections.length) yield this.sections[next++]!;
  }

  /** The matches of one searched section, in its reading order (none is a result too): at the start of a word, and inside one. */
  add(section: number, matches: readonly T[], inside: readonly T[] = []): void {
    this.searched.add(section);
    if (matches.length) this.found.set(section, [...matches]);
    if (this.found.size) this.inside.clear();
    else if (inside.length) this.inside.set(section, [...inside]);
    if (this.target !== null) return;
    this.target = this.firstIn(section, matches);
    if (this.target !== null || !this.complete) return;
    if (!this.found.size) {
      for (const [other, words] of this.inside) this.found.set(other, words);
      this.inside.clear();
      for (const other of this.sections.slice(this.start)) if ((this.target = this.firstIn(other, this.found.get(other) ?? [])) !== null) return;
    }
    this.target = this.matches()[0] ?? null;
  }

  /** A section's match to go to: in here's the first from here on, in any other (after here, or wrapped) its first. */
  private firstIn(section: number, matches: readonly T[]): T | null {
    return (section === this.sections[this.start] ? matches.find(match => !this.isBefore(match)) : matches[0]) ?? null;
  }

  get complete(): boolean { return this.searched.size === this.sections.length; }

  /** The matches known so far, in book order. */
  matches(): T[] {
    return this.sections.flatMap(section => this.found.get(section) ?? []);
  }

  /** Whether the target's place among `matches()` is its true number: every section before it is known. */
  get numbered(): boolean {
    if (this.target === null) return this.complete;
    for (const section of this.sections) {
      if (!this.searched.has(section)) return false;
      if (this.found.get(section)?.includes(this.target)) return true;
    }
    return false;
  }

  /** What the reader shows now: the known matches and the target's index among them (-1: none yet). */
  view(): { matches: T[]; active: number; numbered: boolean } {
    const matches = this.matches();
    return { matches, active: this.target === null ? -1 : matches.indexOf(this.target), numbered: this.numbered };
  }
}

/**
 * The match one step from `active`, wrapping; null while it is not known yet
 * (the search still runs and the step leaves the matches found so far).
 */
export function stepMatch(active: number, direction: number, known: number, complete: boolean): number | null {
  if (!known) return null;
  const next = active + direction;
  if (next >= 0 && next < known) return next;
  return complete ? (next + known) % known : null;
}

type SearchState = { searched: boolean; searching: boolean; numbered: boolean; active: number; total: number };

/** The footer's words for a search beside its input, the same in both readers. */
export function searchStatus(state: SearchState): string {
  if (state.total && state.numbered) return `${state.active + 1} / ${state.total} matches`;
  if (state.searching) return "Searching…";
  return state.searched ? "No matches" : "";
}

/** A search word in a message stops at this many characters. */
export const SEARCH_WORD_LIMIT = 24;

/** The same as a message while reading, where the word searched for is not on screen and `n` works. */
export function searchMessage(state: SearchState, word: string): FooterMessage | null {
  const letters = [...word.replace(/\s+/g, " ").trim()];
  const named = `for “${letters.length > SEARCH_WORD_LIMIT ? `${letters.slice(0, SEARCH_WORD_LIMIT - 1).join("").trimEnd()}…` : letters.join("")}”`;
  if (state.total && state.numbered) return { text: `${state.active + 1} / ${state.total}`, detail: `matches ${named} · n next` };
  const text = searchStatus(state);
  return text ? { text, detail: named } : null;
}
