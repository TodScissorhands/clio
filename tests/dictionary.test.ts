import { afterEach, beforeEach, expect, test } from "bun:test";
import { lookUpWord } from "../src/platform/dictionary";

type Call = { command: string; args: unknown };
type Internals = { __TAURI_INTERNALS__?: { invoke: (command: string, args: unknown) => Promise<unknown> } };
const host = globalThis as unknown as { window?: Internals };

let before: Internals | undefined, calls: Call[], answer: () => Promise<unknown>;
beforeEach(() => {
  before = host.window;
  calls = [];
  host.window = { __TAURI_INTERNALS__: { invoke: (command, args) => { calls.push({ command, args }); return answer(); } } };
});
afterEach(() => { if (before === undefined) delete host.window; else host.window = before; });

const good = () => [{ word: "run", base: true, parts: [{ part: "verb", meanings: [
  { definition: "move fast by using one's feet", example: "Don't run", synonyms: ["sprint"] },
  { definition: "flee", synonyms: [] },
] }] }];

test("the shell and a reader each use their own command", async () => {
  answer = async () => good();
  expect(await lookUpWord(null, "ran")).toEqual(good());
  expect(await lookUpWord("7", "ran")).toEqual(good());
  expect(calls).toEqual([
    { command: "look_up_word", args: { text: "ran" } },
    { command: "look_up_epub_word", args: { sessionId: "7", text: "ran" } },
  ]);
});

test("an empty session id is still a reader's, never the shell's", async () => {
  answer = async () => [];
  await lookUpWord("", "ran");
  expect(calls[0]!.command).toBe("look_up_epub_word");
});

test("not found is an empty list, and unknown fields are dropped", async () => {
  answer = async () => [];
  expect(await lookUpWord(null, "qwxyz")).toEqual([]);
  answer = async () => [{ ...good()[0], html: "<b>" }];
  expect(await lookUpWord(null, "ran")).toEqual(good());
});

test("a bad answer is null", async () => {
  const meaning = { definition: "flee", synonyms: [] };
  const withMeaning = (value: unknown) => [{ word: "run", base: true, parts: [{ part: "verb", meanings: [value] }] }];
  for (const bad of [
    null, undefined, "run", 1, {}, [null], ["run"], [[]], [{ word: "run" }], [{ word: "", base: false, parts: good()[0]!.parts }],
    [{ word: "run", parts: good()[0]!.parts }], [{ ...good()[0], base: 1 }],
    [{ word: "run", base: true, parts: [] }], [{ word: "run", base: true, parts: [{ part: "verb", meanings: [] }] }],
    [{ word: "run", base: true, parts: [{ part: 1, meanings: [meaning] }] }],
    withMeaning(null), withMeaning({ ...meaning, definition: "" }), withMeaning({ ...meaning, example: null }),
    withMeaning({ ...meaning, synonyms: "sprint" }), withMeaning({ ...meaning, synonyms: [1] }), withMeaning({ definition: "flee" }),
    [...good(), { word: "bad" }],
  ]) {
    answer = async () => bad;
    expect(await lookUpWord(null, "ran")).toBeNull();
  }
});

test("a refused call rejects", async () => {
  answer = async () => { throw "Closed EPUB session"; };
  await expect(lookUpWord("7", "ran")).rejects.toBe("Closed EPUB session");
});
