/**
 * Keys pressed while the main window changes from one tab to another. The
 * books are webviews of their own, and the keyboard moves from one to the next
 * only when the next page is on screen, about 0.1 s after the tab key (longer
 * for a sleeping book). A key pressed meanwhile arrives wherever the keyboard
 * still is, but it is meant for the tab just chosen:
 *
 * - the reader being left passes its keys to the shell (`createKeyHandover`);
 * - the shell keeps those, and the ones it gets itself, for the tab chosen (useEpubTabs);
 * - the reader arriving holds the keys it gets until the shell has sent the
 *   ones pressed before them, and then plays all of them in order.
 *
 * Each key is taken in one place and acted on once.
 */
import { isKeyRepeat } from "./interactions";

/** A key pressed in one webview and acted on in another (QueuedKey in epub_session.rs). */
export type QueuedKey = { key: string; code: string; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean };
/** At most this many are passed on (MAX_QUEUED_KEYS in epub_session.rs). */
export const MAX_QUEUED_KEYS = 64;
/** How long a reader that has the keyboard waits for the shell's keys before it plays its own. */
export const HANDOVER_LIMIT_MS = 500;

const MODIFIERS = ["Control", "Shift", "Alt", "Meta", "AltGraph", "CapsLock"];

/**
 * Says a lone modifier pressed in `target` was used. WebKitGTK sends a key a
 * page did not use on to the widget with the keyboard, and lets the next key
 * through that one unseen. When the keyboard has moved to another book in
 * between, the first page keeps that mark, and swallows the first key
 * pressed when it is shown again.
 */
export function claimModifiers(target: Window): () => void {
  const claim = (event: KeyboardEvent) => { if (MODIFIERS.includes(event.key)) event.preventDefault(); };
  target.addEventListener("keydown", claim, true);
  return () => target.removeEventListener("keydown", claim, true);
}

/**
 * The key to pass on, or null for one that stays where it is: a lone modifier,
 * or a key the reader's own shortcuts would not see (IME composition).
 */
export function queuedKeyFor(event: KeyboardEvent): QueuedKey | null {
  if (event.defaultPrevented || event.isComposing) return null;
  if ([...MODIFIERS, "Dead", "Unidentified", "Process"].includes(event.key)) return null;
  if (!event.key || event.key.length > 32 || event.code.length > 32) return null;
  return { key: event.key, code: event.code, shiftKey: event.shiftKey, ctrlKey: event.ctrlKey, altKey: event.altKey, metaKey: event.metaKey };
}

/** The keys in `json` (an array, from the shell), without the malformed ones. */
export function parseQueuedKeys(json: string): QueuedKey[] {
  let keys: unknown;
  try { keys = JSON.parse(json); } catch { return []; }
  if (!Array.isArray(keys)) return [];
  return keys.filter(key => key && typeof key === "object" && typeof key.key === "string" && typeof key.code === "string")
    .map(key => ({ key: key.key, code: key.code, shiftKey: !!key.shiftKey, ctrlKey: !!key.ctrlKey, altKey: !!key.altKey, metaKey: !!key.metaKey }));
}

let playing = false;
/** Whether the key being handled now is one that is played. */
export const isPlayingKey = () => playing;

/**
 * Plays `key` as if typed now, a press and release on the element with focus,
 * and waits until what it opened is there: `/`, `g` and `:` open an input that
 * the next keys are typed into, which a key made by script does not do by itself.
 */
export async function playKey(key: QueuedKey): Promise<void> {
  const target = document.activeElement ?? document.body;
  const init: KeyboardEventInit = { ...key, bubbles: true, cancelable: true, composed: true };
  playing = true;
  try {
    const unused = target.dispatchEvent(new KeyboardEvent("keydown", init));
    if (unused && (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) && !key.ctrlKey && !key.altKey && !key.metaKey) {
      if (Array.from(key.key).length === 1) document.execCommand("insertText", false, key.key);
      else if (key.key === "Backspace") document.execCommand("delete");
    }
    target.dispatchEvent(new KeyboardEvent("keyup", init));
  } finally { playing = false; }
  await new Promise(resolve => setTimeout(resolve));
}

/** One reader's side of a tab change. `pass` sends a key to the shell. */
export function createKeyHandover(pass: (key: QueuedKey) => void, play: (key: QueuedKey) => Promise<void> = playKey) {
  // own: the keys are this book's. leaving: another tab was chosen, and the shell
  // decides whose they are. arriving: they wait for the ones the shell has.
  let state: "own" | "leaving" | "arriving" = "own";
  let limit: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  /** To be played: the shell's keys, then the ones pressed here. */
  const sent: QueuedKey[] = [], held: QueuedKey[] = [];
  const become = (next: typeof state) => { clearTimeout(limit); limit = undefined; state = next; };
  /** Everything not played yet is for the tab chosen now. */
  const passAll = () => { become("leaving"); for (const key of [...sent.splice(0), ...held.splice(0)]) pass(key); };
  /** Plays what waits, in order; a key pressed meanwhile follows. Then the keys are this book's. */
  const run = async () => {
    become("arriving");
    if (running) return;
    running = true;
    try {
      for (let key; state === "arriving" && (key = sent.shift() ?? held.shift());) await play(key);
    } finally { running = false; }
    if (state === "arriving") become("own");
  };
  return {
    /** A tab key that may show another tab was passed on. */
    leaving: passAll,
    /** This reader is about to be shown. */
    arriving() { if (!running) become("arriving"); },
    /** The shell's answer: this reader has the keyboard, and `keys` were pressed before it had. */
    settled(keys: readonly QueuedKey[]) { sent.push(...keys); void run(); },
    /** The keyboard left before the shell's answer: what was held here is for the next tab. */
    left() { if (state === "arriving" && held.length) passAll(); },
    /** Takes a key pressed during a change. False when it is this book's, now. */
    take(event: KeyboardEvent): boolean {
      if (state === "own" || playing) return false;
      const key = queuedKeyFor(event);
      if (!key) return false;
      // A held key's repeats count once.
      if (isKeyRepeat(event)) return true;
      if (state === "leaving") { pass(key); return true; }
      if (held.length < MAX_QUEUED_KEYS) held.push(key);
      if (!running) limit ??= setTimeout(() => void run(), HANDOVER_LIMIT_MS);
      return true;
    },
  };
}
