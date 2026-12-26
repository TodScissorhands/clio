//! Which key each book's data has in the stores (docs/reading-position-storage.md,
//! Book identity), so a book that was moved, renamed or copied keeps its place,
//! view, bookmarks and highlights.
//!
//! The four stores are never changed here. `books.json`, in the app data
//! folder, only says which key a file uses: `books` has each book's key, which
//! never changes, and `files` has where the book is now, with what recognises
//! it again (size, modification time, SHA-256). [`decide`] holds the rules.
//!
//! Opening never waits for this file or fails because of it. A known path costs
//! one `stat`; bytes are hashed while opening only when a file of the same
//! format and size is known. Everything else (missing hashes, the save) is done
//! by one worker once no book has opened for a moment.
//!
//! Several Clios can run on one data folder. A save holds a lock on
//! `books.lock`, reads the file again and applies only what this process
//! changed ([`merge`]); an open first reads what another process saved.
//!
//! The lock on the state is a leaf: no other lock in this process is taken, no
//! book hashed and no worker waited for while it is held. The file lock is only
//! tried under it, and waited for ([`KEY_LIMIT`]) only when a new key must be on disk.
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::fs;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const VERSION: u64 = 1;
/// The worker starts this long after the last open.
const QUIET: Duration = Duration::from_secs(2);
/// Books from before this file are fingerprinted this long after the start.
const FILL_AFTER: Duration = Duration::from_secs(10);
/// How long a save waits for another process's: the worker's, and one an open waits for.
const SAVE_LIMIT: Duration = Duration::from_secs(5);
const KEY_LIMIT: Duration = Duration::from_millis(500);

// ---- the file and the rules ----------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Registry {
    version: u64,
    books: BTreeMap<String, Book>,
    files: BTreeMap<String, File>,
    /// Fields this version does not know survive a save, here and below.
    #[serde(flatten)]
    other: Map<String, Value>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Book {
    key: String,
    #[serde(flatten)]
    other: Map<String, Value>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct File {
    book: String,
    #[serde(flatten)]
    stat: Stat,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sha256: Option<String>,
    /// It was recorded as a copy of a book that is elsewhere too, and is not where the book's key is from.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    copy: bool,
    /// Its book was at several places that went away together, not all of them copies: which one this file
    /// was cannot be told, so no file of the book is marked as a copy from then on.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    unsure: bool,
    #[serde(flatten)]
    other: Map<String, Value>,
}

/// A file's size and modification time (nanoseconds since 1970, as text).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Stat {
    size: u64,
    mtime: String,
}

/// What is at a known file's path now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Now {
    /// Nothing: "not found", and no other error.
    Gone,
    /// The file, with the same size and modification time.
    Same,
    /// Changed, no permission, unreadable.
    Other,
}

/// What [`decide`] knows of the file that is opened.
struct Facts<'a> {
    path: &'a str,
    size: u64,
    /// Absent when no known file could match it.
    sha256: Option<&'a str>,
    /// A store has data under this path.
    stored: bool,
    /// The files that could match it, by path.
    known: &'a HashMap<String, Now>,
}

#[derive(Debug, PartialEq, Eq)]
enum Decision {
    /// The path is known: this book, whatever the file has in it now. (A copy
    /// that changed is not known any more: [`Registry::changed_copy`].)
    Known(String),
    /// The same contents were at these paths, which are gone: the book moved.
    Moved { book: String, gone: Vec<String> },
    /// The same contents are at another path too.
    Copy(String),
    /// A new record; `path_key`: its key is the path, else a key of its own,
    /// because another book's data has the path as its key.
    New { path_key: bool },
}

fn format(path: &str) -> String {
    Path::new(path).extension().and_then(|extension| extension.to_str()).unwrap_or_default().to_ascii_lowercase()
}

impl Default for Registry {
    fn default() -> Self {
        Registry { version: VERSION, books: BTreeMap::new(), files: BTreeMap::new(), other: Map::new() }
    }
}

impl Registry {
    fn owned(&self, key: &str) -> bool {
        self.books.values().any(|book| book.key == key)
    }

    /// The key of the book at `path`, if the path is known.
    fn key(&self, path: &str) -> Option<&str> {
        self.files.get(path).and_then(|file| self.books.get(&file.book)).map(|book| book.key.as_str())
    }

