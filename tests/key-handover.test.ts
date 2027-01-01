import { expect, test } from "bun:test";
import { createKeyHandover, HANDOVER_LIMIT_MS, parseQueuedKeys } from "../src/reader/keyHandover";
import type { QueuedKey } from "../src/reader/keyHandover";

const press = (key: string, more: Partial<KeyboardEvent> = {}) =>
  ({ key, code: key, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, defaultPrevented: false, isComposing: false, repeat: false, ...more }) as KeyboardEvent;
const queued = (key: string): QueuedKey => ({ key, code: key, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false });
const tick = () => new Promise(resolve => setTimeout(resolve, 5));

/** A reader's side, with what it passed to the shell and what it played. */
function reader() {
  const passed: string[] = [], played: string[] = [];
  let hold: Promise<void> | null = null;
  const handover = createKeyHandover(key => { passed.push(key.key); }, async key => { played.push(key.key); await hold; });
  return { handover, passed, played, wait(until: Promise<void> | null) { hold = until; } };
}

test("a reader's keys are its own, then the shell's after a tab key, then its own again", async () => {
  const { handover, passed, played } = reader();
  expect(handover.take(press("j"))).toBe(false);
  handover.leaving();
  expect(handover.take(press("j"))).toBe(true);
  expect(handover.take(press("j", { repeat: true }))).toBe(true); // A held key's repeat: once.
  expect(handover.take(press("Control"))).toBe(false);
  expect(passed).toEqual(["j"]);
  handover.settled([queued("j")]);
  await tick();
  expect(played).toEqual(["j"]);
  expect(handover.take(press("k"))).toBe(false);
});

test("a reader that arrives plays the shell's keys, then the ones it held, also those pressed while it plays", async () => {
  const { handover, passed, played, wait } = reader();
  handover.arriving();
  expect(handover.take(press("c"))).toBe(true);
  let go = () => {};
  wait(new Promise(resolve => { go = resolve; }));
  handover.settled([queued("a"), queued("b")]);
  expect(handover.take(press("d"))).toBe(true);
  // The shell's second message comes before what was pressed here.
  handover.settled([queued("B")]);
  wait(null); go();
  await tick();
  expect(played.join("")).toBe("abBcd");
  expect(passed).toEqual([]);
  expect(handover.take(press("e"))).toBe(false);
});

test("another tab chosen first takes the keys not played yet; a shell that says nothing does not keep them", async () => {
  const one = reader();
  one.handover.arriving();
  one.handover.take(press("a"));
  one.handover.left();
  expect(one.passed).toEqual(["a"]);
  one.handover.take(press("b"));
  expect(one.passed).toEqual(["a", "b"]);

  const two = reader();
  two.handover.arriving();
  two.handover.take(press("a"));
  await new Promise(resolve => setTimeout(resolve, HANDOVER_LIMIT_MS + 50));
  expect(two.played).toEqual(["a"]);
  expect(two.handover.take(press("b"))).toBe(false);
});

test("malformed keys are dropped", () => {
  expect(parseQueuedKeys("not json")).toEqual([]);
  expect(parseQueuedKeys("{}")).toEqual([]);
  expect(parseQueuedKeys(JSON.stringify([null, { key: 5 }, { key: "a", code: "KeyA", extra: 1 }]))).toEqual([{ ...queued("a"), code: "KeyA" }]);
});
