import { expect, test } from "bun:test";
import { bookTitle, coverSize, MAX_COVER_HEIGHT, MAX_COVER_WIDTH } from "../src/epub/bookCover";
import { coverPlacement } from "../src/workspace/tabPicture";

test("a book's title comes from its metadata, one clean line of at most 300 characters", () => {
  expect(bookTitle("  The   Idiot \n")).toBe("The Idiot");
  expect(bookTitle({ ru: "", en: "Crime and Punishment" })).toBe("Crime and Punishment");
  expect(bookTitle("Line\u0007one\u001b[31m")).toBe("Line one [31m");
  expect(Array.from(bookTitle("é".repeat(400))!)).toHaveLength(300);
  expect(bookTitle("Notes_on.epub")).toBe("Notes_on.epub");
  for (const none of [undefined, null, "", "  \n ", {}, { en: 3 }, 42]) expect(bookTitle(none)).toBeNull();
});

test("a cover is drawn as tall as the tile, within its limits, never larger than itself", () => {
  expect(coverSize(1000, 1500, 154)).toEqual({ width: 103, height: 154 });
  expect(coverSize(4000, 6000, 2000)).toEqual({ width: 341, height: MAX_COVER_HEIGHT });
  // A wide one stops at the widest sent.
  expect(coverSize(4000, 400, 154)).toEqual({ width: MAX_COVER_WIDTH, height: 82 });
  expect(coverSize(40, 60, 154)).toEqual({ width: 40, height: 60 });
});

test("a cover sits whole and centred in its tile", () => {
  // Portrait: full height, centred across.
  expect(coverPlacement(103, 154, 247, 154)).toEqual({ x: 72, y: 0, width: 103, height: 154 });
  // Square.
  expect(coverPlacement(154, 154, 247, 154)).toEqual({ x: 47, y: 0, width: 154, height: 154 });
  // Landscape, wider than the tile: shrunk to its width, centred down.
  expect(coverPlacement(494, 154, 247, 154)).toEqual({ x: 0, y: 39, width: 247, height: 77 });
  // Very small: its own size, in the middle.
  expect(coverPlacement(10, 16, 247, 154)).toEqual({ x: 119, y: 69, width: 10, height: 16 });
});
