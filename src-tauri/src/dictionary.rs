//! The offline English dictionary: Open English WordNet and a small list of
//! Clio's own, embedded in the binary and searched in place.
//!
//! Plain functions over the bytes: no state, lock, thread or cache. The file
//! is written by `scripts/build-dictionary.ts`, which describes its layout.
//! Every read is checked and a bad position means "not found": release builds
//! abort on a panic, so an unchecked index could close Clio.
//!
//! The looked-up text comes from a document, so it is untrusted: it is limited
//! before any work, never logged and never kept.
use super::epub_session::{Sessions, authorized_sessions};
use serde::Serialize;
use std::cmp::Ordering;
use tauri::{State, Webview};

static DATA: &[u8] = include_bytes!("../data/dictionary.bin");
/// The last byte is the layout's version.
const MAGIC: &[u8] = b"CLIODIC1";

const MAX_BYTES: usize = 200;
const MAX_CHARS: usize = 64;
const MAX_WORDS: usize = 5;
const MAX_RESULTS: usize = 4;
const MAX_MEANINGS: usize = 6;
const MAX_SYNONYMS: usize = 3;

const NOUN: u8 = 0;
const VERB: u8 = 1;
const ADJECTIVE: u8 = 2;
const INTERJECTION: u8 = 8;
/// Parts of speech by their number in the file.
const PARTS: [&str; 10] = ["noun", "verb", "adjective", "adverb", "pronoun", "preposition", "conjunction", "determiner", "interjection", "contraction"];
const ANY_PART: u16 = u16::MAX;

/// WordNet's ending rules, and `ied` (it lists only some of those forms): a form's ending, its base word's, and the part of
/// speech the base word must have.
const ENDINGS: [(u8, &str, &str); 21] = [
    (NOUN, "s", ""), (NOUN, "ses", "s"), (NOUN, "xes", "x"), (NOUN, "zes", "z"),
    (NOUN, "ches", "ch"), (NOUN, "shes", "sh"), (NOUN, "men", "man"), (NOUN, "ies", "y"),
    (VERB, "s", ""), (VERB, "ies", "y"), (VERB, "es", "e"), (VERB, "es", ""),
    (VERB, "ed", "e"), (VERB, "ed", ""), (VERB, "ied", "y"), (VERB, "ing", "e"), (VERB, "ing", ""),
    (ADJECTIVE, "er", ""), (ADJECTIVE, "est", ""), (ADJECTIVE, "er", "e"), (ADJECTIVE, "est", "e"),
];

/// Everyday words that are only listed as something else (a greeting, uranium,
/// information technology, an operating room). In capitals they mean that.
const EVERYDAY: [&str; 8] = ["his", "us", "its", "it", "tis", "or", "who", "an"];

/// `base`: found as the base word of an irregular form or an ending, not as spelled.
#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Word<'a> { word: &'a str, base: bool, parts: Vec<Part<'a>> }

#[derive(Debug, PartialEq, Serialize)]
struct Part<'a> { part: &'static str, meanings: Vec<Meaning<'a>> }

#[derive(Debug, PartialEq, Serialize)]
struct Meaning<'a> {
    definition: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    example: Option<&'a str>,
    synonyms: Vec<&'a str>,
}

/// Looks a word up for the shell (PDFs).
#[tauri::command]
pub async fn look_up_word(webview: Webview, text: String) -> Result<Vec<Word<'static>>, String> {
    for_shell(super::caller::webview_label(&webview), &text)
}

/// Looks a word up for an EPUB reader of a live session. All a reader gets is
/// public dictionary text: no path, no file, nothing kept or changed.
#[tauri::command]
pub async fn look_up_epub_word(webview: Webview, sessions: State<'_, Sessions>, session_id: String, text: String) -> Result<Vec<Word<'static>>, String> {
    for_reader(&sessions, super::caller::webview_label(&webview), &session_id, &text)
}

fn for_shell(caller: &str, text: &str) -> Result<Vec<Word<'static>>, String> {
    super::caller::require_shell(caller, "look up words here")?;
    Ok(look_up(text))
}

fn for_reader(sessions: &Sessions, caller: &str, id: &str, text: &str) -> Result<Vec<Word<'static>>, String> {
    // The sessions lock is released before the lookup, which may read the disk.
    drop(authorized_sessions(sessions, caller, id)?);
    Ok(look_up(text))
}

/// The word in `text` and the words it is a form of; empty when not found.
fn look_up(text: &str) -> Vec<Word<'static>> {
    Dictionary::open(DATA).map(|dictionary| dictionary.look_up(text)).unwrap_or_default()
}

// --- The selected text ---------------------------------------------------

fn is_line_break(c: char) -> bool { matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}') }

