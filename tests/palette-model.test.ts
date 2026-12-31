import { afterEach, describe, expect, test } from "bun:test";
import {
  columnWidth, entryWidth, fitShape, firstEnabled, GRID_ROWS, hairline, idleRoot, isFiltering, matchText, moveFocus, nextTimeHint, paletteRoot, parsePaletteQuery, percentPage,
  helpEntries, listDirection, shownAlias, numberHint, placeEntry, positionLine, rankEntries, ROOT_KEYS, rootPlaceholder, resetNextTimeHintsForTests, roomFor, rowViewStart, sheetShape, viewStart,
} from "../src/reader/paletteModel";
import { commandNames, rankPalette, rankRoot, themeChoice } from "../src/reader/paletteEntries";
import { EPUB_READER_COMMANDS, READER_COMMANDS } from "../src/reader/interactions";

const label = (text: string) => ({ label: text });

describe("ranking", () => {
  test("exact name, then prefix, then contains, then letters in order", () => {
    const items = ["Fit page", "Page", "Go to page", "Pane", "Spread", "Sparse guide"];
    expect(rankEntries("page", items, label).map(r => r.item)).toEqual(["Page", "Fit page", "Go to page", "Sparse guide"]);
    expect(rankEntries("page", items, label).map(r => r.tier)).toEqual([0, 2, 2, 3]);
    expect(rankEntries("pa", items, label).map(r => r.item)).toEqual(["Page", "Pane", "Fit page", "Go to page", "Sparse guide", "Spread"]);
  });
  test("an alias ranks the entry and shows after the name; only the label's own match is marked in it", () => {
    const ranked = rankEntries("bookmarks", [{ label: "Marks", aliases: ["bookmarks"] }, { label: "Add mark" }], item => item);
    expect(ranked).toEqual([{ item: { label: "Marks", aliases: ["bookmarks"] }, tier: 0, ranges: [], alias: "bookmarks", aliasRanges: [[0, 9]] }]);
    expect(matchText("the", "Theme")).toEqual({ tier: 1, ranges: [[0, 3]] });
    expect(matchText("lgdk", "Light/dark")).toEqual({ tier: 3, ranges: [[0, 1], [2, 3], [6, 7], [9, 10]] });
    expect(matchText("fit wd", "Fit width")?.tier).toBe(3);
    expect(matchText("zz", "Theme")).toBeNull();
  });
  test("a matched alias shows after the name: two letters or more, exact, prefix or contains, never when the label matched", () => {
    const root = [{ label: "Contents", aliases: ["toc", "contents…"] }, { label: "Marks", aliases: ["bookmarks", "bookmarks…"] }, { label: "Theme", aliases: ["theme", "document theme"] }];
    const shown = (query: string) => rankEntries(query, root, item => item).map(r => [r.item.label, r.alias ?? null, r.aliasRanges ?? null]);
    expect(shown("toc")).toEqual([["Contents", "toc", [[0, 3]]]]);
    // One letter: ranked by the alias, no alias shown.
    expect(rankEntries("t", root, item => item).find(r => r.item.label === "Contents")?.alias).toBeUndefined();
    expect(shownAlias("t", "Contents", ["toc"])).toBeNull();
    // "contents…" ends in an ellipsis; the label matched anyway.
    expect(shownAlias("conte", "Foo", ["contents…"])).toBeNull();
    expect(shown("conte")).toEqual([["Contents", null, null]]);
    // Letters in order rank the entry but show nothing.
    expect(shown("bkm")).toEqual([["Marks", null, null]]);
    // An alias that only repeats the label is never shown.
    expect(shownAlias("add_", "Add mark", ["add_mark", "bookmark here"])).toBeNull();
    expect(shownAlias("light_d", "Light/dark", ["light_dark", "night mode"])).toBeNull();
    expect(shownAlias("night", "Light/dark", ["light_dark", "night mode"])).toEqual({ alias: "night mode", ranges: [[0, 5]] });
    // "document theme" only rewords "Theme": its words include the label's only word.
    expect(shownAlias("doc", "Theme", ["theme", "document theme"])).toBeNull();
    // Best tier, then the shortest.
    expect(shownAlias("chap", "Contents", ["go to chapter", "chapter", "chapters list"])?.alias).toBe("chapter");
    expect(shownAlias("chap", "Contents", ["chapters list", "chapter"])?.alias).toBe("chapter");
    expect(shownAlias("apter", "Contents", ["go to chapter", "chapter"])?.alias).toBe("chapter");
    expect(shown("bookm")).toEqual([["Marks", "bookmarks", [[0, 5]]]]);
  });
  test("an alias whose words include all of the label's words only rewords it, and is hidden", () => {
    expect(shownAlias("docu", "Theme: Sepia", ["Document theme: Sepia"])).toBeNull();
    expect(shownAlias("night", "Light/dark", ["light_dark", "night mode"])?.alias).toBe("night mode");
    // "bookmarks" is one word, not "marks".
    expect(shownAlias("book", "Marks", ["bookmarks"])?.alias).toBe("bookmarks");
    expect(shownAlias("chap", "Contents", ["go to chapter", "chapter"])?.alias).toBe("chapter");
    // Some of the label's words are not enough.
    expect(shownAlias("advanced pdf", "Advanced colors", ["advanced pdf appearance"])?.alias).toBe("advanced pdf appearance");
  });
  test("match-only names (command ids) rank the entry but never show", () => {
    const items = [
      { label: "Theme: Light", matchOnly: ["theme_light", "theme light"] },
      { label: "Advanced colors", aliases: ["advanced pdf appearance"], matchOnly: ["pdf_advanced_appearance", "pdf advanced appearance"] },
      { label: "Marks", aliases: ["bookmarks"] },
    ];
    const found = (query: string) => rankEntries(query, items, item => item).map(r => [r.item.label, r.tier, r.alias ?? null]);
    expect(found("theme_l")).toEqual([["Theme: Light", 1, null]]);
    expect(found("pdf adv")).toEqual([["Advanced colors", 1, null]]);
    expect(found("pdf_advanced_appearance")).toEqual([["Advanced colors", 0, null]]);
  });
  test("the root shows only the nearest matches: words before the inside of words, before letters in order", () => {
    const row = (label: string, more: object = {}) => ({ row: { key: label, label }, run: () => {}, ...more });
    const entries = [row("Page", { matchOnly: ["goto_page_with_page_number"] }), row("Theme", { aliases: ["themes", "document theme"] }), row("Toggle theme"), row("Fit width"), row("Adjust lightness", { aliases: ["Toggle lightness adjustment"] }),
      ...["Dark", "Zathura Dark", "Sepia"].map(theme => themeChoice(row(`Theme: ${theme}`, { matchOnly: [`theme_${theme.toLowerCase().replace(" ", "_")}`] }), theme))];
    const found = (query: string) => rankRoot(query, entries).map(entry => entry.row.label);
    for (const query of ["th", "the", "them", "theme", "Theme "]) expect(found(query)).toEqual(["Theme", "Toggle theme"]);
    expect(found("doc")).toEqual(["Theme"]);
    expect(found("zath")).toEqual(["Theme: Zathura Dark"]);
    expect(found("theme d")[0]).toBe("Theme: Dark");
    expect(found("theme_sepia")).toEqual(["Theme: Sepia"]);
    // Nothing nearer: inside a word, then letters in order.
    expect(found("idth")).toEqual(["Fit width"]);
    expect(found("zthr")).toEqual(["Theme: Zathura Dark"]);
  });
  test("an empty query keeps everything in order", () => {
    expect(rankEntries(" ", ["b", "a"], label).map(r => r.item)).toEqual(["b", "a"]);
  });
});

