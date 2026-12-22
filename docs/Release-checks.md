# Release checks

[Implementation plan](Implementation-plan.md) · [Project home](Home.md)

## Grid default and last-index timestamp verification (2026-12-22)

- **Scope:** fixture backend with 3 PDFs and Chromium at 1440×900; no external network calls.
- **Grid default:** `/` rendered the Grid toggle active with 3 cards and 0 list rows, with no `view`
  query parameter; choosing List produced `/?view=list` with 3 rows and survived reload; choosing
  Grid again returned `/` with 3 cards. Updated query tests cover `DEFAULT_LIBRARY_QUERY`, default
  grid omission, explicit list encoding, and default stripping.
- **Last indexed:** `/api/health` returned `last_indexed_ms`; the rail footer rendered
  `Last indexed` / `Dec 22, 2026, 01:25 PM` with a matching `<time datetime>`. After waiting 1.1
  seconds and clicking Rescan, `last_indexed_ms` advanced from `1797967521536` to `1797967533195`
  and the rendered `<time datetime>` updated to `2026-12-22T19:25:33.195Z` while the button returned
  from `Rescanning…` to `Rescan`.
- **Backend persistence:** schema v6 migration adds `app_meta`; tests cover timestamp persistence
  across reopen, null health before first reconcile, and `run_reconcile` setting the health value.
  Existing migration-version tests updated for v6.
- **Tests:** backend 71 tests (37 library units, 7 AI integration, 14 API, 9 index, 4 text-index),
  frontend 142 Vitest tests, desktop 8 tests; backend fmt/Clippy, frontend typecheck and production
  build, desktop compile pass.

## Reader AI relevance filtering verification (2026-12-22)

- **Scope:** investigated the latest reader conversation whose stored sources included unrelated cookbook and other cookbooks despite focus on the active calculus exercises; no live paid
  OpenRouter completion.
- **Root cause:** query `are you able to see this screenshot?` produced token `able`; substring
  scoring matched `able` inside `Table of Contents` in cookbook outlines (score 2), and zero-score
  entries were padded into the 10-source limit. The focused book remained `[1]`, but unrelated
  cookbooks occupied `[2]`–`[10]`.
- **Fix verification:** tokenizer now drops the screenshot/conversational filler so the query has
  no search tokens; scoring uses whole-word matching with simple plural handling; zero-score
  entries are omitted while focus remains first. New unit tests cover tokenizer filler,
  word-boundary/plural matching, the exact screenshot question excluding a cached
  `Table of Contents` cookbook, and library context omitting zero-score documents.
- **Tests:** backend 69 tests (36 library units, 7 AI integration, 13 API, 9 index, 4 text-index),
  frontend 142 Vitest tests, desktop 8 tests; backend fmt/Clippy, frontend typecheck and production
  build, desktop compile pass.
- **Not observed:** a live paid DeepSeek completion after the retrieval change.

## AI chat latency, logging, and reader-panel dark theme verification (2026-12-22)

- **Scope:** diagnose the unanswered real screenshot chat from local JSONL/cache timestamps;
  verify cached-outline context behavior, dark-theme reader AI attachment rendering, and CLI
  logging against a fixture backend and local mock OpenRouter SSE server. Local data and any running app were not modified.
- **Root cause evidence:** the real conversation JSONL had the user message at 13:02:22 and the
  assistant request created at 13:03:13 (51 seconds later), with the reply saved as `stopped` at
  13:03:20; outline cache files in `~/.cache/book-reader/outlines` had 13:03 mtimes. The slow step was
  lazy `pdftohtml` extraction for every document missing an outline during context construction.
- **Fix verification:** regression test `library_context_never_extracts_outlines_for_non_focused_docs`
  passed; non-focused documents only read cached outlines, the focused book extracts at most one
  outline, and the background text indexer caches outlines. Fixture `context_ms` was 10 ms (first
  screenshot chat) and 17 ms (second chat); reading the existing outline cache files via
  shell took 175 ms.
- **Tests:** backend 66 tests (33 library units, 7 AI integration, 13 API, 9 index, 4 text-index),
  frontend 142 Vitest tests, desktop 8 tests; backend fmt/Clippy, frontend typecheck and production
  build, desktop compile pass. Added an AI integration test asserting an empty OpenRouter stream
  produces an error event and persisted assistant error instead of silent success.
