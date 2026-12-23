//! What the main window shows, and the one swap that changes it (EPUB tabs).
//!
//! The rule: the current document stays on screen until the next one is
//! ready, then it swaps at once, and nothing else is ever shown. The shell
//! asks for every change (`show_main_view`). The next document is made visible
//! without being seen, says when it is ready (the shell through
//! `show_main_view`, a reader through `forward_epub_tab_event`), and then, in
//! one step on the main thread, it is shown, the previous one is hidden and the
//! keyboard moves. A newer request always replaces an older one; a late
//! "ready" for an older one does nothing; after `SWAP_CAP_MS` the swap
//! happens anyway.
//!
//! "Ready" is two animation frames in the page, which WebKit runs ahead of the
//! screen: its frame is still being painted, composited and handed to GTK, and
//! nothing says when it arrives. So the reader that was on screen stays
//! directly under the next page for `LINGER_MS` after a swap: until the next
//! page is really painted, the old one shows, never the empty window.
//!
//! On Linux the main window's webviews share Tauri's GtkBox, where they can
//! never overlap, so [`install`] layers them once, before the window shows
//! anything: `window > overlay > [box (empty), readers…, shell on top]`. A
//! reader waiting to be shown lies underneath everything; the shell, always on
//! top, waits at widget opacity 0, or lies over a reader with a transparent
//! page: with only its footer taking the pointer while the reader is read (the
//! one footer, as over a PDF), or whole with tab chrome over an EPUB. Never call `Window::show` on this window: on
//! Linux it is GTK's `show_all`, which shows every webview. Elsewhere the
//! webviews keep hide-and-show and every change swaps at once.
//!
//! [`Swap`] is the pure state machine; the rest applies it.

use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, Runtime};

/// The longest a swap waits for the next document to be ready
/// (`COVER_PAINT_CAP_MS` in src/workspace/useWorkspaceTabs.ts).
pub(crate) const SWAP_CAP_MS: u64 = 3000;

/// How long the reader that was on screen stays under the next page after a
/// swap. Covered as soon as that page is painted (measured: 1 to 3 frames after
/// the swap on an integrated GPU), so a generous time costs nothing seen.
pub(crate) const LINGER_MS: u64 = 250;

/// What the main window shows.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Screen {
    /// The shell alone: a PDF tab or the idle screen.
    Shell,
    /// A hosted reader, with the keyboard.
    Reader { session: String },
    /// A hosted reader with the shell over it, transparent, with the keyboard
    /// (tab chrome or an error banner over an EPUB).
    Chrome { session: String },
}

impl Screen {
    fn reader(&self) -> Option<&str> {
        match self { Screen::Shell => None, Screen::Reader { session } | Screen::Chrome { session } => Some(session) }
    }
    fn shell_shown(&self) -> bool { !matches!(self, Screen::Reader { .. }) }
}

/// From one reader to another the shell's footer must change with the page, in
/// another webview: once the reader is ready the shell is told it arrives,
/// draws its footer and says so (`shell_ready`), and only then the page swaps.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum FooterTurn { NotNeeded, Waiting, Asked, Drawn }

#[derive(Debug)]
struct Pending {
    request: u64,
    next: Screen,
    /// The token the next reader was told with "shown"; its ready must carry it.
    token: Option<u64>,
    reader_ready: bool,
    shell_ready: bool,
    footer: FooterTurn,
    whisper: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ShellLayer {
    Hidden,
    Invisible,
    Shown,
    /// Shown over the reader on screen, the pointer passing through to it
    /// everywhere but the bottom `footer` pixels (the shell's footer).
    Footer,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Focus { Shell, Reader(String) }

/// Which webviews show, in which order, and which has the keyboard.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Layout {
    /// The reader on screen (live, or closed and kept as the last picture).
    pub(crate) top: Option<String>,
    /// The reader that was on screen before, directly under it for a moment (`LINGER_MS`).
    pub(crate) leaving: Option<String>,
    /// Readers shown underneath everything: the next one, and ones being built.
    pub(crate) under: Vec<String>,
    pub(crate) shell: ShellLayer,
    pub(crate) focus: Focus,
    /// The shell's footer height in CSS pixels (0: none, the reader's own shows).
    pub(crate) footer: u32,
}

/// A swap that happened.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Swapped {
    /// The shell request it completes, if any (none after a crash or the fallback).
    pub(crate) request: Option<u64>,
    pub(crate) screen: Screen,
    /// A closed reader still kept under an earlier swap: it goes now.
    pub(crate) close: Option<String>,
    /// The reader that was on screen stays under this one until `lingered` with this number.
    pub(crate) linger: Option<u64>,
    /// A reader to whisper its title, now that it is on screen.
    pub(crate) whisper: Option<String>,
}

/// What a change asks of the main thread and the readers.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Step {
    /// Tell this reader it is shown, with this token.
    pub(crate) tell: Option<(String, u64)>,
    pub(crate) swapped: Option<Swapped>,
    /// Tell the shell this reader is about to be on screen, for this request: it draws its footer.
    pub(crate) arriving: Option<(u64, String)>,
    /// Start the time limit for this request.
    pub(crate) cap: Option<u64>,
}

/// How a reader that closes goes.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Closing {
    /// At once.
    Now,
    /// It is on screen: its webview stays, as the last picture, until a swap.
    Kept,
}

/// The reader a swap took off the screen, kept under what replaced it (`LINGER_MS`).
#[derive(Debug)]
struct Leaving { id: String, closed: bool, number: u64 }

/// The swap's state. `layered` is false where webviews cannot overlap
/// (other platforms): there every request swaps at once.
#[derive(Debug)]
pub(crate) struct Swap {
    current: Screen,
    pending: Option<Pending>,
    /// The reader on screen after it closed (Ctrl+O, Ctrl+W, retiring).
    kept: Option<String>,
    leaving: Option<Leaving>,
    /// Readers being built: shown underneath, so they have their real size.
    building: Vec<String>,
    tokens: u64,
    lingers: u64,
    closing: bool,
    layered: bool,
    footer: u32,
}

impl Swap {
    pub(crate) fn new(layered: bool) -> Self {
        Swap { current: Screen::Shell, pending: None, kept: None, leaving: None, building: Vec::new(), tokens: 0, lingers: 0, closing: false, layered, footer: 0 }
    }

    /// The largest footer height accepted, in CSS pixels.
    pub(crate) const MAX_FOOTER: u32 = 256;

