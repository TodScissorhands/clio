# Reading-position storage and recovery

Clio stores PDF page/offset records and EPUB CFI records in `reading-positions.json` in its Tauri app-data directory. A book's key is the canonical path it had when Clio first saved something for it ([Book identity](#book-identity)). EPUB `cfiModel: "foliate-html-v1"`, untagged historical CFIs, and the existing IPC/session authorization contracts are unchanged.

## Malformed-file recovery

Loading malformed whole-file JSON still reports an error. On the next position **save**, Clio protects the complete original bytes in a uniquely created sibling before starting a replacement store:

```
reading-positions.json.corrupt.<unix-millis>.<pid>.<sequence>
```

The native stderr log identifies the exact preserved file:

```
Quarantined malformed reading positions; original preserved at <full path>
```

Find this file beside `reading-positions.json` in the app-data directory (`$XDG_DATA_HOME/io.github.todscissorhands.clio` or `~/.local/share/io.github.todscissorhands.clio` on Linux; builds before the identifier change used `com.tod.tauri-app` there, and that folder is left in place). Keep the quarantined file, and copy it elsewhere before attempting manual repair. Close Clio before manually editing/restoring the active store. Clio does not automatically merge quarantined records into the new store or delete quarantines.

Clio creates the quarantine exclusively, copies the original byte-for-byte, syncs the copy, and on Unix syncs the parent directory before removing the malformed source. A protection failure fails the save without modifying the source. Failure to remove the source retains both it and the complete quarantine. A later replacement failure can leave no active store, but the protected original remains in quarantine; a subsequent save can create a valid store.

Filesystem read errors do not trigger recovery. Valid JSON objects containing unsupported individual records are not quarantined: future CFI models, historical CFIs, malformed individual values, nulls and unknown schemas are retained as JSON values when other positions are saved. PDF records with unknown fields are likewise retained rather than parsed and stripped. Unsupported records are not interpreted as current reading positions. Saving a position for the same canonical key intentionally replaces that key, as before.

## Transactions and limits

The existing shared mutex serializes the complete read/modify/replace operation for PDF and EPUB. EPUB session authorization remains held through that transaction, preventing a retired reader from overwriting a newer session's position.

Each save creates an exclusive sibling `reading-positions.json.tmp.<pid>.<sequence>`, writes complete JSON, and calls `sync_all()` before replacement. Existing temp/quarantine files are never opened for writing or truncated. Ordinary failures clean up only the current transaction's temp; crash-orphaned temps are left alone and are never treated as the active store.

- Unix: same-directory atomic rename, followed by parent-directory `sync_all()`.
- Windows: same-directory `MoveFileExW` with `MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH`, after syncing and closing the temp. No delete-then-rename fallback. Portable Windows directory-fsync semantics are not claimed.
- A post-replacement directory-sync failure is returned to the caller even though the new complete JSON may already be visible. Clio does not roll back or delete that store.
- A poisoned position mutex is retained until a successful serialized disk transaction; errors and further panics leave it poisoned. Recovery is possible because the lock protects no mutable in-memory position map, and disk transactions retain complete old/new JSON or quarantine protected malformed bytes.

These guarantees cover ordinary operations serialized by this Clio process. They do not add cross-process locking, coordinate external editors, or guarantee hardware/filesystem behavior beyond the platform's flush/replacement APIs. Windows execution requires separate platform validation; Linux tests do not establish Windows crash durability.

## Book identity

A book that was moved, renamed (or its folder was) or copied keeps its position, view, bookmarks and highlights. The four stores are not changed for this: `books.json`, beside them and owned by `src-tauri/src/books.rs`, says which key a file uses.

```json
{
  "version": 1,
  "books": { "<id>": { "key": "/old/place/book.pdf" } },
  "files": { "/new/place/book.pdf": { "book": "<id>", "size": 123, "mtime": "<nanoseconds>", "sha256": "<hex>" } }
}
```

`books` has each book's key, which never changes: the path its data is already under, so nothing is migrated and an older Clio still finds every book that has not moved. `files` has where the book is now. A file is looked up by its canonical path, in this order:

1. The path is in `files`: that book, even if the file changed, unless it is a replaced copy (below).
2. A store has data under the path and no other book has it as its key: a book of its own, with that data, also when another file has the same contents.
3. A known file has the same format, size and SHA-256. If nothing is at its path any more, the book moved and its old place is forgotten; if it is still there unchanged, this is a copy, and both share one set of data. A file that changed or cannot be looked at does not count, and several different books are no match.
4. Otherwise a new book. Its key is the path, or `book:<id>` when that path is the key of a book that moved away.