- **Dark theme:** Chromium with `prefers-color-scheme: dark`, 1440×900, captured a 420×220 reader
  screenshot. Computed colors: pending card background `rgb(38, 50, 65)` with ink
  `rgb(238, 243, 248)` and muted path `rgb(170, 184, 200)`; textarea `rgb(21, 28, 37)` with ink;
  model select `rgb(38, 50, 65)` with ink. The attached screenshot and typed question were readable;
  sending produced the mock answer `I can see the screenshot clearly.` and cleared the pending card.
- **Logging/error UI:** startup log emitted paths, port, `openrouter_configured=true`, base URL and
  default model without the key. Successful mock request logged request summary, `context_ms=10`,
  OpenRouter starting/connected/first-token and completion with usage in 164 ms. With the mock
  stopped, the panel displayed `Could not reach OpenRouter...` with Retry, and the daemon logged
  `WARN ... OpenRouter request failed ... error=Request(...)` and `WARN ... AI chat finished with
  error` in 19 ms.
- **Not observed:** a live paid DeepSeek completion (key unset in this shell); a new full-library
  chat request against the user's running instance.

## Default model and screenshot browser verification (2026-12-22)

- **Scope:** default model API/UI and saved screenshot browser against a local fixture backend;
  no live paid OpenRouter completion.
- **Tests:** backend 64 tests (32 library units, 6 AI integration, 13 API, 9 index, 4 text-index),
  frontend 142 Vitest tests, desktop 8 tests; backend fmt/Clippy, frontend typecheck and build pass.
- **Default model:** OpenRouter public catalog check found `deepseek/deepseek-v4.1-flash-1214`
  (`DeepSeek: DeepSeek V4.1 Flash 1214`, `text+image->text`, image input); `/api/ai/status`
  returned `default_model` and first model as that id with 4 vision models. Chromium confirmed
  `/ask` model button label `DeepSeek V4.1 Flash 1214` and reader Ask AI select value
  `deepseek/deepseek-v4.1-flash-1214` with four options.
- **Screenshot browser:** seeded two PNGs via `POST /api/screenshots`; `GET /api/screenshots`
  returned directory and newest-first listing; `/screenshots` rendered 2 cards (page-20 before
  page-10), both thumbnails loaded at 640×360, active sidebar item, count/directory lede; mobile
  375px had no horizontal overflow (single 347px card).
- **Not observed:** live paid completion with DeepSeek; deleting screenshots from the browser page
  (not requested).

## Shelf sidebar and screenshot capture verification (2026-12-22)

- **Scope:** live Reading now sidebar count/star against a local fixture backend, and reader drag
  screenshot capture saved to a local folder + attached through the reader Ask AI panel using a
  local mock OpenRouter SSE server; live paid OpenRouter not run.
- **Tests:** backend 63 tests (31 library units, 6 AI integration, 13 API, 9 index, 4 text-index),
  frontend 142 Vitest tests (including 5 screenshot crop geometry tests and reader focus helpers),
  desktop 8 tests; backend fmt/Clippy, frontend typecheck and production build pass.
- **Chrome fixture:** fixture backend at port 7806 with `BOOK_READER_SCREENSHOTS_DIR` under
  `backend/test-tmp/c2/screenshots`; Sra *Optimization for Machine Learning* page 49 rendered.
- **Shelf:** sidebar Reading now showed count `0` and outline star (`fill="none"`); clicking a book
  star changed it live via SSE to count `1` with filled star (`fill="currentColor"`); clicking again
  returned to count `0` outline star. `/api/health` `counts.shelf` and PUT/DELETE `shelf_count`
  are covered by the API test.
- **Capture/share:** clicked Screenshot, dragged viewport pointer area, confirmed capture layer
  closed and Ask AI opened with one pending thumbnail, filename
  `sra-nowozin-wright-optimization-for-machine-learning-2011-p049-*.png`, saved path shown, and a
  valid 525×238 RGBA PNG (25,186 bytes) on disk. Sent `What is in this screenshot?`; mock OpenRouter
  captured user content `text` + `image_url` (data URL), panel rendered the image and cited KaTeX
  answer; reader reload restored the conversation attachment from
  `/api/ai/conversations/.../attachments/...` (image loaded at 525×238); Esc cancelled capture
  mode. API tests cover PNG save, local file contents, served URL, invalid media/page/doc errors.
