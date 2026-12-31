import { expect, test } from "bun:test";
import { createKeyRepeatTracker, resolveDirectReaderKey, resolveTabKey } from "../src/reader/interactions";

const key = (key: string, modifiers: Partial<{ ctrl: boolean; alt: boolean; shift: boolean; meta: boolean }> = {}, code = "") => ({
  key, code, ctrlKey: !!modifiers.ctrl, altKey: !!modifiers.alt, shiftKey: !!modifiers.shift, metaKey: !!modifiers.meta,
});

test("Ctrl+T opens a new tab and Ctrl+Shift+T reopens the last closed one", () => {
  expect(resolveTabKey(key("t", { ctrl: true }, "KeyT"))).toEqual({ kind: "new_tab" });
  expect(resolveTabKey(key("T", { ctrl: true, shift: true }, "KeyT"))).toEqual({ kind: "reopen_closed_tab" });
  // Caps Lock alone does not mean Shift.
  expect(resolveTabKey(key("T", { ctrl: true }, "KeyT"))).toEqual({ kind: "new_tab" });
  expect(resolveTabKey(key("t"))).toBeNull();
  expect(resolveTabKey(key("t", { ctrl: true, alt: true }, "KeyT"))).toBeNull();
});

test("Ctrl+Tab steps the switcher forward and Ctrl+Shift+Tab back", () => {
  expect(resolveTabKey(key("Tab", { ctrl: true }, "Tab"))).toEqual({ kind: "relative", direction: 1 });
  expect(resolveTabKey(key("Tab", { ctrl: true, shift: true }, "Tab"))).toEqual({ kind: "relative", direction: -1 });
  expect(resolveTabKey(key("Tab", {}, "Tab"))).toBeNull();
  expect(resolveTabKey(key("Tab", { alt: true }, "Tab"))).toBeNull();
});

test("Ctrl or Alt with 1..9 picks a tab; other digit chords are not tab keys", () => {
  for (let digit = 1; digit <= 9; digit++) {
    expect(resolveTabKey(key(String(digit), { ctrl: true }, `Digit${digit}`))).toEqual({ kind: "number", digit });
    expect(resolveTabKey(key(String(digit), { alt: true }, `Digit${digit}`))).toEqual({ kind: "number", digit });
  }
  // Layouts whose digit row types other characters still match by code.
  expect(resolveTabKey(key("&", { ctrl: true }, "Digit1"))).toEqual({ kind: "number", digit: 1 });
  expect(resolveTabKey(key("0", { ctrl: true }, "Digit0"))).toBeNull();
  expect(resolveTabKey(key("1", {}, "Digit1"))).toBeNull();
  expect(resolveTabKey(key("1", { ctrl: true, alt: true }, "Digit1"))).toBeNull();
  expect(resolveTabKey(key("!", { ctrl: true, shift: true }, "Digit1"))).toBeNull();
  expect(resolveTabKey(key("1", { meta: true }, "Digit1"))).toBeNull();
});

test("chrome-size chords Ctrl+Alt+0 / Ctrl+Alt+= are never tab keys", () => {
  for (const [k, code] of [["0", "Digit0"], ["=", "Equal"], ["-", "Minus"]]) expect(resolveTabKey(key(k!, { ctrl: true, alt: true }, code))).toBeNull();
});

test("Ctrl+PageUp and Ctrl+PageDown stay page turns", () => {
  expect(resolveTabKey(key("PageUp", { ctrl: true }, "PageUp"))).toBeNull();
  expect(resolveTabKey(key("PageDown", { ctrl: true }, "PageDown"))).toBeNull();
});

test("Ctrl+Shift+PageUp and Ctrl+Shift+PageDown move the active tab", () => {
  expect(resolveTabKey(key("PageDown", { ctrl: true, shift: true }, "PageDown"))).toEqual({ kind: "move", direction: 1 });
  expect(resolveTabKey(key("PageUp", { ctrl: true, shift: true }, "PageUp"))).toEqual({ kind: "move", direction: -1 });
  // Shift alone keeps ordinary page-key behaviour, and Alt is not a tab chord.
  expect(resolveTabKey(key("PageDown", { shift: true }, "PageDown"))).toBeNull();
  expect(resolveTabKey(key("PageDown", { ctrl: true, shift: true, alt: true }, "PageDown"))).toBeNull();
});

// The direct reader keys (docs/reader-controls.md). Letter case comes from
// Shift: Caps Lock alone ("B" without shiftKey) keeps the plain meaning, and
// Shift with Caps Lock on ("b" with shiftKey) is still Shift.
const letter = (l: string, shift: boolean, caps: boolean) => key(caps !== shift ? l.toUpperCase() : l, { shift }, `Key${l.toUpperCase()}`);

