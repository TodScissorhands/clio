import { describe, expect, test } from "bun:test";
import {
  CLOSE_TIMEOUT_MS, IllegalSessionTransition, SessionAbortError, closeWithin, createReaderSession, guard, isSessionAbort,
  nextSessionState, onAbort,
} from "../src/reader/session";
import type { SessionAbortReason, SessionEvent, SessionState } from "../src/reader/session";

const STATES: SessionState[] = ["idle", "opening", "ready", "closing", "closed", "failed"];
const EVENTS: SessionEvent[] = ["open", "commit", "fail", "supersede", "close", "finish", "dispose"];
const LEGAL: Record<string, SessionState> = {
  "idle open": "opening", "idle dispose": "closed",
  "opening commit": "ready", "opening fail": "failed", "opening supersede": "closed",
  "opening close": "closed", "opening dispose": "closed",
  "ready close": "closing", "ready dispose": "closed",
  "closing finish": "closed", "closing dispose": "closed",
  "failed dispose": "closed",
};

function sessionIn(state: SessionState, strict = true) {
  const session = createReaderSession({ strict });
  const path: Record<SessionState, SessionEvent[]> = {
    idle: [], opening: ["open"], ready: ["open", "commit"], closing: ["open", "commit", "close"],
    closed: ["dispose"], failed: ["open", "fail"],
  };
  for (const event of path[state]) session.transition(event);
  expect(session.state).toBe(state);
  return session;
}
const reasonOf = (signal: AbortSignal) => (signal.reason as SessionAbortError).reason;
const deferred = <T>() => {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};

describe("transition table", () => {
  for (const from of STATES) for (const event of EVENTS) {
    const to = LEGAL[`${from} ${event}`];
    test(`${event} from ${from} → ${to ?? "rejected"}`, () => {
      expect(nextSessionState(from, event)).toBe(to ?? null);
      const strict = sessionIn(from);
      if (to) {
        expect(strict.transition(event)).toBe(true);
        expect(strict.state).toBe(to);
      } else {
        expect(() => strict.transition(event)).toThrow(IllegalSessionTransition);
        expect(strict.state).toBe(from);
        const lenient = sessionIn(from, false);
        expect(lenient.transition(event)).toBe(false);
        expect(lenient.state).toBe(from);
      }
    });
  }

  test("closed is terminal", () => {
    const session = sessionIn("closed");
    for (const event of EVENTS) expect(nextSessionState(session.state, event)).toBeNull();
  });

  test("onTransition reports each accepted transition only", () => {
    const seen: string[] = [];
    const session = createReaderSession({ onTransition: (from, to, event) => seen.push(`${from}-${event}->${to}`) });
    session.transition("open"); session.transition("open"); session.transition("commit");
    session.transition("close"); session.transition("finish");
    expect(seen).toEqual(["idle-open->opening", "opening-commit->ready", "ready-close->closing", "closing-finish->closed"]);
  });

  test("sessions have distinct ids", () => {
    expect(createReaderSession().id).not.toBe(createReaderSession().id);
  });
});

describe("session signal", () => {
  const cases: [SessionState, SessionEvent, SessionAbortReason][] = [
    ["opening", "supersede", "superseded"], ["opening", "close", "closed"], ["opening", "fail", "failed"],
    ["opening", "dispose", "disposed"], ["closing", "finish", "closed"], ["ready", "dispose", "disposed"],
    ["idle", "dispose", "disposed"],
  ];
  for (const [from, event, reason] of cases) test(`${event} from ${from} aborts as ${reason}`, () => {
    const session = sessionIn(from);
    session.transition(event);
    expect(session.signal.aborted).toBe(true);
    expect(session.signal.reason).toBeInstanceOf(SessionAbortError);
    expect(reasonOf(session.signal)).toBe(reason);
    expect(isSessionAbort(session.signal.reason)).toBe(true);
    expect((session.signal.reason as Error).name).toBe("AbortError");
  });

  test("open and commit do not abort; closing keeps the signal live for its flush", () => {
    const session = sessionIn("closing");
    expect(session.signal.aborted).toBe(false);
  });

  test("the first abort reason wins", () => {
    const session = sessionIn("failed");
    session.transition("dispose");
    expect(reasonOf(session.signal)).toBe("failed");
  });
});

