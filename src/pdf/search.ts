import { useCallback, useEffect, useRef, useState } from "react";
import { pdfErrorMessage } from "./engine";

import type { PdfDocument } from "./engine";
import type { ReaderSession } from "../reader/session";
import { clampSearchActive } from "../reader/snapshot";
import { SearchFrom, stepMatch } from "../reader/searchFrom";
import { buildPageSearchIndex, isAbove, isEarlierOnPage, isPdfSearchTextItem, normalizeSearchQuery, searchPageIndexes } from "./searchIndex";
import type { PdfPageSearchIndex, SearchMatch } from "./searchIndex";
export { normalizeSearchQuery } from "./searchIndex";
export type { MatchSegment, PdfPageSearchIndex, PdfSearchTextItem, SearchMatch } from "./searchIndex";

const pageSearchIndexes = new WeakMap<PdfDocument, Map<number, Promise<PdfPageSearchIndex>>>();

function getPageSearchIndex(pdf: PdfDocument, pageNumber: number): Promise<PdfPageSearchIndex> {
  let pages = pageSearchIndexes.get(pdf);
  if (!pages) {
    pages = new Map();
    pageSearchIndexes.set(pdf, pages);
  }
  let index = pages.get(pageNumber);
  if (!index) {
    index = (async () => {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent({ disableNormalization: true });
      const items = content.items.filter(isPdfSearchTextItem);
      const viewport = page.getViewport({ scale: 1 });
      const bottoms = Float32Array.from(items.filter(item => item.str.length),
        item => (viewport.convertToViewportPoint(item.transform[4]!, item.transform[5]!)[1] as number) / viewport.height);
      return { ...buildPageSearchIndex(pageNumber, items), bottoms };
    })();
    pages.set(pageNumber, index);
    void index.catch(() => {
      if (pages?.get(pageNumber) === index) pages.delete(pageNumber);
    });
  }
  return index;
}

