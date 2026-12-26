/**
 * The footer tab list (docs/DESIGN.md, Document tabs): a terminal-style
 * window list that always fits on one line. Pure: the component measures with
 * a canvas set to the footer's font and renders the plan as returned.
 *
 * Each named tab is `n:name` plus a flag: n is its position, name its short
 * title in lowercase hyphen form (cut at 12 characters), or its full title
 * when lit (cut at 30), which the component fills like the palette's row. Up to nine tabs every tab is named; past nine, or when
 * nine do not fit, the lit tab and its nearest neighbours are named and the
 * tabs beyond fold into one range at each edge (`‹1-31`, `40-64›`).
 */
import { fullTitle, shortTitle, tabFullTitle, tabShortTitle } from "./tabTitles";
import type { Named } from "./tabTitles";

/** A tab's name in the list is cut to this many characters, the ellipsis included. */
export const LIST_NAME_LIMIT = 12;
/** The lit tab's full title is cut to this many characters, the ellipsis included. */
export const LIST_LIT_NAME_LIMIT = 30;
/** Up to this many tabs (Alt+1–9) every tab is named. */
export const LIST_NAME_ALL = 9;
/** Text whose width is the space between two items: two character widths. */
export const LIST_GAP_TEXT = "00";

/** Lowercase, with every run of spaces and punctuation turned into one `-`. */
export function hyphenForm(title: string): string {
  return title.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");
}

/** `text` cut to `limit` characters (code points), ending in `…` when cut. */
export function cutName(text: string, limit: number): string {
  const characters = Array.from(text);
  if (characters.length <= limit) return text;
  return `${characters.slice(0, limit - 1).join("").replace(/-+$/, "")}…`;
}

/** A tab's name in the list: its short title (or full title when `full`) in hyphen form, cut. */
export function listName(name: string | Named, full: boolean): string {
  const title = typeof name === "string" ? (full ? fullTitle(name) : shortTitle(name)) : (full ? tabFullTitle(name) : tabShortTitle(name));
  const form = hyphenForm(title) || title.toLowerCase();
  return cutName(form, full ? LIST_LIT_NAME_LIMIT : LIST_NAME_LIMIT);
}

/** The position label before a name: `n:`, counted from 1. */
export function listNumber(index: number): string {
  return `${index + 1}:`;
}

export type TabFlag = "-" | "";

/** A named tab in the list. `active`: the tab on screen, which keeps one character's room after its name, where the `-` comes when it is left. */
export type ListTab = { index: number; number: string; name: string; flag: TabFlag; active: boolean; lit: boolean };
/** Folded tabs `from` to `to` (indexes, inclusive) at one edge. */
export type ListRange = { from: number; to: number; text: string };
export type TabListPlan = { start: ListRange | null; tabs: ListTab[]; end: ListRange | null };

/** A range's text: `‹1-31` or `‹1` at the start, `40-64›` or `64›` at the end. */
export function rangeText(from: number, to: number, side: "start" | "end"): string {
  const span = from === to ? `${from + 1}` : `${from + 1}-${to + 1}`;
  return side === "start" ? `‹${span}` : `${span}›`;
}

/** The whole text of a named tab, as it is measured. */
export function listTabText(tab: ListTab): string {
  return tab.number + tab.name + (tab.active ? " " : tab.flag);
}

export type TabListInput = {
  /** Tabs in tab order: file names, or tabs with their book titles. */
  names: readonly (string | Named)[];
  /** The lit tab: the active tab, or the selected tab while the switcher shows. */
  lit: number;
  /** The active tab. */
  active: number;
  /** The previously active tab (flag `-`), or -1. */
  previous: number;
};

/**
 * Plans the list for `width`, with `measure` giving a string's width in the
 * footer's font. The result always fits unless even the lit tab alone, short
 * named, between its ranges does not.
 */
export function planTabList(input: TabListInput, measure: (text: string) => number, width: number): TabListPlan {
  const { names, active, previous } = input;
  const count = names.length;
  if (count === 0) return { start: null, tabs: [], end: null };
  const lit = Math.min(Math.max(input.lit, 0), count - 1);
  const gap = measure(LIST_GAP_TEXT);

  const tab = (index: number, litFull: boolean): ListTab => {
    const isLit = index === lit;
    return {
      index, number: listNumber(index), name: listName(names[index], isLit && litFull),
      flag: index !== active && index === previous ? "-" : "", active: index === active, lit: isLit,
    };
  };
  const span = (lo: number, hi: number, litFull: boolean): TabListPlan => ({
    start: lo > 0 ? { from: 0, to: lo - 1, text: rangeText(0, lo - 1, "start") } : null,
    tabs: Array.from({ length: hi - lo + 1 }, (_, k) => tab(lo + k, litFull)),
    end: hi < count - 1 ? { from: hi + 1, to: count - 1, text: rangeText(hi + 1, count - 1, "end") } : null,
  });
  const widthOf = (plan: TabListPlan) => {
    const texts = plan.tabs.map(listTabText);
    if (plan.start) texts.unshift(plan.start.text);
    if (plan.end) texts.push(plan.end.text);
    return texts.reduce((sum, text) => sum + measure(text), 0) + gap * (texts.length - 1);
  };
  const fits = (plan: TabListPlan) => widthOf(plan) <= width;

  // The lit tab and as many neighbours as fit, one at a time, always
  // contiguous: each step adds the next unnamed tab on one side, nearest first
  // (the next side before the previous one at the same distance). A side whose
  // next tab does not fit stops growing; the other side keeps growing while its
  // tabs fit. Done when both sides are blocked or at the ends.
  const neighbours = (litFull: boolean): TabListPlan => {
    let lo = lit, hi = lit;
    let best = span(lo, hi, litFull);
    let nextOpen = hi < count - 1, previousOpen = lo > 0;
    while (nextOpen || previousOpen) {
      if (nextOpen) {
        const next = span(lo, hi + 1, litFull);
        if (fits(next)) { best = next; hi++; nextOpen = hi < count - 1; } else nextOpen = false;
      }
      if (previousOpen) {
        const next = span(lo - 1, hi, litFull);
        if (fits(next)) { best = next; lo--; previousOpen = lo > 0; } else previousOpen = false;
      }
    }
    return best;
  };

  if (count <= LIST_NAME_ALL) {
    for (const litFull of [true, false]) {
      const all = span(0, count - 1, litFull);
      if (fits(all)) return all;
    }
    return neighbours(false);
  }
  const plan = neighbours(true);
  return fits(plan) ? plan : neighbours(false);
}
