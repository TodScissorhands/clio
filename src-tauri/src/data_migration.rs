//! One-time copy of Clio's data from the template identifier's folder
//! (roadmap item 10, PR 10D).
//!
//! The identifier names the app data folder, so changing it from
//! `com.tod.tauri-app` to `io.github.todscissorhands.clio` would otherwise
//! start on an empty folder. Before any window exists, the stores are copied
//! byte for byte into the new folder. The old folder is only ever read: it is
//! the rollback path for an older build.
//!
//! Safe to interrupt: every file lands by an atomic rename, an existing file in
//! the new folder is never overwritten, and `migration.json` is written last.
//! A launch without the marker retries only what is still missing.
use serde_json::{json, Value};
use std::{fs, io::Write, path::{Path, PathBuf}};

pub(crate) const OLD_IDENTIFIER: &str = "com.tod.tauri-app";
const MARKER: &str = "migration.json";
/// The stores Rust owns, copied as they are (a damaged or newer-version file
/// is copied unchanged; its own loader decides what to do with it).
const STORES: [&str; 4] = ["settings.json", "reading-positions.json", "bookmarks.json", "highlights.json"];
/// WebKitGTK keeps localStorage inside the data folder on Linux. Copying it
/// keeps the old keys importable if no 10B/10C build ran before the move.
const LOCAL_STORAGE: &str = "localstorage";
const STAGING_PREFIX: &str = ".localstorage.migrating-";

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Outcome {
    /// A marker says this folder was already migrated (or set up fresh).
    AlreadyDone,
    /// Copied what was missing and wrote the marker.
    Migrated { copied: Vec<String>, kept: Vec<String> },
}

/// The old identifier's folder beside the current data folder.
pub(crate) fn old_folder(current: &Path) -> Option<PathBuf> {
    current.parent().map(|parent| parent.join(OLD_IDENTIFIER))
}

fn copy_file_atomically(source: &Path, destination: &Path) -> Result<(), String> {
    let bytes = fs::read(source).map_err(|e| format!("{}: {e}", source.display()))?;
    let (temporary, mut file) = super::create_position_sibling(destination, "tmp",
        super::PositionWriteStage::TemporaryCandidate, &mut |_, _| Ok(()))?;
    let result = file.write_all(&bytes).and_then(|()| file.sync_all()).map_err(|e| e.to_string());
    drop(file);
    // A rename never replaces here: the caller checked the destination is
    // absent, and nothing else writes these files before any window exists.
    if let Err(error) = result.and_then(|()| super::replace_position_file(&temporary, destination)) {
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }
    Ok(())
}

/// Copies the regular files of `source` into a staging folder, then renames it
/// into place in one step.
fn copy_folder_atomically(source: &Path, destination: &Path) -> Result<(), String> {
    let parent = destination.parent().ok_or("Invalid data folder")?;
    let staging = parent.join(format!("{STAGING_PREFIX}{}", std::process::id()));
    let _ = fs::remove_dir_all(&staging);
    let result = (|| {
        fs::create_dir(&staging).map_err(|e| e.to_string())?;
        for entry in fs::read_dir(source).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            if !entry.file_type().map_err(|e| e.to_string())?.is_file() { continue; }
            let bytes = fs::read(entry.path()).map_err(|e| e.to_string())?;
            let mut file = fs::File::create(staging.join(entry.file_name())).map_err(|e| e.to_string())?;
            file.write_all(&bytes).and_then(|()| file.sync_all()).map_err(|e| e.to_string())?;
        }
        super::sync_position_directory(&staging)?;
        fs::rename(&staging, destination).map_err(|e| e.to_string())
    })();
    if result.is_err() { let _ = fs::remove_dir_all(&staging); }
    result
}

fn write_marker(current: &Path, from: Option<&Path>, copied: &[String], kept: &[String]) -> Result<(), String> {
    let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e| e.to_string())?.as_millis() as u64;
    let marker: Value = json!({"version": 1, "from": from.map(|p| p.display().to_string()), "at": at, "copied": copied, "kept": kept});
    let destination = current.join(MARKER);
    let (temporary, mut file) = super::create_position_sibling(&destination, "tmp",
        super::PositionWriteStage::TemporaryCandidate, &mut |_, _| Ok(()))?;
    let bytes = serde_json::to_vec_pretty(&marker).map_err(|e| e.to_string())?;
    let result = file.write_all(&bytes).and_then(|()| file.sync_all()).map_err(|e| e.to_string());
    drop(file);
    if let Err(error) = result.and_then(|()| super::replace_position_file(&temporary, &destination)) {
        let _ = fs::remove_file(&temporary);
        return Err(error);
    }
    super::sync_position_directory(current)
}

