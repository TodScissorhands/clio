import { expect, test } from "bun:test";
import { createHighlightInvocations } from "../src/reader/highlightInvocation";
import type { CapturedHighlight } from "../src/reader/highlightSession";
import type { AnchorResult } from "../src/reader/highlightAnchors";

const value = (): CapturedHighlight => ({ excerpt: "selected", anchor: { model: "pdf-text-offset-v1", segments: [] } });
function owner(result: () => AnchorResult<CapturedHighlight> = () => ({ status: "resolved", value: value() })) {
  let release!: () => void, current = true;
  const gate = new Promise<void>(resolve => { release = resolve; });
  return {
    capture: async () => { await gate; return result(); },
    isCurrent: () => current,
    release: () => release(),
    retire: () => { current = false; },
  };
}
type Owner = ReturnType<typeof owner>;

test("a late owner effect for the same owner does not drop the Index open (H1B race)", async () => {
  // Reopen commits the owner; ready() can pass before the owner's effect runs.
  const next = owner();
  let live: Owner | null = next;
  const invocations = createHighlightInvocations<Owner>(() => live);
  const pending = invocations.prepare();      // Commands click
  invocations.ownerChanged(next);             // deferred owner effect flushed by the click update
  next.release();
  expect(await pending).toEqual({ open: true, draft: true });
  expect(invocations.draft?.owner).toBe(next);
  live = null;
});

test("an owner change during capture still opens the Index, without a draft", async () => {
  const first = owner(), second = owner();
  let live: Owner | null = first;
  const invocations = createHighlightInvocations<Owner>(() => live);
  const pending = invocations.prepare();
  live = second; first.retire(); invocations.ownerChanged(second);
  first.release();
  const outcome = await pending;
  expect(outcome.open).toBe(true);
  expect(outcome.open && outcome.draft).toBe(false);
  expect(invocations.draft).toBeNull();
});

test("a newer UI action supersedes an in-flight open", async () => {
  const live = owner();
  const invocations = createHighlightInvocations<Owner>(() => live);
  const first = invocations.prepare();
  invocations.invalidate();                   // e.g. search opened while capturing
  live.release();
  expect(await first).toEqual({ open: false, reason: "superseded" });
  const again = invocations.prepare();        // a second : press wins over the first
  const third = invocations.prepare();
  expect(await again).toEqual({ open: false, reason: "superseded" });
  expect((await third).open).toBe(true);
});

test("unavailable or failed capture opens without a draft and keeps the reason", async () => {
  const empty = owner(() => ({ status: "unavailable", reason: "No single live publication selection" }));
  empty.release();
  const a = createHighlightInvocations<Owner>(() => empty);
  expect(await a.prepare()).toEqual({ open: true, draft: false, reason: "No single live publication selection" });
  const broken = { ...owner(), capture: async () => { throw Error("ipc"); } };
  const b = createHighlightInvocations<Owner>(() => broken);
  expect(await b.prepare()).toEqual({ open: true, draft: false, reason: "Capture failed" });
  const c = createHighlightInvocations<Owner>(() => null);
  expect((await c.prepare()).open).toBe(true);
});

test("a draft belongs to its owner and is dropped when the owner changes or retires", async () => {
  const first = owner(), second = owner();
  let live: Owner | null = first;
  const invocations = createHighlightInvocations<Owner>(() => live);
  first.release();
  await invocations.prepare();
  expect(invocations.draft?.owner).toBe(first);
  first.retire();
  expect(invocations.draft).toBeNull();
  live = second; invocations.ownerChanged(second);
  expect(invocations.draft).toBeNull();
  second.release(); await invocations.prepare();
  const draft = invocations.draft!;
  invocations.finish(draft);
  expect(invocations.draft).toBeNull();
});
