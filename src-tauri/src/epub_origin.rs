//! Each EPUB reader page and its publication are served from `clio-epub://<host>/`,
//! one host per book, so every book has its own origin and storage, apart from
//! the shell's `tauri://localhost` and from other books (roadmap item 9B).
//!
//! The host only separates origins and keeps the path out of the URL; it is not
//! the security boundary. The boundary is the calling webview's label: a
//! request is served only to the reader webview of a live session of that host
//! (`route`). Publication sections render in `srcdoc` (or `blob:`) frames that
//! share the reader's origin; sanitization and the publication CSP stay the
//! in-book defence.
//!
//! Windows serves custom schemes as `http://<scheme>.localhost/`, with no room
//! for a per-book host, so there every book shares the one `clio-epub` origin
//! (still apart from the shell). Linux and macOS get a host per book.

use std::collections::HashMap;
use std::hash::{BuildHasher, Hasher, RandomState};
use std::sync::{Arc, OnceLock};
use tauri::http::{header, Request, Response, StatusCode};
use tauri::{Manager, Runtime, UriSchemeContext, UriSchemeResponder, Url};

use super::caller::Caller;
use super::epub_session::{Session, Sessions};

pub(crate) const SCHEME: &str = "clio-epub";

/// The reader page's Content Security Policy, sent as its response header.
/// The `<meta>` in `epub-reader.html` must be identical (tested on both sides).
/// `connect-src 'self'` lets the reader fetch its own `/publication`.
pub(crate) const READER_CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' blob:; img-src blob: data:; font-src blob: data:; connect-src 'self' ipc: http://ipc.localhost; frame-src blob: about:; child-src blob: about:; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";

const PAGE: &str = "epub-reader.html";

/// Two per-launch SipHash keys, random per process and kept in memory only.
fn launch_keys() -> &'static [RandomState; 2] {
    static KEYS: OnceLock<[RandomState; 2]> = OnceLock::new();
    KEYS.get_or_init(|| [RandomState::new(), RandomState::new()])
}

/// The host a book is served from for this launch: `b` and 32 lowercase hex
/// characters (a valid DNS label), keyed by the canonical path. The same book
/// keeps its host for the whole launch and gets a new one next launch, which
/// loses nothing because the reader stores nothing per origin.
pub(crate) fn book_host(canonical_path: &str) -> String {
    let [first, second] = launch_keys();
    let part = |keys: &RandomState, domain: &[u8]| {
        let mut hasher = keys.build_hasher();
        hasher.write(domain);
        hasher.write(canonical_path.as_bytes());
        hasher.finish()
    };
    format!("b{:016x}{:016x}", part(first, b"clio-epub-host-1\0"), part(second, b"clio-epub-host-2\0"))
}

/// The host requests for `book` arrive with at the protocol handler.
#[cfg(not(windows))]
fn request_host(book: &str) -> &str { book }
/// Windows: wry rewrites `http://clio-epub.localhost/` back to `clio-epub://localhost/`.
#[cfg(windows)]
fn request_host(_book: &str) -> &str { "localhost" }

/// The URL a reader webview is built with.
pub(crate) fn reader_url(host: &str, session_id: &str) -> Url {
    Url::parse(&format!("{SCHEME}://{}/{PAGE}?epubSession={session_id}", request_host(host))).expect("valid reader URL")
}

/// The reader URL as navigation events report it.
#[cfg(not(windows))]
pub(crate) fn navigated_reader_url(host: &str, session_id: &str) -> Url { reader_url(host, session_id) }
/// Windows: wry loads `clio-epub://localhost/` as `http://clio-epub.localhost/`.
#[cfg(windows)]
pub(crate) fn navigated_reader_url(_host: &str, session_id: &str) -> Url {
    Url::parse(&format!("http://{SCHEME}.localhost/{PAGE}?epubSession={session_id}")).expect("valid reader URL")
}

