//! The desktop's own file picker, asked for through the xdg-desktop-portal
//! service (Linux). Clio does not know which picker answers. When none can,
//! [`pick_book_file`] says so and the shell asks again for the GTK dialog. That is
//! Clio's own, not the dialog plugin's (for other systems): the plugin's never
//! frees its GTK dialog, 1 MiB or more at each open.
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Webview};

/// The Clio windows that lost the focus since the picker was asked for.
#[derive(Default)]
pub struct FocusLosses(Mutex<HashSet<String>>);

impl FocusLosses {
    pub(crate) fn record(&self, label: &str) {
        if let Ok(mut lost) = self.0.lock() { lost.insert(label.into()); }
    }
}

#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum PickedFile {
    Picked { path: PathBuf },
    Cancelled,
    Unavailable,
}

/// Asks for a book: the desktop's picker, or with `dialog` the GTK dialog. The shell keeps this to one call at a time.
#[tauri::command]
pub async fn pick_book_file(app: AppHandle, webview: Webview, dialog: bool) -> Result<PickedFile, String> {
    super::caller::require_shell(super::caller::webview_label(&webview), "open the file picker")?;
    #[cfg(target_os = "linux")]
    return super::blocking_io(move || Ok(if dialog { gtk_dialog::pick(&app) } else { portal::pick(&app) })).await;
    #[cfg(not(target_os = "linux"))]
    { let _ = (app, dialog); Ok(PickedFile::Unavailable) }
}

#[cfg(target_os = "linux")]
mod gtk_dialog {
    use super::PickedFile;
    use gtk::prelude::*;
    use std::{cell::RefCell, rc::Rc, sync::mpsc};
    use tauri::{AppHandle, Runtime};

    /// Blocks its (worker) thread until the dialog, on the main thread, answers.
    pub(super) fn pick<R: Runtime>(app: &AppHandle<R>) -> PickedFile {
        let (answer, answered) = mpsc::channel();
        if let Err(error) = app.run_on_main_thread(move || show(answer)) {
            eprintln!("The file dialog did not open: {error}");
            return PickedFile::Unavailable;
        }
        answered.recv().unwrap_or(PickedFile::Cancelled)
    }

    fn show(answer: mpsc::Sender<PickedFile>) {
        let dialog = gtk::FileChooserNative::new(Some("Open a book"), gtk::Window::NONE, gtk::FileChooserAction::Open, None, None);
        let filter = gtk::FileFilter::new();
        filter.set_name(Some("Documents"));
        for pattern in ["*.pdf", "*.epub"] { filter.add_pattern(pattern); }
        dialog.add_filter(filter);
        // GTK holds no reference to a native dialog: this is the only one, and the answer drops it, which frees it.
        let held = Rc::new(RefCell::new(Some(dialog.clone())));
        dialog.connect_response(move |_, response| {
            let Some(dialog) = held.take() else { return };
            let path = (response == gtk::ResponseType::Accept).then(|| dialog.filename()).flatten();
            dialog.destroy();
            let _ = answer.send(path.map_or(PickedFile::Cancelled, |path| PickedFile::Picked { path }));
        });
        dialog.show();
    }
}

