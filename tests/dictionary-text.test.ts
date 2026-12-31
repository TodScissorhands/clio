import { expect, test } from "bun:test";
import type { DictionaryWord } from "../src/platform/dictionary";
import { announcement, isLookupLength, noEntry, paletteMeanings, paletteWord, panelParts, quoted, sameSelection } from "../src/reader/dictionary";
import type { SelectedText } from "../src/reader/dictionary";
import { commandNames, rankRoot } from "../src/reader/paletteEntries";
import type { PaletteEntry } from "../src/reader/paletteEntries";
import { paletteRoot } from "../src/reader/paletteModel";
import { EPUB_READER_COMMANDS, READER_COMMANDS } from "../src/reader/interactions";
import { joinMeanings } from "../src/reader/wordLookup";

const meaning = (definition: string, synonyms: string[] = [], example?: string) => ({ definition, synonyms, ...(example ? { example } : {}) });
const word = (name: string, base: boolean, ...parts: [string, ReturnType<typeof meaning>[]][]): DictionaryWord => ({ word: name, base, parts: parts.map(([part, meanings]) => ({ part, meanings })) });

test("a selection is repeated on one line, without punctuation around it, and cut when long", () => {
  expect(quoted(" “ran,”\n")).toBe("ran");
  expect(quoted("ice\n  cream")).toBe("ice cream");
  expect(quoted("won-\nderful")).toBe("won-derful");
  expect(quoted("won\u00ADder")).toBe("wonder");
  expect(quoted("o\uFB03ce")).toBe("office");
  expect(quoted("rock-’n’-roll")).toBe("rock-’n’-roll");
  expect(quoted("…!")).toBe("…!");
  expect(quoted("word ".repeat(30))).toBe(`${"word ".repeat(8).trim()}…`);
});

test("200 bytes of UTF-8 are looked up, more are not", () => {
  expect(isLookupLength("a".repeat(200))).toBe(true);
  expect(isLookupLength("a".repeat(201))).toBe(false);
  expect(isLookupLength("é".repeat(101))).toBe(false);
});

test("one meaning has no number; more than one are numbered within each part", () => {
  const entry = { text: "sanguine", words: [word("sanguine", false,
    ["adjective", [meaning("confidently optimistic", ["sanguineous"]), meaning("a healthy reddish color", ["rubicund", "ruddy"], "a ruddy complexion")]],
    ["noun", [meaning("a blood-red color")]])] };
  expect(panelParts(entry)).toEqual([
    { word: "sanguine", part: "adjective", from: null, meanings: [
      { number: 1, definition: "confidently optimistic", synonyms: "sanguineous", example: null },
      { number: 2, definition: "a healthy reddish color", synonyms: "rubicund, ruddy", example: "“a ruddy complexion”" }] },
    { word: "sanguine", part: "noun", from: null, meanings: [{ number: null, definition: "a blood-red color", synonyms: "", example: null }] },
  ]);
  expect(announcement(entry)).toBe("sanguine, adjective: confidently optimistic");
});

test("a base word names the selection, and every word is there in order", () => {
  const entry = { text: "“Axes,”", words: [word("ax", true, ["noun", [meaning("an edge tool")]]), word("axis", true, ["noun", [meaning("a straight line")]])] };
  expect(panelParts(entry).map(({ word, from }) => [word, from])).toEqual([["ax", "from “Axes”"], ["axis", "from “Axes”"]]);
  expect(announcement(entry)).toBe("ax, noun, from “Axes”: an edge tool");
});

test("nothing found is one line", () => {
  expect(panelParts({ text: "qwxyz.", words: [] })).toEqual([]);
  expect(noEntry("qwxyz.")).toBe("No entry for “qwxyz”");
  expect(announcement({ text: "qwxyz.", words: [] })).toBe("No entry for “qwxyz”");
});

test("the same selection is the same place, not the same text", () => {
  const [a, b] = [{}, {}] as Node[];
  const at = (node: Node, start: number): SelectedText => ({ text: "run", box: null, lines: [], spot: { startContainer: node, startOffset: start, endContainer: node, endOffset: start + 3 } });
  expect(sameSelection(at(a!, 0), at(a!, 0))).toBe(true);
  expect(sameSelection(at(a!, 0), at(a!, 9))).toBe(false);
  expect(sameSelection(at(a!, 0), at(b!, 0))).toBe(false);
  expect(sameSelection(null, null)).toBe(false);
});

test("the palette takes one plain word of three letters or more", () => {
  for (const text of ["spleen", " spleen ", "to-day", "don't", "don’t", "naïve", "Run"]) expect(paletteWord(text)).toBe(text.trim());
  for (const text of ["", "to", "it's", "a-b", "ice cream", "#spleen", "'spleen", "@spleen", "?spleen", "12", "40%", "word2", "3rd", "-ing", "a".repeat(201)]) {
    // it's has three letters.
    expect(paletteWord(text)).toBe(text === "it's" ? "it's" : null);
  }
});

const spleen = { text: "spleen", words: [
  word("spleen", false, ["noun", [meaning("an organ"), meaning("anger")]], ["verb", [meaning("a third"), meaning("a fourth")]]), word("other", false, ["noun", [meaning("not listed")]])] };

test("the palette lists the first word's first three meanings", () => {
  expect(paletteMeanings(spleen.words).map(({ word, part, definition }) => `${word} ${part} ${definition}`)).toEqual(["spleen noun an organ", "spleen noun anger", "spleen verb a third"]);
  expect(paletteMeanings([])).toEqual([]);
});

for (const kind of ["pdf", "epub"] as const) {
  const commands: PaletteEntry[] = [
    ...paletteRoot(kind, false).map(({ label, aliases }) => ({ row: { key: label, label }, aliases, run: () => {} })),
    ...(kind === "pdf" ? READER_COMMANDS : EPUB_READER_COMMANDS).map(command => ({ row: { key: command.id, label: command.label! }, run: () => {}, ...commandNames(command) })),
  ];
  const list = (text: string) => joinMeanings(rankRoot(text, commands), { ...spleen, text }, () => {}).map(entry => entry.row.meaning ? "meaning" : entry.row.label);
  test(`${kind}: meanings come after commands that match well and before those that only have the letters`, () => {
    for (const text of ["mark", "theme"]) {
      const shown = list(text);
      expect(shown[0]).toBe(text === "mark" ? "Marks" : "Theme");
      expect(shown.slice(-3)).toEqual(["meaning", "meaning", "meaning"]);
      expect(shown.length).toBeGreaterThan(3);
    }
    expect(list("spleen").slice(0, 3)).toEqual(["meaning", "meaning", "meaning"]);
    // Only the letters of `sple`, if anything.
    const loose = rankRoot("sple", commands);
    expect(loose.every(entry => entry.tier === 3)).toBe(true);
    expect(list("sple").slice(0, 3)).toEqual(["meaning", "meaning", "meaning"]);
    expect(list("sple").length).toBe(loose.length + 3);
  });
  test(`${kind}: Look up word is found by its names`, () => {
    for (const text of ["define", "dictionary", "meaning", "look up"]) expect(rankRoot(text, commands)[0]?.row.label).toBe("Look up word");
  });
}