describe("prefixes", () => {
  test("#, ' and @ open their lists; a bare number is a page", () => {
    expect(parsePaletteQuery("#intro")).toEqual({ kind: "contents", text: "intro" });
    expect(parsePaletteQuery("'warn")).toEqual({ kind: "marks", text: "warn" });
    expect(parsePaletteQuery("@2")).toEqual({ kind: "tabs", text: "2" });
    expect(parsePaletteQuery(" 42 ")).toEqual({ kind: "number", value: 42, text: "42" });
    expect(parsePaletteQuery("4x")).toEqual({ kind: "text", text: "4x" });
    expect(isFiltering(parsePaletteQuery("#"))).toBe(false);
    expect(isFiltering(parsePaletteQuery("#a"))).toBe(true);
    expect(isFiltering(parsePaletteQuery("7"))).toBe(true);
  });
  test("a whole number with % is a percent; a bare number keeps its meaning", () => {
    const percent = (raw: string, value: number) => expect(parsePaletteQuery(raw)).toEqual({ kind: "percent", value, text: raw.trim() });
    percent("40%", 40); percent("40 %", 40); percent(" 40% ", 40); percent("0%", 0); percent("100%", 100); percent("101%", 101);
    for (const raw of ["4.5%", "%", "-4%", "40%x"]) expect(parsePaletteQuery(raw)).toEqual({ kind: "text", text: raw });
    expect(parsePaletteQuery("40")).toEqual({ kind: "number", value: 40, text: "40" });
    expect(isFiltering(parsePaletteQuery("40%"))).toBe(true);
  });
  test("a percent of a PDF is a page: rounded, and at least 1", () => {
    expect([0, 40, 50, 100].map(percent => percentPage(percent, 1))).toEqual([1, 1, 1, 1]);
    expect([0, 16, 40, 50, 84, 100].map(percent => percentPage(percent, 3))).toEqual([1, 1, 1, 2, 3, 3]);
    expect([0, 1, 40, 99, 100].map(percent => percentPage(percent, 635))).toEqual([1, 6, 254, 629, 635]);
  });
  test("? lists the prefixes; text after it filters", () => {
    expect(parsePaletteQuery("?")).toEqual({ kind: "help", text: "" });
    expect(parsePaletteQuery(" ?pa")).toEqual({ kind: "help", text: "pa" });
    expect(isFiltering(parsePaletteQuery("?"))).toBe(false);
    expect(isFiltering(parsePaletteQuery("?c"))).toBe(true);
    expect(helpEntries("pdf").map(entry => [entry.label, entry.right, entry.prefix])).toEqual([
      ["Contents", "#", "#"], ["Marks", "'", "'"], ["Tabs", "@", "@"], ["Page", "12", null], ["Percent", "40%", null], ["Commands", "a–z", ""],
    ]);
    expect(helpEntries("epub").map(entry => [entry.label, entry.right, entry.prefix])).toEqual([
      ["Contents", "#", "#"], ["Marks", "'", "'"], ["Percent", "45", null], ["Commands", "a–z", ""],
    ]);
    expect([numberHint("pdf"), numberHint("pdf", "page"), numberHint("pdf", "percent"), numberHint("epub", "page")])
      .toEqual(["Type a page number", "Type a page number", "Type a percent, like 40%", "Type a percent"]);
    expect(rootPlaceholder("pdf")).toBe("type to filter · ? for # ' @ and pages");
    expect(rootPlaceholder("epub")).toBe("type to filter · ? for # ' and percent");
    expect(rootPlaceholder("epub", true)).toBe("type to filter · ? for # ' @ and percent");
    expect(helpEntries("epub", true).map(entry => entry.id)).toContain("tabs");
    expect(ROOT_KEYS).toBe("? prefixes · ↵ run · esc");
  });
});

