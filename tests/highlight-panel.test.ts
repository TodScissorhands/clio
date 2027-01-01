import { expect, test } from "bun:test";
import { createSelectionWatch, placeByLines } from "../src/reader/HighlightPanel";

const area = { left: 0, top: 0, right: 1000, bottom: 600 }, size = { width: 200, height: 30 };
const line = (left: number, top: number, right: number) => ({ left, top, right, bottom: top + 20 });

test("the colours go under the last selected line, else over the first, never over selected text", () => {
  expect(placeByLines([line(400, 100, 600)], size, area)).toEqual({ left: 400, top: 125 });
  // At the window's edges it stays inside.
  expect(placeByLines([line(0, 100, 40)], size, area)!.left).toBe(8);
  expect(placeByLines([line(960, 100, 1000)], size, area)!.left).toBe(792);
  // No room above the footer.
  expect(placeByLines([line(400, 540, 600), line(100, 565, 300)], size, area)).toEqual({ left: 400, top: 505 });
  // From the foot of one column to the head of the next, over whose lines it would lie.
  expect(placeByLines([line(50, 560, 450), line(550, 40, 950), line(550, 60, 950)], size, area)).toEqual({ left: 650, top: 85 });
  expect(placeByLines([line(550, 40, 950), line(550, 70, 950), line(550, 45, 950)], size, area)).toEqual({ left: 650, top: 5 });
  // On a page narrower than the window it stays on the page, if that holds it.
  expect(placeByLines([line(300, 100, 340)], size, area, { ...area, left: 280, right: 720 })!.left).toBe(288);
  expect(placeByLines([line(300, 100, 340)], size, area, { ...area, left: 280, right: 400 })!.left).toBe(220);
  // Everything is selected, or the lines are out of view.
  expect(placeByLines(Array.from({ length: 30 }, (_, at) => line(0, at * 20, 1000)), size, area)).toBeNull();
  expect(placeByLines([line(400, 700, 600)], size, area)).toBeNull();
  expect(placeByLines([line(1400, 100, 1600)], size, area)).toBeNull();
  expect(placeByLines([], size, area)).toBeNull();
});

test("Escape puts the colours away, and goes on when nothing of them was to be seen", () => {
  const globals = globalThis as Record<string, unknown>, before = [globals.requestAnimationFrame, globals.cancelAnimationFrame, globals.window];
  globals.requestAnimationFrame = (run: () => void) => { run(); return 1; };
  globals.cancelAnimationFrame = () => {};
  globals.window = { innerWidth: 1000, innerHeight: 600 };
  try {
    const select = (text: string, top: number, placed: boolean) => {
      const watch = createSelectionWatch(() => ({ text, lines: [line(400, top, 600)], spot: { startContainer: text, startOffset: 0, endContainer: text, endOffset: text.length } }) as never);
      watch.update(); watch.placed(placed);
      return watch;
    };
    expect(select("two words", 100, true).dismiss()).toBe(true);
    // Scrolled away: the key has its next job at once, and the colours stay away.
    const away = select("two words", -300, false);
    expect(away.dismiss()).toBe(false);
    expect(away.current()).toBeNull();
    away.update();
    expect(away.current()).toBeNull();
    // One word in view shows `definition` in the footer, also where the colours found no place.
    expect(select("word", 100, false).dismiss()).toBe(true);
    expect(select("word", -300, false).dismiss()).toBe(false);
  } finally { [globals.requestAnimationFrame, globals.cancelAnimationFrame, globals.window] = before; }
});