test("plain direct keys work in both readers, with or without Caps Lock", () => {
  const plain: [string, string][] = [["a", "show_highlights"], ["b", "show_tabs"], ["t", "go_to_contents"], ["c", "toggle_continuous_scrolling"], ["d", "look_up_word"]];
  for (const kind of ["pdf", "epub"] as const) {
    for (const caps of [false, true]) {
      for (const [l, command] of plain) {
        expect(resolveDirectReaderKey(letter(l, false, caps), kind)).toBe(command as never);
        expect(resolveDirectReaderKey(letter(l, true, caps), kind)).toBeNull();
      }
      expect(resolveDirectReaderKey(letter("h", true, caps), kind)).toBe("highlight_selection");
      // The character counts: Shift+1 is `!` on a US layout, and the way to a 1 on a French one.
      for (const [index, color] of (["yellow", "green", "blue", "red", "purple"] as const).entries()) for (const shift of [false, true])
        expect(resolveDirectReaderKey({ ...letter(String(index + 1), shift, caps), key: String(index + 1) }, kind)).toBe(`highlight_${color}`);
      for (const key of ["0", "6", "!"]) expect(resolveDirectReaderKey({ ...letter("1", key === "!", caps), key }, kind)).toBeNull();
      expect(resolveDirectReaderKey(letter("m", true, caps), kind)).toBe("show_bookmarks");
      expect(resolveDirectReaderKey(letter("g", true, caps), kind)).toBe("goto_end");
      // Plain h, m and g keep their meanings: pan, add a bookmark, the page or percent editor.
      expect(resolveDirectReaderKey(letter("h", false, caps), kind)).toBeNull();
      expect(resolveDirectReaderKey(letter("m", false, caps), kind)).toBeNull();
    }
    expect(resolveDirectReaderKey(key("]", {}, "BracketRight"), kind)).toBe("next_chapter");
    expect(resolveDirectReaderKey(key("[", {}, "BracketLeft"), kind)).toBe("previous_chapter");
    expect(resolveDirectReaderKey(key("b", { alt: true }, "KeyB"), kind)).toBeNull();
    // Ctrl+A stays Select all.
    expect(resolveDirectReaderKey(key("a", { ctrl: true }, "KeyA"), kind)).toBeNull();
    expect(resolveDirectReaderKey(key("b", { meta: true }, "KeyB"), kind)).toBeNull();
    expect(resolveDirectReaderKey(key("d", { ctrl: true }, "KeyD"), kind)).toBeNull();
    expect(resolveDirectReaderKey(key("d", { alt: true }, "KeyD"), kind)).toBeNull();
    expect(resolveDirectReaderKey(key("b", { ctrl: true }, "KeyB"), kind)).toBeNull();
  }
});

test("EPUB: n and Shift+N are search matches, g the percent editor, r the theme, Home and End the edges", () => {
  for (const caps of [false, true]) {
    expect(resolveDirectReaderKey(letter("n", false, caps), "epub")).toBe("next_item");
    expect(resolveDirectReaderKey(letter("n", true, caps), "epub")).toBe("previous_item");
    expect(resolveDirectReaderKey(letter("g", false, caps), "epub")).toBe("goto_percent");
    expect(resolveDirectReaderKey(letter("r", false, caps), "epub")).toBe("toggle_recolor");
    // f puts letters on the links in both; Shift+F is only the PDF's fit spread.
    expect(resolveDirectReaderKey(letter("f", false, caps), "epub")).toBe("show_links");
    expect(resolveDirectReaderKey(letter("f", true, caps), "epub")).toBeNull();
    expect(resolveDirectReaderKey(letter("f", false, caps), "pdf")).toBe("show_links");
    expect(resolveDirectReaderKey(letter("f", true, caps), "pdf")).not.toBe("show_links");
    // o opens in this tab and Shift+O in a new one; Ctrl+O and Ctrl+T are routed elsewhere.
    for (const kind of ["pdf", "epub"] as const) {
      expect(resolveDirectReaderKey(letter("o", false, caps), kind)).toBe("open_document");
      expect(resolveDirectReaderKey(letter("o", true, caps), kind)).toBe("open_in_new_tab");
      expect(resolveDirectReaderKey(key("o", { ctrl: true }, "KeyO"), kind)).toBeNull();
      expect(resolveDirectReaderKey(key("o", { alt: true }, "KeyO"), kind)).toBeNull();
    }
  }
  // Ctrl+F stays search, routed elsewhere.
  expect(resolveDirectReaderKey(key("f", { ctrl: true }, "KeyF"), "epub")).toBeNull();
  expect(resolveDirectReaderKey(key("Home", {}, "Home"), "epub")).toBe("goto_beginning");
  expect(resolveDirectReaderKey(key("End", {}, "End"), "epub")).toBe("goto_end");
  // PDF keeps its own n, g, r, Home and End handling in the router.
  for (const l of ["n", "g", "r"]) expect(resolveDirectReaderKey(letter(l, false, false), "pdf")).toBeNull();
  expect(resolveDirectReaderKey(key("Home", {}, "Home"), "pdf")).toBeNull();
});