describe("the grid", () => {
  test("one rule, filtered or not: up to 7 entries one column of that many rows, more 2 × 7", () => {
    for (const filtered of [false, true]) {
      expect(sheetShape({ count: 3, filtered })).toEqual({ rows: 3, cols: 1 });
      expect(sheetShape({ count: 7, filtered })).toEqual({ rows: 7, cols: 1 });
      expect(sheetShape({ count: 8, filtered })).toEqual({ rows: 7, cols: 2 });
      expect(sheetShape({ count: 14, filtered })).toEqual({ rows: 7, cols: 2 });
      expect(sheetShape({ count: 15, filtered })).toEqual({ rows: 7, cols: 2 });
      expect(sheetShape({ count: 0, filtered })).toEqual({ rows: 1, cols: 1 });
    }
    // Past 14 the two columns slide with the hairline.
    expect(hairline(15, { rows: 7, cols: 2 }, 0)).not.toBeNull();
    expect(hairline(14, { rows: 7, cols: 2 }, 0)).toBeNull();
  });
  test("compact idle lists: at most 3 rows; the root one column, Idle screen and Colors two, neither sliding", () => {
    expect(sheetShape({ count: 3, filtered: false, compact: "one" })).toEqual({ rows: 3, cols: 1 });
    expect(sheetShape({ count: 6, filtered: false, compact: "two" })).toEqual({ rows: 3, cols: 2 });
    // The three styles, Off and Colors, and the five themes: two columns, no hairline.
    const colors = sheetShape({ count: 5, filtered: false, compact: "two" });
    expect(colors).toEqual({ rows: 3, cols: 2 });
    expect(hairline(5, colors, 0)).toBeNull();
    // A longer list (ten) would flow into four columns: the hairline shows, and the view slides one column at a time.
    expect(hairline(10, colors, 0)).toEqual({ left: 0, width: 2 / 4 });
    expect(viewStart(6, 0, 10, colors)).toBe(1);
    expect(viewStart(9, 1, 10, colors)).toBe(2);
    expect(hairline(10, colors, 2)).toEqual({ left: 2 / 4, width: 2 / 4 });
    // Filtered: rows = min(3, matches); one column up to 3 matches, two beyond.
    expect(sheetShape({ count: 1, filtered: true, compact: "two" })).toEqual({ rows: 1, cols: 1 });
    expect(sheetShape({ count: 3, filtered: true, compact: "two" })).toEqual({ rows: 3, cols: 1 });
    expect(sheetShape({ count: 4, filtered: true, compact: "two" })).toEqual({ rows: 3, cols: 2 });
    expect(sheetShape({ count: 2, filtered: true, compact: "one" })).toEqual({ rows: 2, cols: 1 });
    expect(sheetShape({ count: 0, filtered: true, compact: "two" })).toEqual({ rows: 1, cols: 1 });
    // One column when the window has room for only one.
    expect(fitShape(sheetShape({ count: 6, filtered: false, compact: "two" }), roomFor({ width: 300, height: 600, scale: 1 }))).toEqual({ rows: 3, cols: 1 });
    // Every other list keeps its shape.
    expect(sheetShape({ count: 14, filtered: false })).toEqual({ rows: 7, cols: 2 });
  });
  test("down and up flow between columns; left and right jump a column; no wrap", () => {
    expect(moveFocus(6, "down", 20, 7)).toBe(7);
    expect(moveFocus(7, "up", 20, 7)).toBe(6);
    expect(moveFocus(19, "down", 20, 7)).toBe(19);
    expect(moveFocus(0, "up", 20, 7)).toBe(0);
    expect(moveFocus(2, "right", 20, 7)).toBe(9);
    expect(moveFocus(9, "left", 20, 7)).toBe(2);
    expect(moveFocus(2, "left", 20, 7)).toBe(2);
    expect(moveFocus(10, "right", 20, 7)).toBe(17);
    expect(moveFocus(13, "right", 16, 7)).toBe(15); // short last column: its last entry
    expect(moveFocus(15, "right", 16, 7)).toBe(15);
    expect(moveFocus(0, "down", 4, 7, i => i === 1)).toBe(2); // disabled entries are stepped over
    expect(moveFocus(3, "down", 4, 7, i => i === 3)).toBe(3);
    expect(firstEnabled(0, 3, i => i === 0)).toBe(1);
  });
  test("the view slides one column at a time and stops at the ends", () => {
    const shape = { rows: 7, cols: 2 };
    expect(viewStart(13, 0, 48, shape)).toBe(0);
    expect(viewStart(14, 0, 48, shape)).toBe(1);
    expect(viewStart(47, 1, 48, shape)).toBe(5);
    expect(viewStart(34, 5, 48, shape)).toBe(4);
    expect(viewStart(0, 5, 48, shape)).toBe(0);
    expect(viewStart(5, 3, 10, shape)).toBe(0);
  });
  test("the hairline shows only past 14 entries, its segment over the columns in view", () => {
    const shape = { rows: 7, cols: 2 };
    expect(hairline(14, shape, 0)).toBeNull();
    expect(hairline(15, shape, 0)).toEqual({ left: 0, width: 2 / 3 });
    expect(hairline(48, shape, 2)).toEqual({ left: 2 / 7, width: 2 / 7 });
  });
});