/// The selection as one line in lower case, without outer punctuation. A
/// hyphen at a line's end goes, or stays with `keep_hyphen`.
fn clean(text: &str, keep_hyphen: bool) -> String {
    const SOFT_HYPHEN: char = '\u{ad}';
    let mut line = String::with_capacity(text.len());
    let mut rest = text.chars();
    while let Some(c) = rest.next() {
        match c {
            '-' | '\u{2010}' | '\u{2011}' | SOFT_HYPHEN => {
                let next = rest.as_str().trim_start();
                let gap = &rest.as_str()[..rest.as_str().len() - next.len()];
                let broken = gap.contains(is_line_break) && line.ends_with(char::is_alphanumeric) && next.starts_with(char::is_alphanumeric);
                if broken { rest = next.chars(); }
                if c != SOFT_HYPHEN && (!broken || keep_hyphen) { line.push('-'); }
            }
            '\u{2018}' | '\u{2019}' | '\u{2bc}' => line.push('\''),
            'ﬀ' => line.push_str("ff"),
            'ﬁ' => line.push_str("fi"),
            'ﬂ' => line.push_str("fl"),
            'ﬃ' => line.push_str("ffi"),
            'ﬄ' => line.push_str("ffl"),
            c if c.is_whitespace() => line.push(' '),
            // Zero-width characters are as invisible as control characters.
            '\u{200b}'..='\u{200d}' | '\u{2060}' | '\u{feff}' => {}
            c if c.is_control() => {}
            c => line.push(c),
        }
    }
    let line = line.split_whitespace().collect::<Vec<_>>().join(" ");
    line.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase()
}

/// `text` (lower case) without accents: precomposed Latin letters and combining marks.
fn without_accents(text: &str) -> String {
    let mut plain = String::with_capacity(text.len());
    for c in text.chars() {
        let letter = match c {
            'à'..='å' | 'ā' | 'ă' | 'ą' => 'a',
            'ç' | 'ć' | 'ĉ' | 'ċ' | 'č' => 'c',
            'ď' | 'đ' => 'd',
            'è'..='ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' => 'e',
            'ĝ' | 'ğ' | 'ġ' | 'ģ' => 'g',
            'ĥ' | 'ħ' => 'h',
            'ì'..='ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' | 'ı' => 'i',
            'ĵ' => 'j',
            'ķ' => 'k',
            'ĺ' | 'ļ' | 'ľ' | 'ŀ' | 'ł' => 'l',
            'ñ' | 'ń' | 'ņ' | 'ň' => 'n',
            'ò'..='ö' | 'ø' | 'ō' | 'ŏ' | 'ő' => 'o',
            'ŕ' | 'ŗ' | 'ř' => 'r',
            'ś' | 'ŝ' | 'ş' | 'š' => 's',
            'ţ' | 'ť' | 'ŧ' => 't',
            'ù'..='ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' => 'u',
            'ŵ' => 'w',
            'ý' | 'ÿ' | 'ŷ' => 'y',
            'ź' | 'ż' | 'ž' => 'z',
            'æ' => { plain.push('a'); 'e' }
            'œ' => { plain.push('o'); 'e' }
            '\u{300}'..='\u{36f}' => continue,
            c => c,
        };
        plain.push(letter);
    }
    plain
}

/// At least two letters, all capitals: `IT`, `WHO`.
fn in_capitals(text: &str) -> bool {
    let mut letters = text.chars().filter(|c| c.is_alphabetic());
    let first_two = (letters.next(), letters.next());
    matches!(first_two, (Some(a), Some(b)) if a.is_uppercase() && b.is_uppercase()) && letters.all(char::is_uppercase)
}

/// The spellings to try, in order; the first one found is used.
fn spellings(text: &str) -> Vec<String> {
    let mut all: Vec<String> = Vec::new();
    let mut add = |spelling: String| if !spelling.is_empty() && !all.contains(&spelling) { all.push(spelling) };
    for text in [clean(text, false), clean(text, true)] {
        if text.chars().count() > MAX_CHARS || text.split(' ').count() > MAX_WORDS { continue; }
        let owner = text.strip_suffix("'s").or_else(|| text.strip_suffix('\'')).unwrap_or(&text);
        let forms = [text.clone(), owner.to_owned(), owner.replace('-', ""), owner.replace('-', " ")];
        let plain = forms.each_ref().map(|form| without_accents(form));
        forms.into_iter().chain(plain).for_each(&mut add);
        // Abbreviations are stored with their full stop, which `clean` took: `etc.`
        add(format!("{owner}."));
    }
    all
}

// --- The file --------------------------------------------------------------

/// Reads a record from its start; `None` past its end.
struct Cursor<'a>(&'a [u8]);