- **Not observed:** capture at phone width, cross-page marquee in browser (covered by pure geometry
  tests), annotation overlay inclusion (explicitly excluded), live paid OpenRouter.

## M6 Phase C reader-side Ask AI verification (2026-12-22)

- **Scope:** right-side reader AI panel against a local mock OpenRouter SSE server; live OpenRouter
  and panel screenshot attachments are out of scope/not exercised.
- **Tests:** backend 60 tests (29 library units, 6 AI integration, 12 API, 9 index, 4 text-index),
  frontend 137 Vitest tests, desktop 8 tests; backend fmt/Clippy, frontend typecheck and build pass.
- **Backend:** reader focus prioritizes focused book/page as source [1]; selected passage overrides
  page excerpt; no-selection request extracts the current page on demand and includes the current
  reading context in the prompt; validation rejects page without doc_id, unknown doc (404),
  out-of-range page and >12,000-char selection.
- **Chromium:** opened panel on Sra *Optimization for Machine Learning* at page 49; verified
  `Page 49` context and model select; sent `Summarize this page` (mock captured page 49 focus and
  page-text excerpt; answer rendered KaTeX and source link `/read/1?page=49`); selected PDF passage
  before opening and while open (`Selected passage · page 49`, quote preview); sent `Explain this
  passage` and mock captured selected text as focus excerpt; **Use page 49** cleared selection and
  palette; close/reopen and full reader reload restored the 4-message thread from local storage;
  New chat cleared messages/storage; 375px overlay measured 359px wide with no horizontal overflow.
- **Not observed:** live paid OpenRouter completion; screenshot attachments in the reader panel;
  multiple tabs racing the same reader conversation storage.

## M6 Phase B full-text retrieval verification (2026-12-22)

- **Scope:** local `pdftotext` extraction, schema v5 FTS5 storage/retrieval, Ask source excerpts and
  index-progress UI against a local mock OpenRouter SSE server; no live OpenRouter call.
- **Tests:** backend 57 tests (28 library units, 5 AI integration, 12 API, 9 index, 3 text-index),
  frontend 134 Vitest tests, desktop 8 tests; backend fmt/Clippy, frontend typecheck and production
  build pass.
- **Extraction/index:** 25-book/121MB temp fixture completed 25/25 indexed, 0 failed in ~3.0s from
  service-ready on a fresh data dir (first status already had total 25/indexed 10; completion at
  ~3002ms); SQLite database was 26.6MB plus 8.2MB WAL. Invalid-PDF test records `failed` with a
  `pdftotext` error and does not stay pending. Stale-hash replacement and missing-document exclusion
  are covered in `backend/tests/text_index.rs`.
- **Retrieval:** query `Which book covers stochastic gradient descent for optimization?` returned
  `Sra, Nowozin, Wright - Optimization for Machine Learning (2011)` with chapter `4.7 Online Gradient
  Descent implies SGD`, page 49 excerpt (not its dense page-5 TOC), and source link opened reader at
  page 49. Captured system prompt included catalog + `Matched page: 49` + `Excerpt:` and the
  instruction treating PDF excerpts as quoted data; JSONL/detail persisted source excerpt.
- **UI:** Chromium observed live index progress note `Indexing PDF text: 6 of 25 books ready.` →
  `12 of 25` → `18 of 25` → note removed at 25/25; source panel header switched to “Matches combine
  PDF excerpts with catalog metadata and chapter outlines.”; excerpt rendered in source card; 375px
  layout had no horizontal overflow and kept inline source links.
- **Not observed:** live paid OpenRouter completion; OCR/image-only PDFs; semantic/embedding
  retrieval; failed-extraction retry on rescan (retries on restart unless explicitly enqueued).

## M7 Reading shelf and tight page verification (2026-12-22)

- **Backend:** schema v4 fresh/migration tests, shelf toggle/filter/detail API tests, 404 behavior
  and idempotent membership; full backend suite plus fmt/Clippy checked.
- **Frontend logic:** query filter round-trip for `shelf`; page spacing geometry and preference
  parsing (default tight on, explicit off respected); TypeScript/build checked.
- **Chromium fixture:** pinned/unpinned from list row, grid card, details drawer and reader toolbar;
  Reading now nav filtered to starred books, ordered by Recently read, showed saved page/progress and
  resumed the saved position. Verified empty-shelf and Browse all books states.
