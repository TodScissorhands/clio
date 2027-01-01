# Changelog

What changed in each release of Clio, for people who use it. The release workflow puts a version's section at the top of its release notes ([packaging](docs/packaging.md#making-a-release)).

## Unreleased

- Keys pressed while you change tabs are no longer lost: they act on the tab you chose, in the order you pressed them.
- Pressing a page key several times quickly in a paged EPUB turns that many pages.
- Page keys work over an EPUB while the pointer rests on the footer.
- Escape no longer needs an extra press when the words you selected are scrolled away.

## 0.1.0

The first release: a desktop reader for PDF and EPUB on Linux. No account, no cloud, no sync.

### Reading

- PDF: single pages, spreads and continuous scrolling, fit and zoom, recolouring, contents and links.
- EPUB: paged and continuous layouts, typography settings, contents, and links inside the book. Scripts in a book never run, and each book is kept apart from Clio and from other books.
- Page themes in both formats: Light, Dark, Tan, Umber and Zathura Dark, besides the book's own colours.
- Links from the keyboard, in both formats: `f` puts a letter on every link in view, and typing the letter follows it.
- Footnotes in EPUBs open in a small panel, without leaving the page (a click on the mark, or `f` and its letter). With one open, `f` and `F` go to the next and the previous one.
- Whole-book search in both formats (`/`, then `n` and `N`).
- An offline English dictionary: select a word and press `d`.
- `Backspace` goes back to where you were before a jump.

### Your books

- Clio remembers your place, bookmarks (`m`) and highlights (`H`) in every book, also after you move or rename the file.
- Highlights in five colours, shown on an olive branch by the text you select: click a leaf, or press `1` to `5` for yellow, green, blue, red and purple; `H` uses the last one.
- Lists of bookmarks (`M`) and highlights (`a`), with jump, delete and undo. The left and right arrows change a highlight's colour.

### The window

- PDFs and EPUBs share one window with tabs. `o` opens a book in this tab and `O` in a new one (`Ctrl+O` and `Ctrl+T` do the same). There is no tab bar: hold `Alt` for the list, or press `Ctrl+Tab`.
- A command palette (`:`) finds commands, settings, chapters, bookmarks, tabs and word definitions.
- Theme and colour choices show on the page as you move through them; `Escape` puts the old one back.
- Generative line art while no book is open. You can change it or turn it off.

### Known gaps

- Linux on x86-64 only. Tried by hand on Arch Linux with the niri compositor; other desktops have not been tried by hand.
- Clio cannot be started with a file yet, from the command line or by a double-click in a file manager. Open books from inside Clio with `o`.
- An EPUB can reopen a line or so away from where you left it, or up to a picture away in a run of pictures.
- Tabs are not restored after a restart.
- Highlights have no notes or export.
- Over an EPUB, page keys do nothing while the mouse pointer rests on the footer. Over a PDF they work.
- A key pressed in the same instant as a tab switch can go to the book being left.
- Two copies of Clio open at once can lose highlights saved at the same moment. A page turned, or a setting changed, right before the window is closed may not be saved.
- Web links inside EPUBs do not open. Those in PDFs do.
- Scanned pages without a text layer cannot be searched; there is no OCR.
- The dictionary is English only and has no names.
- Pages with JPEG 2000 pictures can take a few seconds to appear, in the AppImage above all.
- Screen readers and input methods (IME) have not been tested.