    /// The shell's footer is `footer` CSS pixels tall over a reader (0: the reader's own shows).
    pub(crate) fn set_footer(&mut self, footer: u32) -> Result<(), String> {
        if footer > Self::MAX_FOOTER { return Err("Invalid footer height".into()); }
        self.footer = footer;
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn screen(&self) -> &Screen { &self.current }

    /// Whether the shell must say it is ready before `next` replaces what is on screen:
    /// it was hidden (a reader alone), or it must turn opaque itself (over a reader, then a PDF).
    fn shell_must_draw(&self, next: &Screen) -> bool {
        match next {
            Screen::Shell => self.current != Screen::Shell,
            Screen::Chrome { .. } => matches!(self.current, Screen::Reader { .. }),
            Screen::Reader { .. } => false,
        }
    }

    /// The shell asks for `next`. A newer request replaces a waiting one; one
    /// for what is already on screen just drops it.
    pub(crate) fn request(&mut self, request: u64, next: Screen, whisper: bool) -> Step {
        if let Some(id) = next.reader() { self.building.retain(|building| building != id); }
        if next == self.current && self.kept.is_none() {
            self.pending = None;
            return Step { swapped: Some(self.finish_with(Some(request), next, whisper)), ..Step::default() };
        }
        let token = match next.reader() {
            Some(id) if Some(id) != self.current.reader() => { self.tokens += 1; Some((id.to_owned(), self.tokens)) }
            _ => None,
        };
        let shell_ready = !self.shell_must_draw(&next);
        let footer = if self.layered && self.current.reader().is_some() && token.is_some() { FooterTurn::Waiting } else { FooterTurn::NotNeeded };
        self.pending = Some(Pending { request, next, token: token.as_ref().map(|(_, token)| *token), reader_ready: token.is_none(), shell_ready, footer, whisper });
        let mut step = self.settle();
        step.tell = token;
        if step.swapped.is_none() { step.cap = Some(request); }
        step
    }

    /// Reader `id` drew two frames after it was told "shown" with `token`.
    pub(crate) fn reader_ready(&mut self, id: &str, token: u64) -> Step {
        let Some(pending) = self.pending.as_mut() else { return Step::default() };
        if pending.next.reader() != Some(id) || pending.token != Some(token) { return Step::default(); }
        pending.reader_ready = true;
        if pending.footer == FooterTurn::Waiting {
            pending.footer = FooterTurn::Asked;
            return Step { arriving: Some((pending.request, id.to_owned())), ..Step::default() };
        }
        self.settle()
    }

    /// The shell drew what request `request` asked for, or the arriving reader's footer.
    pub(crate) fn shell_ready(&mut self, request: u64) -> Step {
        let Some(pending) = self.pending.as_mut() else { return Step::default() };
        if pending.request != request { return Step::default(); }
        pending.shell_ready = true;
        if pending.footer == FooterTurn::Asked { pending.footer = FooterTurn::Drawn; }
        self.settle()
    }

    /// The time limit of request `request` ran out: swap anyway.
    pub(crate) fn cap(&mut self, request: u64) -> Step {
        if self.pending.as_ref().is_none_or(|pending| pending.request != request) { return Step::default(); }
        Step { swapped: Some(self.finish()), ..Step::default() }
    }

    /// A closed reader still kept on screen with nothing asked in its place
    /// after the time limit: the shell shows.
    pub(crate) fn kept_cap(&mut self, id: &str) -> Step {
        if self.kept.as_deref() != Some(id) || self.pending.is_some() { return Step::default(); }
        Step { swapped: Some(self.finish_with(None, Screen::Shell, false)), ..Step::default() }
    }

    /// `LINGER_MS` after swap `number`: the reader under it goes. Returns it if it closed.
    pub(crate) fn lingered(&mut self, number: u64) -> Option<String> {
        self.leaving.take_if(|leaving| leaving.number == number).filter(|leaving| leaving.closed).map(|leaving| leaving.id)
    }

    fn settle(&mut self) -> Step {
        let ready = self.pending.as_ref().is_some_and(|pending| !self.layered || (pending.reader_ready && pending.shell_ready && matches!(pending.footer, FooterTurn::NotNeeded | FooterTurn::Drawn)));
        Step { swapped: ready.then(|| self.finish()), ..Step::default() }
    }

    fn finish(&mut self) -> Swapped {
        let pending = self.pending.take().expect("a waiting request");
        self.finish_with(Some(pending.request), pending.next, pending.whisper)
    }

    fn finish_with(&mut self, request: Option<u64>, next: Screen, whisper: bool) -> Swapped {
        let mut close = self.kept.take_if(|kept| next.reader() != Some(kept.as_str()));
        let whisper = if whisper { next.reader().map(str::to_owned) } else { None };
        let mut linger = None;
        if self.layered && self.current.reader() != next.reader() {
            // Only the last page stays under the next one; one from an earlier swap goes.
            let earlier = self.leaving.take().filter(|leaving| leaving.closed).map(|leaving| leaving.id);
            if let Some(id) = self.current.reader() {
                self.lingers += 1;
                linger = Some(self.lingers);
                self.leaving = Some(Leaving { id: id.to_owned(), closed: close.is_some(), number: self.lingers });
            }
            close = earlier;
        }
        self.current = next.clone();
        Swapped { request, screen: next, close, linger, whisper }
    }

    /// A reader is being built (an open or a wake): it is shown underneath.
    pub(crate) fn building(&mut self, id: &str) {
        if !self.building.iter().any(|building| building == id) { self.building.push(id.to_owned()); }
    }

    /// Reader `id` closes. One on screen is kept until the swap, and one still
    /// under the page that replaced it until that is painted, unless the window
    /// or app is closing; any other goes at once.
    pub(crate) fn close(&mut self, id: &str) -> Closing {
        self.building.retain(|building| building != id);
        if self.pending.as_ref().and_then(|pending| pending.next.reader()) == Some(id) { self.pending = None; }
        if self.layered && !self.closing && self.current.reader() == Some(id) && self.kept.is_none() {
            self.kept = Some(id.to_owned());
            return Closing::Kept;
        }
        if self.kept.as_deref() == Some(id) { return Closing::Kept; }
        if !self.closing && let Some(leaving) = self.leaving.as_mut().filter(|leaving| leaving.id == id) {
            leaving.closed = true;
            return Closing::Kept;
        }
        Closing::Now
    }

    /// Reader `id`'s web process crashed: if it is on screen, the shell shows at once.
    pub(crate) fn crashed(&mut self, id: &str) -> Step {
        self.building.retain(|building| building != id);
        if self.pending.as_ref().and_then(|pending| pending.next.reader()) == Some(id) { self.pending = None; }
        if self.current.reader() != Some(id) { return Step::default(); }
        self.pending = None;
        let mut swapped = self.finish_with(None, Screen::Shell, false);
        // It has nothing left to show: it goes at once.
        if let Some(number) = swapped.linger.take() { swapped.close = self.lingered(number).or(swapped.close); }
        Step { swapped: Some(swapped), ..Step::default() }
    }

    /// The window or app is closing: readers go at once from now on.
    pub(crate) fn shutdown(&mut self) {
        self.closing = true;
        self.pending = None;
    }

    pub(crate) fn layout(&self) -> Layout {
        let top = self.current.reader().map(str::to_owned);
        let leaving = self.leaving.as_ref().map(|leaving| leaving.id.clone()).filter(|id| top.as_ref() != Some(id));
        let mut under: Vec<String> = Vec::new();
        let waiting = self.pending.as_ref().and_then(|pending| pending.next.reader());
        for id in waiting.into_iter().chain(self.building.iter().map(String::as_str)) {
            if top.as_deref() != Some(id) && leaving.as_deref() != Some(id) && !under.iter().any(|other| other == id) { under.push(id.to_owned()); }
        }
        // Over a reader alone the shell stays shown with its footer (it draws a
        // next page of its own only once that page is ready, so it may wait there).
        let shell = if self.current.shell_shown() { ShellLayer::Shown }
            else if self.layered { ShellLayer::Footer }
            else if self.pending.as_ref().is_some_and(|pending| pending.next.shell_shown()) { ShellLayer::Invisible }
            else { ShellLayer::Hidden };
        let focus = match (&self.current, &top) {
            (Screen::Reader { .. }, Some(id)) => Focus::Reader(id.clone()),
            _ => Focus::Shell,
        };
        Layout { top, leaving, under, shell, focus, footer: self.footer }
    }
}

/// The main window's swap state.
pub struct MainView(pub Mutex<Swap>);

impl Default for MainView {
    fn default() -> Self { MainView(Mutex::new(Swap::new(cfg!(target_os = "linux")))) }
}

fn with_swap<R: Runtime, T>(app: &AppHandle<R>, change: impl FnOnce(&mut Swap) -> T) -> Option<T> {
    app.try_state::<MainView>()?.0.lock().ok().map(|mut swap| change(&mut swap))
}

/// Reader `id` is on screen alone (not under the shell's chrome).
pub(crate) fn on_screen<R: Runtime>(app: &AppHandle<R>, id: &str) -> bool {
    with_swap(app, |swap| swap.current == Screen::Reader { session: id.to_owned() }).unwrap_or(false)
}

/// The shell's footer over a reader is `footer` CSS pixels tall (0: none, the
/// reader's own footer shows and takes the pointer).
pub(crate) fn set_footer<R: Runtime>(app: &AppHandle<R>, footer: u32) -> Result<(), String> {
    with_swap(app, |swap| swap.set_footer(footer)).ok_or("Missing main view")??;
    run(app, Step::default());
    Ok(())
}

/// The shell's copy of a swap: what is on screen now, and the request it completes.
#[derive(Clone, Debug, serde::Serialize)]
struct SwappedEvent { request: Option<u64>, screen: Screen }

/// The shell's cue to draw the footer of the reader about to be on screen.
#[derive(Clone, Debug, serde::Serialize)]
struct ArrivingEvent { request: u64, session: String }

/// Carries out a step: tells the next reader it is shown, starts the time
/// limit, and lays the webviews out on the main thread (where a swap also
/// closes a kept reader, whispers and tells the shell). No lock is held while waiting.
pub(crate) fn run<R: Runtime>(app: &AppHandle<R>, step: Step) {
    if let Some((id, token)) = &step.tell { super::epub_session::tell_shown(app, id, *token); }
    if let Some((request, session)) = step.arriving {
        let _ = app.emit_to(tauri::EventTarget::webview(super::caller::SHELL), "main-view-arriving", ArrivingEvent { request, session });
        return;
    }
    if let Some(request) = step.cap {
        let handle = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(SWAP_CAP_MS));
            if let Some(step) = with_swap(&handle, |swap| swap.cap(request)) { run(&handle, step); }
        });
    }
    let handle = app.clone();
    let swapped = step.swapped;
    let _ = app.run_on_main_thread(move || {
        if let Some(layout) = with_swap(&handle, |swap| swap.layout()) { apply(&handle, &layout); }
        let Some(swapped) = swapped else { return };
        if let Some(id) = &swapped.close { super::epub_session::end_kept_reader(&handle, id); }
        if let Some(number) = swapped.linger {
            let handle = handle.clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(LINGER_MS));
                let closed = with_swap(&handle, |swap| swap.lingered(number)).flatten();
                run(&handle, Step::default());
                if let Some(id) = closed { super::epub_session::end_kept_reader(&handle, &id); }
            });
        }
        if let Some(id) = &swapped.whisper { super::epub_session::tell_whisper(&handle, id); }
        let _ = handle.emit_to(tauri::EventTarget::webview(super::caller::SHELL), "main-view-swapped",
            SwappedEvent { request: swapped.request, screen: swapped.screen });
    });
}

