use super::*;
use crate::tests::TestDirectory;
use serde_json::json;

// ---- the rules, without files --------------------------------------------------------------

const A: &str = "aaaa";
const B: &str = "bbbb";

/// Books by id and key, and files as (path, book, size, hash).
fn registry(books: &[(&str, &str)], files: &[(&str, &str, u64, Option<&str>)]) -> Registry {
    let mut registry = Registry::default();
    for (id, key) in books { registry.books.insert((*id).into(), Book { key: (*key).into(), other: Map::new() }); }
    for (path, book, size, sha256) in files {
        registry.place(path, book, Stat { size: *size, mtime: "1".into() }, sha256.map(str::to_owned));
    }
    registry
}

fn choose(registry: &Registry, path: &str, sha256: &str, stored: bool, known: &[(&str, Now)]) -> Decision {
    let known = known.iter().map(|(path, now)| ((*path).to_owned(), *now)).collect();
    decide(registry, &Facts { path, size: 9, sha256: Some(sha256), stored, known: &known })
}

fn moved(book: &str, gone: &[&str]) -> Decision {
    Decision::Moved { book: book.into(), gone: gone.iter().map(|path| (*path).to_owned()).collect() }
}

#[test]
fn a_known_path_is_its_book_whatever_is_in_it() {
    let registry = registry(&[("1", "/a.pdf"), ("2", "/b.pdf")], &[("/a.pdf", "1", 9, Some(A)), ("/b.pdf", "2", 9, Some(B))]);
    assert_eq!(choose(&registry, "/a.pdf", B, true, &[("/b.pdf", Now::Gone)]), Decision::Known("1".into()));
}

#[test]
fn data_under_the_path_stays_that_books_even_when_another_file_has_the_same_contents() {
    let registry = registry(&[("1", "/a.pdf")], &[("/a.pdf", "1", 9, Some(A))]);
    for now in [Now::Gone, Now::Same] { assert_eq!(choose(&registry, "/old.pdf", A, true, &[("/a.pdf", now)]), Decision::New { path_key: true }); }
}

#[test]
fn the_same_contents_are_the_moved_book_or_a_copy() {
    let one = registry(&[("1", "/a.pdf")], &[("/a.pdf", "1", 9, Some(A))]);
    assert_eq!(choose(&one, "/n.pdf", A, false, &[("/a.pdf", Now::Gone)]), moved("1", &["/a.pdf"]));
    assert_eq!(choose(&one, "/n.pdf", A, false, &[("/a.pdf", Now::Same)]), Decision::Copy("1".into()));
    // Changed, no permission, unreadable, or not looked at: not that book.
    assert_eq!(choose(&one, "/n.pdf", A, false, &[("/a.pdf", Now::Other)]), Decision::New { path_key: true });
    assert_eq!(choose(&one, "/n.pdf", A, false, &[]), Decision::New { path_key: true });
    // Other contents of the same size, and another format with the same bytes.
    assert_eq!(choose(&one, "/n.pdf", B, false, &[("/a.pdf", Now::Gone)]), Decision::New { path_key: true });
    assert_eq!(choose(&one, "/n.epub", A, false, &[("/a.pdf", Now::Gone)]), Decision::New { path_key: true });
    assert_eq!(choose(&one, "/n.PDF", A, false, &[("/a.pdf", Now::Gone)]), moved("1", &["/a.pdf"]));
}

#[test]
fn moved_is_preferred_and_several_books_are_no_match() {
    let two = registry(&[("1", "/a.pdf"), ("2", "/b.pdf")], &[("/a.pdf", "1", 9, Some(A)), ("/b.pdf", "2", 9, Some(A))]);
    let with = |a, b| choose(&two, "/n.pdf", A, false, &[("/a.pdf", a), ("/b.pdf", b)]);
    assert_eq!(with(Now::Gone, Now::Same), moved("1", &["/a.pdf"]));
    assert_eq!(with(Now::Other, Now::Gone), moved("2", &["/b.pdf"]));
    assert_eq!(with(Now::Gone, Now::Gone), Decision::New { path_key: true });
    assert_eq!(with(Now::Same, Now::Same), Decision::New { path_key: true });
    // Two places of one book are one book.
    let copies = registry(&[("1", "/a.pdf")], &[("/a.pdf", "1", 9, Some(A)), ("/b.pdf", "1", 9, Some(A))]);
    assert_eq!(choose(&copies, "/n.pdf", A, false, &[("/a.pdf", Now::Gone), ("/b.pdf", Now::Gone)]), moved("1", &["/a.pdf", "/b.pdf"]));
    assert_eq!(choose(&copies, "/n.pdf", A, false, &[("/a.pdf", Now::Gone), ("/b.pdf", Now::Same)]), moved("1", &["/a.pdf"]));
}

#[test]
fn a_path_that_is_another_books_key_gets_a_key_of_its_own() {
    let away = registry(&[("1", "/a.pdf")], &[("/n.pdf", "1", 9, Some(A))]);
    for stored in [true, false] { assert_eq!(choose(&away, "/a.pdf", B, stored, &[]), Decision::New { path_key: false }); }
    // Moved back.
    assert_eq!(choose(&away, "/a.pdf", A, true, &[("/n.pdf", Now::Gone)]), moved("1", &["/n.pdf"]));
}

