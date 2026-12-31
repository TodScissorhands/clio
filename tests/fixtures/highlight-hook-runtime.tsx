// useHighlights by itself: every answer from the store is held until the test gives it.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { unavailable } from "../../src/reader/highlightAnchors";
import type { HighlightRecord } from "../../src/reader/highlightAnchors";
import type { HighlightResult } from "../../src/platform/highlights";
import type { CapturedHighlight, ReaderHighlightSession } from "../../src/reader/highlightSession";
import { useHighlights } from "../../src/reader/useHighlights";

const bridge = (value: object) => (window as any).webkit.messageHandlers.test.postMessage(JSON.stringify(value));
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 20));
function check(value: unknown, message: string): asserts value { if (!value) throw Error(message); }

type Call = { action: string; ids?: readonly string[]; color?: string; answer: (result: HighlightResult | Error) => Promise<void> };
const anchor = (start: number): CapturedHighlight["anchor"] => ({ model: "pdf-text-offset-v1", segments: [{ page: 1, start, end: start + 1, exact: "x", prefix: "", suffix: "", digest: "a".repeat(64) }] });
const record = (id: string, start: number): HighlightRecord => ({ version: 1, id, createdAt: 0, excerpt: id, anchor: anchor(start) });
function session() {
  const calls: Call[] = [];
  let selection: number | null = null, holdCapture: Promise<void> | null = null, live = true;
  const call = (action: string, ids?: readonly string[], color?: string) => new Promise<HighlightResult>((resolve, reject) => calls.push({ action, ids, color,
    answer: async result => { if (result instanceof Error) reject(result); else resolve(result); await settle(); } }));
  const reader: ReaderHighlightSession = {
    capture: async () => { const at = selection; await holdCapture; return at === null ? unavailable("nothing selected") : { status: "resolved", value: { excerpt: `at ${at}`, anchor: anchor(at) } }; },
    resolve: async () => unavailable(""), resolveVisible: async () => unavailable(""), locate: async () => null,
    list: () => call("list"), add: (_captured, color) => call("add", undefined, color), recolor: (ids, color) => call("color", ids, color), remove: ids => call("delete", ids), undo: () => call("undo"),
    isCurrent: () => live, retire: () => { live = false; },
  };
  return { reader, calls, select: (at: number | null) => { selection = at; }, hold: (gate: Promise<void> | null) => { holdCapture = gate; },
    /** The next unanswered call, which must be `action`. */
    next: (action: string) => { const found = calls.shift(); check(found?.action === action, `expected ${action}, got ${found?.action}`); return found; } };
}
let hook!: ReturnType<typeof useHighlights>, setOwner!: (owner: ReaderHighlightSession | null) => void;
function Harness() { const [owner, set] = useState<ReaderHighlightSession | null>(null); setOwner = set; hook = useHighlights(owner); return null; }
const listed = () => hook.records.map(item => (item as HighlightRecord).id).join();
const said = (): string => hook.feedback;
const idle = () => !hook.ready && !hook.pending;