impl<'a> Cursor<'a> {
    fn take(&mut self, length: usize) -> Option<&'a [u8]> {
        let (taken, rest) = self.0.split_at_checked(length)?;
        self.0 = rest;
        Some(taken)
    }
    fn u8(&mut self) -> Option<u8> { self.take(1)?.first().copied() }
    fn u16(&mut self) -> Option<u16> { Some(u16::from_le_bytes(self.take(2)?.try_into().ok()?)) }
    fn u32(&mut self) -> Option<u32> { Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?)) }
    fn short_text(&mut self) -> Option<&'a str> {
        let length = self.u8()?;
        std::str::from_utf8(self.take(length.into())?).ok()
    }
    fn long_text(&mut self) -> Option<&'a str> {
        let length = self.u16()?;
        std::str::from_utf8(self.take(length.into())?).ok()
    }
}

#[derive(Clone, Copy)]
struct Table<'a> { data: &'a [u8], count: u32, offsets: u32, records: u32 }

impl<'a> Table<'a> {
    fn offset(&self, index: u32) -> Option<usize> {
        let at = usize::try_from(self.offsets).ok()?.checked_add(usize::try_from(index).ok()?.checked_mul(4)?)?;
        let offset = Cursor(self.data.get(at..)?).u32()?;
        usize::try_from(self.records).ok()?.checked_add(usize::try_from(offset).ok()?)
    }

    fn record(&self, index: u32) -> Option<Cursor<'a>> {
        if index >= self.count { return None; }
        self.data.get(self.offset(index)?..self.offset(index.checked_add(1)?)?).map(Cursor)
    }

    /// The record whose first text is `key`, and its number.
    fn find(&self, key: &str) -> Option<(u32, Cursor<'a>)> {
        let (mut low, mut high) = (0, self.count);
        while low < high {
            let middle = low + (high - low) / 2;
            let mut record = self.record(middle)?;
            match record.short_text()?.as_bytes().cmp(key.as_bytes()) {
                Ordering::Less => low = middle + 1,
                Ordering::Greater => high = middle,
                Ordering::Equal => return Some((middle, record)),
            }
        }
        None
    }
}

/// A word's meaning numbers, by part of speech.
struct Entry<'a> { shown: &'a str, key: &'a str, parts: Vec<(u8, Vec<u32>)> }

impl Entry<'_> {
    fn has(&self, part: u8) -> bool { self.parts.iter().any(|(own, _)| *own == part) }
    fn meanings_in(&self, allowed: u16) -> usize {
        self.parts.iter().filter(|(part, _)| allowed & bit(*part) != 0).map(|(_, meanings)| meanings.len()).sum()
    }
}

/// A set of parts of speech, one bit each; an unknown part is in no set.
fn bit(part: u8) -> u16 { if usize::from(part) < PARTS.len() { 1 << part } else { 0 } }

/// One short syllable that ends in a single vowel and a single consonant, not
/// w, x or y: `hop`, `rat`, `us`. English doubles that consonant before -ing,
/// -ed, -er and -est (`hopping`), so an undoubled one lost an -e (`hoping`).
fn is_short_syllable(stem: &str) -> bool {
    let is_vowel = |at: usize, letter: char| match letter {
        'a' | 'e' | 'i' | 'o' => true,
        'u' => !stem[..at].ends_with('q'),
        'y' => at > 0,
        _ => false,
    };
    let mut vowels = stem.char_indices().filter(|&(at, letter)| is_vowel(at, letter));
    let (Some((at, vowel)), None) = (vowels.next(), vowels.next()) else { return false };
    let mut after = stem[at + vowel.len_utf8()..].chars();
    matches!((after.next(), after.next()), (Some(last), None) if last.is_ascii_lowercase() && !matches!(last, 'w' | 'x' | 'y'))
}

/// A base word and the parts of speech its form can be.
struct Base<'a> { number: u32, entry: Entry<'a>, parts: u16 }

struct Dictionary<'a> { words: Table<'a>, meanings: Table<'a>, irregular: Table<'a> }

impl<'a> Dictionary<'a> {
    fn open(data: &'a [u8]) -> Option<Self> {
        let mut header = Cursor(data.strip_prefix(MAGIC)?);
        let mut table = || Some(Table { data, count: header.u32()?, offsets: header.u32()?, records: header.u32()? });
        Some(Dictionary { words: table()?, meanings: table()?, irregular: table()? })
    }