describe("operations", () => {
  test("the latest operation in a slot wins; other slots are independent", () => {
    const session = sessionIn("ready");
    const first = session.operation("search");
    const navigation = session.operation("navigation");
    const second = session.operation("search");
    expect(first.aborted).toBe(true);
    expect(reasonOf(first)).toBe("superseded");
    expect(second.aborted).toBe(false);
    expect(navigation.aborted).toBe(false);
  });

  test("cancelOperation aborts only the current operation in that slot", () => {
    const session = sessionIn("ready");
    const search = session.operation("search");
    const navigation = session.operation("navigation");
    session.cancelOperation("search");
    session.cancelOperation("missing");
    expect(reasonOf(search)).toBe("superseded");
    expect(navigation.aborted).toBe(false);
    expect(session.operation("search").aborted).toBe(false);
  });

  test("operations may start while opening", () => {
    expect(sessionIn("opening").operation("position").aborted).toBe(false);
  });

  test("closing aborts every operation as closed but not the session", () => {
    const session = sessionIn("ready");
    const [search, navigation] = [session.operation("search"), session.operation("navigation")];
    session.transition("close");
    expect([reasonOf(search), reasonOf(navigation)]).toEqual(["closed", "closed"]);
    expect(session.signal.aborted).toBe(false);
  });

  for (const [from, event, reason] of [
    ["opening", "supersede", "superseded"], ["opening", "fail", "failed"], ["ready", "dispose", "disposed"],
  ] as [SessionState, SessionEvent, SessionAbortReason][]) test(`${event} from ${from} aborts operations as ${reason}`, () => {
    const session = sessionIn(from);
    const operation = session.operation("search");
    session.transition(event);
    expect(reasonOf(operation)).toBe(reason);
  });

  test("operations started after the session stops accepting work are already aborted", () => {
    expect(reasonOf(sessionIn("idle").operation("search"))).toBe("closed");
    expect(reasonOf(sessionIn("closing").operation("search"))).toBe("closed");
    expect(reasonOf(sessionIn("failed").operation("search"))).toBe("failed");
    const superseded = sessionIn("opening");
    superseded.transition("supersede");
    expect(reasonOf(superseded.operation("search"))).toBe("superseded");
  });

  test("a late operation started while closing is not retained after close", () => {
    const session = sessionIn("closing");
    session.operation("search");
    session.transition("finish");
    expect(reasonOf(session.operation("search"))).toBe("closed");
  });
});

describe("replacement hand-off", () => {
  test("the committed session stays ready until its replacement commits", () => {
    const current = sessionIn("ready");
    const replacement = createReaderSession({ strict: true });
    replacement.transition("open");
    expect(current.state).toBe("ready");
    replacement.transition("commit");
    current.transition("close");
    expect(current.state).toBe("closing");
    expect(current.signal.aborted).toBe(false);
    current.transition("finish");
    expect(reasonOf(current.signal)).toBe("closed");
    expect(replacement.signal.aborted).toBe(false);
  });

  test("a failed replacement leaves the committed session untouched", () => {
    const current = sessionIn("ready");
    const search = current.operation("search");
    const replacement = sessionIn("opening");
    replacement.transition("fail");
    expect(current.state).toBe("ready");
    expect(search.aborted).toBe(false);
    expect(reasonOf(replacement.signal)).toBe("failed");
  });

  test("a newer candidate supersedes an older one; the committed session survives", () => {
    const current = sessionIn("ready");
    const older = sessionIn("opening");
    const newer = sessionIn("opening");
    older.transition("supersede");
    newer.transition("commit");
    expect(reasonOf(older.signal)).toBe("superseded");
    expect(current.state).toBe("ready");
    expect(newer.state).toBe("ready");
  });
});

