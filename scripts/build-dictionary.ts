/**
 * Builds src-tauri/data/dictionary.bin, the offline dictionary Clio embeds.
 * Run by hand, about once a year; both this script and its output are committed,
 * so no build ever downloads anything:
 *
 *   bun scripts/build-dictionary.ts <unzipped Open English WordNet folder, WNDB format>
 *
 * Input: the Open English WordNet 2026 core edition (english-wordnet-2026.zip)
 * and src-tauri/data/dictionary-extra.tsv, whose entries come before WordNet's.
 * Its columns: word, part of speech, definition, example, and for an old verb
 * form the base word it belongs to. The same input gives the same bytes.
 *
 * File layout, read by src-tauri/src/dictionary.rs. Numbers are little-endian.
 *
 *   magic      "CLIODIC1" (the last byte is the version)
 *   3 tables   words, meanings, irregular forms; each: u32 count,
 *              u32 position of its offsets, u32 position of its records
 *   offsets    count + 1 × u32, from the table's records; record i is [i, i + 1)
 *   word       str8 key, str8 spelling to show (empty: the key), then to the
 *              record's end groups of: u8 part of speech, u8 n, n × u32 meaning
 *   meaning    str16 definition, str16 example (or empty), then synonyms as str8
 *   irregular  str8 form, then to the end: u8 part of speech, u32 word number
 *
 * Words and forms are sorted by their UTF-8 bytes, lower case, with spaces.
 */
import { join } from "node:path";

const PARTS = ["noun", "verb", "adjective", "adverb", "pronoun", "preposition", "conjunction", "determiner", "interjection", "contraction"];
const FILES = ["noun", "verb", "adj", "adv"];
const DATA = join(import.meta.dir, "../src-tauri/data");

type Meaning = { definition: string; example: string; synonyms: string[] };
type Word = { spellings: string[]; groups: Map<number, number[]> };

function fail(message: string): never { throw new Error(message); }

const folder = process.argv[2] ?? fail("Usage: bun scripts/build-dictionary.ts <unzipped WordNet folder>");
const lines = async (path: string) => (await Bun.file(path).text()).split(/\r?\n/).filter(line => line !== "");
const spaced = (word: string) => word.replaceAll("_", " ");

const meanings: Meaning[] = [];
const words = new Map<string, Word>();
const irregular = new Map<string, { part: number; base: string }[]>();

function addMeaning(key: string, spelling: string, part: number, meaning: number) {
  let word = words.get(key);
  if (!word) words.set(key, word = { spellings: [], groups: new Map() });
  word.spellings.push(spelling);
  const group = word.groups.get(part);
  if (!group) word.groups.set(part, [meaning]);
  else if (!group.includes(meaning)) group.push(meaning);
}

function addIrregular(form: string, part: number, base: string) {
  const bases = irregular.get(form) ?? [];
  if (!bases.some(known => known.part === part && known.base === base)) bases.push({ part, base });
  irregular.set(form, bases);
}

/** `definition; "example"; "another" - Author`: the definition and the first example. */
function gloss(text: string): { definition: string; example: string } {
  const at = text.indexOf('; "');
  if (at < 0) return { definition: text.trim(), example: "" };
  const rest = text.slice(at + 3).replaceAll('\\"', "”");
  // The closing quote ends the text or precedes the next example or an author.
  const example = /^(.*?)"(?=\s*(?:$|;|-|–|—|\())/.exec(rest)?.[1] ?? rest.replace(/"\s*$/, "");
  return { definition: text.slice(0, at).trim(), example: example.trim() };
}

// Clio's own entries first, so they lead their word's parts of speech and meanings.
const [, ...extra] = await lines(join(DATA, "dictionary-extra.tsv"));
for (const line of extra) {
  const [word = "", partName = "", definition = "", example = "", base = ""] = line.split("\t");
  const part = PARTS.indexOf(partName);
  if (!word || part < 0 || !definition) fail(`dictionary-extra.tsv: ${line}`);
  addMeaning(word.toLowerCase(), word, part, meanings.push({ definition, example, synonyms: [] }) - 1);
  if (base) addIrregular(word.toLowerCase(), part, base);
}

