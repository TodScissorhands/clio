import { expect, test } from "bun:test";
import { createNavigationHistory, NAVIGATION_HISTORY_LIMIT } from "../src/reader/navigationHistory";
import { EPUB_READER_COMMANDS, READER_COMMANDS, resolveHistoryKey, resolveTabKey } from "../src/reader/interactions";
import { commandLineMatches } from "../src/reader/clioIndex";

const history = () => createNavigationHistory<string>((a, b) => a === b);

test("back returns to the place left before a jump, and forward undoes it", () => {
  const h = history();
  expect(h.canGoBack).toBe(false);
  expect(h.back("a")).toBeNull();
  h.record("a"); // jump a → b
  h.record("b"); // jump b → c
  expect(h.canGoBack).toBe(true);
  expect(h.back("c")).toBe("b");
  expect(h.back("b")).toBe("a");
  expect(h.canGoBack).toBe(false);
  expect(h.forward("a")).toBe("b");
  expect(h.forward("b")).toBe("c");
  expect(h.canGoForward).toBe(false);
});

test("a new jump clears forward", () => {
  const h = history();
  h.record("a");
  expect(h.back("b")).toBe("a");
  expect(h.canGoForward).toBe(true);
  h.record("a"); // jump a → d
  expect(h.canGoForward).toBe(false);
  expect(h.back("d")).toBe("a");
});

test("repeated places are not stacked, and the current place is skipped", () => {
  const h = history();
  h.record("a");
  h.record("a");
  h.record("b");
  expect(h.back("b")).toBe("a");
  expect(h.back("a")).toBeNull();
});

test("each direction keeps at most the newest 50 places", () => {
  expect(NAVIGATION_HISTORY_LIMIT).toBe(50);
  const h = history();
  for (let i = 0; i < 60; i++) h.record(`p${i}`);
  const seen: string[] = [];
  let here = "end";
  for (let target = h.back(here); target !== null; target = h.back(here)) { seen.push(target); here = target; }
  expect(seen).toHaveLength(50);
  expect(seen[0]).toBe("p59");
  expect(seen.at(-1)).toBe("p10");
});

test("clear forgets both directions", () => {
  const h = history();
  h.record("a"); h.record("b"); h.back("c");
  h.clear();
  expect(h.canGoBack).toBe(false);
  expect(h.canGoForward).toBe(false);
});

const key = (key: string, modifiers: Partial<{ ctrl: boolean; alt: boolean; shift: boolean; meta: boolean }> = {}) => ({
  key, code: key, ctrlKey: !!modifiers.ctrl, altKey: !!modifiers.alt, shiftKey: !!modifiers.shift, metaKey: !!modifiers.meta,
});

test("Backspace is back and Shift+Backspace forward, with no other modifier", () => {
  expect(resolveHistoryKey(key("Backspace"))).toBe("history_back");
  expect(resolveHistoryKey(key("Backspace", { shift: true }))).toBe("history_forward");
  for (const modifier of ["ctrl", "alt", "meta"] as const) {
    expect(resolveHistoryKey(key("Backspace", { [modifier]: true }))).toBeNull();
    expect(resolveHistoryKey(key("Backspace", { [modifier]: true, shift: true }))).toBeNull();
  }
  // Alt+Left / Alt+Right are no longer history keys: Alt is the tab list's.
  expect(resolveHistoryKey(key("ArrowLeft", { alt: true }))).toBeNull();
  expect(resolveHistoryKey(key("ArrowRight", { alt: true }))).toBeNull();
  expect(resolveHistoryKey(key("Delete"))).toBeNull();
  // They are not tab keys, and the tab keys are not history keys.
  expect(resolveTabKey(key("Backspace"))).toBeNull();
  expect(resolveTabKey(key("Backspace", { shift: true }))).toBeNull();
  expect(resolveHistoryKey(key("1", { alt: true }))).toBeNull();
});

test("the palette shows the history keys", () => {
  for (const commands of [READER_COMMANDS, EPUB_READER_COMMANDS]) {
    expect(commands.find(c => c.id === "history_back")?.shortcut).toBe("Backspace");
    expect(commands.find(c => c.id === "history_forward")?.shortcut).toBe("Shift+Backspace");
  }
});

test("both readers offer back and forward in the Index, and PDF offers its contents", () => {
  for (const commands of [READER_COMMANDS, EPUB_READER_COMMANDS]) {
    expect(commandLineMatches("back", commands).map(c => c.id)).toEqual(["history_back"]);
    expect(commandLineMatches("forward", commands).map(c => c.id)).toEqual(["history_forward"]);
  }
  for (const query of ["contents", "toc"]) {
    expect(commandLineMatches(query, READER_COMMANDS).map(c => c.id)).toEqual(["go_to_contents"]);
    expect(commandLineMatches(query, EPUB_READER_COMMANDS).map(c => c.id)).toEqual(["go_to_chapter"]);
  }
});
