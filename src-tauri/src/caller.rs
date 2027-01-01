//! Who is calling a command.
//!
//! Authorization follows the calling **webview's** label, never its hosting
//! window's: Tauri grants a capability when either label matches, so a child
//! webview inside `main` must not inherit the shell's authority (roadmap item 9).
//! Capabilities match on `webviews` only for the same reason.
//!
//! The rule every command follows (item 9C):
//! - it takes the calling `Webview`, never the `WebviewWindow`, so a webview
//!   hosted inside another window can call it, and it authorizes with
//!   [`webview_label`] only;
//! - a shell command is listed only in the `default` capability and also calls
//!   [`require_shell`] in Rust (a test in `lib.rs` enforces it);
//! - a reader command is listed only in the `epub-reader` capability and also
//!   checks the session id through [`Caller::is_reader_of`].
use tauri::{Runtime, Webview};

/// The privileged shell's webview label.
pub(crate) const SHELL: &str = "main";
const READER_PREFIX: &str = "epub-";

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Caller<'a> {
    /// The application shell.
    Shell,
    /// The EPUB reader webview for one publication session.
    Reader(&'a str),
    /// Anything else: no authority.
    Other,
}

impl<'a> Caller<'a> {
    pub(crate) fn from_label(label: &'a str) -> Self {
        if label == SHELL { return Caller::Shell; }
        match label.strip_prefix(READER_PREFIX) {
            Some(id) if !id.is_empty() => Caller::Reader(id),
            _ => Caller::Other,
        }
    }

    pub(crate) fn is_shell(&self) -> bool { matches!(self, Caller::Shell) }

    /// True for the reader webview of any session.
    pub(crate) fn is_reader(&self) -> bool { matches!(self, Caller::Reader(_)) }

    /// True only for the reader webview of session `id`.
    pub(crate) fn is_reader_of(&self, id: &str) -> bool { matches!(self, Caller::Reader(own) if *own == id) }
}

/// The calling webview's label, never its hosting window's: the one value
/// every command authorizes with. Taking the `Webview` itself also accepts a
/// child webview hosted inside another window.
pub(crate) fn webview_label<R: Runtime>(webview: &Webview<R>) -> &str {
    webview.label()
}