A file found as a copy has `"copy": true` in `files`, unless its path is the book's key. When a copy's contents are different at an open, and the book is still at another of its places, its path is forgotten and looked up again from step 2: usually a new book, with nothing of the original, which keeps everything. A copy with only a new modification time stays a copy, and one that moved is still one. If the book is at none of its other places, the changed file is all that is left of it: it keeps the data and is no copy any more. When several places went away together and not all were copies (the folder of a book and its copy was renamed), nobody can tell later which file is which: the file found first has `"unsure": true`, and no file of that book is marked from then on. Copies recorded before this field existed are not marked and keep the data, as does every file that is not a copy.

Known limits:

- An original that moved, was then away (an unplugged drive) while its copy was opened, and came back is marked as a copy: edited, it starts clean, and the data stays with the other file.
- If the original's file is replaced by a different book and then the true copy is edited, the copy starts clean, and the data stays with the replaced file.
- A copy opened while it is only half written becomes a book of its own, and stays one when the file is complete.

Titles, file names and an EPUB's own identifier are never compared: a wrong match would mix two books' highlights. A file that was both edited and moved before it was opened again is a new book, and its old data stays where it was. So is a book that moved before Clio had recorded its fingerprint. An empty file, such as a download that has only begun, is never recorded or matched: the path is its key.

A known path costs two `stat`s, its own and that of `books.json`. A file is hashed while it opens only when a known file has its format and size, from the bytes already read; a changed copy is hashed then too; every other hash is computed by one worker once no book has opened for two seconds. About ten seconds after the start the worker also records the books the stores have data for that have no hash yet. A hash is recorded only if the file's size and time were the same before and after.

Several Clios can run on one data folder. A save takes an operating-system lock on `books.lock`, reads `books.json` again and applies only what this process changed: files added, changed or removed since it last read or wrote it, and the books of the added ones. Where another process changed the same path, or already uses a new book's key, the file on disk wins; no book is ever removed. An open first reads `books.json` again if its size or time changed. A path that is already open keeps its key until it is opened again.

If a store cannot be read and no other store has data under an unknown path, the path is its key for that run and nothing is recorded, because the unreadable store may have its data. Once the store can be read again, the next start finds the book as usual.

Opening never fails because of this file. If it is damaged the next save keeps it aside as `books.json.corrupt.…` and writes what this run knows; if it has another version or cannot be read it is left alone and the path is the key for that run. A failed save is logged and tried again at the next change; a `book:<id>` key is used only once its record is on disk, for which an open waits at most half a second when another Clio is saving; every other save is the worker's. Titles, tabs, an EPUB's origin and the check for a replaced session still use the path, and the key is never sent to a webview.

## EPUB CFI persistence and restoration

The EPUB footer shows whole-book percentage in both layouts; the first-visible chapter/section is marked in the contents list. Percentage uses Foliate CFI text progress weighted by linear section sizes; estimated book-wide page totals remain deferred.

Native EPUBs save an EPUB CFI in the same app-data `reading-positions.json` file used for PDFs, under the book's key ([Book identity](#book-identity)): a moved or renamed file keeps its position, and copies share one.

New positions carry `cfiModel: "foliate-html-v1"`. Untagged legacy epub.js CFIs restore only when the publication's original and rendered body structures are compatible. Unresolved, malformed and unknown-model records remain intact through opening, reflow and closing; a valid explicit navigation may establish a new tagged position for that same book. No speculative CFI conversion is performed.

