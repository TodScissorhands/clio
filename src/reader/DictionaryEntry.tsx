import { noEntry, panelParts } from "./dictionary";
import type { WordEntry } from "./dictionary";

/** A dictionary answer in the text panel, the same in both readers. Text only. */
export function DictionaryEntry({ entry }: { entry: WordEntry }) {
  const parts = panelParts(entry);
  if (!parts.length) return <p className="word-none">{noEntry(entry.text)}</p>;
  return <>{parts.map(({ word, part, from, meanings }, index) => <div key={index} className="word-part">
    <p>{word}{"  "}<span className="text-panel-dim">{from ? `${part} · ${from}` : part}</span></p>
    {meanings.map(({ number, definition, synonyms, example }, at) => <div key={at} className="word-meaning">
      {number !== null && <span>{number}{"  "}</span>}
      <div>
        <p>{definition}{synonyms && <span className="text-panel-dim"> · {synonyms}</span>}</p>
        {example && <p className="text-panel-dim">{example}</p>}
      </div>
    </div>)}
  </div>)}</>;
}