// ---- with real files -----------------------------------------------------------------------

/// A data folder and a library, on disk.
struct World { root: TestDirectory, data: PathBuf, library: PathBuf }

impl World {
    fn new() -> Self {
        let root = TestDirectory::new();
        let top = fs::canonicalize(&root.0).unwrap();
        let (data, library) = (top.join("data"), top.join("library"));
        fs::create_dir(&data).unwrap();
        fs::create_dir(&library).unwrap();
        World { root, data, library }
    }

    fn file(&self, name: &str, contents: &str) -> String {
        let path = self.library.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, contents).unwrap();
        text(&path)
    }

    fn at(&self, name: &str) -> String { text(&self.library.join(name)) }

    fn rename(&self, from: &str, to: &str) { fs::rename(self.library.join(from), self.library.join(to)).unwrap(); }

    /// The app as after a start.
    fn start(&self) -> Books { Books::quiet(&self.data) }

    fn registry(&self) -> Value { serde_json::from_slice(&fs::read(self.data.join("books.json")).unwrap()).unwrap() }

    fn stores(&self) -> Vec<Option<Vec<u8>>> { STORES.iter().map(|(name, _)| fs::read(self.data.join(name)).ok()).collect() }

    fn store_position(&self, key: &str, page: u32) {
        crate::write_position(&self.data.join("reading-positions.json"), key.into(), crate::StoredPosition::Pdf(crate::ReadingPosition { page, offset: 0.0 })).unwrap();
    }
}

fn text(path: &Path) -> String { path.to_str().unwrap().to_owned() }

/// Opens the book and lets the worker finish.
fn open(books: &Books, path: &str) -> String {
    let key = books.read(path).unwrap().1;
    assert_eq!(books.key(path), key, "one key for every store");
    books.work();
    key
}

/// All four stores' records for one book.
struct Data<'a> { data: &'a Path, epub: bool }

impl Data<'_> {
    fn place(&self) -> crate::StoredPosition {
        if self.epub { crate::StoredPosition::Epub(crate::EpubReadingPosition { cfi: "epubcfi(/6/2!/4/2/1:7)".into(), cfi_model: None }) }
        else { crate::StoredPosition::Pdf(crate::ReadingPosition { page: 7, offset: 0.5 }) }
    }

    fn marks(&self, key: &str, action: &str) -> Value {
        let location = if self.epub { crate::bookmarks::Location::Epub("epubcfi(/6/4!/4/2/1:0)".into()) } else { crate::bookmarks::Location::Pdf { page: 3, offset: 0.25 } };
        crate::bookmarks::transaction_location(&Default::default(), &self.data.join("bookmarks.json"), key, "s", action, Some(location), Some("Here".into()), vec![]).unwrap()["records"].clone()
    }

    fn highlights(&self, key: &str, action: &str) -> Value {
        let digest = "0".repeat(64);
        let (format, anchor) = if self.epub {
            ("epub", json!({"model":"epub-cfi-range-v1","cfiModel":"foliate-html-v1","cfi":"epubcfi(/6/4!/4/2,/1:0,/1:4)","exact":"word","digest":digest}))
        } else {
            ("pdf", json!({"model":"pdf-text-offset-v1","segments":[{"page":2,"start":0,"end":4,"exact":"word","prefix":"","suffix":"","digest":digest}]}))
        };
        crate::highlights::transaction(&Default::default(), &self.data.join("highlights.json"), key, "s", format, action, Some(json!({"excerpt":"word","anchor":anchor})), &[]).unwrap()["records"].clone()
    }

    fn view(&self) -> crate::reading_views::ReadingView {
        serde_json::from_value(if self.epub { json!({"kind":"epub","flow":"continuous"}) }
            else { json!({"kind":"pdf","zoom":{"mode":"fit-width"},"viewMode":"spread","continuous":true}) }).unwrap()
    }

    fn save(&self, key: &str) {
        crate::write_position(&self.data.join("reading-positions.json"), key.into(), self.place()).unwrap();
        crate::reading_views::write(&self.data.join("reading-views.json"), key.into(), &self.view()).unwrap();
        self.marks(key, "add");
        self.highlights(key, "add");
    }

    fn check(&self, key: &str) {
        let position = crate::read_positions(&self.data.join("reading-positions.json")).unwrap().remove(key).expect("a position");
        assert_eq!(serde_json::to_value(position).unwrap(), serde_json::to_value(self.place()).unwrap());
        assert_eq!(crate::reading_views::load(&self.data.join("reading-views.json"), key, &Mutex::new(())), Some(self.view()));
        assert_eq!(self.marks(key, "list").as_array().unwrap().len(), 1);
        assert_eq!(self.highlights(key, "list").as_array().unwrap().len(), 1);
    }
}