/// What the protocol handler does with one request.
#[derive(Debug)]
pub(crate) enum Route {
    Page,
    /// A built asset, by its file name under `/assets/`.
    Asset(String),
    Publication(Arc<[u8]>),
    Deny(StatusCode),
}

/// A built asset's file name: one path segment of at most 128 characters of
/// `[A-Za-z0-9._-]`, starting with a letter, digit or `_` (the bundler names
/// chunks of virtual modules `_<name>-<hash>.js`). No `/`, `\`, `%` or leading
/// dot, so no traversal and no encoded separators (in dev, Tauri joins the
/// path onto `dist/` as given). `tests/epub-reader-assets.test.ts` mirrors
/// this rule and checks every file the built reader page loads against it.
fn asset_name(name: &str) -> bool {
    name.len() <= 128
        && name.chars().next().is_some_and(|c| c.is_ascii_alphanumeric() || c == '_')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// Decides a request from the calling webview's label, the request's host,
/// method and path, and the live sessions. Pure, so it is tested without Tauri.
pub(crate) fn route(label: &str, host: &str, method: &str, path: &str, sessions: &HashMap<String, Session>) -> Route {
    let Caller::Reader(id) = Caller::from_label(label) else { return Route::Deny(StatusCode::FORBIDDEN) };
    let Some(session) = sessions.get(id) else { return Route::Deny(StatusCode::NOT_FOUND) };
    if request_host(session.host()) != host { return Route::Deny(StatusCode::FORBIDDEN) }
    if method != "GET" { return Route::Deny(StatusCode::METHOD_NOT_ALLOWED) }
    match path {
        "/epub-reader.html" => Route::Page,
        "/publication" => Route::Publication(Arc::clone(session.bytes())),
        _ => match path.strip_prefix("/assets/") {
            Some(name) if asset_name(name) => Route::Asset(name.to_owned()),
            _ => Route::Deny(StatusCode::NOT_FOUND),
        },
    }
}

fn content_type(name: &str) -> &'static str {
    match name.rsplit_once('.').map(|(_, extension)| extension) {
        Some("html") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("png") => "image/png",
        _ => "application/octet-stream",
    }
}

/// A built file by its asset key (`/epub-reader.html`, `/assets/<name>`).
/// In release, Tauri's resolver falls back to `index.html` for a missing path,
/// so only an exact embedded key is served. In dev it reads `dist/` from disk
/// and returns nothing for a missing file.
fn built_file<R: Runtime>(app: &tauri::AppHandle<R>, key: &str) -> Option<Vec<u8>> {
    let resolver = app.asset_resolver();
    #[cfg(not(dev))]
    if !resolver.iter().any(|(embedded, _)| embedded == key) { return None; }
    // Tauri's CSP header for this file is the shell's; the page gets READER_CSP.
    resolver.get(key.to_owned()).map(|asset| asset.bytes)
}

fn response(status: StatusCode) -> tauri::http::response::Builder {
    Response::builder().status(status)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header("Cross-Origin-Resource-Policy", "same-origin")
}

fn respond<R: Runtime>(app: &tauri::AppHandle<R>, route: Route) -> Response<Vec<u8>> {
    let denied = |status| response(status).body(Vec::new()).expect("valid response");
    match route {
        Route::Deny(status) => denied(status),
        Route::Publication(bytes) => response(StatusCode::OK)
            .header(header::CONTENT_TYPE, "application/epub+zip")
            .header(header::CACHE_CONTROL, "no-store")
            .body(bytes.to_vec()).expect("valid response"),
        Route::Page => match built_file(app, &format!("/{PAGE}")) {
            Some(bytes) => response(StatusCode::OK)
                .header(header::CONTENT_TYPE, content_type(PAGE))
                .header(header::CONTENT_SECURITY_POLICY, READER_CSP)
                .body(bytes).expect("valid response"),
            None => denied(StatusCode::NOT_FOUND),
        },
        Route::Asset(name) => match built_file(app, &format!("/assets/{name}")) {
            Some(bytes) => response(StatusCode::OK).header(header::CONTENT_TYPE, content_type(&name)).body(bytes).expect("valid response"),
            None => denied(StatusCode::NOT_FOUND),
        },
    }
}