describe("two shapes by kind", () => {
  test("N is 7: a grid of 1–7 entries is one column of that many rows, more 2 × N; a column never splits", () => {
    expect(GRID_ROWS).toBe(7);
    for (const filtered of [false, true]) {
      for (const [count, grid, column] of [[1, [1, 1], [1, 1]], [7, [7, 1], [7, 1]], [8, [7, 2], [7, 1]], [40, [7, 2], [7, 1]]] as const) {
        expect(sheetShape({ count, filtered, kind: "grid" })).toEqual({ rows: grid[0], cols: grid[1] });
        expect(sheetShape({ count, filtered, kind: "column" })).toEqual({ rows: column[0], cols: column[1] });
      }
    }
    // The grid is the default kind; the idle lists keep their compact shapes whatever the kind.
    expect(sheetShape({ count: 40, filtered: false })).toEqual({ rows: 7, cols: 2 });
    expect(sheetShape({ count: 6, filtered: false, compact: "two", kind: "column" })).toEqual({ rows: 3, cols: 2 });
    // Fitting: a column keeps one column and loses rows down to three.
    expect(fitShape(sheetShape({ count: 40, filtered: false, kind: "column" }), roomFor({ width: 300, height: 24 + 12 + 4 * 22, scale: 1 }))).toEqual({ rows: 4, cols: 1 });
  });
  test("a column's width: its longest entry, at least 189 × scale, at most 560 × scale, 60 % of the window and the room", () => {
    const wide = { width: 2000 };
    expect(columnWidth({ longest: 50, window: wide, scale: 1 })).toBe(189);
    expect(columnWidth({ longest: 50, window: wide, scale: 16 / 11 })).toBeCloseTo(189 * 16 / 11, 9);
    expect(columnWidth({ longest: 300.4, window: wide, scale: 1 })).toBe(301);
    expect(columnWidth({ longest: 900, window: wide, scale: 1 })).toBe(560);
    expect(columnWidth({ longest: 900, window: wide, scale: 2 })).toBe(900);
    expect(columnWidth({ longest: 900, window: { width: 700 }, scale: 1 })).toBe(420);
    // The panel takes its share first: 600 − 12 margin − 1 rule − 247.4 panel and rule.
    expect(columnWidth({ longest: 900, window: { width: 600 }, scale: 1, panel: 247.4 })).toBeCloseTo(339.6, 9);
    // Narrower than the floor allows: the floor wins (the sheet's max-width cuts it).
    expect(columnWidth({ longest: 900, window: { width: 200 }, scale: 1 })).toBe(189);
  });
  test("an entry's width: the row's padding, number, label, flag, alias and right value with its gap", () => {
    const measure = (text: string) => text.length * 7;
    expect(entryWidth({ label: "Intro" }, measure, 1)).toBe(24 + 35);
    expect(entryWidth({ label: "Intro", right: "12" }, measure, 1)).toBe(24 + 35 + 12 + 14);
    expect(entryWidth({ label: "Intro", current: true }, measure, 1)).toBe(24 + 35 + 3 + 7);
    expect(entryWidth({ label: "Intro", number: "12", flag: "-" }, measure, 1)).toBe(24 + 14 + 6 + 35 + 3 + 7);
    expect(entryWidth({ label: "Intro", depth: 2 }, measure, 1)).toBe(24 + 12 + 35);
    expect(entryWidth({ label: "Contents", alias: "toc" }, measure, 1)).toBe(24 + 56 + 6 + 5 * 7);
    expect(entryWidth({ label: "Intro" }, measure, 2)).toBe(48 + 35);
  });
  test("a column slides one row at a time, keeps focus in view and stops at the ends", () => {
    expect(rowViewStart(6, 0, 40, 7)).toBe(0);
    expect(rowViewStart(7, 0, 40, 7)).toBe(1);
    expect(rowViewStart(20, 3, 40, 7)).toBe(14);
    expect(rowViewStart(16, 14, 40, 7)).toBe(14);
    expect(rowViewStart(10, 14, 40, 7)).toBe(10);
    expect(rowViewStart(39, 0, 40, 7)).toBe(33);
    expect(rowViewStart(3, 9, 5, 7)).toBe(0);
  });
  test("the position line: null when everything shows, else the rows in view as fractions", () => {
    expect(positionLine(7, 7, 0)).toBeNull();
    expect(positionLine(3, 7, 0)).toBeNull();
    expect(positionLine(40, 7, 0)).toEqual({ top: 0, height: 7 / 40 });
    expect(positionLine(40, 7, 33)).toEqual({ top: 33 / 40, height: 7 / 40 });
  });
});

