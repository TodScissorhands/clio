/**
 * Letters on the links in view (docs/DESIGN.md, Contents, links and
 * back/forward): which letters, what a key does while they show, and where
 * each one stands. Pure: no React, no DOM and nothing of either format.
 */

/** In the window's own pixels. */
export type HintRect = { left: number; top: number; right: number; bottom: number };
/** A link in view: where its first part that can be read is, and what a click on it does. */
export type HintLink = { box: HintRect; follow: () => void };
/** The links in view, in reading order, and the reading area they are in. */
export type HintPage = { area: HintRect; links: readonly HintLink[] };

const LETTERS = "sadfjklewcmpgh";
/** Links past this many get no letters: a label is never longer than two. */
export const MAX_HINTS = LETTERS.length ** 2;

/** A label for each link: one letter while they last, else two for all, so that none is the start of another. */
export function hintLabels(count: number): string[] {
  const letters = [...LETTERS];
  if (count <= letters.length) return letters.slice(0, count);
  return letters.flatMap(first => letters.map(second => first + second)).slice(0, count);
}

type HintKeyEvent = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">;
/**
 * What a key does while letters show: `typed` is what is typed now, `pick` the
 * link chosen, `close` takes the letters away and nothing else, `leave` takes
 * them away and leaves the key its normal job.
 */
export type HintStep = { kind: "typed"; typed: string } | { kind: "pick"; index: number } | { kind: "nothing" } | { kind: "close" } | { kind: "leave" };

/** Shift, Ctrl and Caps Lock alone: no key of their own yet. */
export const isBareModifier = (event: Pick<KeyboardEvent, "key">) => event.key === "Shift" || event.key === "Control" || event.key === "CapsLock";

export function hintStep(labels: readonly string[], typed: string, event: HintKeyEvent): HintStep {
  if (isBareModifier(event)) return { kind: "nothing" };
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return { kind: "leave" };
  if (event.key === "Escape") return { kind: "close" };
  if (event.key === "Backspace") return typed ? { kind: "typed", typed: typed.slice(0, -1) } : { kind: "close" };
  if (!/^\p{L}$/u.test(event.key)) return { kind: "leave" };
  const next = typed + event.key.toLowerCase(), index = labels.indexOf(next);
  if (index >= 0) return { kind: "pick", index };
  if (labels.some(label => label.startsWith(next))) return { kind: "typed", typed: next };
  return event.key.toLowerCase() === "f" && !labels.some(label => label.startsWith("f")) ? { kind: "close" } : { kind: "nothing" };
}

/** The first of a link's boxes of which enough to read is inside `area`, cut to it. */
export function visiblePart(boxes: Iterable<HintRect>, area: HintRect): HintRect | null {
  for (const box of boxes) {
    const width = box.right - box.left, height = box.bottom - box.top;
    if (!(width > 0 && height > 0)) continue;
    const part = { left: Math.max(box.left, area.left), top: Math.max(box.top, area.top), right: Math.min(box.right, area.right), bottom: Math.min(box.bottom, area.bottom) };
    if (part.right - part.left >= Math.min(width / 2, 8) && part.bottom - part.top >= Math.min(height / 2, 12)) return part;
  }
  return null;
}

/** How much of a label stands above its link: the rest lies over the space over the link's letters. */
const RAISED = 0.8;

/**
 * Where each label's top left corner goes: over the start of its link, raised,
 * inside `area`. In a list of links, as a contents page is, a raised label
 * would hide the start of the link over it; there it stands just before its
 * own link, or on its start where the area ends. One that would cover an earlier one moves right of it, and at the
 * right edge down a row.
 */
export function placeHints(links: readonly { box: HintRect }[], sizes: readonly { width: number; height: number }[], area: HintRect): { left: number; top: number }[] {
  const placed: HintRect[] = [];
  return links.map(({ box }, index) => {
    const { width, height } = sizes[index]!;
    const lastLeft = Math.max(area.left, area.right - width), lastTop = Math.max(area.top, area.bottom - height);
    const listed = links.some(({ box: other }) => other !== box && inList(box, other, height * RAISED));
    const before = { left: Math.max(box.left - width - BEFORE_GAP, area.left), top: (box.top + box.bottom - height) / 2 };
    const free = listed && !links.some(({ box: other }) => other !== box && overlap({ ...before, right: before.left + width, bottom: before.top + height }, other));
    const start = free ? before.left : Math.min(Math.max(box.left, area.left), lastLeft);
    let left = start, top = Math.min(Math.max(free ? before.top : box.top - height * RAISED, area.top), lastTop);
    // Each move passes one label at least, so this ends.
    for (let moves = 0; moves <= placed.length * 2; moves++) {
      const under = placed.find(other => overlap({ left, top, right: left + width, bottom: top + height }, other));
      if (!under) break;
      if (under.right <= lastLeft) left = under.right;
      else if (under.bottom <= lastTop) { left = start; top = under.bottom; }
      else break;
    }
    placed.push({ left, top, right: left + width, bottom: top + height });
    return { left, top };
  });
}

/** Between a label before its link and the link. */
const BEFORE_GAP = 2;

const overlap = (a: HintRect, b: HintRect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

/** How far apart the starts of two rows of one list can be: an indent. Links in lines of text start further apart. */
const INDENT = 48;

/** Whether two links are rows of one list with less than `room` between them, so that a raised label has no room. */
function inList(box: HintRect, other: HintRect, room: number): boolean {
  if (Math.abs(box.left - other.left) > INDENT) return false;
  const over = (upper: HintRect, lower: HintRect) => (upper.top + upper.bottom) / 2 < lower.top && lower.top - upper.bottom < room;
  return over(box, other) || over(other, box);
}
