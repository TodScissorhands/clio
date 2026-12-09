import { useCallback, useRef, useState } from "react";
import { pdfErrorMessage } from "./engine";

import type { PdfDocument } from "./engine";
import type { ReaderSession } from "../reader/session";
import { buildPageSearchIndex, getWrappedMatchIndex, isPdfSearchTextItem, normalizeSearchQuery, searchPageIndexes } from "./searchIndex";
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
      const content = await (await pdf.getPage(pageNumber)).getTextContent({ disableNormalization: true });
      const items = content.items.filter(isPdfSearchTextItem);
      return buildPageSearchIndex(pageNumber, items);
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
  const searchingRef = useRef(false);
  const activeMatchRef = useRef(0);
  const currentSessionRef = useRef(currentSession);
  currentSessionRef.current = currentSession;
  // Closing or replacing the document closes its session, which ends its search.
  const cancelOperation = useCallback(() => currentSessionRef.current()?.session.cancelOperation("search"), []);
  const setQuery = useCallback((value: string) => {
    cancelOperation();
    setSearchedQuery("");
    searchingRef.current = false;
    setSearching(false);
    setMatches([]);
    activeMatchRef.current = 0;
    setActiveMatch(0);
    setQueryState(value);
  }, []);

  const cancelSearch = useCallback(() => {
    cancelOperation();
    searchingRef.current = false;
    setSearching(false);
  }, []);

  const clear = useCallback(() => {
    cancelOperation();
    setQueryState("");
    setSearchedQuery("");
    searchingRef.current = false;
    setSearching(false);
    setMatches([]);
    activeMatchRef.current = 0;
    setActiveMatch(0);
  }, []);

  const runSearch = useCallback(async () => {
    if (searchingRef.current) return;
    const searchQuery = normalizeSearchQuery(query);
    // The rendered pdf can lag a commit by one render: search only when the
    // committed session owns the document this search would read.
    const committed = currentSessionRef.current();
    const signal = committed && committed.pdf === pdf ? committed.session.operation("search") : AbortSignal.abort();
    setMatches([]);
    activeMatchRef.current = 0;
    setActiveMatch(0);
    setSearchedQuery(searchQuery);
    if (!pdf || !searchQuery || signal.aborted) {
      searchingRef.current = false;
      setSearching(false);
      return;
    }
    searchingRef.current = true;
    setSearching(true);
    let selectedFirstMatch = false;
    try {
      const found = await searchPageIndexes(
        pdf.numPages,
        (page) => getPageSearchIndex(pdf, page),
        searchQuery,
        () => signal.aborted,
        (batch) => {
          if (signal.aborted) return;
          setMatches((current) => current.concat(batch));
          if (!selectedFirstMatch && batch.length) {
            selectedFirstMatch = true;
            activeMatchRef.current = 0;
            setActiveMatch(0);
            onSelectMatch(batch[0]!);
          }
        },
      );
      if (signal.aborted) return;
      if (!selectedFirstMatch && found.length) {
        activeMatchRef.current = 0;
        setActiveMatch(0);
        onSelectMatch(found[0]!);
      }
    } catch (cause) {
      if (!signal.aborted) onError(`Search failed: ${pdfErrorMessage(cause)}`);
    } finally {
      if (!signal.aborted) {
        searchingRef.current = false;
        setSearching(false);
      }
    }
  }, [pdf, query, onSelectMatch, onError]);

  const moveMatch = useCallback((direction: number) => {
    if (searchingRef.current || !matches.length) return;
    const next = getWrappedMatchIndex(activeMatchRef.current, direction, matches.length);
    activeMatchRef.current = next;
    setActiveMatch(next);
    onSelectMatch(matches[next]);
  }, [matches, onSelectMatch]);


  return {
    query,
    setQuery,
    searchedQuery,
    matches,
    activeMatch,
    activeMatchRef,
    searching,
    runSearch,
    moveMatch,
    cancelSearch,
    clear,
  };
}