#[cfg(target_os = "linux")]
mod portal {
    use super::{FocusLosses, PickedFile};
    use gtk::gio::{self, prelude::*};
    use gtk::glib;
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};
    use tauri::{AppHandle, Manager, Runtime};

    const PORTAL: &str = "org.freedesktop.portal.Desktop";
    /// A desktop with no working picker behind the portal answers "ended" at once.
    /// The same code also means a cancel in some pickers, but no one cancels this fast.
    const NO_PICKER: Duration = Duration::from_millis(300);

    /// The portal's answer: 0 is a choice, 1 a cancel, 2 "ended in some other way".
    struct Response { code: u32, uri: Option<String>, elapsed: Duration }

    pub(super) fn pick<R: Runtime>(app: &AppHandle<R>) -> PickedFile {
        if let Ok(mut lost) = app.state::<FocusLosses>().0.lock() { lost.clear(); }
        let picked = ask().map_err(|error| error.to_string())
            .and_then(|response| choice(response.code, response.uri.as_deref(), response.elapsed, kept_focus(app)));
        picked.unwrap_or_else(|reason| {
            eprintln!("The desktop's file picker is unavailable: {reason}");
            PickedFile::Unavailable
        })
    }

    /// A Clio window has the focus and did not lose it since the request, so no
    /// picker window appeared. Any window counts, not only `main`: an EPUB in its
    /// own window hands the focus to `main` around the request, or keeps it when
    /// the compositor refuses that.
    fn kept_focus<R: Runtime>(app: &AppHandle<R>) -> bool {
        // Copied, so the lock is not held while the main thread answers.
        let Ok(lost) = app.state::<FocusLosses>().0.lock().map(|lost| lost.clone()) else { return false };
        app.windows().iter().any(|(label, window)| !lost.contains(label) && window.is_focused().unwrap_or(false))
    }

    /// Code 2 is a cancel in some pickers and a failed launch in others. Known
    /// limit: a terminal that opens and dies at once (its file manager is not
    /// installed) takes the focus, so it counts as a cancel.
    fn choice(code: u32, uri: Option<&str>, elapsed: Duration, kept_focus: bool) -> Result<PickedFile, String> {
        match (code, uri) {
            (0, Some(uri)) => gio::File::for_uri(uri).path()
                .map(|path| PickedFile::Picked { path }).ok_or_else(|| "not a local file".into()),
            (0 | 1, _) => Ok(PickedFile::Cancelled),
            _ if elapsed < NO_PICKER || kept_focus => Err("no picker answered".into()),
            _ => Ok(PickedFile::Cancelled),
        }
    }

    /// Blocks its (worker) thread until the picker answers. Signals arrive on this
    /// thread's own main context, so the application's main loop is not involved.
    fn ask() -> Result<Response, glib::Error> {
        let context = glib::MainContext::new();
        context.with_thread_default(|| {
            let bus = gio::bus_get_sync(gio::BusType::Session, gio::Cancellable::NONE)?;
            let token = format!("clio_{}", glib::monotonic_time());
            let sender = bus.unique_name().unwrap_or_default().trim_start_matches(':').replace('.', "_");
            let request = format!("/org/freedesktop/portal/desktop/request/{sender}/{token}");
            let answer: Arc<Mutex<Option<Response>>> = Arc::default();
            let started = Instant::now();
            // Subscribed before the call: the answer can come before the call returns.
            let slot = answer.clone();
            let response = bus.signal_subscribe(Some(PORTAL), Some("org.freedesktop.portal.Request"), Some("Response"),
                Some(&request), None, gio::DBusSignalFlags::NONE, move |_, _, _, _, _, body| {
                    let code = body.child_value(0).get::<u32>().unwrap_or(2);
                    let uris = glib::VariantDict::new(Some(&body.child_value(1))).lookup::<Vec<String>>("uris").ok().flatten();
                    *slot.lock().unwrap() = Some(Response { code, uri: uris.and_then(|uris| uris.into_iter().next()), elapsed: started.elapsed() });
                });
            let options = glib::VariantDict::new(None);
            options.insert("handle_token", &token);
            options.insert_value("filters", &vec![("Documents", vec![(0u32, "*.pdf"), (0u32, "*.epub")])].to_variant());
            let arguments = glib::Variant::tuple_from_iter(["".to_variant(), "Open a book".to_variant(), options.end()]);
            let called = bus.call_sync(Some(PORTAL), "/org/freedesktop/portal/desktop", "org.freedesktop.portal.FileChooser",
                "OpenFile", Some(&arguments), None, gio::DBusCallFlags::NONE, -1, gio::Cancellable::NONE);
            if called.is_ok() {
                // A portal that dies with the picker open would never answer: a cancel.
                let slot = answer.clone();
                let watch = gio::bus_watch_name_on_connection(&bus, PORTAL, gio::BusNameWatcherFlags::NONE, |_, _, _| {}, move |_, _| {
                    slot.lock().unwrap().get_or_insert(Response { code: 1, uri: None, elapsed: started.elapsed() });
                });
                while answer.lock().unwrap().is_none() { context.iteration(true); }
                gio::bus_unwatch_name(watch);
            }
            bus.signal_unsubscribe(response);
            called?;
            Ok(answer.lock().unwrap().take().unwrap_or(Response { code: 1, uri: None, elapsed: started.elapsed() }))
        }).expect("a new main context has no other owner")
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        const FAST: Duration = Duration::from_millis(299);
        const SLOW: Duration = NO_PICKER;

        fn picked(path: &str) -> Result<PickedFile, String> { Ok(PickedFile::Picked { path: path.into() }) }

        #[test]
        fn a_choice_is_a_local_path() {
            for kept in [true, false] {
                assert_eq!(choice(0, Some("file:///books/one.pdf"), FAST, kept), picked("/books/one.pdf"));
            }
            assert_eq!(choice(0, Some("file:///books/a%20caf%C3%A9%20%231.epub"), SLOW, false), picked("/books/a café #1.epub"));
            assert_eq!(choice(0, Some("https://example.com/one.pdf"), SLOW, false), Err("not a local file".into()));
        }

        #[test]
        fn a_cancel_or_a_choice_of_nothing_is_a_cancel() {
            for code in [0, 1] {
                for elapsed in [FAST, SLOW] { assert_eq!(choice(code, None, elapsed, true), Ok(PickedFile::Cancelled), "{code}"); }
            }
        }

        #[test]
        fn ended_some_other_way_is_a_cancel_only_if_a_picker_was_there() {
            let none = Err("no picker answered".to_string());
            assert_eq!(choice(2, None, FAST, false), none, "too fast for a person");
            assert_eq!(choice(2, None, FAST, true), none);
            assert_eq!(choice(2, None, SLOW, true), none, "no window took the focus");
            assert_eq!(choice(2, None, SLOW, false), Ok(PickedFile::Cancelled));
        }

        #[test]
        fn the_shell_reads_a_tagged_answer() {
            let json = |value| serde_json::to_string(&value).unwrap();
            assert_eq!(json(PickedFile::Picked { path: "/books/one.pdf".into() }), r#"{"status":"picked","path":"/books/one.pdf"}"#);
            assert_eq!(json(PickedFile::Cancelled), r#"{"status":"cancelled"}"#);
            assert_eq!(json(PickedFile::Unavailable), r#"{"status":"unavailable"}"#);
        }
    }
}
