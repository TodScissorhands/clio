//! The shell webview shows only Clio's own pages. A link in a document opens
//! in the system browser through the opener plugin; this guard is the backstop
//! if a navigation ever slips past the reader's click handling.
//!
//! An EPUB reader webview shows only its own book's reader page, loaded once.

use tauri::Url;

/// Whether the shell webview may navigate to `url`: the app's own origin
/// (`tauri://localhost`, or `http(s)://tauri.localhost` where the platform
/// serves it that way), the dev server origin in development builds, blob URLs
/// the app created and blank or srcdoc frames. Everything else is refused.
pub(crate) fn shell_navigation_allowed(url: &Url, dev_url: Option<&Url>) -> bool {
    match url.scheme() {
        "about" => matches!(url.path(), "blank" | "srcdoc"),
        // A blob URL carries the origin that created it.
        "blob" => Url::parse(url.path()).is_ok_and(|inner| inner.scheme() != "blob" && shell_navigation_allowed(&inner, dev_url)),
        "tauri" => url.host_str() == Some("localhost"),
        "http" | "https" => url.host_str() == Some("tauri.localhost")
            || dev_url.is_some_and(|dev| dev.origin() == url.origin()),
        _ => false,
    }
}

/// Whether an EPUB reader webview may navigate to `url`. `reader` is its own
/// page as navigation reports it (`epub_origin::navigated_reader_url`); it is
/// allowed exactly, and only as the first navigation (`first`), so a reload or
/// a return to it is refused. Frames may be blank or srcdoc frames (the
/// publication's sanitized sections) and `blob:` documents of the reader's own origin.
/// Everything else is refused: other books, the shell, the web.
pub(crate) fn reader_navigation_allowed(url: &Url, reader: &Url, first: bool) -> bool {
    match url.scheme() {
        "about" => matches!(url.path(), "blank" | "srcdoc"),
        // A blob URL carries the origin that created it. For non-special schemes
        // the url crate reports an opaque origin, so compare its parts.
        "blob" => Url::parse(url.path()).is_ok_and(|inner| inner.scheme() == reader.scheme()
            && inner.host_str() == reader.host_str()
            && inner.port_or_known_default() == reader.port_or_known_default()),
        _ => first && url == reader,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const READER: &str = "clio-epub://b0123456789abcdef0123456789abcdef/epub-reader.html?epubSession=7";

    fn reader_allows(url: &str, first: bool) -> bool {
        reader_navigation_allowed(&Url::parse(url).unwrap(), &Url::parse(READER).unwrap(), first)
    }

    #[test]
    fn a_reader_opens_its_own_page_once() {
        assert!(reader_allows(READER, true));
        assert!(!reader_allows(READER, false), "a second navigation to the page");
        for url in [
            "clio-epub://b0123456789abcdef0123456789abcdef/epub-reader.html?epubSession=8",
            "clio-epub://b0123456789abcdef0123456789abcdef/epub-reader.html",
            "clio-epub://b0123456789abcdef0123456789abcdef/epub-reader.html?epubSession=7#x",
            "clio-epub://b0123456789abcdef0123456789abcdef/publication",
            "clio-epub://bfedcba9876543210fedcba9876543210/epub-reader.html?epubSession=7",
            "tauri://localhost/epub-reader.html?epubSession=7",
            "tauri://localhost/",
            "http://tauri.localhost/epub-reader.html?epubSession=7",
            "https://example.com/",
            "http://localhost:1420/epub-reader.html?epubSession=7",
            "file:///etc/passwd",
            "data:text/html,<p>x</p>",
            "javascript:alert(1)",
        ] {
            assert!(!reader_allows(url, true), "{url} must be refused");
            assert!(!reader_allows(url, false), "{url} must be refused");
        }
    }

    #[test]
    fn a_reader_frames_only_its_own_blobs_and_blank_frames() {
        for first in [true, false] {
            assert!(reader_allows("blob:clio-epub://b0123456789abcdef0123456789abcdef/0b4c5b1e-2f5a-4c55-9d1f-6e7f4f1b2a3c", first));
            assert!(reader_allows("about:blank", first));
            assert!(reader_allows("about:srcdoc", first));
            for url in [
                "blob:clio-epub://bfedcba9876543210fedcba9876543210/0b4c5b1e-2f5a-4c55-9d1f-6e7f4f1b2a3c",
                "blob:tauri://localhost/0b4c5b1e-2f5a-4c55-9d1f-6e7f4f1b2a3c",
                "blob:https://example.com/0b4c5b1e-2f5a-4c55-9d1f-6e7f4f1b2a3c",
                "blob:blob:clio-epub://b0123456789abcdef0123456789abcdef/x",
                "blob:null/0b4c5b1e",
                "about:config",
            ] {
                assert!(!reader_allows(url, first), "{url} must be refused");
            }
        }
    }

    fn allowed(url: &str, dev: Option<&str>) -> bool {
        let dev = dev.map(|dev| Url::parse(dev).unwrap());
        shell_navigation_allowed(&Url::parse(url).unwrap(), dev.as_ref())
    }

    #[test]
    fn app_pages_are_allowed() {
        assert!(allowed("tauri://localhost/", None));
        assert!(allowed("tauri://localhost/index.html#page", None));
        assert!(allowed("http://tauri.localhost/index.html", None));
        assert!(allowed("https://tauri.localhost/", None));
        assert!(allowed("blob:tauri://localhost/0b4c5b1e-2f5a-4c55-9d1f-6e7f4f1b2a3c", None));
        assert!(allowed("about:blank", None));
        assert!(allowed("about:srcdoc", None));
    }

    #[test]
    fn the_dev_server_is_allowed_only_when_given() {
        assert!(allowed("http://localhost:1420/", Some("http://localhost:1420")));
        assert!(allowed("http://localhost:1420/index.html", Some("http://localhost:1420/")));
        assert!(!allowed("http://localhost:1420/", None));
        assert!(!allowed("http://localhost:1421/", Some("http://localhost:1420")));
        assert!(!allowed("https://localhost:1420/", Some("http://localhost:1420")));
    }

    #[test]
    fn links_out_of_the_app_are_refused() {
        for url in [
            "https://example.com/",
            "http://example.com/tauri.localhost",
            "https://tauri.localhost.example.com/",
            "tauri://example.com/",
            "file:///etc/passwd",
            "mailto:someone@example.com",
            "javascript:alert(1)",
            "data:text/html,<p>x</p>",
            "blob:https://example.com/0b4c5b1e-2f5a-4c55-9d1f-6e7f4f1b2a3c",
            "blob:blob:tauri://localhost/x",
            "about:config",
            "ftp://example.com/",
        ] {
            assert!(!allowed(url, Some("http://localhost:1420")), "{url} must be refused");
        }
    }
}
