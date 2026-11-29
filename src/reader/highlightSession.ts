import { authorizeHighlightSession, highlightTransaction } from "../platform/highlights";
import { unavailable } from "./highlightAnchors";
import type { AnchorResult, HighlightAnchor } from "./highlightAnchors";

export type CapturedHighlight = { excerpt: string; anchor: HighlightAnchor };
export type ReaderHighlightSession = {
  capture(): Promise<AnchorResult<CapturedHighlight>>;
  resolve(anchor: HighlightAnchor): Promise<AnchorResult<Range[]>>;
  add(captured: CapturedHighlight): ReturnType<typeof highlightTransaction>;
  list(): ReturnType<typeof highlightTransaction>;
  resolveVisible(anchor: HighlightAnchor): Promise<AnchorResult<Range[]>>;
  isCurrent(): boolean;
  retire(): void;
};

/** One instance belongs to one committed reader owner, including effect replay. */
export function createHighlightSession(options: {
  format: "pdf" | "epub";
  sessionId?: string | null;
  current(): boolean;
  beforeTransaction?(): Promise<void>;
  capture(current: () => boolean): Promise<AnchorResult<CapturedHighlight>>;
  resolve(anchor: HighlightAnchor, current: () => boolean): Promise<AnchorResult<Range[]>>;
  resolveVisible?(anchor: HighlightAnchor, current: () => boolean): Promise<AnchorResult<Range[]>>;
}): ReaderHighlightSession {
  let retired = false;
  const current = () => !retired && options.current();
  const captures = new WeakSet<CapturedHighlight>();
  const transact = async (draft?: CapturedHighlight) => {
    if (!current() || !options.sessionId) return null;
    await options.beforeTransaction?.();
    return highlightTransaction(options.format, options.sessionId, current, draft);
  };
  // A native lease may have been retired before the WebView receives destruction.
  const authorized = async () => {
    if (!current()) return false;
    if (options.sessionId) {
      await options.beforeTransaction?.();
      return authorizeHighlightSession(options.format, options.sessionId, current);
    }
    return current();
  };
  return {
    async capture() {
      try {
        if (!current()) return unavailable("Retired reader owner");
        const snapshot = options.capture(current);
        const [result, allowed] = await Promise.all([snapshot, authorized()]);
        if (!allowed) return unavailable("Retired reader owner");
        if (!current()) return unavailable("Retired reader owner");
        if (result.status === "resolved") captures.add(result.value);
        return result;
      } catch { return unavailable("Reader authorization unavailable"); }
    },
    async resolve(anchor) {
      try {
        if (!await authorized()) return unavailable("Retired reader owner");
        const result = await options.resolve(anchor, current);
        return current() ? result : unavailable("Retired reader owner");
      } catch { return unavailable("Reader authorization unavailable"); }
    },
    async resolveVisible(anchor) {
      try {
        if (!await authorized()) return unavailable("Retired reader owner");
        const result=await (options.resolveVisible??options.resolve)(anchor,current);
        return current()?result:unavailable("Retired reader owner");
      }catch{return unavailable("Range unavailable")}
    },
    async add(captured) {
      if (!captures.has(captured)) return null;
      // Snapshot before awaiting the retirement barrier; callers cannot mutate IPC data.
      return transact(structuredClone(captured));
    },
    list: () => transact(),
    isCurrent: current,
    retire() { retired = true; },
  };
}
