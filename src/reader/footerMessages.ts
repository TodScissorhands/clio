/**
 * The footer's messages, the same in both readers (docs/DESIGN.md, Reader
 * status). One shows at a time, in the title's place: the newest wins. A short
 * one goes after its time, or for good when a newer one takes its place; a
 * lasting one stays until solved and comes back when the short one over it ends.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

/** `text` is bright: what changed. `detail` is dim, after it, or before it with `detailFirst` ("Next time: g"). `error`: something failed, and the text has the error colour. */
export type FooterMessage = { text: string; detail?: string; detailFirst?: boolean; error?: boolean };

/** What failed, as a message in the error colour. */
export const failure = (text: string): FooterMessage => ({ text, error: true });

/** Who says it: a source's new message replaces its old one. */
export type MessageSource = "search" | "search-error" | "whisper" | "hint" | "highlights" | "bookmarks" | "mark" | "position" | "opening" | "jump";

/** How long a message shows, in milliseconds. */
export const MESSAGE_MS = 3000;

export type FooterPost = { id: number; source: MessageSource; message: FooterMessage; /** When it goes; null: when solved. */ until: number | null };

export type FooterPosts = {
  readonly short: FooterPost | null;
  /** Oldest first. */
  readonly lasting: readonly FooterPost[];
  /** What a screen reader is told: each message as it is posted, never one that comes back. */
  readonly said: FooterPost | null;
};

export const NO_POSTS: FooterPosts = { short: null, lasting: [], said: null };

const same = (a: FooterMessage, b: FooterMessage) => a.text === b.text && a.detail === b.detail && a.detailFirst === b.detailFirst && !a.error === !b.error;

/** Takes a source's message away. */
export function clearPost(posts: FooterPosts, source: MessageSource): FooterPosts {
  const held = (post: FooterPost | null) => post?.source === source;
  if (!held(posts.short) && !posts.lasting.some(held) && !held(posts.said)) return posts;
  return { short: held(posts.short) ? null : posts.short, lasting: posts.lasting.filter(post => !held(post)), said: held(posts.said) ? null : posts.said };
}

/** The newest message wins: a short one under it is gone, a lasting one waits. */
export function addPost(posts: FooterPosts, post: FooterPost): FooterPosts {
  // The same thing still waiting (a save that fails again and again) is not news.
  if (post.until === null && posts.lasting.some(other => other.source === post.source && same(other.message, post.message))) return posts;
  const rest = clearPost(posts, post.source);
  // A title is never read out: the window has it.
  const said = post.source === "whisper" ? rest.said : post;
  return post.until === null ? { short: null, lasting: [...rest.lasting, post], said } : { short: post, lasting: rest.lasting, said };
}

/** New words for a message that shows: the same one, with the time it had left, and not said again. */
export function updatePost(posts: FooterPosts, source: MessageSource, message: FooterMessage): FooterPosts {
  const stale = (post: FooterPost) => post.source === source && !same(post.message, message);
  if (!(posts.short && stale(posts.short)) && !posts.lasting.some(stale)) return posts;
  const renewed = (post: FooterPost) => stale(post) ? { ...post, message } : post;
  return { ...posts, short: posts.short && renewed(posts.short), lasting: posts.lasting.map(renewed) };
}

/** The posts at `now`: a short one whose time is up is gone. */
export function expirePosts(posts: FooterPosts, now: number): FooterPosts {
  return posts.short?.until != null && posts.short.until <= now ? clearPost(posts, posts.short.source) : posts;
}

/** The one to show, of `sources` if given. */
export function shownPost(posts: FooterPosts, sources?: readonly MessageSource[]): FooterPost | null {
  const fits = (post: FooterPost) => !sources || sources.includes(post.source);
  return posts.short && fits(posts.short) ? posts.short : posts.lasting.filter(fits).pop() ?? null;
}

/** The whole message, as it reads. */
export function messageText({ text, detail, detailFirst }: FooterMessage): string {
  return detail ? detailFirst ? `${detail} ${text}` : `${text} ${detail}` : text;
}

/** What the palette's bar shows while its input covers the footer. */
const PALETTE_SOURCES: readonly MessageSource[] = ["highlights", "bookmarks", "mark", "hint"];

