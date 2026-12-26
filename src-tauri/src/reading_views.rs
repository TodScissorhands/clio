//! How each book was last shown, so it reopens that way: a PDF's zoom, page
//! layout and continuous scrolling, an EPUB's Paged or Continuous.
//!
//! `reading-views.json` in the app data folder, by the book's key (books.rs), written as
//! the reading positions are (temporary file, sync, rename) but apart from
//! them: it never says where in the book reading was. Only a valid view is
//! ever written or handed out: a missing, damaged or unknown one is `None`,
//! and the reader opens with its default. The shapes are those of the `view`
//! part of a ReaderSnapshot (src/reader/snapshot.ts), which the readers check again.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, State, Webview};

/// Serializes changes to `reading-views.json`.
#[derive(Clone, Default)]
pub struct ViewsLock(pub Arc<Mutex<()>>);

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Fit { FitWidth, FitPage, FitSpread }

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Manual { Manual }

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Zoom { Fit(FitZoom), Manual(ManualZoom) }

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FitZoom { mode: Fit }

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ManualZoom { mode: Manual, basis: Fit, factor: f64 }

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PageLayout { Single, Spread }

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Flow { Paged, Continuous }

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum ReadingView {
    #[serde(rename_all = "camelCase")]
    Pdf { zoom: Zoom, view_mode: PageLayout, continuous: bool },
    Epub { flow: Flow },
}

/// MIN_ZOOM and MAX_ZOOM in src/reader/layout.ts.
const ZOOM: std::ops::RangeInclusive<f64> = 0.5..=3.0;

impl ReadingView {
    pub(crate) fn is_epub(&self) -> bool { matches!(self, ReadingView::Epub { .. }) }
    fn valid(&self) -> bool {
        !matches!(self, ReadingView::Pdf { zoom: Zoom::Manual(zoom), .. } if !ZOOM.contains(&zoom.factor))
    }
}

pub(crate) fn views_file(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app.path().app_data_dir().map_err(|error| error.to_string())?;
    Ok(directory.join("reading-views.json"))
}

/// Book `key`'s view, or `None` for any reason: it never blocks an open.
pub(crate) fn load(path: &Path, key: &str, lock: &Mutex<()>) -> Option<ReadingView> {
    let bytes = super::with_position_lock(lock, || match std::fs::read(path) {
        Ok(bytes) => Ok(bytes),
        Err(error) => Err(error.to_string()),
    }).ok()?;
    let mut views: HashMap<String, serde_json::Value> = serde_json::from_slice(&bytes).ok()?;
    serde_json::from_value::<ReadingView>(views.remove(key)?).ok().filter(ReadingView::valid)
}

/// Sets book `key`'s view; the other books' records are kept as they are,
/// even ones this version does not know.
pub(crate) fn write(destination: &Path, key: String, view: &ReadingView) -> Result<(), String> {
    if !view.valid() { return Err("Invalid reading view.".into()); }
    let record = serde_json::to_value(view).map_err(|error| error.to_string())?;
    super::write_record_with_hook(destination, key, record, &mut |_, _| Ok(()))
}

/// The view a PDF was last shown in, for the shell's reader.
#[tauri::command]
pub async fn load_reading_view(app: AppHandle, webview: Webview, lock: State<'_, ViewsLock>, books: State<'_, super::books::Books>, path: String) -> Result<Option<ReadingView>, String> {
    super::caller::require_shell(super::caller::webview_label(&webview), "load reading views")?;
    let lock = lock.inner().clone();
    let books = books.inner().clone();
    super::blocking_io(move || {
        let key = books.key(&super::canonicalize_pdf_path_sync(path)?);
        Ok(load(&views_file(&app)?, &key, &lock.0).filter(|view| !view.is_epub()))
    }).await
}

