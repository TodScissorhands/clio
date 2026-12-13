import { expect, test } from "bun:test";
import { chapterPages, currentContentsIndex, flattenPdfOutline, loadPdfContents, resolvePdfDestination, safeExternalUrl } from "../src/pdf/outline";
import type { PdfDocument } from "../src/pdf/engine";

test("only absolute http, https and mailto links may leave Clio", () => {
  expect(safeExternalUrl("https://example.com/a?b#c")).toBe("https://example.com/a?b#c");
  expect(safeExternalUrl("http://example.com")).toBe("http://example.com/");
  expect(safeExternalUrl("mailto:someone@example.com")).toBe("mailto:someone@example.com");
  for (const href of ["", "#page=2", "other.pdf", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,x", "tauri://localhost/", "ftp://example.com/", "tel:123", null, 7]) {
    expect(safeExternalUrl(href)).toBeNull();
  }
});

test("the outline flattens in order with depth, and bad entries are tolerated", () => {
  const outline = [
    { title: "  Part   one ", dest: "p1", items: [
      { title: "Chapter 1", dest: [{ num: 3, gen: 0 }, { name: "XYZ" }, 0, 700, null], items: [] },
      { title: "", dest: null, url: "https://example.com", items: [] },
    ] },
    null,
    { title: "Part two", dest: 7, url: "javascript:alert(1)", items: "oops" },
  ];
  expect(flattenPdfOutline(outline)).toEqual([
    { title: "Part one", depth: 0, dest: "p1", url: null },
    { title: "Chapter 1", depth: 1, dest: [{ num: 3, gen: 0 }, { name: "XYZ" }, 0, 700, null], url: null },
    { title: "Untitled", depth: 1, dest: null, url: "https://example.com/" },
    { title: "Part two", depth: 0, dest: null, url: null },
  ]);
  expect(flattenPdfOutline(null)).toEqual([]);
});

test("the current section is the last entry on the latest page at or before the current page", () => {
  const targets = [{ page: 1, offset: 0 }, { page: 3, offset: 0 }, { page: 3, offset: 0.5 }, null, { page: 8, offset: 0 }, { page: 5, offset: 0 }];
  expect(currentContentsIndex(targets, 1)).toBe(0);
  expect(currentContentsIndex(targets, 2)).toBe(0);
  expect(currentContentsIndex(targets, 3)).toBe(2);
  expect(currentContentsIndex(targets, 6)).toBe(5);
  expect(currentContentsIndex(targets, 9)).toBe(4);
  expect(currentContentsIndex([{ page: 4, offset: 0 }], 2)).toBe(-1);
  expect(currentContentsIndex([], 2)).toBe(-1);
});

// A page of 600×800 PDF units with the PDF origin at the bottom left.
const fakePdf = (outline: unknown = []) => ({
  numPages: 10,
  getOutline: async () => outline,
  getDestination: async (name: string) => name === "named" ? [{ num: 12, gen: 0 }, { name: "FitH" }, 200] : null,
  getPageIndex: async (ref: { num: number }) => { if (ref.num > 100) throw new Error("bad ref"); return ref.num - 10; },
  getPage: async () => ({ getViewport: () => ({ height: 800, convertToViewportPoint: (x: number, y: number) => [x, 800 - y] }) }),
}) as unknown as PdfDocument;

test("destinations resolve to a page and the vertical place they name, ignoring their zoom", async () => {
  const pdf = fakePdf();
  expect(await resolvePdfDestination(pdf, [{ num: 13, gen: 0 }, { name: "XYZ" }, 0, 600, 4])).toEqual({ page: 4, offset: 0.25 });
  expect(await resolvePdfDestination(pdf, "named")).toEqual({ page: 3, offset: 0.75 });
  expect(await resolvePdfDestination(pdf, [{ num: 11, gen: 0 }, { name: "FitR" }, 0, 0, 100, 400])).toEqual({ page: 2, offset: 0.5 });
  expect(await resolvePdfDestination(pdf, [4, { name: "Fit" }])).toEqual({ page: 5, offset: 0 });
  expect(await resolvePdfDestination(pdf, [{ num: 11, gen: 0 }, { name: "XYZ" }, null, null, null])).toEqual({ page: 2, offset: 0 });
  expect(await resolvePdfDestination(pdf, [{ num: 11, gen: 0 }, { name: "XYZ" }, 0, 5000, null])).toEqual({ page: 2, offset: 0 });
  for (const dest of ["missing", [], [42, { name: "Fit" }], [{ num: 500, gen: 0 }, { name: "Fit" }], 3, null]) {
    expect(await resolvePdfDestination(pdf, dest)).toBeNull();
  }
});

test("contents are read once per document with every entry resolved", async () => {
  let reads = 0;
  const pdf = fakePdf([{ title: "A", dest: [0, { name: "Fit" }], items: [{ title: "B", dest: "named", items: [] }] }, { title: "Web", dest: null, url: "https://example.com", items: [] }]);
  const getOutline = pdf.getOutline.bind(pdf);
  (pdf as unknown as { getOutline: () => Promise<unknown> }).getOutline = () => { reads++; return getOutline(); };
  const contents = await loadPdfContents(pdf);
  expect(contents.entries.map(entry => [entry.title, entry.depth])).toEqual([["A", 0], ["B", 1], ["Web", 0]]);
  expect(contents.targets).toEqual([{ page: 1, offset: 0 }, { page: 3, offset: 0.75 }, null]);
  expect(await loadPdfContents(pdf)).toBe(contents);
  expect(reads).toBe(1);
  expect((await loadPdfContents(fakePdf(null))).entries).toEqual([]);
});

test("] and [ chapters: the top-level entries with a destination, by page; none without an outline", () => {
  const entry = (depth: number) => ({ title: "x", depth, dest: null, url: null });
  const at = (page: number) => ({ page, offset: 0 });
  expect(chapterPages({ entries: [], targets: [] })).toEqual([]);
  expect(chapterPages({ entries: [entry(0), entry(1), entry(0), entry(0), entry(1)], targets: [at(1), at(3), null, at(9), at(12)] })).toEqual([1, 9]);
  // An outline whose shallowest level is nested still has chapters.
  expect(chapterPages({ entries: [entry(1), entry(2), entry(1)], targets: [at(2), at(4), at(7)] })).toEqual([2, 7]);
});