// One count for all readers of a window: a higher id is a newer message.
let lastId = 0;

/** One reader's messages. `paletteOpen`: the palette's bar shows (and says) them. `first`: one that waits from the start. */
export function useFooterMessages(paletteOpen: boolean, first?: { source: MessageSource; message: FooterMessage }) {
  const [posts, setPosts] = useState<FooterPosts>(() => first ? addPost(NO_POSTS, { ...first, id: ++lastId, until: null }) : NO_POSTS);
  const clear = useCallback((source: MessageSource) => setPosts(current => clearPost(current, source)), []);
  /** Shows a message for `ms`, or until solved (null); an empty one takes the source's message away. */
  const post = useCallback((source: MessageSource, message: FooterMessage | string | null, ms: number | null = MESSAGE_MS) => {
    const said = typeof message === "string" ? { text: message } : message;
    if (!said?.text) { clear(source); return; }
    const entry = { id: ++lastId, source, message: said, until: ms === null ? null : performance.now() + ms };
    setPosts(current => addPost(current, entry));
  }, []);
  const update = useCallback((source: MessageSource, message: FooterMessage) => setPosts(current => updatePost(current, source, message)), []);
  /** Another tab was shown: what was said briefly before is over. */
  const endShort = useCallback(() => setPosts(current => current.short ? clearPost(current, current.short.source) : current), []);
  const { short } = posts;
  useEffect(() => {
    if (short?.until == null) return;
    const until = short.until;
    const timer = setTimeout(() => setPosts(current => expirePosts(current, until)), Math.max(0, until - performance.now()));
    return () => clearTimeout(timer);
  }, [short]);
  // The palette's bar said it: closing the palette does not say it again.
  const saidByPalette = paletteOpen && !!posts.said && PALETTE_SOURCES.includes(posts.said.source);
  useLayoutEffect(() => { if (saidByPalette) setPosts(current => ({ ...current, said: null })); }, [saidByPalette, posts.said]);
  return useMemo(() => ({
    post, clear, update, endShort,
    shown: shownPost(posts),
    said: posts.said && !saidByPalette ? messageText(posts.said.message) : "",
    inPalette: shownPost(posts, PALETTE_SOURCES)?.message,
    /** Beside an open footer input, whose own words come first: only what became of a highlight. */
    besideInput: shownPost(posts, ["highlights"])?.message,
    /** Something other than the title: an EPUB tab's own footer then shows, not the shell's. */
    any: posts.lasting.length > 0 || !!posts.short && posts.short.source !== "whisper",
  }), [posts, saidByPalette]);
}

export type FooterMessages = ReturnType<typeof useFooterMessages>;

/**
 * The search's message while reading: its count for three seconds after each
 * step (`ask`: n, N, and closing the search input), and Searching… while the
 * search asked for runs. A search that came back with its tab says nothing
 * until asked.
 */
export function useSearchMessage(messages: FooterMessages, message: FooterMessage | null, active: number, atRest: boolean) {
  const [asked, setAsked] = useState<object | null>(null);
  const running = message?.text === "Searching…", counted = !!message && !running;
  const last = useRef({ counted: false, active });
  const ask = useCallback(() => setAsked({}), []);
  useLayoutEffect(() => {
    // A step that had to wait for the search to find its match.
    const stepped = atRest && counted && last.current.counted && last.current.active !== active;
    last.current = { counted, active };
    if (!message || asked && !atRest) { messages.clear("search"); setAsked(null); }
    else if (asked && running) messages.post("search", message, null);
    else if (asked || stepped) { messages.post("search", message); setAsked(null); }
    else messages.update("search", message);
  }, [asked, message?.text, message?.detail, active]);
  /** The tab was left or shown again: an old search is quiet. */
  const quiet = useCallback(() => { if (!running) { setAsked(null); messages.clear("search"); } }, [running, messages.clear]);
  /** Escape: it goes, also while the search runs. */
  const forget = useCallback(() => { setAsked(null); messages.clear("search"); }, [messages.clear]);
  /** `pending`: asked for and about to show, so the footer is this reader's from the render that asks. */
  return { ask, quiet, forget, pending: !!asked && !!message };
}