    /// The copy at `path`, if the file there looks changed, and the other places of its book.
    fn changed_copy(&self, path: &str, now: &Stat) -> Option<(File, Vec<String>)> {
        // An empty one says nothing: a file that is only being written, for one.
        let file = self.files.get(path).filter(|file| file.copy && file.stat != *now && now.size > 0)?;
        let others = self.files.iter().filter(|(other, known)| *other != path && known.book == file.book);
        Some((file.clone(), others.map(|(other, _)| other.clone()).collect()))
    }

    /// The known files a file of this format and size could be: path and hash.
    fn alike(&self, path: &str, size: u64) -> impl Iterator<Item = (&String, &File, &str)> {
        let wanted = format(path);
        self.files.iter().filter_map(move |(other, file)| {
            let sha256 = file.sha256.as_deref()?;
            (other != path && file.stat.size == size && format(other) == wanted && self.books.contains_key(&file.book))
                .then_some((other, file, sha256))
        })
    }
}

/// Which book a file is, in this order: by its path, by the data the stores
/// have under its path, by its contents, else a new one.
fn decide(registry: &Registry, file: &Facts) -> Decision {
    if registry.key(file.path).is_some() {
        return Decision::Known(registry.files[file.path].book.clone());
    }
    let owned = registry.owned(file.path);
    // Every book from before books.json: it keeps its own data, also when another file has the same contents.
    if file.stored && !owned {
        return Decision::New { path_key: true };
    }
    let same: Vec<_> = registry.alike(file.path, file.size)
        .filter(|(_, _, sha256)| Some(*sha256) == file.sha256)
        .map(|(path, known, _)| (path, &known.book, file.known.get(path).copied().unwrap_or(Now::Other)))
        .collect();
    // Moved before copy; several different books are no match.
    for now in [Now::Gone, Now::Same] {
        let books: HashSet<_> = same.iter().filter(|entry| entry.2 == now).map(|entry| entry.1).collect();
        if books.is_empty() { continue; }
        if books.len() > 1 { break; }
        let book = books.into_iter().next().unwrap().clone();
        if now == Now::Same { return Decision::Copy(book); }
        let gone = same.iter().filter(|entry| entry.2 == Now::Gone).map(|entry| entry.0.clone()).collect();
        return Decision::Moved { book, gone };
    }
    Decision::New { path_key: !owned }
}

// ---- files ---------------------------------------------------------------------------------

fn stat(path: &Path) -> std::io::Result<Stat> {
    let data = fs::metadata(path)?;
    if !data.is_file() { return Err(ErrorKind::InvalidInput.into()); }
    let mtime = match data.modified()?.duration_since(UNIX_EPOCH) {
        Ok(after) => after.as_nanos().to_string(),
        Err(before) => format!("-{}", before.duration().as_nanos()),
    };
    Ok(Stat { size: data.len(), mtime })
}

fn hex(digest: impl AsRef<[u8]>) -> String {
    digest.as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The file's size, time and SHA-256, unless it changed meanwhile. `step` is
/// asked before each piece: `false` gives up.
fn fingerprint(path: &Path, mut step: impl FnMut() -> bool) -> Option<(Stat, String)> {
    let before = stat(path).ok()?;
    let mut file = fs::File::open(path).ok()?;
    let mut digest = Sha256::new();
    let mut piece = vec![0; 1 << 20];
    loop {
        if !step() { return None; }
        match file.read(&mut piece).ok()? {
            0 => break,
            count => digest.update(&piece[..count]),
        }
    }
    (stat(path).ok()? == before).then(|| (before, hex(digest.finalize())))
}

/// [`fingerprint`] of the file at `path`, from its bytes if it was just read.
fn contents(path: &str, bytes: &Option<(&[u8], Stat)>) -> Option<(Stat, String)> {
    match bytes {
        Some((bytes, stat)) => Some((stat.clone(), hex(Sha256::digest(bytes)))),
        None => fingerprint(Path::new(path), || true),
    }
}

/// The four stores, and whether their records are under `documents`.
const STORES: [(&str, bool); 4] = [
    ("reading-positions.json", false), ("reading-views.json", false), ("bookmarks.json", true), ("highlights.json", true),
];

/// One store's records by key; `None` if it cannot be read. No lock: a store
/// is replaced by a rename, so a read is always complete.
fn records(directory: &Path, (name, documents): (&str, bool)) -> Option<Map<String, Value>> {
    let bytes = match fs::read(directory.join(name)) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == ErrorKind::NotFound => return Some(Map::new()),
        Err(_) => return None,
    };
    let mut store: Value = serde_json::from_slice(&bytes).ok()?;
    let records = if documents { store.get_mut("documents")?.take() } else { store };
    match records { Value::Object(records) => Some(records), _ => None }
}

