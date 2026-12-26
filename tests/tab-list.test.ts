import { expect, test } from "bun:test";
import { cutName, hyphenForm, listName, listTabText, planTabList, rangeText } from "../src/workspace/tabList";
import type { TabListPlan } from "../src/workspace/tabList";

/** A fixed-width font (`_` in the comments below is the active tab's room for a flag): every character is one unit wide (the gap, two characters, is 2). */
const measure = (text: string) => Array.from(text).length;
const texts = (plan: TabListPlan) => [
  ...(plan.start ? [plan.start.text] : []), ...plan.tabs.map(listTabText), ...(plan.end ? [plan.end.text] : []),
];
const widthOf = (plan: TabListPlan) => texts(plan).reduce((sum, text) => sum + measure(text), 0) + 2 * (texts(plan).length - 1);
const names = (count: number, name = "B.pdf") => Array.from({ length: count }, () => name);
const indexes = (plan: TabListPlan) => plan.tabs.map(tab => tab.index);
const LONG = "The Elements of Typographic Style.pdf";

test("list names: lowercase hyphen form, short cut at 12 and the lit full title at 30", () => {
  expect(hyphenForm("Müller-Brockmann: Grid  Systems")).toBe("müller-brockmann-grid-systems");
  expect(hyphenForm("  (Notes), vol. 2 ")).toBe("notes-vol-2");
  // A decomposed ü (as some file systems store it) is the same letter.
  expect(hyphenForm("Müller")).toBe("müller");
  expect(listName("foo_bar.pdf", false)).toBe("foo-bar");
  expect(listName("Müller-Brockmann Grid Systems in Graphic Design.pdf", false)).toBe("müller-broc…");
  expect(listName("Müller-Brockmann Grid Systems in Graphic Design.pdf", true)).toBe("müller-brockmann-grid-systems…");
  expect(Array.from(listName("Müller-Brockmann Grid Systems in Graphic Design.pdf", true))).toHaveLength(30);
  expect(listName(LONG, false)).toBe("the-element…");
  expect(listName(LONG, true)).toBe("the-elements-of-typographic-s…");
  expect(listName("Ulysses.pdf", true)).toBe("ulysses");
  // Exactly 12 is not cut; a cut never leaves a hyphen before the ellipsis.
  expect(cutName("abcdefghijkl", 12)).toBe("abcdefghijkl");
  expect(cutName("abcdefghij-klm", 12)).toBe("abcdefghij…");
  expect(rangeText(0, 30, "start")).toBe("‹1-31");
  expect(rangeText(39, 63, "end")).toBe("40-64›");
  expect(rangeText(0, 0, "start")).toBe("‹1");
  expect(rangeText(63, 63, "end")).toBe("64›");
});

test("five tabs that fit are all named, the lit one with its full title", () => {
  const plan = planTabList({ names: ["Alpha.pdf", "Beta.pdf", LONG, "Delta.pdf", "Echo.pdf"], lit: 2, active: 2, previous: 0 }, measure, 200);
  expect(plan.start).toBeNull();
  expect(plan.end).toBeNull();
  expect(texts(plan)).toEqual(["1:alpha-", "2:beta", "3:the-elements-of-typographic-s… ", "4:delta", "5:echo"]);
  expect(plan.tabs.map(tab => tab.lit)).toEqual([false, false, true, false, false]);
});

test("nine tabs that do not fit fall back to the short lit name, then to neighbours", () => {
  const input = { names: [LONG, ...names(8)], lit: 0, active: 0, previous: 1 };
  // Full lit: 33 + 4 + 7×3 + 8 gaps×2 = 74; short lit: 15 + 4 + 21 + 16 = 56.
  expect(texts(planTabList(input, measure, 74))[0]).toBe("1:the-elements-of-typographic-s… ");
  const short = planTabList(input, measure, 60);
  expect(short.start).toBeNull();
  expect(short.end).toBeNull();
  expect(texts(short)).toEqual(["1:the-element… ", "2:b-", "3:b", "4:b", "5:b", "6:b", "7:b", "8:b", "9:b"]);
  const narrow = planTabList(input, measure, 50);
  expect(narrow.tabs[0].name).toBe("the-element…");
  expect(narrow.end?.text.endsWith("-9›") || narrow.end?.text === "9›").toBe(true);
  expect(widthOf(narrow)).toBeLessThanOrEqual(50);
});

