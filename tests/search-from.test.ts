import { expect, test } from "bun:test";
import { SearchFrom, searchMessage, SEARCH_WORD_LIMIT, searchStatus, stepMatch } from "../src/reader/searchFrom";

type Match = { section: number; at: number };
/** Searches a book (each section's matches by place) from `here`, one section at a time as the readers do. */
function search(book: number[][], here: Match) {
  const plan = new SearchFrom<Match>(book.map((_, section) => section), here.section, match => match.at < here.at);
  const steps: { section: number; target: Match | null; numbered: boolean; active: number; total: number }[] = [];
  for (const section of plan.order()) {
    plan.add(section, book[section]!.map(at => ({ section, at })));
    const { active, matches, numbered } = plan.view();
    steps.push({ section, target: plan.target, numbered, active, total: matches.length });
  }
  return { plan, steps };
}

test("goes to the first match at or after here, then learns its number, then counts on", () => {
  const { plan, steps } = search([[1, 2], [3], [10, 50, 90], [4], [5, 6]], { section: 2, at: 50 });
  expect(steps.map(step => step.section)).toEqual([2, 0, 1, 3, 4]);
  // Known from the first section read, its number once what lies before it is read.
  expect(steps[0]).toMatchObject({ target: { section: 2, at: 50 }, numbered: false });
  expect(steps[1]!.numbered).toBe(false);
  expect(steps[2]).toMatchObject({ numbered: true, active: 4, total: 6 });
  expect(steps[4]).toMatchObject({ numbered: true, active: 4, total: 9 });
  expect(plan.matches().map(({ section, at }) => `${section}:${at}`)).toEqual(["0:1", "0:2", "1:3", "2:10", "2:50", "2:90", "3:4", "4:5", "4:6"]);
});

test("reads on past sections without a match", () => {
  const { steps } = search([[1], [], [], [7], [8]], { section: 1, at: 0 });
  expect(steps.map(step => step.section)).toEqual([1, 2, 3, 0, 4]);
  expect(steps[2]).toMatchObject({ target: { section: 3, at: 7 }, numbered: false });
  expect(steps[3]).toMatchObject({ numbered: true, active: 1 });
});

test("wraps to the first match of the book, number 1", () => {
  const { steps, plan } = search([[], [5, 6], [10], []], { section: 2, at: 20 });
  expect(steps.map(step => step.section)).toEqual([2, 3, 0, 1]);
  expect(steps[1]!.target).toBeNull();
  expect(steps[3]).toMatchObject({ target: { section: 1, at: 5 }, numbered: true, active: 0, total: 3 });
  expect(plan.complete).toBe(true);
});

test("a match only above here on the same page is reached by wrapping", () => {
  const { steps } = search([[], [5], []], { section: 1, at: 20 });
  expect(steps.at(-1)).toMatchObject({ target: { section: 1, at: 5 }, numbered: true, active: 0, total: 1 });
});

test("nothing found, an empty book and a place past the last section", () => {
  expect(search([[], []], { section: 0, at: 0 }).plan.view()).toEqual({ matches: [], active: -1, numbered: true });
  expect(search([], { section: 0, at: 0 }).steps).toEqual([]);
  expect(search([[3]], { section: 9, at: 0 }).steps.at(-1)).toMatchObject({ active: 0, numbered: true });
});

test("steps wrap only once every match is known", () => {
  expect(stepMatch(0, 1, 3, false)).toBe(1);
  expect(stepMatch(2, 1, 3, false)).toBeNull();
  expect(stepMatch(0, -1, 3, false)).toBeNull();
  expect(stepMatch(2, 1, 3, true)).toBe(0);
  expect(stepMatch(0, -1, 3, true)).toBe(2);
  expect(stepMatch(0, 1, 0, true)).toBeNull();
});

test("the footer gives a number only when it is the true one", () => {
  const state = { searched: true, searching: true, numbered: false, active: 0, total: 4 };
  expect(searchStatus(state)).toBe("Searching…");
  expect(searchStatus({ ...state, numbered: true, active: 211, total: 1322 })).toBe("212 / 1322 matches");
  expect(searchStatus({ ...state, searching: false, total: 0 })).toBe("No matches");
  expect(searchStatus({ searched: false, searching: false, numbered: false, active: 0, total: 0 })).toBe("");
});

test("a search message is the number, then the word and the key, each long word cut", () => {
  const state = { searched: true, searching: false, numbered: true, active: 2, total: 54 };
  expect(searchMessage(state, " whale ")).toEqual({ text: "3 / 54", detail: "matches for “whale” · n next" });
  // n does nothing without a match, or before the search knows one: not named.
  expect(searchMessage({ ...state, total: 0 }, "whale")).toEqual({ text: "No matches", detail: "for “whale”" });
  expect(searchMessage({ ...state, searching: true, numbered: false }, "whale")).toEqual({ text: "Searching…", detail: "for “whale”" });
  expect(searchMessage({ ...state, searched: false, total: 0 }, "")).toBeNull();
  const word = "a".repeat(SEARCH_WORD_LIMIT);
  expect(searchMessage({ ...state, total: 0 }, word)?.detail).toBe(`for “${word}”`);
  expect(searchMessage({ ...state, total: 0 }, `${word}b`)?.detail).toBe(`for “${word.slice(1)}…”`);
  // Never half a character, and no space before the ellipsis.
  expect(searchMessage({ ...state, total: 0 }, "🐋".repeat(30))?.detail).toBe(`for “${"🐋".repeat(SEARCH_WORD_LIMIT - 1)}…”`);
  expect(searchMessage({ ...state, total: 0 }, `${"a".repeat(SEARCH_WORD_LIMIT - 2)} bcd`)?.detail).toBe(`for “${"a".repeat(SEARCH_WORD_LIMIT - 2)}…”`);
});
