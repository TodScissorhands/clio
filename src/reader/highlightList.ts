/**
 * The Highlights list's rules (docs/DESIGN.md, Commands and focus), for both
 * readers: which records are listed and in what order, how the filter matches
 * them, what a row says and which one has the focus on opening. No React, no
 * DOM; the EPUB reader passes in how two CFIs compare.
 */
import { isHighlightRecord } from "./highlightAnchors";
import type { EpubTextAnchor, HighlightRecord, PdfTextAnchor } from "./highlightAnchors";
import { matchText } from "./paletteModel";
import type { MatchRange, MatchTier } from "./paletteModel";

/** A listed highlight and its whole excerpt on one line, which the filter searches. */
export type HighlightItem<A = PdfTextAnchor | EpubTextAnchor> = { record: HighlightRecord & { anchor: A }; text: string };
export type HighlightLabel = { label: string; ranges: MatchRange[] };

/** The most of an excerpt a row holds: more than the widest column shows. */
export const LABEL_MAX = 160;
/** A match that ends within this many letters is taken as visible from the row's start. */
export const LABEL_VISIBLE = 40;
/** Words kept in front of a late match, and the most letters they may take. */
const LEAD_WORDS = 2, LEAD_MAX = 24;

const item = <A>(record: HighlightRecord): HighlightItem<A> =>
  ({ record: record as HighlightRecord & { anchor: A }, text: record.excerpt.replace(/\s+/g, " ").trim() || "Highlight" });
const older = (a: HighlightRecord, b: HighlightRecord) => a.createdAt - b.createdAt;

/** This PDF's highlights in its order: page, then place in the page's text; ties older first. */
export function pdfHighlightList(records: readonly unknown[]): HighlightItem<PdfTextAnchor>[] {
  const start = (record: HighlightRecord) => (record.anchor as PdfTextAnchor).segments[0]!;
  return records.filter(isHighlightRecord).filter(record => record.anchor.model === "pdf-text-offset-v1")
    .sort((a, b) => start(a).page - start(b).page || start(a).start - start(b).start || older(a, b)).map(item<PdfTextAnchor>);
}

/** This EPUB's highlights in its order, by `compare` (foliate-js/epubcfi.js); ties older first. */
export function epubHighlightList(records: readonly unknown[], compare: (a: string, b: string) => number): HighlightItem<EpubTextAnchor>[] {
  const cfi = (record: HighlightRecord) => (record.anchor as EpubTextAnchor).cfi;
  return records.filter(isHighlightRecord).filter(record => record.anchor.model === "epub-cfi-range-v1")
    .sort((a, b) => safely(compare, cfi(a), cfi(b)) || older(a, b)).map(item<EpubTextAnchor>);
}

/** A CFI that cannot be read compares as equal: its highlight is still listed. */
export function safely(compare: (a: string, b: string) => number, a: string, b: string): number {
  try { return compare(a, b) || 0; } catch { return 0; }
}

/** The highlight focused on opening: the first at or after the place being read, else the last. */
export function openingFocus<T>(items: readonly T[], atOrAfter: (item: T) => boolean): number {
  const index = items.findIndex(atOrAfter);
  return index < 0 ? Math.max(0, items.length - 1) : index;
}

const splitsPair = (text: string, at: number) => /[\uD800-\uDBFF]/.test(text[at - 1] ?? "") && /[\uDC00-\uDFFF]/.test(text[at] ?? "");

/**
 * What a row shows of an excerpt, and the matched letters in it. A match past
 * the visible end is shown from a word or two before it, with `…` in front.
 */
export function highlightLabel(text: string, ranges: readonly MatchRange[] = []): HighlightLabel {
  const match = ranges[0];
  let from = 0;
  if (match && match[1] > LABEL_VISIBLE) {
    const least = Math.max(0, match[0] - LEAD_MAX);
    from = match[0];
    for (let words = 0; words < LEAD_WORDS && from > least; words++) {
      const space = text.lastIndexOf(" ", from - 2);
      if (space + 1 < least) { if (!words) from = least; break; }
      from = space + 1;
    }
    if (splitsPair(text, from)) from++;
  }
  let to = Math.min(text.length, from + LABEL_MAX);
  if (splitsPair(text, to)) to--;
  const lead = from > 0 ? "…" : "", shift = lead.length - from;
  return {
    label: lead + text.slice(from, to) + (to < text.length ? "…" : ""),
    ranges: ranges.map(([start, end]): [number, number] => [Math.max(from, start) + shift, Math.min(to, end) + shift]).filter(([start, end]) => end > start),
  };
}

/**
 * The highlights the filter finds, best first: the whole excerpt, its start,
 * then anywhere in it; the document's order within each. Never "letters in
 * order", which almost any sentence would match.
 */
export function filterHighlights<T extends { text: string }>(query: string, items: readonly T[]): (HighlightLabel & { item: T })[] {
  if (!query.trim()) return items.map(item => ({ item, ...highlightLabel(item.text) }));
  const found: { item: T; tier: MatchTier; ranges: MatchRange[]; order: number }[] = [];
  items.forEach((item, order) => {
    const match = matchText(query, item.text);
    if (match && match.tier < 3) found.push({ item, tier: match.tier, ranges: match.ranges, order });
  });
  return found.sort((a, b) => a.tier - b.tier || a.order - b.order).map(({ item, ranges }) => ({ item, ...highlightLabel(item.text, ranges) }));
}
