# Release checks

[Implementation plan](Implementation-plan.md) · [Project home](Home.md)

## P8 Release gate

These checks are planned, not completed. Run the relevant subset after each phase. Before release, repeat the integrated workflow from a fresh database and an upgraded pre-redesign database. Use a disposable database seeded with reading history and markers, not a copy of somebody’s private library.

### Isolate test data

- Use a fresh fixture under ignored `backend/test-tmp/` with separate `books/`, `data/` and `cache/` children. Set `BOOK_READER_BOOKS_DIR`, `BOOK_READER_DATA_DIR`, `BOOK_READER_CACHE_DIR` and an unused `BOOK_READER_PORT` for the daemon. Confirm `/api/health` points at the fixture before any file mutation. Never change the configured books root.
- Prepare distinct small PDFs: one with text, nested chapters and internal links; one without an outline; one with rotated or mixed-size pages; one with no selectable text. Include duplicates, a missing file, equal timestamps, long titles and non-ASCII names. Exercise a large PDF read-only for rendering and range checks.
- For external handoff use an explicitly disposable, separately named Obsidian vault under the test directory, never the personal reading vault or `docs/`. The browser may request permission to launch Obsidian. Do not bypass that prompt. Do not put private text or absolute personal paths into shared results.

### Commands from the repository root

| Command | Expected evidence |
| --- | --- |
| `just --list` | Current recipe names and prerequisites. |
| `just backend-test` | Rust unit and integration results, including migrations, mapping validation and API behavior. |
| `just frontend-test` | Vitest results for URL state, chapter resolution, PDF coordinates, citation formatting and visit state. |
| `just check-backend` and `just check-frontend` | Formatting, Clippy and TypeScript results. |
| `just build` | Built daemon and frontend, including local PDF.js assets. |
| `just backend-run` with the fixture variables set | HTTP checks and actual Chromium walkthrough using the built SPA and configured daemon port. |

Use `just test` instead of the two test recipes when running them together. During implementation, add focused `just` recipes for red/green loops as needed. For a hard reload or Markdown backlink test use the daemon URL rather than a development proxy.

### Acceptance walkthrough

- [ ] **Upgrade:** compare document identities, events, saved offsets/zoom, mark text, colors, coordinates and bookmarks before and after migration. Restart twice. Reject invalid mapping updates atomically. On migration failure preserve the original database; do not reset it or run an incompatible older binary against it.
- [ ] **Catalog B/B1:** filter, switch list/grid, select a book, inspect its timeline, load more and return from reading. Check history navigation. Exercise live add, move, replace, delete and restore in the fixture, SSE reconnect, missing covers, indexing, empty results and rescan failures.
- [ ] **Reader B2–B5:** use page input, keyboard, Contents and internal links. Check panel combinations, two zoom levels, resize, dark mode, restore on restart, rotated highlights, note editing, bookmark jumps, failed saves and page-end activity. Verify HTTP `206` and `416` and bounded nearby canvases on a large file.
- [ ] **Chapter workflow B9–B11:** save a folder link, check inferred ranges and manual corrections, unlink and relink. Compare a selected mark to a different visible chapter. Exercise an existing file, cancelled creation, confirmed creation and an unavailable URI handler. Confirm no files are created merely by configuring or reading.
- [ ] **Round trip B8/B10:** copy with and without note text, try a refused clipboard permission, paste manually, follow the link, close without saving and try both return choices. Confirm edition identity after moving and replacing the PDF. Compare the saved row before and after a temporary visit.
- [ ] **Accessibility and layout:** inspect 1440×900 against design, plus 375px, 768px and a wide desktop. Check keyboard-only navigation, visible focus, Escape, touch targets, long labels and both color schemes. Keep document zoom/panning distinct from accidental application overflow.
- [ ] **Local-only guarantee:** verify reading still works without Obsidian, without a network connection and with the vault link removed. Check that no font, cover, PDF or reading data goes to a remote host. Only the explicitly requested Obsidian action should leave the browser.

### Handoff

For each phase record what passed, what failed, the revision and fixture, and what was not observed. Include measured scan duration, PDF and unique-document counts, DB size and thumbnail throughput when validating indexing against the baseline in the root decision log. Report measurements as observations, not fixed acceptance constants. Record the browser widths and zoom levels reviewed. Separate URI generation, browser handoff and actual Obsidian file results. Update the run instructions and known limitations before marking P8 complete.