/// Copies whatever `old` holds that `current` lacks, then records it.
/// Errors leave no marker, so the next launch retries what is still missing.
pub(crate) fn migrate(old: &Path, current: &Path, copy_local_storage: bool) -> Result<Outcome, String> {
    if current.join(MARKER).exists() { return Ok(Outcome::AlreadyDone); }
    fs::create_dir_all(current).map_err(|e| e.to_string())?;
    // A staging folder left by an interrupted launch is never in use.
    if let Ok(entries) = fs::read_dir(current) {
        for entry in entries.flatten() {
            if entry.file_name().to_string_lossy().starts_with(STAGING_PREFIX) { let _ = fs::remove_dir_all(entry.path()); }
        }
    }
    let same = fs::canonicalize(old).ok().zip(fs::canonicalize(current).ok()).is_some_and(|(a, b)| a == b);
    if same || !old.is_dir() {
        write_marker(current, None, &[], &[])?;
        return Ok(Outcome::Migrated { copied: vec![], kept: vec![] });
    }
    let (mut copied, mut kept, mut failures) = (Vec::new(), Vec::new(), Vec::new());
    let mut items: Vec<(&str, bool)> = STORES.iter().map(|name| (*name, false)).collect();
    if copy_local_storage { items.push((LOCAL_STORAGE, true)); }
    for (name, folder) in items {
        let (source, destination) = (old.join(name), current.join(name));
        let present = if folder { source.is_dir() } else { source.is_file() };
        if !present { continue; }
        if destination.exists() { kept.push(name.to_string()); continue; }
        let result = if folder { copy_folder_atomically(&source, &destination) } else { copy_file_atomically(&source, &destination) };
        match result { Ok(()) => copied.push(name.to_string()), Err(error) => failures.push(format!("{name}: {error}")) }
    }
    if !failures.is_empty() {
        return Err(format!("Could not copy Clio data from {}; it is untouched and the copy retries next launch: {}", old.display(), failures.join("; ")));
    }
    super::sync_position_directory(current)?;
    write_marker(current, Some(old), &copied, &kept)?;
    Ok(Outcome::Migrated { copied, kept })
}

