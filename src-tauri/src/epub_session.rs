use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime, State, Webview, WebviewWindowBuilder, WebviewUrl};
use tauri::ipc::{Channel, JavaScriptChannelId};
use super::spare_reader::{self, Destination};

#[derive(Default)]
pub struct Sessions(pub Arc<Mutex<HashMap<String, Session>>>);
pub(crate) struct Session {
    path: String,
    /// What the stores have this book's data under (books.rs): never sent to a webview.
    key: String,
    bytes: Arc<[u8]>,
    ready: Option<std::sync::mpsc::Sender<Result<(), String>>>,
    generation: u64,
    committed: bool,
    /// The reader's lifecycle channel, registered by ready_epub_session:
    /// "committed" once the shell commits the session (R3), "retire" to drain
    /// pending saves and close its own session (R5), and in the main window
    /// "shown:<token>" (it is about to be swapped in: it answers with
    /// `TabEvent::Ready` carrying the token) and "whisper".
    lifecycle: Option<Channel<String>>,
    /// A validated ReaderSnapshot the shell handed over with this session;
    /// delivered only to this session's reader by load_epub_session_position.
    snapshot: Option<serde_json::Value>,
    /// This book's `clio-epub://` host (`epub_origin::book_host` of its
    /// canonical path): its reader page and publication are served there, to
    /// this session's reader only. Sessions of the same book share it.
    host: String,
}

impl Session {
    /// The host this session's reader is served from.
    pub(crate) fn host(&self) -> &str { &self.host }
    /// The publication bytes, shared: callers clone the `Arc`, never the bytes.
    pub(crate) fn bytes(&self) -> &Arc<[u8]> { &self.bytes }

    /// A committed session of `host` holding `bytes`, for the protocol tests.
    #[cfg(test)]
    pub(crate) fn served_from(host: &str, bytes: &[u8]) -> Self {
        Session { path: "/book.epub".into(), key: "/book.epub".into(), bytes: Arc::from(bytes), ready: None, generation: 1, committed: true, lifecycle: None, snapshot: None, host: host.into() }
    }
}

/// Snapshots deposited by readers that closed themselves (close_epub_session),
/// keyed by session id. Only the shell takes them, through retire_epub_session.
#[derive(Default)]
pub struct RetiredSnapshots(pub Mutex<HashMap<String, serde_json::Value>>);
/// Bounds retained snapshots if the shell never collects them.
const MAX_RETIRED_SNAPSHOTS: usize = 8;
/// Matches MAX_SNAPSHOT_BYTES in src/reader/snapshot.ts.
const MAX_SNAPSHOT_BYTES: usize = 16 * 1024;
const MAX_SNAPSHOT_TEXT: usize = 1024;
const AUTHORITY_KEYS: [&str; 10] = ["path", "canonicalPath", "file", "url", "uri", "sessionId", "session", "nativeId", "lease", "generation"];

fn has_authority(value: &serde_json::Value, depth: usize) -> bool {
    if depth > 8 { return true; }
    match value {
        serde_json::Value::Array(items) => items.iter().any(|item| has_authority(item, depth + 1)),
        serde_json::Value::Object(map) => map.iter().any(|(key, item)| AUTHORITY_KEYS.contains(&key.as_str()) || has_authority(item, depth + 1)),
        _ => false,
    }
}

/// The saved-location CFI pattern the reader accepts: /^epubcfi\(.+\)$/ (no line terminators).
fn is_saved_location_cfi(cfi: &str) -> bool {
    cfi.len() <= MAX_SNAPSHOT_TEXT && cfi.len() > "epubcfi()".len() && cfi.starts_with("epubcfi(") && cfi.ends_with(')')
        && !cfi.contains(['\n', '\r', '\u{2028}', '\u{2029}'])
}

/// Caps and validates an EPUB ReaderSnapshot. The reader re-parses it strictly;
/// this keeps oversized, authority-bearing or non-EPUB data out of native state.
fn validate_epub_snapshot(value: serde_json::Value) -> Result<serde_json::Value, String> {
    if serde_json::to_vec(&value).map_err(|e| e.to_string())?.len() > MAX_SNAPSHOT_BYTES { return Err("EPUB snapshot too large".into()); }
    if has_authority(&value, 0) { return Err("EPUB snapshot names a document or session".into()); }
    let position = value.get("position");
    let valid = value.get("version").and_then(|v| v.as_u64()) == Some(1)
        && value.get("format").and_then(|v| v.as_str()) == Some("epub")
        && position.and_then(|p| p.get("kind")).and_then(|v| v.as_str()) == Some("epub")
        && position.and_then(|p| p.get("cfiModel")).and_then(|v| v.as_str()) == Some("foliate-html-v1")
        && position.and_then(|p| p.get("cfi")).and_then(|v| v.as_str()).is_some_and(is_saved_location_cfi)
        && value.get("view").and_then(|v| v.get("kind")).and_then(|v| v.as_str()) == Some("epub");
    if valid { Ok(value) } else { Err("Invalid EPUB snapshot".into()) }
}

fn deposit_snapshot(store: &RetiredSnapshots, id: &str, snapshot: Option<serde_json::Value>) -> Result<(), String> {
    let Some(snapshot) = snapshot else { return Ok(()) };
    let snapshot = validate_epub_snapshot(snapshot)?;
    let mut retired = store.0.lock().map_err(|e| e.to_string())?;
    if retired.len() >= MAX_RETIRED_SNAPSHOTS && !retired.contains_key(id) { return Err("Too many uncollected EPUB snapshots".into()); }
    retired.insert(id.to_owned(), snapshot);
    Ok(())
}

/// Hands a retired reader's snapshot to the shell, once.
fn collect_snapshot(store: &RetiredSnapshots, id: &str) -> Result<Option<serde_json::Value>, String> {
    Ok(store.0.lock().map_err(|e| e.to_string())?.remove(id))
}
static NEXT_SESSION: AtomicU64 = AtomicU64::new(1);
pub(crate) static OPEN_GENERATION: AtomicU64 = AtomicU64::new(0);

fn cancel_pending(state: &mut HashMap<String, Session>) -> Vec<String> {
    let ids: Vec<_> = state.iter().filter(|(_, session)| !session.committed).map(|(id, _)| id.clone()).collect();
    for id in &ids { state.remove(id); }
    ids
}

/// The labels of `labels` that name a reader webview (`Caller::Reader`), in
/// order. `epub-` with no id, or anything else, is not a reader.
fn reader_labels<'a>(labels: impl Iterator<Item = &'a str>) -> Vec<&'a str> {
    labels.filter(|label| super::caller::Caller::from_label(label).is_reader()).collect()
}

/// The reader webview of session `id`, if it is open, in its own window or
/// hosted inside another. Looked up by webview label (`get_webview`):
/// `get_webview_window` finds nothing once a window holds a second webview.
fn reader_webview<R: Runtime>(app: &AppHandle<R>, id: &str) -> Option<Webview<R>> {
    let label = format!("epub-{id}");
    if !super::caller::Caller::from_label(&label).is_reader() { return None; }
    app.get_webview(&label)
}

/// Every open reader webview, wherever it is hosted (see [`reader_webview`]).
fn reader_webviews<R: Runtime>(app: &AppHandle<R>) -> Vec<Webview<R>> {
    let webviews = app.webviews();
    reader_labels(webviews.keys().map(String::as_str)).into_iter()
        .filter_map(|label| webviews.get(label)).cloned().collect()
}

/// Events for the shell go to its webview by label. Delivery does not depend
/// on it (a JS `listen` with the default `Any` target receives every event);
/// what keeps them from a reader is that the reader capability grants no
/// event permission, so a reader cannot listen at all.
fn shell_target() -> EventTarget {
    EventTarget::webview(super::caller::SHELL)
}

/// The page colour of each EPUB document theme, mirroring the backgrounds of
/// `DOCUMENT_THEMES` in `src/reader/appearance.ts` (Original: the white
/// backdrop the reader puts behind transparent publisher pages). A reader
/// webview is built with its theme's colour, so the frames before its page
/// paints are that colour, never WebKit's default white.
const THEME_BACKDROPS: [(&str, [u8; 3]); 8] = [
    ("original", [0xFF, 0xFF, 0xFF]), ("light", [0xFF, 0xFF, 0xFF]), ("dark", [0x1E, 0x1E, 0x1E]),
    ("sepia", [0xFB, 0xF0, 0xD9]), ("zathura-dark", [0x14, 0x16, 0x1B]), ("gruvbox-dark", [0x28, 0x28, 0x28]),
    ("solarized-dark", [0x00, 0x2B, 0x36]), ("rose-pine-dawn", [0xFA, 0xF4, 0xED]),
];

/// The colour a reader webview is built with for the stored EPUB preferences.
fn reader_backdrop(preferences: &serde_json::Value) -> tauri::window::Color {
    let theme = preferences.get("theme").and_then(|theme| theme.as_str()).unwrap_or("original");
    let [red, green, blue] = THEME_BACKDROPS.iter().find(|(id, _)| *id == theme).map_or([0xFF; 3], |(_, rgb)| *rgb);
    tauri::window::Color(red, green, blue, 0xFF)
}

/// Where a reader lives (`workspace.epubPlacement`, passed by the shell for
/// each open): its own window, or a webview inside the main window. This is
/// the one place that decides it; the reader's label, origin and authority
/// are the same either way.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Placement { Window, Main }

impl Placement {
    /// The shell's `placement` argument: absent or `window` is today's own window.
    fn parse(value: Option<&str>) -> Result<Self, String> {
        match value {
            None | Some("window") => Ok(Placement::Window),
            Some("main") => Ok(Placement::Main),
            Some(_) => Err("Invalid EPUB placement".into()),
        }
    }
}

/// The open readers by session id and where each lives, each until its one
/// cleanup ([`reader_closed`]).
#[derive(Default)]
pub struct Readers(pub Mutex<HashMap<String, Placement>>);

/// Takes `id` out of the open readers: its placement the first time, then nothing.
fn take_reader(readers: &Readers, id: &str) -> Option<Placement> {
    readers.0.lock().ok().and_then(|mut open| open.remove(id))
}

fn placement_of<R: Runtime>(app: &AppHandle<R>, id: &str) -> Option<Placement> {
    app.state::<Readers>().0.lock().ok().and_then(|open| open.get(id).copied())
}

/// The session ended: what it could undo (bookmarks, highlights) goes with it.
fn forget_undo<R: Runtime>(app: &AppHandle<R>, id: &str) -> Result<(), String> {
    super::highlights::forget_undo(&app.state::<super::bookmarks::Bookmarks>(), &app.state::<super::highlights::Highlights>(), id)
}

/// The one cleanup for a reader that is gone, whichever way it closed: its
/// session and bookmark undo state go, and the shell is told (it then asks for
/// what its tabs need, with `show_main_view`). What the main window shows does
/// not change here: a hosted reader on screen stays as the last picture until
/// the swap ([`close_reader`]). Runs once per reader: a reader in its own
/// window calls it from the window's `Destroyed` event; a webview hosted inside
/// another window has no such event, so [`close_reader`] calls it.
fn reader_closed<R: Runtime>(app: &AppHandle<R>, id: &str) {
    if take_reader(&app.state::<Readers>(), id).is_none() { return; }
    if let Ok(mut sessions) = app.state::<Sessions>().0.lock() { sessions.remove(id); }
    let _ = forget_undo(app, id);
    let _ = app.emit_to(shell_target(), "epub-session-closed", id);
}

/// The webview `show_main_view` shows for `target`: the shell (none), or the
/// reader of a session hosted in the main window. A reader in its own window,
/// a closed session or a malformed id is refused.
fn main_view<R: Runtime>(app: &AppHandle<R>, target: Option<&str>) -> Result<Webview<R>, String> {
    let Some(id) = target else { return app.get_webview(super::caller::SHELL).ok_or_else(|| "Missing application shell".into()) };
    if placement_of(app, id) != Some(Placement::Main) { return Err("No such reader in the main window".into()); }
    reader_webview(app, id).ok_or_else(|| "No such reader in the main window".into())
}

/// The shell decides what the main window shows: itself (no target), one of
/// its hosted readers, or itself over that reader (`chrome`: tab chrome or an
/// error over an EPUB). Each change is one swap (`main_view.rs`): what is on
/// screen stays until the next is ready. `request` numbers the shell's
/// requests; `ready` says the shell drew what request `request` asked for.
/// With `whisper` the reader whispers its full title once it is on screen (a
/// switch made with no tab list showing). `keys` are keys pressed while the
/// shell showed the tab's picture (it was waking): they go to that reader,
/// in order, only if it is the one on screen alone (otherwise refused).
/// `footer` only sets how tall the shell's footer over a reader is, in CSS
/// pixels (0 while the reader shows its own): the shell takes the pointer there.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn show_main_view(app: AppHandle, webview: Webview, target: Option<String>, whisper: Option<bool>, chrome: Option<bool>, request: u64, ready: Option<bool>, keys: Option<Vec<QueuedKey>>, footer: Option<u32>) -> Result<(), String> {
    super::caller::require_shell(super::caller::webview_label(&webview), "choose what the main window shows")?;
    drop(main_view(&app, target.as_deref())?);
    // The height of the shell's footer over a reader; nothing else changes.
    if let Some(footer) = footer { return super::main_view::set_footer(&app, footer); }
    if let Some(keys) = keys.filter(|keys| !keys.is_empty()) {
        let id = target.as_deref().ok_or("Keys go to a reader")?;
        if keys.len() > MAX_QUEUED_KEYS || keys.iter().any(|key| !key.valid()) { return Err("Invalid keys".into()); }
        if !super::main_view::on_screen(&app, id) { return Err("That reader is not on screen".into()); }
        let channel = app.state::<Sessions>().0.lock().ok().and_then(|state| lifecycle_of(&state, id)).ok_or("Closed EPUB session")?;
        let keys = serde_json::to_string(&keys).map_err(|e| e.to_string())?;
        return channel.send(format!("keys:{keys}")).map_err(|e| e.to_string());
    }
    let next = match target {
        None => super::main_view::Screen::Shell,
        Some(session) if chrome == Some(true) => super::main_view::Screen::Chrome { session },
        Some(session) => super::main_view::Screen::Reader { session },
    };
    super::main_view::shell_request(&app, request, next, whisper == Some(true), ready == Some(true));
    Ok(())
}

/// The lifecycle channel of committed reader `id`, if it has one.
fn lifecycle_of(state: &HashMap<String, Session>, id: &str) -> Option<Channel<String>> {
    state.get(id).filter(|session| session.committed).and_then(|session| session.lifecycle.clone())
}

/// Tells a committed reader it is about to be swapped in: it answers, two
/// frames later, with `TabEvent::Ready` carrying `token`.
fn tell_shown_in(state: &HashMap<String, Session>, id: &str, token: u64) {
    if let Some(channel) = lifecycle_of(state, id) { let _ = channel.send(format!("shown:{token}")); }
}

pub(crate) fn tell_shown<R: Runtime>(app: &AppHandle<R>, id: &str, token: u64) {
    if let Ok(state) = app.state::<Sessions>().0.lock() { tell_shown_in(&state, id, token); }
}

/// Tells a reader now on screen to whisper its full title.
pub(crate) fn tell_whisper<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let channel = app.state::<Sessions>().0.lock().ok().and_then(|state| lifecycle_of(&state, id));
    if let Some(channel) = channel { let _ = channel.send("whisper".into()); }
}

/// At most this many keys pressed while a waking tab's picture showed are passed on.
const MAX_QUEUED_KEYS: usize = 64;

