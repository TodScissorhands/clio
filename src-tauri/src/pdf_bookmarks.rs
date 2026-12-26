use std::sync::{Arc, Mutex};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Manager, State, Webview};
use super::bookmarks::{Bookmarks, Location};
use super::highlights::Highlights;

#[derive(Default)]
pub struct PdfBookmarkSessions(Arc<Mutex<HashMap<String, Session>>>);
/// `key`: what the stores have this book's data under (books.rs).
struct Session { key: String }
static NEXT: AtomicU64 = AtomicU64::new(1);

fn activate(sessions: &PdfBookmarkSessions, _marks: &Bookmarks, caller: &str, key: impl FnOnce(&str) -> String, path: String, generation: u64) -> Result<String, String> {
    super::caller::require_shell(caller, "activate PDF bookmarks")?;
    let canonical = super::canonicalize_pdf_path_sync(path)?;
    // Before the lock: a path that is not known yet may have to be read.
    let key = key(&canonical);
    let mut live = sessions.0.lock().map_err(|e| e.to_string())?;
    if generation != super::epub_session::OPEN_GENERATION.load(Ordering::SeqCst) {
        return Err("Superseded PDF acquisition".into());
    }
    let id = format!("pdf:{}", NEXT.fetch_add(1, Ordering::Relaxed));
    live.insert(id.clone(), Session { key });
    Ok(id)
}

#[tauri::command]
pub async fn activate_pdf_bookmarks(app: AppHandle, webview: Webview, sessions: State<'_, PdfBookmarkSessions>, path: String, generation: u64) -> Result<String, String> {
    let caller = super::caller::webview_label(&webview).to_owned();
    let state = PdfBookmarkSessions(Arc::clone(&sessions.0));
    super::blocking_io(move || activate(&state, &app.state::<Bookmarks>(), &caller, |path| app.state::<super::books::Books>().key(path), path, generation)).await
}