test("64 tabs fold into ranges at the edges, with no bare numbers, within the width", () => {
  const titles = Array.from({ length: 64 }, (_, i) => `Book number ${i + 1}.pdf`);
  for (const lit of [0, 31, 63]) {
    const plan = planTabList({ names: titles, lit, active: lit, previous: lit === 0 ? 1 : lit - 1 }, measure, 120);
    expect(widthOf(plan)).toBeLessThanOrEqual(120);
    const named = indexes(plan);
    expect(named).toContain(lit);
    expect(plan.tabs.find(tab => tab.lit)?.name).toBe(listName(titles[lit], true));
    // Named tabs are one run; the ranges cover exactly the rest.
    expect(named).toEqual(Array.from({ length: named.length }, (_, k) => named[0] + k));
    expect(plan.start ? [plan.start.from, plan.start.to] : null).toEqual(named[0] > 0 ? [0, named[0] - 1] : null);
    const last = named[named.length - 1];
    expect(plan.end ? [plan.end.from, plan.end.to] : null).toEqual(last < 63 ? [last + 1, 63] : null);
    expect(plan.start === null && plan.end === null).toBe(false);
    for (const text of texts(plan)) expect(/^\d+$/.test(text)).toBe(false);
    expect(plan.start?.text.startsWith("‹") ?? true).toBe(true);
    expect(plan.end?.text.endsWith("›") ?? true).toBe(true);
    for (const tab of plan.tabs) expect(tab.name.length).toBeGreaterThan(0);
  }
  const first = planTabList({ names: titles, lit: 0, active: 0, previous: 1 }, measure, 120);
  expect(first.start).toBeNull();
  const middle = planTabList({ names: titles, lit: 31, active: 31, previous: 30 }, measure, 120);
  expect(middle.start?.text.startsWith("‹1-")).toBe(true);
  expect(middle.end?.text.endsWith("-64›")).toBe(true);
  const end = planTabList({ names: titles, lit: 63, active: 63, previous: 62 }, measure, 120);
  expect(end.end).toBeNull();
});

test("neighbours are added one at a time, nearest first, the next tab before the previous", () => {
  const input = { names: names(20), lit: 10, active: 10, previous: -1 };
  // Lit alone: ‹1-10, 11:b_, 12-20› = 5 + 5 + 6 + 2 gaps = 20.
  expect(texts(planTabList(input, measure, 20))).toEqual(["‹1-10", "11:b ", "12-20›"]);
  // Next tab: ‹1-10, 11:b_, 12:b, 13-20› = 26.
  expect(indexes(planTabList(input, measure, 26))).toEqual([10, 11]);
  expect(indexes(planTabList(input, measure, 30))).toEqual([10, 11]);
  // Then the previous tab: ‹1-9, 10:b, 11:b_, 12:b, 13-20› = 31.
  expect(indexes(planTabList(input, measure, 31))).toEqual([9, 10, 11]);
  expect(indexes(planTabList(input, measure, 37))).toEqual([9, 10, 11, 12]);
});

test("a next tab that does not fit does not stop the previous side, which keeps growing while it fits", () => {
  // 15 tabs, lit 8:b_ in the middle, a long name right after it (9:the-element…).
  const input = { names: names(15), lit: 7, active: 7, previous: -1 };
  input.names[8] = LONG;
  // With the next tab: ‹1-7, 8:b_, 9:the-element…, 10-15› = 4 + 4 + 14 + 6 + 6 = 34, too wide at 25.
  // With the previous one: ‹1-6, 7:b, 8:b_, 9-15› = 4 + 3 + 4 + 5 + 6 = 22.
  expect(texts(planTabList(input, measure, 25))).toEqual(["‹1-6", "7:b", "8:b ", "9-15›"]);
  // The next side stays blocked; the previous side keeps adding: 6:b (27), 5:b (32).
  expect(indexes(planTabList(input, measure, 31))).toEqual([5, 6, 7]);
  expect(indexes(planTabList(input, measure, 32))).toEqual([4, 5, 6, 7]);
  expect(widthOf(planTabList(input, measure, 32))).toBeLessThanOrEqual(32);
});

test("a previous tab that does not fit does not stop the next side", () => {
  // A long name right before the lit tab: 7:the-element… never fits at 30.
  const input = { names: names(15), lit: 7, active: 7, previous: -1 };
  input.names[6] = LONG;
  // ‹1-7, 8:b_, 9:b, 10-15› = 23; adding 7:the-element… = 39; then 10:b = 29; 11:b = 35.
  expect(texts(planTabList(input, measure, 30))).toEqual(["‹1-7", "8:b ", "9:b", "10:b", "11-15›"]);
});

test("a single folded tab is a one-number range", () => {
  const input = { names: names(11), lit: 5, active: 5, previous: -1 };
  // Tabs 2–10 named: ‹1, 2:b … 9:b (6:b_), 10:b, 11›.
  const width = 2 + (3 * 7 + 4) + 4 + 3 + 2 * 10;
  const plan = planTabList(input, measure, width);
  expect(plan.start?.text).toBe("‹1");
  expect(plan.end?.text).toBe("11›");
  expect(indexes(plan)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
});

test("the active tab keeps the room of a flag, - on the previous; the switcher lights the selection", () => {
  const input = { names: ["A.pdf", "B.pdf", "C.pdf", "D.pdf"], lit: 3, active: 1, previous: 0 };
  const plan = planTabList(input, measure, 200);
  expect(plan.tabs.map(tab => tab.flag)).toEqual(["-", "", "", ""]);
  expect(plan.tabs.map(tab => tab.active)).toEqual([false, true, false, false]);
  expect(plan.tabs.map(tab => tab.lit)).toEqual([false, false, false, true]);
  expect(texts(plan)).toEqual(["1:a-", "2:b ", "3:c", "4:d"]);
  expect(planTabList({ names: [], lit: 0, active: 0, previous: -1 }, measure, 100)).toEqual({ start: null, tabs: [], end: null });
});