/// A key pressed while the shell showed a waking EPUB tab's picture, passed on
/// to its reader once it is on screen. A closed shape: the key and code as
/// the browser named them (short, printable) and the modifiers.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct QueuedKey {
    key: String,
    code: String,
    shift_key: bool,
    ctrl_key: bool,
    alt_key: bool,
    meta_key: bool,
}

impl QueuedKey {
    fn valid(&self) -> bool {
        let short = |text: &str| !text.is_empty() && text.chars().count() <= 32 && !text.chars().any(char::is_control);
        short(&self.key) && (self.code.is_empty() || short(&self.code))
    }
}

/// A closed reader kept on screen until the swap: now it goes.
pub(crate) fn end_kept_reader<R: Runtime>(app: &AppHandle<R>, id: &str) {
    if let Some(reader) = reader_webview(app, id) {
        end_web_process(&reader);
        let _ = reader.close();
    }
    super::main_view::forget(app, id);
}

/// A picture of an EPUB tab's page, for the shell to show while the tab wakes
/// (as a sleeping PDF tab's picture): the reader webview's visible area as
/// RGBA pixels, rows packed, after an 8-byte header of width and height (u32,
/// little-endian). Shell only; only a reader hosted in the main window. With
/// `thumb`, its Ctrl+Tab tile instead (an EPUB with no cover): the full width
/// from the top, cut at the tile's aspect above the footer, shrunk by
/// averaging to the tile's size (`shrink`).
#[tauri::command]
pub async fn capture_epub_tab(app: AppHandle, webview: Webview, session_id: String, thumb: Option<Thumb>) -> Result<tauri::ipc::Response, String> {
    super::caller::require_shell(super::caller::webview_label(&webview), "capture EPUB tabs")?;
    if thumb.as_ref().is_some_and(|thumb| !thumb.valid()) { return Err("Invalid tile size".into()); }
    let reader = main_view(&app, Some(&session_id))?;
    capture(reader, thumb).await.map(tauri::ipc::Response::new)
}

/// A tile's size in image pixels, and the share of the window's height
/// (thousandths) its footer takes at the bottom, left out of the picture.
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Thumb { width: u32, height: u32, skip_bottom: u32 }

impl Thumb {
    const MAX_SIDE: u32 = 1024;
    fn valid(&self) -> bool {
        (1..=Self::MAX_SIDE).contains(&self.width) && (1..=Self::MAX_SIDE).contains(&self.height) && self.skip_bottom <= 500
    }
}

#[cfg(target_os = "linux")]
async fn capture<R: Runtime>(reader: Webview<R>, thumb: Option<Thumb>) -> Result<Vec<u8>, String> {
    let (sender, receiver) = std::sync::mpsc::channel::<Result<Vec<u8>, String>>();
    reader.with_webview(move |platform| {
        use webkit2gtk::{SnapshotOptions, SnapshotRegion, WebViewExt};
        platform.inner().snapshot(SnapshotRegion::Visible, SnapshotOptions::NONE, None::<&gtk::gio::Cancellable>, move |result| {
            let pixels = result.map_err(|e| e.to_string()).and_then(|surface| {
                let mut image = gtk::cairo::ImageSurface::try_from(surface).map_err(|_| "Not an image surface".to_string())?;
                image.flush();
                let (width, height, stride) = (image.width(), image.height(), image.stride());
                if image.format() != gtk::cairo::Format::ARgb32 || width <= 0 || height <= 0 { return Err("Unexpected picture format".into()); }
                let data = image.data().map_err(|e| e.to_string())?;
                Ok(match &thumb {
                    Some(thumb) => shrink(&data, width as usize, height as usize, stride as usize, thumb),
                    None => rgba(&data, width as usize, height as usize, stride as usize),
                })
            });
            let _ = sender.send(pixels);
        });
    }).map_err(|e| e.to_string())?;
    super::blocking_io(move || receiver.recv_timeout(std::time::Duration::from_secs(5)).map_err(|_| "The picture timed out".to_string())?).await
}

/// Cairo ARGB32 (premultiplied, native-endian words) to the header and packed RGBA rows.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn rgba(data: &[u8], width: usize, height: usize, stride: usize) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(8 + width * height * 4);
    for value in [width, height] { bytes.extend_from_slice(&(value as u32).to_le_bytes()); }
    for row in data.chunks(stride).take(height) {
        for pixel in row[..width * 4].chunks_exact(4) {
            let word = u32::from_ne_bytes([pixel[0], pixel[1], pixel[2], pixel[3]]);
            let (a, r, g, b) = (word >> 24, (word >> 16) & 0xff, (word >> 8) & 0xff, word & 0xff);
            let straight = |c: u32| if a == 0 || a == 255 { c as u8 } else { (c * 255 / a).min(255) as u8 };
            bytes.extend_from_slice(&[straight(r), straight(g), straight(b), a as u8]);
        }
    }
    bytes
}

/// A Cairo ARGB32 pixel (premultiplied, a native-endian word) as (a, r, g, b).
fn argb(pixel: &[u8]) -> [u32; 4] {
    let word = u32::from_ne_bytes([pixel[0], pixel[1], pixel[2], pixel[3]]);
    [word >> 24, (word >> 16) & 0xff, (word >> 8) & 0xff, word & 0xff]
}

/// A Ctrl+Tab tile from a Cairo ARGB32 picture: the full width from the top,
/// as tall as the tile's aspect asks, but never into the bottom `skip_bottom`
/// thousandths (the footer); each tile pixel the average of the box it
/// covers, in straight RGBA, after the 8-byte header. A page shorter than the
/// tile's aspect fills the tile's bottom with its last row's colour.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn shrink(data: &[u8], width: usize, height: usize, stride: usize, thumb: &Thumb) -> Vec<u8> {
    let (out_w, out_h) = (thumb.width as usize, thumb.height as usize);
    let available = (height - height * thumb.skip_bottom as usize / 1000).max(1);
    let full = ((width * out_h + out_w / 2) / out_w).max(1);
    let crop = full.min(available);
    let used = ((crop * out_h + full / 2) / full).clamp(1, out_h);
    let mut bytes = Vec::with_capacity(8 + out_w * out_h * 4);
    for value in [out_w, out_h] { bytes.extend_from_slice(&(value as u32).to_le_bytes()); }
    for oy in 0..used {
        let (y0, y1) = (oy * crop / used, ((oy + 1) * crop / used).max(oy * crop / used + 1));
        for ox in 0..out_w {
            let (x0, x1) = (ox * width / out_w, ((ox + 1) * width / out_w).max(ox * width / out_w + 1));
            let mut sum = [0u64; 4];
            for row in data.chunks(stride).skip(y0).take(y1 - y0) {
                for pixel in row[x0 * 4..x1 * 4].chunks_exact(4) {
                    for (total, value) in sum.iter_mut().zip(argb(pixel)) { *total += value as u64; }
                }
            }
            let count = ((y1 - y0) * (x1 - x0)) as u64;
            let [a, r, g, b] = sum.map(|total| total / count);
            let straight = |c: u64| (c * 255).checked_div(a).map_or(0, |value| value.min(255) as u8);
            bytes.extend_from_slice(&[straight(r), straight(g), straight(b), a as u8]);
        }
    }
    let last = bytes[bytes.len() - out_w * 4..].to_vec();
    let colour = [last[0], last[1], last[2], last[3]];
    for _ in used * out_w..out_h * out_w { bytes.extend_from_slice(&colour); }
    bytes
}

#[cfg(not(target_os = "linux"))]
async fn capture<R: Runtime>(_reader: Webview<R>, _thumb: Option<Thumb>) -> Result<Vec<u8>, String> { Err("Not available on this platform".into()) }

/// What a reader hosted in the main window forwards to the shell (EPUB tabs):
/// the tab keys it saw (`resolveTabKey` in `src/reader/interactions.ts`), the
/// modifiers and footer hover that show or end the shell's tab chrome, and its
/// busy and read state for the awake rules. A closed set: nothing else passes.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum TabEvent {
    Relative { direction: i8 },
    Number { digit: u8 },
    Move { direction: i8 },
    NewTab,
    ReopenClosedTab,
    Switcher,
    Cancel,
    CtrlUp,
    AltDown,
    AltUp,
    FooterHover { inside: bool },
    Busy { busy: bool },
    Read,
    /// Ctrl+W: the shell closes this reader's tab at once and shows the next
    /// one, then retires the reader out of sight (it saves its place first).
    Close,
    /// Two frames drawn after it was told "shown:<token>": the swap may go
    /// (main_view.rs). Rust takes it; the shell never sees it.
    Ready { shown: u64 },
    /// Where the book is, for the shell's footer over it (the one footer, as a
    /// PDF tab's): the percent read, whether the reader shows its own footer
    /// instead (search, a message, the palette), and whether that has an open
    /// input or the palette.
    Location { progress: Option<u8>, own_footer: bool, input: bool },
    /// The command palette opened here: the footers stop showing the word Commands.
    CommandsSeen,
    /// The book's own title (its metadata), for the tab's name: text of at
    /// most 300 characters, no control characters. Sent each time it is shown.
    Title { title: String },
    /// The book's cover for its Ctrl+Tab tile: straight RGBA, rows packed,
    /// base64, at most MAX_COVER_WIDTH × MAX_COVER_HEIGHT.
    Cover { width: u32, height: u32, pixels: String },
    /// The book has no usable cover: the tile shows its page instead.
    NoCover,
    /// The book's hue (OKLCH degrees, 0 to 359) from its cover, or none: the
    /// shell's footer and palette take the colour the reader's have.
    Tint { hue: Option<u16> },
}

/// The largest cover a reader may send, in image pixels.
const MAX_COVER_WIDTH: u32 = 820;
const MAX_COVER_HEIGHT: u32 = 512;

/// Whether `text` is exactly standard base64 (with padding) of `bytes` bytes.
fn base64_of(text: &str, bytes: usize) -> bool {
    let padding = (3 - bytes % 3) % 3;
    text.len() == bytes.div_ceil(3) * 4
        && text.bytes().rev().take(padding).all(|byte| byte == b'=')
        && text.bytes().take(text.len() - padding).all(|byte| byte.is_ascii_alphanumeric() || byte == b'+' || byte == b'/')
}

/// The longest book title a reader may send, in characters.
const MAX_TITLE_CHARS: usize = 300;

impl TabEvent {
    fn valid(&self) -> bool {
        match self {
            TabEvent::Relative { direction } | TabEvent::Move { direction } => *direction == 1 || *direction == -1,
            TabEvent::Number { digit } => (1..=9).contains(digit),
            TabEvent::Location { progress, .. } => progress.is_none_or(|progress| progress <= 100),
            TabEvent::Tint { hue } => hue.is_none_or(|hue| hue <= 359),
            TabEvent::Title { title } =>
                (1..=MAX_TITLE_CHARS).contains(&title.chars().count()) && !title.chars().any(char::is_control),
            TabEvent::Cover { width, height, pixels } =>
                (1..=MAX_COVER_WIDTH).contains(width) && (1..=MAX_COVER_HEIGHT).contains(height)
                    && base64_of(pixels, *width as usize * *height as usize * 4),
            _ => true,
        }
    }

    /// The tab keys, which a reader still passes on after its session closed,
    /// for as long as it is on screen (it has the keyboard until the swap).
    fn is_tab_key(&self) -> bool {
        matches!(self, TabEvent::Relative { .. } | TabEvent::Number { .. } | TabEvent::Move { .. } | TabEvent::NewTab | TabEvent::ReopenClosedTab
            | TabEvent::Cancel | TabEvent::CtrlUp | TabEvent::AltUp | TabEvent::Close)
    }
}

/// The shell's copy of a forwarded event: which reader sent it, and what.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct ForwardedTabEvent { session_id: String, event: TabEvent }

/// Checks a forwarded event: the caller is the live reader of its own
/// session, hosted in the main window (a reader in its own window has no
/// tabs), and the event is in range. After Ctrl+W the session closes while its
/// reader is still on screen with the keyboard, until the next page is swapped
/// in: from that reader (`hosted`: its webview is still in the main window)
/// only the tab keys pass, so a key pressed right after Ctrl+W is not lost,
/// also when its message arrives just after the swap.
fn forwarded(sessions: &Sessions, placement: Option<Placement>, hosted: bool, caller: &str, id: &str, event: TabEvent) -> Result<ForwardedTabEvent, String> {
    match authorized_sessions(sessions, caller, id) {
        Ok(_) => if placement != Some(Placement::Main) { return Err("No tabs in this window".into()); },
        Err(refused) => if !super::caller::Caller::from_label(caller).is_reader_of(id) || !hosted || !event.is_tab_key() { return Err(refused); },
    }
    if !event.valid() { return Err("Invalid tab event".into()); }
    Ok(ForwardedTabEvent { session_id: id.to_owned(), event })
}

/// A reader hosted in the main window has keyboard focus, so the shell never
/// sees the tab keys: the reader forwards them here, and the shell runs them
/// as its own (`epub-tab-event`).
#[tauri::command]
pub fn forward_epub_tab_event(app: AppHandle, webview: Webview, sessions: State<'_, Sessions>, session_id: String, event: TabEvent) -> Result<(), String> {
    // Both kinds of reader window have the reader's label; only a hosted one is inside the main window.
    let hosted = webview.window().label() == super::caller::SHELL;
    let forward = forwarded(&sessions, placement_of(&app, &session_id), hosted, super::caller::webview_label(&webview), &session_id, event)?;
    if let TabEvent::Ready { shown } = &forward.event {
        let shown = *shown;
        super::main_view::reader_ready(&app, &session_id, shown);
        return Ok(());
    }
    app.emit_to(shell_target(), "epub-tab-event", forward).map_err(|e| e.to_string())
}

/// The navigation rules every reader webview is built with, in its own window
/// or inside the main one, so the two cannot drift: its own page once, then
/// only its own `srcdoc`/blank and `blob:` frames.
/// A spare reader has no page yet, and may navigate nowhere (`spare_reader.rs`).
struct ReaderGuards { initial: Arc<std::sync::atomic::AtomicBool>, destination: Destination }

impl ReaderGuards {
    fn new(destination: Destination) -> Self { ReaderGuards { initial: Arc::new(std::sync::atomic::AtomicBool::new(true)), destination } }

    fn navigation(&self) -> impl Fn(&tauri::Url) -> bool + Send + 'static {
        let initial = Arc::clone(&self.initial);
        let destination = self.destination.clone();
        move |url| {
            let Some(navigated) = destination.page() else { return false };
            // On a busy computer WebKit asks about a spare's refused first load only
            // after it was sent to its book. That one is ours: still refused, but it
            // must not use up the book's one transition, or the book never opens.
            if *url == spare_reader::nowhere() { return false; }
            // The trusted bootstrap is a one-time transition, never a publication
            // destination: any other top-level navigation attempt uses it up.
            let first = !matches!(url.scheme(), "about" | "blob") && initial.swap(false, Ordering::SeqCst);
            let allowed = super::navigation::reader_navigation_allowed(url, navigated, first);
            if allowed && first { destination.reached(); }
            allowed
        }
    }

    fn page_load<W>(&self) -> impl for<'a> Fn(W, tauri::webview::PageLoadPayload<'a>) + Send + Sync + 'static {
        let initial = Arc::clone(&self.initial);
        let destination = self.destination.clone();
        // A spare's refused first load may still be reported after it was sent to its book.
        move |_, payload| if destination.page().is_some_and(|page| page == payload.url()) { initial.store(false, Ordering::SeqCst); }
    }
}

