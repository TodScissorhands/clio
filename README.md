# Clio

Clio is a desktop reader for PDF and EPUB. It is local-first: no account, no cloud, no sync. It is driven from the keyboard, and the window shows the page, a thin status bar and nothing else until you ask for it.

Clio is developed and tested on Linux (WebKitGTK) only. The first release is v0.1.0; the [changelog](CHANGELOG.md) says what is in each one.

<!-- Screenshot: a PDF or EPUB page with the palette open would go here. -->

## Install

Download a file for x86-64 Linux from [Releases](https://github.com/TodScissorhands/clio/releases), then, in the download folder:

| System | File | Command |
|---|---|---|
| Arch Linux | `clio-reader-bin-…-x86_64.pkg.tar.zst` | `sudo pacman -U ./clio-reader-bin-*-x86_64.pkg.tar.zst` |
| Ubuntu 24.04, Debian 13 or later | `Clio_…_amd64.deb` | `sudo apt install ./Clio_*_amd64.deb` |
| Others with glibc 2.39 or newer | `Clio_…_amd64.AppImage` | `chmod +x Clio_*_amd64.AppImage`, then start it |

The AppImage carries its own WebKitGTK, so security fixes for it come only with a new Clio release. It takes `libEGL` and `libGLESv2` from the system's graphics drivers. More on each file, and what to do when it does not start: [Linux packages](docs/packaging.md).

Clio does not update itself. To remove it: `sudo pacman -R clio-reader-bin`, `sudo apt remove clio`, or delete the AppImage.

## What works today

- **PDF:** single pages, spreads and continuous scrolling, fit and zoom, recolouring, text search, contents, and links.
- **EPUB:** paged and continuous layouts, themes and typography settings, whole-book search, contents, links inside the book, and footnotes read without leaving the page.
- **Links from the keyboard:** press `f` in either format and type the letter on the link.
- **Tabs:** PDFs and EPUBs share one window and one tab order. There is no tab bar; hold `Alt` to see the list.
- **Your place in each book:** Clio remembers the reading position, bookmarks and highlights of every book, also after you move or rename the file or its folder. Copies of one book share them. A file that was edited and moved at once is a new book to Clio.
- **An offline dictionary:** double-click a word and press `d` for its meanings, or type the word in the palette.
- **A command palette:** press `:` and type to find a command, setting, chapter, bookmark or tab.
- **An idle screen:** generative line art while no book is open. You can change its style and colours, or turn it off.

EPUB files are treated as untrusted: scripts in a book never run, and each book is kept apart from the application and from other books.

## Main keys

| Key | Action |
|---|---|
| `Ctrl+O` / `Ctrl+T` | Open a file in this tab / in a new tab |
| `Ctrl+W` / `Ctrl+Shift+T` | Close the tab / reopen the last closed tab |
| `Ctrl+Tab`, `Alt+1` to `Alt+9` | Next tab, or go to a tab by number (`Alt+9` is the last) |
| `:` | Open the command palette |
| `j` / `k`, `PageDown` / `PageUp` | Move through the document |
| `/` | Search; then `n` / `N` for the next / previous match |
| `t` | Contents |
| `]` / `[` | Next / previous chapter |
| `g` | Go to a page (PDF) or percent (EPUB) |
| `f` | Put a letter on every link in view, footnote marks too; type the letter to follow the link |
| `f` / `F` | With a footnote open (EPUB): the next / previous one |
| `d` | Show the meaning of the selected word |
| `Backspace` | Back to where you were before a jump |
| `m` / `M` | Add a bookmark / list bookmarks |
| `H` / `a` | Highlight the selected text / list highlights |
| `+` / `-` | Zoom (PDF) or text size (EPUB) |
| `c` / `r` / `i` | Continuous layout / document theme / light or dark interface |

To highlight, select text and press `H`. In the list (`a`), `Enter` goes to a highlight, `Delete` removes it and `Ctrl+Z` brings it back. The complete list is in [Reader controls](docs/reader-controls.md).

## Known limits

- Scanned PDFs have no searchable text; there is no OCR.
- The dictionary is English only and has no names.
- Highlights cannot be coloured, annotated or exported yet.
- Web links inside EPUBs do not open.
- Tabs are not restored after a restart.
- Clio cannot be started with a file from the command line or a file manager; open books from inside it.
- An EPUB can reopen a line or so away from where you left it.
- Screen readers and input methods (IME) have not been tested. Windows and macOS have not been tested.

[CURRENT-STATE.md](CURRENT-STATE.md) has the full, current list.

## Build and run from source

On Arch Linux, install the system libraries [Tauri needs](https://v2.tauri.app/start/prerequisites/):

```sh
sudo pacman -Syu --needed base-devel git curl unzip openssl webkit2gtk-4.1 \
  appmenu-gtk-module libappindicator-gtk3 librsvg xdotool
```

You also need a stable [Rust toolchain](https://rustup.rs) and [Bun](https://bun.sh) (CI uses 1.3.14). Then:

```sh
git clone https://github.com/TodScissorhands/clio.git
cd clio
bun install --frozen-lockfile
bun run tauri dev
```

`tauri dev` starts the development server itself. The first run compiles the Rust side and takes a while.

For an optimised build without packaging:

```sh
bun run tauri build --no-bundle
./src-tauri/target/release/clio
```

On Ubuntu 24.04, the packages CI installs are listed in [verify.yml](.github/workflows/verify.yml).

## Development

[PROJECT.md](PROJECT.md) explains what Clio is and how it is put together, [CURRENT-STATE.md](CURRENT-STATE.md) what works and what is next, and [AGENTS.md](AGENTS.md) the engineering rules and required checks. For a quick check:

```sh
bun run typecheck
bun run build
cargo test --manifest-path src-tauri/Cargo.toml
```

The interface tests need WebKitGTK and a virtual display. Do not run a bare `bun test`; follow [AGENTS.md](AGENTS.md#implementation-and-verification) and the [local test prerequisites](docs/foliate-integration-acceptance.md#local-verification-prerequisites).

More documentation:

- Interface and planning: [design](docs/DESIGN.md), [roadmap](docs/ROADMAP.md)
- Storage and highlights: [positions and bookmarks](docs/reading-position-storage.md), [highlight anchoring](docs/highlight-anchoring.md), [anchor acceptance](docs/highlight-native-acceptance.md), [highlight rendering](docs/highlight-rendering.md)
- PDF: [position lifecycle](docs/pdf-reading-position-lifecycle.md), [pristine canvases](docs/pdf-pristine-lifecycle.md), [progressive opening](docs/pdf-progressive-opening.md), [recolouring](docs/pdf-cooperative-recoloring.md)
- EPUB: [Foliate integration](docs/foliate-integration-acceptance.md), [keyboard and focus](docs/epub-keyboard-focus.md), [wheel input](docs/epub-wheel-input.md)
- Historical records: [Foliate CI correction](docs/foliate-ci-correction.md), [EPUB reading status](docs/epub-reading-status.md), [trusted-surface prototype](docs/epub-trusted-surface-prototype.md)

## Licence

Clio is free software under the GNU Affero General Public License, version 3 only (`AGPL-3.0-only`). See [LICENSE](LICENSE).

It builds on other people's work, which keeps its own licence. The main parts are [Tauri](https://tauri.app) and [React](https://react.dev), [PDF.js](https://mozilla.github.io/pdf.js/) (Apache-2.0), and [Foliate-js](https://github.com/readest/foliate-js) with the libraries it includes ([notices](public/licenses/foliate-js.txt)). The idle screen adapts [webgl-wind](https://github.com/mapbox/webgl-wind) (ISC), [webgl-noise](https://github.com/ashima/webgl-noise) (MIT) and a hash function by David Hoskins (MIT); their notices are in `src/ambient/idle/`.

The offline dictionary is repacked from the [Open English WordNet](https://github.com/globalwordnet/english-wordnet) 2026 (CC BY 4.0), based on Princeton WordNet ([notices](public/licenses/open-english-wordnet.txt)).
