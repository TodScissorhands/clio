import { invoke } from "@tauri-apps/api/core";

export type DictionaryMeaning = { definition: string; example?: string; synonyms: string[] };
export type DictionaryPart = { part: string; meanings: DictionaryMeaning[] };
/** `base`: the base word of the form looked up (`run` for `ran`), not the text itself or another spelling of it. */
export type DictionaryWord = { word: string; base: boolean; parts: DictionaryPart[] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Every item read by `read`, or null when `value` is no list or an item is bad. */
function list<T>(value: unknown, read: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(value)) return null;
  const items: T[] = [];
  for (const item of value) {
    const checked = read(item);
    if (checked === null) return null;
    items.push(checked);
  }
  return items;
}

const text = (value: unknown): string | null => typeof value === "string" && value !== "" ? value : null;

function meaning(value: unknown): DictionaryMeaning | null {
  if (!isRecord(value)) return null;
  const definition = text(value.definition), synonyms = list(value.synonyms, text);
  if (definition === null || synonyms === null) return null;
  if (value.example === undefined) return { definition, synonyms };
  const example = text(value.example);
  return example === null ? null : { definition, example, synonyms };
}

function part(value: unknown): DictionaryPart | null {
  if (!isRecord(value)) return null;
  const name = text(value.part), meanings = list(value.meanings, meaning);
  return name === null || !meanings?.length ? null : { part: name, meanings };
}

function word(value: unknown): DictionaryWord | null {
  if (!isRecord(value)) return null;
  const spelling = text(value.word), parts = list(value.parts, part);
  return spelling === null || typeof value.base !== "boolean" || !parts?.length ? null : { word: spelling, base: value.base, parts };
}

/**
 * Looks `text` up in the offline dictionary: from an EPUB reader with its own
 * session, from the shell with null. Words come best first, an empty list means
 * not found, and null means the answer was not a dictionary answer. A refused
 * call (a closed session, the wrong caller) rejects, like any other command.
 */
export async function lookUpWord(sessionId: string | null, text: string): Promise<DictionaryWord[] | null> {
  const answer: unknown = sessionId === null
    ? await invoke("look_up_word", { text })
    : await invoke("look_up_epub_word", { sessionId, text });
  return list(answer, word);
}