#[test]
fn everything_is_there_after_a_rename_a_folder_move_and_a_move_back() {
    for name in ["book.pdf", "book.epub"] {
        let world = World::new();
        let data = Data { data: &world.data, epub: name.ends_with("epub") };
        let path = world.file(&format!("old/{name}"), "the book");
        let key = open(&world.start(), &path);
        assert_eq!(key, path, "a new book's key is its path");
        data.save(&key);
        let before = world.stores();

        world.rename("old", "new");
        assert_eq!(open(&world.start(), &world.at(&format!("new/{name}"))), key, "its folder was renamed");
        world.rename(&format!("new/{name}"), &format!("new/other-{name}"));
        // In the same run too.
        let books = world.start();
        assert_eq!(open(&books, &world.at(&format!("new/other-{name}"))), key, "it was renamed");
        data.check(&key);
        world.rename("new", "old");
        world.rename(&format!("old/other-{name}"), &format!("old/{name}"));
        assert_eq!(open(&books, &path), key, "it was moved back");
        assert_eq!(open(&world.start(), &path), key);
        data.check(&key);
        assert_eq!(world.stores(), before, "the stores are never changed");
        // One book, in one place.
        let registry = world.registry();
        assert_eq!(registry["books"].as_object().unwrap().len(), 1);
        assert_eq!(registry["files"].as_object().unwrap().keys().collect::<Vec<_>>(), [&path]);
        assert_eq!(registry["version"], 1);
        assert_eq!(registry["files"][&path]["sha256"], hex(Sha256::digest("the book")));
        assert!(registry["files"][&path]["mtime"].is_string());
    }
}

#[test]
fn copies_share_their_data_unless_both_already_had_their_own() {
    let world = World::new();
    let first = world.file("a.pdf", "the book");
    let books = world.start();
    let key = open(&books, &first);
    let second = world.file("b.pdf", "the book");
    assert_eq!(open(&books, &second), key);
    // The original goes: the copy still has everything, and so has a copy of the copy.
    fs::remove_file(&first).unwrap();
    let books = world.start();
    assert_eq!(open(&books, &second), key);
    assert_eq!(open(&books, &world.file("c.pdf", "the book")), key);

    // Both had data before books.json: each keeps its own, in either order.
    let world = World::new();
    let paths = [world.file("a.pdf", "the book"), world.file("b.pdf", "the book")];
    for (page, path) in [(1, &paths[0]), (2, &paths[1])] { world.store_position(path, page); }
    let books = world.start();
    for path in [&paths[1], &paths[0], &paths[1]] { assert_eq!(open(&books, path), *path); }
}

#[test]
fn a_copy_that_is_replaced_is_a_book_of_its_own_and_the_original_keeps_everything() {
    for name in ["pdf", "epub"] {
        let world = World::new();
        let data = Data { data: &world.data, epub: name == "epub" };
        let (first, second) = (world.file(&format!("a.{name}"), "the book"), world.at(&format!("b.{name}")));
        let books = world.start();
        let key = open(&books, &first);
        data.save(&key);
        let before = world.stores();
        world.file(&format!("b.{name}"), "the book");
        assert_eq!(open(&books, &second), key);
        // Only its time changes: still that book.
        std::thread::sleep(Duration::from_millis(5));
        world.file(&format!("b.{name}"), "the book");
        assert_eq!(open(&world.start(), &second), key);
        assert_eq!(world.registry()["files"][&second]["copy"], true);
        // The same size, so only the contents tell.
        world.file(&format!("b.{name}"), "THE BOOK");
        for books in [books, world.start()] {
            assert_eq!(open(&books, &second), second, "a new book");
            assert_eq!(open(&books, &first), key);
        }
        assert_eq!(world.stores(), before, "nothing is deleted or copied");
        data.check(&key);
        assert!(world.registry()["files"][&second].get("copy").is_none());
        // From here it is a book like any other: edited, it keeps its data. So does the original.
        for path in [&second, &first] {
            fs::write(path, "edited").unwrap();
            assert_eq!(open(&world.start(), path), *path);
        }
    }
}

#[test]
fn a_changed_copy_keeps_the_data_while_the_original_is_nowhere() {
    let world = World::new();
    let first = world.file("a.pdf", "the book");
    let key = open(&world.start(), &first);
    let second = world.file("b.pdf", "the book");
    assert_eq!(open(&world.start(), &second), key);
    world.rename("a.pdf", "away.pdf");
    world.file("b.pdf", "the book, edited");
    assert_eq!(open(&world.start(), &second), key, "or nothing would show it");
    world.rename("away.pdf", "a.pdf");
    world.file("b.pdf", "the book, edited again");
    assert_eq!(open(&world.start(), &second), key, "it is not a copy any more");
}

#[test]
fn a_moved_copy_is_still_a_copy_and_a_moved_original_is_not() {
    let world = World::new();
    let key = open(&world.start(), &world.file("a.pdf", "the book"));
    assert_eq!(open(&world.start(), &world.file("b.pdf", "the book")), key);
    world.rename("b.pdf", "c.pdf");
    assert_eq!(open(&world.start(), &world.at("c.pdf")), key);
    world.rename("a.pdf", "d.pdf");
    assert_eq!(open(&world.start(), &world.at("d.pdf")), key);
    world.file("d.pdf", "the book, edited");
    assert_eq!(open(&world.start(), &world.at("d.pdf")), key);
    let copy = world.file("c.pdf", "another");
    assert_eq!(open(&world.start(), &copy), copy);
    assert_eq!(open(&world.start(), &world.at("d.pdf")), key);
}