- **Continuous tight pages:** measured 2px page gap and continuous scroll on Mathematics for Machine
  Learning (47 pages, scroll height 86,246px vs 845px viewport); toggling roomy mode gave 20px gap
  and `24px 28px 64px` padding while page 3 stayed at the same viewport top; toggling back restored
  tight spacing; reload preserved tight preference and page 3. Verified 375px phone width with no
  horizontal overflow.
- **Not observed:** manual shelf ordering (intentionally sort-driven), missing-file restore while
  pinned, and multiple browser windows racing shelf toggles.

## P8 Release gate

These checks were completed for P8 on 2026-12-21 on the working tree following `11c774d`; see the verification record below. Run the relevant subset after each phase. Before release, repeat the integrated workflow from a fresh database and an upgraded pre-redesign database. Use a disposable database seeded with reading history and markers, not a copy of somebody's private library.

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

- [x] **Upgrade:** compare document identities, events, saved offsets/zoom, mark text, colors, coordinates and bookmarks before and after migration. Restart twice. Reject invalid mapping updates atomically. On migration failure preserve the original database; do not reset it or run an incompatible older binary against it.
- [x] **Catalog B/B1:** filter, switch list/grid, select a book, inspect its timeline, load more and return from reading. Check history navigation. Exercise live add, move, replace, delete and restore in the fixture, SSE reconnect, missing covers, indexing, empty results and rescan failures.
- [x] **Reader B2–B5:** use page input, keyboard, Contents and internal links. Check panel combinations, two zoom levels, resize, dark mode, restore on restart, rotated highlights, note editing, bookmark jumps, failed saves and page-end activity. Verify HTTP `206` and `416` and bounded nearby canvases on a large file.
- [x] **Chapter workflow B9–B11:** save a folder link, check inferred ranges and manual corrections, unlink and relink. Compare a selected mark to a different visible chapter. Exercise an existing file, cancelled creation, confirmed creation and an unavailable URI handler. Confirm no files are created merely by configuring or reading.
- [x] **Round trip B8/B10:** copy with and without note text, try a refused clipboard permission, paste manually, follow the link, close without saving and try both return choices. Confirm edition identity after moving and replacing the PDF. Compare the saved row before and after a temporary visit.
- [x] **Accessibility and layout:** inspect 1440×900 against design, plus 375px, 768px and a wide desktop. Check keyboard-only navigation, visible focus, Escape, touch targets, long labels and both color schemes. Keep document zoom/panning distinct from accidental application overflow.
- [x] **Local-only guarantee:** verify reading still works without Obsidian, without a network connection and with the vault link removed. Check that no font, cover, PDF or reading data goes to a remote host. Only the explicitly requested Obsidian action should leave the browser.

### Handoff

For each phase record what passed, what failed, the revision and fixture, and what was not observed. Include measured scan duration, PDF and unique-document counts, DB size and thumbnail throughput when validating indexing against the baseline in the root decision log. Report measurements as observations, not fixed acceptance constants. Record the browser widths and zoom levels reviewed. Separate URI generation, browser handoff and actual Obsidian file results. Update the run instructions and known limitations before marking P8 complete.

## P8 verification record (2026-12-21)

Revision: P8 working tree following `11c774d`; run instructions and limitations are in [README](../README.md).