describe("guard", () => {
  test("passes a result through while the signal is live", async () => {
    const controller = new AbortController();
    expect(await guard(controller.signal, Promise.resolve(7))).toBe(7);
  });

  test("passes a rejection through while the signal is live", async () => {
    const controller = new AbortController();
    await expect(guard(controller.signal, Promise.reject(new Error("boom")))).rejects.toThrow("boom");
  });

  test("rejects with the session reason as soon as the session aborts, ignoring a late result", async () => {
    const session = sessionIn("opening");
    const work = deferred<string>();
    const guarded = guard(session.signal, work.promise);
    session.transition("supersede");
    const error = await guarded.catch(e => e);
    expect(isSessionAbort(error) && error.reason).toBe("superseded");
    work.resolve("late");
  });

  test("an aborted signal rejects immediately and handles the work's later rejection", async () => {
    const session = sessionIn("closed");
    const work = deferred<string>();
    const error = await guard(session.signal, work.promise).catch(e => e);
    expect(isSessionAbort(error) && error.reason).toBe("disposed");
    let unhandled = false;
    const listener = () => { unhandled = true; };
    process.on("unhandledRejection", listener);
    work.reject(new Error("late failure"));
    await new Promise(resolve => setTimeout(resolve, 0));
    process.off("unhandledRejection", listener);
    expect(unhandled).toBe(false);
  });

  test("a foreign abort reason is normalized to a SessionAbortError", async () => {
    const controller = new AbortController();
    controller.abort("other");
    const error = await guard(controller.signal, Promise.resolve(1)).catch(e => e);
    expect(error).toBeInstanceOf(SessionAbortError);
  });

  test("an operation signal unwinds only its own work", async () => {
    const session = sessionIn("ready");
    const first = deferred<number>(), second = deferred<number>();
    const a = guard(session.operation("search"), first.promise);
    const b = guard(session.operation("search"), second.promise);
    second.resolve(2);
    expect(await b).toBe(2);
    expect(isSessionAbort(await a.catch(e => e))).toBe(true);
    first.resolve(1);
  });
});

describe("onAbort", () => {
  test("releases once on abort and not before", () => {
    const session = sessionIn("opening", false);
    let released = 0;
    onAbort(session.signal, () => { released++; });
    expect(released).toBe(0);
    session.transition("supersede");
    session.transition("dispose");
    expect(released).toBe(1);
  });

  test("releases immediately when already aborted", () => {
    let released = 0;
    onAbort(sessionIn("closed").signal, () => { released++; });
    expect(released).toBe(1);
  });

  test("the disposer prevents a pending release", () => {
    const session = sessionIn("opening");
    let released = 0;
    const dispose = onAbort(session.signal, () => { released++; });
    dispose();
    session.transition("close");
    expect(released).toBe(0);
  });

  test("release errors, sync and async, go to onError and never block other releases or the transition", async () => {
    const session = sessionIn("ready");
    const errors: unknown[] = [];
    let later = false;
    onAbort(session.signal, () => { throw new Error("sync"); }, e => errors.push(e));
    onAbort(session.signal, () => Promise.reject(new Error("async")), e => errors.push(e));
    onAbort(session.signal, () => { later = true; });
    expect(session.transition("dispose")).toBe(true);
    await Promise.resolve();
    expect(later).toBe(true);
    expect(errors.map(e => (e as Error).message).sort()).toEqual(["async", "sync"]);
  });

  test("a plain thenable release (e.g. another frame's promise) reports its rejection", async () => {
    const session = sessionIn("ready");
    const errors: unknown[] = [];
    const thenable = { then(_: unknown, reject: (error: unknown) => void) { reject(new Error("cross-frame")); } };
    onAbort(session.signal, () => thenable as unknown as PromiseLike<unknown>, e => errors.push(e));
    session.transition("dispose");
    expect(errors.map(e => (e as Error).message)).toEqual(["cross-frame"]);
  });

  test("operation abort releases operation resources only", () => {
    const session = sessionIn("ready");
    const released: string[] = [];
    onAbort(session.operation("search"), () => { released.push("iterator"); });
    onAbort(session.signal, () => { released.push("renderer"); });
    session.operation("search");
    expect(released).toEqual(["iterator"]);
    session.transition("dispose");
    expect(released).toEqual(["iterator", "renderer"]);
  });
});