    fn look_up(&self, text: &str) -> Vec<Word<'a>> {
        if text.len() > MAX_BYTES { return Vec::new(); }
        if EVERYDAY.contains(&clean(text, false).as_str()) && !in_capitals(text) { return Vec::new(); }
        let spellings = spellings(text);
        spellings.iter().map(|spelling| self.find(spelling)).find(|found| !found.is_empty())
            .or_else(|| spellings.iter().find_map(|spelling| self.old_verb(spelling)).map(|word| vec![word])).unwrap_or_default()
    }

    /// The verb of an old ending: `knowest`, `cometh`, `sitteth`, `crieth`.
    fn old_verb(&self, text: &str) -> Option<Word<'a>> {
        if text.contains(' ') { return None; }
        let stem = text.strip_suffix("eth").or_else(|| text.strip_suffix("est"))?;
        let mut letters = stem.chars().rev();
        let last = letters.next()?;
        let shorter = &stem[..stem.len() - last.len_utf8()];
        let single = (letters.next() == Some(last) && !matches!(last, 'a' | 'e' | 'i' | 'o' | 'u')).then(|| shorter.to_owned());
        let y = (last == 'i').then(|| format!("{shorter}y"));
        [Some(stem.to_owned()), Some(format!("{stem}e")), single, y].into_iter().flatten()
            .filter_map(|base| self.entry(&base)).find(|(_, entry)| entry.has(VERB))
            .map(|(_, entry)| self.word(&entry, bit(VERB), true)).filter(|word| !word.parts.is_empty())
    }

    /// The word spelled so, then its base words, those with the most meanings first.
    fn find(&self, text: &str) -> Vec<Word<'a>> {
        let own = self.entry(text);
        // A noun is no plural of another (`ass` is not two `as`), nor is a cry (`alas`, `ala`).
        let singular = own.as_ref().is_some_and(|(_, entry)| entry.has(NOUN) || entry.has(INTERJECTION));
        let mut bases = Vec::new();
        let mut lost_e = self.add_bases(text, singular, |base| base.to_owned(), &mut bases);
        if let (Some((first, after)), Some((before, last))) = (text.split_once(' '), text.rsplit_once(' ')) {
            lost_e.extend(self.add_bases(first, false, |base| format!("{base} {after}"), &mut bases));
            lost_e.extend(self.add_bases(last, false, |base| format!("{before} {base}"), &mut bases));
        }
        if let Some((number, _)) = &own { bases.retain(|base| base.number != *number); }
        // Stable: equals keep the order the rules gave.
        bases.sort_by_key(|base| std::cmp::Reverse(base.entry.meanings_in(base.parts)));
        // `hoping` is `hope` before `hop`, however many meanings `hop` has.
        for (with_e, without) in lost_e {
            let place = |number: u32| bases.iter().position(|base| base.number == number);
            if let (Some(from), Some(to)) = (place(with_e), place(without)) && from > to {
                let base = bases.remove(from);
                bases.insert(to, base);
            }
        }
        own.map(|(_, entry)| self.word(&entry, ANY_PART, false)).into_iter()
            .chain(bases.iter().map(|base| self.word(&base.entry, base.parts, true)))
            .filter(|word| !word.parts.is_empty())
            .take(MAX_RESULTS).collect()
    }

    /// Adds the words `form` can be a form of: irregular ones, then by ending.
    /// `whole` puts a base back into its phrase. Returns the pairs of base words
    /// whose first, with its -e, goes before the second.
    fn add_bases(&self, form: &str, singular: bool, whole: impl Fn(&str) -> String, bases: &mut Vec<Base<'a>>) -> Vec<(u32, u32)> {
        // The base word's number, if it exists as that part of speech.
        let mut add = |part: u8, base: &str| {
            let (number, entry) = self.entry(&whole(base)).filter(|(_, entry)| entry.has(part))?;
            match bases.iter_mut().find(|known| known.number == number) {
                Some(known) => known.parts |= bit(part),
                None => bases.push(Base { number, entry, parts: bit(part) }),
            }
            Some(number)
        };
        let mut irregular = Vec::new();
        if let Some((_, mut record)) = self.irregular.find(form) {
            while let (Some(part), Some(number)) = (record.u8(), record.u32()) {
                if let Some(base) = self.words.record(number).and_then(|mut word| word.short_text()) { irregular.extend(add(part, base)); }
            }
        }
        let (mut with_e, mut without) = (Vec::new(), Vec::new());
        for (part, ending, replacement) in ENDINGS {
            if singular && part == NOUN && ending == "s" { continue; }
            let Some(stem) = form.strip_suffix(ending) else { continue };
            let Some(number) = add(part, &format!("{stem}{replacement}")) else { continue };
            if !matches!(ending, "ing" | "ed" | "er" | "est") || !is_short_syllable(stem) { continue; }
            if replacement == "e" { with_e.push((ending, number)); }
            // An irregular form's base word is never put behind another.
            else if !irregular.contains(&number) { without.push((ending, number)); }
        }
        with_e.iter().flat_map(|(ending, e)| without.iter().filter(move |(other, _)| other == ending).map(move |(_, plain)| (*e, *plain))).collect()
    }

    fn entry(&self, key: &str) -> Option<(u32, Entry<'a>)> {
        let (number, _) = self.words.find(key)?;
        let mut record = self.words.record(number)?;
        let key = record.short_text()?;
        let shown = Some(record.short_text()?).filter(|shown| !shown.is_empty()).unwrap_or(key);
        let mut parts = Vec::new();
        while let (Some(part), Some(count)) = (record.u8(), record.u8()) {
            parts.push((part, (0..count).map_while(|_| record.u32()).collect()));
        }
        Some((number, Entry { shown, key, parts }))
    }

    /// `entry` as shown, only in the `allowed` parts of speech.
    fn word(&self, entry: &Entry<'a>, allowed: u16, base: bool) -> Word<'a> {
        let parts = entry.parts.iter().filter(|(part, _)| allowed & bit(*part) != 0).filter_map(|(part, numbers)| {
            let meanings: Vec<_> = numbers.iter().filter_map(|&number| self.meaning(number, entry.key)).take(MAX_MEANINGS).collect();
            let part = PARTS.get(usize::from(*part))?;
            (!meanings.is_empty()).then_some(Part { part, meanings })
        }).collect();
        Word { word: entry.shown, base, parts }
    }

    fn meaning(&self, number: u32, key: &str) -> Option<Meaning<'a>> {
        let mut record = self.meanings.record(number)?;
        let definition = record.long_text()?;
        let example = Some(record.long_text()?).filter(|example| !example.is_empty());
        let synonyms = std::iter::from_fn(|| record.short_text()).filter(|word| word.to_lowercase() != key).take(MAX_SYNONYMS).collect();
        Some(Meaning { definition, example, synonyms })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::epub_session::Session;

    fn found(text: &str) -> Vec<&'static str> { look_up(text).iter().map(|word| word.word).collect() }

    fn parts(word: &Word<'static>) -> Vec<&'static str> { word.parts.iter().map(|part| part.part).collect() }

    #[test]
    fn forms_find_their_base_words() {
        for (text, expected) in [
            ("run", &["run"][..]), ("ran", &["run"]), ("saw", &["saw", "see"]), ("left", &["left", "leave"]),
            ("leaves", &["leave", "leaf"]), ("better", &["better", "good", "well"]), ("mice", &["mouse"]),
            ("ice creams", &["ice cream"]), ("gave up", &["give up"]), ("does", &["do", "doe"]), ("alas", &["alas"]),
            ("field mice", &["field mouse"]), ("ladies", &["lady"]), ("churches", &["church"]), ("firemen", &["fireman"]),
            ("arriving", &["arrive"]), ("nicest", &["nice"]), ("Paris", &[]), ("qwxyz", &[]),
        ] {
            assert_eq!(found(text), expected, "{text}");
        }
        let mut axes = found("axes");
        axes.sort();
        assert_eq!(axes, ["ax", "axe", "axis"]);
    }

    #[test]
    fn past_forms_in_ied_find_their_verb() {
        for (text, expected) in [("remedied", &["remedy"][..]), ("partied", &["party"]), ("carried", &["carry"]), ("tied", &["tied", "tie"]), ("died", &["die"])] {
            assert_eq!(found(text), expected, "{text}");
        }
        for text in ["remedied", "partied"] { let words = look_up(text); assert!(words[0].base && parts(&words[0]) == ["verb"], "{text}"); }
        // Only a noun here: nothing it could be a past form of.
        assert!(found("sallied").is_empty());
    }

    #[test]
    fn contractions_have_their_own_entries() {
        for (text, expected) in [("won't", "won't"), ("won\u{2019}t", "won't"), ("You\u{2019}ve", "you've"), ("I\u{2019}m", "I'm"), ("i'd", "I'd"), ("IT'S", "it's"),
            ("\u{201c}It\u{2019}s,", "it's"), ("he's", "he's"), ("who's", "who's"), ("let's", "let's"), ("CAN'T", "can't"), ("don't", "don't")] {
            let words = look_up(text);
            assert_eq!(words.iter().map(|word| (word.word, word.base)).collect::<Vec<_>>(), [(expected, false)], "{text}");
            assert_eq!(parts(&words[0])[0], "contraction", "{text}");
        }
        assert_eq!(look_up("won't")[0].parts[0].meanings[0].definition, "a short form of \u{2018}will not\u{2019}");
        // Not a contraction: whose it is.
        assert_eq!(found("dog's"), ["dog"]);
    }

    #[test]
    fn a_lost_e_comes_first_after_one_short_syllable() {
        for (text, expected) in [
            ("hoping", &["hope", "hop"][..]), ("hoped", &["hope", "hop"]), ("rated", &["rate", "rat"]), ("planed", &["plane", "plan"]),
            ("cuter", &["cute", "cut"]), ("cutest", &["cute", "cut"]),
            // A word with its own entry keeps its place.
            ("staring", &["staring", "stare", "star"]),
            // A doubled consonant, two syllables, a final vowel or x: as before.
            ("hopping", &["hop"]), ("planned", &["planned", "plan"]), ("visiting", &["visiting", "visit"]), ("opened", &["opened", "open"]),
            ("using", &["using", "use"]), ("seeing", &["seeing", "see"]), ("boxing", &["boxing", "box"]),
        ] {
            assert_eq!(found(text), expected, "{text}");
        }
        for stem in ["hop", "rat", "plan", "us", "quot", "typ", "yok", "star"] { assert!(is_short_syllable(stem), "{stem}"); }
        for stem in ["", "s", "a", "see", "box", "row", "play", "visit", "open", "hopp", "wait", "bath", "né", "naï"] { assert!(!is_short_syllable(stem), "{stem}"); }
    }

    #[test]
    fn a_base_word_is_marked_and_another_spelling_is_not() {
        for (text, expected) in [("run", &[("run", false)][..]), ("ran", &[("run", true)]), ("saw", &[("saw", false), ("see", true)]),
            ("to-day", &[("today", false)]), ("na\u{ef}ve", &[("naive", false)])] {
            assert_eq!(look_up(text).iter().map(|word| (word.word, word.base)).collect::<Vec<_>>(), expected, "{text}");
        }
    }

    #[test]
    fn everyday_words_are_not_their_capitals() {
        for text in ["his", "us", "its", "it", "'tis", "or", "who", "an", "It", "An", "Who", "\u{201c}or,"] { assert!(found(text).is_empty(), "{text}"); }
        for text in ["IT", "WHO", "OR"] { assert!(!found(text).is_empty(), "{text}"); }
        for (text, capitals) in [("WHO", true), ("I.T.", true), ("Who", false), ("A", false), ("", false), ("ITs", false)] { assert_eq!(in_capitals(text), capitals, "{text}"); }
    }

    #[test]
    fn old_verb_endings_find_the_verb() {
        for (text, expected) in [("knowest", "know"), ("goeth", "go"), ("cometh", "come"), ("thinketh", "think"), ("sitteth", "sit"), ("crieth", "cry")] {
            let words = look_up(text);
            assert_eq!(words.iter().map(|word| (word.word, word.base)).collect::<Vec<_>>(), [(expected, true)], "{text}");
            assert_eq!(parts(&words[0]), ["verb"], "{text}");
        }
        // Found without it.
        for (text, expected) in [("biggest", &["big"][..]), ("honest", &["honest"]), ("interest", &["interest"]), ("teeth", &["teeth", "tooth"])] { assert_eq!(found(text), expected, "{text}"); }
        for text in ["qwxeth", "\u{e9}eth", "aeth", "he goeth"] { assert!(found(text).is_empty(), "{text}"); }
    }

    #[test]
    fn a_base_word_shows_only_what_its_form_can_be() {
        // `ran` is only a verb, although `run` is a noun too.
        assert_eq!(parts(&look_up("ran")[0]), ["verb"]);
        assert_eq!(parts(&look_up("run")[0]), ["noun", "verb"]);
        assert_eq!(parts(&look_up("mice")[0]), ["noun"]);
    }

    #[test]
    fn the_shown_spelling_keeps_its_capital() {
        assert_eq!(found("victorian"), ["Victorian"]);
        assert_eq!(found("DOE"), ["doe"]);
    }

    #[test]
    fn clio_s_own_entries_come_first() {
        let thou = look_up("thou");
        assert_eq!(parts(&thou[0]), ["pronoun", "noun"]);
        assert_eq!(found("hath"), ["hath", "have"]);
        assert_eq!(found("art"), ["art", "be"]);
        assert_eq!(parts(&look_up("art")[0]), ["verb", "noun"]);
        assert_eq!(found("shalt"), ["shalt", "shall"]);
        for line in include_str!("../data/dictionary-extra.tsv").lines().skip(1) {
            let fields: Vec<_> = line.split('\t').collect();
            let words = look_up(fields[0]);
            let part = words[0].parts.iter().find(|part| part.part == fields[1]).unwrap_or_else(|| panic!("{line}"));
            assert!(part.meanings.iter().any(|meaning| meaning.definition == fields[2] && meaning.example == Some(fields[3])), "{line}");
            if let Some(base) = fields.get(4) { assert!(words.iter().any(|word| word.word == *base), "{line}"); }
        }
    }

    #[test]
    fn the_selection_is_cleaned() {
        for (text, expected) in [
            ("exam-\nple", "example"), ("exam-\r\n  ple", "example"), ("exam\u{ad}\nple", "example"), ("exam\u{ad}ple", "example"),
            ("ex\u{0}am\u{7}ple", "example"), ("“Example,”", "example"), ("(example).", "example"), ("  ice \n\t cream ", "ice cream"),
            ("ﬁsh", "fish"), ("ﬂower", "flower"), ("oﬀer", "offer"), ("oﬃce", "office"), ("baﬄe", "baffle"),
            ("dog’s", "dog"), ("dogs’", "dog"), ("dog's", "dog"), ("to-day", "today"), ("post-office", "post office"),
            ("café", "cafe"), ("cafe\u{301}", "cafe"), ("cafés", "cafe"), ("EXAMPLE", "example"), ("etc.", "etc."),
            // Joined it is no word, so the hyphen was part of it.
            ("mother-in-\nlaw", "mother-in-law"),
        ] {
            assert_eq!(found(text).first(), Some(&expected), "{text:?}");
        }
        assert_eq!(clean("exam-\nple", true), "exam-ple");
        assert_eq!(clean("this - \nthat", false), "this - that");
    }

    #[test]
    fn long_selections_are_refused() {
        // The limits count what is left after cleaning; the bytes are counted first.
        assert_eq!(found(&format!("{}run", " ".repeat(MAX_BYTES - 3))), ["run"]);
        assert!(found(&format!("{}run", " ".repeat(MAX_BYTES - 2))).is_empty());
        assert!(found(&"a".repeat(1 << 20)).is_empty());
        assert_eq!(spellings("a b c d e")[0], "a b c d e");
        assert!(spellings("a b c d e f").is_empty());
        assert_eq!(spellings(&"a".repeat(MAX_CHARS))[0].len(), MAX_CHARS);
        assert!(spellings(&"a".repeat(MAX_CHARS + 1)).is_empty());
    }

    #[test]
    fn hostile_text_finds_nothing() {
        for text in ["", " ", "\0", "\n", "...", "-", "-\n", "\u{ad}", "\u{ad}\n", "'s", "'", "’’", "s", "\u{301}", "\u{feff}", "日本語", "🙂", "İ"] {
            for word in look_up(text) { assert!(!word.parts.is_empty(), "{text:?}"); }
        }
        for text in ["", "\0", "...", "-\n", "日本語", "🙂"] { assert!(look_up(text).is_empty(), "{text:?}"); }
        // Half a surrogate pair: refused by the IPC's JSON, or replaced before it.
        assert!(serde_json::from_str::<String>(r#""\ud83d""#).is_err());
        assert!(look_up(&String::from_utf16_lossy(&[0xd83d, 0x72])).len() <= MAX_RESULTS);
    }

    #[test]
    fn answers_are_bounded() {
        let mut synonyms = 0;
        for text in ["run", "break", "set", "cut", "axes", "better", "head", "frequently"] {
            let words = look_up(text);
            assert!((1..=MAX_RESULTS).contains(&words.len()));
            for word in &words {
                for part in &word.parts {
                    assert!((1..=MAX_MEANINGS).contains(&part.meanings.len()));
                    for meaning in &part.meanings {
                        assert!(meaning.synonyms.len() <= MAX_SYNONYMS);
                        assert!(meaning.synonyms.iter().all(|synonym| !synonym.eq_ignore_ascii_case(word.word)));
                        synonyms += meaning.synonyms.len();
                    }
                }
            }
        }
        assert!(synonyms > 0);
    }

    #[test]
    fn the_answer_has_the_shape_the_page_expects() {
        let answer = serde_json::to_value(look_up("whence")).unwrap();
        assert_eq!(answer[0]["word"], "whence");
        assert_eq!(answer[0]["parts"][0]["part"], "adverb");
        assert!(answer[0]["parts"][0]["meanings"][0]["definition"].as_str().unwrap().starts_with("from what place"));
        assert!(answer[0]["parts"][0]["meanings"][0]["synonyms"].is_array());
    }

    #[test]
    fn the_whole_file_is_sound() {
        let dictionary = Dictionary::open(DATA).unwrap();
        assert!(dictionary.words.count > 127_000 && dictionary.meanings.count > 107_000 && dictionary.irregular.count > 4_400);

        let mut used = vec![false; dictionary.meanings.count as usize];
        let mut last = "";
        for number in 0..dictionary.words.count {
            let key = dictionary.words.record(number).unwrap().short_text().unwrap();
            assert!(last.as_bytes() < key.as_bytes(), "{last:?} before {key:?}");
            last = key;
            let (at, entry) = dictionary.entry(key).unwrap();
            assert_eq!(at, number);
            assert_eq!(entry.shown.to_lowercase(), key);
            assert!(!entry.parts.is_empty(), "{key}");
            for (part, meanings) in &entry.parts {
                assert!(usize::from(*part) < PARTS.len() && !meanings.is_empty(), "{key}");
                for &meaning in meanings { used[meaning as usize] = true; }
            }
        }
        assert!(used.iter().all(|used| *used), "every meaning belongs to a word");

        for number in 0..dictionary.meanings.count {
            let mut record = dictionary.meanings.record(number).unwrap();
            assert!(!record.long_text().unwrap().trim().is_empty(), "meaning {number}");
            record.long_text().unwrap();
            while !record.0.is_empty() { assert!(!record.short_text().unwrap().is_empty()); }
        }

        let mut last = "";
        for number in 0..dictionary.irregular.count {
            let mut record = dictionary.irregular.record(number).unwrap();
            let form = record.short_text().unwrap();
            assert!(last.as_bytes() < form.as_bytes(), "{last:?} before {form:?}");
            last = form;
            assert!(!record.0.is_empty(), "{form}");
            while !record.0.is_empty() {
                let (part, base) = (record.u8().unwrap(), record.u32().unwrap());
                let base = dictionary.words.record(base).unwrap().short_text().unwrap();
                assert!(dictionary.entry(base).unwrap().1.has(part), "{form} → {base}");
            }
        }
    }

    #[test]
    fn damaged_files_never_panic() {
        let texts = ["run", "ran", "axes", "gave up", "thou", "a", "zymurgy", "Paris"];
        let header = MAGIC.len() + 3 * 12;
        let step = DATA.len() / 40;
        let cuts = (0..=header + 8).chain((1..40).map(|n| n * step)).chain([DATA.len() - 1]);
        for cut in cuts {
            if let Some(dictionary) = Dictionary::open(&DATA[..cut]) {
                for text in texts { dictionary.look_up(text); }
            } else {
                assert!(cut < header);
            }
        }
        // Every number in the header wrong, and one byte in every few thousand.
        let mut damaged = DATA.to_vec();
        for at in MAGIC.len()..header {
            for value in [0, 0x7f, 0xff] {
                damaged[at] = value;
                for text in texts { Dictionary::open(&damaged).unwrap().look_up(text); }
            }
            damaged[at] = DATA[at];
        }
        for at in (header..damaged.len()).step_by(3_001) { damaged[at] = 0xff; }
        for text in texts { Dictionary::open(&damaged).unwrap().look_up(text); }
        damaged[0] = b'X';
        assert!(Dictionary::open(&damaged).is_none());
    }

    #[test]
    fn each_command_answers_only_its_own_caller() {
        let sessions = Sessions::default();
        for id in ["1", "2"] { sessions.0.lock().unwrap().insert(id.into(), Session::served_from("book", b"")); }

        assert_eq!(for_shell("main", "ran").unwrap()[0].word, "run");
        for caller in ["epub-1", "epub-", "other", ""] { assert!(for_shell(caller, "ran").is_err(), "{caller:?}"); }

        assert_eq!(for_reader(&sessions, "epub-1", "1", "ran").unwrap()[0].word, "run");
        assert!(sessions.0.try_lock().is_ok(), "the lookup keeps no lock");
        assert!(for_reader(&sessions, "main", "1", "ran").is_err(), "the shell");
        assert!(for_reader(&sessions, "epub-1", "2", "ran").is_err(), "another book's session");
        sessions.0.lock().unwrap().remove("1");
        assert!(for_reader(&sessions, "epub-1", "1", "ran").is_err(), "a closed session");
    }

    /// `cargo test --release -- --ignored --nocapture time_lookups`
    #[test]
    #[ignore = "prints a timing; run by hand in a release build"]
    fn time_lookups() {
        let texts = ["ran", "whither", "leaves", "ice creams", "example", "better", "Paris", "to-day", "café", "unhappily"];
        let start = std::time::Instant::now();
        std::hint::black_box(look_up("serendipity"));
        let first = start.elapsed();
        let start = std::time::Instant::now();
        for n in 0..1_000 { std::hint::black_box(look_up(std::hint::black_box(texts[n % texts.len()]))); }
        println!("first {first:?}, then {:?} each", start.elapsed() / 1_000);
        for text in texts { println!("{text}: {:?}", found(text)); }
        println!("axes: {:?}", found("axes"));
    }
}