/// A reader never opens windows.
fn deny_new_window<R: Runtime>(_: tauri::Url, _: tauri::webview::NewWindowFeatures) -> tauri::webview::NewWindowResponse<R> {
    tauri::webview::NewWindowResponse::Deny
}

/// Terminates a closing reader's WebKit web process, so its memory goes now.
/// Otherwise the process stays alive after the webview closes (still there
/// 6½ minutes later in a release build; cause not determined). Called from
/// close_reader and, for a reader in its own window that the window manager
/// closes, from its `CloseRequested` event; a second call on an ended process
/// does nothing. Queued on the main thread ahead of the close; a failure is
/// only logged and never blocks closing. The mock runtime runs nothing here.
fn end_web_process<R: Runtime>(reader: &Webview<R>) {
    #[cfg(target_os = "linux")]
    if let Err(error) = reader.with_webview(|webview| {
        use webkit2gtk::WebViewExt;
        webview.inner().terminate_web_process();
    }) {
        eprintln!("Could not end the web process of {}: {error}", reader.label());
    }
    #[cfg(not(target_os = "linux"))]
    let _ = reader;
}

/// Whether closing webview `own` should close its whole window: true when it
/// is the window's only webview (`labels` are the window's webviews), as for
/// a reader in its own window. Closing only the webview would leave that
/// window open and empty, and its `Destroyed` cleanup would never run.
fn closes_window<'a>(own: &str, mut labels: impl Iterator<Item = &'a str>) -> bool {
    labels.all(|label| label == own)
}

/// Closes a reader: its window when it is that window's only webview (its
/// `Destroyed` event then cleans up), otherwise only the webview, cleaning up
/// here since a webview has no event of its own. The cleanup (session,
/// undo state, the event to the shell) always runs at once. A hosted reader on
/// screen keeps its webview and web process, as the last picture, until the
/// swap ends it (`main_view.rs`); it no longer counts as a reader, so it can
/// do nothing and cannot be asked for. Any other reader goes at once, its web
/// process terminated first (`end_web_process`), in either placement.
fn close_reader<R: Runtime>(reader: &Webview<R>) -> tauri::Result<()> {
    let window = reader.window();
    let hosted = window.webviews();
    if closes_window(reader.label(), hosted.iter().map(|webview| webview.label())) {
        end_web_process(reader);
        return window.close();
    }
    let app = reader.app_handle();
    let super::caller::Caller::Reader(id) = super::caller::Caller::from_label(reader.label()) else {
        end_web_process(reader);
        return reader.close();
    };
    let kept = super::main_view::closing(app, id) == super::main_view::Closing::Kept;
    if !kept {
        end_web_process(reader);
        reader.close()?;
        super::main_view::forget(app, id);
    }
    reader_closed(app, id);
    Ok(())
}

pub(crate) fn shutdown_sessions<R: Runtime>(app: &AppHandle<R>) {
    // The shell is gone: no reader cleans up or tells it anything after this,
    // and none is kept on screen.
    super::main_view::shutdown(app);
    if let Ok(mut readers) = app.state::<Readers>().0.lock() { readers.clear(); }
    if let Ok(mut undo) = app.state::<super::bookmarks::Bookmarks>().0.lock() { undo.clear(); }
    let _ = app.state::<super::highlights::Highlights>().retain_undo(|_| false);
    OPEN_GENERATION.fetch_add(1, Ordering::SeqCst);
    if let Ok(mut sessions) = app.state::<Sessions>().0.lock() { sessions.clear(); }
    if let Ok(mut retired) = app.state::<RetiredSnapshots>().0.lock() { retired.clear(); }
    for reader in reader_webviews(app) { let _ = close_reader(&reader); }
}

#[tauri::command]
pub fn begin_epub_acquisition(app: AppHandle, webview: Webview, sessions: State<'_, Sessions>) -> Result<u64, String> {
    super::caller::require_shell(super::caller::webview_label(&webview), "acquire publications")?;
    let generation = OPEN_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let ids = {
        let mut state = sessions.0.lock().map_err(|e| e.to_string())?;
        cancel_pending(&mut state)
    };
    for id in ids {
        if let Some(reader) = reader_webview(&app, &id) { let _ = close_reader(&reader); }
    }
    Ok(generation)
}

/// Closes the spare reader `id`, ending its web process.
fn close_spare<R: Runtime>(app: &AppHandle<R>, id: &str) {
    if let Some(reader) = reader_webview(app, id) && let Err(error) = close_reader(&reader) { eprintln!("Could not close the spare reader: {error}"); }
}

/// The file picker opened (`wanted`): a spare reader starts. Its open is over:
/// the spare goes, with its web process, unless a book took it. Linux only:
/// elsewhere building a reader hides what is on screen.
#[tauri::command]
pub async fn spare_epub_reader(app: AppHandle, webview: Webview, wanted: bool) -> Result<(), String> {
    super::caller::require_shell(super::caller::webview_label(&webview), "start readers")?;
    if !wanted {
        spare_reader::end(&app, |id| close_spare(&app, id)).await;
        return Ok(());
    }
    if !cfg!(target_os = "linux") { return Ok(()); }
    let host = app.clone();
    spare_reader::start(&app, || NEXT_SESSION.fetch_add(1, Ordering::Relaxed).to_string(), |id, destination| async move {
        let guards = ReaderGuards::new(destination);
        let built = super::main_view::host(&host, &id, tauri::webview::WebviewBuilder::new(format!("epub-{id}"), WebviewUrl::CustomProtocol(spare_reader::nowhere()))
            .focused(false)
            .on_navigation(guards.navigation())
            .on_new_window(deny_new_window)
            .on_page_load(guards.page_load())).await;
        if built.is_err() { super::main_view::closing(&host, &id); }
        built.map(|_| ())
    }).await
}

pub(crate) fn authorized_sessions<'a>(sessions: &'a Sessions, caller: &str, id: &str) -> Result<std::sync::MutexGuard<'a, HashMap<String, Session>>, String> {
    if !super::caller::Caller::from_label(caller).is_reader_of(id) { return Err("Wrong reader window".into()); }
    let state = sessions.0.lock().map_err(|e| e.to_string())?;
    if !state.contains_key(id) { return Err("Closed EPUB session".into()); }
    Ok(state)
}

/// A newer committed reader has the same book open.
fn superseded(state: &HashMap<String, Session>, session: &Session) -> bool {
    state.values().any(|other| other.committed && other.path == session.path && other.generation > session.generation)
}

fn save_session_position(sessions: &Sessions, caller: &str, id: &str, cfi: String, destination: &std::path::Path, lock: &Mutex<()>) -> Result<(), String> {
    if !super::is_valid_epub_cfi(&cfi) { return Err("Invalid EPUB reading position".into()); }
    // Keep authorization live through the transaction. A retired session must
    // not write a stale CFI after a newer reader has opened the same path.
    let state = authorized_sessions(sessions, caller, id)?;
    let session = state.get(id).ok_or("Closed EPUB session")?;
    // A draining older reader must not overwrite the position a newer
    // committed reader of the same publication owns.
    if superseded(&state, session) { return Err("Superseded EPUB session".into()); }
    super::with_position_lock(lock, || super::write_position(destination, session.key.clone(),
        super::StoredPosition::Epub(super::EpubReadingPosition { cfi, cfi_model: Some(super::EpubCfiModel::FoliateHtmlV1) })))
}

/// Saves how this session's book is shown (`reading_views.rs`): its own book
/// only, an EPUB view only, and never over a newer reader of the same book.
fn save_session_view(sessions: &Sessions, caller: &str, id: &str, view: super::reading_views::ReadingView, destination: &std::path::Path, lock: &Mutex<()>) -> Result<(), String> {
    if !view.is_epub() { return Err("Invalid EPUB view".into()); }
    let state = authorized_sessions(sessions, caller, id)?;
    let session = state.get(id).ok_or("Closed EPUB session")?;
    if superseded(&state, session) { return Err("Superseded EPUB session".into()); }
    super::with_position_lock(lock, || super::reading_views::write(destination, session.key.clone(), &view))
}

#[tauri::command]
pub async fn save_epub_session_view(app: AppHandle, webview: Webview, sessions: State<'_, Sessions>, lock: State<'_, super::reading_views::ViewsLock>, session_id: String, view: super::reading_views::ReadingView) -> Result<(), String> {
    let state = Arc::clone(&sessions.0);
    let lock = lock.inner().clone();
    let caller = super::caller::webview_label(&webview).to_owned();
    super::blocking_io(move || save_session_view(&Sessions(state), &caller, &session_id, view, &super::reading_views::views_file(&app)?, &lock.0)).await
}

#[tauri::command]
pub async fn create_epub_session(app: AppHandle, webview: Webview, sessions: State<'_, Sessions>, settings_lock: State<'_, super::settings::SettingsLock>, canonical_path: String, generation: u64, snapshot: Option<serde_json::Value>, placement: Option<String>) -> Result<String, String> {
    super::caller::require_shell(super::caller::webview_label(&webview), "open publications")?;
    let placement = Placement::parse(placement.as_deref())?;
    // An invalid snapshot is dropped: the reader opens at its saved position.
    let snapshot = snapshot.and_then(|value| validate_epub_snapshot(value).ok());
    if generation != OPEN_GENERATION.load(Ordering::SeqCst) { return Err("Superseded EPUB acquisition".into()); }
    let settings_lock = settings_lock.inner().clone();
    let store = app.clone();
    let (path, key, bytes, backdrop) = super::blocking_io(move || {
        let path = super::canonicalize_epub_path_sync(canonical_path)?;
        let (bytes, key) = store.state::<super::books::Books>().read(&path)?;
        let bytes: Arc<[u8]> = bytes.into();
        // Read now, not from the shell: a reader may have changed the theme since.
        let backdrop = reader_backdrop(&opening_preferences(&super::settings::settings_file(&store)?, &settings_lock.0));
        Ok((path, key, bytes, backdrop))
    }).await?;
    // The picker's spare reader, if any: this book's from here on.
    let spare = if placement == Placement::Main { spare_reader::take(&app).await } else { None };
    if generation != OPEN_GENERATION.load(Ordering::SeqCst) {
        if let Some(spare) = spare { spare_reader::discard(&spare, |id| close_spare(&app, id)); }
        return Err("Superseded EPUB acquisition".into());
    }
    let title = format!("{} — Clio", std::path::Path::new(&path).file_name().and_then(|name| name.to_str()).unwrap_or("EPUB"));
    let id = spare.as_ref().map_or_else(|| NEXT_SESSION.fetch_add(1, Ordering::Relaxed).to_string(), |spare| spare.id.clone());
    let host = super::epub_origin::book_host(&path);
    let reader_url = super::epub_origin::reader_url(&host, &id);
    let navigated_url = super::epub_origin::navigated_reader_url(&host, &id);
    let (ready, receiver) = std::sync::mpsc::channel();
    sessions.0.lock().map_err(|e| e.to_string())?.insert(id.clone(), Session { path, key, bytes, ready: Some(ready), generation, committed: false, lifecycle: None, snapshot, host });
    let label = format!("epub-{id}");
    if let Ok(mut readers) = app.state::<Readers>().0.lock() { readers.insert(id.clone(), placement); }
    let built = match (spare, ReaderGuards::new(Destination::known(navigated_url.clone()))) {
        // Its session is in place: the spare goes to this book's address, its first and only page.
        (Some(spare), _) => {
            let sent = reader_webview(&app, &id).ok_or_else(|| "The reader closed".to_string())
                .and_then(|reader| {
                    let _ = reader.set_background_color(Some(backdrop));
                    if !spare.destination.set(navigated_url) { return Err("The reader already has a publication".into()); }
                    reader.navigate(reader_url).map_err(|e| e.to_string()).map(|()| reader)
                });
            if sent.is_err() { spare_reader::discard(&spare, |id| close_spare(&app, id)); }
            sent
        }
        (None, guards) => match placement {
        Placement::Window => WebviewWindowBuilder::new(&app, &label, WebviewUrl::CustomProtocol(reader_url))
            // Preparation needs a mapped allocation, but only commit takes focus.
            .title(title).inner_size(900.0, 700.0).focused(false)
            .background_color(backdrop)
            .on_navigation(guards.navigation())
            .on_new_window(deny_new_window)
            .on_page_load(guards.page_load())
            .build()
            .map_err(|e| e.to_string())
            .map(|reader| {
                let id_on_close = id.clone();
                let app_on_close = app.clone();
                reader.on_window_event(move |event| match event {
                    // A window-manager close skips close_reader; by `Destroyed` the webview is gone.
                    tauri::WindowEvent::CloseRequested { .. } => {
                        if let Some(webview) = reader_webview(&app_on_close, &id_on_close) { end_web_process(&webview); }
                    }
                    tauri::WindowEvent::Destroyed => reader_closed(&app_on_close, &id_on_close),
                    _ => {}
                });
                reader.as_ref().clone()
            }),
        // Inside the main window: same label, URL and rules; built underneath
        // what is on screen, and only the swap shows it and gives it the keyboard.
        Placement::Main => super::main_view::host(&app, &id, tauri::webview::WebviewBuilder::new(&label, WebviewUrl::CustomProtocol(reader_url))
            .focused(false)
            .background_color(backdrop)
            .on_navigation(guards.navigation())
            .on_new_window(deny_new_window)
            .on_page_load(guards.page_load())).await,
        },
    };
    match built {
        Ok(reader) => {
            let result = super::blocking_io(move || receiver.recv_timeout(std::time::Duration::from_secs(60))
                .map_err(|e| format!("EPUB reader did not become ready: {e}"))?).await;
            match result {
                Ok(()) => Ok(id),
                Err(error) => {
                    sessions.0.lock().map_err(|e| e.to_string())?.remove(&id);
                    let _ = close_reader(&reader);
                    Err(error)
                }
            }
        }
        Err(e) => {
            // What is on screen stays: the shell shows the error over it.
            take_reader(&app.state::<Readers>(), &id);
            sessions.0.lock().map_err(|e| e.to_string())?.remove(&id);
            if placement == Placement::Main { super::main_view::closing(&app, &id); }
            Err(e)
        }
    }
}