/// Whether a store has data under `key`; `None` if none is seen to, but one cannot be read.
fn stored(directory: &Path, key: &str) -> Option<bool> {
    let has = STORES.map(|store| records(directory, store).map(|records| records.contains_key(key)));
    if has.contains(&Some(true)) { return Some(true); }
    (!has.contains(&None)).then_some(false)
}

/// `books.json` as it is on disk.
enum Disk {
    Ready(Registry),
    Missing,
    /// Kept aside by the next save, which holds the lock.
    Damaged(Vec<u8>),
    /// Another version, or unreadable: not to be written.
    Unavailable(String),
}

fn load(path: &Path) -> Disk {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == ErrorKind::NotFound => return Disk::Missing,
        Err(error) => return Disk::Unavailable(error.to_string()),
    };
    let value = serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null);
    let version = &value["version"];
    if version.is_number() && version.as_u64() != Some(VERSION) {
        return Disk::Unavailable(format!("unsupported version {version}; original retained"));
    }
    serde_json::from_value(value).map_or(Disk::Damaged(bytes), Disk::Ready)
}

/// `disk` with what this process changed: how `mine` differs from `base`, the
/// file as this process last saw it. Where another process changed the same
/// path, or has a new book's key, the disk wins. No book is ever removed.
fn merge(disk: &Registry, base: &Registry, mine: &Registry) -> Registry {
    let mut merged = disk.clone();
    for path in base.files.keys().chain(mine.files.keys().filter(|path| !base.files.contains_key(*path))) {
        let (was, is) = (base.files.get(path), mine.files.get(path));
        if was == is || disk.files.get(path) != was { continue; }
        let Some(file) = is else { merged.files.remove(path); continue };
        if !merged.books.contains_key(&file.book) {
            let Some(book) = mine.books.get(&file.book).filter(|book| !merged.owned(&book.key)) else { continue };
            merged.books.insert(file.book.clone(), book.clone());
        }
        merged.files.insert(path.clone(), file.clone());
    }
    merged
}

/// The lock on `books.json` for all processes, until it is dropped; `None` while another has it.
fn lock(directory: &Path) -> Result<Option<fs::File>, String> {
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let file = fs::File::options().create(true).append(true).open(directory.join("books.lock")).map_err(|error| error.to_string())?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(fs::TryLockError::WouldBlock) => Ok(None),
        Err(fs::TryLockError::Error(error)) => Err(error.to_string()),
    }
}

// ---- the managed state -----------------------------------------------------------------------

/// The managed book identities. Clones share one state.
#[derive(Clone)]
pub struct Books(Arc<Inner>);

struct Inner {
    directory: PathBuf,
    state: Mutex<State>,
    /// Off in tests, which run the worker themselves.
    background: bool,
    /// Books being read now, and when the last one was (ms since `start`).
    opening: AtomicUsize,
    opened: AtomicU64,
    start: Instant,
    stopping: AtomicBool,
}

#[derive(Default)]
struct State {
    registry: Loaded,
    /// The file as last read or written, and its stat then.
    base: Registry,
    seen: Option<Stat>,
    /// Paths another process gave another key since they were opened here: this one until the next open.
    held: HashMap<String, String>,
    /// The registry has changes that are not on disk.
    unsaved: bool,
    /// Paths whose key could not be recorded: they keep this one until the app closes.
    pinned: HashMap<String, String>,
    /// Paths without a hash, for the worker.
    queue: VecDeque<String>,
    working: bool,
}

#[derive(Default)]
enum Loaded {
    #[default]
    NotYet,
    /// Not to be written in this run: every key is the path.
    Off,
    Ready(Registry),
}

impl State {
    fn registry(&mut self, directory: &Path) -> Option<&mut Registry> {
        if matches!(self.registry, Loaded::NotYet) {
            let file = directory.join("books.json");
            // Before the read: a change in between is read again.
            self.seen = stat(&file).ok();
            self.registry = match load(&file) {
                Disk::Ready(registry) => { self.base = registry.clone(); Loaded::Ready(registry) }
                Disk::Missing | Disk::Damaged(_) => Loaded::Ready(Registry::default()),
                Disk::Unavailable(error) => { eprintln!("Book identities unavailable: {error}"); Loaded::Off }
            };
        }
        match &mut self.registry { Loaded::Ready(registry) => Some(registry), _ => None }
    }

