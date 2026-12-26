import { expect, test } from "bun:test";
import { addPost, clearPost, expirePosts, failure, MESSAGE_MS, messageText, NO_POSTS, shownPost, updatePost } from "../src/reader/footerMessages";
import type { FooterPosts, MessageSource } from "../src/reader/footerMessages";

let id = 0;
/** One post at `now`; `ms` null waits until solved. */
const post = (posts: FooterPosts, source: MessageSource, text: string, now = 0, ms: number | null = MESSAGE_MS) =>
  addPost(posts, { id: ++id, source, message: { text }, until: ms === null ? null : now + ms });
const shown = (posts: FooterPosts) => shownPost(posts)?.message.text ?? null;

test("a message shows for three seconds; the same one again starts them over", () => {
  let posts = post(NO_POSTS, "highlights", "Highlight saved", 1000);
  expect(MESSAGE_MS).toBe(3000);
  expect(shown(expirePosts(posts, 3999))).toBe("Highlight saved");
  expect(shown(expirePosts(posts, 4000))).toBeNull();
  posts = post(posts, "highlights", "Highlight saved", 3500);
  expect(shown(expirePosts(posts, 6499))).toBe("Highlight saved");
  expect(shown(expirePosts(posts, 6500))).toBeNull();
});

test("the newest message wins, and a short one it covered does not come back", () => {
  let posts = post(NO_POSTS, "search", "3 / 54", 0);
  posts = post(posts, "whisper", "Moby-Dick; or, The Whale", 500, 1000);
  expect(shown(posts)).toBe("Moby-Dick; or, The Whale");
  expect(shown(expirePosts(posts, 1500))).toBeNull();
  // Its own timer ending later takes nothing else away.
  posts = post(posts, "bookmarks", "Bookmark saved", 1000);
  expect(shown(clearPost(posts, "search"))).toBe("Bookmark saved");
});

test("a lasting message waits under short ones and goes when solved", () => {
  let posts = post(NO_POSTS, "position", "Position not saved", 0, null);
  expect(shown(expirePosts(posts, 1e9))).toBe("Position not saved");
  posts = post(posts, "bookmarks", "Bookmark saved", 0);
  expect(shown(posts)).toBe("Bookmark saved");
  posts = expirePosts(posts, 3000);
  expect(shown(posts)).toBe("Position not saved");
  // A newer lasting one covers it too, and gives way when it is solved.
  posts = post(posts, "search", "Searching…", 3000, null);
  expect(shown(posts)).toBe("Searching…");
  posts = post(posts, "search", "3 / 54", 4000);
  expect(shown(posts)).toBe("3 / 54");
  posts = expirePosts(posts, 7000);
  expect(shown(posts)).toBe("Position not saved");
  // The same failure again is not news: it does not cover what shows.
  posts = post(posts, "highlights", "Highlight saved", 7000);
  expect(post(posts, "position", "Position not saved", 7100, null)).toBe(posts);
  expect(shown(clearPost(expirePosts(posts, 10_000), "position"))).toBeNull();
});

test("new words for a message keep its time and are not said again", () => {
  let posts = post(NO_POSTS, "search", "3 / 40", 0);
  posts = updatePost(posts, "search", { text: "3 / 54" });
  expect([shown(posts), posts.short?.until, posts.said?.message.text]).toEqual(["3 / 54", 3000, "3 / 40"]);
  expect(updatePost(posts, "search", { text: "3 / 54" })).toBe(posts);
  expect(updatePost(NO_POSTS, "search", { text: "3 / 54" })).toBe(NO_POSTS);
});

test("each message is said once: not when it comes back, and a title never", () => {
  let posts = post(NO_POSTS, "position", "Position not saved", 0, null);
  expect(posts.said?.message.text).toBe("Position not saved");
  posts = post(posts, "bookmarks", "Bookmark saved", 0);
  expect(posts.said?.message.text).toBe("Bookmark saved");
  posts = expirePosts(posts, 3000);
  expect([shown(posts), posts.said]).toEqual(["Position not saved", null]);
  expect(post(posts, "whisper", "Moby-Dick", 3000, 1000).said).toBeNull();
});

test("the palette's bar shows only what belongs there", () => {
  const posts = post(post(NO_POSTS, "bookmarks", "Storage unavailable", 0, null), "search", "3 / 54", 0);
  expect(shownPost(posts, ["highlights", "bookmarks"])?.message.text).toBe("Storage unavailable");
  expect(shownPost(posts, ["hint"])).toBeNull();
});

test("a message reads in one order, whichever part is bright", () => {
  expect(messageText({ text: "3 / 54", detail: "matches for “whale” · n next" })).toBe("3 / 54 matches for “whale” · n next");
  expect(messageText({ text: "g", detail: "Next time:", detailFirst: true })).toBe("Next time: g");
  expect(messageText({ text: "Bookmark saved" })).toBe("Bookmark saved");
});

test("a failure is marked as one, also when it says what a normal message said", () => {
  expect(failure("Could not save highlight")).toEqual({ text: "Could not save highlight", error: true });
  const posts = post(NO_POSTS, "bookmarks", "Storage unavailable", 0, null);
  const failed = addPost(posts, { id: ++id, source: "bookmarks", message: failure("Storage unavailable"), until: null });
  expect(shownPost(failed)?.message.error).toBe(true);
  // The same failure again is not news.
  expect(addPost(failed, { id: ++id, source: "bookmarks", message: failure("Storage unavailable"), until: null })).toBe(failed);
});