/// The `clio-epub` protocol handler. Decides under the session lock (the bytes
/// are an `Arc` clone) and does the rest off the main thread.
pub(crate) fn serve<R: Runtime>(context: UriSchemeContext<'_, R>, request: Request<Vec<u8>>, responder: UriSchemeResponder) {
    let app = context.app_handle().clone();
    let label = context.webview_label().to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let uri = request.uri();
        let decided = match app.state::<Sessions>().0.lock() {
            Ok(sessions) => route(&label, uri.host().unwrap_or(""), request.method().as_str(), uri.path(), &sessions),
            Err(_) => Route::Deny(StatusCode::INTERNAL_SERVER_ERROR),
        };
        responder.respond(respond(&app, decided));
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_book_keeps_its_host_for_the_launch_and_books_differ() {
        let host = book_host("/books/a.epub");
        assert_eq!(host, book_host("/books/a.epub"));
        assert_ne!(host, book_host("/books/b.epub"));
        assert_ne!(host, book_host("/books/a.epub "));
        assert_ne!(book_host(""), book_host("/"));
    }

    #[test]
    fn a_host_is_a_dns_label_that_reveals_nothing_of_the_path() {
        for path in ["/home/reader/Books/Moby Dick.epub", "", "b0123456789abcdef", "/a", "/x/../y.epub"] {
            let host = book_host(path);
            assert_eq!(host.len(), 33, "{host}");
            assert!(host.len() <= 63);
            assert!(host.starts_with('b'));
            assert!(host.chars().all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c) || c == 'b'), "{host}");
            for part in path.split(['/', ' ', '.']).filter(|part| part.len() > 2) {
                assert!(!host.contains(&part.to_ascii_lowercase()), "{host} contains {part}");
            }
            assert_eq!(Url::parse(&format!("{SCHEME}://{host}/")).unwrap().host_str(), Some(host.as_str()));
        }
    }

    #[cfg(not(windows))]
    #[test]
    fn the_reader_url_names_the_book_host_and_session_only() {
        let url = reader_url("b0123456789abcdef0123456789abcdef", "7");
        assert_eq!(url.as_str(), "clio-epub://b0123456789abcdef0123456789abcdef/epub-reader.html?epubSession=7");
        assert_eq!(navigated_reader_url("b0123456789abcdef0123456789abcdef", "7"), url);
    }

    const HOST: &str = "b0123456789abcdef0123456789abcdef";
    const OTHER: &str = "bfedcba9876543210fedcba9876543210";

    fn live() -> HashMap<String, Session> {
        HashMap::from([
            ("7".to_owned(), Session::served_from(HOST, b"PK publication")),
            ("8".to_owned(), Session::served_from(OTHER, b"PK other")),
        ])
    }

    fn get(label: &str, host: &str, path: &str) -> Route { route(label, host, "GET", path, &live()) }

    fn denied(route: Route) -> Option<u16> { match route { Route::Deny(status) => Some(status.as_u16()), _ => None } }

    #[test]
    fn the_owning_reader_gets_its_page_assets_and_publication() {
        assert!(matches!(get("epub-7", HOST, "/epub-reader.html"), Route::Page));
        assert!(matches!(get("epub-7", HOST, "/assets/epubReader-C6H7qwYQ.js"), Route::Asset(name) if name == "epubReader-C6H7qwYQ.js"));
        assert!(matches!(get("epub-7", HOST, "/assets/FoliateReader-JVc-3Txv.css"), Route::Asset(_)));
        assert!(matches!(get("epub-7", HOST, "/assets/_plugin-x.js"), Route::Asset(name) if name == "_plugin-x.js"));
        match get("epub-7", HOST, "/publication") {
            Route::Publication(bytes) => assert_eq!(&*bytes, b"PK publication"),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn the_publication_is_shared_not_copied() {
        let sessions = live();
        let Route::Publication(bytes) = route("epub-7", HOST, "GET", "/publication", &sessions) else { panic!() };
        assert!(Arc::ptr_eq(&bytes, sessions["7"].bytes()));
    }

    #[test]
    fn any_other_caller_is_forbidden() {
        for label in ["main", "", "epub-", "epub", "Main", "workspace", "pdf-1", "xepub-7"] {
            assert_eq!(denied(get(label, HOST, "/publication")), Some(403), "{label:?}");
            assert_eq!(denied(get(label, HOST, "/epub-reader.html")), Some(403), "{label:?}");
        }
        // Another book's reader, asking for this book's host.
        assert_eq!(denied(get("epub-8", HOST, "/publication")), Some(403));
        assert_eq!(denied(get("epub-7", OTHER, "/publication")), Some(403));
        assert_eq!(denied(get("epub-7", "localhost", "/epub-reader.html")), Some(403));
        assert_eq!(denied(get("epub-7", "", "/epub-reader.html")), Some(403));
    }

    #[test]
    fn a_closed_session_is_not_found() {
        assert_eq!(denied(get("epub-9", HOST, "/publication")), Some(404));
        assert_eq!(denied(route("epub-7", HOST, "GET", "/publication", &HashMap::new())), Some(404));
    }

    #[test]
    fn only_get_is_allowed() {
        for method in ["POST", "PUT", "DELETE", "HEAD", "OPTIONS", "get"] {
            assert_eq!(denied(route("epub-7", HOST, method, "/publication", &live())), Some(405), "{method}");
        }
    }

    #[test]
    fn only_the_three_kinds_of_path_exist() {
        for path in [
            "/", "", "/index.html", "/epub-reader.html/", "/EPUB-READER.HTML", "/publication/", "/publication.epub",
            "/assets/", "/assets", "/assets/../index.html", "/assets/%2e%2e/x", "/assets/..%2findex.html",
            "/assets/a%2fb.js", "/assets/sub/x.js", "/assets/.hidden", "/assets/..", "/assets/a\\b.js",
            "/licenses/x", "/src/epub/main.tsx", "//assets/x.js", "/assets//x.js",
            "/assets/.x", "/assets/-x.js", "/assets/_/../x.js", "/assets/_%2fx.js",
        ] {
            assert_eq!(denied(get("epub-7", HOST, path)), Some(404), "{path:?}");
        }
    }

    /// The same samples as tests/epub-reader-assets.test.ts, so both sides agree.
    #[test]
    fn asset_names_follow_the_one_rule() {
        for name in ["epubReader-C6H7qwYQ.js", "_plugin-x.js", "a.b-c_d.css", "tts-LgGAA_mQ.js", &"a".repeat(128)] {
            assert!(asset_name(name), "{name:?}");
        }
        for name in [".x", "..", "a/b.js", "a%2fb.js", "a\\b.js", "", &"a".repeat(129), "-x.js", "a b.js", "a+b.js", "é.js"] {
            assert!(!asset_name(name), "{name:?}");
        }
    }

    #[test]
    fn content_types_match_what_the_reader_loads() {
        assert_eq!(content_type("epub-reader.html"), "text/html; charset=utf-8");
        assert_eq!(content_type("epubReader-C6H7qwYQ.js"), "text/javascript; charset=utf-8");
        assert_eq!(content_type("FoliateReader-JVc-3Txv.css"), "text/css; charset=utf-8");
        assert_eq!(content_type("unknown"), "application/octet-stream");
    }

    #[test]
    fn the_reader_page_meta_is_the_served_policy() {
        let html = include_str!("../../epub-reader.html");
        let meta = format!("<meta http-equiv=\"Content-Security-Policy\" content=\"{READER_CSP}\" />");
        assert_eq!(html.matches("Content-Security-Policy").count(), 1);
        assert!(html.contains(&meta), "epub-reader.html's CSP meta must equal READER_CSP");
    }
}
