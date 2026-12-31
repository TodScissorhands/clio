/**
 * The lookups themselves: one for the panel (`d`), and the palette's while a
 * word is typed. Each has its own slot in the reader's session, so only the
 * newest answer for the open document counts.
 */
import { useLayoutEffect, useRef, useState } from "react";
import type { DictionaryWord } from "../platform/dictionary";
import { isLookupLength, MEANING_WAIT_MS, paletteMeanings } from "./dictionary";
import type { WordEntry } from "./dictionary";
import type { PaletteEntry } from "./paletteEntries";
import { failure } from "./footerMessages";
import type { FooterMessage } from "./footerMessages";
import { guard } from "./session";
import type { ReaderSession } from "./session";

/** This reader's own way to the dictionary: the shell's command, or an EPUB session's. */
export type AskDictionary = (text: string) => Promise<DictionaryWord[] | null>;

/** Looks up what `d` was pressed on. Null when there is nothing to show: superseded, or said in the footer. */
export async function lookUpEntry(session: ReaderSession, ask: AskDictionary, text: string, say: (message: string | FooterMessage) => void): Promise<WordEntry | null> {
  if (!isLookupLength(text)) { say("Select one word"); return null; }
  const signal = session.operation("word");
  try {
    const words = await guard(signal, ask(text));
    if (words) return { words, text };
  } catch { /* Superseded, or refused: said below. */ }
  if (!signal.aborted) say(failure("Dictionary unavailable"));
  return null;
}

type List = { entries: PaletteEntry[]; emptyMessage: string };

/**
 * The meanings of the word in the palette's input (`word`, or null). They are
 * only ever those of the text there now, and forgotten with it.
 */
export function usePaletteMeanings(word: string | null, session: () => ReaderSession | null | undefined, ask: AskDictionary) {
  const [answer, setAnswer] = useState<WordEntry | null>(null);
  // The word whose answer is late. Never one for all words: the next word would say "No match" in its first frame.
  const [late, setLate] = useState<string | null>(null);
  const last = useRef<List | null>(null);
  // Before the paint: the answer is often there for the same frame.
  useLayoutEffect(() => {
    setLate(null);
    const owner = session();
    if (word === null || !owner) { setAnswer(null); return; }
    const signal = owner.operation("meanings");
    const timer = setTimeout(() => setLate(word), MEANING_WAIT_MS);
    guard(signal, ask(word)).then(words => words ?? [], () => []).then(words => {
      if (!signal.aborted) setAnswer({ words, text: word });
    });
    return () => { clearTimeout(timer); owner.cancelOperation("meanings"); };
  }, [word]);
  const current = word !== null && answer?.text === word ? answer : null;
  const waiting = word !== null && !current && late !== word;
  return {
    /** Puts the meanings after the commands that match well and before those that only have the letters. */
    join(entries: PaletteEntry[], open: (entry: WordEntry) => void): PaletteEntry[] {
      return current ? joinMeanings(entries, current, open) : entries;
    },
    /** The list to show: while an answer is on its way, the last one in place of an empty one, without its meanings; its rows then do nothing. */
    hold<L extends List>(list: L | null): L | null {
      if (!list || !waiting || list.entries.length) { last.current = list; return list; }
      const before = last.current as L | null;
      // It already said that nothing matches: that stays.
      if (before && !before.entries.length) return before;
      const kept = before?.entries.filter(entry => !entry.row.meaning) ?? [];
      return kept.length ? { ...before!, entries: kept.map(entry => ({ ...entry, run: () => {} })) } : { ...list, emptyMessage: "" };
    },
  };
}

/** Pure, for `join`. */
export function joinMeanings(entries: PaletteEntry[], answer: WordEntry, open: (entry: WordEntry) => void): PaletteEntry[] {
  const rows = paletteMeanings(answer.words).map(({ word, part, definition }, index): PaletteEntry => ({
    row: { key: `meaning:${index}`, label: word, meaning: { part, definition } }, run: () => open(answer),
  }));
  const loose = entries.findIndex(entry => entry.tier === 3), at = loose < 0 ? entries.length : loose;
  return rows.length ? [...entries.slice(0, at), ...rows, ...entries.slice(at)] : entries;
}
