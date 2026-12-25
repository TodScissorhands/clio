import { expect, test } from "bun:test";
import { compare } from "foliate-js/epubcfi.js";
import { LABEL_MAX, epubHighlightList, filterHighlights, highlightLabel, openingFocus, pdfHighlightList } from "../src/reader/highlightList";
import { bookmarkListKey } from "../src/reader/useBookmarks";
import { locatePdfAnchor } from "../src/pdf/selectionAnchors";
import { captureTextSegment } from "../src/reader/highlightAnchors";
import type { PdfDocument } from "../src/pdf/engine";

const digest = "a".repeat(64);
const pdf = (id: string, page: number, start: number, createdAt = 0, excerpt = id) => ({ version: 1, id, createdAt, excerpt,
  anchor: { model: "pdf-text-offset-v1", segments: [{ page, start, end: start + 1, exact: "x", prefix: "", suffix: "", digest }] } });
const epub = (id: string, cfi: string, createdAt = 0) => ({ version: 1, id, createdAt, excerpt: id, anchor: { model: "epub-cfi-range-v1", cfiModel: "foliate-html-v1", cfi, exact: "x", digest } });
const ids = (items: { record: { id: string } }[]) => items.map(item => item.record.id);
const shown = (query: string, texts: string[]) => filterHighlights(query, texts.map(text => ({ text }))).map(({ label, ranges }) =>
  ranges.reduceRight((text, [start, end]) => `${text.slice(0, start)}[${text.slice(start, end)}]${text.slice(end)}`, label));

test("PDF highlights are listed by page, then place, then age; other records are left out", () => {
  const records = [pdf("late", 12, 4), pdf("newer", 2, 9, 20), pdf("older", 2, 9, 10), pdf("first", 2, 1, 30),
    epub("epub", "epubcfi(/6/4!/4,/2,/4)"), { version: 2, id: "future", anchor: { model: "pdf-text-offset-v1" } }, null, "junk"];
  const before = structuredClone(records);
  expect(ids(pdfHighlightList(records))).toEqual(["first", "older", "newer", "late"]);
  expect(records).toEqual(before);
});

test("EPUB highlights are listed by CFI, numbers as numbers, then age; an unreadable CFI is still listed", () => {
  const cfi = (section: number, paragraph: number, at: number) => `epubcfi(/6/${section}!/4/${paragraph},/1:${at},/1:${at + 5})`;
  const records = [epub("chapter 5", cfi(10, 2, 0)), epub("p 10", cfi(4, 10, 0)), epub("p 2 later", cfi(4, 2, 30)), epub("newer", cfi(4, 2, 3), 9), epub("older", cfi(4, 2, 3), 1), pdf("pdf", 1, 0)];
  expect(ids(epubHighlightList(records, compare))).toEqual(["older", "newer", "p 2 later", "p 10", "chapter 5"]);
  expect(ids(epubHighlightList([epub("a", cfi(4, 2, 0), 2), epub("b", cfi(4, 4, 0), 1)], () => { throw Error("unreadable"); }))).toEqual(["b", "a"]);
});

test("the filter is exact, prefix, then contains, in document order; never letters in order", () => {
  const texts = ["The peppermint grew", "Mint leaves", "He was minding it later, never at noon", "Mint sauce", "mint"];
  expect(shown("mint", texts)).toEqual(["[mint]", "[Mint] leaves", "[Mint] sauce", "The pepper[mint] grew"]);
  expect(shown("spleen", ["driving off the simple evenings"])).toEqual([]);
  expect(shown(" ", texts)).toEqual(texts);
});