- **Commands:** `just --list`, `just test` (backend 39 tests across library/API/index integration, frontend 119 Vitest tests), `just check-backend` (fmt + Clippy), `just check-frontend` (TypeScript), `just build`, and `just backend-run` with fixture environment variables all passed.
- **Fresh fixture:** 76 PDF files, 75 unique documents after one byte-identical duplicate; included text with nested outline and internal link, no outline, rotated/mixed page sizes, no selectable text, long/non-ASCII filename, equal timestamps, broken PDF without a cover, 65 small PDFs for paging, and an existing 53 MB PDF copied read-only. No writes touched the configured books folder.
- **Measured fresh observations:** first startup reconcile `added=75 hashed=76 elapsed_ms=185`; 74 valid covers produced (1 broken PDF left without a cover), cover-file mtimes spanning 452 ms (~164/s observed); immediately after first index the database was 90 KB main + 2.64 MB WAL + 32 KB SHM. These are fixture observations, not fixed targets.
- **Catalog:** list/grid switch preserved search/sort/filter; remaining rows loaded via Load more (button removed; 75 indexed PDFs available); selected inspector and timeline; Escape closed inspector; returning from reader restored `/?q=text-book`; Back/Forward restored search and `view=grid`; live add/move/replace/delete/restore updated catalog and missing labels/ids; SSE reconnect after daemon restart delivered a new file; broken PDF used the `cover-fallback`; empty search showed `No matching books`; rescan failure with unreadable fixture root surfaced `reconcile failed: Permission denied (os error 13)` and recovery cleared it.
- **Reader:** internal link page 1→3 and keyboard shortcuts (Home/End/Arrow/page keys); Contents nested outline and Escape at narrow width; Notes and Chapter panel combinations; zoom Fit page 100%, Fit width 226%, persisted 132%, rotated highlights kept stable fractions (left `0.42857`, top `0.20000`, width `0.05714`, height `0.3000`) at 100% and 226%; note edit failure kept the draft and succeeded on retry; bookmark saved and jumped from page 12 to page 1; page-end scroll saved offset 1 and logged `finished`; restart restored page 5 and zoom 132%; HTML `206` returned `bytes 0-99/53151401`, `416` returned `bytes */53151401`; large 1598-page PDF mounted 2 canvases at pages 1 and 800. The page-input Enter commit bug found during this check was fixed and re-verified.
- **Chapter workflow:** saved `P8 Disposable Vault` / `Books/P8 Text Book`; inferred 1–4/5–8/9–12, edited to 1–3 plus manual 4–4 `04 - Interlude.md`; selected page-1 mark kept chapter 1 while page 9 was visible; existing file remained byte-unchanged; cancel kept the handoff closed; confirmed creation produced `obsidian://new?...`; unlink removed the mapping and relink restored inference; configuring/reading created no files. URI generation and filesystem results were checked separately from browser handoff.
- **Round trip:** copied Markdown with and without the attached note, exercised refused clipboard permission (read-only selected fallback textarea) and retry, wrote the copied Markdown to a disposable note, followed its link after saving page 9, closed the temporary tab with saved row unchanged, verified Return restored page 9/132% without a write, and Continue persisted page 4 once and resumed normal saving. Moving the PDF kept hash identity and saved marks; replacing the moved path with a distinct edition made the old citation show `PDF missing for this edition` while the new hash opened the new 5-page edition from page 2.
- **Upgrade:** seeded a v1 database with document id 11, five events, state page 3/offset 0.42/zoom 1.15, highlight/note/bookmark rows, and an ignored duplicate row. Migration reached schema version 3; identity fields, events, state, colors/quads/texts/anchors and bookmarks matched before/after; note 22 attached to unique highlight 21 as designed; two restarts kept counts at one document and no new events (`startup reconcile added=0 hashed=0 elapsed_ms=2`); startup reconcile updated `last_seen_ms` and pruned the stale ignored path. Valid mapping update returned 200; overlapping update returned 400 and left the valid mapping unchanged. A future `user_version=4` database made startup exit 1 while preserving version 4, its document row, and no new tables. The upgraded database was also opened in Chromium at page 3/115%, with annotations, saved mapping, and a temporary citation visit leaving the saved row unchanged.
- **Layout/accessibility:** inspected Chromium at 1440×900, 1920×1080, 768×900 and 375×800 in light and dark schemes; no horizontal app overflow at any width; long/non-ASCII search matched and labels stayed inside rows; focus-visible outline was 2px solid; mobile navigation opened and Escape closed it returning focus; coarse-pointer controls measured 44px high; dark chrome changed while PDF pages stayed white; mobile document zoom panned inside `.pdf-scroll` without overflowing the app.
- **Local-only:** all loaded resource origins were the loopback daemon; no external DOM URLs or remote CSS URLs were found; reading, chapter setup, notes and citation worked with no vault link.
- **Fixes made:** reconciliation failures now broadcast an `indexing` error shown in the catalog rail; reader page input Enter now commits the jump; migration tests now cover full v1 reading data plus ignored files and future-schema preservation.
- **Not observed:** actual Obsidian application UI/file creation. Clicking the generated Open/Create links attempted `obsidian://` navigation and Chromium reported `net::ERR_ABORTED` while Stacks stayed open; the disposable existing file remained unchanged and no files were created by Stacks. An OS-level network-down test was not separately simulated; external-origin absence was verified by resource/DOM inspection. No real personal library or vault was used as mutable test data.

## M6 Phase A Ask verification (2026-12-21)