/// The shell asked for `next` (`show_main_view`), or said it drew it (`ready`).
pub(crate) fn shell_request<R: Runtime>(app: &AppHandle<R>, request: u64, next: Screen, whisper: bool, ready: bool) {
    let step = with_swap(app, |swap| if ready { swap.shell_ready(request) } else { swap.request(request, next, whisper) });
    if let Some(step) = step { run(app, step); }
}

/// Reader `id` is ready for the swap it was told about with `token`.
pub(crate) fn reader_ready<R: Runtime>(app: &AppHandle<R>, id: &str, token: u64) {
    if let Some(step) = with_swap(app, |swap| swap.reader_ready(id, token)) { run(app, step); }
}

/// A reader is being built in the main window.
pub(crate) fn building<R: Runtime>(app: &AppHandle<R>, id: &str) {
    with_swap(app, |swap| swap.building(id));
    run(app, Step::default());
}

/// Reader `id` closes: whether it goes now or is kept on screen until the swap.
pub(crate) fn closing<R: Runtime>(app: &AppHandle<R>, id: &str) -> Closing {
    let closing = with_swap(app, |swap| swap.close(id)).unwrap_or(Closing::Now);
    if closing == Closing::Kept {
        // Should no request ever come, the shell shows after the time limit.
        let handle = app.clone();
        let id = id.to_owned();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(SWAP_CAP_MS));
            if let Some(step) = with_swap(&handle, |swap| swap.kept_cap(&id)) { run(&handle, step); }
        });
    }
    run(app, Step::default());
    closing
}