#[test]
fn every_place_a_book_moved_from_is_forgotten() {
    let world = World::new();
    for name in ["L/a.pdf", "L/b.pdf"] { world.file(name, "the book"); }
    let books = world.start();
    let key = open(&books, &world.at("L/a.pdf"));
    assert_eq!(open(&books, &world.at("L/b.pdf")), key);
    // As recorded before copies were marked.
    let file = world.data.join("books.json");
    let mut old = world.registry();
    old["files"][world.at("L/b.pdf")].as_object_mut().unwrap().remove("copy").unwrap();
    fs::write(&file, old.to_string()).unwrap();
    world.rename("L", "M");
    assert_eq!(open(&world.start(), &world.at("M/a.pdf")), key);
    assert_eq!(world.registry()["files"].as_object().unwrap().keys().collect::<Vec<_>>(), [&world.at("M/a.pdf")]);
    let other = world.file("L/b.pdf", "a different book");
    assert_eq!(open(&world.start(), &other), other, "not the first book's data");
}

#[test]
fn an_original_that_moved_together_with_its_copy_keeps_its_data_when_edited() {
    // The folder is renamed, or both files are; either one is opened first.
    for (names, moves) in [(["M/a.pdf", "M/b.pdf"], &[("L", "M")][..]), (["L/c.pdf", "L/d.pdf"], &[("L/a.pdf", "L/c.pdf"), ("L/b.pdf", "L/d.pdf")])] {
        for first in [0, 1] {
            let world = World::new();
            let key = open(&world.start(), &world.file("L/a.pdf", "the book"));
            assert_eq!(open(&world.start(), &world.file("L/b.pdf", "the book")), key);
            for (from, to) in moves { world.rename(from, to); }
            let paths = names.map(|name| world.at(name));
            assert_eq!(open(&world.start(), &paths[first]), key);
            assert_eq!(open(&world.start(), &paths[1 - first]), key);
            // Nor is a later copy or a later move sure of it.
            assert_eq!(open(&world.start(), &world.file("later.pdf", "the book")), key);
            world.rename(names[first], "again.pdf");
            assert_eq!(open(&world.start(), &world.at("again.pdf")), key);
            assert!(world.registry()["files"].as_object().unwrap().values().all(|file| file.get("copy").is_none()));
            let original = if first == 0 { world.at("again.pdf") } else { paths[0].clone() };
            fs::write(&original, "the book, edited").unwrap();
            assert_eq!(open(&world.start(), &original), key, "{names:?}, {first} first");
        }
    }
}

#[test]
fn an_original_that_comes_back_is_not_a_copy() {
    let world = World::new();
    let first = world.file("drive/a.pdf", "the book");
    let key = open(&world.start(), &first);
    world.rename("drive", "unplugged");
    let copy = world.file("b.pdf", "the book");
    assert_eq!(open(&world.start(), &copy), key);
    world.rename("unplugged", "drive");
    assert_eq!(open(&world.start(), &first), key);
    // Which one is the copy cannot be told: both keep the data, as any edited book.
    world.file("drive/a.pdf", "the book, edited");
    world.file("b.pdf", "edited too");
    for path in [&first, &copy] { assert_eq!(open(&world.start(), path), key); }
}

#[test]
fn a_replaced_copy_can_be_a_copy_of_another_book() {
    let world = World::new();
    let books = world.start();
    let key = open(&books, &world.file("a.pdf", "the book"));
    let other = open(&books, &world.file("x.pdf", "another"));
    let copy = world.file("b.pdf", "the book");
    assert_eq!(open(&books, &copy), key);
    world.file("b.pdf", "another");
    assert_eq!(open(&books, &copy), other);
    // Empty while it is written: not yet anything else.
    world.file("b.pdf", "");
    assert_eq!(open(&books, &copy), other);
    world.file("b.pdf", "a third");
    assert_eq!(open(&books, &copy), copy);
}

#[test]
fn an_edited_file_keeps_its_data_and_one_edited_and_moved_does_not_match() {
    let world = World::new();
    let path = world.file("a.pdf", "first");
    let key = open(&world.start(), &path);
    world.file("a.pdf", "second, longer");
    assert_eq!(open(&world.start(), &path), key);
    assert_eq!(world.registry()["files"][&path]["sha256"], hex(Sha256::digest("second, longer")), "its new contents are known");
    world.rename("a.pdf", "b.pdf");
    assert_eq!(open(&world.start(), &world.at("b.pdf")), key, "moved later, with the new contents");
    world.file("b.pdf", "third, edited");
    world.rename("b.pdf", "c.pdf");
    assert_eq!(open(&world.start(), &world.at("c.pdf")), world.at("c.pdf"), "edited and moved before it was opened");
}

