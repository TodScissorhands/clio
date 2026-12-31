/**
 * Looking a word up while reading (docs/DESIGN.md, Commands and focus): which
 * selected text counts, what the panel says about an answer, and which typed
 * text the palette answers. No React and no calls, so every rule is tested on
 * its own. The text is the reader's own: it is never stored or logged.
 */
import type { DictionaryWord } from "../platform/dictionary";
import { parsePaletteQuery } from "./paletteModel";
import type { PanelRect } from "./TextPanel";

/** More than this many bytes of UTF-8 is not a word: nothing is sent. */
export const LOOKUP_LIMIT = 200;
/** The most meanings the palette lists. */
export const PALETTE_MEANINGS = 3;
/** The palette keeps its last list this long, in milliseconds, before it says that nothing matches. */
export const MEANING_WAIT_MS = 100;
/** The palette bar's keys while a meaning has the highlight. */
export const MEANING_KEYS = "↵ full entry · esc";
/** The most characters of a selection the panel repeats. */
const QUOTE_LENGTH = 40;

type Spot = Pick<Range, "startContainer" | "startOffset" | "endContainer" | "endOffset">;
/** Selected text as it was when asked for: its place in the document, and its box and lines in the window's pixels. */
export type SelectedText = { text: string; spot: Spot; box: PanelRect | null; lines: PanelRect[] };
/** An answer to show in full, and the text it was asked for. */
export type WordEntry = { words: DictionaryWord[]; text: string };

function read(selection: Selection, offset: { left: number; top: number }): SelectedText | null {
  const text = selection.toString();
  if (!text.trim()) return null;
  const range = selection.getRangeAt(0), { startContainer, startOffset, endContainer, endOffset } = range;
  const rects = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0);
  return {
    text, spot: { startContainer, startOffset, endContainer, endOffset },
    box: rects.length ? {
      left: offset.left + Math.min(...rects.map(rect => rect.left)), top: offset.top + Math.min(...rects.map(rect => rect.top)),
      right: offset.left + Math.max(...rects.map(rect => rect.right)), bottom: offset.top + Math.max(...rects.map(rect => rect.bottom)),
    } : null,
    lines: rects.map(rect => ({ left: offset.left + rect.left, top: offset.top + rect.top, right: offset.left + rect.right, bottom: offset.top + rect.bottom })),
  };
}

const selected = (selection: Selection | null | undefined): selection is Selection => !!selection && !selection.isCollapsed && selection.rangeCount > 0;

/** A PDF's selected text: only with both ends in a page's text layer of `viewer`, this document's pages. */
export function pdfSelection(viewer: HTMLElement | null): SelectedText | null {
  const selection = viewer?.ownerDocument.getSelection();
  if (!viewer || !selected(selection)) return null;
  const inText = (node: Node) => {
    const layer = (node.nodeType === 1 ? node as Element : node.parentElement)?.closest(".textLayer");
    return !!layer && viewer.contains(layer);
  };
  const { startContainer, endContainer } = selection.getRangeAt(0);
  return inText(startContainer) && inText(endContainer) ? read(selection, { left: 0, top: 0 }) : null;
}

/** An EPUB's selected text: from the one loaded section that has a selection. */
export function epubSelection(documents: readonly Document[]): SelectedText | null {
  const found = documents.filter(doc => selected(doc.getSelection()));
  if (found.length !== 1) return null;
  const frame = found[0]!.defaultView?.frameElement?.getBoundingClientRect();
  return read(found[0]!.getSelection()!, { left: frame?.left ?? 0, top: frame?.top ?? 0 });
}

/** The same place in the same document. */
export function sameSelection(a: SelectedText | null, b: SelectedText | null): boolean {
  return !!a && !!b && a.spot.startContainer === b.spot.startContainer && a.spot.startOffset === b.spot.startOffset
    && a.spot.endContainer === b.spot.endContainer && a.spot.endOffset === b.spot.endOffset;
}

/** Text short enough to look up. */
export const isLookupLength = (text: string) => new TextEncoder().encode(text).length <= LOOKUP_LIMIT;

/** The looked-up text as the panel repeats it: one line, whole letters for ligatures, no punctuation around it, cut when long. */
export function quoted(text: string): string {
  const line = text.replace(/\u00AD/g, "").replace(/([-\u2010])\s*\n\s*/g, "$1").replace(/[\uFB00-\uFB06]/g, letters => letters.normalize("NFKC"))
    .replace(/\s+/g, " ").trim();
  const bare = line.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "") || line;
  const letters = [...bare];
  return letters.length > QUOTE_LENGTH ? `${letters.slice(0, QUOTE_LENGTH).join("").trimEnd()}…` : bare;
}

export type PanelMeaning = { number: number | null; definition: string; synonyms: string; example: string | null };
export type PanelPart = { word: string; part: string; /** `from “ran”`, for a base word. */ from: string | null; meanings: PanelMeaning[] };

/** The panel's lines: each word's parts of speech in order, their meanings numbered when there are more than one. */
export function panelParts({ words, text }: WordEntry): PanelPart[] {
  return words.flatMap(({ word, base, parts }) => parts.map(({ part, meanings }) => ({
    word, part, from: base ? `from “${quoted(text)}”` : null,
    meanings: meanings.map(({ definition, synonyms, example }, index) => ({
      number: meanings.length > 1 ? index + 1 : null, definition, synonyms: synonyms.join(", "), example: example === undefined ? null : `“${example}”`,
    })),
  })));
}

/** The one line for text the dictionary does not have. */
export const noEntry = (text: string) => `No entry for “${quoted(text)}”`;

/** What assistive technology hears: the word and its first meaning, or that there is none. */
export function announcement(entry: WordEntry): string {
  const first = panelParts(entry)[0];
  return first ? `${first.word}, ${first.part}${first.from ? `, ${first.from}` : ""}: ${first.meanings[0]!.definition}` : noEntry(entry.text);
}

/** The word the palette's root input asks the meaning of: one word of three letters or more, with no prefix. */
export function paletteWord(query: string): string | null {
  const parsed = parsePaletteQuery(query), text = parsed.text.trim();
  if (parsed.kind !== "text" || !/^\p{L}[\p{L}\p{M}'’-]*$/u.test(text) || !isLookupLength(text)) return null;
  return (text.match(/\p{L}/gu)?.length ?? 0) >= 3 ? text : null;
}

/** The palette's meanings: the first ones of the first word returned, in the dictionary's order. */
export function paletteMeanings(words: readonly DictionaryWord[]): { word: string; part: string; definition: string }[] {
  const first = words[0];
  return first ? first.parts.flatMap(({ part, meanings }) => meanings.map(({ definition }) => ({ word: first.word, part, definition }))).slice(0, PALETTE_MEANINGS) : [];
}