/// Reader `id`'s web process crashed.
pub(crate) fn crashed<R: Runtime>(app: &AppHandle<R>, id: &str) {
    if let Some(step) = with_swap(app, |swap| swap.crashed(id)) { run(app, step); }
}

/// The window or app is closing.
pub(crate) fn shutdown<R: Runtime>(app: &AppHandle<R>) {
    with_swap(app, Swap::shutdown);
}

#[cfg(target_os = "linux")]
fn apply<R: Runtime>(_app: &AppHandle<R>, layout: &Layout) { layers::apply(layout); }

/// Hide-and-show: the shell, or the reader on screen, is the one webview shown.
#[cfg(not(target_os = "linux"))]
fn apply<R: Runtime>(app: &AppHandle<R>, layout: &Layout) {
    let Some(window) = app.get_window(super::caller::SHELL) else { return };
    let shown = match (&layout.shell, &layout.top) {
        (ShellLayer::Shown, _) | (_, None) => super::caller::SHELL.to_owned(),
        (_, Some(id)) => format!("epub-{id}"),
    };
    for webview in window.webviews() {
        if webview.label() != shown { let _ = webview.hide(); }
    }
    if let Some(webview) = app.get_webview(&shown) { let _ = webview.show(); let _ = webview.set_focus(); }
}

/// Layers the main window once (Linux), before it shows anything.
#[cfg(target_os = "linux")]
pub(crate) fn install<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let window = app.get_window(super::caller::SHELL).ok_or(tauri::Error::WindowNotFound)?;
    let shell = app.get_webview(super::caller::SHELL).ok_or(tauri::Error::WebviewNotFound)?;
    // The window's own widgets are read on the main thread, in the closure.
    shell.with_webview(move |platform| {
        if let (Ok(gtk_window), Ok(vbox)) = (window.gtk_window(), window.default_vbox()) { { use gtk::glib::Cast; layers::install(gtk_window.upcast(), vbox, platform.inner()); } }
    })
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn install<R: Runtime>(_app: &AppHandle<R>) -> tauri::Result<()> { Ok(()) }

/// Hosts a reader in the main window: Tauri packs it into its box, and it
/// moves at once to its own layer, underneath the others, in the same closure
/// on the main thread, so no frame falls between.
#[cfg(target_os = "linux")]
pub(crate) async fn host<R: Runtime>(app: &AppHandle<R>, id: &str, builder: tauri::webview::WebviewBuilder<R>) -> Result<tauri::Webview<R>, String> {
    let window = app.get_window(super::caller::SHELL).ok_or("Missing application shell")?;
    let size = window.inner_size().map_err(|e| e.to_string())?;
    building(app, id);
    let (sender, receiver) = std::sync::mpsc::channel();
    let (handle, session) = (app.clone(), id.to_owned());
    app.run_on_main_thread(move || {
        let built = window.add_child(builder.auto_resize(), tauri::LogicalPosition::new(0.0, 0.0), size);
        if let Ok(reader) = &built {
            let crash = handle.clone();
            let _ = reader.with_webview(move |platform| layers::adopt(session, platform.inner(), crash));
        }
        let _ = sender.send(built.map_err(|e| e.to_string()));
    }).map_err(|e| e.to_string())?;
    let built = super::blocking_io(move || receiver.recv().map_err(|e| e.to_string())?).await;
    run(app, Step::default());
    built
}

/// Elsewhere a reader is built shown, with the others hidden, for its real size.
#[cfg(not(target_os = "linux"))]
pub(crate) async fn host<R: Runtime>(app: &AppHandle<R>, id: &str, builder: tauri::webview::WebviewBuilder<R>) -> Result<tauri::Webview<R>, String> {
    let window = app.get_window(super::caller::SHELL).ok_or("Missing application shell")?;
    building(app, id);
    for shown in window.webviews() { let _ = shown.hide(); }
    let size = window.inner_size().map_err(|e| e.to_string())?;
    window.add_child(builder.auto_resize(), tauri::LogicalPosition::new(0.0, 0.0), size).map_err(|e| e.to_string())
}

/// Forgets a closed reader's layer.
pub(crate) fn forget<R: Runtime>(app: &AppHandle<R>, id: &str) {
    #[cfg(target_os = "linux")]
    { let id = id.to_owned(); let _ = app.run_on_main_thread(move || layers::forget(&id)); }
    #[cfg(not(target_os = "linux"))]
    let _ = (app, id);
}

/// The GTK side, on the main thread only.
#[cfg(target_os = "linux")]
mod layers {
    use gtk::prelude::*;
    use std::cell::RefCell;
    use std::collections::HashMap;
    use webkit2gtk::WebViewExt;

    struct Layers { overlay: gtk::Overlay, shell: gtk::Widget, readers: HashMap<String, gtk::Widget>, footer: Option<u32> }

    thread_local! {
        static LAYERS: RefCell<Option<Layers>> = const { RefCell::new(None) };
    }