    fn enqueue(&mut self, path: &str) {
        if !self.queue.iter().any(|queued| queued == path) { self.queue.push_back(path.to_owned()); }
    }

    /// Reads the file again if another process saved it. One that is gone or
    /// damaged now is the next save's business.
    fn refresh(&mut self, directory: &Path) {
        if self.registry(directory).is_none() { return; }
        let file = directory.join("books.json");
        let now = stat(&file).ok();
        if now == self.seen { return; }
        self.seen = now;
        if let (Disk::Ready(disk), Loaded::Ready(mine)) = (load(&file), &self.registry) {
            let merged = merge(&disk, &self.base, mine);
            self.adopt(merged);
            self.base = disk;
        }
    }

    fn adopt(&mut self, merged: Registry) {
        if let Loaded::Ready(mine) = &self.registry {
            for path in mine.files.keys() {
                if let Some(key) = mine.key(path) && merged.key(path) != Some(key) {
                    self.held.entry(path.clone()).or_insert_with(|| key.to_owned());
                }
            }
        }
        self.registry = Loaded::Ready(merged);
    }

    /// Writes what this process changed into the file as it is now. `_lock`: held meanwhile.
    fn save(&mut self, directory: &Path, _lock: &fs::File) -> Result<(), String> {
        let Loaded::Ready(mine) = &self.registry else { return Ok(()) };
        let file = directory.join("books.json");
        let merged = match load(&file) {
            Disk::Ready(disk) => merge(&disk, &self.base, mine),
            Disk::Missing => mine.clone(),
            Disk::Damaged(bytes) => { super::quarantine(&file, &bytes, &mut |_, _| Ok(()))?; mine.clone() }
            Disk::Unavailable(error) => return Err(error),
        };
        let value = serde_json::to_value(&merged).map_err(|error| error.to_string())?;
        // On a failed folder sync the complete new file is there all the same.
        if let Some(warning) = super::bookmarks::write(&file, &value)? { eprintln!("Book identities: {warning}"); }
        self.seen = stat(&file).ok();
        self.base = merged.clone();
        self.adopt(merged);
        self.unsaved = false;
        Ok(())
    }

