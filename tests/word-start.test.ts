import { expect, test } from "bun:test";
import { buildPageSearchIndex, findPageWordMatches, normalizeSearchQuery, searchPageIndexes } from "../src/pdf/searchIndex";
import type { SearchMatch } from "../src/pdf/searchIndex";
import { SearchFrom } from "../src/reader/searchFrom";
import { startsWord } from "../src/reader/wordStart";

/** The places in `text` where a search for `query` shows a match. */
const places = (text: string, query: string) => [...text.toLowerCase().matchAll(new RegExp(query.replace(/[^\p{L}\p{N}]/gu, "\\$&"), "gu"))]
  .filter(match => startsWord(text.slice(0, match.index), query)).map(match => match.index);

test("a match begins a word: hell finds hell, hello and hell-bent, not shell", () => {
  expect(places("hell hello hell-bent shell Michelle", "hell")).toEqual([0, 5, 11]);
  expect(places("shell star-shells seashells", "shell")).toEqual([0, 11]);
});

test.each([
  ["hyphen", "star-"], ["non-breaking hyphen", "star\u2011"], ["en dash", "a\u2013"], ["em dash", "a\u2014"],
  ["apostrophe", "o'"], ["curly apostrophe", "o\u2019"], ["quote", "a\""], ["curly quote", "a\u201c"], ["bracket", "a("],
  ["slash", "a/"], ["line break", "a\n"], ["no-break space", "a\u00a0"], ["zero-width space", "a\u200b"], ["start of the text", ""],
])("a word begins after a %s", (_label, before) => expect(startsWord(before, "shell")).toBe(true));

test.each([
  ["a letter", "s"], ["an accented letter", "é"], ["a letter with a combining accent", "e\u0301"], ["a digit", "4"],
  ["a soft hyphen inside a word", "s\u00ad"], ["a joiner inside a word", "s\u2060"], ["a letter outside the BMP", "𐐨"], ["a Cyrillic letter", "д"],
])("a word does not begin after %s", (_label, before) => expect(startsWord(before, "hell")).toBe(false));

test("scripts without spaces match anywhere, and end a word of another script", () => {
  for (const [before, query] of [["東", "京都"], ["これ", "は"], ["カ", "タ"], ["สวัส", "ดี"], ["東京", "tokyo"]]) expect(startsWord(before!, query!)).toBe(true);
  // Korean is written with spaces.
  expect(startsWord("한", "국")).toBe(false);
});

test("a query that starts with a symbol matches anywhere", () => {
  for (const query of ["-bent", "'s", "(a)", "%", "…"]) expect(startsWord("hell", query)).toBe(true);
});

const page = (number: number, text: string) => buildPageSearchIndex(number, [{ str: text, dir: "ltr", transform: [1, 0, 0, 10, 0, 100], width: text.length * 10, height: 10, fontName: "f", hasEOL: false }]);
async function search(texts: string[], query: string, here: number, restored = false) {
  const plan = new SearchFrom<SearchMatch>(texts.map((_, at) => at + 1), here, () => false);
  const seen: (number | null)[] = [];
  await searchPageIndexes(plan, async number => page(number, texts[number - 1]!), normalizeSearchQuery(query), () => false, () => seen.push(plan.target?.page ?? null), restored ? 2 : 1);
  return { ...plan.view(), pages: plan.matches().map(match => match.page), target: plan.target?.page, seen };
}

test("the page's matches are parted by the rule", () => {
  const { matches, inside } = findPageWordMatches(page(1, "Shell, hello"), "hell");
  expect(matches.map(match => match.segments)).toEqual([[{ itemIndex: 0, start: 7, end: 11 }]]);
  expect(inside.map(match => match.segments)).toEqual([[{ itemIndex: 0, start: 1, end: 5 }]]);
});

test("matches inside words are neither gone to nor counted while the book has one at a word's start", async () => {
  const result = await search(["hell", "shell", "shell", "hello", "shell"], "hell", 2);
  expect(result).toMatchObject({ target: 4, active: 1, numbered: true, pages: [1, 4] });
  // Also when the only one lies before here.
  expect(await search(["hell", "shell", "shell"], "hell", 2)).toMatchObject({ target: 1, active: 0, pages: [1] });
});

test("a book with no match at a word's start shows those inside words, from here", async () => {
  const result = await search(["shell", "none", "seashells", "shell"], "hell", 2);
  expect(result).toMatchObject({ target: 3, active: 1, numbered: true, pages: [1, 3, 4] });
  // Not before the whole book is read: a later page may have one.
  expect(result.seen.slice(0, -1).every(target => target === null)).toBe(true);
  expect(await search(["shell", "none"], "hell", 2)).toMatchObject({ target: 1, active: 0, pages: [1] });
  expect(await search(["none"], "hell", 1)).toMatchObject({ active: -1, numbered: true, pages: [] });
});

test("inside words too, matches above here on its page come last", () => {
  const plan = new SearchFrom<string>([1, 2], 1, match => match === "above");
  for (const section of plan.order()) plan.add(section, [], section === 1 ? ["above", "below"] : ["after"]);
  expect(plan.view()).toEqual({ matches: ["above", "below", "after"], active: 1, numbered: true });
});
