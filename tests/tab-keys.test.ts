import { expect, test } from "bun:test";
import { resolveTabKey } from "../src/reader/interactions";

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