describe("closeWithin", () => {
  const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

  test("defaults to the 5 s position-flush budget", () => {
    expect(CLOSE_TIMEOUT_MS).toBe(5000);
  });

  test("drains with the live session signal, then finishes", async () => {
    const session = sessionIn("ready");
    const search = session.operation("search");
    let drainedWith: AbortSignal | null = null;
    const result = closeWithin(session, async signal => {
      drainedWith = signal;
      expect(session.state).toBe("closing");
      expect(signal.aborted).toBe(false);
      expect(search.aborted).toBe(true);
    });
    expect(await result).toEqual({ outcome: "drained" });
    expect(drainedWith!).toBe(session.signal);
    expect(session.state).toBe("closed");
    expect(reasonOf(session.signal)).toBe("closed");
  });

  test("a synchronous drain closes immediately", async () => {
    const session = sessionIn("ready");
    expect(await closeWithin(session, () => {})).toEqual({ outcome: "drained" });
    expect(session.state).toBe("closed");
  });

  test("a drain that never settles cannot keep the session closing", async () => {
    const session = sessionIn("ready");
    const never = new Promise<void>(() => {});
    const result = closeWithin(session, () => never, 20);
    await wait(5);
    expect(session.state).toBe("closing");
    expect(await result).toEqual({ outcome: "timeout" });
    expect(session.state).toBe("closed");
    expect(reasonOf(session.signal)).toBe("closed");
  });

  test("a failing drain still closes and reports the error", async () => {
    const session = sessionIn("ready");
    const failure = new Error("save failed");
    expect(await closeWithin(session, () => Promise.reject(failure))).toEqual({ outcome: "error", error: failure });
    const thrown = sessionIn("ready");
    const result = await closeWithin(thrown, () => { throw failure; });
    expect(result).toEqual({ outcome: "error", error: failure });
    expect([session.state, thrown.state]).toEqual(["closed", "closed"]);
  });

  test("accepts a plain thenable drain", async () => {
    const session = sessionIn("ready");
    const thenable = { then(resolve: (value: unknown) => void) { resolve(1); } };
    expect(await closeWithin(session, () => thenable as unknown as PromiseLike<unknown>)).toEqual({ outcome: "drained" });
    expect(session.state).toBe("closed");
  });

  test("concurrent closes share one drain", async () => {
    const session = sessionIn("ready");
    let drains = 0;
    const gate = deferred<void>();
    const first = closeWithin(session, () => { drains++; return gate.promise; });
    const second = closeWithin(session, () => { drains++; });
    expect(second).toBe(first);
    gate.resolve();
    expect(await second).toEqual({ outcome: "drained" });
    expect(drains).toBe(1);
  });

  test("a session already closing by transition is drained and finished", async () => {
    const session = sessionIn("closing");
    expect(await closeWithin(session, () => {})).toEqual({ outcome: "drained" });
    expect(session.state).toBe("closed");
  });

  for (const [from, reason] of [["opening", "closed"], ["idle", "disposed"], ["failed", "failed"]] as [SessionState, SessionAbortReason][]) {
    test(`${from} sessions close without draining`, async () => {
      const session = sessionIn(from);
      let drained = false;
      expect(await closeWithin(session, () => { drained = true; })).toEqual({ outcome: "skipped" });
      expect(drained).toBe(false);
      expect(session.state).toBe("closed");
      expect(reasonOf(session.signal)).toBe(reason);
    });
  }

  test("a closed session is skipped", async () => {
    const session = sessionIn("closed");
    expect(await closeWithin(session, () => { throw new Error("unreachable"); })).toEqual({ outcome: "skipped" });
  });

  test("a disposed drain does not resurrect or re-finish the session", async () => {
    const session = sessionIn("ready");
    const gate = deferred<void>();
    const result = closeWithin(session, () => gate.promise);
    session.transition("dispose");
    gate.resolve();
    expect(await result).toEqual({ outcome: "drained" });
    expect(session.state).toBe("closed");
    expect(reasonOf(session.signal)).toBe("disposed");
  });
});

test("guard accepts a plain thenable", async () => {
  const controller = new AbortController();
  const thenable = { then(resolve: (value: number) => void) { resolve(3); } };
  expect(await guard(controller.signal, thenable as unknown as PromiseLike<number>)).toBe(3);
});
