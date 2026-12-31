// Disposable acceptance binary only. Poll the trusted webviews (the shell and the
// EPUB reader hosted beside it, in one window) at their top level; never
// evaluate publication scripts or alter CSP, IPC permissions or authorization.
use tauri::Manager;
use webkit2gtk::WebViewExt;
pub fn install(app: &tauri::App) {
    let handle = app.handle().clone();
    let directory = std::path::PathBuf::from(std::env::var("CLIO_H1A_OBSERVATION").expect("test spool"));
    glib::timeout_add_local(std::time::Duration::from_millis(40), move || {
        for (label, webview) in handle.webviews() {
            let directory = directory.clone();
            let _ = webview.with_webview(move |platform| {
                let view = platform.inner();
                if let Ok(entries) = std::fs::read_dir(&directory) {
                    let prefix = format!("reply-{label}-");
                    for entry in entries.flatten() {
                        let name = entry.file_name().to_string_lossy().into_owned();
                        if name.starts_with(&prefix) && name.ends_with(".json") {
                            if let Ok(body) = std::fs::read_to_string(entry.path()) {
                                view.run_javascript(&format!("window.__h1aReply?.({body})"), None::<&webkit2gtk::gio::Cancellable>, |_| {});
                                let _ = std::fs::remove_file(entry.path());
                            }
                        }
                    }
                }
                let directory = directory.clone();
                let label = label.clone();
                view.run_javascript("JSON.stringify(window.__h1aOutbox?.splice(0) ?? [])", None::<&webkit2gtk::gio::Cancellable>, move |result| {
                    let Some(value) = result.ok().and_then(|r| r.js_value()) else { return };
                    let Ok(items) = serde_json::from_str::<Vec<serde_json::Value>>(&value.to_string()) else { return };
                    for item in items {
                        if let Some(id) = item["id"].as_u64() {
                            let path = directory.join(format!("request-{label}-{id}.json"));
                            let temporary = path.with_extension("tmp");
                            if std::fs::write(&temporary, item.to_string()).is_ok() { let _ = std::fs::rename(temporary, path); }
                        }
                    }
                });
            });
        }
        glib::ControlFlow::Continue
    });
}
