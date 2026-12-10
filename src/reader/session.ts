/**
 * Explicit reader-session lifecycle with cancellation.
 *
 * One session belongs to one document candidate or committed document. Its
 * AbortSignal is the single answer to "is this work still wanted?": a
 * superseded, failed, closed or disposed session aborts, and every operation
 * started under it aborts with it. Work that cannot be interrupted (IPC,
 * PDF.js loading, Foliate navigation) is wrapped with `guard` so it unwinds
 * through one AbortError instead of a check after every await.
 *
 * UI invocations (the Clio Index, the search *input*, menus) are not
 * document-owned and do not belong here; see highlightInvocation.ts. The book
 * search the input starts does belong here: it is the committed session's
 * latest-wins "search" operation.
 *
 *   idle --open--> opening --commit--> ready --close--> closing --finish--> closed
 *                  opening --fail--> failed
 *                  opening --supersede | close--> closed
 *   any state except closed --dispose--> closed
 *
 * A ready session cannot go to "failed" by design: "failed" means a candidate
 * never committed, so the previously committed document is retained. Once
 * committed, the only exits are close (flush, then finish) or dispose.
 * `closeWithin` bounds closing so a session cannot stay in "closing" forever.
 */

export type SessionState = "idle" | "opening" | "ready" | "closing" | "closed" | "failed";
export type SessionEvent = "open" | "commit" | "fail" | "supersede" | "close" | "finish" | "dispose";
export type SessionAbortReason = "superseded" | "failed" | "closed" | "disposed";

/** The rejection and abort reason for every cancelled session or operation. */
export class SessionAbortError extends Error {
  readonly reason: SessionAbortReason;
  constructor(reason: SessionAbortReason) {
    super(`Reader session work ${reason}`);
    this.name = "AbortError";
    this.reason = reason;
  }
}

export function isSessionAbort(error: unknown): error is SessionAbortError {
  return error instanceof SessionAbortError;
}

export class IllegalSessionTransition extends Error {
  constructor(readonly from: SessionState, readonly event: SessionEvent) {
    super(`Illegal reader-session transition: ${event} from ${from}`);
    this.name = "IllegalSessionTransition";
  }
}

const TRANSITIONS: Readonly<Record<SessionState, Partial<Record<SessionEvent, SessionState>>>> = {
  idle: { open: "opening", dispose: "closed" },
  opening: { commit: "ready", fail: "failed", supersede: "closed", close: "closed", dispose: "closed" },
  ready: { close: "closing", dispose: "closed" },
  closing: { finish: "closed", dispose: "closed" },
  failed: { dispose: "closed" },
  closed: {},
};

const ABORT_REASON: Partial<Record<SessionEvent, SessionAbortReason>> = {
  fail: "failed", supersede: "superseded", close: "closed", finish: "closed", dispose: "disposed",
};

/** Pure transition table lookup; null when the event is not allowed. */
export function nextSessionState(from: SessionState, event: SessionEvent): SessionState | null {
  return TRANSITIONS[from][event] ?? null;
}

export type ReaderSession = {
  readonly id: number;
  readonly state: SessionState;
  /** Aborts when the session fails or closes, with a SessionAbortError reason. */
  readonly signal: AbortSignal;
  /** Applies an event; returns false (or throws when strict) if it is not allowed. */
  transition(event: SessionEvent): boolean;
  /**
   * Starts the latest operation in `slot`, aborting the previous one there as
   * superseded. Operations end when the session closes, fails or starts closing.
   */
  operation(slot: string): AbortSignal;
  /** Aborts the current operation in `slot`, if any, as superseded. */
  cancelOperation(slot: string): void;
};

let nextSessionId = 1;

export function createReaderSession(options: {
  /** Throw on illegal transitions instead of ignoring them. */
  strict?: boolean;
  onTransition?: (from: SessionState, to: SessionState, event: SessionEvent) => void;
} = {}): ReaderSession {
  const id = nextSessionId++;
  const controller = new AbortController();
  const operations = new Map<string, AbortController>();
  let state: SessionState = "idle";

  const abortOperations = (reason: SessionAbortReason) => {
    const active = [...operations.values()];
    operations.clear();
    for (const operation of active) operation.abort(new SessionAbortError(reason));
  };
  const accepting = () => state === "opening" || state === "ready";

  const session: ReaderSession = {
    id,
    get state() { return state; },
    signal: controller.signal,
    transition(event) {
      const from = state;
      const to = nextSessionState(from, event);
      if (!to) {
        if (options.strict) throw new IllegalSessionTransition(from, event);
        return false;
      }
      state = to;
      const reason = ABORT_REASON[event];
      // Closing keeps the session signal live for its own flush, but ends
      // every other operation; failed and closed end everything.
      if (reason && (to === "closing" || to === "failed" || to === "closed")) abortOperations(reason);
      if (reason && (to === "failed" || to === "closed") && !controller.signal.aborted) {
        controller.abort(new SessionAbortError(reason));
      }
      options.onTransition?.(from, to, event);
      return true;
    },
    operation(slot) {
      const previous = operations.get(slot);
      operations.delete(slot);
      previous?.abort(new SessionAbortError("superseded"));
      const operation = new AbortController();
      if (!accepting()) {
        const reason = controller.signal.aborted ? (controller.signal.reason as SessionAbortError).reason : "closed";
        operation.abort(new SessionAbortError(reason));
        return operation.signal;
      }
      operations.set(slot, operation);
      return operation.signal;
    },
    cancelOperation(slot) {
      const operation = operations.get(slot);
      operations.delete(slot);
      operation?.abort(new SessionAbortError("superseded"));
    },
  };
  return session;
}

