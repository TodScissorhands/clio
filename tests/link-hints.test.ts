import { expect, test } from "bun:test";
import { hintLabels, hintStep, MAX_HINTS, placeHints, visiblePart } from "../src/reader/linkHints";

const key = (name: string, init: Partial<Record<"ctrlKey" | "metaKey" | "altKey" | "shiftKey", boolean>> = {}) =>
  ({ key: name, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...init });

test("one letter up to 14 links, two for all of more, none past 196", () => {
  expect(hintLabels(0)).toEqual([]);
  expect(hintLabels(1)).toEqual(["s"]);
  expect(hintLabels(14).join(" ")).toBe("s a d f j k l e w c m p g h");
  expect(hintLabels(15).every(label => label.length === 2)).toBe(true);
  expect(hintLabels(15).slice(0, 3)).toEqual(["ss", "sa", "sd"]);
  expect(MAX_HINTS).toBe(196);
  expect(hintLabels(196)).toHaveLength(196);
  expect(hintLabels(200)).toHaveLength(196);
});

test("no label repeats or is the start of another", () => {
  for (const count of [1, 14, 15, 196, 200]) {
    const labels = hintLabels(count);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels.some((label, i) => labels.some((other, j) => i !== j && other.startsWith(label)))).toBe(false);
  }
});

test("a letter picks, or narrows and then picks", () => {
  expect(hintStep(hintLabels(3), "", key("d"))).toEqual({ kind: "pick", index: 2 });
  // Caps Lock alone.
  expect(hintStep(hintLabels(3), "", key("D"))).toEqual({ kind: "pick", index: 2 });
  const two = hintLabels(20);
  expect(hintStep(two, "", key("a"))).toEqual({ kind: "typed", typed: "a" });
  expect(hintStep(two, "a", key("s"))).toEqual({ kind: "pick", index: 14 });
});

test("Backspace takes a letter back, or the letters away; Escape takes them away", () => {
  const two = hintLabels(20);
  expect(hintStep(two, "a", key("Backspace"))).toEqual({ kind: "typed", typed: "" });
  expect(hintStep(two, "", key("Backspace"))).toEqual({ kind: "close" });
  expect(hintStep(two, "a", key("Escape"))).toEqual({ kind: "close" });
});

test("f takes the letters away unless a label starts with it", () => {
  expect(hintStep(hintLabels(3), "", key("f"))).toEqual({ kind: "close" });
  expect(hintStep(hintLabels(4), "", key("f"))).toEqual({ kind: "pick", index: 3 });
  // 20 links: labels start with s and a only. 60: some start with f.
  expect(hintStep(hintLabels(20), "a", key("f"))).toEqual({ kind: "pick", index: 17 });
  expect(hintStep(hintLabels(16), "a", key("f"))).toEqual({ kind: "close" });
  expect(hintStep(hintLabels(43), "f", key("f"))).toEqual({ kind: "nothing" });
});

test("a letter that fits nothing and a bare modifier do nothing; every other key leaves", () => {
  const labels = hintLabels(3);
  for (const name of ["q", "z", "j", "é", "Shift", "Control", "CapsLock"]) expect(hintStep(labels, "", key(name))).toEqual({ kind: "nothing" });
  // Shift going down with its own flag set, as browsers send it.
  expect(hintStep(labels, "", key("Shift", { shiftKey: true }))).toEqual({ kind: "nothing" });
  for (const name of ["ArrowDown", " ", "PageDown", "Enter", "Tab", ":", "/", "3", "Alt"]) expect(hintStep(labels, "", key(name))).toEqual({ kind: "leave" });
  for (const held of ["ctrlKey", "metaKey", "altKey", "shiftKey"] as const) {
    expect(hintStep(labels, "", key("s", { [held]: true }))).toEqual({ kind: "leave" });
    expect(hintStep(labels, "", key("Backspace", { [held]: true }))).toEqual({ kind: "leave" });
  }
});

const area = { left: 0, top: 0, right: 200, bottom: 100 };
const link = (left: number, top: number, width = 40, height = 10) => ({ box: { left, top, right: left + width, bottom: top + height } });
const size = { width: 20, height: 10 };

test("a label stands at the start of its link, raised, inside the reading area", () => {
  expect(placeHints([link(50, 50)], [size], area)).toEqual([{ left: 50, top: 42 }]);
  expect(placeHints([link(0, 0), link(195, 95)], [size, size], area)).toEqual([{ left: 0, top: 0 }, { left: 180, top: 87 }]);
});

test("labels never cover each other: the later one moves right, at the edge down", () => {
  expect(placeHints([link(50, 50), link(55, 50), link(60, 50)], [size, size, size], area).map(at => at.left)).toEqual([50, 70, 90]);
  expect(placeHints([link(175, 50), link(178, 50)], [size, size], area)).toEqual([{ left: 175, top: 42 }, { left: 178, top: 52 }]);
  const many = Array.from({ length: 60 }, (_, i) => link((i % 6) * 9, 20 + Math.floor(i / 6) * 4));
  const wide = { left: 0, top: 0, right: 2000, bottom: 1000 };
  const at = placeHints(many, many.map(() => size), wide);
  for (let i = 0; i < at.length; i++) for (let j = 0; j < i; j++) {
    const [a, b] = [at[i]!, at[j]!];
    expect(a.left < b.left + 20 && a.left + 20 > b.left && a.top < b.top + 10 && a.top + 10 > b.top).toBe(false);
  }
});

test("a link counts by its first part that can be read", () => {
  const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });
  expect(visiblePart([box(10, 10, 50, 20)], area)).toEqual(box(10, 10, 50, 20));
  // Over two lines, the first above the area; cut off by more than half; wholly outside; nothing to see.
  expect(visiblePart([box(150, -10, 200, 0), box(0, 2, 60, 12)], area)).toEqual(box(0, 2, 60, 12));
  expect(visiblePart([box(10, -6, 50, 4)], area)).toBeNull();
  expect(visiblePart([box(10, -4, 50, 6)], area)).toEqual(box(10, 0, 50, 6));
  expect(visiblePart([box(300, 10, 350, 20)], area)).toBeNull();
  expect(visiblePart([box(10, 10, 10, 20)], area)).toBeNull();
});

test("in a list of links a label stands before its own link, not over the one above", () => {
  const row = (left: number, top: number) => ({ box: { left, top, right: left + 100, bottom: top + 14 } });
  const list = [row(40, 20), row(60, 36), row(60, 52)];
  expect(placeHints(list, list.map(() => size), area)).toEqual([{ left: 18, top: 22 }, { left: 38, top: 38 }, { left: 38, top: 54 }]);
  // No room before them, or another link there: raised as ever.
  expect(placeHints([row(5, 20), row(5, 36)], [size, size], area).map(at => at.left)).toEqual([5, 5]);
  expect(placeHints([link(40, 20), link(52, 20), link(52, 32)], [size, size, size], area)[1]).toEqual({ left: 52, top: 12 });
  // A line of text between two links leaves room to raise a label.
  expect(placeHints([row(40, 20), row(40, 50)], [size, size], area)).toEqual([{ left: 40, top: 12 }, { left: 40, top: 42 }]);
});