    /// `window > box > shell` becomes `window > overlay > [box, shell]`:
    /// Tauri's own box stays, empty, as the overlay's main child, where it
    /// packs each new reader. Taking the shell out of the window clears the
    /// window's focus (GTK unsets a focus widget that leaves its window), and
    /// no swap runs at startup to restore it: the shell takes the keyboard
    /// back here, or no key reaches it until something is clicked.
    ///
    /// The shell's own background is transparent from here on, and nothing
    /// changes it: its page (CSS) decides in the frame that draws it whether a
    /// reader shows through. Changed from the page by IPC it arrived a frame or
    /// more late, or two changes in the wrong order, and an opaque empty shell
    /// covered the book (IdleScreen.tsx).
    pub(super) fn install(window: gtk::Window, vbox: gtk::Box, shell: webkit2gtk::WebView) {
        shell.set_background_color(&gtk::gdk::RGBA::new(0.0, 0.0, 0.0, 0.0));
        let overlay = gtk::Overlay::new();
        window.remove(&vbox);
        vbox.remove(&shell);
        overlay.add(&vbox);
        overlay.add_overlay(&shell);
        window.add(&overlay);
        overlay.show();
        shell.grab_focus();
        // GTK's own keyboard focus navigation never moves between the layers:
        // only the swap gives a layer the keyboard. GTK takes Ctrl+Tab (and a
        // Tab leaving a page) as "focus the next widget" whatever the page does
        // with it, and with the shell's chrome over a reader that moved the
        // keyboard to the reader, whose blur then cancelled the tab switcher.
        overlay.connect_focus(|_, _| gtk::glib::Propagation::Stop);
        // The footer strip follows the shell's size.
        shell.connect_size_allocate(|_, _| LAYERS.with(|layers| {
            if let Ok(layers) = layers.try_borrow() && let Some(layers) = layers.as_ref().filter(|layers| layers.footer.is_some()) { pointer_strip(layers); }
        }));
        LAYERS.with(|layers| *layers.borrow_mut() = Some(Layers { overlay, shell: shell.upcast(), readers: HashMap::new(), footer: None }));
    }

    /// Over a reader (`footer` set) the shell takes the pointer only in its
    /// bottom `footer` pixels, and passes it through to the reader elsewhere,
    /// and a click in its footer does not take the keyboard from the reader;
    /// otherwise it takes both as any widget. The input shape goes on the
    /// shell's own window and on the window the overlay gives it, so the
    /// pointer outside the strip finds the reader under it.
    fn pointer_strip(layers: &Layers) {
        let shell = &layers.shell;
        shell.set_can_focus(layers.footer.is_none());
        let region = layers.footer.map(|footer| {
            let (width, height) = (shell.allocated_width(), shell.allocated_height());
            let strip = (footer as i32).min(height);
            gtk::cairo::Region::create_rectangle(&gtk::cairo::RectangleInt::new(0, height - strip, width, strip))
        });
        if shell.has_window() { shell.input_shape_combine_region(region.as_ref()); }
        if let Some(window) = shell.parent_window().filter(|window| Some(window) != shell.window().as_ref()) {
            // GDK cannot clear an input shape from Rust: a shape far larger than any screen does.
            let all = gtk::cairo::Region::create_rectangle(&gtk::cairo::RectangleInt::new(0, 0, 1 << 16, 1 << 16));
            window.input_shape_combine_region(region.as_ref().unwrap_or(&all), 0, 0);
        }
    }

    /// Moves a reader Tauri just packed into the box to its own layer, under the others.
    pub(super) fn adopt<R: tauri::Runtime>(id: String, reader: webkit2gtk::WebView, app: tauri::AppHandle<R>) {
        LAYERS.with(|layers| {
            let mut layers = layers.borrow_mut();
            let Some(layers) = layers.as_mut() else { return };
            // Moving a focused widget clears the window's focus, as in install:
            // whatever had the keyboard keeps it (readers are built unfocused, so
            // this is the shell or the reader on screen).
            let window = layers.overlay.toplevel().and_then(|top| top.downcast::<gtk::Window>().ok());
            let focused = window.as_ref().and_then(|window| window.focused_widget());
            if let Some(parent) = reader.parent().and_then(|parent| parent.downcast::<gtk::Container>().ok()) { parent.remove(&reader); }
            layers.overlay.add_overlay(&reader);
            layers.overlay.reorder_overlay(&reader, 0);
            reader.show();
            if let (Some(window), Some(focused)) = (&window, focused) { if window.focused_widget().is_none() { focused.grab_focus(); } }
            let crashed = id.clone();
            reader.connect_web_process_terminated(move |_, reason| {
                if reason != webkit2gtk::WebProcessTerminationReason::TerminatedByApi { super::crashed(&app, &crashed); }
            });
            layers.readers.insert(id, reader.upcast());
        });
    }

    pub(super) fn forget(id: &str) {
        LAYERS.with(|layers| { if let Some(layers) = layers.borrow_mut().as_mut() { layers.readers.remove(id); } });
    }

    fn index(overlay: &gtk::Overlay, widget: &gtk::Widget) -> i32 {
        overlay.child_property::<i32>(widget, "index")
    }

    /// Lays the webviews out in one go: shown underneath first, then the
    /// reader on screen raised, the shell on top, the others hidden, then the keyboard.
    pub(super) fn apply(layout: &super::Layout) {
        // First, so the shell can take the keyboard again below.
        LAYERS.with(|layers| {
            let mut layers = layers.borrow_mut();
            let Some(layers) = layers.as_mut() else { return };
            let footer = (layout.shell == super::ShellLayer::Footer).then_some(layout.footer);
            if layers.footer != footer { layers.footer = footer; pointer_strip(layers); }
        });
        LAYERS.with(|layers| {
            let layers = layers.borrow();
            let Some(layers) = layers.as_ref() else { return };
            let overlay = &layers.overlay;
            for id in layout.under.iter().rev() {
                let Some(reader) = layers.readers.get(id) else { continue };
                if index(overlay, reader) != 0 { overlay.reorder_overlay(reader, 0); }
                reader.show();
            }
            let count = layers.readers.len() as i32 + 1;
            // The one that was on screen, then above it the one that is, just under the shell.
            let raised: Vec<_> = [&layout.leaving, &layout.top].into_iter().flatten().filter_map(|id| layers.readers.get(id)).collect();
            let lowest = count - 1 - raised.len() as i32;
            let ordered = raised.iter().zip(lowest..).all(|(reader, place)| index(overlay, reader) == place);
            for reader in raised {
                // GTK puts a child moved up before the one at that index, so the shell's index puts it just under the shell.
                if !ordered { overlay.reorder_overlay(reader, count - 1); }
                reader.show();
            }
            if index(overlay, &layers.shell) != count - 1 { overlay.reorder_overlay(&layers.shell, -1); }
            match layout.shell {
                super::ShellLayer::Shown => { layers.shell.set_opacity(1.0); layers.shell.show(); }
                super::ShellLayer::Invisible => { layers.shell.set_opacity(0.0); layers.shell.show(); }
                super::ShellLayer::Hidden => layers.shell.hide(),
                super::ShellLayer::Footer => { layers.shell.set_opacity(1.0); layers.shell.show(); }
            }
            for (id, reader) in &layers.readers {
                if layout.top.as_ref() != Some(id) && layout.leaving.as_ref() != Some(id) && !layout.under.contains(id) { reader.hide(); }
            }
            let focus = match &layout.focus {
                super::Focus::Shell => Some(&layers.shell),
                super::Focus::Reader(id) => layers.readers.get(id),
            };
            // is_focus: the window's focus widget, whether or not the window is
            // active now; GTK gives it the keyboard when the window is focused again.
            if let Some(widget) = focus { if !widget.is_focus() { widget.grab_focus(); } }
        });
    }
}