describe("the best match next to the input", () => {
  test("a column: index 0 in the bottom row while filtering, top-down otherwise", () => {
    expect([0, 1, 2].map(i => placeEntry(i, 3, true))).toEqual([{ col: 0, row: 2 }, { col: 0, row: 1 }, { col: 0, row: 0 }]);
    expect([0, 1, 2].map(i => placeEntry(i, 3, false))).toEqual([{ col: 0, row: 0 }, { col: 0, row: 1 }, { col: 0, row: 2 }]);
    expect(placeEntry(6, 7, true)).toEqual({ col: 0, row: 0 });
  });
  test("a grid of more than N matches fills each column bottom-up, the first column first", () => {
    expect(placeEntry(0, 7, true)).toEqual({ col: 0, row: 6 });
    expect(placeEntry(7, 7, true)).toEqual({ col: 1, row: 6 });
    expect(placeEntry(9, 7, true)).toEqual({ col: 1, row: 4 });
    expect(placeEntry(9, 7, false)).toEqual({ col: 1, row: 2 });
  });
  test("↑ is the next match and ↓ comes back while filtering; ← → and the unfiltered keys are unchanged", () => {
    expect(listDirection("up", true)).toBe("down");
    expect(listDirection("down", true)).toBe("up");
    expect(listDirection("left", true)).toBe("left");
    expect(listDirection("right", true)).toBe("right");
    for (const direction of ["up", "down", "left", "right"] as const) expect(listDirection(direction, false)).toBe(direction);
    // Three matches, focus on the first (bottom): ↑ ↑ ↑ stops at the third, ↓ goes back.
    let focus = 0;
    for (let i = 0; i < 3; i++) focus = moveFocus(focus, listDirection("up", true), 3, 3);
    expect(focus).toBe(2);
    expect(moveFocus(focus, listDirection("down", true), 3, 3)).toBe(1);
    expect(moveFocus(0, listDirection("down", true), 3, 3)).toBe(0);
  });
  test("the position line is measured from the bottom while filtering", () => {
    expect(positionLine(40, 7, 0, true)).toEqual({ top: 33 / 40, height: 7 / 40 });
    expect(positionLine(40, 7, 33, true)).toEqual({ top: 0, height: 7 / 40 });
    expect(positionLine(5, 7, 0, true)).toBeNull();
  });
});

