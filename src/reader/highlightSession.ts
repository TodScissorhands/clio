import { authorizeHighlightSession, highlightTransaction } from "../platform/highlights";
import type { HighlightRequest } from "../platform/highlights";
import { unavailable } from "./highlightAnchors";
import type { AnchorResult, HighlightAnchor } from "./highlightAnchors";
import type { HighlightColor } from "./highlightColors";

export type CapturedHighlight = { excerpt: string; anchor: HighlightAnchor };
/** Where a passage is, as a fraction of its page's height: where to scroll to, and its own top edge. */
export type HighlightPlace = { page: number; offset: number; top: number };
export type ReaderHighlightSession = {
  capture(): Promise<AnchorResult<CapturedHighlight>>;
  resolve(anchor: HighlightAnchor): Promise<AnchorResult<Range[]>>;
  /** In this colour, or the last one picked. */
  add(captured: CapturedHighlight, color?: HighlightColor): ReturnType<typeof highlightTransaction>;
  list(): ReturnType<typeof highlightTransaction>;
  /** Removes these records, exactly by id. */
  remove(ids: readonly string[]): ReturnType<typeof highlightTransaction>;
  /** Gives these records a colour. */
  recolor(ids: readonly string[], color: HighlightColor): ReturnType<typeof highlightTransaction>;
  /** Takes back the last colour change, then puts back what `remove` took last, each once. */
  undo(): ReturnType<typeof highlightTransaction>;
  /** Where a highlight's passage is (PDF); null once the document has gone. */
  locate(anchor: HighlightAnchor): Promise<HighlightPlace | null>;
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
  locate?(anchor: HighlightAnchor): Promise<HighlightPlace | null>;
}): ReaderHighlightSession {
  let retired = false;
  const current = () => !retired && options.current();
  const captures = new WeakSet<CapturedHighlight>();
  const transact = async (request: HighlightRequest) => {
    if (!current() || !options.sessionId) return null;
    await options.beforeTransaction?.();
    return highlightTransaction(options.format, options.sessionId, current, request);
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
    async add(captured, color) {
      if (!captures.has(captured)) return null;
      // Snapshot before awaiting the retirement barrier; callers cannot mutate IPC data.
      return transact({ action: "add", draft: { ...structuredClone(captured), ...(color ? { color } : {}) } });
    },
    list: () => transact({ action: "list" }),
    remove: ids => transact({ action: "delete", ids: [...ids] }),
    recolor: (ids, color) => transact({ action: "color", ids: [...ids], color }),
    undo: () => transact({ action: "undo" }),
    async locate(anchor) {
      const place = current() && await options.locate?.(anchor).catch(() => null);
      return current() && place || null;
    },
    isCurrent: current,
    retire() { retired = true; },
  };
}