/// The real layers, in GTK: needs a display, so CI's `cargo test` skips them.
/// Run with `xvfb-run -a cargo test --manifest-path src-tauri/Cargo.toml -- --ignored layers_`.
#[cfg(all(test, target_os = "linux"))]
mod layers_tests {
    use gtk::prelude::*;

    /// A window laid out as Tauri leaves it, `window > box > shell`, with the keyboard in the shell.
    fn window() -> (gtk::Window, gtk::Box, webkit2gtk::WebView) {
        gtk::init().expect("a display (run under xvfb-run)");
        let window = gtk::Window::new(gtk::WindowType::Toplevel);
        let vbox = gtk::Box::new(gtk::Orientation::Vertical, 0);
        let shell = webkit2gtk::WebView::new();
        vbox.pack_start(&shell, true, true, 0);
        window.add(&vbox);
        window.show_all();
        shell.grab_focus();
        assert_eq!(window.focused_widget(), Some(shell.clone().upcast()), "the shell has the keyboard before");
        (window, vbox, shell)
    }

    /// The overlay's children, lowest first (its main child, Tauri's box, left out).
    fn order(shell: &webkit2gtk::WebView) -> Vec<gtk::Widget> {
        let overlay = shell.parent().and_then(|parent| parent.downcast::<gtk::Overlay>().ok()).unwrap();
        let mut children = overlay.children();
        children.retain(|child| !child.is::<gtk::Box>());
        children.sort_by_key(|child| overlay.child_property::<i32>(child, "index"));
        children
    }

