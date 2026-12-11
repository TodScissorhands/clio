//! The shell webview shows only Clio's own pages. A link in a document opens
//! in the system browser through the opener plugin; this guard is the backstop
//! if a navigation ever slips past the reader's click handling.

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

#[cfg(test)]
mod tests {
    use super::*;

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