#[test]
fn another_book_at_the_old_name_has_its_own_data() {
    // The moved book was opened first: the other one gets a key of its own.
    let world = World::new();
    let old = world.file("a.pdf", "the book");
    let key = open(&world.start(), &old);
    world.store_position(&key, 7);
    world.rename("a.pdf", "b.pdf");
    assert_eq!(open(&world.start(), &world.at("b.pdf")), key);
    world.file("a.pdf", "another");
    let other = open(&world.start(), &old);
    assert!(other.starts_with("book:") && other != key, "{other}");
    assert_eq!(open(&world.start(), &old), other, "the same after a start");
    assert_eq!(open(&world.start(), &world.at("b.pdf")), key);
    // And it can move too.
    world.rename("a.pdf", "d.pdf");
    assert_eq!(open(&world.start(), &world.at("d.pdf")), other);

    // The other book was opened first: as before, it has what the path had.
    let world = World::new();
    let old = world.file("a.pdf", "the book");
    let key = open(&world.start(), &old);
    world.rename("a.pdf", "b.pdf");
    world.file("a.pdf", "another");
    assert_eq!(open(&world.start(), &old), key);
    assert_eq!(open(&world.start(), &world.at("b.pdf")), world.at("b.pdf"));
}

#[test]
fn a_drive_that_was_away_and_comes_back_shares_the_data() {
    let world = World::new();
    let first = world.file("drive/a.epub", "the book");
    let key = open(&world.start(), &first);
    let copy = world.file("copy.epub", "the book");
    world.rename("drive", "unplugged");
    assert_eq!(open(&world.start(), &copy), key);
    world.rename("unplugged", "drive");
    let books = world.start();
    assert_eq!(open(&books, &first), key);
    assert_eq!(open(&books, &copy), key);
}

#[cfg(unix)]
#[test]
fn a_link_to_a_book_whose_target_moved_and_a_folder_with_no_permission() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let world = World::new();
    world.file("shelf/a.pdf", "the book");
    let link = world.library.join("link.pdf");
    symlink(world.library.join("shelf/a.pdf"), &link).unwrap();
    let canonical = |path: &Path| crate::canonicalize_pdf_path_sync(text(path)).unwrap();
    let key = open(&world.start(), &canonical(&link));
    world.rename("shelf", "moved");
    fs::remove_file(&link).unwrap();
    symlink(world.library.join("moved/a.pdf"), &link).unwrap();
    assert_eq!(open(&world.start(), &canonical(&link)), key);

    // Its old folder cannot be looked into: not known to be gone, so no match. (Root sees everything: a copy then.)
    let locked = world.library.join("moved");
    let copy = world.file("copy.pdf", "the book");
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
    let root = fs::metadata(locked.join("a.pdf")).is_ok();
    let found = world.start().read(&copy).unwrap().1;
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(found, if root { key } else { copy });
}

#[test]
fn threads_that_open_one_new_path_at_once_get_one_book() {
    for matching in [false, true] {
        let world = World::new();
        let old = world.file("a.pdf", "the book");
        let books = world.start();
        if matching {
            open(&books, &old);
            world.rename("a.pdf", "b.pdf");
        }
        let path = if matching { world.at("b.pdf") } else { old.clone() };
        let barrier = std::sync::Barrier::new(16);
        let keys: HashSet<String> = std::thread::scope(|scope| {
            let threads: Vec<_> = (0..16).map(|index| {
                let (books, path, barrier) = (&books, &path, &barrier);
                scope.spawn(move || {
                    barrier.wait();
                    if index % 2 == 0 { books.key(path) } else { books.read(path).unwrap().1 }
                })
            }).collect();
            threads.into_iter().map(|thread| thread.join().unwrap()).collect()
        });
        assert_eq!(keys, HashSet::from([old]));
        books.work();
        assert_eq!(world.registry()["books"].as_object().unwrap().len(), 1);
    }
}

#[test]
fn two_copies_that_appear_at_once_are_one_book() {
    let world = World::new();
    let key = open(&world.start(), &world.file("a.pdf", "the book"));
    world.rename("a.pdf", "b.pdf");
    let paths = [world.at("b.pdf"), world.file("c.pdf", "the book")];
    let books = world.start();
    let barrier = std::sync::Barrier::new(2);
    std::thread::scope(|scope| for path in &paths {
        let (books, key, barrier) = (&books, &key, &barrier);
        scope.spawn(move || { barrier.wait(); assert_eq!(books.read(path).unwrap().1, *key); });
    });
}