describe("fitting the window", () => {
  test("420 × 300 at 16 px chrome: one column, at least three rows", () => {
    const room = roomFor({ width: 420, height: 300, scale: 16 / 11 });
    expect(room.cols).toBe(1);
    const shape = fitShape(sheetShape({ count: 14, filtered: false }), room);
    expect(shape.cols).toBe(1);
    expect(shape.rows).toBeGreaterThanOrEqual(3);
    // Shorter still: fewer rows, never fewer than three.
    expect(fitShape(sheetShape({ count: 14, filtered: false }), roomFor({ width: 420, height: 200, scale: 16 / 11 })).rows).toBe(4);
    expect(fitShape(sheetShape({ count: 14, filtered: false }), roomFor({ width: 420, height: 90, scale: 16 / 11 })).rows).toBe(3);
  });
  test("a wide window keeps 2 × 7 at every chrome size", () => {
    for (const size of [11, 12, 13, 14, 16]) {
      expect(fitShape(sheetShape({ count: 30, filtered: false }), roomFor({ width: 1440, height: 800, scale: size / 11 }))).toEqual({ rows: 7, cols: 2 });
    }
  });
  test("never fewer than three rows; a shorter list keeps its own", () => {
    expect(fitShape({ rows: 7, cols: 2 }, { rows: 1, cols: 2 })).toEqual({ rows: 3, cols: 2 });
    expect(fitShape({ rows: 2, cols: 1 }, { rows: 0, cols: 1 })).toEqual({ rows: 2, cols: 1 });
  });
});