    /// One test: GTK runs on the one thread that initialised it.
    #[test]
    #[ignore = "needs a display: xvfb-run -a cargo test -- --ignored layers_"]
    fn layers_keep_the_keyboard_where_it_was() {
        let (window, vbox, shell) = window();
        // At startup: taking the shell out of the window must not leave it without the keyboard (Ctrl+O).
        super::layers::install(window.clone(), vbox.clone(), shell.clone());
        assert!(shell.parent().is_some_and(|parent| parent.is::<gtk::Overlay>()), "the shell is a layer of the overlay");
        assert_eq!(window.focused_widget(), Some(shell.clone().upcast()), "keys still reach the shell at startup");
        // An opaque shell webview hides the reader under it whatever the page does (blank page over a right footer).
        assert_eq!(webkit2gtk::WebViewExt::background_color(&shell).alpha(), 0.0, "the shell's webview itself is transparent");
        // A new reader moved from Tauri's box to its layer.
        let app = tauri::test::mock_app();
        let mut readers: Vec<gtk::Widget> = Vec::new();
        for (id, focus_reader) in [("7", false), ("8", true)] {
            let reader = webkit2gtk::WebView::new();
            vbox.pack_start(&reader, true, true, 0);
            reader.show();
            let owner: gtk::Widget = if focus_reader { reader.clone().upcast() } else { shell.clone().upcast() };
            owner.grab_focus();
            super::layers::adopt(id.into(), reader.clone(), app.handle().clone());
            assert!(reader.parent().is_some_and(|parent| parent.is::<gtk::Overlay>()), "reader {id} is a layer");
            assert_eq!(window.focused_widget(), Some(owner), "reader {id}: the keyboard stays where it was");
            readers.push(reader.upcast());
        }
        // After a swap the page before stays shown, under the one on screen, under the shell, whichever way it went.
        let layout = |top: Option<&str>, leaving: &str| super::Layout { top: top.map(str::to_owned), leaving: Some(leaving.into()), under: vec![],
            shell: super::ShellLayer::Footer, focus: super::Focus::Shell, footer: 24 };
        let shell_layer: gtk::Widget = shell.clone().upcast();
        for (top, leaving) in [(0, 1), (1, 0), (0, 1)] {
            super::layers::apply(&layout(Some(["7", "8"][top]), ["7", "8"][leaving]));
            assert_eq!(order(&shell), vec![readers[leaving].clone(), readers[top].clone(), shell_layer.clone()], "the page on screen is above the one before");
            assert!(readers.iter().all(|reader| reader.is_visible()), "both are shown");
        }
        super::layers::apply(&layout(None, "7"));
        assert_eq!(order(&shell), vec![readers[1].clone(), readers[0].clone(), shell_layer], "under the shell alone too");
        assert!(readers[0].is_visible() && !readers[1].is_visible());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(id: &str) -> Screen { Screen::Reader { session: id.into() } }
    fn c(id: &str) -> Screen { Screen::Chrome { session: id.into() } }
    /// Reader `id` is ready over another one: the shell is told, draws its footer, and then it swaps.
    fn arrives(swap: &mut Swap, id: &str, token: u64, request: u64) -> Swapped {
        let step = swap.reader_ready(id, token);
        assert_eq!(step, Step { arriving: Some((request, id.into())), ..Step::default() }, "the page waits for its footer");
        swap.shell_ready(request).swapped.expect("page and footer change together")
    }

    #[test]
    fn a_reader_swaps_in_only_once_it_is_ready() {
        let mut swap = Swap::new(true);
        let step = swap.request(1, r("7"), true);
        assert_eq!(step.tell, Some(("7".into(), 1)), "told it is shown, with a token");
        assert_eq!(step.cap, Some(1), "the time limit starts");
        assert!(step.swapped.is_none(), "the PDF stays on screen");
        assert_eq!(swap.layout(), Layout { top: None, leaving: None, under: vec!["7".into()], shell: ShellLayer::Shown, focus: Focus::Shell, footer: 0 }, "the reader lies underneath; the shell keeps the keyboard");
        assert_eq!(swap.reader_ready("7", 2), Step::default(), "a ready for another showing does nothing");
        assert_eq!(swap.reader_ready("8", 1), Step::default(), "nor one from another reader");
        let swapped = swap.reader_ready("7", 1).swapped.unwrap();
        assert_eq!(swapped, Swapped { request: Some(1), screen: r("7"), close: None, linger: None, whisper: Some("7".into()) });
        assert_eq!(swap.layout(), Layout { top: Some("7".into()), leaving: None, under: vec![], shell: ShellLayer::Footer, focus: Focus::Reader("7".into()), footer: 0 });
    }

    #[test]
    fn a_newer_request_beats_an_older_one_and_a_late_ready_does_nothing() {
        let mut swap = Swap::new(true);
        swap.request(1, r("7"), false);
        let step = swap.request(2, r("8"), false);
        assert_eq!(step.tell, Some(("8".into(), 2)));
        assert_eq!(swap.layout().under, vec!["8".to_string()], "the older reader is hidden again");
        assert_eq!(swap.reader_ready("7", 1), Step::default(), "a late ready for the older one");
        assert_eq!(swap.cap(1), Step::default(), "and its time limit");
        assert_eq!(swap.screen(), &Screen::Shell);
        assert_eq!(swap.reader_ready("8", 2).swapped.unwrap().screen, r("8"));
    }

    #[test]
    fn back_to_the_document_on_screen_drops_the_waiting_one() {
        let mut swap = Swap::new(true);
        swap.request(1, r("7"), false);
        swap.reader_ready("7", 1);
        swap.request(2, r("8"), false);
        let step = swap.request(3, r("7"), false);
        assert_eq!(step.swapped.unwrap(), Swapped { request: Some(3), screen: r("7"), close: None, linger: None, whisper: None });
        assert_eq!(swap.layout(), Layout { top: Some("7".into()), leaving: None, under: vec![], shell: ShellLayer::Footer, focus: Focus::Reader("7".into()), footer: 0 });
        assert_eq!(swap.reader_ready("8", 2), Step::default());
    }

    #[test]
    fn the_time_limit_swaps_anyway() {
        let mut swap = Swap::new(true);
        swap.request(1, r("7"), false);
        assert_eq!(swap.cap(1).swapped.unwrap().screen, r("7"));
        assert_eq!(swap.cap(1), Step::default(), "only once");
    }

    #[test]
    fn the_shell_waits_invisible_and_swaps_when_it_says_it_drew() {
        let mut swap = Swap::new(true);
        swap.request(1, r("7"), false);
        swap.reader_ready("7", 1);
        // Back to a PDF: the shell stays over the reader with its footer, the reader on screen,
        // until the shell has drawn the PDF's page.
        let step = swap.request(2, Screen::Shell, false);
        assert_eq!((step.tell, step.swapped, step.cap), (None, None, Some(2)));
        assert_eq!(swap.layout(), Layout { top: Some("7".into()), leaving: None, under: vec![], shell: ShellLayer::Footer, focus: Focus::Reader("7".into()), footer: 0 });
        assert_eq!(swap.shell_ready(1), Step::default(), "a ready for an older request");
        let swapped = swap.shell_ready(2).swapped.unwrap();
        assert_eq!((swapped.screen, swapped.linger), (Screen::Shell, Some(1)));
        // The shell said it drew, but its frame may not be on screen yet: the reader stays under it, not a blank window.
        assert_eq!(swap.layout(), Layout { top: None, leaving: Some("7".into()), under: vec![], shell: ShellLayer::Shown, focus: Focus::Shell, footer: 0 });
        assert_eq!(swap.lingered(1), None, "it did not close: it is only hidden");
        assert_eq!(swap.layout(), Layout { top: None, leaving: None, under: vec![], shell: ShellLayer::Shown, focus: Focus::Shell, footer: 0 });
    }

    #[test]
    fn chrome_comes_over_the_reader_on_screen_and_readers_swap_under_it() {
        let mut swap = Swap::new(true);
        swap.request(1, r("7"), false);
        swap.reader_ready("7", 1);
        // Alt: the shell comes over the reader once it has drawn the list.
        assert!(swap.request(2, c("7"), false).swapped.is_none());
        assert_eq!(swap.layout().shell, ShellLayer::Footer);
        let swapped = swap.shell_ready(2).swapped.unwrap();
        assert_eq!(swapped.screen, c("7"));
        assert_eq!(swap.layout(), Layout { top: Some("7".into()), leaving: None, under: vec![], shell: ShellLayer::Shown, focus: Focus::Shell, footer: 0 });
        // Alt+2 with Alt held: the next reader swaps in underneath the chrome.
        let step = swap.request(3, c("8"), false);
        assert_eq!(step.tell, Some(("8".into(), 2)));
        assert_eq!(swap.layout(), Layout { top: Some("7".into()), leaving: None, under: vec!["8".into()], shell: ShellLayer::Shown, focus: Focus::Shell, footer: 0 });
        assert_eq!(arrives(&mut swap, "8", 2, 3).screen, c("8"));
        // Alt released: the reader under it takes the keyboard at once.
        assert_eq!(swap.request(4, r("8"), false).swapped.unwrap().screen, r("8"));
        assert_eq!(swap.layout().focus, Focus::Reader("8".into()));
    }

    #[test]
    fn from_chrome_to_a_pdf_the_shell_turns_opaque_itself_before_the_reader_goes() {
        let mut swap = Swap::new(true);
        swap.request(1, c("7"), false);
        swap.reader_ready("7", 1);
        assert_eq!(swap.screen(), &c("7"));
        assert!(swap.request(2, Screen::Shell, false).swapped.is_none(), "waits for the shell to draw the PDF");
        assert_eq!(swap.layout().top, Some("7".into()));
        assert_eq!(swap.shell_ready(2).swapped.unwrap().screen, Screen::Shell);
    }

    #[test]
    fn a_reader_closed_on_screen_stays_as_the_last_picture_until_the_swap() {
        let mut swap = Swap::new(true);
        swap.request(1, r("7"), false);
        swap.reader_ready("7", 1);
        assert_eq!(swap.close("7"), Closing::Kept);
        assert_eq!(swap.layout().top, Some("7".into()), "its webview stays on screen");
        assert_eq!(swap.close("7"), Closing::Kept, "a second close keeps it too");
        swap.request(2, r("8"), false);
        let swapped = arrives(&mut swap, "8", 2, 2);
        assert_eq!((swapped.close, swapped.linger), (None, Some(1)), "it stays under the next one until that is painted");
        assert_eq!(swap.layout().leaving, Some("7".into()));
        assert_eq!(swap.lingered(2), None, "another swap's time does nothing");
        assert_eq!(swap.lingered(1), Some("7".into()), "then it goes");
        assert_eq!(swap.close("7"), Closing::Now);
        // Closed while waiting to be shown: it goes at once and the wait ends.
        swap.request(3, r("9"), false);
        assert_eq!(swap.close("9"), Closing::Now);
        assert_eq!(swap.layout().under, Vec::<String>::new());
        assert_eq!(swap.reader_ready("9", 3), Step::default());
        assert_eq!(swap.screen(), &r("8"));
    }

    #[test]
    fn a_kept_reader_goes_for_the_shell_too_and_after_the_time_limit() {
        let mut swap = Swap::new(true);
        swap.request(1, r("7"), false);
        swap.reader_ready("7", 1);
        swap.close("7");
        swap.request(2, Screen::Shell, false);
        assert_eq!(swap.layout().shell, ShellLayer::Footer);
        assert_eq!(swap.shell_ready(2).swapped.unwrap().linger, Some(1));
        assert_eq!(swap.lingered(1), Some("7".into()));
        // Nothing asked in its place: the shell after the time limit.
        swap.request(3, r("8"), false);
        swap.reader_ready("8", 2);
        swap.close("8");
        assert_eq!(swap.kept_cap("8").swapped.unwrap(), Swapped { request: None, screen: Screen::Shell, close: None, linger: Some(2), whisper: None });
        assert_eq!(swap.lingered(2), Some("8".into()));
    }

    #[test]
    fn the_shell_keeps_its_footer_over_a_reader_alone_and_only_there() {
        let mut swap = Swap::new(true);
        assert_eq!(swap.set_footer(Swap::MAX_FOOTER + 1), Err("Invalid footer height".into()));
        swap.set_footer(30).unwrap();
        assert_eq!(swap.layout().shell, ShellLayer::Shown, "a PDF: the whole shell");
        swap.request(1, r("7"), false);
        swap.reader_ready("7", 1);
        assert_eq!((swap.layout().shell, swap.layout().footer), (ShellLayer::Footer, 30));
        swap.request(2, c("7"), false);
        swap.shell_ready(2);
        assert_eq!(swap.layout().shell, ShellLayer::Shown, "chrome: the whole shell takes the pointer");
        // Where webviews cannot overlap, the shell hides behind a reader as before.
        let mut flat = Swap::new(false);
        flat.request(1, r("7"), false);
        assert_eq!(flat.layout().shell, ShellLayer::Hidden);
    }

    #[test]
    fn the_page_before_stays_under_the_next_until_it_is_painted() {
        let mut swap = Swap::new(true);
        swap.request(1, r("7"), false);
        swap.reader_ready("7", 1);
        swap.request(2, r("8"), false);
        assert_eq!(arrives(&mut swap, "8", 2, 2).linger, Some(1));
        assert_eq!((swap.layout().top, swap.layout().leaving), (Some("8".into()), Some("7".into())));
        // Closed while it is under the next one (Ctrl+W, out of sight): it goes with it.
        assert_eq!(swap.close("7"), Closing::Kept);
        // Another swap before its time: it goes at once, and only the last page stays.
        swap.request(3, r("9"), false);
        let swapped = arrives(&mut swap, "9", 3, 3);
        assert_eq!((swapped.close, swapped.linger), (Some("7".into()), Some(2)));
        assert_eq!(swap.layout().leaving, Some("8".into()));
        // Back to it at once: it is the page on screen again, not one that leaves.
        swap.request(4, r("8"), false);
        assert_eq!(swap.layout().under, Vec::<String>::new(), "it is shown already");
        assert_eq!(arrives(&mut swap, "8", 4, 4).linger, Some(3));
        assert_eq!((swap.layout().top, swap.layout().leaving), (Some("8".into()), Some("9".into())));
        assert_eq!(swap.lingered(2), None);
        assert_eq!(swap.layout().leaving, Some("9".into()));
    }

    #[test]
    fn a_failed_build_leaves_the_current_document() {
        let mut swap = Swap::new(true);
        swap.building("7");
        assert_eq!(swap.layout().under, vec!["7".to_string()], "built underneath, at its real size");
        assert_eq!(swap.close("7"), Closing::Now);
        assert_eq!(swap.layout(), Layout { top: None, leaving: None, under: vec![], shell: ShellLayer::Shown, focus: Focus::Shell, footer: 0 });
        assert_eq!(swap.screen(), &Screen::Shell);
    }

    #[test]
    fn a_crash_on_screen_shows_the_shell_at_once() {
        let mut swap = Swap::new(true);
        swap.request(1, r("7"), false);
        swap.reader_ready("7", 1);
        swap.request(2, r("8"), false);
        assert_eq!(swap.crashed("8"), Step::default(), "a waiting reader's crash ends the wait only");
        assert_eq!(swap.screen(), &r("7"));
        assert_eq!(swap.crashed("7").swapped.unwrap(), Swapped { request: None, screen: Screen::Shell, close: None, linger: None, whisper: None });
        assert_eq!(swap.close("7"), Closing::Now, "it then goes at once");
        // A kept reader that crashes goes with the swap.
        swap.request(3, r("9"), false);
        swap.reader_ready("9", 3);
        swap.close("9");
        assert_eq!(swap.crashed("9").swapped.unwrap().close, Some("9".into()));
    }

    #[test]
    fn while_the_window_closes_readers_go_at_once() {
        let mut swap = Swap::new(true);
        swap.request(1, r("7"), false);
        swap.reader_ready("7", 1);
        swap.shutdown();
        assert_eq!(swap.close("7"), Closing::Now);
    }

    #[test]
    fn without_layers_every_request_swaps_at_once() {
        let mut swap = Swap::new(false);
        let step = swap.request(1, r("7"), false);
        assert_eq!(step.tell, Some(("7".into(), 1)));
        assert_eq!(step.swapped.unwrap().screen, r("7"));
        assert_eq!(swap.request(2, Screen::Shell, false).swapped.unwrap().screen, Screen::Shell);
        swap.request(3, r("7"), false);
        assert_eq!(swap.close("7"), Closing::Now, "nothing is kept");
    }

    #[test]
    fn the_shell_must_draw_only_when_it_was_hidden_or_turns_opaque() {
        let mut swap = Swap::new(true);
        // Shell to chrome over a new reader: only the reader must be ready.
        swap.request(1, c("7"), false);
        assert_eq!(swap.reader_ready("7", 1).swapped.unwrap().screen, c("7"));
    }
}
