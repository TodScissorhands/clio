# H1A selection-anchor foundation

> **Historical record.** H1A shipped in `51efd76`; H1B creation and persistent rendering shipped in `7e779d4`. Statements below that nothing is painted, created or committed describe H1A as it was, not the current reader. Current behaviour: [reader controls](reader-controls.md#persistent-highlights) and [highlight rendering](highlight-rendering.md).

[H1B explicit creation and rendering](highlight-rendering.md) builds on this committed foundation; the original foundation-only scope below remains historical.

The original H1A evidence and status below are historical. [H1A.1 reader integration and native acceptance](highlight-native-acceptance.md) supersedes the reader-integration and native-selection gaps described here.

The exported PDF/EPUB adapters capture and resolve selections without painting, changing selection, navigating, or moving focus. They require an owner predicate supplied by the reader; callers must bind it to the current document/session, not merely component mount state. The native add/list API is callable by future UI and tests. No selection watcher, shortcut, product creation control, or persistent highlight renderer is installed.

## Contract and identity

`HighlightRecord` version 1 contains a stable native-generated ID, excerpt, anchor and creation time in Unix milliseconds, and since the five colours an optional `color` ([Colours](highlight-rendering.md#colours)). `highlights.json` has `{version:1, documents:{key: records[]}}`, by the book's key ([Book identity](reading-position-storage.md#book-identity)). Native authorization derives the key from the existing PDF bookmark lease or committed EPUB session. Browser-opened documents have no persistent identity. Validation digests detect source changes; they are not document identifiers.

PDF `pdf-text-offset-v1` segments store one-based page, half-open UTF-16 offsets into concatenated unnormalized extraction items, exact source text, 32-unit prefix/suffix context and SHA-256 of the page text. No geometry, DOM identity, bookmark offsets, inferred spaces or normalized search text is persisted. Empty extraction is unavailable. Contiguous multi-page ranges can be represented, but all intervening layers and text must be available and validated. Capture rejects an empty segment rather than silently dropping a selected page.

EPUB `epub-cfi-range-v1` stores a Foliate range CFI, `foliate-html-v1`, exact range text and SHA-256 of canonical sanitized body element structure/text. Presentation attributes are excluded. Both canonical and live trees must agree. One section is supported; selections across Documents are unavailable. CFI generation/resolution uses the installed Foliate API, including empty relative range starts.

Resolution fails closed. Changed digests, invalid boundaries, mismatched quotes, missing layers, unrecognized models and retired owners do not return ranges. Repeated passages are distinguished by coordinates; no first-match or fuzzy quote fallback is attempted. A source edit can make a previously valid record unavailable even when the selected words remain unchanged. Unsupported records remain stored.

## Persistence and security

`pdf_highlights` and `epub_highlights` accept `sessionId`, `action` (`add` or `list`) and an optional `{excerpt,anchor}` draft. They generate record IDs/timestamps natively and return `{records,changed,warning}`. The frontend wrapper discards stale responses; an operation already authorized natively may finish before retirement, under the authorization lock. There is no caller-controlled document path.

A feature-owned mutex serializes storage. Unknown JSON fields and records survive transactions. Writes reuse bookmark atomic replacement and sync behavior. Malformed JSON remains untouched on list; add validates the draft first, preserves verified original bytes in an exclusive synced corrupt sibling, then replaces storage. Unsupported versions and filesystem failures remain errors. There is no cross-process lock or new Windows durability claim.

EPUB capabilities remain limited to its own session. Publication scripts, CSP, sandbox, focus policy and rendering engine are unchanged. Existing PDF lease retirement barriers also guard this API.

## Evidence and remaining acceptance

The dedicated WebKitGTK fixture runs actual PDF.js TextLayer rendering and Foliate sessions with generated real PDF/EPUB files. With `CLIO_FOLIATE_REAL_BOOKS` supplied, the same anchor capture/reflow/reopen checks also run on the checksum-verified Alice and Pride EPUB corpus. Both corpus publications passed in this task. It checks PDF multi-item capture, original selection preservation, range resolution after layer recreation at another scale, fresh PDF reopening, cross-page capture/resolution and missing-page rejection, quote rejection and retired-owner rejection. It checks EPUB selection capture, typography/flow change, fresh-session reopening and owner retirement. Unit tests cover Unicode offsets, changed source, malformed/versioned records and Foliate empty-start range syntax. Rust storage tests cover unknown data, reopening and malformed-byte recovery. Native authorization tests reject wrong-window, uncommitted and retired sessions.

These are programmatic DOM selection tests in a native WebKitGTK widget. They do **not** establish physical drag-selection or clipboard delivery in Tauri, full application replacement/effect replay, search overlay coexistence, all publication structures, broader real-book compatibility or accessibility acceptance. No complete H1A acceptance claim is made until those checks pass. Existing sandbox-related content input limitations remain unresolved.

H1B should first exercise these adapters through real reader ownership and explicit creation intent, including native selection/copy and authorization races. Then add non-intercepting persistent rendering, recomputing geometry after renderer events separately from search overlays. Keep editing/recovery across changed publications and EPUB section composition separately scoped. Do not enable automatic persistence based on suppressed publication selection events.

## Changed files and task verification

H1A is committed as `51efd76` (`git show --stat 51efd76` lists its files). The original unstaged-file inventory and task-run results are removed; see [highlight rendering](highlight-rendering.md#complete-gate-results) for the later complete gate.