describe("the root", () => {
  const order = ["Open", "Search", "Page", "Contents", "Tabs", "Marks", "Add mark", "Highlights", "Theme", "Size", "View", "Close tab", "Reopen", "Light/dark"];
  test("exactly the fourteen commands, in order, for PDF and EPUB", () => {
    expect(paletteRoot("pdf", false).map(entry => entry.label)).toEqual(order);
    expect(paletteRoot("epub", false).map(entry => entry.label)).toEqual(order);
  });
  test("every row shows its direct reading key, the same in both formats", () => {
    const keys = ["o", "/", "g", "t", "b", "M", "m", "a", "r", "+ -", "c", "Ctrl+W", "Ctrl+Shift+T", "i"];
    expect(paletteRoot("pdf", false).map(entry => entry.key)).toEqual(keys);
    expect(paletteRoot("epub", false).map(entry => entry.key)).toEqual(keys);
    expect(paletteRoot("pdf", true).find(entry => entry.label === "Close tab")!.key).toBe("Cmd+W");
    expect(idleRoot(false)[0]!.key).toBe("o");
  });
  test("the idle palette is Open, Reopen and Idle screen; the reader root never has Idle screen", () => {
    expect(idleRoot(false).map(entry => entry.label)).toEqual(["Open", "Reopen", "Idle screen"]);
    expect(idleRoot(false)[2]).toMatchObject({ id: "idle_screen", key: "" });
    for (const kind of ["pdf", "epub"] as const) {
      expect(paletteRoot(kind, false)).toHaveLength(14);
      expect(paletteRoot(kind, false).some(entry => entry.id === "idle_screen")).toBe(false);
    }
  });
});