for (const [part, file] of FILES.entries()) {
  const numbers = new Map<string, number>();
  // Entries only: the licence lines above them start with spaces.
  for (const line of await lines(join(folder, `data.${file}`))) {
    if (!/^\d{8} /.test(line)) continue;
    const bar = line.indexOf(" | ");
    const fields = line.slice(0, bar).split(" ");
    const count = Number.parseInt(fields[3]!, 16);
    const synonyms = Array.from({ length: count }, (_, i) => spaced(fields[4 + 2 * i]!.replace(/\((?:a|p|ip)\)$/, "")));
    const { definition, example } = gloss(line.slice(bar + 3));
    if (bar < 0 || !count || !definition) fail(`data.${file}: ${line}`);
    numbers.set(fields[0]!, meanings.push({ definition, example, synonyms }) - 1);
  }
  for (const line of await lines(join(folder, `index.${file}`))) {
    if (line.startsWith("  ")) continue;
    const fields = line.trim().split(" ");
    const key = spaced(fields[0]!);
    // The meanings' positions in data.* end the line, the more usual first.
    for (const position of fields.slice(-Number(fields[2]))) {
      const number = numbers.get(position) ?? fail(`index.${file}: ${line}`);
      const spelling = meanings[number]!.synonyms.find(word => word.toLowerCase() === key) ?? fail(`index.${file}: no spelling for ${line}`);
      addMeaning(key, spelling, part, number);
    }
  }
  for (const line of await lines(join(folder, `${file}.exc`))) {
    const [form, ...bases] = line.trim().split(/\s+/).map(spaced);
    for (const base of bases) addIrregular(form!, part, base);
  }
}

class Bytes {
  private parts: Buffer[] = [];
  length = 0;
  raw(bytes: Buffer) { this.parts.push(bytes); this.length += bytes.length; return this; }
  number(value: number, size: 1 | 2 | 4) {
    if (value >= 2 ** (8 * size)) fail(`${value} does not fit in ${size} bytes`);
    const bytes = Buffer.alloc(size);
    bytes.writeUIntLE(value, 0, size);
    return this.raw(bytes);
  }
  text(value: string, size: 1 | 2) {
    const bytes = Buffer.from(value, "utf8");
    return this.number(bytes.length, size).raw(bytes);
  }
  done() { return Buffer.concat(this.parts); }
}

const byBytes = <T>(entries: Iterable<[string, T]>) =>
  [...entries].sort(([a], [b]) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8")));

const sortedWords = byBytes(words);
const wordNumbers = new Map(sortedWords.map(([key], number) => [key, number]));

const wordRecords = sortedWords.map(([key, { spellings, groups }]) => {
  // `Victorian` keeps its capital, and `doe` is not shown as the Department of
  // Energy: a word is shown in lower case when half of its meanings write it so.
  const lower = spellings.filter(spelling => spelling === key).length;
  const shown = lower * 2 >= spellings.length ? "" : spellings.find(spelling => spelling !== key)!;
  const record = new Bytes().text(key, 1).text(shown, 1);
  for (const [part, numbers] of groups) {
    record.number(part, 1).number(numbers.length, 1);
    for (const number of numbers) record.number(number, 4);
  }
  return record.done();
});

const meaningRecords = meanings.map(({ definition, example, synonyms }) => {
  const record = new Bytes().text(definition, 2).text(example, 2);
  for (const synonym of synonyms) record.text(synonym, 1);
  return record.done();
});

const irregularRecords = byBytes(irregular).map(([form, bases]) => {
  const record = new Bytes().text(form, 1);
  for (const { part, base } of bases) record.number(part, 1).number(wordNumbers.get(base) ?? fail(`${form}: no entry for ${base}`), 4);
  return record.done();
});

const tables = [wordRecords, meaningRecords, irregularRecords];
const file = new Bytes().raw(Buffer.from("CLIODIC1", "latin1"));
let position = file.length + tables.length * 12;
for (const records of tables) {
  const start = position + (records.length + 1) * 4;
  file.number(records.length, 4).number(position, 4).number(start, 4);
  position = start + records.reduce((sum, record) => sum + record.length, 0);
}
for (const records of tables) {
  let offset = 0;
  for (const record of records) { file.number(offset, 4); offset += record.length; }
  file.number(offset, 4);
  for (const record of records) file.raw(record);
}

const bytes = file.done();
await Bun.write(join(DATA, "dictionary.bin"), bytes);
console.log(`${wordRecords.length} words, ${meaningRecords.length} meanings, ${irregularRecords.length} irregular forms, ${bytes.length} bytes (${extra.length} entries of our own)`);