- **Scope:** dedicated `/ask` page against a local mock OpenRouter SSE server; no privacy
  acknowledgement UI by user direction; key configured via `BOOK_READER_OPENROUTER_API_KEY` only.
- **Tests:** backend 48 tests (24 library including 5 AI unit tests, 4 AI integration, 11 API, 9 index) and frontend 129 Vitest tests pass; backend fmt/Clippy, frontend TypeScript and production build pass.
- **Backend:** `cargo test` covers curated vision models, JSONL persistence/list/detail/delete,
  attachment storage/serving, metadata+outline context ranking, SSE parsing, streaming response,
  missing-key/validation failures, error persistence and retry without duplicating the user message.
  Curated IDs `anthropic/claude-sonnet-4.5`, `google/gemini-3.5-flash` and `openai/gpt-4.1` were
  checked against OpenRouter's public `/api/v1/models` response; all accept image input.
- **Browser:** Chromium against a 3-book fixture with PDF outlines exercised: Gemini model picker,
  screenshot upload preview, initial prompt typed in composer, streamed Markdown and KaTeX
  (`katex` node present), clickable `[1]/[2]` citations, source margin chapter links, source link
  open PDF at page 3 then history back to `/ask/<id>`, JSONL reload with accepted attachment from
  `/api/ai/conversations/<id>/attachments/...`, missing-key setup state and read-only saved chat,
  forced 401 error state + Retry recovery, Stop preserving partial reply, Copy answer, delete menu
  cancel/confirm and attachment cleanup, Enter-to-send, 1440×900/768×900/375×844 layouts with no
  document overflow and inline mobile sources. Mock request captured system catalog/outline context
  and a `data:image/png;base64,...` image part; JSONL contained conversation/user/assistant lines and
  no API key.
- **Not observed:** live paid completion using a configured OpenRouter key; Phase A does not index
  PDF body text or OCR, so answers are limited to catalog/outline metadata. Source link deep-link
  page query is normalized to `/read/:id` after loading.

## M5 native shell verification (2026-12-21)

- **Environment:** Linux x86_64, WebKitGTK 2.52.6 (`webkit2gtk-4.1`), GTK 3, libsoup 3; Tauri 2.13.1 / Tauri build 2.8.1 built from the local Cargo cache. No Electron fallback was needed.
- **Shell:** `desktop/src/lib.rs` resolves `BOOK_READER_URL` (full route allowed, http/https only) or `BOOK_READER_PORT` (default `http://127.0.0.1:7766/`); eight unit tests cover URL resolution, host/port target derivation and TCP reachability. `just desktop-test`, `just check-desktop` (fmt + Clippy all targets), and `just desktop-build` (release binary) pass. The release binary launched under the active display with the fixture URL and stayed running with empty stderr; an invalid `obsidian://` URL exited 2 with `BOOK_READER_URL must use http or https`.
- **Launcher:** after a direct `just desktop-run` attempt produced WebKit's `Could not connect to 127.0.0.1: Connection refused`, `desktop/run.sh` was added: it reuses a healthy daemon or starts the release backend for loopback URLs and stops it on exit. Verified on a fresh fixture port 7795 with no daemon initially: `just desktop-run` started the backend, opened the window, and left the port closed after termination. The release binary preflight against port 7798 exited 1 with `could not connect to the backend` and the startup hint instead of opening WebKit.
- **PDF.js under WebKitGTK:** `just desktop-smoke` against a 3-page fixture text PDF on loopback port 7795 reported `ok: true`. UA was `Mozilla/5.0 (X11; Ubuntu; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/60.5 Safari/605.1.15`; the page title was `m5-book`, 3 pages were mounted, 2 text-layer spans were present, and the module worker resource `http://127.0.0.1:7795/assets/pdf.worker.min-iDqQPrd3.mjs` loaded. The canvas was non-blank (200%: two rendered canvases at 1224×1584 with 10254/10364 non-white pixels; zoom-in to 230%: rendered canvas 1407×1821 with 13557 non-white pixels; a later run observed 230%→264% and 1618×2094 with 17390 non-white pixels). Zooming redrew the canvas and the smoke exited 0.
- **Packaging / unobserved:** the shell is a Linux Tauri window, not an installer or bundled app; `frontendDist` is a placeholder because the daemon serves the SPA. The optional `desktop/systemd/stacks-backend.service` template was not installed or enabled. Obsidian handoff from inside WebKitGTK and macOS/Windows desktop builds were not separately observed.
