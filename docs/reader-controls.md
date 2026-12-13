# Reader controls

Shortcuts apply when the reader receives keyboard input and no editor owns it. Ctrl/Cmd means either Control or Meta for shared commands; PDF Control navigation and zoom specifically require Control. Shift shortcuts require Shift, not Caps Lock. Content-focused EPUB keyboard delivery reaches the router in native X11 and headless-sway tests ([PR #13](https://github.com/TodScissorhands/clio/pull/13)); niri, physical input and IME remain untested; the footer **Commands :** button provides an explicit entry point. See [native input evidence](epub-keyboard-focus.md).

## Clio Index

Press `:` or click **Commands :** to open the floating Index in **Normal** mode. The contextual root has seven PDF entries, open/search/page/contents/page layout/theme/fit width, and six EPUB entries, open/search/chapter/layout/theme/typography. Advanced actions remain searchable. EPUB layout toggles Paged/Continuous in place; PDF page layout opens a chooser.

| Mode | Entry and behavior |
| --- | --- |
| Normal | Navigate commands without a text input. `:` enters Command; `/` enters Filter. |
| Command | Type aliases such as `marks`, `chapter`, `theme` or `fit width`. Exact aliases take precedence over prefix matches; `bookmarks` also resolves to `marks`. Enter executes a unique result or one explicitly selected with navigation. |
| Filter | Search the root catalog by labels, identifiers and shortcut text; inside a chooser, filter its entries. Chapter filtering uses titles and destinations. |

Click the **Clio Index** label to enter Filter mode, or the `:` prompt to enter Command mode. These controls also accept Enter/Space when focused. Once an input is active, clicking the prompt focuses it. Drag the header to reposition the panel, including starting over the label or prompt; dragging does not activate them. Position is clamped to the viewport, retained between choosers and reset when reopened.

| Keys | Index behavior |
| --- | --- |
| `j` / `k`, Down / Up | Next/previous enabled entry in Normal mode or with results focused; wraps at ends |
| `gg` / `G` | First/last enabled entry in Normal mode or results |
| `Ctrl+D` / `Ctrl+U` | Move by half the visible list in Normal mode or results |
| Enter | Execute focused entry |
| `l` / Right | Open a focused chooser; ordinary actions use Enter |
| `h` / Left | Return to parent; at root, stay in the Index |
| Escape | Input mode → Normal with query cleared; chooser → parent; root → reader |

In Command/Filter inputs, letters edit the query. Up/Down and Ctrl+P/N select results without leaving the input; Shift-modified variants retain text selection. Tab moves from input to results, where Vim navigation applies; Shift+Tab returns to input. Further Tab presses cycle the available back/prompt controls within the dialog. In Normal mode, focus starts on results. Pointer movement focuses a row; clicking executes it. Applied-setting descriptions are separate from keyboard focus. Escape returns to the host reader, without forcing publication focus.

## Shared reader controls

| Keys | Action |
| --- | --- |
| Ctrl/Cmd+O / Ctrl/Cmd+W | Open/close document |
| Ctrl/Cmd+F or `/` | Open search |
| Enter / Shift+Enter in search | Submit query, then next/previous match with wrapping |
| Escape in an editor | Close editor; PDF search results remain available |
| `i` | Toggle Light/Dark application chrome independently of document theme |
| `:` | Open Index |
| `m` | Save a bookmark at the current location (native PDF/EPUB) |
| Alt+Left / Alt+Right | Back to where you were before a jump / forward again ([back/forward](#contents-links-and-backforward)) |

## Contents, links and back/forward

Open the contents from the Index: `contents` in the PDF root, `chapter` in the EPUB root, or `:contents` / `:toc` in either. Rows are nested; the section being read is marked **Current section** and has focus when the list opens. Use the ordinary Index keys: `j`/`k` to move, `/` to filter by title, Enter to jump, Escape or `h` to go back. A PDF without an outline shows "This PDF has no table of contents".

Click a link in a PDF to follow it. Links inside the document jump there and keep the current zoom and layout. Web and mail links (`http`, `https`, `mailto`) open in the system browser, never inside Clio; other kinds of link do nothing. EPUB in-book links jump inside the book; EPUB external links stay inert.

| Keys | Action |
| --- | --- |
| Alt+Left | Back to where you were before the last jump |
| Alt+Right | Forward again |

Jumps are: following a link, a contents entry, a bookmark, a search (one entry for the whole search, the place you searched from), go to page (`g`), and Home/End, Ctrl+Home/End and Go to beginning/end. Page turns, scrolling, zoom and EPUB chapter turns (`n`/Shift+N) are not jumps. A new jump clears Forward. Each tab remembers up to 50 places each way while it is awake; a sleeping tab forgets them, and opening, replacing or closing a document clears them. In the Index, `:back` and `:forward` do the same and are disabled when there is nowhere to go. Real Alt+Left/Alt+Right delivery is tested on X11 under Xvfb (PDF, and EPUB with focus in the publication); other platforms, compositors and physical keyboards are not.

## PDF tabs

PDFs open as tabs in the main window; there is no tab bar ([design](DESIGN.md#document-tabs-workspace-w0)). EPUBs keep their own window.

| Keys | Action |
| --- | --- |
| Ctrl+O | Open a document in the active tab, replacing it |
| Ctrl+T | Open a document in a new tab (it goes last) |
| Ctrl+W | Close the tab and go to the tab on its right (on its left if it was last); the last tab leaves the empty reader |
| Ctrl+1–8 / Alt+1–8 | Go to that tab, in the order the books were opened |
| Ctrl+9 / Alt+9 | Go to the last tab |
| Ctrl+Tab | Tap: the next tab, wrapping from the last to the first. Hold Ctrl and press Tab again to step through the tabs in tab order with page previews (the footer lists the tabs, the selected one lit); release Ctrl to open the selected one, Escape to stay |
| Ctrl+Shift+Tab | The previous tab; held, the same switcher stepping backward |
| Ctrl+Shift+PageDown / PageUp | Move the active tab one place right / left |
| Alt (held) | Show the tab list in the footer, each tab as `n:name` by position, `*` on the active tab and `-` on the previous one; past nine tabs the far ones fold into ranges such as `‹1-31` (hovering the footer does the same) |
| Ctrl+Shift+T | Reopen the last closed tab at its place (up to 10, until the app quits) |

Ctrl+PageUp/PageDown stay page turns. Tab titles come from the file names. Tabs are not restored after a restart.

## PDF

| Keys | Action |
| --- | --- |
| Ctrl+PageDown / Ctrl+PageUp or Shift+J / Shift+K | Next/previous logical page group at any zoom |
| PageDown / PageUp | In paged view, viewport paging then group navigation at boundary; native scrolling in continuous view |
| `j` / `k`, Down / Up | Vertical pan; native arrows scroll in continuous view |
| `h` / `l`, Left / Right | In paged view, horizontal pan when overflowing, otherwise previous/next group; scrolling in continuous view |
| Home / End | Document beginning/end |
| Ctrl+Home / Ctrl+End | Document beginning/end |
| `g` | Page-number editor; Enter accepts a whole number in range, invalid input remains editable |
| `+` / `-`, Ctrl++ / Ctrl+- | Manual zoom, 5% multiplicative steps; Ctrl+= and Control numpad Add/Subtract also work |
| `=` / `w` / Shift+F | Fit width/page/spread |
| `r` | Toggle saved document recoloring |
| `n` / Shift+N | Next/previous search match |

Groups are single pages or spreads paired 1–2, 3–4, etc.; narrow windows fall back to single pages and navigation clamps at document ends. Shift+PageUp/PageDown retain ordinary page-key behavior. Keyboard zoom preserves the fit basis, limits and viewport-center anchor. Use the Index for view grouping, continuous scrolling, document themes and advanced PDF colors.

## EPUB

| Keys | Action |
| --- | --- |
| `o` | Open document |
| `n` / Shift+N | Next/previous linear chapter |
| `j` / `k`, Right / Left, PageDown / PageUp | Paged: next/previous page |
| `j` / `k`, Down / Up | Continuous: scroll a line |
| PageDown / PageUp | Continuous: scroll a screen |
| `m` | Save a bookmark at the current location |

Continuous line motion uses 40 CSS pixels initially and 160 on accepted native repeats, with one movement in flight; input during motion is dropped. Reduced motion disables animation. Continuous wheel scrolling stays native. No paged wheel policy or Ctrl+Wheel font gesture ships; see [wheel limitations](epub-wheel-input.md).

### Bookmarks

From the Index press `:`, type `marks`, then Enter (`:marks`); bookmarks are outside the six-entry root. Bookmarks require a native document session in either format. In the bookmark chooser, use Normal mode or focus results for these controls:

| Keys | Action |
| --- | --- |
| `a` | Add current reading location |
| Space | Toggle focused mark selection and advance |
| `j` / `k`, arrows | Move focus |
| Ctrl+A | Select all only in unfiltered Normal mode |
| `d` | Delete selected marks; focus alone is not selection |
| `u` | Undo last successful removal in the active session |
| Enter / `l` / Right | Navigate to focused bookmark |
| Escape | Clear selection first, then ordinary Index back/close behavior |

Successful save, duplicate, delete and undo feedback expires after about three seconds; repeating an action restarts that lifetime. Errors and durability warnings remain until replaced or the document closes.

Entering filtering/command mode or changing the query clears selection. Unavailable bookmark locations remain listed and are retained. Undo is session-scoped, not durable across closing/reopening. PDF bookmarks store a one-based page and normalized vertical offset, independent of zoom and window size. Navigation retains the current zoom/layout and aligns as far as scroll bounds permit; a fitted page can show the whole page rather than placing the offset at the viewport top. Horizontal position is not stored.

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

Select text, open **Commands :**, press `:` to enter command mode, type `highlight`, then Enter. From the reading surface, the first `:` opens the Index; use another `:` for command mode. The six-command root is unchanged, and there is no additional shortcut. For a native EPUB selection, the footer Commands button also works where content-focused keyboard delivery is unverified.

Selection alone never saves. Commands captures a validated, session-owned draft before focus moves. Dismissing the Index discards an unused draft. Highlight is disabled without a valid selection; failed saving retains the draft for an explicit retry. Saved highlights return after reopening and do not intercept selection or copying. Management, removal, notes and multiple colors are deferred. See [rendering and acceptance](highlight-rendering.md).