#[tauri::command]
pub async fn save_reading_view(app: AppHandle, webview: Webview, lock: State<'_, ViewsLock>, books: State<'_, super::books::Books>, path: String, view: ReadingView) -> Result<(), String> {
    super::caller::require_shell(super::caller::webview_label(&webview), "save reading views")?;
    let lock = lock.inner().clone();
    let books = books.inner().clone();
    super::blocking_io(move || {
        if view.is_epub() { return Err("Invalid PDF view.".into()); }
        let key = books.key(&super::canonicalize_pdf_path_sync(path)?);
        super::with_position_lock(&lock.0, || write(&views_file(&app)?, key, &view))
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::TestDirectory;
    use serde_json::json;

    fn view(value: serde_json::Value) -> ReadingView { serde_json::from_value(value).unwrap() }

    #[test]
    fn views_round_trip_in_the_snapshot_shapes() {
        let directory = TestDirectory::new();
        let file = directory.0.join("reading-views.json");
        let lock = Mutex::new(());
        assert_eq!(load(&file, "/a.pdf", &lock), None, "a missing file");
        for value in [
            json!({"kind":"pdf","zoom":{"mode":"fit-width"},"viewMode":"spread","continuous":true}),
            json!({"kind":"pdf","zoom":{"mode":"manual","basis":"fit-page","factor":1.5},"viewMode":"single","continuous":false}),
            json!({"kind":"epub","flow":"continuous"}),
        ] {
            write(&file, "/book".into(), &view(value.clone())).unwrap();
            assert_eq!(serde_json::to_value(load(&file, "/book", &lock).unwrap()).unwrap(), value);
        }
        // Another book's view is its own, and no temporary file is left.
        write(&file, "/other".into(), &view(json!({"kind":"epub","flow":"paged"}))).unwrap();
        assert_eq!(load(&file, "/book", &lock), Some(ReadingView::Epub { flow: Flow::Continuous }));
        assert_eq!(std::fs::read_dir(&directory.0).unwrap().count(), 1);
    }

    #[test]
    fn a_damaged_or_unknown_view_is_no_view_and_others_survive() {
        let directory = TestDirectory::new();
        let file = directory.0.join("reading-views.json");
        let lock = Mutex::new(());
        let future = json!({"kind":"audio","speed":2});
        std::fs::write(&file, json!({
            "/good": {"kind":"epub","flow":"continuous"}, "/future": future,
            "/fields": {"kind":"epub","flow":"paged","page":4}, "/flow": {"kind":"epub","flow":"sideways"},
            "/zoom": {"kind":"pdf","zoom":{"mode":"manual","basis":"fit-page","factor":90},"viewMode":"single","continuous":false},
            "/mode": {"kind":"pdf","zoom":{"mode":"manual"},"viewMode":"single","continuous":false},
            "/null": null, "/text": "continuous",
        }).to_string()).unwrap();
        for path in ["/future", "/fields", "/flow", "/zoom", "/mode", "/null", "/text", "/none"] { assert_eq!(load(&file, path, &lock), None, "{path}"); }
        assert!(load(&file, "/good", &lock).is_some());
        // A save keeps every other record, even one this version cannot read.
        write(&file, "/new".into(), &ReadingView::Epub { flow: Flow::Paged }).unwrap();
        let stored: serde_json::Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(stored["/future"], future);
        assert!(load(&file, "/good", &lock).is_some());
        // An invalid view is never written.
        let bad = view(json!({"kind":"pdf","zoom":{"mode":"manual","basis":"fit-page","factor":90},"viewMode":"single","continuous":false}));
        assert!(write(&file, "/bad".into(), &bad).is_err());
    }

    #[test]
    fn a_damaged_file_opens_with_defaults_and_is_kept_aside_on_the_next_save() {
        let directory = TestDirectory::new();
        let file = directory.0.join("reading-views.json");
        let lock = Mutex::new(());
        for junk in ["{\"/a\":", "[]", ""] {
            std::fs::write(&file, junk).unwrap();
            assert_eq!(load(&file, "/a", &lock), None, "{junk:?}");
        }
        std::fs::write(&file, "{\"/a\":").unwrap();
        write(&file, "/a".into(), &ReadingView::Epub { flow: Flow::Paged }).unwrap();
        assert!(load(&file, "/a", &lock).is_some());
        let kept = std::fs::read_dir(&directory.0).unwrap().map(|entry| entry.unwrap().path())
            .find(|path| path.to_string_lossy().contains(".corrupt.")).expect("the damaged file is kept aside");
        assert_eq!(std::fs::read(kept).unwrap(), b"{\"/a\":");
    }

    #[test]
    fn views_and_positions_never_share_a_file_or_a_field() {
        let directory = TestDirectory::new();
        let (positions, views) = (directory.0.join("reading-positions.json"), directory.0.join("reading-views.json"));
        crate::write_position(&positions, "/a.pdf".into(), crate::StoredPosition::Pdf(crate::ReadingPosition { page: 3, offset: 0.5 })).unwrap();
        let before = std::fs::read(&positions).unwrap();
        write(&views, "/a.pdf".into(), &view(json!({"kind":"pdf","zoom":{"mode":"fit-page"},"viewMode":"single","continuous":true}))).unwrap();
        assert_eq!(std::fs::read(&positions).unwrap(), before);
        assert_eq!(before, br#"{"/a.pdf":{"page":3,"offset":0.5}}"#);
        for text in [r#"{"kind":"epub","flow":"paged","cfi":"epubcfi(/6/2)"}"#, r#"{"kind":"pdf","zoom":{"mode":"fit-page"},"viewMode":"single","continuous":true,"page":3}"#] {
            assert!(serde_json::from_str::<ReadingView>(text).is_err(), "a view with a position in it");
        }
    }
}
