//! One spare EPUB reader, started while the file picker is open.
//!
//! Starting a reader's web process takes about 250 ms of every open; the
//! picker is open for longer than that. The spare is a hidden webview in the
//! main window with its web process running and **nothing loaded**: WebKit
//! replaces the process of a webview that has shown any page (even a blank
//! one) when it goes to another origin, so a blank page would save nothing.
//!
//! Until it is sent to a book it has no authority. It holds a reader's label,
//! which capabilities match, so three things keep it out: it has no document,
//! every navigation is refused ([`Destination`]), and every command it could
//! send is refused ([`gated`]) besides having no session. It becomes that
//! book's reader once, with the same rules as any other, and is never a spare again.
//!
//! At most one exists: [`start`], [`take`] and [`end`] hold one lock across
//! building and closing. The shell ends it when the picker's open is over
//! without using it (cancelled, a PDF, a failure).
use std::collections::HashSet;
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Manager, Runtime, Url};

/// The spare's id, and where it will be sent.
pub(crate) struct Spare { pub(crate) id: String, pub(crate) destination: Destination }

#[derive(Default)]
pub struct SpareReader {
    slot: tauri::async_runtime::Mutex<Option<Spare>>,
    /// Labels of readers not yet sent to their book: they may call nothing.
    waiting: Waiting,
}

/// The address a spare is built with, always refused: asking for it starts the
/// web process and commits nothing.
pub(crate) fn nowhere() -> Url { Url::parse(&format!("{}://spare/", super::epub_origin::SCHEME)).expect("valid URL") }

type Waiting = Arc<Mutex<HashSet<String>>>;

/// The one page a reader may load, once known. A spare's is set when it is
/// taken; until then it may navigate nowhere.
#[derive(Clone, Default)]
pub(crate) struct Destination { page: Arc<OnceLock<Url>>, waiting: Option<(Waiting, String)> }

impl Destination {
    /// Of a reader built for its book.
    pub(crate) fn known(page: Url) -> Self { Destination { page: Arc::new(OnceLock::from(page)), waiting: None } }

    fn spare(waiting: &Waiting, label: String) -> Self {
        if let Ok(mut labels) = waiting.lock() { labels.insert(label.clone()); }
        Destination { page: Arc::default(), waiting: Some((Arc::clone(waiting), label)) }
    }

    /// Sends the reader to its book, once: false if it already has one.
    pub(crate) fn set(&self, page: Url) -> bool { self.page.set(page).is_ok() }

    pub(crate) fn page(&self) -> Option<&Url> { self.page.get() }

    /// The reader's navigation to its own page was accepted: it may call its commands.
    pub(crate) fn reached(&self) {
        if let Some((waiting, label)) = &self.waiting && let Ok(mut labels) = waiting.lock() { labels.remove(label); }
    }
}

/// Refuses every command from a reader not yet sent to its book, before the command runs.
pub(crate) fn gated<R: Runtime>(handler: impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static) -> impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static {
    move |invoke| {
        let webview = invoke.message.webview_ref();
        // A poisoned lock refuses readers rather than letting one through.
        let refused = super::caller::Caller::from_label(webview.label()).is_reader()
            && webview.state::<SpareReader>().waiting.lock().map_or(true, |labels| labels.contains(webview.label()));
        if refused { invoke.resolver.reject("This reader has no publication"); return true; }
        handler(invoke)
    }
}

/// Starts the spare with `build` (given its id and destination), unless there is one.
pub(crate) async fn start<R: Runtime, F: Future<Output = Result<(), String>>>(app: &AppHandle<R>, id: impl FnOnce() -> String, build: impl FnOnce(String, Destination) -> F) -> Result<(), String> {
    let state = app.state::<SpareReader>();
    let mut slot = state.slot.lock().await;
    if slot.is_some() { return Ok(()); }
    let id = id();
    let destination = Destination::spare(&state.waiting, format!("epub-{id}"));
    if let Err(error) = build(id.clone(), destination.clone()).await { destination.reached(); return Err(error); }
    *slot = Some(Spare { id, destination });
    Ok(())
}

/// The spare, for one book: it is no longer the spare.
pub(crate) async fn take<R: Runtime>(app: &AppHandle<R>) -> Option<Spare> {
    app.state::<SpareReader>().slot.lock().await.take()
}

/// Closes the spare, if it was not taken: `close` ends its web process and webview.
pub(crate) async fn end<R: Runtime>(app: &AppHandle<R>, close: impl FnOnce(&str)) {
    let state = app.state::<SpareReader>();
    let mut slot = state.slot.lock().await;
    if let Some(spare) = slot.take() { discard(&spare, close); }
}

/// Closes a spare that was taken and then not used.
pub(crate) fn discard(spare: &Spare, close: impl FnOnce(&str)) {
    close(&spare.id);
    // Its label is never used again; forgotten only once the webview is gone.
    spare.destination.reached();
}