fn retire(sessions: &PdfBookmarkSessions, marks: &Bookmarks, highlights: &Highlights, caller: &str, id: &str) -> Result<(), String> {
    super::caller::require_shell(caller, "retire PDF bookmarks")?;
    let mut live = sessions.0.lock().map_err(|e| e.to_string())?;
    if live.contains_key(id) {
        live.remove(id);
        super::highlights::forget_undo(marks, highlights, id)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn retire_pdf_bookmarks(app: AppHandle, webview: Webview, sessions: State<'_, PdfBookmarkSessions>, session_id: String) -> Result<(), String> {
    let caller = super::caller::webview_label(&webview).to_owned();
    let state = PdfBookmarkSessions(Arc::clone(&sessions.0));
    super::blocking_io(move || retire(&state, &app.state::<Bookmarks>(), &app.state::<Highlights>(), &caller, &session_id)).await
}

fn session_transaction(sessions: &PdfBookmarkSessions, marks: &Bookmarks, caller: &str, id: &str, store: &std::path::Path, action: &str, location: Option<Location>, label: Option<String>, ids: Vec<String>) -> Result<serde_json::Value, String> {
    super::caller::require_shell(caller, "manage PDF bookmarks")?;
    // Authorization remains held through the complete transaction. Retirement
    // and replacement cannot overtake an accepted operation on the old document.
    let live = sessions.0.lock().map_err(|e| e.to_string())?;
    let session = live.get(id).ok_or("Closed PDF bookmark session")?;
    super::bookmarks::transaction_location(marks, store, &session.key, id, action, location, label, ids)
}

#[tauri::command]
pub async fn pdf_bookmarks(app: AppHandle, webview: Webview, sessions: State<'_, PdfBookmarkSessions>, session_id: String, action: String, page: Option<u32>, offset: Option<f64>, label: Option<String>, ids: Vec<String>) -> Result<serde_json::Value, String> {
    let caller = super::caller::webview_label(&webview).to_owned();
    let state = PdfBookmarkSessions(Arc::clone(&sessions.0));
    super::blocking_io(move || {
        let store = app.path().app_data_dir().map_err(|e| e.to_string())?.join("bookmarks.json");
        let location = match (page, offset) { (Some(page), Some(offset)) => Some(Location::Pdf { page, offset }), _ => None };
        session_transaction(&state, &app.state::<Bookmarks>(), &caller, &session_id, &store, &action, location, label, ids)
    }).await
}

pub(crate) fn shutdown(sessions: &PdfBookmarkSessions) {
    if let Ok(mut live) = sessions.0.lock() { live.clear(); }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn pdf_and_epub_records_preserve_unknown_fields_deduplicate_and_reopen() {
        let dir = std::env::temp_dir().join(format!("clio-pdf-bookmarks-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let store = dir.join("bookmarks.json");
        std::fs::write(&store, br#"{"version":1,"future":true,"documents":{"other":[{"unknown":42}]}}"#).unwrap();
        let marks = Bookmarks::default();
        let run = |action, offset: Option<f64>, ids| super::super::bookmarks::transaction_location(&marks, &store, "pdf", "pdf:1", action, offset.map(|offset| Location::Pdf {page:2, offset}), None, ids).unwrap();
        let first = run("add", Some(0.25), vec![]);
        assert_eq!(run("add", Some(0.25), vec![])["changed"], false);
        run("add", Some(0.5), vec![]);
        super::super::bookmarks::transaction(&marks, &store, "epub", "1", "add", Some("epubcfi(/6/2)".into()), None, vec![]).unwrap();
        let id = first["records"][0]["id"].as_str().unwrap().to_owned();
        assert_eq!(run("delete", None, vec![id])["records"].as_array().unwrap().len(), 1);
        assert_eq!(run("undo", None, vec![])["records"].as_array().unwrap().len(), 2);
        let reopened = super::super::bookmarks::transaction_location(&Bookmarks::default(), &store, "pdf", "pdf:2", "list", None, None, vec![]).unwrap();
        assert_eq!(reopened["records"].as_array().unwrap().len(), 2);
        assert_eq!(reopened["canUndo"], false);
        let raw: serde_json::Value = serde_json::from_slice(&std::fs::read(&store).unwrap()).unwrap();
        assert_eq!(raw["future"], true);
        assert_eq!(raw["documents"]["other"], json!([{"unknown":42}]));
        assert_eq!(raw["documents"]["epub"][0]["cfiModel"], "foliate-html-v1");
        let before = std::fs::read(&store).unwrap();
        for location in [Location::Pdf {page:0,offset:0.0}, Location::Pdf {page:1,offset:f64::NAN}, Location::Pdf {page:1,offset:1.1}] {
            assert!(super::super::bookmarks::transaction_location(&marks, &store, "pdf", "pdf:1", "add", Some(location), None, vec![]).is_err());
            assert_eq!(std::fs::read(&store).unwrap(), before);
        }
        std::fs::write(&store, b"{broken").unwrap();
        assert!(super::super::bookmarks::transaction_location(&marks, &store, "pdf", "pdf:1", "list", None, None, vec![]).is_err());
        let recovered = run("add", Some(0.25), vec![]);
        assert!(recovered["warning"].as_str().unwrap().contains("original preserved"));
        assert!(std::fs::read_dir(&dir).unwrap().filter_map(Result::ok).any(|e| e.file_name().to_string_lossy().contains(".corrupt.") && std::fs::read(e.path()).unwrap()==b"{broken"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn activation_validates_paths_and_generations_without_retiring_outgoing_document() {
        let dir = std::env::temp_dir().join(format!("clio-pdf-activation-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let pdf = dir.join("book.pdf");
        std::fs::write(&pdf, b"%PDF-1.7").unwrap();
        let sessions = PdfBookmarkSessions::default();
        let marks = Bookmarks::default();
        let generation = super::super::epub_session::OPEN_GENERATION.load(Ordering::SeqCst);
        let token = activate(&sessions, &marks, "main", str::to_owned, pdf.to_string_lossy().into(), generation).unwrap();
        let canonical = std::fs::canonicalize(&pdf).unwrap().to_string_lossy().into_owned();
        assert_eq!(sessions.0.lock().unwrap()[&token].key, canonical);
        assert!(activate(&sessions, &marks, "epub-1", str::to_owned, pdf.to_string_lossy().into(), generation).is_err());
        assert!(activate(&sessions, &marks, "main", str::to_owned, pdf.to_string_lossy().into(), generation+1).is_err());
        assert!(activate(&sessions, &marks, "main", str::to_owned, dir.join("missing.pdf").to_string_lossy().into(), generation).is_err());
        assert!(sessions.0.lock().unwrap().contains_key(&token));
        let candidate = activate(&sessions, &marks, "main", str::to_owned, pdf.to_string_lossy().into(), generation).unwrap();
        retire(&sessions, &marks, &Highlights::default(), "main", &candidate).unwrap();
        assert!(sessions.0.lock().unwrap().contains_key(&token));
        retire(&sessions, &marks, &Highlights::default(), "main", &token).unwrap();
        assert!(sessions.0.lock().unwrap().is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn sessions_of_two_copies_both_save_their_highlights() {
        let root = super::super::tests::TestDirectory::new();
        let books = super::super::books::Books::quiet(&root.0);
        let (sessions, marks, highlights) = (PdfBookmarkSessions::default(), Bookmarks::default(), Highlights::default());
        let paths = ["a.pdf", "b.pdf"].map(|name| {
            let path = root.0.join(name);
            std::fs::write(&path, b"%PDF-1.7").unwrap();
            let path = std::fs::canonicalize(path).unwrap().to_str().unwrap().to_owned();
            books.read(&path).unwrap();
            books.work();
            path
        });
        let generation = super::super::epub_session::OPEN_GENERATION.load(Ordering::SeqCst);
        let ids = paths.clone().map(|path| activate(&sessions, &marks, "main", |path| books.key(path), path, generation).unwrap());
        let store = root.0.join("highlights.json");
        std::thread::scope(|scope| for (page, id) in ids.iter().enumerate() {
            let (sessions, highlights, store) = (&sessions, &highlights, &store);
            scope.spawn(move || {
                let anchor = json!({"model":"pdf-text-offset-v1","segments":[{"page":page + 1,"start":0,"end":4,"exact":"word","prefix":"","suffix":"","digest":"0".repeat(64)}]});
                session_highlights(sessions, "main", id, highlights, store, "add", Some(json!({"excerpt":"word","anchor":anchor})), &[]).unwrap();
            });
        });
        for id in &ids {
            let list = session_highlights(&sessions, "main", id, &highlights, &store, "list", None, &[]).unwrap();
            assert_eq!(list["records"].as_array().unwrap().len(), 2);
        }
        let saved: serde_json::Value = serde_json::from_slice(&std::fs::read(&store).unwrap()).unwrap();
        assert_eq!(saved["documents"].as_object().unwrap().keys().collect::<Vec<_>>(), [&paths[0]]);
    }

    #[test]
    fn retirement_waits_for_transaction_authorization_before_reopening() {
        let sessions = PdfBookmarkSessions::default();
        let marks = Bookmarks::default();
        let path = std::env::temp_dir().join(format!("clio-pdf-retirement-{}.json", std::process::id()));
        sessions.0.lock().unwrap().insert("pdf:old".into(), Session { key: "same.pdf".into() });
        let authorization = sessions.0.lock().unwrap();
        let (started, observed) = std::sync::mpsc::channel();
        std::thread::scope(|scope| {
            let pending = scope.spawn(|| {
                started.send(()).unwrap();
                retire(&sessions, &marks, &Highlights::default(), "main", "pdf:old").unwrap();
            });
            observed.recv().unwrap();
            assert!(matches!(sessions.0.try_lock(), Err(std::sync::TryLockError::WouldBlock)));
            super::super::bookmarks::transaction_location(&marks, &path, "same.pdf", "pdf:old", "add", Some(Location::Pdf {page:1,offset:0.25}), None, vec![]).unwrap();
            drop(authorization);
            pending.join().unwrap();
        });
        sessions.0.lock().unwrap().insert("pdf:new".into(), Session { key: "same.pdf".into() });
        session_transaction(&sessions, &marks, "main", "pdf:new", &path, "add", Some(Location::Pdf {page:1,offset:0.5}), None, vec![]).unwrap();
        let before = std::fs::read(&path).unwrap();
        assert!(session_transaction(&sessions, &marks, "main", "pdf:old", &path, "delete", None, None, vec![]).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn wrong_and_retired_sessions_cannot_touch_storage() {
        let sessions = PdfBookmarkSessions::default();
        let marks = Bookmarks::default();
        sessions.0.lock().unwrap().insert("pdf:live".into(), Session { key: "canonical.pdf".into() });
        let path = std::env::temp_dir().join(format!("clio-pdf-security-{}.json", std::process::id()));
        let run = |caller, id| session_transaction(&sessions, &marks, caller, id, &path, "add", Some(Location::Pdf{page:1,offset:0.0}), None, vec![]);
        assert!(run("epub-1", "pdf:live").is_err());
        assert!(run("main", "pdf:old").is_err());
        assert!(!path.exists());
        run("main", "pdf:live").unwrap();
        let before = std::fs::read(&path).unwrap();
        retire(&sessions, &marks, &Highlights::default(), "main", "pdf:live").unwrap();
        assert!(run("main", "pdf:live").is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
        std::fs::remove_file(path).unwrap();
    }
}

#[tauri::command]
pub async fn pdf_highlights(app: AppHandle, webview: Webview, sessions: State<'_, PdfBookmarkSessions>, session_id: String, action: String, draft: Option<serde_json::Value>, ids: Option<Vec<String>>) -> Result<serde_json::Value, String> {
    let caller = super::caller::webview_label(&webview).to_owned();
    let state = PdfBookmarkSessions(Arc::clone(&sessions.0));
    super::blocking_io(move || {
        let store = app.path().app_data_dir().map_err(|e|e.to_string())?.join("highlights.json");
        session_highlights(&state, &caller, &session_id, &app.state::<super::highlights::Highlights>(), &store, &action, draft, &ids.unwrap_or_default())
    }).await
}

fn session_highlights(sessions: &PdfBookmarkSessions, caller: &str, id: &str, highlights: &super::highlights::Highlights, store: &std::path::Path, action: &str, draft: Option<serde_json::Value>, ids: &[String]) -> Result<serde_json::Value, String> {
    super::caller::require_shell(caller, "manage PDF highlights")?;
    let live = sessions.0.lock().map_err(|e|e.to_string())?;
    let session = live.get(id).ok_or("Closed PDF session")?;
    if action == "authorize" { return Ok(serde_json::json!({"authorized":true})); }
    super::highlights::transaction(highlights, store, &session.key, id, "pdf", action, draft, ids)
}

#[cfg(test)]
mod highlight_security_tests {
 use super::*;
 #[test] fn rejects_wrong_and_retired_sessions() {
 let sessions=PdfBookmarkSessions::default();let highlights=super::super::highlights::Highlights::default();
 let path=std::env::temp_dir().join(format!("clio-pdf-highlight-auth-{}.json",std::process::id()));
 sessions.0.lock().unwrap().insert("pdf:test".into(), Session { key: "canonical.pdf".into() });
 assert!(session_highlights(&sessions,"epub-test","pdf:test",&highlights,&path,"list",None,&[]).is_err());

 assert!(session_highlights(&sessions,"main","pdf:test",&highlights,&path,"list",None,&[]).is_ok());
 std::fs::write(&path,b"{broken").unwrap();
 assert!(session_highlights(&sessions,"main","pdf:test",&highlights,&path,"authorize",None,&[]).is_ok());
 assert_eq!(std::fs::read(&path).unwrap(),b"{broken");std::fs::remove_file(&path).unwrap();
 sessions.0.lock().unwrap().clear();
 assert!(session_highlights(&sessions,"main","pdf:test",&highlights,&path,"list",None,&[]).is_err());assert!(!path.exists());
 }

 #[test]
 fn only_a_live_session_deletes_and_undoes_and_retirement_drops_its_undo() {
    let (sessions, highlights) = (PdfBookmarkSessions::default(), Highlights::default());
    let path = std::env::temp_dir().join(format!("clio-pdf-highlight-delete-{}.json", std::process::id()));
    std::fs::write(&path, serde_json::to_vec(&serde_json::json!({"version":1,"documents":{"book.pdf":[{"version":1,"id":"a"},{"version":1,"id":"b"}]}})).unwrap()).unwrap();
    let open = |id: &str| sessions.0.lock().unwrap().insert(id.into(), Session { key: "book.pdf".into() });
    let run = |caller: &str, id: &str, action: &str| session_highlights(&sessions, caller, id, &highlights, &path, action, None, &["a".into()]);
    open("pdf:1");
    let before = std::fs::read(&path).unwrap();
    for action in ["delete", "undo"] {
        for (caller, id) in [("epub-1", "pdf:1"), ("main", "pdf:2")] { assert!(run(caller, id, action).is_err()); }
    }
    assert_eq!(std::fs::read(&path).unwrap(), before);
    assert_eq!(run("main", "pdf:1", "delete").unwrap()["changed"], true);
    retire(&sessions, &Bookmarks::default(), &highlights, "main", "pdf:1").unwrap();
    for action in ["delete", "undo"] { assert!(run("main", "pdf:1", action).is_err()); }
    open("pdf:1");
    assert_eq!(run("main", "pdf:1", "undo").unwrap()["changed"], false);
    std::fs::remove_file(&path).unwrap();
 }
}
