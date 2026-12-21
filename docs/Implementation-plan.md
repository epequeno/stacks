# Implementation plan · Catalog and chapter notes

[Project home](Home.md) · [Release checks](Release-checks.md)

**Status: planned, not implemented.** This is the next iteration after the original M1–M4 handoff. It does not reopen the deferred native shell (M5). Start from the existing Rust daemon, React SPA, PDF.js viewer and SQLite sidecar. Keep the application runnable at the end of every phase.

**Outcome:** Find a book in Catalog, resume it, mark a passage, write about it in the right Obsidian chapter, and follow a citation back without changing normal reading progress.

## Decisions and boundaries

- **Catalog B** is the default list layout. B1 is a second presentation of the same result set. B2–B5 describe reader states, not different readers.
- **Stacks owns reading state and marks.** Obsidian owns long-form writing. Save one vault and folder mapping per document, normally one Markdown file per chapter. B9–B11 supersede the single-note setup and destination in B6–B7. Retain the useful quote-copy interaction and B8’s temporary citation visit.
- **No vault access is required to read.** The daemon stores mapping data, not the contents of the vault. Obsidian opens or creates a note only after a user action. No background export, synchronization, filesystem permissions, cloud-sync API, plugin or modifications to PDFs.
- **Preserve identity.** The document’s BLAKE3 hash identifies an edition. A rename retains its data. Replacement bytes start independently. Neither a path nor a transient annotation ID is a durable citation.
- **Proposed contracts, not existing APIs:** new schema, endpoint names, routing, chapter naming and responsive behavior below are implementation recommendations. Record changes to them in the repository decision log. An optional overview note and new-note templates are deferred; neither is required to use chapters.

## Delivery order

Check a phase only after its acceptance checks pass. Record a short evidence note next to the checkbox: revision, commands and results, relevant screenshots or measurements, and any unverified external behavior.