/// Runs before any window exists. A failure is logged, never fatal: the app
/// starts on whatever the new folder holds and the old folder stays intact.
pub(crate) fn run<R: tauri::Runtime>(app: &tauri::App<R>) {
    use tauri::Manager;
    let Ok(current) = app.path().app_data_dir() else { eprintln!("Data migration skipped: no app data folder"); return };
    let Some(old) = old_folder(&current) else { return };
    match migrate(&old, &current, cfg!(target_os = "linux")) {
        Ok(Outcome::Migrated { copied, .. }) if !copied.is_empty() => eprintln!("Copied Clio data from {} ({})", old.display(), copied.join(", ")),
        Ok(_) => {}
        Err(error) => eprintln!("{error}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    fn fresh_root() -> PathBuf {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!("clio-data-migration-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn snapshot(folder: &Path) -> Vec<(String, Vec<u8>)> {
        let mut entries: Vec<_> = walk(folder).into_iter().map(|p| (p.strip_prefix(folder).unwrap().display().to_string(), fs::read(&p).unwrap())).collect();
        entries.sort();
        entries
    }
    fn walk(folder: &Path) -> Vec<PathBuf> {
        let mut found = Vec::new();
        for entry in fs::read_dir(folder).unwrap().flatten() {
            if entry.file_type().unwrap().is_dir() { found.extend(walk(&entry.path())); } else { found.push(entry.path()); }
        }
        found
    }

    fn old_data(root: &Path) -> PathBuf {
        let old = root.join(OLD_IDENTIFIER);
        fs::create_dir_all(old.join("localstorage")).unwrap();
        fs::create_dir_all(old.join("WebKitCache")).unwrap();
        fs::write(old.join("reading-positions.json"), br#"{"/a.pdf":{"page":3}}"#).unwrap();
        fs::write(old.join("bookmarks.json"), br#"{"version":1,"documents":{}}"#).unwrap();
        fs::write(old.join("highlights.json"), b"{broken").unwrap();
        fs::write(old.join("settings.json"), br#"{"version":7}"#).unwrap();
        fs::write(old.join("localstorage/tauri_localhost_0.localstorage"), b"sqlite").unwrap();
        fs::write(old.join("localstorage/tauri_localhost_0.localstorage-wal"), b"wal").unwrap();
        fs::write(old.join("WebKitCache/blob"), b"cache").unwrap();
        old
    }

    #[test]
    fn copies_every_store_byte_for_byte_and_leaves_the_old_folder_untouched() {
        let root = fresh_root();
        let old = old_data(&root);
        let before = snapshot(&old);
        let current = root.join("io.github.todscissorhands.clio");
        let outcome = migrate(&old, &current, true).unwrap();
        assert_eq!(outcome, Outcome::Migrated {
            copied: vec!["settings.json".into(), "reading-positions.json".into(), "bookmarks.json".into(), "highlights.json".into(), "localstorage".into()],
            kept: vec![],
        });
        for name in STORES { assert_eq!(fs::read(current.join(name)).unwrap(), fs::read(old.join(name)).unwrap(), "{name}"); }
        assert_eq!(fs::read(current.join("localstorage/tauri_localhost_0.localstorage-wal")).unwrap(), b"wal");
        assert!(!current.join("WebKitCache").exists(), "caches are not copied");
        assert_eq!(snapshot(&old), before, "the old folder is only read");
        let marker: Value = serde_json::from_slice(&fs::read(current.join(MARKER)).unwrap()).unwrap();
        assert_eq!(marker["from"], json!(old.display().to_string()));
        assert_eq!(marker["copied"].as_array().unwrap().len(), 5);
        assert!(walk(&current).iter().all(|p| !p.to_string_lossy().contains(".tmp.")));
    }

    #[test]
    fn a_marker_makes_later_launches_do_nothing() {
        let root = fresh_root();
        let old = old_data(&root);
        let current = root.join("new");
        migrate(&old, &current, true).unwrap();
        fs::write(current.join("bookmarks.json"), b"new data").unwrap();
        fs::write(old.join("bookmarks.json"), b"older build wrote this later").unwrap();
        assert_eq!(migrate(&old, &current, true).unwrap(), Outcome::AlreadyDone);
        assert_eq!(fs::read(current.join("bookmarks.json")).unwrap(), b"new data");
    }

    #[test]
    fn an_interrupted_or_failed_copy_retries_only_what_is_missing() {
        let root = fresh_root();
        let old = old_data(&root);
        let current = root.join("new");
        // An earlier launch copied one store, then stopped before the marker;
        // the user has since changed it. A stale staging folder was left too.
        fs::create_dir_all(current.join(format!("{STAGING_PREFIX}99999"))).unwrap();
        fs::write(current.join("bookmarks.json"), b"changed since").unwrap();
        // One store cannot be read this time.
        let unreadable = old.join("highlights.json");
        fs::remove_file(&unreadable).unwrap();
        fs::create_dir(&unreadable).unwrap();
        let outcome = migrate(&old, &current, true).unwrap();
        let Outcome::Migrated { kept, copied } = outcome else { panic!() };
        assert_eq!(kept, vec!["bookmarks.json".to_string()]);
        assert!(!copied.contains(&"highlights.json".to_string()), "a folder where a file should be is not a store");
        assert_eq!(fs::read(current.join("bookmarks.json")).unwrap(), b"changed since", "never overwritten");
        assert!(!current.join(format!("{STAGING_PREFIX}99999")).exists());

        // A real read failure leaves no marker, then succeeds on retry.
        let root = fresh_root();
        let old = old_data(&root);
        let current = root.join("new");
        let blocked = old.join("reading-positions.json");
        #[cfg(unix)] {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&blocked, fs::Permissions::from_mode(0o000)).unwrap();
            if fs::read(&blocked).is_err() {
                assert!(migrate(&old, &current, true).is_err());
                assert!(!current.join(MARKER).exists());
                assert!(current.join("bookmarks.json").exists(), "what could be copied was");
                assert!(!current.join("reading-positions.json").exists());
            }
            fs::set_permissions(&blocked, fs::Permissions::from_mode(0o644)).unwrap();
        }
        let Outcome::Migrated { copied, .. } = migrate(&old, &current, true).unwrap() else { panic!() };
        assert!(copied.contains(&"reading-positions.json".to_string()));
        assert!(current.join(MARKER).exists());
    }

    #[test]
    fn a_fresh_install_records_that_there_was_nothing_to_copy() {
        let root = fresh_root();
        let current = root.join("new");
        assert_eq!(migrate(&root.join(OLD_IDENTIFIER), &current, true).unwrap(), Outcome::Migrated { copied: vec![], kept: vec![] });
        let marker: Value = serde_json::from_slice(&fs::read(current.join(MARKER)).unwrap()).unwrap();
        assert_eq!(marker["from"], Value::Null);
        // The same folder (an identifier that did not change) copies nothing.
        let root = fresh_root();
        let same = old_data(&root);
        assert_eq!(migrate(&same, &same, true).unwrap(), Outcome::Migrated { copied: vec![], kept: vec![] });
    }

    #[test]
    fn local_storage_is_copied_only_when_asked() {
        let root = fresh_root();
        let old = old_data(&root);
        let current = root.join("new");
        migrate(&old, &current, false).unwrap();
        assert!(!current.join("localstorage").exists());
        assert!(current.join("settings.json").exists());
        assert_eq!(old_folder(&current).unwrap(), root.join(OLD_IDENTIFIER));
    }
}
