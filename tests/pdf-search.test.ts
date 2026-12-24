import { describe, expect, test } from "bun:test";
import {
  buildPageSearchIndex,
  findPageMatchesInIndex,
  isAbove,
  normalizeSearchQuery,
  searchPageIndexes,
} from "../src/pdf/searchIndex";
import type { PdfPageSearchIndex, PdfSearchTextItem } from "../src/pdf/searchIndex";
import { SearchFrom } from "../src/reader/searchFrom";
import { getSearchRevealScroll } from "../src/pdf/searchReveal";

function item(
  str: string,
  options: { x?: number; y?: number; width?: number; dir?: string; hasEOL?: boolean } = {},
): PdfSearchTextItem {
  const x = options.x ?? 0;
  const y = options.y ?? 100;
  return {
    str,
    dir: options.dir ?? "ltr",
    transform: [1, 0, 0, 10, x, y],
    width: options.width ?? str.length * 10,
    height: 10,
    fontName: "test-font",
    hasEOL: options.hasEOL ?? false,
  };
}

describe("PDF search index", () => {
  test("normalizes compatibility characters, soft hyphens, and whitespace", () => {
    expect(normalizeSearchQuery("  ＣＬＩＯ\u00ad   Reader\n" )).toBe("clio reader");
    const index = buildPageSearchIndex(1, [item("ﬁsh")]);
    expect(index.text).toBe("fish");
    expect(findPageMatchesInIndex(index, "fi")[0]?.segments).toEqual([
      { itemIndex: 0, start: 0, end: 1 },
    ]);
  });

  test.each([
    ["composed accent", "é", "e\u0301", 0, 1],
    ["decomposed accent", "e\u0301", "é", 0, 2],
    ["compatibility ligature", "ﬁ", "fi", 0, 1],
    ["fullwidth", "Ａ", "a", 0, 1],
    ["contextual final sigma", "ΟΣ", "ος", 0, 2],
    ["supplementary UTF-16", "A𐐀Z", "𐐨", 1, 3],
    ["RTL extraction order", "אבג", "בג", 1, 3],
    ["compatibility Hangul composition", "ㄱㅏ", "가", 0, 2],
    ["expanding lowercase", "İ", "i\u0307", 0, 1],
  ])("maps %s to exact original UTF-16 ranges", (_label, source, query, start, end) => {
    const index = buildPageSearchIndex(1, [item(source as string)]);
    expect(findPageMatchesInIndex(index, normalizeSearchQuery(query as string))).toEqual([
      { page: 1, segments: [{ itemIndex: 0, start, end }] },
    ]);
  });

  test("composes combining sequences across adjacent spans without swallowing neighboring text", () => {
    const index = buildPageSearchIndex(1, [
      item("Xe", { width: 20 }),
      item("\u0301Y", { x: 20 }),
    ]);
    expect(findPageMatchesInIndex(index, normalizeSearchQuery("é"))).toEqual([
      { page: 1, segments: [
        { itemIndex: 0, start: 1, end: 2 },
        { itemIndex: 1, start: 0, end: 1 },
      ] },
    ]);
  });

  test("keeps partial emoji matches precise inside a joined grapheme", () => {
    const index = buildPageSearchIndex(1, [item("👩‍💻")]);
    expect(findPageMatchesInIndex(index, "💻")).toEqual([
      { page: 1, segments: [{ itemIndex: 0, start: 3, end: 5 }] },
    ]);
  });

  test("does not compose or match through structural gaps and EOL boundaries", () => {
    for (const second of [item("\u0301", { x: 30 }), item("\u0301", { y: 80 })]) {
      const index = buildPageSearchIndex(1, [item("e", { width: 10 }), second]);
      expect(findPageMatchesInIndex(index, "é")).toEqual([]);
      expect(findPageMatchesInIndex(index, normalizeSearchQuery("e \u0301"))).toEqual([
        { page: 1, segments: [
          { itemIndex: 0, start: 0, end: 1 },
          { itemIndex: 1, start: 0, end: 1 },
        ] },
      ]);
    }
  });

  test("maps collapsed source whitespace without including trimmed edges", () => {
    const index = buildPageSearchIndex(1, [item(" \tA  B\n")]);
    expect(index.text).toBe(normalizeSearchQuery(" \tA  B\n"));
    expect(findPageMatchesInIndex(index, "a b")).toEqual([
      { page: 1, segments: [{ itemIndex: 0, start: 2, end: 4 }, { itemIndex: 0, start: 5, end: 6 }] },
    ]);
  });

  test("maps only the matched suffix and prefix across a line break", () => {
    const index = buildPageSearchIndex(2, [
      item("Before split", { hasEOL: true }),
      item("phrase after", { y: 80 }),
    ]);
    expect(findPageMatchesInIndex(index, "split phrase")[0]?.segments).toEqual([
      { itemIndex: 0, start: 7, end: 12 },
      { itemIndex: 1, start: 0, end: 6 },
    ]);
  });

  test("empty PDF.js EOL records do not shift rendered match spans", () => {
    const index = buildPageSearchIndex(1, [
      item("Before split"),
      item("", { hasEOL: true }),
      item("phrase after", { y: 80 }),
      item("", { y: 80, hasEOL: true }),
      item("needle", { y: 60 }),
    ]);
    expect(findPageMatchesInIndex(index, "split phrase")[0]?.segments).toEqual([
      { itemIndex: 0, start: 7, end: 12 },
      { itemIndex: 1, start: 0, end: 6 },
    ]);
    expect(findPageMatchesInIndex(index, "needle")[0]?.segments).toEqual([
      { itemIndex: 2, start: 0, end: 6 },
    ]);
  });

  test("maps a match across PDF text items without highlighting inserted layout gaps", () => {
    const index = buildPageSearchIndex(3, [
      item("Clio", { width: 40 }),
      item("Reader", { x: 50, width: 60 }),
    ]);
    expect(index.text).toBe("clio reader");
    expect(findPageMatchesInIndex(index, "o r")[0]?.segments).toEqual([
      { itemIndex: 0, start: 3, end: 4 },
      { itemIndex: 1, start: 0, end: 1 },
    ]);
  });

  test("maps source spans over removed soft hyphens and finds overlapping occurrences", () => {
    const softHyphen = buildPageSearchIndex(1, [item("co\u00adoperate")]);
    expect(findPageMatchesInIndex(softHyphen, "cooperate")[0]?.segments).toEqual([
      { itemIndex: 0, start: 0, end: 2 },
      { itemIndex: 0, start: 3, end: 10 },
    ]);
    const overlap = buildPageSearchIndex(1, [item("banana")]);
    expect(findPageMatchesInIndex(overlap, "ana").map((match) => match.segments)).toEqual([
      [{ itemIndex: 0, start: 1, end: 4 }],
      [{ itemIndex: 0, start: 3, end: 6 }],
    ]);
  });

  /** Searches `pages` from page `here`; the pages read, in the order asked for. */
  async function searchFrom(pages: PdfPageSearchIndex[], here: number, onProgress: (plan: SearchFrom<(typeof none)[number]>) => boolean | void = () => {}) {
    const plan = new SearchFrom<(typeof none)[number]>(pages.map(({ page }) => page), here, () => false);
    const requested: number[] = [];
    let cancelled = false;
    await searchPageIndexes(plan, async page => {
      requested.push(page);
      // Extraction completes out of order.
      for (let step = (19 - page) % 4; step > 0; step -= 1) await Promise.resolve();
      return pages[page - 1]!;
    }, "token", () => cancelled, () => { if (onProgress(plan)) cancelled = true; });
    return { plan, requested };
  }
  const none = findPageMatchesInIndex(buildPageSearchIndex(1, []), "token");
  const book = (count: number, has: (page: number) => boolean) =>
    Array.from({ length: count }, (_, index) => buildPageSearchIndex(index + 1, [item(has(index + 1) ? "token" : "other")]));

  test("reads from here on and knows the match before the rest of the book", async () => {
    let known: number | undefined, readWhenKnown = 0, read = 0;
    const { plan, requested } = await searchFrom(book(20, page => page % 5 === 0), 7, progress => {
      read += 1;
      if (progress.target && known === undefined) { known = progress.target.page; readWhenKnown = read; }
    });
    expect(known).toBe(10);
    expect(readWhenKnown).toBeLessThan(4);
    expect(requested.slice(0, 4)).toEqual([7, 8, 9, 10]);
    expect([...requested].sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
    expect(plan.matches().map(match => match.page)).toEqual([5, 10, 15, 20]);
    expect(plan.view()).toMatchObject({ active: 1, numbered: true });
  });

  test("stops before requesting the next batch when cancelled", async () => {
    const { requested } = await searchFrom(book(20, () => true), 1, () => true);
    expect(requested).toEqual([1]);
  });

  test("a match counts as above by the bottom of its first line", () => {
    const [match] = findPageMatchesInIndex(buildPageSearchIndex(1, [item("other", { y: 200, hasEOL: true }), item("token", { y: 100 })]), "token");
    const bottoms = Float32Array.from([0.3, 0.6]);
    expect(isAbove(match!, 0.5, bottoms)).toBe(false);
    expect(isAbove(match!, 0.7, bottoms)).toBe(true);
    expect(isAbove(match!, 0.7, undefined)).toBe(false);
  });
});

describe("PDF search reveal", () => {
  const viewport = { left: 8, top: 8, right: 808, bottom: 608 };
  const area = { scrollTop: 100, scrollLeft: 200, scrollHeight: 3000, scrollWidth: 2000, clientHeight: 616, clientWidth: 816 };

  test("reveals a zoomed match in both axes with reading context", () => {
    expect(getSearchRevealScroll({ left: 1200, top: 900, right: 1300, bottom: 940 }, viewport, area))
      .toEqual({ top: 752, left: 696 });
    expect(getSearchRevealScroll({ left: -80, top: 900, right: 0, bottom: 940 }, viewport, area).left).toBe(108);
  });

  test("keeps a tall multiline result fully visible instead of clipping its bottom", () => {
    const result = getSearchRevealScroll({ left: 48, top: 900, right: 200, bottom: 1400 }, viewport, area);
    expect(result).toEqual({ top: 896, left: 200 });
    expect(1400 - (result.top - area.scrollTop)).toBe(604);
  });

  test("reveals oversized results at their leading edge and clamps document edges", () => {
    expect(getSearchRevealScroll({ left: 48, top: 900, right: 200, bottom: 1700 }, viewport, area).top).toBe(988);
    expect(getSearchRevealScroll({ left: 8, top: 8, right: 100, bottom: 20 }, viewport, { ...area, scrollTop: 0, scrollLeft: 0 }))
      .toEqual({ top: 0, left: 0 });
    expect(getSearchRevealScroll({ left: 2500, top: 4000, right: 2550, bottom: 4050 }, viewport, area))
      .toEqual({ top: 2384, left: 1184 });
  });
});