test("a late match is shown from a word or two before it, and the whole excerpt is searched", () => {
  const early = "one two three four five six seven eight ";
  expect(shown("needle", [`${early}nine ten eleven needle and more`])).toEqual(["…ten eleven [needle] and more"]);
  expect(shown("two three", [`${early}nine`])).toEqual(["one [two three] four five six seven eight nine"]);
  const long = `${"word ".repeat(4_000)}needle end`;
  expect(shown("needle", [long])).toEqual(["…word word [needle] end"]);
  // No spaces to start from: a few letters before.
  const [unbroken] = shown("needle", [`${"x".repeat(200)}needle`]);
  expect(unbroken).toBe(`…${"x".repeat(24)}[needle]`);
  const capped = highlightLabel(long).label;
  expect(capped.length).toBe(LABEL_MAX + 1);
  expect(capped.endsWith("…")).toBe(true);
  // A match longer than the row is marked to the row's end, and no pair is split.
  const all = filterHighlights(long.slice(0, 5_000), [{ text: long }])[0]!;
  expect(all.ranges).toEqual([[0, LABEL_MAX]]);
  for (let pad = 0; pad < 3; pad++) for (const text of ["x".repeat(pad) + "😀".repeat(200), "x".repeat(pad) + "😀".repeat(60) + "needle" + "😀".repeat(200)]) {
    const label = filterHighlights(text.includes("needle") ? "needle" : "", [{ text }])[0]!.label;
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(label)).toBe(false);
  }
});

test("the list opens at the first highlight at or after the place being read, or the last", () => {
  expect(openingFocus([1, 5, 9], n => n >= 5)).toBe(1);
  expect(openingFocus([1, 5, 9], n => n >= 10)).toBe(2);
  expect(openingFocus([], () => true)).toBe(0);
});

test("held Delete and Ctrl+Z act once, in Marks and Highlights", () => {
  const calls: string[] = [];
  const act = async (action: string, given?: readonly string[]) => { calls.push(`${action}:${given ?? ""}`); };
  const event = (key: string, more = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, ...more }) as KeyboardEvent;
  expect(bookmarkListKey(event("Delete"), "one", act)).toBe(true);
  expect(bookmarkListKey(event("Delete", { repeat: true }), "two", act)).toBe(true);
  expect(bookmarkListKey(event("z", { ctrlKey: true }), undefined, act)).toBe(true);
  expect(bookmarkListKey(event("z", { ctrlKey: true, repeat: true }), undefined, act)).toBe(true);
  expect(calls).toEqual(["delete:one", "undo:"]);
  // Left free, or the filter's own.
  for (const other of [event("e", { ctrlKey: true }), event("z"), event("a"), event("Backspace"), event("ArrowUp")]) expect(bookmarkListKey(other, "one", act)).toBe(false);
});

test("a PDF passage is located from its text item, with room above, on straight and turned pages", async () => {
  const items = [{ str: "First line", transform: [10, 0, 0, 10, 50, 700], width: 100 }, { str: "", transform: [], width: 0 }, { str: "Second line", transform: [10, 0, 0, 10, 50, 300], width: 110 }];
  let rotation = 0;
  const document = { getPage: async (page: number) => {
    if (page > 1) throw Error("no such page");
    return { getTextContent: async () => ({ items }),
      getViewport: () => rotation === 90 ? { width: 800, height: 600, convertToViewportPoint: (x: number, y: number) => [y, x] } : { width: 600, height: 800, convertToViewportPoint: (x: number, y: number) => [x, 800 - y] } };
  } } as unknown as PdfDocument;
  const text = "First lineSecond line";
  const anchor = async (start: number, end: number, page = 1) => ({ model: "pdf-text-offset-v1" as const, segments: [await captureTextSegment(page, text, start, end)] });
  const at = async (start: number, end: number) => { const place = await locatePdfAnchor(document, await anchor(start, end)); return [place.page, place.offset * (rotation ? 600 : 800), place.top * (rotation ? 600 : 800)].map(Math.round); };
  // Baseline 500 down, 10 high; two and a half heights of room.
  expect(await at(10, 16)).toEqual([1, 465, 490]);
  expect(await at(17, 21)).toEqual([1, 465, 490]);
  // An offset at the end of an item is the start of the next.
  expect(await at(6, 12)).toEqual([1, 65, 90]);
  rotation = 90;
  expect(await at(17, 21)).toEqual([1, 95, 120]);
  rotation = 0;
  const changed = await anchor(10, 16);
  changed.segments[0]!.digest = digest;
  expect(await locatePdfAnchor(document, changed)).toEqual({ page: 1, offset: 0, top: 0 });
  expect(await locatePdfAnchor(document, await anchor(10, 16, 2))).toEqual({ page: 2, offset: 0, top: 0 });
});
