# Catalog and reader

[Implementation plan](Implementation-plan.md) · Next: [Chapter notes](Chapter-notes.md)

Use the existing SPA and daemon. Paths below are relative to `frontend/src/` unless specified. Where a design detail differs from the original brief, retain existing behavior unless this plan explicitly changes it.

## P1 Catalog shell

**Start with tests.** Exercise parsing and patching `q`, `dir`, `filter`, `sort`, `view` and a proposed `selected` document ID. Preserve unrelated keys and encoded subjects. Check invalid IDs, unknown options, an empty search, reload and Back/Forward. A slow response from an old query must not replace the latest results.

**Build.**

- In `router.tsx` and `library/Library.tsx`, share one typed query model across search, filters and presentations. Default to list and recently modified. Debounce search independently of thumbnail changes. Replace history while typing; push deliberate navigation. Reset paging when the query changes, not on a view toggle.
- In `App.tsx` and `styles.css`, use Catalog’s left navigation for All books, Unread, Missing, Activity, nested subjects and Rescan. Derive subjects from `/api/dirs`, not the design labels. Show a count only when authoritative: health has document and missing counts, not a global unread total. Omit unavailable counts or add an aggregate with a contract test; never count just the loaded page.
- Replace warm paper/sienna with white surfaces, slate rails and blue selection. Use Source Sans 3 for controls and Source Serif 4 for book display titles, with local fallbacks. Bundle licensed fonts locally, including notices; no remote requests. Keep the PDF’s own fonts and colors intact. Centralize focus, selection, divider, text and dark-mode colors in CSS.
- At the 1440px reference width, use a roughly 224px rail, flexible results and a 366px inspector when open. When results no longer fit, collapse the rail and make the inspector dismissible over the results. At phone widths use one primary pane with labeled navigation. Preserve visible focus, Escape dismissal and return focus to the opener.

**Accept.** Deep-link into filtered results, switch view, visit Activity, then navigate back. Search text, subject, sort and selection agree with the URL. Keyboard users can reach and exit every panel. No page-wide horizontal scroll at the widths in [Release checks](Release-checks.md).

## P2 Results and inspector

**Start with tests.** Check a subject containing another subject name, equal sort keys across page boundaries, missing metadata, duplicate live events and appending a page after a query change. Check that a rescan returning an empty `202 Accepted` does not cause a JSON parse error. Cover activity pages with many events sharing the same timestamp.

**Build.**

1. Use one result collection for B’s list and B1’s grid. Keep title/cover links opening `/read/:id`; provide a separate keyboard-accessible Details action. Selection highlights the matching row or cover in either view. Grid titles reserve two lines, show page counts or progress and use a fallback when a cover fails.
2. Adapt `DetailDrawer` to a persistent inspector on wide screens. Fetch `/api/docs/{id}` and its timeline together, cancel stale requests, and distinguish Open, Continue on page N, and Missing. Show relative location, size, progress, annotation counts and recent events. Retain a missing document’s history without offering a working file link.
3. Use `api.ts` and `useSse.ts` to coalesce updates, prevent duplicate rows by ID, refresh the selected inspector and preserve the visible anchor. Refresh loaded pages after reconnect; avoid truncating a long list to one server page. Keep indexing, rescan failure/retry, empty library, no matches and pending cover states distinct.
4. Keep `activity/Activity.tsx` grouped by local day with kind filtering and document links. Avoid skipping events tied on `ts_ms`: add a backwards-compatible `(before_ms, before_id)` cursor to the existing events query in `backend/src/api.rs` and `db.rs`, and advance it from the last row. Allow loading older results under a filter even when the current page contains no matches.

**Accept.** Select a book, toggle presentations, load more, and move a fixture PDF while its details are open. The selection follows its identity, the location changes once, and no spurious deletion appears. A replaced file has independent progress. Confirm the timeline, feed, rescan and empty/error recovery in Chromium.

## P3 Reader layout

**Start with tests.** Map named and explicit outline destinations to one-based pages, including nested and unresolved entries. Exercise the position calculation at a page gap, on mixed page sizes and at the bottom of the final page. Verify restoration does not drift on repeated zoom changes or write defaults during loading.

**Build.**

- Give `/read/:id` one toolbar in `reader/Reader.tsx`, not a second app header. Preserve the originating catalog query and scroll anchor when going back; direct entry falls back to Library. Keep title, page input, total, zoom and independent Contents, Notes and Bookmark controls available.
- Replace the flattened display in `reader/TocPanel.tsx` with expandable branches, page numbers and the active section. Resolve destinations once using `reader/pdf.ts`; retain source order, depth and unresolved entries for P5. Highlight the last applicable section, not only exact page matches. Internal links and keyboard jumps share navigation logic.
- In `reader/PdfViewer.tsx`, preserve continuous scroll, lazy canvas rendering, cancellation, bounded pixel allocation, text layer and working HTTP ranges. Keep PDF.js-managed DOM separate from React overlays. Fit width is the initial default; support fit page and numeric zoom. Recalculate against available space when panels open or the window changes. Use the same page and fractional anchor to measure and restore position.
- Keep B2’s Contents and B3’s Notes independent when space permits. On narrow screens use one dismissible panel at a time, without hiding the page controls. B4 darkens chrome only. B5 enlarges the page, not the toolbar. Display PDF loading and failure states even before restoration completes.
- Centralize save eligibility for page changes, zoom, the dirty timer, hide and route exit. Prevent an older save from clearing newer changes. Preserve `opened`, `progress` and once-per-open `finished` semantics. P7 will add a separate temporary visit mode.

**Accept.** Open a deep link, jump using Contents, toggle both panels, change zoom, reload and return to the filtered catalog. Confirm the same passage stays visible, large PDFs keep only nearby canvases mounted, missing files show recovery, and editing a field never triggers reader shortcuts.

## P4 Local marks

**Start with tests.** Round-trip selections at multiple scales and rotations, including a nonzero page origin. Check multiline selections, two marks at the same position, notes without a highlight, failed saves, recolor, deletion, reload and bookmark jumps. Verify deleting a highlight cannot silently discard a note.

**Build.**

1. Keep `reader/coords.ts` in PDF user space. Derive highlight rectangles from the current viewport, not persisted CSS pixels. Store the original excerpt independently of the short note. Support text copy and the five named highlight colors. If there is no text layer, keep page notes and bookmarks available.
2. Position the B5 selection palette clear of the selected lines and clamp it to the visible scroll area. On selection of a saved highlight, show B3’s editor in `reader/NotesPanel.tsx`. Filter All, Highlights, Notes and Bookmarks; keep counts, jump targets and current selection consistent. Reserve long-form writing for Obsidian.
3. Replace coordinate-only note matching with an explicit optional parent highlight reference if needed for unambiguous attachment. In a versioned SQLite migration, preserve existing notes and anchors; only infer a link for a unique matching highlight on the same document and page. Reject cross-document parents. Detach rather than cascade-delete notes. Mirror the field in annotation CRUD and TypeScript types. Test migration from an existing database as well as a fresh database.
4. Anchor B4’s labeled bookmark to the visible point. Keep drafts on failed requests, distinguish pending and saved, confirm destructive actions, and provide keyboard paths to edit, cancel and return to the passage.

**Accept.** Save a highlight, attach a note, add a standalone note and a bookmark, restart and revisit all three destinations. Inspect alignment at two zoom levels and after resize. Removing a highlight retains the written note. Complete this entire flow with no configured reading vault.
