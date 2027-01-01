# Reader controls

Shortcuts apply when the reader receives keyboard input and no editor owns it. Ctrl/Cmd means either Control or Meta for shared commands; PDF Control navigation and zoom specifically require Control. Shift shortcuts require Shift, not Caps Lock. Content-focused EPUB keyboard delivery reaches the router in native X11 and headless-sway tests ([PR #13](https://github.com/TodScissorhands/clio/pull/13)); the owner reads on niri, without a recorded check, and IME is untested; the footer `:` button provides an explicit entry point. See [native input evidence](epub-keyboard-focus.md).

## Clio Index (the palette)

Press `:` (or click the footer's `:`) to open the palette (`b`, `t`, `M` and `a` open it straight at the tab switcher, Contents, Marks and Highlights): a small sheet bottom-left above the footer, with its input in the footer, focused. Type straight away to filter; Enter runs the focused entry ([design](DESIGN.md#commands-and-focus)). With no book open it offers only Open, Reopen and Idle screen.

The root has 14 commands, the key to use next time dim on the right: Open (o), Search (/), Page (g), Contents (t), Tabs (b), Marks (M), Add mark (m), Highlights (a), Theme (r), Size (+ -), View (c), Close tab (Ctrl+W), Reopen (Ctrl+Shift+T), Light/dark (i). In an EPUB tab, Tabs, `b` and `@` open the window's tab switcher; an EPUB in the browser path (no native reader) has no tabs, so there Tabs is disabled and `b` and `@` show "No tabs in this window". Everything else is found by typing: `back`, `forward`, `highlight`, `fit width`, `typography`, `tan`, `chrome size` and so on. `:marks`, `:contents`, `:toc`, `:back`, `:forward` and `:highlight` still work: type the name after `:`.

| Input | Shows |
| --- | --- |
| text | Commands, ranked: exact name, then prefix, then contains; matches inside a word show only when no word starts with the text, and letters in order only when nothing else matches. `theme` finds the Theme list, and `umber` the theme itself. An entry found by an alias shows it after its name (`Contents · toc`) |
| a word | Also its [definitions](#looking-up-a-word), after the commands it finds; Enter on one shows the whole entry |
| `?` text | The prefixes, each with what to type; Enter on one types it |
| `#` text | Contents (EPUB: chapters), title left, page right |
| `'` text | Bookmarks |
| a number | PDF: Go to page *n*; EPUB: Go to *n* % |
| a number and `%` (`40%`, `40 %`) | Go to that percent: in a PDF the page it stands for (`Page 254`, `40 % of 635`), in an EPUB the same as the bare number. Whole numbers, 0–100 |
| `@` text | The tab switcher, filtered by title or number |

| Keys | Palette behavior |
| --- | --- |
| Up / Down | Move; in a grid from the bottom of a column to the top of the next. While filtering the best match is next to the input: Up goes to the next match, Down back |
| Left / Right (Highlights list) | Change the focused highlight's colour, one step a press |
| Left / Right | Jump a grid's column; past the last column in view the view slides one column, stopping at the ends. Nothing in a one-column list (Contents, Marks, Highlights, tabs), which slides by row |
| Enter, click | Run the focused entry |
| Escape | Close; inside a sub-list with an empty filter, back to the list it was opened from first (a list opened by its key, `t`, `M` or `a`, closes) |
| Ctrl+O / Ctrl+W | Close the palette, then open a document / close the tab |
| Backspace (empty filter) | Back from a sub-list |
| Delete / Ctrl+Z (Marks and Highlights lists) | Remove the focused bookmark or highlight / undo the last removal. Held, Delete removes one |
| Ctrl+Alt+= / Ctrl+Alt+- / Ctrl+Alt+0 | Chrome size up / down / back to 11 px (also outside the palette) |

### Tab switcher

`b` while reading, the palette's Tabs row or `@` in the palette input opens the open tabs ([design](DESIGN.md#document-tabs-workspace-w0)): one wide column, as wide as its longest title, seven rows in all, like the root: up to seven tabs, focus on the previous tab; past seven, a Recent line (four recently used tabs, no label), then six rows of tabs in tab order, each as its number and full title, `*` on the current tab and `-` on the previous one, asleep tabs darker. Typing filters by title or by number prefix (Recent hides), the best match next to the input. A line on the right edge shows where you are when there are more tabs than rows.

| Keys | Tab switcher |
| --- | --- |
| typing | Filter by title, or by number prefix |
| Up / Down, Ctrl+K / Ctrl+J | Move one row; the view slides one row at a time, stopping at the ends. Up from the first tab enters Recent. While filtering Up goes to the next match |
| Left / Right, Ctrl+H / Ctrl+L | In Recent: move along it |
| Tab | Preview panel on/off (a picture of the focused tab's last view, beside the sheet); remembered |
| Enter, click | Switch to the focused tab |
| Escape | Close |
| Backspace over `@` | Back to the commands |

In the Theme, Idle screen and Colors lists the arrow keys show each choice without saving it: Enter or a click keeps it, and Escape, typing or leaving the list in any other way puts the old one back (`↵ keep · esc put back`). The pointer only highlights.

Theme, Size, View, typography and colour choices apply at once when picked and keep their list open, the current value marked `*` after its name (its key, page or value stays at the right). Every list is at most seven rows: commands and short choices are a grid (2 × 7 past seven entries), lists of text one wide column; a filter shrinks the sheet to its results. A thin line at the top of a grid, or along the right edge of a column, shows where you are in a list longer than the sheet. After a command with a key runs from the palette, the footer shows "Next time: *key*" once per session.

## Shared reader controls

| Keys | Action |
| --- | --- |
| Ctrl/Cmd+O / Ctrl/Cmd+W | Open/close document |
| Ctrl/Cmd+F or `/` | Open search |
| Enter / Shift+Enter in search | Submit query: goes to the first match at or after where you are, wrapping to the start; then next/previous match with wrapping |
| Escape in an editor | Close editor; search takes its marks off the page, and its results remain available (`n` / Shift+N) |
| Escape with an error showing | Dismiss it (the palette or an editor closes first) |
| Escape while reading, with search marks or the search count showing | Take both away and stop a search that still runs; the page stays, and `n` / Shift+N bring them back at the next/previous match |
| `i` | Toggle Light/Dark application chrome independently of document theme |
| `:` | Open the palette |
| Ctrl+Alt+= / Ctrl+Alt+- | Chrome size (footer and palette) up / down: 11, 12, 13, 14, 16 px; numpad + / - too |
| Ctrl+Alt+0 | Chrome size back to 11 px |
| `m` | Save a bookmark at the current location (native PDF/EPUB) |
| `M` (Shift+M) | Open the bookmarks list |
| `H` (Shift+H) | Highlight the selection (same as `:highlight`); with nothing selected the footer says "Select text first" |
| `1` `2` `3` `4` `5` | Highlight the selection in yellow, green, blue, red or purple; on a passage already highlighted, change its colour |
| `a` | Open the highlights list (native PDF/EPUB) |
| `d` | Show the [definition](#looking-up-a-word) of the selected word; again on the same selection, close it. With nothing selected the footer says "Select a word first" |
| `b` | Open the tab switcher |
| `t` | Open the contents (PDF outline, EPUB chapters) |
| `c` | Toggle continuous: PDF continuous scrolling, EPUB Paged/Continuous |
| `r` | Document theme on/off: PDF recoloring; EPUB Original and the saved theme |
| `n` / Shift+N | Next/previous search match |
| `]` / `[` | Next/previous chapter (PDF: the next/previous top-level outline entry by page, with a footer hint "No contents", "Last chapter" or "First chapter" when there is none; EPUB: linear chapters) |
| `G` (Shift+G) | Go to the end |
| `g`, then `g` | In the empty page (PDF) or percent (EPUB) editor, `g` goes to the beginning |
| Backspace / Shift+Backspace | Back to where you were before a jump / forward again ([back/forward](#contents-links-and-backforward)); in a text field or the palette Backspace keeps its own meaning |

### Looking up a word

Double-click a word in a PDF or an EPUB and press `d`: its definitions show in a small panel at the bottom left, over the page, or at the top left when the word is where the panel would be. The page, the selection and the footer stay as they are. A few words can be selected too, up to 200 bytes of text (`ice cream`); more than that says "Select one word". For an inflected word the entry is its base word's, and says so (`run  verb · from “ran”`). Text the dictionary does not have shows "No entry for “…”".

| Keys | With a definition showing |
| --- | --- |
| `d` | Close it; with another selection, show that one's definition instead |
| Escape | Close it, and nothing else |
| wheel | Scroll a long entry |

It also closes when the page moves, on a click outside it, when a list, search or an editor opens, on a resize or a change of zoom or text size, and on leaving the tab. In an EPUB a footnote replaces it, and it replaces a footnote. Its text can be selected and copied.

In the palette, `Look up word` (type `define`, `dictionary` or `definition`) does the same as `d` for what was selected when the palette opened. Typing any word of three letters or more there lists up to three of its definitions too, and Enter on one shows the whole entry.

The dictionary is offline and English only, without names, pronunciation or word history. What is looked up is never kept.

## Moving through a book

The same table for both formats. A fitted PDF page is one that fits the window whole (for Down and Up, its height is enough); "pan" moves inside a page larger than the window. None of these act while typing or with a button focused.

| Keys | PDF, page fitted | PDF, page larger than the window | Paged EPUB | Continuous PDF | Continuous EPUB |
| --- | --- | --- | --- | --- | --- |
| Space, PageDown | Next page | Pan a screen, then next page | Next page | Scroll a screen | Scroll a screen |
| Shift+Space, PageUp | Previous page | Pan a screen, then previous page | Previous page | Scroll back a screen | Scroll back a screen |
| Right, `l` | Next page | Pan right if it is wider than the window, otherwise next page | Next page | Scroll right | Nothing |
| Left, `h` | Previous page | Pan left if it is wider than the window, otherwise previous page | Previous page | Scroll left | Nothing |
| Down, `j` | Next page | Pan down, stopping at the page's end | Next page | Scroll a line | Scroll a line |
| Up, `k` | Previous page | Pan up, stopping at the page's start | Previous page | Scroll back a line | Scroll back a line |

"Page" is the logical group: a spread turns as one.

Two known limits: over an EPUB these keys do nothing while the pointer rests on the footer (move it away), and a key pressed in the same instant as a tab switch can go to the book being left.

## Contents, links and back/forward

Open the contents from the palette: Contents in the root, `#` in the input, or type `contents` / `toc`. Rows are nested; the section being read is marked **Current section** and has focus when the list opens. Type to filter by title, use the arrows to move, Enter to jump, Escape or Backspace (empty filter) to go back. A PDF without an outline shows "No contents".

Click a link in a PDF to follow it. Links inside the document jump there and keep the current zoom and layout. Web and mail links (`http`, `https`, `mailto`) open in the system browser, never inside Clio; other kinds of link do nothing. EPUB in-book links jump inside the book, except footnote marks, which [show their note](#footnotes-in-an-epub); EPUB external links stay inert.

### Letters on the links

Press `f` in either format: every link in view gets a letter, and typing the letter does what a click on that link does. With more than 14 links every link gets two letters, and the first one leaves only those that still fit (up to 196 links). `Follow link` in the palette (type `links`, `hints`, `footnote` or `endnote`) does the same.

| Input while the letters show | Does |
| --- | --- |
| A letter on a link | Follows the link, or narrows to those that start with it |
| Backspace | Takes back the first of two letters; with none typed, takes the letters away |
| Escape, or `f` when no label starts with it | Takes the letters away, and nothing else |
| Another letter; Shift, Ctrl or Caps Lock alone | Nothing |
| Any other key | Takes the letters away and does its own job |

They also go on a click, a scroll, a page move, a resize or a change of zoom or text size, and on leaving the tab. A link that does nothing when clicked gets no letter. With nothing to follow the footer says "No links on this page".

### Back and forward

| Keys | Action |
| --- | --- |
| Backspace | Back to where you were before the last jump |
| Shift+Backspace | Forward again |

Jumps are: following a link, a contents entry, a bookmark, a search (one entry for the whole search, the place you searched from), go to page or percent (`g`, or a number in the palette), and Home/End, Ctrl+Home/End and Go to beginning/end. Page turns, scrolling, zoom and chapter turns (`]`/`[`) are not jumps. A new jump clears Forward. In a continuous EPUB Back returns to the exact scroll place, unless the window or the typography changed since; then to the passage that was at the top. While an EPUB jump is under way (the footer says `Opening note…` or `Opening…` when it is slow) page keys and `]`/`[` do nothing. Each tab remembers up to 50 places each way while it is awake; a sleeping tab forgets them, and opening, replacing or closing a document clears them. In the palette, `back` and `forward` do the same and are disabled when there is nowhere to go. Backspace deletes as usual in text fields and footer inputs (go to page, percent, search) and goes back a list in the palette; only while reading is it Back. Alt is the tab list (Alt+Left/Alt+Right were the history keys until EPUB tabs). Real Backspace/Shift+Backspace delivery is tested on X11 under Xvfb (PDF, and EPUB with focus in the publication); other platforms, compositors and physical keyboards are not.

### Footnotes in an EPUB

Click a footnote mark, or press `f` and type [its letter](#letters-on-the-links), to read its note in a small panel at the bottom left, over the page. The page and the footer stay as they are. If the mark is where the panel would be, the panel is at the top left. While a note is open its mark is highlighted in the page.

| Input | Does |
| --- | --- |
| Click on a mark | Shows its note; another mark replaces it |
| `f` / Shift+F | With a note open: the next / previous note on the page. After the last and before the first nothing happens |
| Wheel over the panel | Scrolls a note longer than the panel; the line on its right edge shows where you are |
| Enter | Goes to the note in the book; Backspace comes back |
| Escape, or a press outside the panel | Closes it |

It also closes when the page moves, when a list, search or an editor opens, on a resize or a change of text size, and on leaving the tab. Its text can be selected and copied.

A mark is a link the book marks as a note, or a small one that looks like one: a number, letter or symbol, raised, in brackets or a symbol by itself, with text before it. A plain number that is not raised stays an ordinary link. A note over 4,000 characters, or with a table, math or a picture, is not shown: a click goes to it as any link does, and so does its letter; `f` and Shift+F pass over it. Notes show as plain text. PDFs have no note panel.

## Tabs

PDFs and EPUBs open as tabs in the main window; there is no tab bar ([design](DESIGN.md#document-tabs-workspace-w0)).

| Keys | Action |
| --- | --- |
| `o`, Ctrl+O | Open a document in the active tab, replacing it |
| Shift+O, Ctrl+T | Open a document in a new tab (it goes last) |
| Ctrl+W | Close the tab and go to the tab on its right (on its left if it was last); the last tab leaves the empty reader |
| Ctrl+1–8 / Alt+1–8 | Go to that tab, in the order the books were opened |
| Ctrl+9 / Alt+9 | Go to the last tab |
| Ctrl+Tab | Tap: the next tab, wrapping from the last to the first. Hold Ctrl and press Tab again to step through the tabs in tab order with page previews (the footer lists the tabs, the selected one lit); release Ctrl to open the selected one, Escape to stay |
| Ctrl+Shift+Tab | The previous tab; held, the same switcher stepping backward |
| Ctrl+Shift+PageDown / PageUp | Move the active tab one place right / left |
| Alt (held) | Show the tab list in the footer, each tab as `n:name` by position, the active tab lit like the palette's selected row and `-` on the previous one; past nine tabs the far ones fold into ranges such as `‹1-31` (hovering the footer does the same) |
| Ctrl+Shift+T | Reopen the last closed tab at its place (up to 10, until the app quits) |

Ctrl+PageUp/PageDown stay page turns. A PDF's tab is named by its file, an EPUB's by the book's own title. Tabs are not restored after a restart. The palette's Close tab and Reopen do the same as Ctrl+W and Ctrl+Shift+T.

## PDF

| Keys | Action |
| --- | --- |
| Ctrl+PageDown / Ctrl+PageUp or Shift+J / Shift+K | Next/previous logical page group at any zoom |
| Space / Shift+Space, PageDown / PageUp | In paged view, viewport paging then group navigation at boundary; native scrolling in continuous view |
| `j` / `k`, Down / Up | Vertical pan; native arrows scroll in continuous view |
| `h` / `l`, Left / Right | In paged view, horizontal pan when overflowing, otherwise previous/next group; scrolling in continuous view |
| Home / End | Document beginning/end |
| Ctrl+Home / Ctrl+End | Document beginning/end |
| `g` | Page-number editor; Enter accepts a whole number in range, invalid input remains editable |
| `+` / `-`, Ctrl++ / Ctrl+- | Manual zoom, 5% multiplicative steps; Ctrl+= and Control numpad Add/Subtract also work (Ctrl+Alt+= / Ctrl+Alt+- are chrome size) |
| `=` / `w` / Shift+F | Fit width/page/spread |
| `f` | [Letters on the links](#letters-on-the-links) in view: type one to follow its link |
| `r` | Toggle saved document recoloring |

In continuous scrolling, changing to two pages and back keeps the place, on the page it was changed from. Groups are single pages or spreads paired 1–2, 3–4, etc.; narrow windows fall back to single pages and navigation clamps at document ends. Shift+PageUp/PageDown retain ordinary page-key behavior. Keyboard zoom preserves the fit basis, limits and viewport-center anchor. Ctrl++ is zoom; chrome size is Ctrl+Alt+= / Ctrl+Alt+-. Use the palette for view grouping (View; `c` toggles continuous scrolling), document themes and advanced PDF colors (Theme).

## EPUB

| Keys | Action |
| --- | --- |
| Space / Shift+Space, PageDown / PageUp, Right / Left, Down / Up, `l` / `h`, `j` / `k` | Paged: next/previous page |
| `j` / `k`, Down / Up | Continuous: scroll a line |
| Space / Shift+Space, PageDown / PageUp | Continuous: scroll a screen |
| `m` | Save a bookmark at the current location |
| `+` / `-`, Ctrl+= / Ctrl+- | Text size larger/smaller (Ctrl++ and the numpad too; Ctrl+Alt+= / Ctrl+Alt+- are chrome size) |
| Home / End, `G` | Beginning / end of the book |
| `f` | [Letters on the links](#letters-on-the-links) in view, note marks too: type one to follow its link |
| `f` / Shift+F | With a [note](#footnotes-in-an-epub) open: the next / previous one |
| `g` | Go to 0–100 %: `g 4 5 Enter` goes to 45 %; `g g` to the beginning |

Search is the same in both formats. It starts at the first line on screen: the page goes to the first match from there as soon as it is found, without waiting for the rest of the book, and past the last one it wraps to the first. The footer says `Searching…` until the match's true number is known, then for example `212 / 640 matches`; the total can still grow. After Escape, and after each `n` or Shift+N, the count shows in the footer for 3 seconds in the title's place (`212 / 640 matches for “hell” · n next`). Backspace returns to where the search began. A search finds the starts of words: `hell` finds hell, hello and hell-bent, not shell. Anything that is no letter or digit ends a word, such as a hyphen, an apostrophe, a quote or a dash, so `shell` also finds star-shells. Two searches match anywhere: one in a script written without spaces, such as Chinese or Japanese, and one that starts with a symbol. When no word in the whole book starts with the query, the matches inside words are shown instead, so a PDF with badly spaced text can still be searched; this is known only once the whole book is read. The matches look the same in both formats: a light fill, and on the current one a stronger fill with a thin line under it. Escape takes them off the page, and `n` or Shift+N shows them again at the next or previous match. While reading, Escape takes away the marks and the count in one press, and stops a search that is still running: the page does not move and the query is kept. After a stopped search `n` or Shift+N searches again, from the match it was at, or from where you are if it had found none. A list, the palette, an input or an error closes first. Opening search again selects the old query, so typing replaces it. A search that comes back with a sleeping tab does not move the page, and its count shows only after `n`.

A book reopens the way it was left: a PDF's zoom, single page or spread, and continuous; an EPUB's Paged or Continuous ([saved view](reading-position-storage.md#saved-view)). A book never opened before starts at fit page, single and paged (an EPUB paged).

`o` and Shift+O open a file, as Ctrl+O and Ctrl+T do, in both formats, on the idle screen and over an error. They are plain letters: in an input they are typed, a held key opens one picker, and Caps Lock alone does not turn `o` into Shift+O. Escape closes the picker and the page has not moved. `n` is the next search match, as in a PDF; chapters are `]` and `[`.

Continuous line motion uses 40 CSS pixels initially and 160 on accepted native repeats, with one movement in flight; input during motion is dropped. Reduced motion disables animation. Continuous wheel scrolling stays native. No paged wheel policy or Ctrl+Wheel font gesture ships; see [wheel limitations](epub-wheel-input.md).

### Bookmarks

Press `m` (or run Add mark) to save a bookmark at the current location. Open the list with Marks in the palette root, `'` in the input, or by typing `marks` or `bookmarks`. Bookmarks require a native document session in either format.

| Keys | Action |
| --- | --- |
| typing | Filter the bookmarks |
| Up / Down, Left / Right | Move focus |
| Enter, click | Go to the focused bookmark |
| Delete | Remove the focused bookmark |
| Ctrl+Z | Undo the last successful removal in the active session |
| Escape | Back to the root (empty filter), then close |

Successful save, duplicate, delete and undo feedback expires after about three seconds; repeating an action restarts that lifetime. Errors and durability warnings remain until replaced or the document closes.

Unavailable bookmark locations remain listed and are retained. Undo is session-scoped, not durable across closing/reopening. PDF bookmarks store a one-based page and normalized vertical offset, independent of zoom and window size. Navigation retains the current zoom/layout and aligns as far as scroll bounds permit; a fitted page can show the whole page rather than placing the offset at the viewport top. Horizontal position is not stored.

Bookmarks persist separately from reading positions; see [storage](reading-position-storage.md#epub-bookmarks).

## PDF wheel navigation

- Enlarged pages and spreads use native viewport scrolling on both axes. Paged mode contains only the active page group, so scrolling clamps there rather than advancing at its edges. Continuous mode keeps normal scrolling between pages.
- A fully fitted page or spread can turn with unmodified, predominantly vertical wheel input. Movement accumulates to 48 CSS pixels before a turn; line units use 16 CSS pixels and page units use the corresponding reading-viewport dimension. Fractional input does not turn per event, and horizontal-dominant input does not request a page turn.
- One wheel burst can turn at most one logical group, using the same groups as Shift+J/Shift+K. Another action is enabled after 250 ms without wheel input, measured from the last event rather than the last turn. Closely spaced mouse notches can therefore count as one burst, just like a sustained smooth-scroll sequence; this is an intentional safety tradeoff, not device detection.
- Ctrl+Wheel zoom is described below. Other modifier-wheel combinations, search/palette exclusions, keyboard controls, and EPUB navigation retain their existing behavior. Explicit Shift+J/Shift+K navigation remains available on enlarged PDFs.
- Task 08A's normal-wheel behavior passed all eight physical touchpad acceptance checks, including its 250 ms burst policy.

## PDF Ctrl+Wheel zoom

- Over the PDF reading viewport, `Ctrl+Wheel` up zooms in and down zooms out, in the existing 5% multiplicative steps with the existing fit basis and limits. Handled events do not perform ordinary wheel scrolling or turn pages, and remain consumed at zoom limits instead of falling through to WebKit page zoom. Other modifiers, interactive inputs, and active overlays retain precedence.
- Vertical movement accumulates to 48 CSS pixels per step: pixel units are unchanged, line units use 16 CSS pixels, and page units use the reading-viewport height. A reversal or 200 ms idle gap clears partial accumulation. Each event contributes at most one step, with surplus discarded; each animation frame applies at most one step without queuing a backlog. Continued movement can zoom on subsequent frames; this does not use the 250 ms page-turn latch or identify an input device.
- Wheel zoom anchors the position on the PDF page under the pointer, in single-page, spread, and continuous layouts. Page margins/gaps fall back to the current page-group anchor. Native scroll bounds can limit exact anchoring near document edges or when a page fits. Keyboard zoom keeps its viewport-center anchor.
- Task 08C passed all eight physical Ctrl+touchpad acceptance checks. Synthetic native input separately verifies event handling and geometry; physical acceptance covers the tested gestures, not a claim of universal device compatibility. Pinch-specific integration is not implemented.

## Persistent highlights

Select text and press `H`. Or press `:` (or click the footer's `:`), type `highlight`, then Enter. For a native EPUB selection, the footer `:` button also works where content-focused keyboard delivery is unverified.

**Colours.** Selecting text shows an olive branch by it, with a numbered leaf for each of the five colours: click one or press its number. With one word selected, the footer shows `definition` (`d`) too. The branch goes with the selection; Escape puts it away. `1` to `5` highlight the selection in yellow, green, blue, red or purple, and `H` in the last of these that was picked, in any book (yellow at first). While the words are still selected, or when the same passage is selected again, a number changes the highlight's colour. In the palette, with something selected, `highlight` also finds `Highlight blue` and the others. In the highlights list each row's words are on their colour, as on the page; Left and Right change the focused one, and Ctrl+Z takes that back (the colours tried in a row at once), then the last removal. That does not change what `H` uses.

`a`, or Highlights in the root, lists the document's highlights in its own order: the excerpt, with the page in a PDF and the percent of the book in an EPUB. It opens at the first highlight at or after the place being read. Enter (or a click) goes to the passage, with about two lines above it in a PDF, and Backspace comes back. Delete removes the focused highlight at once and Ctrl+Z brings the last one back, for as long as the document is open. Typing filters by the words of the whole excerpt (exact, prefix or contains, never letters in order); a match far into a long excerpt is shown with `…` in front.

Selection alone never saves. Opening the palette captures a validated, session-owned draft before focus moves. Dismissing the palette discards an unused draft. Highlight is disabled without a valid selection; failed saving from the palette retains the draft for an explicit retry, and after a failed `H` the selection is still there to press `H` again. Saved highlights return after reopening and do not intercept selection or copying. Notes and export are deferred. See [rendering and acceptance](highlight-rendering.md).