/// Shell-only commands: an error naming `action` for any other caller.
pub(crate) fn require_shell(label: &str, action: &str) -> Result<(), String> {
    if Caller::from_label(label).is_shell() { Ok(()) } else { Err(format!("Only the shell may {action}")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_map_to_exactly_one_caller() {
        assert_eq!(Caller::from_label("main"), Caller::Shell);
        assert_eq!(Caller::from_label("epub-7"), Caller::Reader("7"));
        for other in ["", "Main", "main ", "main-2", "epub-", "epub", "pdf-1", "workspace", "xepub-1"] {
            assert_eq!(Caller::from_label(other), Caller::Other, "{other:?}");
        }
    }

    #[test]
    fn a_reader_is_authorized_only_for_its_own_session() {
        let reader = Caller::from_label("epub-7");
        assert!(reader.is_reader_of("7"));
        assert!(!reader.is_reader_of("70"));
        assert!(!reader.is_reader_of(""));
        assert!(!reader.is_shell());
        assert!(!Caller::from_label("main").is_reader_of("main"));
        assert!(!Caller::from_label("epub-").is_reader_of(""));
    }

    #[test]
    fn only_reader_labels_are_readers() {
        // The labels a reader hosted as a child webview inside `main` would carry
        // are the same as the reader's own: the label alone decides.
        assert!(Caller::from_label("epub-7").is_reader());
        for other in ["main", "epub-", "epub", "xepub-1", "Epub-1", "", "main/epub-1"] {
            assert!(!Caller::from_label(other).is_reader(), "{other:?}");
        }
        assert!(!Caller::from_label("main").is_reader());
    }

    fn capability(json: &str) -> serde_json::Map<String, serde_json::Value> {
        serde_json::from_str::<serde_json::Value>(json).unwrap().as_object().unwrap().clone()
    }

    fn strings(value: &serde_json::Value) -> Vec<&str> {
        value.as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect()
    }

    #[test]
    fn capabilities_match_webview_labels_only_with_exact_permissions() {
        // Tauri grants a capability when the window OR the webview label matches;
        // a `windows` entry would hand a hosted child webview its window's authority.
        let shell = capability(include_str!("../capabilities/default.json"));
        let reader = capability(include_str!("../capabilities/epub-reader.json"));
        let allowed_keys = ["$schema", "identifier", "description", "webviews", "permissions"];
        for (cap, label) in [(&shell, "main"), (&reader, "epub-*")] {
            for key in cap.keys() { assert!(allowed_keys.contains(&key.as_str()), "unexpected capability key {key}"); }
            assert_eq!(strings(&cap["webviews"]), [label]);
        }
        assert_eq!(strings(&shell["permissions"]), [
            "allow-canonicalize-pdf-path", "allow-activate-pdf-bookmarks", "allow-retire-pdf-bookmarks",
            "allow-pdf-bookmarks", "allow-pdf-highlights", "allow-read-pdf-file",
            "allow-load-settings", "allow-save-settings", "allow-migrate-local-settings",
            "allow-canonicalize-epub-path", "allow-read-epub-file",
            "allow-load-reading-position", "allow-save-reading-position",
            // How a PDF was last shown, apart from its position.
            "allow-load-reading-view", "allow-save-reading-view",
            "allow-load-epub-reading-position", "allow-save-epub-reading-position",
            "allow-create-epub-session", "allow-commit-epub-session", "allow-retire-epub-session",
            "allow-begin-epub-acquisition",
            // The file picker opened or its open ended: one empty reader starts, or goes.
            "allow-spare-epub-reader",
            // The desktop's own file picker; `dialog:allow-open` is the fallback.
            "allow-pick-book-file",
            // The shell chooses what the main window shows: itself or a hosted reader.
            "allow-show-main-view",
            // A picture of an EPUB tab's page, shown while it wakes (as a PDF tab's).
            "allow-capture-epub-tab",
            // The offline dictionary, for PDFs.
            "allow-look-up-word",
            // One yes or no, for the idle art.
            "allow-on-battery",
            "core:default", "core:window:allow-set-title",
            // The idle screen colours the shell window and webview behind its art.
            "core:window:allow-set-background-color", "core:webview:allow-set-webview-background-color",
            "opener:default", "dialog:allow-open",
        ]);
        assert_eq!(strings(&reader["permissions"]), [
            "allow-epub-bookmarks", "allow-epub-highlights",
            "allow-ready-epub-session", "allow-request-epub-open",
            // A reader hosted in main forwards tab keys to the shell (EPUB tabs).
            "allow-forward-epub-tab-event",
            "allow-load-epub-session-position", "allow-save-epub-session-position",
            // Its own book's view (Paged or Continuous), nothing else.
            "allow-save-epub-session-view", "allow-save-epub-session-preferences",
            "allow-save-epub-session-chrome", "allow-load-epub-session-chrome", "allow-close-epub-session",
            // The offline dictionary: a short text in, public dictionary text back.
            "allow-look-up-epub-word",
        ]);
        // No permission is granted to both, and no reader command reaches the shell.
        let shell_permissions = strings(&shell["permissions"]);
        for permission in strings(&reader["permissions"]) {
            assert!(!shell_permissions.contains(&permission), "{permission} is in both capabilities");
        }
        for permission in strings(&reader["permissions"]) {
            assert!(permission.starts_with("allow-") && !permission.contains(':'), "{permission}: the reader gets no plugin or core permission");
        }
        // The reader pattern must never cover the shell, and vice versa.
        assert_eq!(Caller::from_label(SHELL), Caller::Shell);
        assert!(!SHELL.starts_with(READER_PREFIX));
    }

    #[test]
    fn only_the_shell_passes_shell_checks() {
        assert!(require_shell("main", "open publications").is_ok());
        assert_eq!(require_shell("epub-1", "open publications").unwrap_err(), "Only the shell may open publications");
        assert!(require_shell("", "x").is_err());
        assert!(require_shell("main-child", "x").is_err());
        // A reader hosted inside `main` keeps its own label and gets no shell authority.
        for label in ["epub-1", "epub-", "main ", "Main"] { assert!(require_shell(label, "read PDF files").is_err(), "{label:?}"); }
    }
}