#[tauri::command]
pub fn ready_epub_session(webview: Webview, sessions: State<'_, Sessions>, session_id: String, error: Option<String>, lifecycle: Option<JavaScriptChannelId>) -> Result<(), String> {
    let mut state = authorized_sessions(&sessions, super::caller::webview_label(&webview), &session_id)?;
    if let Some(message) = &error { eprintln!("EPUB session {session_id} failed: {message}"); }
    if let (Some(lifecycle), Some(session)) = (lifecycle, state.get_mut(&session_id)) {
        register_lifecycle(session, lifecycle.channel_on(webview.clone()));
    }
    if let Some(sender) = state.get_mut(&session_id).and_then(|s| s.ready.take()) {
        sender.send(error.map_or(Ok(()), Err)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn commit_epub_session(app: AppHandle, webview: Webview, sessions: State<'_, Sessions>, session_id: String) -> Result<(), String> {
    super::caller::require_shell(super::caller::webview_label(&webview), "commit publications")?;
    {
        let mut state = sessions.0.lock().map_err(|e| e.to_string())?;
        let session = state.get_mut(&session_id).ok_or("Closed EPUB session")?;
        if (session.generation != OPEN_GENERATION.load(Ordering::SeqCst) && !session.committed) || session.ready.is_some() { return Err("Superseded or unready EPUB session".into()); }
        commit_session(session);
    }
    let reader = reader_webview(&app, &session_id).ok_or("Missing reader window")?;
    let window = reader.window();
    // A hosted reader is shown, and takes the keyboard, only by the swap the
    // shell asks for next (show_main_view). `window.show()` would show every
    // webview of the main window (GTK `show_all`).
    if placement_of(&app, &session_id) == Some(Placement::Main) { return Ok(()); }
    window.show().map_err(|e| e.to_string())?;
    // `focused(false)` defers both window activation and WebView widget focus.
    // Activating the native window alone leaves GTK without a keyboard target.
    reader.set_focus().map_err(|e| e.to_string())?;
    window.set_focus().map_err(|e| e.to_string())
}

/// Registers a reader's lifecycle channel. A session the shell already
/// committed (the reader registered late, or again) is told so at once, since
/// commit_epub_session will not send "committed" a second time (R3).
fn register_lifecycle(session: &mut Session, channel: Channel<String>) {
    if session.committed { let _ = channel.send("committed".into()); }
    session.lifecycle = Some(channel);
}

/// Marks a session committed. On the first commit only, tells its reader, which
/// holds highlight and bookmark transactions until then (R3).
fn commit_session(session: &mut Session) {
    if session.committed { return; }
    session.committed = true;
    if let Some(channel) = &session.lifecycle { let _ = channel.send("committed".into()); }
}

/// Asks a committed reader to drain its pending saves and close itself.
/// Returns false when there is no such reader to wait for.
fn request_drain(state: &HashMap<String, Session>, id: &str) -> bool {
    state.get(id).filter(|session| session.committed)
        .and_then(|session| session.lifecycle.as_ref())
        .is_some_and(|channel| channel.send("retire".into()).is_ok())
}

/// The shell's view of a retirement: whether the reader will drain and close
/// itself, and the snapshot it deposited when it did.
#[derive(serde::Serialize)]
pub struct Retirement { draining: bool, snapshot: Option<serde_json::Value> }

/// With `drain`, only asks the reader to drain and close itself (`draining`);
/// the shell bounds that wait and then retires without `drain`, which also
/// hands it the reader's snapshot, if any.
#[tauri::command]
pub fn retire_epub_session(app: AppHandle, webview: Webview, sessions: State<'_, Sessions>, session_id: String, drain: Option<bool>) -> Result<Retirement, String> {
    super::caller::require_shell(super::caller::webview_label(&webview), "retire publications")?;
    if drain == Some(true) {
        let state = sessions.0.lock().map_err(|e| e.to_string())?;
        return Ok(Retirement { draining: request_drain(&state, &session_id), snapshot: None });
    }
    let snapshot = collect_snapshot(&app.state::<RetiredSnapshots>(), &session_id)?;
    sessions.0.lock().map_err(|e| e.to_string())?.remove(&session_id);
    forget_undo(&app, &session_id)?;
    if let Some(reader) = reader_webview(&app, &session_id) {
        close_reader(&reader).map_err(|e| e.to_string())?;
    }
    Ok(Retirement { draining: false, snapshot })
}

#[tauri::command]
pub fn request_epub_open(app: AppHandle, webview: Webview, sessions: State<'_, Sessions>, session_id: String) -> Result<(), String> {
    drop(authorized_sessions(&sessions, super::caller::webview_label(&webview), &session_id)?);
    // The shell window, whatever webviews it hosts (`get_webview_window`
    // finds nothing once it holds a reader as well).
    let main = app.get_window(super::caller::SHELL).ok_or("Missing application shell")?;
    main.set_focus().map_err(|e| e.to_string())?;
    // Which reader asked: an EPUB tab's Ctrl+O replaces that tab.
    app.emit_to(shell_target(), "epub-request-open", &session_id).map_err(|e| e.to_string())
}

/// The reader's opening state: its saved position and any snapshot the shell
/// handed over with the session.
#[derive(serde::Serialize)]
pub struct EpubSessionOpening { position: Option<super::EpubReadingPosition>,
    /// How the book was last shown (Paged or Continuous), if it was changed here before.
    view: Option<super::reading_views::ReadingView>,
    snapshot: Option<serde_json::Value>, preferences: serde_json::Value, chrome: serde_json::Value,
    /// Hosted in the main window, among the shell's tabs (it forwards tab keys).
    hosted: bool,
    /// Its own file name, for its footer title as a tab.
    name: String,
    /// For its own footer, to look like the shell's: the idle settings (the
    /// title takes its colour from their theme) and the interface hints.
    idle: serde_json::Value, hints: serde_json::Value }

/// The global EPUB preferences for a reader's opening. They never block it: an
/// unavailable store opens with defaults (the store reports why to the shell).
fn opening_preferences(path: &std::path::Path, lock: &Mutex<()>) -> serde_json::Value {
    opening_section(path, lock, "epub")
}

/// A stored section for a reader's opening (read-only there), or its default.
fn opening_section(path: &std::path::Path, lock: &Mutex<()>, section: &str) -> serde_json::Value {
    super::settings::with_lock(lock, || super::settings::load(path))
        .map(|settings| settings[section].clone())
        .unwrap_or_else(|_| super::settings::default_section(section).unwrap())
}

#[tauri::command]
pub async fn load_epub_session_position(app: AppHandle, webview: Webview, sessions: State<'_, Sessions>, lock: State<'_, Arc<Mutex<()>>>, views_lock: State<'_, super::reading_views::ViewsLock>, settings_lock: State<'_, super::settings::SettingsLock>, session_id: String) -> Result<EpubSessionOpening, String> {
    let state = Arc::clone(&sessions.0);
    let lock = Arc::clone(lock.inner());
    let views_lock = views_lock.inner().clone();
    let settings_lock = settings_lock.inner().clone();
    let caller = super::caller::webview_label(&webview).to_owned();
    super::blocking_io(move || {
        let sessions = Sessions(state);
        let state = authorized_sessions(&sessions, &caller, &session_id)?;
        let session = state.get(&session_id).ok_or("Closed EPUB session")?;
        let snapshot = session.snapshot.clone();
        let name = std::path::Path::new(&session.path).file_name().and_then(|name| name.to_str()).unwrap_or("EPUB").to_owned();
        let position = super::with_position_lock(&lock, || {
            let mut positions = super::read_positions(&super::positions_file(&app)?)?;
            Ok(positions.remove(&session.key).and_then(super::StoredPosition::into_epub))
        })?;
        let view = super::reading_views::load(&super::reading_views::views_file(&app)?, &session.key, &views_lock.0).filter(|view| view.is_epub());
        drop(state);
        let store = super::settings::settings_file(&app)?;
        let preferences = opening_preferences(&store, &settings_lock.0);
        // The chrome size, so the reader window's footer and palette match the shell's.
        let chrome = opening_section(&store, &settings_lock.0, "chrome");
        let hosted = placement_of(&app, &session_id) == Some(Placement::Main);
        let idle = opening_section(&store, &settings_lock.0, "idle");
        let hints = opening_section(&store, &settings_lock.0, "hints");
        Ok(EpubSessionOpening { position, view, snapshot, preferences, chrome, hosted, name, idle, hints })
    }).await
}

/// The one settings write a reader may make: its own session's EPUB
/// preferences, validated, into the `epub` section only (roadmap item 10C).
fn save_session_preferences(sessions: &Sessions, caller: &str, id: &str, preferences: &serde_json::Value, destination: &std::path::Path, lock: &Mutex<()>) -> Result<serde_json::Value, String> {
    drop(authorized_sessions(sessions, caller, id)?);
    super::settings::with_lock(lock, || super::settings::save(destination, "epub", preferences))
}

#[tauri::command]
pub async fn save_epub_session_preferences(app: AppHandle, webview: Webview, sessions: State<'_, Sessions>, settings_lock: State<'_, super::settings::SettingsLock>, session_id: String, preferences: serde_json::Value) -> Result<serde_json::Value, String> {
    let state = Arc::clone(&sessions.0);
    let settings_lock = settings_lock.inner().clone();
    let caller = super::caller::webview_label(&webview).to_owned();
    let handle = app.clone();
    let saved = super::blocking_io(move || save_session_preferences(&Sessions(state), &caller, &session_id, &preferences, &super::settings::settings_file(&app)?, &settings_lock.0)).await?;
    // The shell's EPUB tab pictures fit only the preferences they were taken with.
    let _ = handle.emit_to(shell_target(), "epub-preferences-saved", &saved);
    Ok(saved)
}

/// A reader's chrome change (size, appearance or both): its own session only,
/// into the `chrome` section only, merged into what is stored and normalised
/// like any save (as EPUB preferences, item 10C).
fn save_session_chrome(sessions: &Sessions, caller: &str, id: &str, size: Option<&serde_json::Value>, appearance: Option<&serde_json::Value>, destination: &std::path::Path, lock: &Mutex<()>) -> Result<serde_json::Value, String> {
    drop(authorized_sessions(sessions, caller, id)?);
    let mut patch = serde_json::Map::new();
    if let Some(size) = size { patch.insert("size".into(), size.clone()); }
    if let Some(appearance) = appearance { patch.insert("appearance".into(), appearance.clone()); }
    super::settings::with_lock(lock, || super::settings::save(destination, "chrome", &serde_json::Value::Object(patch)))
}

/// Saves the chrome size or appearance a reader changed and tells the shell
/// window only, with the whole saved section.
#[tauri::command]
pub async fn save_epub_session_chrome(app: AppHandle, webview: Webview, sessions: State<'_, Sessions>, settings_lock: State<'_, super::settings::SettingsLock>, session_id: String, size: Option<serde_json::Value>, appearance: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
    let state = Arc::clone(&sessions.0);
    let settings_lock = settings_lock.inner().clone();
    let caller = super::caller::webview_label(&webview).to_owned();
    let store = app.clone();
    let saved = super::blocking_io(move || save_session_chrome(&Sessions(state), &caller, &session_id, size.as_ref(), appearance.as_ref(), &super::settings::settings_file(&store)?, &settings_lock.0)).await?;
    let _ = app.emit_to(shell_target(), "chrome-changed", &saved["value"]);
    Ok(saved)
}

/// The stored chrome section (size and appearance), read-only, for a reader of its own session.
fn read_session_chrome(sessions: &Sessions, caller: &str, id: &str, path: &std::path::Path, lock: &Mutex<()>) -> Result<serde_json::Value, String> {
    drop(authorized_sessions(sessions, caller, id)?);
    Ok(opening_section(path, lock, "chrome"))
}

/// Re-read by a reader window when it is shown again, so a change made in the
/// shell or another reader appears there.
#[tauri::command]
pub async fn load_epub_session_chrome(app: AppHandle, webview: Webview, sessions: State<'_, Sessions>, settings_lock: State<'_, super::settings::SettingsLock>, session_id: String) -> Result<serde_json::Value, String> {
    let state = Arc::clone(&sessions.0);
    let settings_lock = settings_lock.inner().clone();
    let caller = super::caller::webview_label(&webview).to_owned();
    super::blocking_io(move || read_session_chrome(&Sessions(state), &caller, &session_id, &super::settings::settings_file(&app)?, &settings_lock.0)).await
}

#[tauri::command]
pub async fn save_epub_session_position(app: AppHandle, webview: Webview, sessions: State<'_, Sessions>, lock: State<'_, Arc<Mutex<()>>>, session_id: String, cfi: String) -> Result<(), String> {
    let state = Arc::clone(&sessions.0);
    let lock = Arc::clone(lock.inner());
    let caller = super::caller::webview_label(&webview).to_owned();
    super::blocking_io(move || save_session_position(&Sessions(state), &caller, &session_id, cfi, &super::positions_file(&app)?, &lock)).await
}

#[tauri::command]
pub fn close_epub_session(webview: Webview, sessions: State<'_, Sessions>, session_id: String, snapshot: Option<serde_json::Value>) -> Result<(), String> {
    let mut state = authorized_sessions(&sessions, super::caller::webview_label(&webview), &session_id)?;
    // The reader's snapshot is kept for the shell; a rejected one is dropped
    // without blocking the close.
    let _ = deposit_snapshot(&webview.app_handle().state::<RetiredSnapshots>(), &session_id, snapshot);
    state.remove(&session_id);
    drop(state);
    forget_undo(webview.app_handle(), &session_id)?;
    close_reader(&webview).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn pictures_are_packed_straight_rgba() {
        // Two pixels a row, stride 12 (4 bytes of padding): opaque red, half-transparent premultiplied grey.
        let mut data = Vec::new();
        for _ in 0..2 {
            data.extend_from_slice(&0xffff0000u32.to_ne_bytes());
            data.extend_from_slice(&0x80404040u32.to_ne_bytes());
            data.extend_from_slice(&[9, 9, 9, 9]);
        }
        let bytes = super::rgba(&data, 2, 2, 12);
        assert_eq!(&bytes[..8], &[2, 0, 0, 0, 2, 0, 0, 0]);
        assert_eq!(bytes.len(), 8 + 2 * 2 * 4);
        assert_eq!(&bytes[8..16], &[255, 0, 0, 255, 127, 127, 127, 128]);
        assert_eq!(&bytes[8..16], &bytes[16..24]);
    }

    /// A `width` × `height` Cairo picture, stride padded by 4 bytes, each pixel `colour(x, y)` (ARGB words).
    fn cairo(width: usize, height: usize, colour: impl Fn(usize, usize) -> u32) -> Vec<u8> {
        let mut data = Vec::new();
        for y in 0..height {
            for x in 0..width { data.extend_from_slice(&colour(x, y).to_ne_bytes()); }
            data.extend_from_slice(&[9, 9, 9, 9]);
        }
        data
    }
    fn tile(width: u32, height: u32, skip_bottom: u32) -> super::Thumb { super::Thumb { width, height, skip_bottom } }
    fn pixel(bytes: &[u8], width: usize, x: usize, y: usize) -> [u8; 4] {
        let at = 8 + (y * width + x) * 4;
        [bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]]
    }

    #[test]
    fn a_tile_is_the_top_of_the_page_averaged_above_the_footer() {
        // 16 × 20: red above row 10, blue below. A 16:10 tile of the full width is the top 10 rows: all red.
        let data = cairo(16, 20, |_, y| if y < 10 { 0xffff0000 } else { 0xff0000ff });
        let bytes = super::shrink(&data, 16, 20, 16 * 4 + 4, &tile(8, 5, 0));
        assert_eq!(&bytes[..8], &[8, 0, 0, 0, 5, 0, 0, 0]);
        assert_eq!(bytes.len(), 8 + 8 * 5 * 4);
        assert!((0..5).all(|y| (0..8).all(|x| pixel(&bytes, 8, x, y) == [255, 0, 0, 255])), "colour order or the 16:10 cut");
        // Averaged: alternate black and white columns make grey.
        let stripes = cairo(16, 10, |x, _| if x % 2 == 0 { 0xff000000 } else { 0xffffffff });
        assert_eq!(pixel(&super::shrink(&stripes, 16, 10, 68, &tile(8, 5, 0)), 8, 3, 2), [127, 127, 127, 255]);
        // The footer is left out: with the bottom half skipped, a red top half fills the tile.
        let footer = cairo(16, 12, |_, y| if y < 6 { 0xffff0000 } else { 0xff00ff00 });
        let bytes = super::shrink(&footer, 16, 12, 68, &tile(8, 5, 500));
        assert_eq!(pixel(&bytes, 8, 0, 2), [255, 0, 0, 255]);
        // A short page (wider than 16:10 above the footer): the tile's bottom takes its last row's colour.
        let short = cairo(16, 6, |_, y| if y < 3 { 0xffff0000 } else { 0xff0000ff });
        let bytes = super::shrink(&short, 16, 6, 68, &tile(8, 5, 0));
        assert_eq!(bytes.len(), 8 + 8 * 5 * 4);
        assert_eq!((pixel(&bytes, 8, 0, 0), pixel(&bytes, 8, 0, 4)), ([255, 0, 0, 255], [0, 0, 255, 255]));
        assert!(!tile(0, 5, 0).valid() && !tile(8, 2000, 0).valid() && !tile(8, 5, 501).valid() && tile(1024, 1024, 500).valid());
    }

    #[test]
    fn covers_and_titles_are_checked() {
        let cover = |width: u32, height: u32, pixels: String| TabEvent::Cover { width, height, pixels };
        let base64 = |bytes: usize| { let mut text = "A".repeat(bytes.div_ceil(3) * 4); for _ in 0..(3 - bytes % 3) % 3 { text.pop(); } text + &"=".repeat((3 - bytes % 3) % 3) };
        assert!(cover(2, 1, base64(8)).valid() && cover(820, 512, base64(820 * 512 * 4)).valid());
        assert!(cover(1, 1, "AAAAAA==".into()).valid());
        for bad in [cover(2, 1, base64(4)), cover(2, 1, base64(12)), cover(0, 1, String::new()), cover(821, 1, base64(821 * 4)),
            cover(1, 513, base64(513 * 4)), cover(1, 1, "AAAAAA=A".into()), cover(1, 1, "AAA*AA==".into())] {
            assert!(!bad.valid(), "{bad:?}");
        }
        let title = |text: &str| TabEvent::Title { title: text.into() };
        assert!(title("The Brothers Karamazov").valid() && title(&"é".repeat(300)).valid() && title("Notes_on_a.epub").valid());
        assert!(!title("").valid() && !title(&"é".repeat(301)).valid() && !title("Line\nbreak").valid() && !title("\u{7}").valid());
        assert!(TabEvent::NoCover.valid());
    }

    #[test]
    fn a_tint_is_a_hue_or_nothing() {
        let parse = |hue: serde_json::Value| serde_json::from_value::<TabEvent>(serde_json::json!({ "kind": "tint", "hue": hue }));
        for hue in [Some(0), Some(359), None] {
            let event = parse(serde_json::json!(hue)).unwrap();
            assert_eq!(event, TabEvent::Tint { hue });
            assert!(event.valid(), "{hue:?}");
        }
        assert!(!parse(serde_json::json!(360)).unwrap().valid());
        for junk in [serde_json::json!(-1), serde_json::json!("12"), serde_json::json!(12.5), serde_json::json!(70_000), serde_json::json!([12])] {
            assert!(parse(junk.clone()).is_err(), "{junk}");
        }
        assert!(serde_json::from_value::<TabEvent>(serde_json::json!({ "kind": "tint", "hue": 12, "color": "red" })).is_err());
    }

    #[test]
    fn queued_keys_are_short_named_keys_only() {
        let key = |key: &str, code: &str| super::QueuedKey { key: key.into(), code: code.into(), shift_key: false, ctrl_key: false, alt_key: false, meta_key: false };
        assert!(key("PageDown", "PageDown").valid());
        assert!(key("a", "").valid());
        assert!(!key("", "KeyA").valid());
        assert!(!key("\u{7}", "KeyA").valid());
        assert!(!key(&"x".repeat(33), "KeyX").valid());
        let parsed: Result<super::QueuedKey, _> = serde_json::from_str(r#"{"key":"a","code":"KeyA","shiftKey":false,"ctrlKey":false,"altKey":false,"metaKey":false,"extra":1}"#);
        assert!(parsed.is_err(), "unknown fields are refused");
        let parsed: super::QueuedKey = serde_json::from_str(r#"{"key":"ArrowRight","code":"ArrowRight","shiftKey":true,"ctrlKey":false,"altKey":false,"metaKey":false}"#).unwrap();
        assert!(parsed.valid() && parsed.shift_key);
    }

    use super::*;

    #[test]
    fn only_reader_labels_are_looked_up_and_shut_down() {
        let labels = ["main", "epub-7", "epub-", "epub", "xepub-1", "epub-7 ", "epub-12", "workspace"];
        // `epub-7 ` is a reader of session "7 ", as Caller says; no such session exists.
        assert_eq!(reader_labels(labels.into_iter()), ["epub-7", "epub-7 ", "epub-12"]);
        assert!(reader_labels(["main", "epub-", "epub"].into_iter()).is_empty());
    }

    #[test]
    fn a_reader_is_cleaned_up_once() {
        let readers = Readers::default();
        readers.0.lock().unwrap().extend([("7".to_string(), Placement::Window), ("8".to_string(), Placement::Main)]);
        assert_eq!(take_reader(&readers, "7"), Some(Placement::Window));
        assert_eq!(take_reader(&readers, "7"), None, "a second close of the same reader does nothing");
        assert_eq!(take_reader(&readers, "9"), None, "an unknown reader does nothing");
        assert_eq!(take_reader(&readers, "8"), Some(Placement::Main));
    }

    #[test]
    fn the_shell_chooses_where_a_reader_lives() {
        assert_eq!(Placement::parse(None), Ok(Placement::Window), "omitted: today's own window");
        assert_eq!(Placement::parse(Some("window")), Ok(Placement::Window));
        assert_eq!(Placement::parse(Some("main")), Ok(Placement::Main));
        for junk in ["", "Main", "tab", "main ", "epub-1"] { assert!(Placement::parse(Some(junk)).is_err(), "{junk:?}"); }
    }

    #[test]
    fn a_reader_is_built_with_its_themes_page_colour() {
        let colour = |theme: serde_json::Value| reader_backdrop(&serde_json::json!({ "theme": theme }));
        assert_eq!(colour("sepia".into()), tauri::window::Color(0xFB, 0xF0, 0xD9, 0xFF));
        assert_eq!(colour("solarized-dark".into()), tauri::window::Color(0x00, 0x2B, 0x36, 0xFF));
        assert_eq!(colour("original".into()), tauri::window::Color(0xFF, 0xFF, 0xFF, 0xFF), "Original: the white backdrop");
        for junk in [serde_json::json!("Sepia"), serde_json::json!(7), serde_json::Value::Null] {
            assert_eq!(colour(junk), tauri::window::Color(0xFF, 0xFF, 0xFF, 0xFF));
        }
        let stored = super::super::settings::default_section("epub").unwrap();
        assert_eq!(reader_backdrop(&stored), tauri::window::Color(0xFF, 0xFF, 0xFF, 0xFF), "defaults open white");
        // Every theme the store accepts has its colour.
        for theme in super::super::settings::EPUB_THEMES {
            assert!(THEME_BACKDROPS.iter().any(|(id, _)| *id == theme), "{theme} has no backdrop");
        }
        assert_eq!(THEME_BACKDROPS.len(), super::super::settings::EPUB_THEMES.len());
    }

    #[test]
    fn a_reader_forwards_only_its_own_tab_events_and_only_from_main() {
        let sessions = Sessions::default();
        sessions.0.lock().unwrap().insert("7".into(), Session::served_from("b0123456789abcdef0123456789abcdef", b""));
        let ok = forwarded(&sessions, Some(Placement::Main), false, "epub-7", "7", TabEvent::Relative { direction: -1 }).unwrap();
        assert_eq!(serde_json::to_value(&ok).unwrap(), serde_json::json!({"sessionId":"7","event":{"kind":"relative","direction":-1}}));
        for caller in ["main", "epub-8", "epub-", "workspace"] {
            assert!(forwarded(&sessions, Some(Placement::Main), false, caller, "7", TabEvent::NewTab).is_err(), "{caller}");
        }
        assert_eq!(forwarded(&sessions, Some(Placement::Window), false, "epub-7", "7", TabEvent::NewTab).unwrap_err(), "No tabs in this window");
        assert!(forwarded(&sessions, None, false, "epub-7", "7", TabEvent::NewTab).is_err());
        assert!(forwarded(&sessions, Some(Placement::Main), false, "epub-8", "8", TabEvent::NewTab).is_err(), "closed session");
        let location = |progress| TabEvent::Location { progress, own_footer: false, input: false };
        assert!(forwarded(&sessions, Some(Placement::Main), false, "epub-7", "7", location(Some(100))).is_ok());
        for bad in [TabEvent::Relative { direction: 2 }, TabEvent::Move { direction: 0 }, TabEvent::Number { digit: 0 }, TabEvent::Number { digit: 10 },
            location(Some(101))] {
            assert!(forwarded(&sessions, Some(Placement::Main), false, "epub-7", "7", bad.clone()).is_err(), "{bad:?}");
        }
        assert!(forwarded(&sessions, Some(Placement::Main), false, "epub-7", "7", TabEvent::Number { digit: 9 }).is_ok());
    }

    #[test]
    fn a_closed_reader_in_the_main_window_passes_on_only_tab_keys() {
        let sessions = Sessions::default();
        let send = |hosted, caller: &str, event| forwarded(&sessions, None, hosted, caller, "7", event);
        for key in [TabEvent::ReopenClosedTab, TabEvent::NewTab, TabEvent::Relative { direction: 1 }, TabEvent::Number { digit: 2 }, TabEvent::CtrlUp, TabEvent::Close] {
            assert!(send(true, "epub-7", key.clone()).is_ok(), "{key:?} right after Ctrl+W");
            assert!(send(false, "epub-7", key.clone()).is_err(), "{key:?} in its own window");
            assert!(send(true, "epub-8", key).is_err(), "another reader");
        }
        assert!(send(true, "epub-7", TabEvent::Number { digit: 0 }).is_err());
        for other in [TabEvent::Busy { busy: true }, TabEvent::Switcher, TabEvent::Read, TabEvent::NoCover, TabEvent::Tint { hue: Some(12) }, TabEvent::Title { title: "x".into() },
            TabEvent::Ready { shown: 1 }, TabEvent::Location { progress: None, own_footer: false, input: false }] {
            assert!(send(true, "epub-7", other.clone()).is_err(), "{other:?}");
        }
    }

    #[test]
    fn tab_events_are_a_closed_set() {
        let parse = |json: serde_json::Value| serde_json::from_value::<TabEvent>(json);
        assert_eq!(parse(serde_json::json!({"kind":"number","digit":3})).unwrap(), TabEvent::Number { digit: 3 });
        assert_eq!(parse(serde_json::json!({"kind":"footer_hover","inside":true})).unwrap(), TabEvent::FooterHover { inside: true });
        assert_eq!(parse(serde_json::json!({"kind":"reopen_closed_tab"})).unwrap(), TabEvent::ReopenClosedTab);
        assert_eq!(parse(serde_json::json!({"kind":"location","progress":12,"own_footer":true,"input":false})).unwrap(),
            TabEvent::Location { progress: Some(12), own_footer: true, input: false });
        assert_eq!(parse(serde_json::json!({"kind":"commands_seen"})).unwrap(), TabEvent::CommandsSeen);
        assert!(parse(serde_json::json!({"kind":"location","progress":300,"own_footer":false,"input":false})).is_err(), "a percent is a u8");
        assert!(parse(serde_json::json!({"kind":"location","progress":null,"own_footer":false,"input":false,"html":"<b>"})).is_err());
        for junk in [serde_json::json!({"kind":"open","path":"/etc/passwd"}), serde_json::json!({"kind":"number","digit":3,"path":"/x"}),
            serde_json::json!({"kind":"number","digit":-1}), serde_json::json!({"kind":"relative"}), serde_json::json!("new_tab"), serde_json::json!({})] {
            assert!(parse(junk.clone()).is_err(), "{junk}");
        }
    }

    #[test]
    fn a_reader_about_to_be_swapped_in_is_told_with_its_token() {
        let messages = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&messages);
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(json) = body { sink.lock().unwrap().push(json); }
            Ok(())
        });
        let mut state = HashMap::new();
        let mut session = Session::served_from("b0123456789abcdef0123456789abcdef", b"");
        session.lifecycle = Some(channel);
        state.insert("7".to_string(), session);
        tell_shown_in(&state, "7", 1);
        tell_shown_in(&state, "7", 12);
        tell_shown_in(&state, "8", 3);
        assert_eq!(*messages.lock().unwrap(), ["\"shown:1\"", "\"shown:12\""]);
        state.get_mut("7").unwrap().committed = false;
        tell_shown_in(&state, "7", 4);
        assert_eq!(messages.lock().unwrap().len(), 2, "an uncommitted reader is not told");
    }

    #[test]
    fn shell_events_target_the_shell_webview() {
        assert_eq!(shell_target(), EventTarget::Webview { label: "main".into() });
    }

    #[test]
    fn closing_a_reader_closes_its_window_only_when_it_is_alone_there() {
        // A reader in its own window: the window closes (and its Destroyed cleanup runs).
        assert!(closes_window("epub-7", ["epub-7"].into_iter()));
        // A reader hosted inside `main` beside the shell: only the webview closes.
        assert!(!closes_window("epub-7", ["main", "epub-7"].into_iter()));
        assert!(!closes_window("epub-7", ["epub-7", "epub-8"].into_iter()));
        // Already gone from its window's list: closing the window is the only way left.
        assert!(closes_window("epub-7", std::iter::empty()));
    }

    #[test]
    fn a_reader_saves_only_its_own_sessions_epub_preferences() {
        let sessions = Sessions::default();
        sessions.0.lock().unwrap().insert("7".into(), Session { path: "/book.epub".into(), key: "/book.epub".into(), bytes: Arc::from([]), ready: None, generation: 1, committed: true, lifecycle: None, snapshot: None, host: String::new() });
        let directory = std::env::temp_dir().join(format!("clio-epub-preferences-{}-{}", std::process::id(), NEXT_SESSION.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&directory).unwrap();
        let destination = directory.join("settings.json");
        let lock = Mutex::new(());
        let wanted = serde_json::json!({"version":1,"theme":"sepia","fontScale":130,"extra":true});
        for caller in ["main", "epub-8", "epub-", "workspace"] {
            assert!(save_session_preferences(&sessions, caller, "7", &wanted, &destination, &lock).is_err(), "{caller}");
        }
        assert!(save_session_preferences(&sessions, "epub-8", "8", &wanted, &destination, &lock).is_err(), "closed session");
        assert!(!destination.exists());
        std::fs::write(&destination, br#"{"version":1,"revision":2,"pdfRecolor":{"recolor":true}}"#).unwrap();
        let saved = save_session_preferences(&sessions, "epub-7", "7", &wanted, &destination, &lock).unwrap();
        assert_eq!(saved["value"]["theme"], "sepia");
        assert!(saved["value"].get("extra").is_none(), "validated like any save");
        let stored = super::super::settings::load(&destination).unwrap();
        assert_eq!(stored["epub"]["fontScale"], 130);
        assert_eq!(stored["pdfRecolor"]["recolor"], true, "only the epub section changes");
        assert_eq!(opening_preferences(&destination, &lock)["theme"], "sepia");
        std::fs::write(&destination, br#"{"version":9}"#).unwrap();
        assert_eq!(opening_preferences(&destination, &lock), super::super::settings::default_section("epub").unwrap(), "a newer store opens with defaults");
        assert_eq!(opening_section(&destination, &lock, "chrome"), serde_json::json!({"size":11,"appearance":"system"}), "the chrome section opens with its defaults too");
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_reader_saves_and_reads_only_its_own_sessions_chrome() {
        let sessions = Sessions::default();
        sessions.0.lock().unwrap().insert("7".into(), Session { path: "/book.epub".into(), key: "/book.epub".into(), bytes: Arc::from([]), ready: None, generation: 1, committed: true, lifecycle: None, snapshot: None, host: String::new() });
        let directory = std::env::temp_dir().join(format!("clio-epub-chrome-{}-{}", std::process::id(), NEXT_SESSION.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&directory).unwrap();
        let destination = directory.join("settings.json");
        let lock = Mutex::new(());
        for caller in ["main", "epub-8", "epub-", "workspace"] {
            assert!(save_session_chrome(&sessions, caller, "7", Some(&serde_json::json!(14)), None, &destination, &lock).is_err(), "{caller}");
            assert!(save_session_chrome(&sessions, caller, "7", None, Some(&serde_json::json!("dark")), &destination, &lock).is_err(), "{caller} appearance");
            assert!(read_session_chrome(&sessions, caller, "7", &destination, &lock).is_err(), "{caller} read");
        }
        assert!(save_session_chrome(&sessions, "epub-8", "8", Some(&serde_json::json!(14)), None, &destination, &lock).is_err(), "closed session");
        assert!(!destination.exists());
        std::fs::write(&destination, br#"{"version":1,"revision":2,"pdfRecolor":{"recolor":true},"epub":{"version":1,"theme":"sepia"},"chrome":{"size":12,"appearance":"dark"}}"#).unwrap();
        let saved = save_session_chrome(&sessions, "epub-7", "7", Some(&serde_json::json!(15)), None, &destination, &lock).unwrap();
        assert_eq!(saved["value"], serde_json::json!({"size": 14, "appearance": "dark"}), "normalised to the nearest step; the stored appearance kept");
        let stored = super::super::settings::load(&destination).unwrap();
        assert_eq!(stored["chrome"]["size"], 14);
        assert_eq!(stored["pdfRecolor"]["recolor"], true, "only the chrome section changes");
        assert_eq!(stored["epub"]["theme"], "sepia", "only the chrome section changes");
        assert_eq!(read_session_chrome(&sessions, "epub-7", "7", &destination, &lock).unwrap(), serde_json::json!({"size": 14, "appearance": "dark"}));
        let saved = save_session_chrome(&sessions, "epub-7", "7", None, Some(&serde_json::json!("light")), &destination, &lock).unwrap();
        assert_eq!(saved["value"], serde_json::json!({"size": 14, "appearance": "light"}), "an appearance change keeps the stored size");
        let stored = super::super::settings::load(&destination).unwrap();
        assert_eq!(stored["epub"]["theme"], "sepia", "only the chrome section changes");
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn a_reader_cannot_change_where_epubs_open() {
        let sessions = Sessions::default();
        sessions.0.lock().unwrap().insert("7".into(), Session { path: "/book.epub".into(), key: "/book.epub".into(), bytes: Arc::from([]), ready: None, generation: 1, committed: true, lifecycle: None, snapshot: None, host: String::new() });
        let directory = std::env::temp_dir().join(format!("clio-epub-placement-{}-{}", std::process::id(), NEXT_SESSION.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&directory).unwrap();
        let destination = directory.join("settings.json");
        let lock = Mutex::new(());
        std::fs::write(&destination, br#"{"version":1,"revision":1,"workspace":{"epubPlacement":"window"}}"#).unwrap();
        // Whatever a reader sends, its saves land in `epub` or `chrome` only.
        let smuggled = serde_json::json!({"version":1,"theme":"sepia","workspace":{"epubPlacement":"main"},"epubPlacement":"main"});
        save_session_preferences(&sessions, "epub-7", "7", &smuggled, &destination, &lock).unwrap();
        let workspace = serde_json::json!({"epubPlacement":"main"});
        save_session_chrome(&sessions, "epub-7", "7", Some(&workspace), Some(&workspace), &destination, &lock).unwrap();
        let stored = super::super::settings::load(&destination).unwrap();
        assert_eq!(stored["workspace"], serde_json::json!({"epubPlacement":"window"}));
        assert!(stored["epub"].get("workspace").is_none() && stored["epub"].get("epubPlacement").is_none());
        assert_eq!(stored["chrome"], serde_json::json!({"size":11,"appearance":"system"}), "junk falls back to the chrome defaults");
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn older_committed_session_cannot_save_over_a_newer_one_for_the_same_path() {
        let sessions = Sessions::default();
        {
            let mut state = sessions.0.lock().unwrap();
            for (id, generation) in [("old", 1), ("new", 2)] {
                state.insert(id.into(), Session { path: "/selected/book.epub".into(), key: "/selected/book.epub".into(), bytes: Arc::from([]), ready: None, generation, committed: true, lifecycle: None, snapshot: None, host: String::new() });
            }
        }
        let destination = std::env::temp_dir().join(format!("clio-epub-superseded-{}-{}.json", std::process::id(), NEXT_SESSION.fetch_add(1, Ordering::Relaxed)));
        let lock = Mutex::new(());
        assert_eq!(save_session_position(&sessions, "epub-old", "old", "epubcfi(/6/2!/4/2/1:0)".into(), &destination, &lock),
            Err("Superseded EPUB session".to_string()));
        assert!(!destination.exists());
        save_session_position(&sessions, "epub-new", "new", "epubcfi(/6/4!/4/2/1:20)".into(), &destination, &lock).unwrap();
        assert!(std::fs::read_to_string(&destination).unwrap().contains("epubcfi(/6/4!/4/2/1:20)"));
        std::fs::remove_file(&destination).unwrap();
        // The book's view follows the same rules, and is only ever an EPUB view.
        let view = |value: serde_json::Value| serde_json::from_value::<crate::reading_views::ReadingView>(value).unwrap();
        let continuous = || view(serde_json::json!({"kind":"epub","flow":"continuous"}));
        let pdf = view(serde_json::json!({"kind":"pdf","zoom":{"mode":"fit-page"},"viewMode":"single","continuous":true}));
        assert_eq!(save_session_view(&sessions, "epub-old", "old", continuous(), &destination, &lock), Err("Superseded EPUB session".to_string()));
        assert!(save_session_view(&sessions, "epub-new", "new", pdf, &destination, &lock).is_err());
        assert!(save_session_view(&sessions, "epub-old", "new", continuous(), &destination, &lock).is_err(), "another reader's session");
        assert!(save_session_view(&sessions, "main", "new", continuous(), &destination, &lock).is_err(), "the shell");
        assert!(!destination.exists());
        save_session_view(&sessions, "epub-new", "new", continuous(), &destination, &lock).unwrap();
        assert_eq!(crate::reading_views::load(&destination, "/selected/book.epub", &lock), Some(continuous()));
        std::fs::remove_file(destination).unwrap();
    }

    fn epub_snapshot() -> serde_json::Value {
        serde_json::json!({ "version": 1, "format": "epub",
            "position": { "kind": "epub", "cfi": "epubcfi(/6/4!/4/2/1:0)", "cfiModel": "foliate-html-v1" },
            "view": { "kind": "epub", "flow": "continuous" }, "search": { "query": "reading", "active": 1 } })
    }

    #[test]
    fn epub_snapshots_are_capped_and_validated() {
        assert!(validate_epub_snapshot(epub_snapshot()).is_ok());
        let mut big = epub_snapshot();
        big["padding"] = serde_json::Value::String("x".repeat(MAX_SNAPSHOT_BYTES));
        assert_eq!(validate_epub_snapshot(big).unwrap_err(), "EPUB snapshot too large");
        for (pointer, value) in [
            ("/format", serde_json::json!("pdf")),
            ("/version", serde_json::json!(2)),
            ("/position/cfiModel", serde_json::json!("epubjs-v0")),
            ("/position/cfi", serde_json::json!("/6/4!/4")),
            ("/position/cfi", serde_json::json!("epubcfi()")),
            ("/position/cfi", serde_json::json!("epubcfi(/6\n/4)")),
            ("/view/kind", serde_json::json!("pdf")),
        ] {
            let mut invalid = epub_snapshot();
            *invalid.pointer_mut(pointer).unwrap() = value;
            assert!(validate_epub_snapshot(invalid).is_err(), "accepted {pointer}");
        }
        for key in ["path", "sessionId", "lease"] {
            let mut nested = epub_snapshot();
            nested["search"][key] = serde_json::json!("x");
            assert_eq!(validate_epub_snapshot(nested).unwrap_err(), "EPUB snapshot names a document or session");
        }
    }

    #[test]
    fn a_retired_snapshot_is_collected_once_and_bounded() {
        let store = RetiredSnapshots::default();
        deposit_snapshot(&store, "1", None).unwrap();
        assert_eq!(collect_snapshot(&store, "1").unwrap(), None);
        assert!(deposit_snapshot(&store, "1", Some(serde_json::json!({ "version": 1, "path": "/etc/passwd" }))).is_err());
        assert_eq!(collect_snapshot(&store, "1").unwrap(), None);
        deposit_snapshot(&store, "1", Some(epub_snapshot())).unwrap();
        assert_eq!(collect_snapshot(&store, "1").unwrap(), Some(epub_snapshot()));
        assert_eq!(collect_snapshot(&store, "1").unwrap(), None);
        for id in 0..MAX_RETIRED_SNAPSHOTS { deposit_snapshot(&store, &id.to_string(), Some(epub_snapshot())).unwrap(); }
        assert!(deposit_snapshot(&store, "overflow", Some(epub_snapshot())).is_err());
        assert!(deposit_snapshot(&store, "0", Some(epub_snapshot())).is_ok(), "replacing a held snapshot stays allowed");
    }

    #[test]
    fn a_channel_registered_after_commit_is_told_at_once() {
        let messages = Arc::new(Mutex::new(Vec::new()));
        let channel = |sink: Arc<Mutex<Vec<String>>>| Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(json) = body { sink.lock().unwrap().push(json); }
            Ok(())
        });
        let mut pending = Session { path: "/selected/book.epub".into(), key: "/selected/book.epub".into(), bytes: Arc::from([]), ready: None, generation: 1, committed: false, lifecycle: None, snapshot: None, host: String::new() };
        register_lifecycle(&mut pending, channel(Arc::clone(&messages)));
        assert!(messages.lock().unwrap().is_empty());
        let mut committed = Session { path: "/selected/book.epub".into(), key: "/selected/book.epub".into(), bytes: Arc::from([]), ready: None, generation: 1, committed: true, lifecycle: None, snapshot: None, host: String::new() };
        register_lifecycle(&mut committed, channel(Arc::clone(&messages)));
        assert_eq!(*messages.lock().unwrap(), vec!["\"committed\"".to_string()]);
        assert!(committed.lifecycle.is_some());
    }

    #[test]
    fn first_commit_notifies_the_reader_once() {
        let messages = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&messages);
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(json) = body { sink.lock().unwrap().push(json); }
            Ok(())
        });
        let mut session = Session { path: "/selected/book.epub".into(), key: "/selected/book.epub".into(), bytes: Arc::from([]), ready: None, generation: 1, committed: false, lifecycle: Some(channel), snapshot: None, host: String::new() };
        commit_session(&mut session);
        commit_session(&mut session);
        assert!(session.committed);
        assert_eq!(*messages.lock().unwrap(), vec!["\"committed\"".to_string()]);
        let mut legacy = Session { path: "/selected/book.epub".into(), key: "/selected/book.epub".into(), bytes: Arc::from([]), ready: None, generation: 1, committed: false, lifecycle: None, snapshot: None, host: String::new() };
        commit_session(&mut legacy);
        assert!(legacy.committed);
    }

    #[test]
    fn drain_reaches_only_a_committed_reader_with_a_retirement_channel() {
        let sent = Arc::new(AtomicU64::new(0));
        let counter = Arc::clone(&sent);
        let channel = Channel::new(move |_| { counter.fetch_add(1, Ordering::SeqCst); Ok(()) });
        let mut state = HashMap::new();
        let session = |committed, lifecycle: Option<Channel<String>>| Session { path: "/selected/book.epub".into(), key: "/selected/book.epub".into(), bytes: Arc::from([]), ready: None, generation: 1, committed, lifecycle, snapshot: None, host: String::new() };
        state.insert("committed".to_string(), session(true, Some(channel.clone())));
        state.insert("candidate".to_string(), session(false, Some(channel)));
        state.insert("legacy".to_string(), session(true, None));
        assert!(request_drain(&state, "committed"));
        assert!(!request_drain(&state, "candidate"));
        assert!(!request_drain(&state, "legacy"));
        assert!(!request_drain(&state, "missing"));
        assert_eq!(sent.load(Ordering::SeqCst), 1);
        // Draining never removes the session: the reader closes it, or the shell retires it.
        assert!(state.contains_key("committed"));
    }
    #[test]
    fn session_access_requires_exact_live_reader() {
        let sessions = Sessions::default();
        sessions.0.lock().unwrap().insert("1".into(), Session { path: "/selected/book.epub".into(), key: "/selected/book.epub".into(), bytes: Arc::from([]), ready: None, generation: 0, committed: true, lifecycle: None, snapshot: None, host: String::new() });
        assert!(authorized_sessions(&sessions, "main", "1").is_err());
        assert!(authorized_sessions(&sessions, "epub-2", "1").is_err());
        assert_eq!(authorized_sessions(&sessions, "epub-1", "1").unwrap().get("1").unwrap().path, "/selected/book.epub");
        sessions.0.lock().unwrap().remove("1");
        assert!(authorized_sessions(&sessions, "epub-1", "1").is_err());
    }

    #[test]
    fn retired_session_cannot_overwrite_a_newer_saved_position() {
        let sessions = Sessions::default();
        sessions.0.lock().unwrap().insert("1".into(), Session { path: "/selected/book.epub".into(), key: "/selected/book.epub".into(), bytes: Arc::from([]), ready: None, generation: 0, committed: true, lifecycle: None, snapshot: None, host: String::new() });
        let destination = std::env::temp_dir().join(format!("clio-foliate-stale-{}-{}.json", std::process::id(), NEXT_SESSION.fetch_add(1, Ordering::Relaxed)));
        let lock = Mutex::new(());
        let newer = "epubcfi(/6/4!/4/2/1:20)";
        save_session_position(&sessions, "epub-1", "1", newer.into(), &destination, &lock).unwrap();
        let saved = std::fs::read(&destination).unwrap();
        assert!(save_session_position(&sessions, "epub-2", "1", "epubcfi(/6/2!/4/2/1:0)".into(), &destination, &lock).is_err());
        assert_eq!(std::fs::read(&destination).unwrap(), saved);
        sessions.0.lock().unwrap().remove("1");
        let before = std::fs::read(&destination).unwrap();
        assert!(save_session_position(&sessions, "epub-1", "1", "epubcfi(/6/2!/4/2/1:0)".into(), &destination, &lock).is_err());
        assert_eq!(std::fs::read(&destination).unwrap(), before);
        std::fs::remove_file(destination).unwrap();
    }

    #[test]
    fn pending_save_serializes_with_retirement_and_newer_session() {
        use std::sync::{mpsc, TryLockError};
        use std::time::{Duration, Instant};

        let sessions = Sessions::default();
        sessions.0.lock().unwrap().insert("old".into(), Session {
            path: "/selected/book.epub".into(), key: "/selected/book.epub".into(), bytes: Arc::from([]),
            ready: None, generation: 0, committed: true, lifecycle: None, snapshot: None, host: String::new(),
        });
        let directory = super::super::tests::TestDirectory::new();
        let destination = directory.0.join("reading-positions.json");
        let lock = Mutex::new(());
        let position_guard = lock.lock().unwrap();
        let newer = "epubcfi(/6/4!/4/2/1:20)";
        std::thread::scope(|scope| {
            let (sessions, destination, lock) = (&sessions, &destination, &lock);
            let (started, received) = mpsc::channel();
            let old_save = scope.spawn(move || {
                started.send(()).unwrap();
                save_session_position(&sessions, "epub-old", "old",
                    "epubcfi(/6/2!/4/2/1:0)".into(), &destination, &lock)
            });
            received.recv_timeout(Duration::from_secs(5)).unwrap();
            // The position lock is held here: once authorization is locked,
            // the real save must be pending inside the storage transaction.
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                match sessions.0.try_lock() {
                    Err(TryLockError::WouldBlock) => break,
                    Err(TryLockError::Poisoned(_)) => panic!("unexpected session poison"),
                    Ok(guard) => drop(guard),
                }
                assert!(Instant::now() < deadline, "save did not acquire authorization");
                std::thread::yield_now();
            }
            let (retiring, retirement_started) = mpsc::channel();
            let replacement = scope.spawn(move || {
                retiring.send(()).unwrap();
                {
                    let mut state = sessions.0.lock().unwrap();
                    state.remove("old").unwrap();
                    state.insert("new".into(), Session {
                        path: "/selected/book.epub".into(), key: "/selected/book.epub".into(), bytes: Arc::from([]),
                        ready: None, generation: 1, committed: true, lifecycle: None, snapshot: None, host: String::new(),
                    });
                }
                save_session_position(&sessions, "epub-new", "new",
                    newer.into(), &destination, &lock)
            });
            retirement_started.recv_timeout(Duration::from_secs(5)).unwrap();
            assert!(matches!(sessions.0.try_lock(), Err(TryLockError::WouldBlock)));
            drop(position_guard);
            old_save.join().unwrap().unwrap();
            replacement.join().unwrap().unwrap();
        });
        let before = std::fs::read(&destination).unwrap();
        assert_eq!(super::super::read_positions(&destination).unwrap()
            .remove("/selected/book.epub").unwrap().into_epub().unwrap().cfi, newer);
        assert_eq!(save_session_position(&sessions, "epub-old", "old",
            "epubcfi(/6/2!/4/2/1:0)".into(), &destination, &lock).unwrap_err(),
            "Closed EPUB session");
        assert_eq!(std::fs::read(destination).unwrap(), before);
    }

    #[test]
    fn cancelling_candidates_preserves_committed_publication() {
        let sessions = Sessions::default();
        let (sender, receiver) = std::sync::mpsc::channel();
        let mut state = sessions.0.lock().unwrap();
        state.insert("current".into(), Session { path: "a.epub".into(), key: "a.epub".into(), bytes: Arc::from([1, 2, 3]), ready: None, generation: 1, committed: true, lifecycle: None, snapshot: None, host: String::new() });
        state.insert("candidate".into(), Session { path: "b.epub".into(), key: "b.epub".into(), bytes: Arc::from([4, 5, 6]), ready: Some(sender), generation: 2, committed: false, lifecycle: None, snapshot: None, host: String::new() });
        assert_eq!(cancel_pending(&mut state), vec!["candidate"]);
        assert_eq!(&*state.get("current").unwrap().bytes, &[1, 2, 3]);
        assert!(matches!(receiver.try_recv(), Err(std::sync::mpsc::TryRecvError::Disconnected)));
        drop(state);
        assert!(authorized_sessions(&sessions, "epub-candidate", "candidate").is_err());
    }
}

#[tauri::command]
pub async fn epub_bookmarks(app: AppHandle, webview: Webview, sessions: State<'_, Sessions>, session_id: String, action: String, cfi: Option<String>, label: Option<String>, ids: Vec<String>) -> Result<serde_json::Value, String> {
    let state = Arc::clone(&sessions.0);
    let caller = super::caller::webview_label(&webview).to_owned();
    super::blocking_io(move || {
        let path = app.path().app_data_dir().map_err(|e|e.to_string())?.join("bookmarks.json");
        session_bookmarks(&Sessions(state), &caller, &session_id, &app.state::<super::bookmarks::Bookmarks>(), &path, &action, cfi, label, ids)
    }).await
}

fn session_bookmarks(sessions: &Sessions, caller: &str, id: &str, bookmarks: &super::bookmarks::Bookmarks, path: &std::path::Path, action: &str, cfi: Option<String>, label: Option<String>, ids: Vec<String>) -> Result<serde_json::Value, String> {
    let live = authorized_sessions(sessions, caller, id)?;
    let session = live.get(id).ok_or("Closed EPUB session")?;
    if !session.committed { return Err("Uncommitted EPUB session".into()); }
    bookmarks.0.lock().map_err(|e|e.to_string())?.retain(|id, _| id.starts_with("pdf:") || live.contains_key(id));
    super::bookmarks::transaction(bookmarks, path, &session.key, id, action, cfi, label, ids)
}

#[cfg(test)]
mod bookmark_security_tests {
    use super::*;
    #[test]
    fn bookmark_transactions_reject_wrong_uncommitted_and_retired_callers() {
        let sessions = Sessions::default();
        let marks = super::super::bookmarks::Bookmarks::default();
        let directory = std::env::temp_dir().join(format!("clio-bookmark-session-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join("bookmarks.json");
        sessions.0.lock().unwrap().insert("1".into(), Session { path: "/canonical/book.epub".into(), key: "/canonical/book.epub".into(), bytes: Arc::from([]), ready: None, generation: 1, committed: false, lifecycle: None, snapshot: None, host: String::new() });
        let run = |caller: &str| session_bookmarks(&sessions, caller, "1", &marks, &path, "add", Some("epubcfi(/6/2!/4/1:0)".into()), Some("Chapter".into()), vec![]);
        assert!(run("main").is_err());
        assert!(run("epub-2").is_err());
        assert!(run("epub-1").is_err());
        assert!(!path.exists());
        sessions.0.lock().unwrap().get_mut("1").unwrap().committed = true;
        marks.0.lock().unwrap().insert("pdf:active".into(), vec![(0, serde_json::json!({"id":"pdf-undo"}))]);
        run("epub-1").unwrap();
        assert!(marks.0.lock().unwrap().contains_key("pdf:active"));
        let before = std::fs::read(&path).unwrap();
        sessions.0.lock().unwrap().remove("1");
        assert!(run("epub-1").is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
        std::fs::remove_dir_all(directory).unwrap();
    }
}

#[tauri::command]
pub async fn epub_highlights(app: AppHandle, webview: Webview, sessions: State<'_, Sessions>, session_id: String, action: String, draft: Option<serde_json::Value>, ids: Option<Vec<String>>) -> Result<serde_json::Value, String> {
    let caller = super::caller::webview_label(&webview).to_owned();
    let state = Sessions(Arc::clone(&sessions.0));
    super::blocking_io(move || {
        let store = app.path().app_data_dir().map_err(|e|e.to_string())?.join("highlights.json");
        session_highlights(&state, &caller, &session_id, &app.state::<super::highlights::Highlights>(), &store, &action, draft, &ids.unwrap_or_default())
    }).await
}

fn session_highlights(sessions: &Sessions, caller: &str, id: &str, highlights: &super::highlights::Highlights, store: &std::path::Path, action: &str, draft: Option<serde_json::Value>, ids: &[String]) -> Result<serde_json::Value, String> {
    let live = authorized_sessions(sessions, caller, id)?;
    let session = live.get(id).ok_or("Closed EPUB session")?;
    if !session.committed { return Err("Uncommitted EPUB session".into()); }
    if action == "authorize" { return Ok(serde_json::json!({"authorized":true})); }
    highlights.retain_undo(|id| id.starts_with("pdf:") || live.contains_key(id))?;
    super::highlights::transaction(highlights, store, &session.key, id, "epub", action, draft, ids)
}

#[cfg(test)]
mod highlight_security_tests {
 use super::*;
 #[test] fn rejects_wrong_and_retired_sessions() {
 let sessions=Sessions::default();let highlights=super::super::highlights::Highlights::default();
 let path=std::env::temp_dir().join(format!("clio-epub-highlight-auth-{}.json",std::process::id()));
 sessions.0.lock().unwrap().insert("test".into(), Session {path: "canonical.epub".into(), key: "canonical.epub".into(), bytes:Arc::from([]),ready:None,generation:1,committed:false, lifecycle: None, snapshot: None, host: String::new()});
 assert!(session_highlights(&sessions,"main","test",&highlights,&path,"list",None,&[]).is_err());
 assert!(session_highlights(&sessions,"epub-test","test",&highlights,&path,"list",None,&[]).is_err());
 sessions.0.lock().unwrap().get_mut("test").unwrap().committed=true;
 assert!(session_highlights(&sessions,"epub-test","test",&highlights,&path,"list",None,&[]).is_ok());
 std::fs::write(&path,b"{broken").unwrap();
 assert!(session_highlights(&sessions,"epub-test","test",&highlights,&path,"authorize",None,&[]).is_ok());
 assert_eq!(std::fs::read(&path).unwrap(),b"{broken");std::fs::remove_file(&path).unwrap();
 sessions.0.lock().unwrap().clear();
 assert!(session_highlights(&sessions,"epub-test","test",&highlights,&path,"list",None,&[]).is_err());assert!(!path.exists());
 }

 #[test]
 fn sessions_of_two_copies_both_save_their_highlights() {
    let root = super::super::tests::TestDirectory::new();
    let books = super::super::books::Books::quiet(&root.0);
    let (sessions, highlights) = (Sessions::default(), super::super::highlights::Highlights::default());
    let store = root.0.join("highlights.json");
    for (id, name) in [("1", "a.epub"), ("2", "b.epub")] {
        let path = root.0.join(name);
        std::fs::write(&path, b"a book").unwrap();
        let path = std::fs::canonicalize(path).unwrap().to_str().unwrap().to_owned();
        let (bytes, key) = books.read(&path).unwrap();
        books.work();
        sessions.0.lock().unwrap().insert(id.into(), Session { path, key, bytes: bytes.into(), ready: None, generation: 1, committed: true, lifecycle: None, snapshot: None, host: String::new() });
    }
    let run = |id: &str, action: &str, draft| session_highlights(&sessions, &format!("epub-{id}"), id, &highlights, &store, action, draft, &[]).unwrap();
    for (id, section) in [("1", 4), ("2", 6)] {
        let anchor = serde_json::json!({"model":"epub-cfi-range-v1","cfiModel":"foliate-html-v1","cfi":format!("epubcfi(/6/{section}!/4/2,/1:0,/1:4)"),"exact":"word","digest":"0".repeat(64)});
        run(id, "add", Some(serde_json::json!({"excerpt":"word","anchor":anchor})));
    }
    for id in ["1", "2"] { assert_eq!(run(id, "list", None)["records"].as_array().unwrap().len(), 2); }
 }

 #[test]
 fn only_a_committed_live_session_deletes_and_undoes_and_a_gone_ones_undo_goes() {
    let (sessions, highlights) = (Sessions::default(), super::super::highlights::Highlights::default());
    let path = std::env::temp_dir().join(format!("clio-epub-highlight-delete-{}.json", std::process::id()));
    std::fs::write(&path, serde_json::to_vec(&serde_json::json!({"version":1,"documents":{"book.epub":[{"version":1,"id":"a"},{"version":1,"id":"b"}]}})).unwrap()).unwrap();
    let open = |id: &str, committed| sessions.0.lock().unwrap().insert(id.into(), Session {path: "book.epub".into(), key: "book.epub".into(), bytes:Arc::from([]),ready:None,generation:1,committed, lifecycle: None, snapshot: None, host: String::new()});
    let run = |caller: &str, id: &str, action: &str| session_highlights(&sessions, caller, id, &highlights, &path, action, None, &["a".into()]);
    open("1", false);
    let before = std::fs::read(&path).unwrap();
    for action in ["delete", "undo"] {
        for (caller, id) in [("main", "1"), ("epub-2", "1"), ("epub-1", "1"), ("epub-2", "2")] { assert!(run(caller, id, action).is_err()); }
    }
    assert_eq!(std::fs::read(&path).unwrap(), before);
    open("1", true);
    assert_eq!(run("epub-1", "1", "delete").unwrap()["changed"], true);
    // Retired: refused, and what it could undo is dropped by the next reader's transaction, in case its own end missed it.
    sessions.0.lock().unwrap().clear();
    for action in ["delete", "undo"] { assert!(run("epub-1", "1", action).is_err()); }
    open("2", true);
    assert_eq!(run("epub-2", "2", "undo").unwrap()["changed"], false);
    open("1", true);
    assert_eq!(run("epub-1", "1", "undo").unwrap()["changed"], false);
    std::fs::remove_file(&path).unwrap();
 }
}

/// A reader hosted inside `main`, under Tauri's mock runtime with Clio's real
/// capability files: the ACL resolves a command from a child webview by its
/// own label (`epub-7`) even though its window is `main` (roadmap item 9).
/// This proves authority and bookkeeping only; GTK layout and focus are not
/// modelled by the mock runtime.
#[cfg(test)]
mod hosted_reader_tests {
    use super::*;
    use tauri::test::{get_ipc_response, mock_builder, MockRuntime, INVOKE_KEY};
    use tauri::webview::{InvokeRequest, WebviewBuilder};
    use tauri::{App, LogicalPosition, LogicalSize, WebviewWindowBuilder};

    const READER_URL: &str = "clio-epub://b0123456789abcdef0123456789abcdef/epub-reader.html?epubSession=7";
    const SHELL_URL: &str = "tauri://localhost/";

    fn app() -> App<MockRuntime> {
        mock_builder()
            // As in the app: a registered scheme makes the reader's page a local origin.
            .register_uri_scheme_protocol(super::super::epub_origin::SCHEME, |_, _| tauri::http::Response::new(std::borrow::Cow::Borrowed(&[][..])))
            .manage(Sessions::default())
            .manage(Readers::default())
            .manage(spare_reader::SpareReader::default())
            .manage(super::super::main_view::MainView::default())
            .manage(super::super::bookmarks::Bookmarks::default())
            .manage(super::super::highlights::Highlights::default())
            .manage(RetiredSnapshots::default())
            // Every command "runs" here. The ACL refuses a command before any handler
            // runs, from the capability files compiled into the context, so a command
            // that resolves means the caller holds its permission.
            .invoke_handler(spare_reader::gated(|invoke| { invoke.resolver.resolve("ran"); true }))
            .build(tauri::generate_context!(test = true))
            .expect("mock app")
    }

    /// `get_ipc_response` takes `AsRef<Webview>`, which a bare child webview is not.
    struct Calling<'a>(&'a Webview<MockRuntime>);
    impl AsRef<Webview<MockRuntime>> for Calling<'_> { fn as_ref(&self) -> &Webview<MockRuntime> { self.0 } }

    fn invoke(webview: &Webview<MockRuntime>, url: &str, cmd: &str) -> Result<tauri::ipc::InvokeResponseBody, serde_json::Value> {
        get_ipc_response(&Calling(webview), InvokeRequest {
            cmd: cmd.into(), callback: tauri::ipc::CallbackFn(0), error: tauri::ipc::CallbackFn(1),
            url: url.parse().unwrap(), body: tauri::ipc::InvokeBody::default(), headers: Default::default(),
            invoke_key: INVOKE_KEY.to_string(),
        })
    }

    /// The shell window `main` with a reader `epub-7` hosted inside it.
    fn host(app: &App<MockRuntime>) -> (Webview<MockRuntime>, Webview<MockRuntime>) {
        let main = WebviewWindowBuilder::new(app, "main", WebviewUrl::default()).build().unwrap();
        let reader = main.as_ref().window().add_child(
            WebviewBuilder::new("epub-7", WebviewUrl::CustomProtocol(READER_URL.parse().unwrap())),
            LogicalPosition::new(0.0, 0.0), LogicalSize::new(800.0, 600.0)).unwrap();
        (main.as_ref().clone(), reader)
    }

    #[test]
    fn a_reader_hosted_in_main_gets_only_the_reader_capability() {
        let app = app();
        let (shell, reader) = host(&app);
        assert_eq!(reader.window().label(), "main", "hosted inside the shell's window");
        for cmd in ["read_pdf_file", "load_settings", "save_settings", "create_epub_session", "show_main_view"] {
            assert!(invoke(&shell, SHELL_URL, cmd).is_ok(), "the shell may call {cmd}");
            assert!(invoke(&reader, READER_URL, cmd).is_err(), "a reader hosted in main must not call {cmd}");
        }
        for cmd in ["close_epub_session", "save_epub_session_preferences", "request_epub_open", "forward_epub_tab_event"] {
            assert!(invoke(&reader, READER_URL, cmd).is_ok(), "the reader may call {cmd}");
            assert!(invoke(&shell, SHELL_URL, cmd).is_err(), "the shell must not call reader command {cmd}");
        }
        // No core permission at all: a hosted reader cannot listen to the shell's events.
        assert!(invoke(&reader, READER_URL, "plugin:event|listen").is_err());
        assert!(invoke(&reader, READER_URL, "plugin:window|set_title").is_err());
    }

    /// The webview `epub-7` of `host`, started as the spare; its guards as built.
    fn spare(app: &App<MockRuntime>) -> ReaderGuards {
        let mut guards = None;
        tauri::async_runtime::block_on(spare_reader::start(app.handle(), || "7".into(), |_, destination| {
            guards = Some(ReaderGuards::new(destination));
            async { Ok(()) }
        })).unwrap();
        guards.expect("built")
    }

    #[test]
    fn a_spare_reader_has_no_permission_until_it_reaches_its_book() {
        let app = app();
        let (shell, reader) = host(&app);
        let guards = spare(&app);
        let navigate = guards.navigation();
        let commands: Vec<String> = serde_json::from_str::<serde_json::Value>(include_str!("../capabilities/epub-reader.json")).unwrap()["permissions"]
            .as_array().unwrap().iter().map(|name| name.as_str().unwrap().strip_prefix("allow-").unwrap().replace('-', "_")).collect();
        assert_eq!(commands.len(), 13);
        let refused = |when: &str| for cmd in &commands {
            for url in [READER_URL, SHELL_URL, "about:blank"] { assert!(invoke(&reader, url, cmd).is_err(), "{when}: a spare called {cmd} from {url}"); }
        };
        refused("waiting");
        assert!(invoke(&shell, SHELL_URL, "load_settings").is_ok(), "the shell is not affected");
        // It can go nowhere, not even to a blank page or a book's address.
        let page: tauri::Url = READER_URL.parse().unwrap();
        for url in [READER_URL, "clio-epub://spare/", "about:blank", "about:srcdoc", SHELL_URL, "https://example.com/"] {
            assert!(!navigate(&url.parse().unwrap()), "a spare went to {url}");
        }
        // Nor be shown, nor served anything.
        assert!(main_view(app.handle(), Some("7")).is_err());
        // Taken for a book, it may go to that book's page only, and may call nothing before that.
        let taken = tauri::async_runtime::block_on(spare_reader::take(app.handle())).expect("the spare");
        assert!(taken.destination.set(page.clone()));
        refused("taken");
        assert!(!navigate(&"clio-epub://bfedcba9876543210fedcba9876543210/epub-reader.html?epubSession=7".parse().unwrap()));
        refused("sent elsewhere");
    }

    #[test]
    fn a_spare_reader_becomes_one_books_reader_and_never_a_second_ones() {
        let app = app();
        let (_shell, reader) = host(&app);
        let guards = spare(&app);
        let navigate = guards.navigation();
        // Asked for again while there is one: no second.
        tauri::async_runtime::block_on(spare_reader::start(app.handle(), || panic!("a second spare"), |_, _| async { Ok(()) })).unwrap();
        let taken = tauri::async_runtime::block_on(spare_reader::take(app.handle())).expect("the spare");
        assert!(tauri::async_runtime::block_on(spare_reader::take(app.handle())).is_none(), "taken twice");
        let page: tauri::Url = READER_URL.parse().unwrap();
        assert!(taken.destination.set(page.clone()));
        assert!(!taken.destination.set("clio-epub://bfedcba9876543210fedcba9876543210/epub-reader.html?epubSession=7".parse().unwrap()), "sent to a second book");
        assert!(navigate(&page), "its book's page");
        assert!(invoke(&reader, READER_URL, "forward_epub_tab_event").is_ok(), "a reader like any other now");
        assert!(invoke(&reader, READER_URL, "read_pdf_file").is_err());
        assert!(!navigate(&page), "once only");
        // The open is over: the reader a book took stays.
        tauri::async_runtime::block_on(spare_reader::end(app.handle(), |id| panic!("closed the book's reader {id}")));
        assert!(app.handle().get_webview("epub-7").is_some());
    }

    #[test]
    fn a_spare_readers_refused_first_load_asked_about_late_does_not_cost_the_book_its_page() {
        let app = app();
        let (_shell, reader) = host(&app);
        let guards = spare(&app);
        let navigate = guards.navigation();
        let taken = tauri::async_runtime::block_on(spare_reader::take(app.handle())).expect("the spare");
        let page: tauri::Url = READER_URL.parse().unwrap();
        assert!(taken.destination.set(page.clone()));
        // A book picked at once on a busy computer: WebKit asks about both loads only now.
        assert!(!navigate(&spare_reader::nowhere()), "still refused");
        assert!(invoke(&reader, READER_URL, "forward_epub_tab_event").is_err(), "and gives no permission");
        assert!(navigate(&page), "its book's page");
        assert!(!navigate(&page), "once only");
    }

    #[test]
    fn a_cancelled_picker_closes_the_spare_reader() {
        let app = app();
        let (_shell, _reader) = host(&app);
        spare(&app);
        tauri::async_runtime::block_on(spare_reader::end(app.handle(), |id| close_spare(app.handle(), id)));
        assert!(app.handle().get_webview("epub-7").is_none(), "its webview is gone");
        assert!(app.handle().get_window("main").is_some(), "the shell's window stays");
        assert!(tauri::async_runtime::block_on(spare_reader::take(app.handle())).is_none(), "no book can get it");
        tauri::async_runtime::block_on(spare_reader::end(app.handle(), |_| panic!("closed twice")));
    }

    #[test]
    fn a_hosted_reader_is_found_by_its_label_and_closed_as_a_webview() {
        let app = app();
        let (_shell, reader) = host(&app);
        let handle = app.handle();
        assert!(handle.get_webview_window("epub-7").is_none(), "why lookups use get_webview: a child is no webview window");
        assert!(handle.get_webview_window("main").is_none(), "nor is the shell once it hosts a reader");
        assert!(handle.get_window("main").is_some());
        assert_eq!(reader_webview(handle, "7").map(|found| found.label().to_owned()).as_deref(), Some("epub-7"));
        assert_eq!(reader_webviews(handle).iter().map(|found| found.label().to_owned()).collect::<Vec<_>>(), ["epub-7"]);
        let window = reader.window();
        assert!(!closes_window("epub-7", window.webviews().iter().map(|webview| webview.label())), "only the webview closes, never the shell's window");
    }

    #[test]
    fn the_shell_shows_itself_or_a_reader_hosted_in_main_only() {
        let app = app();
        let (shell, _reader) = host(&app);
        let handle = app.handle();
        assert_eq!(main_view(handle, None).unwrap().label(), "main");
        assert!(main_view(handle, Some("7")).is_err(), "not a recorded reader yet");
        handle.state::<Readers>().0.lock().unwrap().insert("7".into(), Placement::Window);
        assert!(main_view(handle, Some("7")).is_err(), "a reader in its own window is never shown in main");
        handle.state::<Readers>().0.lock().unwrap().insert("7".into(), Placement::Main);
        assert_eq!(main_view(handle, Some("7")).unwrap().label(), "epub-7");
        handle.state::<Readers>().0.lock().unwrap().insert("8".into(), Placement::Main);
        assert!(main_view(handle, Some("8")).is_err(), "recorded but no webview");
        for junk in ["", "7 ", "../7", "main"] { assert!(main_view(handle, Some(junk)).is_err(), "{junk:?}"); }
        drop(shell);
    }

    #[test]
    fn two_hosted_readers_close_one_at_a_time_and_leave_the_shell() {
        let app = app();
        let (_shell, first) = host(&app);
        let second = first.window().add_child(
            WebviewBuilder::new("epub-8", WebviewUrl::CustomProtocol(READER_URL.replace("=7", "=8").parse().unwrap())),
            LogicalPosition::new(0.0, 0.0), LogicalSize::new(800.0, 600.0)).unwrap();
        let handle = app.handle();
        for id in ["7", "8"] {
            handle.state::<Readers>().0.lock().unwrap().insert(id.into(), Placement::Main);
            handle.state::<Sessions>().0.lock().unwrap().insert(id.into(), Session::served_from("b0123456789abcdef0123456789abcdef", b""));
        }
        assert_eq!(reader_webviews(handle).len(), 2);
        close_reader(&first).unwrap();
        assert!(handle.get_webview("epub-7").is_none());
        assert!(handle.get_webview("epub-8").is_some(), "the other hosted reader stays open");
        assert!(handle.state::<Sessions>().0.lock().unwrap().contains_key("8"));
        assert_eq!(main_view(handle, Some("8")).unwrap().label(), "epub-8", "and can be shown again");
        close_reader(&second).unwrap();
        assert!(handle.get_window("main").is_some(), "the shell's window stays");
        assert!(handle.state::<Readers>().0.lock().unwrap().is_empty());
    }

    #[test]
    fn a_reader_closed_on_screen_keeps_its_webview_until_the_swap_but_can_do_nothing() {
        use super::super::main_view::{MainView, Screen};
        let app = app();
        let (_shell, reader) = host(&app);
        let handle = app.handle();
        handle.state::<Readers>().0.lock().unwrap().insert("7".into(), Placement::Main);
        handle.state::<Sessions>().0.lock().unwrap().insert("7".into(), Session::served_from("b0123456789abcdef0123456789abcdef", b""));
        let view = handle.state::<MainView>();
        {
            let mut swap = view.0.lock().unwrap();
            let asked = swap.request(1, Screen::Reader { session: "7".into() }, false);
            let (_, token) = asked.tell.expect("the reader is told it is about to show");
            assert!(swap.reader_ready("7", token).swapped.is_some(), "reader 7 is on screen");
        }
        close_reader(&reader).unwrap();
        assert!(handle.get_webview("epub-7").is_some(), "on screen: its webview stays until the next swap");
        assert!(handle.state::<Readers>().0.lock().unwrap().is_empty(), "but its cleanup is done at once");
        assert!(handle.state::<Sessions>().0.lock().unwrap().is_empty());
        assert!(main_view(handle, Some("7")).is_err(), "it cannot be asked for again");
        let sessions = handle.state::<Sessions>();
        assert!(authorized_sessions(&sessions, "epub-7", "7").is_err(), "nor act on its session");
        // The next swap ends it.
        let step = view.0.lock().unwrap().request(2, Screen::Shell, false);
        assert!(step.swapped.is_none(), "the shell must draw first");
        let swapped = view.0.lock().unwrap().shell_ready(2).swapped.expect("swapped");
        assert!(handle.get_webview("epub-7").is_some(), "it stays under the next page until that is painted");
        let number = swapped.linger.expect("it lingers");
        assert_eq!(view.0.lock().unwrap().lingered(number).as_deref(), Some("7"), "then it is closed");
    }

    /// Reader 7 in `main`, committed, has just deleted a highlight.
    fn deleted_a_highlight(app: &App<MockRuntime>, path: &std::path::Path) {
        host(app);
        app.state::<Readers>().0.lock().unwrap().insert("7".into(), Placement::Main);
        let mut session = Session::served_from("b0123456789abcdef0123456789abcdef", b"");
        session.path = "book.epub".into();
        session.committed = true;
        app.state::<Sessions>().0.lock().unwrap().insert("7".into(), session);
        std::fs::write(path, serde_json::to_vec(&serde_json::json!({"version":1,"documents":{"book.epub":[{"version":1,"id":"a"}]}})).unwrap()).unwrap();
        let deleted = super::super::highlights::transaction(&app.state(), path, "book.epub", "7", "epub", "delete", None, &["a".into()]).unwrap();
        assert_eq!(deleted["changed"], true);
    }
    fn can_undo(app: &App<MockRuntime>, path: &std::path::Path) -> bool {
        super::super::highlights::transaction(&app.state(), path, "book.epub", "7", "epub", "undo", None, &[]).unwrap()["changed"] == true
    }

    #[test]
    fn a_readers_highlight_undo_goes_with_it_however_it_ends() {
        type End = fn(&App<MockRuntime>);
        let ends: [(&str, bool, End); 4] = [
            ("nothing ended", true, |_| {}),
            // What close_epub_session and retire_epub_session call.
            ("its session was closed or retired", false, |app| forget_undo(app.handle(), "7").unwrap()),
            ("its webview went", false, |app| reader_closed(app.handle(), "7")),
            ("the app shut down", false, |app| shutdown_sessions(app.handle())),
        ];
        for (index, (name, kept, end)) in ends.into_iter().enumerate() {
            let app = app();
            let path = std::env::temp_dir().join(format!("clio-highlight-undo-{index}-{}.json", std::process::id()));
            deleted_a_highlight(&app, &path);
            end(&app);
            assert_eq!(can_undo(&app, &path), kept, "{name}");
            std::fs::remove_file(&path).unwrap();
        }
    }

    #[test]
    fn closing_a_hosted_reader_cleans_up_once() {
        let app = app();
        let (_shell, reader) = host(&app);
        let handle = app.handle();
        handle.state::<Readers>().0.lock().unwrap().insert("7".into(), Placement::Main);
        handle.state::<Sessions>().0.lock().unwrap().insert("7".into(), Session::served_from("b0123456789abcdef0123456789abcdef", b""));
        handle.state::<super::super::bookmarks::Bookmarks>().0.lock().unwrap().insert("7".into(), vec![]);
        close_reader(&reader).unwrap();
        assert!(handle.get_webview("epub-7").is_none(), "the webview is gone");
        assert!(handle.get_window("main").is_some(), "the shell's window stays");
        assert!(handle.state::<Readers>().0.lock().unwrap().is_empty());
        assert!(handle.state::<Sessions>().0.lock().unwrap().is_empty(), "session removed without a Destroyed event");
        assert!(handle.state::<super::super::bookmarks::Bookmarks>().0.lock().unwrap().is_empty(), "bookmark undo removed");
        // A second cleanup of the same reader changes nothing.
        handle.state::<Sessions>().0.lock().unwrap().insert("7".into(), Session::served_from("b0123456789abcdef0123456789abcdef", b""));
        reader_closed(handle, "7");
        assert!(handle.state::<Sessions>().0.lock().unwrap().contains_key("7"), "cleanup ran once only");
    }
}
