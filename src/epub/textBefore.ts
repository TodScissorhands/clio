import { BEFORE_LENGTH } from "../reader/wordStart";

/** Elements that do not end a word: "s<i>hell</i>" is one. Any other (a paragraph, a line break, an image) does. */
const INLINE = new Set(["a", "abbr", "acronym", "b", "bdi", "bdo", "big", "cite", "code", "data", "del", "dfn", "em", "font", "i", "ins",
  "kbd", "label", "mark", "q", "rb", "ruby", "s", "samp", "small", "span", "strike", "strong", "sub", "sup", "time", "tt", "u", "var", "wbr"]);
const UNREAD = new Set(["script", "style"]);
const inline = (node: Node | null) => node?.nodeType === 1 && INLINE.has((node as Element).localName);

/** The text of the line of reading right before `range` in a chapter, up to the start of its block. */
export function textBefore(range: Range): string {
  let node: Node = range.startContainer;
  if (node.nodeType !== 3 && node.nodeType !== 4) return "";
  let text = (node.nodeValue ?? "").slice(0, range.startOffset);
  while (text.length < BEFORE_LENGTH) {
    let previous = node.previousSibling;
    while (!previous) {
      if (!inline(node.parentNode)) return text;
      node = node.parentNode!;
      previous = node.previousSibling;
    }
    node = previous;
    while (inline(node) && node.lastChild) node = node.lastChild;
    if (node.nodeType === 3 || node.nodeType === 4) text = (node.nodeValue ?? "") + text;
    else if (node.nodeType === 1 && !inline(node) && !UNREAD.has((node as Element).localName)) return text;
  }
  return text;
}
