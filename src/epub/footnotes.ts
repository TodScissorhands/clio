/**
 * Footnotes in a publication (docs/DESIGN.md, Contents, links and
 * back/forward): which links are note marks, and the plain text of the note a
 * mark points at. Functions over a Document, which can be one on screen or a
 * parsed one never shown. The book is untrusted: only text leaves this module.
 */

export type Note = {
  /** The mark, when the note does not begin with it itself. */
  mark: string | null;
  paragraphs: string[];
};

/** A longer note is read in the book, not in the panel. */
export const NOTE_LIMIT = 4_000;

const MARKER = String.raw`(?:\d{1,4}|\p{L}|[*†‡§¶]{1,3})`;
const MARKER_ONLY = new RegExp(String.raw`^[[({]?\s*${MARKER}\s*[\])}]?[.:]?$`, "u");
const MARK = new RegExp(String.raw`^(?:${MARKER}|\[\s*${MARKER}\s*\]|\(\s*${MARKER}\s*\)|\{\s*${MARKER}\s*\})$`, "u");
const SYMBOL = /^[*†‡§¶]+$/;
const BRACKETED = /^[[({]/;
/** Only an arrow (or the caret Wikipedia uses), with or without brackets. */
const ARROW = /^[\s[\]()\uFE0E\uFE0F]*[\^←↑→↖↗↩↪↰↵⇐⇑⇦⇧⏎⤴⤶⬅⬆▲△◀◂][\s[\]()^←↑→↖↗↩↪↰↵⇐⇑⇦⇧⏎⤴⤶⬅⬆▲△◀◂\uFE0E\uFE0F]*$/u;

const INLINE = new Set(("a abbr acronym b bdi bdo big cite code data del dfn em font i ins kbd label mark q rb ruby s samp small span strike strong sub sup time tt u var wbr").split(" "));
const CONTAINER = new Set("body div section article main".split(" "));
const HEADING = /^h[1-6]$/;
const SKIPPED = new Set("style script template title head rt rp noscript".split(" "));
const NOT_TEXT = "table, math, img, svg, picture, image, video, audio, canvas, object";

const nameOf = (element: Element) => element.localName.toLowerCase();
const collapsed = (text: string) => text.replace(/\s+/g, " ").replace(/\p{Cc}/gu, "").trim();
const textOf = (node: Node) => collapsed(node.textContent ?? "");
const isElement = (node: Node): node is Element => node.nodeType === 1;
const isInline = (element: Element) => INLINE.has(nameOf(element));

/**
 * The words of an element's `epub:type`, and of its `role` without `doc-`.
 * Sections are parsed again as HTML, where `epub:type` has no namespace.
 */
function kinds(element: Element): Set<string> {
  const words = (name: string) => (element.getAttribute(name) ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return new Set([...words("epub:type"), ...words("role").filter(word => word.startsWith("doc-")).map(word => word.slice(4))]);
}
const isBackLink = (link: Element) => { const of = kinds(link); return of.has("backlink") || of.has("referrer"); };

function blockOf(node: Element): Element {
  let block = node;
  while (block.parentElement && isInline(block)) block = block.parentElement;
  return block;
}

/** The text before `link` in its block, without other marks and arrows: a row of back links is not a sentence. */
function textBefore(link: Element): string {
  const block = blockOf(link), range = link.ownerDocument.createRange();
  range.setStart(block, 0);
  range.setEndBefore(link);
  const before = range.cloneContents();
  for (const other of before.querySelectorAll("a[href]")) {
    const text = textOf(other);
    if (MARK.test(text) || ARROW.test(text)) other.remove();
  }
  return collapsed(before.textContent ?? "");
}

function isSuperscript(link: Element): boolean {
  if (link.closest("sup") || link.querySelector("sup")) return true;
  const view = link.ownerDocument.defaultView;
  if (!view) return false;
  // The link, or an only child in it: publishers nest a span or two.
  for (let at: Element | null = link; at; at = at.children.length === 1 && textOf(at.children[0]!) === textOf(at) ? at.children[0]! : null) {
    if (view.getComputedStyle(at).verticalAlign === "super") return true;
  }
  return false;
}

/** Whether a link is a note mark: marked up as one, or looking like one, as in most older books. */
export function isNoteMark(link: Element): boolean {
  const href = link.getAttribute("href") ?? "";
  if (!/#./.test(href) || isBackLink(link)) return false;
  const of = kinds(link);
  if (of.has("noteref") || of.has("biblioref") || of.has("glossref")) return true;
  const text = textOf(link);
  if (!MARK.test(text)) return false;
  // The brackets may be around the link instead of in it.
  const edge = (node: Node | null) => node?.nodeType === 3 ? node.textContent ?? "" : "";
  const around = /[[({]\s*$/.test(edge(link.previousSibling)) && /^\s*[\])}]/.test(edge(link.nextSibling));
  if (!SYMBOL.test(text) && !BRACKETED.test(text) && !around && !isSuperscript(link)) return false;
  // A number with nothing before it is the start of the note itself, which links back.
  return textBefore(link).replace(around ? /[[({]$/ : /$^/, "").trim() !== "";
}

/** The paragraphs of some elements, one array; null once they are too long. Links back to the text are left out. */
function paragraphsOf(elements: readonly Element[]): string[] | null {
  const paragraphs: string[] = [];
  let line = "", length = 0;
  const end = () => {
    const text = collapsed(line);
    if (text) { paragraphs.push(text); length += text.length; }
    line = "";
  };
  const read = (node: Node): boolean => {
    if (node.nodeType === 3 || node.nodeType === 4) { line += node.textContent ?? ""; return length + line.length <= NOTE_LIMIT * 4; }
    if (!isElement(node)) return true;
    const name = nameOf(node);
    if (SKIPPED.has(name)) return true;
    if (name === "br" || name === "wbr") { line += name === "br" ? " " : ""; return true; }
    if (name === "a" && node.hasAttribute("href") && (isBackLink(node) || ARROW.test(textOf(node)))) return true;
    const block = !isInline(node);
    if (block) end();
    for (const child of node.childNodes) if (!read(child)) return false;
    if (block) end();
    return true;
  };
  for (const element of elements) {
    if (!read(element)) return null;
    end();
  }
  return length > NOTE_LIMIT ? null : paragraphs;
}

/** The first element after `from` (its siblings), when no text stands between; empty anchors are stepped over. */
function nextBlock(from: Element): Element | null {
  for (let node = from.nextSibling; node; node = node.nextSibling) {
    if (isElement(node)) {
      if (!isInline(node)) return node;
      if (textOf(node)) return null;
    } else if (node.nodeType === 3 && node.textContent?.trim()) return null;
  }
  return null;
}

/** True when `container` holds more than the note that begins at its child `at`: something before it, or another anchor after. */
function isShared(container: Element, at: Element): boolean {
  if (nameOf(container) === "body") return true;
  if (!CONTAINER.has(nameOf(container)) || ![...container.children].some(child => !isInline(child))) return false;
  for (let node = at.previousSibling; node; node = node.previousSibling) if (node.nodeType !== 8 && textOf(node)) return true;
  for (let next = at.nextElementSibling; next; next = next.nextElementSibling) {
    if (isInline(next) && (next.hasAttribute("id") || next.hasAttribute("name"))) return true;
  }
  return false;
}

/** The element made for one note around its first block, so that the note's other paragraphs are read too. */
function wholeNote(block: Element): Element {
  const parent = block.parentElement;
  if (!parent || nameOf(parent) === "body") return block;
  const of = kinds(parent);
  const made = nameOf(parent) === "li" || nameOf(parent) === "aside" || of.has("footnote") || of.has("endnote") || of.has("rearnote")
    || [...parent.classList].some(name => /^(?:foot|end)-?note$/i.test(name));
  if (!made) return block;
  for (const node of parent.childNodes) {
    if (node === block) break;
    if (node.nodeType !== 8 && textOf(node)) return block;
  }
  // Another note in it: the element holds several.
  for (let next = block.nextElementSibling; next; next = next.nextElementSibling) {
    if (next.hasAttribute("id") || /^[[({]?(?:\d{1,4}|[*†‡§¶]{1,3})(?:[\])}.:]|\s)/.test(textOf(next)) || next.querySelector("a[id]:empty")) return block;
  }
  return parent;
}

const beginsWithHeading = (element: Element): boolean => {
  for (let at: Element | null = element; at; at = at.firstElementChild) if (HEADING.test(nameOf(at))) return true;
  return false;
};

/**
 * The note at `target`, as plain text. Null when it cannot be shown whole and
 * right: no target, a heading, no text, too long, or a table, math or a
 * picture in it. The caller then follows the link instead.
 */
export function readNote(target: Element | null | undefined, markText: string): Note | null {
  if (!target || target.nodeType !== 1) return null;
  let at = target;
  while (at.parentElement && isInline(at) && isInline(at.parentElement)) at = at.parentElement;
  let block: Element | null = blockOf(target);
  if (block !== target && isShared(block, at)) block = nextBlock(at);
  if (!block || nameOf(block) === "body" || nameOf(block) === "html") return null;
  if (beginsWithHeading(block)) return null;
  const blocks = [wholeNote(block)];
  // The number in a paragraph, a cell or a term of its own: the text is in the next one.
  if (blocks[0] === block && (nameOf(block) === "dt" || MARKER_ONLY.test(textOf(block)))) {
    const next = block.nextElementSibling;
    if (!next || beginsWithHeading(next)) return null;
    blocks.push(next);
  }
  if (blocks.some(part => part.matches(NOT_TEXT) || part.querySelector(NOT_TEXT))) return null;
  const paragraphs = paragraphsOf(blocks);
  if (!paragraphs?.length || MARKER_ONLY.test(paragraphs.join(" "))) return null;
  const mark = collapsed(markText), bare = mark.replace(/^[[({]\s*|\s*[\])}]$/g, "").toLowerCase();
  const start = paragraphs[0]!.replace(/^[[({]\s*/, "").toLowerCase();
  const rest = start.slice(bare.length), number = /^\d+$/.test(bare);
  // A raised number often stands against the text ("1The first letter"): it is the mark, set apart here.
  const begins = !!bare && start.startsWith(bare) && !(number ? /^\p{N}/u : /^[\p{L}\p{N}]/u).test(rest);
  if (begins && number && /^\p{L}/u.test(rest) && paragraphs[0]!.toLowerCase().startsWith(bare)) {
    paragraphs[0] = `${paragraphs[0]!.slice(0, bare.length)} ${paragraphs[0]!.slice(bare.length)}`;
  }
  return { mark: begins || !mark ? null : mark, paragraphs };
}

/** The note marks of a document on screen whose box is wholly inside `area` (the window's pixels), in reading order. */
export function noteMarksWithin(doc: Document, area: { left: number; top: number; right: number; bottom: number }): Element[] {
  return [...doc.querySelectorAll("a[href]")].filter(link => {
    const box = markBox(link);
    return !!box && box.left >= area.left - 1 && box.right <= area.right + 1 && box.top >= area.top - 1 && box.bottom <= area.bottom + 1 && isNoteMark(link);
  });
}

type Box = { left: number; top: number; right: number; bottom: number };

/** Where the lines of a link in a frame are, in the window's own pixels; a fixed-layout book's frame is drawn at a scale. */
export function linkBoxes(link: Element): Box[] {
  const element = link.ownerDocument.defaultView?.frameElement as HTMLElement | null | undefined, frame = element?.getBoundingClientRect();
  if (!element || !frame) return [];
  const x = frame.width / element.offsetWidth || 1, y = frame.height / element.offsetHeight || 1;
  return [...link.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0)
    .map(box => ({ left: frame.left + box.left * x, top: frame.top + box.top * y, right: frame.left + box.right * x, bottom: frame.top + box.bottom * y }));
}
/** Where a note's mark is. */
export const markBox = (link: Element): Box | null => linkBoxes(link)[0] ?? null;