export function usePdfSearch(
  pdf: PdfDocument | null,
  onSelectMatch: (match: SearchMatch) => void,
  onError: (message: string) => void,
  /**
   * The committed document and its session; a search is the session's
   * latest-wins "search" operation, and runs only on that session's document.
   */
  currentSession: () => { session: ReaderSession; pdf: PdfDocument } | null,
) {
  const [query, setQueryState] = useState("");
  const [searchedQuery, setSearchedQuery] = useState("");
  const [matches, setMatches] = useState<SearchMatch[]>([]);
  const [activeMatch, setActiveMatch] = useState(0);
  const [searching, setSearching] = useState(false);
  // The active match's number is its true one (searchFrom.ts); before that the footer says Searching….
  const [numbered, setNumbered] = useState(false);
  const numberedRef = useRef(false);
  const matchesRef = useRef<SearchMatch[]>([]);
  // A step past the matches found so far, taken once the next one is known.
  const pendingStepRef = useRef(0);
  const searchingRef = useRef(false);
  const activeMatchRef = useRef(0);
  const moveMatchRef = useRef<(direction: number) => void>(() => {});
  const restoringRef = useRef(false);
  /** A search Escape stopped, and the match it was at: a step searches again from there. */
  const stoppedRef = useRef<{ match: SearchMatch | null } | null>(null);
  // A snapshot's search, waiting for the render in which its document is `pdf`.
  const pendingRestoreRef = useRef<{ pdf: PdfDocument; query: string; active: number } | null>(null);
  const currentSessionRef = useRef(currentSession);
  currentSessionRef.current = currentSession;
  // Closing or replacing the document closes its session, which ends its search.
  const cancelOperation = useCallback(() => {
    pendingStepRef.current = 0;
    currentSessionRef.current()?.session.cancelOperation("search");
  }, []);
  const show = useCallback((found: SearchMatch[], active: number, known: boolean) => {
    matchesRef.current = found;
    activeMatchRef.current = active;
    numberedRef.current = known;
    setMatches(found);
    setActiveMatch(active);
    setNumbered(known);
  }, []);
  const setQuery = useCallback((value: string) => {
    stoppedRef.current = null;
    pendingRestoreRef.current = null;
    cancelOperation();
    setSearchedQuery("");
    searchingRef.current = false;
    setSearching(false);
    show([], 0, false);
    setQueryState(value);
  }, []);

  const cancelSearch = useCallback(() => {
    pendingRestoreRef.current = null;
    cancelOperation();
    searchingRef.current = false;
    setSearching(false);
  }, []);

  /** Escape while it runs: what it found goes, as its count would be wrong; the query stays for the next step. */
  const stop = useCallback(() => {
    if (!searchingRef.current) return;
    stoppedRef.current = { match: restoringRef.current ? null : matchesRef.current[activeMatchRef.current] ?? null };
    cancelOperation();
    searchingRef.current = false;
    setSearching(false);
    setSearchedQuery("");
    show([], 0, false);
  }, []);

  const clear = useCallback(() => {
    stoppedRef.current = null;
    pendingRestoreRef.current = null;
    cancelOperation();
    setQueryState("");
    setSearchedQuery("");
    searchingRef.current = false;
    setSearching(false);
    show([], 0, false);
  }, []);

  /**
   * Runs one search on `pdf` from `here`: goes to the first match at or after
   * it (wrapping), as soon as that is known. A restored search (`restoreActive`
   * set) selects the clamped active match without navigating: the restored
   * position wins. After a stopped search (`resume`) it starts at the match that
   * was at, if any, and goes one step from there.
   */
  const execute = useCallback(async (pdf: PdfDocument | null, query: string, restoreActive: number | null, here: { page: number; offset: number } | null = null,
    resume: { after: SearchMatch | null; direction: number } | null = null) => {
    if (searchingRef.current) return;
    stoppedRef.current = null;
    restoringRef.current = restoreActive !== null;
    const searchQuery = normalizeSearchQuery(query);
    // The rendered pdf can lag a commit by one render: search only when the
    // committed session owns the document this search would read.
    const committed = currentSessionRef.current();
    const signal = committed && committed.pdf === pdf ? committed.session.operation("search") : AbortSignal.abort();
    pendingStepRef.current = 0;
    show([], 0, false);
    setSearchedQuery(searchQuery);
    if (!pdf || !searchQuery || signal.aborted) {
      searchingRef.current = false;
      setSearching(false);
      return;
    }
    searchingRef.current = true;
    setSearching(true);
    const after = resume?.after;
    const start = after ? { page: after.page, offset: 0 } : restoreActive === null && here ? here : { page: 1, offset: 0 };
    let bottoms: Float32Array | undefined;
    const plan = new SearchFrom<SearchMatch>(Array.from({ length: pdf.numPages }, (_, index) => index + 1), start.page,
      match => after ? isEarlierOnPage(match, after) : isAbove(match, start.offset, bottoms));
    let went = false, counting = false;
    try {
      await searchPageIndexes(
        plan,
        async page => {
          const index = await getPageSearchIndex(pdf, page);
          if (page === start.page) bottoms = index.bottoms;
          return index;
        },
        searchQuery,
        () => signal.aborted,
        () => {
          const target = plan.target;
          if (restoreActive !== null) { show(plan.matches(), 0, false); return; }
          if (!target) return;
          const view = plan.view();
          if (!went) {
            went = true;
            show(view.matches, view.active, view.numbered);
            // The step from the target is taken below, once the match there is known.
            if (resume && (after || resume.direction < 0)) pendingStepRef.current = resume.direction;
            else onSelectMatch(target);
          } else if (view.numbered) {
            // Counting on: a step may have left the target since it was numbered.
            show(view.matches, counting ? activeMatchRef.current : view.active, true);
          }
          counting = view.numbered;
          if (counting && pendingStepRef.current) moveMatchRef.current(pendingStepRef.current);
        },
      );
      if (signal.aborted) return;
      searchingRef.current = false;
      if (restoreActive !== null) {
        const found = plan.matches();
        show(found, clampSearchActive(restoreActive, found.length), true);
      } else if (pendingStepRef.current) moveMatchRef.current(pendingStepRef.current);
    } catch (cause) {
      if (!signal.aborted) onError(`Search failed: ${pdfErrorMessage(cause)}`);
    } finally {
      if (!signal.aborted) {
        searchingRef.current = false;
        setSearching(false);
      }
    }
  }, [onSelectMatch, onError, show]);
  /** Searches from `here`, where reading is. */
  const runSearch = useCallback((here: { page: number; offset: number } | null) => execute(pdf, query, null, here), [execute, pdf, query]);

  /** A step after `stop`: searches again, from the match it was at or else from `here`. */
  const resume = useCallback((direction: number, here: { page: number; offset: number } | null) =>
    execute(pdf, query, null, here, { after: stoppedRef.current?.match ?? null, direction }), [execute, pdf, query]);

  /** Reruns a snapshot's search once `document` is the rendered pdf. */
  const pdfRef = useRef(pdf);
  pdfRef.current = pdf;
  const restore = useCallback((document: PdfDocument, restoredQuery: string, active: number) => {
    if (document === pdfRef.current) {
      // Already the rendered pdf: run now (a wake restores after its first paint).
      pendingRestoreRef.current = null;
      setQueryState(restoredQuery);
      void execute(document, restoredQuery, active);
      return;
    }
    pendingRestoreRef.current = { pdf: document, query: restoredQuery, active };
  }, [execute]);
  useEffect(() => {
    const pending = pendingRestoreRef.current;
    if (!pending || pending.pdf !== pdf) return;
    pendingRestoreRef.current = null;
    setQueryState(pending.query);
    void execute(pdf, pending.query, pending.active);
  }, [pdf, execute]);

  const moveMatch = useCallback((direction: number) => {
    const found = matchesRef.current;
    if (!found.length) return;
    // Its number is not known yet, or the next match is not: the step waits for it.
    const next = numberedRef.current ? stepMatch(activeMatchRef.current, direction, found.length, !searchingRef.current) : null;
    pendingStepRef.current = next === null ? direction : 0;
    if (next === null) return;
    activeMatchRef.current = next;
    setActiveMatch(next);
    onSelectMatch(found[next]!);
  }, [onSelectMatch]);
  moveMatchRef.current = moveMatch;

  return {
    query,
    setQuery,
    searchedQuery,
    matches,
    activeMatch,
    activeMatchRef,
    searching,
    numbered,
    runSearch,
    restore,
    moveMatch,
    cancelSearch,
    stop,
    stoppedRef,
    resume,
    clear,
  };
}