(async () => {
  createRoot(document.getElementById("root")!).render(<Harness />); await settle();
  await hook.highlightSelection(); await settle();
  check(said() === "" && idle(), "H without a document said something");

  // A delete answered before the first list: the late list cannot bring the record back.
  const a = session();
  setOwner(a.reader); await settle();
  const first = a.next("list");
  void hook.action("delete", ["one"]); await settle();
  check(hook.pending, "a delete in progress is not busy");
  // One write at a time, whoever asks.
  void hook.action("undo"); void hook.action("delete", ["two"]); a.select(5); void hook.highlightSelection(); await settle();
  check(a.calls.length === 1, "a second write started");
  const removing = a.next("delete");
  check(removing.ids?.join() === "one", "ids");
  await removing.answer({ records: [record("two", 2)], changed: true });
  check(listed() === "two" && said() === "Highlight removed" && idle(), "delete result");
  await first.answer({ records: [record("one", 1), record("two", 2)], changed: false });
  check(listed() === "two", "the first list brought a deleted record back");

  // H: the selection of now, not an earlier draft; saved and idle again.
  a.select(7); await hook.prepare(); a.select(9);
  void hook.highlightSelection(); await settle();
  await a.next("list").answer({ records: [record("two", 2)], changed: false });
  check(hook.pending, "H in progress is not busy");
  await a.next("add").answer({ records: [record("two", 2), record("nine", 9)], changed: true });
  check(listed() === "two,nine" && said() === "Highlight saved" && idle(), "H");
  a.select(null); await hook.highlightSelection(); await settle();
  check(said() === "Select text first" && idle() && !a.calls.length, "H with nothing selected");
  // A failed H keeps no draft, so the tab may sleep.
  a.select(11); void hook.highlightSelection(); await settle();
  await a.next("list").answer(new Error("unreadable"));
  await a.next("add").answer(new Error("full"));
  check(said() === "Could not save highlight" && idle() && listed() === "two,nine", "failed H");
  // From the palette the draft stays, to try again; onSaved comes only with a save.
  let closed = 0;
  await hook.prepare(); await settle();
  void hook.create(() => { closed++; }); await settle();
  await a.next("list").answer({ records: [record("two", 2), record("nine", 9)], changed: false });
  await a.next("add").answer(new Error("full"));
  check(hook.ready && !hook.pending && closed === 0, "a failed palette save dropped its draft");
  hook.discard(); await settle();

  // H and a number right after it: the number waits for H's save, then changes that highlight; the last number wins.
  a.select(13); void hook.highlightSelection(); await settle();
  void hook.highlightSelection("green"); void hook.highlightSelection("blue"); await settle();
  await a.next("list").answer({ records: [], changed: false });
  check(!a.calls.some(call => call.color), "a colour did not wait");
  const plain = a.next("add");
  check(plain.color === undefined, "H named a colour");
  await plain.answer({ records: [record("two", 2), record("nine", 9), { ...record("new", 13), color: "red" }], changed: true });
  await a.next("list").answer({ records: [{ ...record("new", 13), color: "red" }], changed: false });
  const picked = a.next("add");
  check(picked.color === "blue", "not the last number");
  await picked.answer({ records: [record("two", 2), record("nine", 9), { ...record("new", 13), color: "blue" }], changed: true });
  check(said() === "Color changed" && hook.notice.detail === "· blue" && idle() && !a.calls.length, "the colour after H");
  // Two quick arrows in the list are two steps, from what the store has.
  const arrow = () => hook.listKey(new KeyboardEvent("keydown", { key: "ArrowRight" }), "new");
  check(arrow() && arrow(), "→ is not the list's"); await settle();
  const one = a.next("color");
  check(one.color === "red" && one.ids?.join() === "new" && !a.calls.length, "first →");
  await one.answer({ records: [record("two", 2), record("nine", 9), { ...record("new", 13), color: "red" }], changed: true });
  const two = a.next("color");
  check(two.color === "purple", "second →");
  await two.answer(new Error("full"));
  check(said() === "Could not change color" && idle(), "failed →");
  void hook.action("delete", ["new"]); await settle(); await a.next("delete").answer({ records: [record("two", 2), record("nine", 9)], changed: true });

  // Something newer (search, the palette) while H still reads the selection: H gives way.
  let release!: () => void;
  a.hold(new Promise(resolve => { release = resolve; }));
  hook.say(""); void hook.highlightSelection(); await settle();
  hook.invalidateInvocation(); release(); a.hold(null); await settle();
  check(!a.calls.length && said() === "" && !hook.pending, "a superseded H went on");

  // Failures and the undo's answers.
  void hook.action("delete", ["nine"]); await settle(); await a.next("delete").answer(new Error("full"));
  check(listed() === "two,nine" && said() === "Could not remove highlight" && idle(), "failed delete");
  void hook.action("undo"); await settle(); await a.next("undo").answer(new Error("full"));
  check(said() === "Could not restore highlight" && listed() === "two,nine", "failed undo");
  void hook.action("undo"); await settle(); await a.next("undo").answer({ records: [record("one", 1), record("two", 2)], changed: true });
  check(said() === "Highlight restored" && listed() === "one,two", "undo");
  void hook.action("undo"); await settle(); await a.next("undo").answer({ records: [record("one", 1), record("two", 2)], changed: false });
  check(said() === "Nothing to undo", "nothing to undo");
  void hook.action("delete", ["one"]); await settle(); await a.next("delete").answer({ records: [record("two", 2)], changed: true, warning: "Saved, not synced" });
  check(said() === "Saved, not synced", "warning");

  // Another document while a delete, then an H, is under way: neither says or shows anything there.
  void hook.action("delete", ["two"]); await settle();
  const late = a.next("delete"), b = session();
  setOwner(b.reader); await settle();
  check(listed() === "" && idle() && said() === "" && !hook.loaded, "the old document's state stayed");
  void hook.action("undo"); await settle();
  await late.answer({ records: [record("old", 1)], changed: true });
  check(listed() === "" && !said() && hook.pending, "an old result reached the new document");
  await b.next("list").answer({ records: [record("b", 1)], changed: false });
  await b.next("undo").answer({ records: [record("b", 1)], changed: false });
  check(listed() === "b" && idle() && hook.loaded, "the new document");
  b.select(3); void hook.highlightSelection(); await settle();
  const c = session(), old = b.next("list");
  setOwner(c.reader); await settle();
  await old.answer({ records: [], changed: false });
  check(!b.calls.length && listed() === "" && said() === "" && idle(), "an old H went on in the new document");
  bridge({ passed: true, errors: [] });
})().catch(error => bridge({ passed: false, error: String(error) }));