    /// [`State::save`] for an open that needs its new key on disk: waits, but not long.
    fn save_now(&mut self, directory: &Path) -> Result<(), String> {
        let start = Instant::now();
        loop {
            if let Some(lock) = lock(directory)? { return self.save(directory, &lock); }
            if start.elapsed() >= KEY_LIMIT { return Err("another Clio is saving them".into()); }
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

fn new_id() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let time = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos();
    format!("{time:x}-{:x}-{:x}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed))
}

/// A book is being read: the worker waits.
pub(crate) struct Opening(Books);

impl Drop for Opening {
    fn drop(&mut self) {
        self.0.0.opened.store(self.0.0.start.elapsed().as_millis() as u64, Ordering::SeqCst);
        self.0.0.opening.fetch_sub(1, Ordering::SeqCst);
        self.0.wake();
    }
}

impl Books {
    /// For the app data folder; without one every key is the path.
    pub(crate) fn new(directory: Option<PathBuf>) -> Self {
        let off = directory.is_none();
        let books = Self::with(directory.unwrap_or_default(), true);
        if off { books.state().registry = Loaded::Off; }
        books
    }

    fn with(directory: PathBuf, background: bool) -> Self {
        Books(Arc::new(Inner { directory, state: Mutex::default(), background, opening: AtomicUsize::new(0), opened: AtomicU64::new(0),
            start: Instant::now(), stopping: AtomicBool::new(false) }))
    }

    /// Without the worker, for tests.
    #[cfg(test)]
    pub(crate) fn quiet(directory: &Path) -> Self { Self::with(directory.to_owned(), false) }

    fn state(&self) -> MutexGuard<'_, State> {
        // The state is whole between any two statements that can panic.
        self.0.state.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Reads the book at canonical `path` and finds its key: `(bytes, key)`.
    pub(crate) fn read(&self, path: &str) -> Result<(Vec<u8>, String), String> {
        self.0.opening.fetch_add(1, Ordering::SeqCst);
        let _opening = Opening(self.clone());
        let before = stat(Path::new(path)).ok();
        let bytes = fs::read(path).map_err(|error| error.to_string())?;
        // Bytes read while the file changed say nothing about the file there now.
        let whole = before.as_ref().is_some_and(|before| before.size == bytes.len() as u64 && stat(Path::new(path)).is_ok_and(|after| after == *before));
        let key = self.resolve(path, before.filter(|_| whole).map(|stat| (bytes.as_slice(), stat)));
        Ok((bytes, key))
    }

    /// The key of the book at canonical `path`: the one place that says it.
    pub(crate) fn key(&self, path: &str) -> String {
        let known = {
            let mut state = self.state();
            match state.pinned.get(path).or_else(|| state.held.get(path)) {
                Some(key) => Some(key.clone()),
                None => state.registry(&self.0.directory).map_or_else(|| Some(path.to_owned()), |registry| registry.key(path).map(str::to_owned)),
            }
        };
        known.unwrap_or_else(|| {
            let key = self.resolve(path, None);
            self.wake();
            key
        })
    }

    /// Finds the book at `path` and records where it is. `bytes`: the file's
    /// contents and what `stat` said, if it was just read. Never fails: the path is the key then.
    fn resolve(&self, path: &str, bytes: Option<(&[u8], Stat)>) -> String {
        let directory = &self.0.directory;
        let Ok(now) = stat(Path::new(path)) else { return self.state().registry(directory).and_then(|registry| registry.key(path)).unwrap_or(path).to_owned() };
        {
            // An open: what another process saved counts from here.
            let mut state = self.state();
            state.refresh(directory);
            state.held.remove(path);
        }
        // Outside: asked yet; inside: the answer, if there is one.
        let mut has_data: Option<Option<bool>> = None;
        let mut print: Option<(Stat, String)> = None;
        let mut hashed = false;
        let mut known = HashMap::new();
        // A copy with other contents is not that book any more, as long as the book is still somewhere else.
        // Then its path is forgotten here, and it is looked up below like any unknown file.
        let copy = self.state().registry(directory).and_then(|registry| registry.changed_copy(path, &now));
        let mut unsure = false;
        if let Some((was, others)) = copy && others.iter().any(|other| stat(Path::new(other)).is_ok()) {
            print = contents(path, &bytes);
            hashed = true;
            match print.as_ref().filter(|print| print.0 == now) {
                Some((_, sha256)) => {
                    let mut state = self.state();
                    if let Some(registry) = state.registry(directory).filter(|registry| registry.files.get(path) == Some(&was)) {
                        if was.sha256.as_ref() == Some(sha256) { registry.files.get_mut(path).unwrap().stat = now.clone(); }
                        else { registry.files.remove(path); }
                        state.unsaved = true;
                    }
                }
                // It is changing right now: the next open looks again.
                None => unsure = true,
            }
        }
        loop {
            // Under the lock: what is known; the answer, if that is enough.
            let alike: Vec<(String, Stat, String)> = {
                let mut state = self.state();
                if let Some(key) = state.pinned.get(path) { return key.clone(); }
                let Some(registry) = state.registry(directory) else { return path.to_owned() };
                if let Some(key) = registry.key(path).map(str::to_owned) {
                    let file = registry.files.get_mut(path).unwrap();
                    // An empty one says nothing of the book: a download that has only begun, for one.
                    let changed = file.stat != now && now.size > 0 && !unsure;
                    // A copy that gets here changed is the only one left: it is the book now.
                    if changed { file.stat = now; file.sha256 = None; file.copy = false; }
                    let unknown = file.sha256.is_none();
                    state.unsaved |= changed;
                    if unknown { state.enqueue(path); }
                    return key;
                }
                // All empty files are the same: never recorded, never a match.
                if now.size == 0 { return path.to_owned(); }
                let owned = registry.owned(path);
                if has_data == Some(None) && !owned {
                    // Its data may be in the store that cannot be read: nothing is decided for good.
                    state.pinned.insert(path.to_owned(), path.to_owned());
                    return path.to_owned();
                }
                let stored = has_data == Some(Some(true));
                let alike: Vec<_> = registry.alike(path, now.size).map(|(path, file, sha256)| (path.clone(), file.stat.clone(), sha256.to_owned())).collect();
                let ready = (owned || has_data.is_some()) && (stored && !owned || alike.is_empty()
                    || hashed && alike.iter().all(|(path, _, sha256)| known.contains_key(path) || print.as_ref().is_none_or(|print| print.1 != *sha256)));
                if ready {
                    let sha256 = print.as_ref().filter(|print| print.0 == now).map(|print| print.1.clone());
                    let facts = Facts { path, size: now.size, sha256: sha256.as_deref(), stored, known: &known };
                    let decision = decide(registry, &facts);
                    return record(&mut state, directory, path, now, sha256, decision);
                }
                alike
            };
            // Without it: the stores, the hash, the files it could be. Then again, with what others recorded meanwhile.
            if has_data.is_none() {
                has_data = Some(stored(directory, path));
                continue;
            }
            if !hashed {
                hashed = true;
                print = contents(path, &bytes);
            }
            for (other, was, sha256) in alike {
                if print.as_ref().is_some_and(|print| print.1 == sha256) {
                    let there = match stat(Path::new(&other)) {
                        Ok(there) if there == was => Now::Same,
                        Err(error) if error.kind() == ErrorKind::NotFound => Now::Gone,
                        _ => Now::Other,
                    };
                    known.insert(other, there);
                }
            }
        }
    }

    // ---- the worker ------------------------------------------------------------------------

    /// Starts the worker if there is work for it and it is not running.
    fn wake(&self) {
        if !self.0.background { return; }
        {
            let mut state = self.state();
            if state.working || state.queue.is_empty() && !state.unsaved { return; }
            state.working = true;
        }
        let books = self.clone();
        // A plain thread: it ends with the app, which never waits for it.
        let started = std::thread::Builder::new().name("book-identity".into()).spawn(move || books.work());
        if let Err(error) = started {
            eprintln!("Book identity worker: {error}");
            self.state().working = false;
        }
    }

    /// Waits until no book opens; `false` when the app is closing.
    fn yield_to_opens(&self) -> bool {
        loop {
            if self.0.stopping.load(Ordering::SeqCst) { return false; }
            let since = self.0.start.elapsed().saturating_sub(Duration::from_millis(self.0.opened.load(Ordering::SeqCst)));
            if !self.0.background || self.0.opening.load(Ordering::SeqCst) == 0 && since >= QUIET { return true; }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// Saves what changed. While another process saves, no lock is held here.
    fn save(&self) -> Result<(), String> {
        let start = Instant::now();
        loop {
            {
                let mut state = self.state();
                if !state.unsaved { return Ok(()); }
                if let Some(lock) = lock(&self.0.directory)? { return state.save(&self.0.directory, &lock); }
            }
            if start.elapsed() >= SAVE_LIMIT || self.0.stopping.load(Ordering::SeqCst) { return Err("another Clio is saving them".into()); }
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// Computes the missing hashes, one file at a time, and saves.
    pub(crate) fn work(&self) {
        loop {
            if !self.yield_to_opens() { return; }
            let saved = self.save();
            // Kept in memory; the next change tries again.
            if let Err(error) = &saved { eprintln!("Book identities not saved: {error}"); }
            let next = {
                let mut state = self.state();
                match state.queue.pop_front() {
                    Some(path) => path,
                    // Changed since that save.
                    None if state.unsaved && saved.is_ok() => continue,
                    None => { state.working = false; return; }
                }
            };
            self.fill(&next);
        }
    }

    /// Records the hash of one file. A path with no record yet is one the
    /// stores have data under: it gets one, unless another book has that key.
    fn fill(&self, path: &str) {
        let wanted = |registry: &Registry| match registry.files.get(path) {
            Some(file) => registry.books.contains_key(&file.book),
            None => !registry.owned(path),
        };
        if !self.state().registry(&self.0.directory).is_some_and(|registry| wanted(registry)) { return; }
        let Some((now, sha256)) = fingerprint(Path::new(path), || self.yield_to_opens()) else { return };
        if now.size == 0 { return; }
        let mut state = self.state();
        let Some(registry) = state.registry(&self.0.directory).filter(|registry| wanted(registry)) else { return };
        if let Some(file) = registry.files.get_mut(path) {
            file.stat = now;
            file.sha256 = Some(sha256);
        } else {
            registry.add(path, path.to_owned(), now, Some(sha256));
        }
        state.unsaved = true;
    }

    /// Queues every book the stores have data for that has no hash yet: those
    /// from before books.json, and any the app closed too early for.
    fn queue_stored(&self) {
        let keys: HashSet<String> = STORES.into_iter().filter_map(|store| records(&self.0.directory, store))
            .flat_map(|records| records.into_iter().map(|(key, _)| key)).collect();
        let mut state = self.state();
        state.refresh(&self.0.directory);
        let Some(registry) = state.registry(&self.0.directory) else { return };
        let mut paths: Vec<_> = keys.into_iter().chain(registry.files.keys().cloned())
            .filter(|path| Path::new(path).is_absolute() && matches!(format(path).as_str(), "pdf" | "epub"))
            .filter(|path| registry.files.get(path).is_none_or(|file| file.sha256.is_none())).collect();
        paths.sort();
        for path in paths { state.enqueue(&path); }
    }

    /// Once per launch, a while after the start.
    pub(crate) fn fill_later(&self) {
        let books = self.clone();
        let started = std::thread::Builder::new().name("book-identity-start".into()).spawn(move || {
            std::thread::sleep(FILL_AFTER);
            if !books.yield_to_opens() { return; }
            books.queue_stored();
            books.wake();
        });
        if let Err(error) = started { eprintln!("Book identity worker: {error}"); }
    }

    pub(crate) fn shutdown(&self) { self.0.stopping.store(true, Ordering::SeqCst); }
}

impl Registry {
    /// A new book with `key`, at `path`. Returns its id.
    fn add(&mut self, path: &str, key: String, stat: Stat, sha256: Option<String>) -> String {
        let id = new_id();
        self.books.insert(id.clone(), Book { key, other: Map::new() });
        self.place(path, &id, stat, sha256);
        id
    }

    fn place(&mut self, path: &str, book: &str, stat: Stat, sha256: Option<String>) {
        self.files.insert(path.to_owned(), File { book: book.to_owned(), stat, sha256, copy: false, unsure: false, other: Map::new() });
    }

    /// Never where the book's key is from: that is the original, also when it was away for a while.
    /// And never while a file of the book is `unsure`: this one could be the original.
    fn mark_copy(&mut self, path: &str, copy: bool) {
        let original = self.key(path) == Some(path);
        let Some(book) = self.files.get(path).map(|file| file.book.clone()) else { return };
        let unsure = self.files.values().any(|file| file.book == book && file.unsure);
        self.files.get_mut(path).unwrap().copy = copy && !original && !unsure;
    }
}

/// Carries out a decision for a path that is not known yet, and says its key.
fn record(state: &mut State, directory: &Path, path: &str, stat: Stat, sha256: Option<String>, decision: Decision) -> String {
    let hashed = sha256.is_some();
    let Some(registry) = state.registry(directory) else { return path.to_owned() };
    match decision {
        Decision::Known(_) => {}
        Decision::Moved { book, gone } => {
            // All are forgotten before their marks are looked at. A copy that moved is still one.
            let gone: Vec<File> = gone.iter().filter_map(|old| registry.files.remove(old)).collect();
            let copy = gone.iter().all(|file| file.copy);
            registry.place(path, &book, stat, sha256);
            registry.files.get_mut(path).unwrap().unsure = gone.iter().any(|file| file.unsure) || gone.len() > 1 && !copy;
            registry.mark_copy(path, copy);
        }
        Decision::Copy(book) => { registry.place(path, &book, stat, sha256); registry.mark_copy(path, true); }
        Decision::New { path_key: true } => { registry.add(path, path.to_owned(), stat, sha256); }
        Decision::New { path_key: false } => {
            let id = registry.add(path, String::new(), stat, sha256);
            registry.books.get_mut(&id).unwrap().key = format!("book:{id}");
            // Data under this key could not be found again without its record: on disk first.
            if let Err(error) = state.save_now(directory) {
                eprintln!("Book identities not saved: {error}");
                if let Some(registry) = state.registry(directory) {
                    registry.files.remove(path);
                    registry.books.remove(&id);
                }
                state.pinned.insert(path.to_owned(), path.to_owned());
                return path.to_owned();
            }
            // If another process recorded the path meanwhile, that record counts: this is still the open.
            state.held.remove(path);
        }
    }
    let key = state.registry(directory).and_then(|registry| registry.key(path)).unwrap_or(path).to_owned();
    state.unsaved = true;
    if !hashed { state.enqueue(path); }
    key
}

#[cfg(test)]
mod tests;