#[test]
fn books_from_before_this_file_are_fingerprinted_and_then_found() {
    let world = World::new();
    let (pdf, epub, gone) = (world.file("a.pdf", "a pdf"), world.file("b.epub", "an epub"), world.at("gone.pdf"));
    for (page, key) in [(1, &pdf), (3, &gone)] { world.store_position(key, page); }
    Data { data: &world.data, epub: true }.save(&epub);
    crate::reading_views::write(&world.data.join("reading-views.json"), "book:x".into(), &Data { data: &world.data, epub: true }.view()).unwrap();
    fs::create_dir(world.library.join("folder.pdf")).unwrap();
    world.store_position(&world.at("folder.pdf"), 1);
    let before = world.stores();
    let books = world.start();
    books.queue_stored();
    books.work();
    assert_eq!(world.stores(), before);
    let registry = world.registry();
    assert_eq!(registry["files"].as_object().unwrap().keys().collect::<Vec<_>>(), [&pdf, &epub], "only files that are there");
    world.rename("a.pdf", "c.pdf");
    world.rename("b.epub", "d.epub");
    let books = world.start();
    assert_eq!(open(&books, &world.at("c.pdf")), pdf);
    assert_eq!(open(&books, &world.at("d.epub")), epub);
    // A second pass finds nothing to do.
    let before = fs::read(world.data.join("books.json")).unwrap();
    let books = world.start();
    books.queue_stored();
    books.work();
    assert_eq!(fs::read(world.data.join("books.json")).unwrap(), before);
}

#[test]
fn the_pass_leaves_a_path_that_is_a_moved_books_key_alone() {
    let world = World::new();
    let old = world.file("a.pdf", "the book");
    world.store_position(&open(&world.start(), &old), 1);
    world.rename("a.pdf", "b.pdf");
    let books = world.start();
    open(&books, &world.at("b.pdf"));
    world.file("a.pdf", "another");
    books.queue_stored();
    books.work();
    assert!(world.registry()["files"].get(&old).is_none());
    assert!(open(&books, &old).starts_with("book:"));
}

#[test]
fn a_file_that_changes_while_it_is_hashed_is_not_recorded() {
    let world = World::new();
    let path = world.file("a.pdf", "first");
    let mut steps = 0;
    assert!(fingerprint(Path::new(&path), || {
        steps += 1;
        if steps == 2 { fs::write(&path, "first and more").unwrap(); }
        true
    }).is_none());
    assert_eq!(fingerprint(Path::new(&path), || true).unwrap().1, hex(Sha256::digest("first and more")));
    assert!(fingerprint(Path::new(&path), || false).is_none(), "the app is closing");
    // Closing stops the worker, and nothing is written.
    let books = world.start();
    books.read(&path).unwrap();
    books.shutdown();
    books.work();
    assert!(!world.data.join("books.json").exists());
}

#[test]
fn a_store_that_cannot_be_read_separates_a_moved_book_only_for_that_run() {
    let world = World::new();
    let key = open(&world.start(), &world.file("a.pdf", "the book"));
    world.rename("a.pdf", "b.pdf");
    let before = world.registry();
    let highlights = world.data.join("highlights.json");
    fs::write(&highlights, "{broken").unwrap();
    let books = world.start();
    assert_eq!(open(&books, &world.at("b.pdf")), world.at("b.pdf"), "its data may be in there");
    assert_eq!(fs::read(&highlights).unwrap(), b"{broken");
    assert_eq!(world.registry(), before, "nothing is recorded");
    fs::remove_file(&highlights).unwrap();
    assert_eq!(open(&books, &world.at("b.pdf")), world.at("b.pdf"), "one key for one run");
    assert_eq!(open(&world.start(), &world.at("b.pdf")), key);
    // A store that is read and has data under the path is enough.
    let world = World::new();
    let path = world.file("a.pdf", "the book");
    world.store_position(&path, 1);
    fs::write(world.data.join("highlights.json"), "{broken").unwrap();
    assert_eq!(open(&world.start(), &path), path);
    assert!(world.registry()["files"].get(&path).is_some());
}

#[test]
fn empty_files_are_never_one_book() {
    let world = World::new();
    let paths = [world.file("e.pdf", ""), world.file("f.pdf", "")];
    let books = world.start();
    for path in &paths { assert_eq!(open(&books, path), *path); }
    assert!(!world.data.join("books.json").exists(), "nothing is recorded");
    // The downloads finish.
    for (name, contents) in [("e.pdf", "one book"), ("f.pdf", "two book")] { world.file(name, contents); }
    for books in [books, world.start()] { for path in &paths { assert_eq!(open(&books, path), *path); } }
    // A known book that is empty for a while stays what it was, and is not known by that.
    let before = world.registry();
    world.file("e.pdf", "");
    let books = world.start();
    assert_eq!(open(&books, &paths[0]), paths[0]);
    books.queue_stored();
    books.work();
    assert_eq!(world.registry(), before);
    // One that a store has data for is not recorded by the pass either.
    let new = world.file("g.pdf", "");
    world.store_position(&new, 1);
    books.queue_stored();
    books.work();
    assert_eq!(world.registry(), before);
}

// ---- two running Clios on one data folder ----------------------------------------------------