- [x] **P1 · Catalog shell and navigation.** Establish presentation and URL state before replacing the result views. [P1 work](Catalog-and-reader.md#p1-catalog-shell)
  - Verified 2026-12-21 on a 12-PDF temp fixture: 39 Vitest tests pass, typecheck and build pass. Chromium checks covered deep-link state, list/grid history, nested subjects, Activity back navigation, debounced replace-history search, stale-response cancellation, drawer focus/Escape return, rescan, and 1440/768/375 layouts in light and dark modes. No horizontal overflow; no external resource origins.
- [x] **P2 · Results, inspector and activity.** Ship B and B1 against the current API, including live changes. [P2 work](Catalog-and-reader.md#p2-results-and-inspector)
  - Verified 2026-12-21 on a 65-PDF fixture (66 documents after replacement): backend unit/integration tests and 56 Vitest tests pass; backend format/clippy, frontend typecheck and build pass. Chromium covered 1440px persistent 366px inspector and 1024px overlay, 60-to-65 load more, move-with-inspector-open (path updated once, no missing event), replacement progress independence, visible-anchor preservation (0.33px drift), 231-event Activity pagination under a no-match filter, SSE reconnect after daemon restart, rescan failure/retry, missing inspector without a read link, and no-match/missing states.
- [x] **P3 · Reader layout and position.** Ship B2, B4 and B5 page geometry, zoom and panel behavior. [P3 work](Catalog-and-reader.md#p3-reader-layout)
  - Verified 2026-12-21 on a 20-PDF reading fixture with a 120-page mixed-size PDF (nested/named/unresolved outline and internal link): 79 Vitest tests pass; backend 28 tests, backend format/clippy, frontend typecheck and build pass. Chromium covered one reader toolbar/no app topbar, no state PUT during loading, `opened` once per session, 206 range responses, 1–4 mounted canvases across 120 pages, expandable Contents with page numbers and last-applicable active section through gaps, shared internal-link/keyboard jumps, field shortcut guard, desktop dual panels (868px viewer) and 375px single overlay panels with page controls visible, fit-page/custom zoom anchor preservation and reload restore (offset 0.40035→0.40032, zoom 115% via keepalive), filtered-catalog return with scrollY 420, final-page offset 1 plus once-per-open `finished`, missing-file recovery, dark chrome with white PDF page, and page-only zoom (toolbar height stayed 54.9px).
- [x] **P4 · Local annotation experience.** Ship B3–B5 selection, note editing and bookmarks. Prove this release works without Obsidian. [P4 work](Catalog-and-reader.md#p4-local-marks)
  - Verified 2026-12-21 on a 5-page mixed-size text PDF fixture with no reading vault configured: 91 Vitest tests pass; backend 31 tests, backend format/clippy, frontend typecheck and build pass. Chromium covered multiline selection and clamped palette placement, clipboard copy returning the exact selected text, two highlights at one position, attached note via `parent_id` with independent excerpt, recolor, standalone page note, bookmark anchored to page-2 offset 0.4003, filters/counts, failed-save draft retention for page note/attached-note editor/bookmark, confirmed deletion where deleting a highlight detached and retained its note, highlight alignment within 3.2px at fit width/fit page/custom zoom and after resize, Ctrl+Enter bookmark label edit, Return-to-passage focus, and service-restart persistence/revisiting highlight, attached note, standalone note and bookmark destinations.
- [x] **P5 · Chapter model and persistence.** Prove chapter inference on fixtures before storing user-approved mappings. [P5 work](Chapter-notes.md#p5-chapter-mappings)
  - Verified 2026-12-21 with the chapter inference fixture (chapters 4–6 at PDF pages 97/125/171 and section 5.4 at 142): ranges 97–124, 125–170, 171–220 and filenames `04 - Sorting and searching.md`, `05 - Graph traversal.md`, `06 - Weighted graphs.md`; 102 Vitest tests pass; backend 35 tests, backend format/clippy, frontend typecheck and build pass. Runtime daemon verification saved a mapping on a 5-page fixture, restarted the daemon and got the mapping back, preserved the document ID and mapping across a file rename/rescan, gave a changed edition a new document ID with `GET book-folder` null, and returned 204 on `DELETE` while reading state (page 2, offset 0.5), the annotation, events and an external file remained intact. Rust tests cover fresh and upgraded v1/v2 SQLite files, transactional rollback of a bad replacement, unlink, reopen, missing/return, replacement and identical chapter names on a second document; no network or vault access is used.
- [ ] **P6 · Folder setup and Obsidian handoff.** Ship B9–B11. Do not expose copying of deep links before P7 can consume them. [P6 work](Chapter-notes.md#p6-folder-and-chapter-controls)
- [ ] **P7 · Citation round trip.** Build the receiving route and temporary reader first, then enable Markdown copy. [P7 work](Citations.md#p7-citation-round-trip)
- [ ] **P8 · Upgrade and release verification.** Run the cross-phase scenarios, document limitations and update user instructions. [P8 checks](Release-checks.md#p8-release-gate)

P1–P4 can ship as a standalone design update. P5 requires the outline model from P3. P6 requires P5, and P7 reuses P3’s navigation and P4’s annotation anchors. Avoid partially enabled controls: introduce each action with its working behavior.

## Working agreement for every phase

1. Read the relevant design, the locked decisions in the root brief, and the current callers. Treat the design boards as interaction references; do not hard-code sample titles, counts or the artboard size.
2. Start with a failing test of an observable behavior. Use Vitest for transforms and API contracts, Rust tests for persistence and HTTP behavior, and a reproducible Chromium scenario for visual changes. Verify the failure is the intended one. Write the smallest passing change, then refactor while green.
3. Use the root `justfile`; add focused recipes there if needed, never a Makefile. Use `git` for version control. Keep changes scoped to the phase and preserve unrelated work. Commit by milestone when authorized.
4. Verify affected callers, error cases and the actual screen. Update evidence and the decision log for material changes. No phase may rely on touching the configured books tree, a personal vault or the project documentation vault as test data.

## First implementation slice

Start P1 with a URL containing a nested subject, a search with `&`, `filter=unread`, `sort=title` and a selected document. Write the test that switches to grid and back without losing any of those values. Use that state to drive the new shell before changing how rows, covers or the reader render.