describe("next-time hint", () => {
  afterEach(resetNextTimeHintsForTests);
  test("once per command per session, only with a key", () => {
    expect(nextTimeHint("page", "g")).toEqual({ text: "g", detail: "Next time:", detailFirst: true });
    expect(nextTimeHint("page", "g")).toBeNull();
    expect(nextTimeHint("search", "/ · Ctrl+F")).toEqual({ text: "/", detail: "Next time:", detailFirst: true });
    expect(nextTimeHint("contents", "")).toBeNull();
  });
});

describe("typed names", () => {
  test("every command's full name picks that command, in both readers", () => {
    for (const catalog of [READER_COMMANDS, EPUB_READER_COMMANDS]) {
      const entries = catalog.map(command => ({ row: { key: command.id, label: command.label! }, run: () => {}, ...commandNames(command) }));
      for (const command of catalog) expect(rankPalette(command.label!.toLowerCase(), entries)[0]!.row.key).toBe(command.id);
    }
  });
  test("fit page, fit width and fit spread", () => {
    const entries = READER_COMMANDS.map(command => ({ row: { key: command.id, label: command.label! }, run: () => {}, ...commandNames(command) }));
    const picked = ["fit page", "fit width", "fit spread", "fit to page", "fit to page width", "fit to spread"].map(name => rankPalette(name, entries)[0]!.row);
    expect(picked.map(row => row.key)).toEqual(["fit_to_page", "fit_to_page_width", "fit_to_spread", "fit_to_page", "fit_to_page_width", "fit_to_spread"]);
    expect(picked.slice(0, 3).map(row => row.label)).toEqual(["Fit page", "Fit width", "Fit spread"]);
  });
  test("highlights finds one row, the list; highlight still creates one", () => {
    for (const [kind, catalog] of [["pdf", READER_COMMANDS], ["epub", EPUB_READER_COMMANDS]] as const) {
      // As the readers build it: the root row stands for show_highlights; an EPUB adds Highlight selection itself.
      const list = catalog.find(command => command.id === "show_highlights")!;
      const create = { id: "highlight_selection" as const, shortcut: "H", label: "Highlight selection" };
      const root = paletteRoot(kind, false).find(entry => entry.id === "highlights")!;
      const entries = [{ row: { key: "root", label: root.label }, run: () => {}, aliases: [...root.aliases, ...commandNames(list).aliases], matchOnly: commandNames(list).matchOnly },
        ...[...catalog.filter(command => command.id !== "show_highlights" && command.id !== "highlight_selection"), create].map(command => ({ row: { key: command.id as string, label: command.label! }, run: () => {}, ...commandNames(command) }))];
      // Highlight selection still matches by letters in order, below it.
      expect(rankPalette("highlights", entries).map(entry => entry.row.key)).toEqual(["root", "highlight_selection"]);
      expect(rankPalette("annotations", entries).map(entry => entry.row.key)).toEqual(["root"]);
      expect(rankPalette("highlight", entries)[0]!.row.key).toBe("highlight_selection");
    }
  });
  test("Follow link is found by its name, links, hints, footnote and endnote, in both formats, and is not on the root", () => {
    for (const [kind, commands] of [["pdf", READER_COMMANDS], ["epub", EPUB_READER_COMMANDS]] as const) {
      const entries = commands.map(command => ({ row: { key: command.id as string, label: command.label! }, run: () => {}, ...commandNames(command) }));
      for (const typed of ["follow link", "links", "hints", "footnote", "endnote"]) expect(rankPalette(typed, entries)[0]!.row.key).toBe("show_links");
      expect(commands.find(command => command.id === "show_links")!.shortcut).toBe("f");
      expect(paletteRoot(kind, false).some(entry => (entry.id as string) === "show_links")).toBe(false);
    }
  });
  test("reopen tab still finds Reopen", () => {
    const entries = paletteRoot("pdf", false).map(entry => ({ row: { key: entry.id, label: entry.label }, run: () => {}, aliases: entry.aliases }));
    expect(rankPalette("reopen tab", entries)[0]!.row.key).toBe("reopen_tab");
  });
});