#[test]
fn a_save_keeps_what_another_process_recorded() {
    let world = World::new();
    let old = world.file("a.pdf", "the book");
    let key = open(&world.start(), &old);
    world.store_position(&key, 7);
    let second = world.start();
    assert_eq!(second.key(&old), key);
    let first = world.start();
    world.rename("a.pdf", "b.pdf");
    let moved = world.at("b.pdf");
    assert_eq!(open(&first, &moved), key);
    world.file("a.pdf", "another");
    let other = open(&first, &old);
    assert!(other.starts_with("book:"));
    world.store_position(&other, 3);

    // It has the old file open: that one is still the first book here, also after a save.
    let new = world.file("new.pdf", "new");
    assert_eq!(open(&second, &new), new);
    assert_eq!(second.key(&old), key);
    // Opened again, it is what is there now.
    assert_eq!(open(&second, &old), other);
    let third = world.start();
    for (path, key) in [(&old, &other), (&moved, &key), (&new, &new)] { assert_eq!(open(&third, path), *key); }
    assert_eq!(open(&first, &new), new);
    assert_eq!(world.registry()["books"].as_object().unwrap().len(), 3);
}

#[test]
fn an_open_sees_what_another_process_saved() {
    let world = World::new();
    let old = world.file("a.pdf", "the book");
    let (first, second) = (world.start(), world.start());
    assert_eq!(second.key(&world.file("x.pdf", "x")), world.at("x.pdf"));
    let key = open(&first, &old);
    world.rename("a.pdf", "b.pdf");
    assert_eq!(open(&second, &world.at("b.pdf")), key, "its hash is known only from the other");
    // Both ways: the first one knew the old place.
    world.file("a.pdf", "another");
    assert!(open(&first, &old).starts_with("book:"));
}

#[test]
fn two_processes_that_record_new_keys_at_once_both_keep_them() {
    for _ in 0..10 {
        let world = World::new();
        let names = ["a.pdf", "b.pdf"];
        let books = world.start();
        for name in names {
            open(&books, &world.file(name, name));
            world.rename(name, &format!("moved-{name}"));
            open(&books, &world.at(&format!("moved-{name}")));
            world.file(name, &format!("another {name}"));
        }
        let barrier = std::sync::Barrier::new(2);
        let keys: Vec<String> = std::thread::scope(|scope| {
            let threads = names.map(|name| {
                let (books, path, barrier) = (world.start(), world.at(name), &barrier);
                books.key(&world.at("moved-a.pdf"));
                scope.spawn(move || { barrier.wait(); open(&books, &path) })
            });
            threads.into_iter().map(|thread| thread.join().unwrap()).collect()
        });
        assert!(keys.iter().all(|key| key.starts_with("book:")) && keys[0] != keys[1], "{keys:?}");
        let books = world.start();
        for (name, key) in names.iter().zip(&keys) { assert_eq!(open(&books, &world.at(name)), *key); }
    }
}

#[test]
fn merging_applies_only_this_processes_changes() {
    let base = registry(&[("1", "/a.pdf"), ("2", "/b.pdf")], &[("/a.pdf", "1", 9, Some(A)), ("/b.pdf", "2", 9, Some(B))]);
    // The other moved 1 and gave its old place to a new book, and has a book at /c.pdf.
    let disk = registry(&[("1", "/a.pdf"), ("2", "/b.pdf"), ("3", "book:3"), ("4", "/c.pdf")],
        &[("/n.pdf", "1", 9, Some(A)), ("/a.pdf", "3", 5, None), ("/b.pdf", "2", 9, Some(B)), ("/c.pdf", "4", 7, None)]);
    assert_eq!(merge(&disk, &base, &base), disk);
    // This one looked at /a.pdf again, moved 2, and has /c.pdf and /d.pdf as new books.
    let mine = registry(&[("1", "/a.pdf"), ("2", "/b.pdf"), ("5", "/c.pdf"), ("6", "/d.pdf")],
        &[("/a.pdf", "1", 8, None), ("/m.pdf", "2", 9, Some(B)), ("/c.pdf", "5", 7, None), ("/copy.pdf", "5", 7, None), ("/d.pdf", "6", 7, None)]);
    let merged = merge(&disk, &base, &mine);
    assert_eq!(merged, registry(&[("1", "/a.pdf"), ("2", "/b.pdf"), ("3", "book:3"), ("4", "/c.pdf"), ("6", "/d.pdf")],
        &[("/n.pdf", "1", 9, Some(A)), ("/a.pdf", "3", 5, None), ("/m.pdf", "2", 9, Some(B)), ("/c.pdf", "4", 7, None), ("/d.pdf", "6", 7, None)]));
}

#[test]
fn a_save_waits_for_the_lock_only_so_long() {
    let world = World::new();
    let old = world.file("a.pdf", "the book");
    let books = world.start();
    let key = open(&books, &old);
    world.rename("a.pdf", "b.pdf");
    assert_eq!(open(&books, &world.at("b.pdf")), key);
    world.file("a.pdf", "another");
    let lock = lock(&world.data).unwrap().unwrap();
    assert!(super::lock(&world.data).unwrap().is_none());
    // A new key that cannot be on disk is not used; other opens do not wait at all.
    assert_eq!(books.read(&old).unwrap().1, old);
    let start = Instant::now();
    assert_eq!(books.read(&world.file("c.pdf", "third")).unwrap().1, world.at("c.pdf"));
    assert!(start.elapsed() < KEY_LIMIT);
    std::thread::scope(|scope| {
        let worker = scope.spawn(|| books.work());
        std::thread::sleep(Duration::from_millis(100));
        // Nor while the worker waits.
        let start = Instant::now();
        assert_eq!(books.key(&world.at("c.pdf")), world.at("c.pdf"));
        assert!(start.elapsed() < KEY_LIMIT);
        drop(lock);
        worker.join().unwrap();
    });
    assert!(world.registry()["files"].get(world.at("c.pdf")).is_some());
}

