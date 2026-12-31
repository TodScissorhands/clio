<p align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="112" alt="Clio's icon: an olive branch">
</p>

<h1 align="center">Clio</h1>

<p align="center">A quiet reader for PDF and EPUB books on Linux.</p>

![Clio with no book open: flowing contour lines on a dark steel background](docs/images/idle-screen.webp)

Clio shows you the page and very little else. There is one thin line at the bottom of the window, and no toolbars or sidebars. Everything you can do is a key press away, and when you forget the key, press `:` and type what you want.

Your books stay on your computer. Clio has no account, no cloud and no sync.

## A look around

**PDFs**, one page at a time, side by side or as one long scroll.

![Two pages of Euclid's Elements side by side](docs/images/pdf-spread.webp)

**EPUBs**, with your choice of theme, font, size and spacing. Double-click a word and press `d` to see what it means. The dictionary is built in and works offline.

![Alice's Adventures in Wonderland on a tan page, with the definition of the word ferret in a panel at the bottom left](docs/images/epub-dictionary.webp)

**Footnotes** open over the page, so you don't lose your place. Click the mark, or press `f` and type its letter.

![A page of Moby-Dick with one of its footnotes in a panel at the bottom left](docs/images/epub-footnote.webp)

**Themes** show on the page as you move through the list. `Enter` keeps one, `Escape` puts the old one back.

![The theme list open over a book, with the dark brown Umber theme shown on the page](docs/images/palette-themes.webp)

**Tabs** hold PDFs and EPUBs together. Hold `Ctrl` and press `Tab` to flip through them by picture.

![Pictures of three open books along the bottom of the window](docs/images/tab-previews.webp)

Clio also remembers where you stopped in every book, along with your bookmarks and highlights, even after you move or rename the file. And when no book is open, it draws the slow line art at the top of this page. You can change its style and colours, or turn it off.

## Install

Download the file for your system from [Releases](https://github.com/TodScissorhands/clio/releases). All of them are for 64-bit Intel and AMD computers (x86-64). Then open a terminal in your download folder:

| Your system | File to download | Command |
|---|---|---|
| Arch Linux | `clio-reader-bin-…-x86_64.pkg.tar.zst` | `sudo pacman -U ./clio-reader-bin-*-x86_64.pkg.tar.zst` |
| Ubuntu 24.04, Debian 13 or later | `Clio_…_amd64.deb` | `sudo apt install ./Clio_*_amd64.deb` |
| Another recent Linux | `Clio_…_amd64.AppImage` | `chmod +x Clio_*_amd64.AppImage`, then start it |

The AppImage needs glibc 2.39 or newer, for example Fedora 40. If your system has its own package above, prefer that one: it gets security fixes for the web engine with your system's updates, while the AppImage gets them only with a new Clio release. If Clio does not start, see [Linux packages](docs/packaging.md).

Clio does not update itself: install a newer file the same way. To remove it, run `sudo pacman -R clio-reader-bin` or `sudo apt remove clio`, or delete the AppImage.

You can also [build it from source](docs/building.md).

## Your first book

1. Start Clio and press `o`. Choose a PDF or an EPUB.
2. Turn pages with `Space`, `PageDown` or the arrow keys. Press `c` for one continuous scroll.
3. Press `t` for the contents, `/` to search, or `g` to go to a page (in an EPUB, a percent).
4. To follow a link, click it, or press `f` and type the letter that shows on it. `Backspace` takes you back, from a link or any other jump.
5. Select a passage and press `H` to highlight it, or pick one of the five colours that show by it (`1` to `5`). Press `m` to bookmark the page.
6. Press `O` (`Shift+o`) to open another book in a new tab. Hold `Alt` to see the list of tabs.
7. Close Clio whenever you like. Open the book again and you are where you left off.

For anything else, press `:` and start typing: `theme`, `size`, `fit width`, a page number, or a word to look up.

## Keys

| Key | Action |
|---|---|
| `:` | Find any command |
| `o` / `O` | Open a book in this tab / in a new tab (also `Ctrl+O` / `Ctrl+T`) |
| `Ctrl+W` / `Ctrl+Shift+T` | Close the tab / reopen the last closed tab |
| `Ctrl+Tab`, `Alt+1` to `Alt+9` | Next tab, or go to a tab by number (`Alt+9` is the last) |
| `j` / `k`, `PageDown` / `PageUp` | Move through the book |
| `/` | Search; then `n` / `N` for the next / previous match |
| `t` | Contents |
| `]` / `[` | Next / previous chapter |
| `g` | Go to a page (PDF) or percent (EPUB) |
| `f` | Put a letter on every link in view, footnote marks too; type the letter to follow the link |
| `f` / `F` | With a footnote open (EPUB): the next / previous one |
| `d` | Show the definition of the selected word |
| `Backspace` | Back to where you were before a jump |
| `m` / `M` | Add a bookmark / list bookmarks |
| `H` / `a` | Highlight the selected text / list highlights |
| `1`–`5` | Highlight in yellow, green, blue, red or purple |
| `+` / `-` | Zoom (PDF) or text size (EPUB) |
| `c` / `r` / `i` | Continuous scroll / page theme on or off / light or dark interface |

The complete list is in [Reader controls](docs/reader-controls.md).

## Good to know

Clio is young. It is made and tested on Linux only, and these things don't work yet:

- Books open from inside Clio only, not by a double-click in a file manager or from the command line.
- Tabs do not come back after a restart. Your place in each book does, though in an EPUB it can be a line or so off.
- Highlights have no notes or export.
- Over an EPUB, page keys do nothing while the mouse pointer rests on the bottom line. Move it away and they work again.
- A key pressed in the same instant as a tab switch can go to the book you are leaving.
- Web links in EPUBs do not open. Those in PDFs do.
- Scanned pages without a text layer cannot be searched.
- The dictionary is English only and has no names.
- Screen readers and input methods (IME) have not been tested.

EPUB files are treated as untrusted: scripts in a book never run, and each book is kept apart from Clio and from your other books.

Found something broken, or missing something? [Open an issue](https://github.com/TodScissorhands/clio/issues).

## Project documents

**About Clio**

- [CHANGELOG.md](CHANGELOG.md): what changed in each release
- [PROJECT.md](PROJECT.md): what Clio is, and how it is put together
- [CURRENT-STATE.md](CURRENT-STATE.md): what works, what doesn't and what is next, in full
- [ROADMAP.md](docs/ROADMAP.md): plans and priorities
- [DESIGN.md](docs/DESIGN.md): how the interface looks and behaves, and why

**Using and building it**

- [Reader controls](docs/reader-controls.md): every key and mouse action
- [Linux packages](docs/packaging.md): the download files, and how a release is made
- [Building from source](docs/building.md): build, run and check Clio yourself
- [AGENTS.md](AGENTS.md): engineering rules and required checks; [CLAUDE.md](CLAUDE.md) adds rules for AI sessions

**How it works inside**

- Your books' data: [positions and bookmarks](docs/reading-position-storage.md), [highlight anchoring](docs/highlight-anchoring.md), [anchor acceptance](docs/highlight-native-acceptance.md), [highlight rendering](docs/highlight-rendering.md)
- PDF: [position lifecycle](docs/pdf-reading-position-lifecycle.md), [pristine canvases](docs/pdf-pristine-lifecycle.md), [progressive opening](docs/pdf-progressive-opening.md), [recolouring](docs/pdf-cooperative-recoloring.md)
- EPUB: [Foliate integration](docs/foliate-integration-acceptance.md), [keyboard and focus](docs/epub-keyboard-focus.md), [wheel input](docs/epub-wheel-input.md)

## Licence

Clio is free software under the GNU Affero General Public License, version 3 only (`AGPL-3.0-only`). See [LICENSE](LICENSE).

It builds on other people's work, which keeps its own licence. The main parts are [Tauri](https://tauri.app) and [React](https://react.dev), [PDF.js](https://mozilla.github.io/pdf.js/) (Apache-2.0), and [Foliate-js](https://github.com/readest/foliate-js) with the libraries it includes ([notices](public/licenses/foliate-js.txt)). The idle screen adapts [webgl-wind](https://github.com/mapbox/webgl-wind) (ISC), [webgl-noise](https://github.com/ashima/webgl-noise) (MIT) and a hash function by David Hoskins (MIT); their notices are in `src/ambient/idle/`.

The offline dictionary is repacked from the [Open English WordNet](https://github.com/globalwordnet/english-wordnet) 2026 (CC BY 4.0), based on Princeton WordNet ([notices](public/licenses/open-english-wordnet.txt)).
