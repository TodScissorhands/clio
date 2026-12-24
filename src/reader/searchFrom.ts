/**
 * Search from where reading is, for both readers: the first match at or after
 * here, wrapping to the start of the book, and its true number.
 *
 * The book is searched section by section (PDF pages, EPUB sections):
 *   1. from here on, until a match: the reader goes to it at once;
 *   2. the sections before here: once they are known, so is its number;
 *   3. the rest, while the total still grows.
 * Nothing found from here on: the first match of the book is the one, number 1.
 */
export class SearchFrom<T> {
  /** The match to go to, as soon as it is known. */
  target: T | null = null;
  private readonly found = new Map<number, T[]>();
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

  /** The matches of one searched section, in its reading order (none is a result too). */
  add(section: number, matches: readonly T[]): void {
    this.searched.add(section);
    if (matches.length) this.found.set(section, [...matches]);
    if (this.target !== null) return;
    const place = this.sections.indexOf(section);
    // Any other section: after here, or (wrapped) the first match of the book.
    this.target = (place === this.start ? matches.find(match => !this.isBefore(match)) : matches[0]) ?? null;
    if (this.target === null && this.complete) this.target = this.matches()[0] ?? null;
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

/** The footer's words for a search, the same in both readers. */
export function searchStatus(state: { searched: boolean; searching: boolean; numbered: boolean; active: number; total: number }): string {
  if (state.total && state.numbered) return `${state.active + 1} / ${state.total} matches`;
  if (state.searching) return "Searching…";
  return state.searched ? "No matches" : "";
}