test("EPUB text size: + and -, Ctrl+= and Ctrl+-; PDF zoom keys are left alone; Ctrl+Alt is chrome size", () => {
  expect(resolveDirectReaderKey(key("+", { shift: true }, "Equal"), "epub")).toBe("epub_text_larger");
  expect(resolveDirectReaderKey(key("-", {}, "Minus"), "epub")).toBe("epub_text_smaller");
  expect(resolveDirectReaderKey(key("+", {}, "NumpadAdd"), "epub")).toBe("epub_text_larger");
  expect(resolveDirectReaderKey(key("=", { ctrl: true }, "Equal"), "epub")).toBe("epub_text_larger");
  expect(resolveDirectReaderKey(key("+", { ctrl: true, shift: true }, "Equal"), "epub")).toBe("epub_text_larger");
  expect(resolveDirectReaderKey(key("-", { ctrl: true }, "Minus"), "epub")).toBe("epub_text_smaller");
  expect(resolveDirectReaderKey(key("=", { ctrl: true, alt: true }, "Equal"), "epub")).toBeNull();
  expect(resolveDirectReaderKey(key("-", { ctrl: true, alt: true }, "Minus"), "epub")).toBeNull();
  for (const [k, mods, code] of [["+", { shift: true }, "Equal"], ["-", {}, "Minus"], ["=", { ctrl: true }, "Equal"], ["-", { ctrl: true }, "Minus"]] as const) {
    expect(resolveDirectReaderKey(key(k, mods, code), "pdf")).toBeNull();
  }
});

test("no direct key is a tab key, and no tab key is a direct key", () => {
  for (const kind of ["pdf", "epub"] as const) {
    for (const l of ["b", "t", "c", "h", "m", "g", "n", "r", "f"]) {
      for (const shift of [false, true]) expect(resolveTabKey(letter(l, shift, false))).toBeNull();
    }
    expect(resolveDirectReaderKey(key("t", { ctrl: true }, "KeyT"), kind)).toBeNull();
    expect(resolveDirectReaderKey(key("1", { alt: true }, "Digit1"), kind)).toBeNull();
  }
});

test("a press is a repeat only if this page saw the key go down since it last got the keyboard", () => {
  const keys = createKeyRepeatTracker();
  // A held key still repeats.
  expect(keys.press("AltLeft", false)).toBe(false);
  expect(keys.press("AltLeft", true)).toBe(true);
  expect(keys.press("AltLeft", true)).toBe(true);
  // Pressed here, released in another webview: WebKit still thinks it is down,
  // so the next press says repeat. Blur forgot it, so it counts as new.
  keys.reset();
  expect(keys.press("AltLeft", true)).toBe(false);
  expect(keys.press("AltLeft", true)).toBe(true);
  // Keyup forgets only that key.
  keys.press("KeyB", false);
  keys.release("AltLeft");
  expect(keys.press("AltLeft", true)).toBe(false);
  expect(keys.press("KeyB", true)).toBe(true);
  // Never a repeat unless WebKit says so too.
  expect(keys.press("KeyB", false)).toBe(false);
});

test("keys pressed while a waking EPUB tab's picture shows wait for its book, but not lone modifiers or used keys", async () => {
  const { queuedKeyFor } = await import("../src/workspace/useEpubTabs");
  const event = (key: string, code: string, extra: Partial<KeyboardEvent> = {}) =>
    ({ key, code, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, defaultPrevented: false, isComposing: false, ...extra }) as KeyboardEvent;
  expect(queuedKeyFor(event("PageDown", "PageDown"))).toEqual({ key: "PageDown", code: "PageDown", shiftKey: false, ctrlKey: false, altKey: false, metaKey: false });
  expect(queuedKeyFor(event(" ", "Space", { shiftKey: true }))?.shiftKey).toBe(true);
  for (const modifier of ["Control", "Shift", "Alt", "Meta", "AltGraph", "CapsLock"]) expect(queuedKeyFor(event(modifier, `${modifier}Left`))).toBeNull();
  // A key the shell used (a tab key) or one typed into an IME is not the book's.
  expect(queuedKeyFor(event("Tab", "Tab", { ctrlKey: true, defaultPrevented: true }))).toBeNull();
  expect(queuedKeyFor(event("a", "KeyA", { isComposing: true }))).toBeNull();
  expect(queuedKeyFor(event("x".repeat(33), "KeyX"))).toBeNull();
});