#[test]
fn a_file_damaged_or_replaced_during_a_run_is_kept_aside_or_left_alone() {
    let world = World::new();
    let books = world.start();
    let path = world.file("a.pdf", "the book");
    open(&books, &path);
    fs::write(world.data.join("books.json"), "{broken").unwrap();
    open(&books, &world.file("b.pdf", "second"));
    assert_eq!(world.registry()["files"].as_object().unwrap().len(), 2, "what was known is written again");
    assert!(fs::read_dir(&world.data).unwrap().any(|entry| text(&entry.unwrap().path()).contains("books.json.corrupt.")));
    let newer = r#"{"version":2}"#;
    fs::write(world.data.join("books.json"), newer).unwrap();
    assert_eq!(open(&books, &path), path);
    open(&books, &world.file("c.pdf", "third"));
    assert_eq!(fs::read_to_string(world.data.join("books.json")).unwrap(), newer);
}

#[test]
fn a_damaged_file_is_kept_aside_and_another_version_is_left_alone() {
    for damaged in ["{broken", "", "[]", r#"{"version":1}"#, r#"{"books":{},"files":{}}"#] {
        let world = World::new();
        let path = world.file("a.pdf", "the book");
        fs::write(world.data.join("books.json"), damaged).unwrap();
        assert_eq!(open(&world.start(), &path), path);
        assert_eq!(world.registry()["files"].as_object().unwrap().len(), 1);
        let kept = fs::read_dir(&world.data).unwrap().map(|entry| entry.unwrap().path())
            .find(|path| text(path).contains("books.json.corrupt.")).expect("the damaged file is kept");
        assert_eq!(fs::read_to_string(kept).unwrap(), damaged);
    }
    for newer in [r#"{"version":2,"books":[]}"#, r#"{"version":1.5}"#] {
        let world = World::new();
        let path = world.file("a.pdf", "the book");
        fs::write(world.data.join("books.json"), newer).unwrap();
        let books = world.start();
        assert_eq!(open(&books, &path), path);
        books.queue_stored();
        books.work();
        assert_eq!(fs::read_to_string(world.data.join("books.json")).unwrap(), newer);
        assert_eq!(fs::read_dir(&world.data).unwrap().count(), 1);
    }
}

#[test]
fn unknown_fields_survive_a_save() {
    let world = World::new();
    let path = world.file("a.pdf", "the book");
    let now = stat(Path::new(&path)).unwrap();
    fs::write(world.data.join("books.json"), json!({"version":1,"later":[1],
        "books":{"1":{"key":"/k.pdf","title":"T"}}, "files":{&path:{"book":"1","size":now.size,"mtime":now.mtime,"seen":true}}}).to_string()).unwrap();
    assert_eq!(open(&world.start(), &path), "/k.pdf");
    let registry = world.registry();
    assert_eq!((&registry["later"], &registry["books"]["1"]["title"], &registry["files"][&path]["seen"]), (&json!([1]), &json!("T"), &json!(true)));
    assert_eq!(registry["files"][&path]["sha256"], hex(Sha256::digest("the book")));
}

/// Makes every save of books.json fail: a folder is in its place. (Loaded before.)
fn block(world: &World, books: &Books) {
    let _ = books.state().registry(&world.data);
    let file = world.data.join("books.json");
    let _ = fs::rename(&file, world.data.join("aside"));
    fs::create_dir(&file).unwrap();
    fs::write(file.join("full"), "").unwrap();
}

fn unblock(world: &World) {
    fs::remove_dir_all(world.data.join("books.json")).unwrap();
    let _ = fs::rename(world.data.join("aside"), world.data.join("books.json"));
}

#[test]
fn a_failed_save_keeps_a_match_for_the_run_and_never_uses_a_new_key() {
    let world = World::new();
    let old = world.file("a.pdf", "the book");
    let key = open(&world.start(), &old);
    world.rename("a.pdf", "b.pdf");
    let books = world.start();
    block(&world, &books);
    assert_eq!(open(&books, &world.at("b.pdf")), key, "kept in memory");
    // Another book at the old name: its own key could not be found again, so the path, for the whole run.
    world.file("a.pdf", "another");
    assert_eq!(open(&books, &old), old);
    unblock(&world);
    assert_eq!(open(&books, &old), old, "one key for one run");
    // The next change saves the match.
    open(&books, &world.file("c.pdf", "third"));
    assert!(world.registry()["files"].get(world.at("b.pdf")).is_some());
    let books = world.start();
    assert_eq!(open(&books, &world.at("b.pdf")), key);
    assert!(open(&books, &old).starts_with("book:"));
    drop(world.root);
}
