import { expect, test } from "bun:test";
import { openingSlot, tabWaits } from "../src/workspace/slowOpening";
import type { ReaderSlot } from "../src/workspace/useWorkspaceTabs";

const slot = (change: Partial<ReaderSlot>): ReaderSlot =>
  ({ key: 1, role: "tab", tabId: 1, request: null, committed: false, wakeGeneration: null, sleeping: false, painted: false, picture: null, ...change });
const request = (name: string, generation: number) => ({ source: { kind: "pdf", name }, generation }) as unknown as ReaderSlot["request"];
const picture = {} as ReaderSlot["picture"];

test("a PDF being opened is named; a background wake or an older open is not", () => {
  expect(openingSlot([slot({ role: "idle", tabId: null, request: request("a.pdf", 4) })], null, 4)).toBe("a.pdf");
  expect(openingSlot([slot({ committed: true, painted: true, request: request("b.pdf", 4) })], 1, 4)).toBe("b.pdf");
  expect(openingSlot([slot({}), slot({ key: 2, role: "candidate", tabId: null, request: request("c.pdf", 4) })], 1, 4)).toBe("c.pdf");
  expect(openingSlot([slot({ request: request("a.pdf", 3) })], 1, 4)).toBeNull();
  expect(openingSlot([slot({ tabId: 2, request: request("other tab.pdf", 4) })], 1, 4)).toBeNull();
  expect(openingSlot([slot({ wakeGeneration: 4, request: request("woken.pdf", 4) })], 1, 4)).toBeNull();
});

test("a tab waits until its own page, or a picture of it, is on screen", () => {
  expect(tabWaits(1, 2, [])).toBe(true);
  expect(tabWaits(1, 1, [])).toBe(false);
  expect(tabWaits(1, 1, [slot({ wakeGeneration: 4 })])).toBe(true);
  expect(tabWaits(1, 1, [slot({ wakeGeneration: 4, picture })])).toBe(false);
  expect(tabWaits(1, 1, [slot({ wakeGeneration: 4, picture, outgoing: true })])).toBe(true);
  expect(tabWaits(1, 1, [slot({ committed: true, picture, outgoing: true })])).toBe(true);
  expect(tabWaits(1, 1, [slot({ committed: true, painted: true, picture, outgoing: true })])).toBe(false);
  // Its wake failed: the error says so.
  expect(tabWaits(1, 1, [slot({})])).toBe(false);
});