Reopening restores the saved passage in the layout the book was left in ([saved view](#saved-view)). Typography/layout changes preserve the first-visible reading location rather than merely replaying a prior requested navigation target. Genuine navigation updates are serialized by the reader's save queue; restoration and reflow notifications alone do not migrate or overwrite records. Browser-selected files have no canonical path and do not persist positions. Abrupt application termination can lose unfinished writes.

## Saved view

How a book is shown is saved apart from where it is read: `reading-views.json`, beside `reading-positions.json` and under the same [key](#book-identity) (`src-tauri/src/reading_views.rs`). A PDF's record is its zoom mode (or the exact zoom), single page or spread, and continuous; an EPUB's is Paged or Continuous. It is the `view` part of a `ReaderSnapshot`, checked by the same code (`parseReaderView`), and never holds a position. The position file is unchanged, so an older Clio still reads it.

A view is saved when it changes, not when a book opens. On opening, a sleeping or reopened tab's own snapshot comes first, then the saved view, then the default: fit page, single and paged for a PDF, Paged for an EPUB. A missing, damaged or unknown view (also a zoom out of range) is the default. The file is written like the other stores: a synced temporary sibling, then a rename. A PDF's view is read and saved by the shell only (`load_reading_view`, `save_reading_view`); an EPUB's comes with its position (`load_epub_session_position`) and is saved with `save_epub_session_view`, which is checked against the reader's own session, so a reader can write only its own book's.

## Native filesystem execution

The PDF/EPUB path, byte-read and reading-position commands are asynchronous Tauri handlers. Canonicalization, synchronous filesystem calls, JSON processing and position-lock acquisition run through `tauri::async_runtime::spawn_blocking`, not on the native application thread or async executor. Document bytes still use raw IPC responses; command names and payloads are unchanged.

Position workers own a clone of one managed `Arc<Mutex<()>>`. The lock covers each complete store read or read/modify/temporary-write/rename transaction; no mutex guard crosses an await. The existing `reading-positions.json` format, its keys, unknown-record preservation and malformed-CFI handling are unchanged. Filesystem/validation errors retain their string errors; worker join failures reject with `Native I/O worker failed: …`.

Await a save before a dependent load or save when ordering matters. Overlapping workers serialize in mutex-acquisition order, not invocation order; the last serialized write for a book wins. EPUB save queues and live-session authorization prevent retired sessions from writing another reader's position. The mutex is process-local, not a cross-process file lock.

Explicit PDF close/replacement now flushes the final position; see [PDF lifecycle](pdf-reading-position-lifecycle.md). OS-window shutdown and forced termination have no guaranteed flush barrier. Native workers remove a filesystem blocking source, but do not establish that historical rendering freezes are fixed.

### Historical H01 verification

Native H01 verification exercised the GTK picker, both reader lifecycles, position restoration, invalid replacement recovery and palette/feedback. A bounded delayed-read comparison confirmed native resize/input and independent IPC could proceed while a filesystem worker waited.

These are historical results within the tested native environment, not universal performance or cross-platform guarantees. They do not establish that PDF.js/Foliate or JavaScript rendering stalls, or the historical intermittent freeze, were fixed.

## EPUB bookmarks

Native EPUB sessions use a separate version-1 `bookmarks.json` store under the book's [key](#book-identity). Records carry Foliate CFIs and labels; unknown/unavailable records are retained. The session-authorized transaction validates the live document, serializes mutations, writes an exclusive synced sibling and replaces the store. A directory-sync failure after replacement is reported as a durability warning. Undo retains the last successful deletion for the active session only.

Malformed JSON remains untouched by listing/deletion; an explicit add can preserve the original bytes in a synced, verified corrupt sibling before creating a replacement. Unsupported store versions and I/O failures remain errors. This recovery is separate from reading-position recovery. See [bookmark controls](reader-controls.md#bookmarks).

### PDF bookmark locations

PDF bookmarks share the version-1 `bookmarks.json` envelope and the same document keys. New PDF records contain `id`, `label`, `locationModel: "pdf-page-offset-v1"`, a one-based `page`, and a finite normalized vertical `offset` in `[0,1]`. Existing EPUB records and unknown fields remain unchanged. Exact page/offset duplicates are suppressed; distinct offsets on the same page remain separate entries. Both formats use the same transaction, recovery and session-scoped undo logic.

PDF operations require a main-window-authorized native token. Activation validates the canonical PDF path and acquisition generation; cancellation retires only the candidate token. Successful replacement retires the outgoing token, and authorization remains locked through accepted storage transactions. An outgoing retirement failure retains the displayed PDF; subsequent bookmark actions retry outstanding retirements before proceeding, including after a reader remount. Browser-only documents have no persistent bookmark identity.

Capture uses the first page intersecting the viewport in document order, on both axes, rather than the footer number alone. Restoration retains zoom/layout, reveals the destination page and applies the normalized vertical offset subject to native scroll bounds. Horizontal coordinates are not persisted. This adds no fields or behavior to ordinary reading-position persistence.