/** Default drain budget for closing, shared with the reading-position flush (R5). */
export const CLOSE_TIMEOUT_MS = 5000;

export type CloseOutcome =
  | { outcome: "drained" }
  | { outcome: "timeout" }
  | { outcome: "error"; error: unknown }
  | { outcome: "skipped" };

const closing = new WeakMap<ReaderSession, Promise<CloseOutcome>>();

/**
 * Closes `session` and always ends in "closed" within `ms`.
 *
 * A ready (or already closing) session runs `drain` with its still-live signal,
 * e.g. to flush pending position saves. Draining that settles, fails or
 * outlasts `ms` all end with `finish`, which aborts the session; the outcome
 * says which happened so callers can report it. Sessions with nothing
 * committed (idle, opening, failed) close without draining. Concurrent calls
 * for the same session share one close; a closed session is "skipped".
 */
export function closeWithin(
  session: ReaderSession,
  drain: (signal: AbortSignal) => PromiseLike<unknown> | void,
  ms = CLOSE_TIMEOUT_MS,
): Promise<CloseOutcome> {
  const running = closing.get(session);
  if (running) return running;
  if (session.state === "closed") return Promise.resolve({ outcome: "skipped" });
  if (session.state !== "ready" && session.state !== "closing") {
    session.transition(session.state === "opening" ? "close" : "dispose");
    return Promise.resolve({ outcome: "skipped" });
  }
  if (session.state === "ready") session.transition("close");
  const done = new Promise<CloseOutcome>(resolve => {
    const timer = setTimeout(() => resolve({ outcome: "timeout" }), ms);
    const settle = (outcome: CloseOutcome) => { clearTimeout(timer); resolve(outcome); };
    try {
      const work = drain(session.signal);
      if (isThenable(work)) work.then(() => settle({ outcome: "drained" }), error => settle({ outcome: "error", error }));
      else settle({ outcome: "drained" });
    } catch (error) { settle({ outcome: "error", error }); }
  }).then(outcome => {
    if (session.state === "closing") session.transition("finish");
    return outcome;
  });
  closing.set(session, done);
  return done;
}

/** Promise detection that also accepts other frames' promises and plain thenables. */
function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (typeof value === "object" || typeof value === "function") && value !== null
    && typeof (value as { then?: unknown }).then === "function";
}

function abortReason(signal: AbortSignal): unknown {
  return signal.reason instanceof SessionAbortError ? signal.reason : new SessionAbortError("disposed");
}

/**
 * Settles like `work`, unless `signal` aborts first: then it rejects with the
 * abort reason at once. `work` keeps running; its later result is ignored and
 * its rejection is handled.
 */
export function guard<T>(signal: AbortSignal, work: PromiseLike<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortReason(signal));
    if (signal.aborted) {
      work.then(undefined, () => undefined);
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    work.then(
      value => { signal.removeEventListener("abort", onAbort); resolve(value); },
      error => { signal.removeEventListener("abort", onAbort); reject(error); },
    );
  });
}

/**
 * Runs `release` once when `signal` aborts (immediately if it already has).
 * Release failures go to `onError`; they never escape into abort dispatch.
 * Returns a disposer that unregisters a release that has not run yet.
 */
export function onAbort(
  signal: AbortSignal,
  release: () => void | PromiseLike<unknown>,
  onError: (error: unknown) => void = () => {},
): () => void {
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    try {
      const result = release();
      if (isThenable(result)) result.then(undefined, onError);
    } catch (error) { onError(error); }
  };
  if (signal.aborted) { run(); return () => {}; }
  signal.addEventListener("abort", run, { once: true });
  return () => { done = true; signal.removeEventListener("abort", run); };
}
