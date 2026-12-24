# Decisions

Deviations and choices not locked by `PLAN.md`. Append newest entries at the top.

## Security testing hardening (2026-12-24)

- **Image validation and content sniffing.** `decode_image` now rejects base64 payloads whose encoded
  length exceeds the 10 MB decoded limit before allocating, and verifies the decoded magic bytes
  (PNG, JPEG, GIF, WebP) match the declared media type. This prevents arbitrary files from being
  stored as `image/png` screenshots/attachments or returned with an image content type. The AI
  attachment and screenshot endpoints reject invalid base64, empty, oversized, and mislabeled data.
- **katex override.** Nested `katex@0.16.x` copies pulled in by `rehype-katex` and
  `micromark-extension-math` carried a low-severity prototype-pollution advisory; `frontend/package.json`
  now overrides `katex` to `^0.19.1` so `npm audit` reports zero vulnerabilities and all math
  rendering uses the single top-level version.
- **Security tests.** Added unit/API tests for image signature and size checks, malformed screenshot
  uploads, attachment filename traversal variants, API-key absence from error responses,
  conversation detail, and persisted JSONL, plus frontend tests asserting `ChatMarkdown` escapes raw
  HTML, strips `javascript:`/`vbscript:`/`data:text/html` URLs, sets `rel="noreferrer noopener"` on
  external links, and still renders KaTeX math under the override. Existing CI `audit` job
  (`cargo-deny` for backend/desktop, `npm audit --audit-level=high`) and `just audit` remain the
  dependency-vulnerability gate.

## Bad PDF title metadata fallback (2026-12-24)

- **Title normalization.** Backend `display_title` and frontend `displayTitle` reject embedded
  metadata that is an untitled placeholder, a filename with a document extension, or an ISBN
  (10/13 digits with optional hyphens/spaces), falling back to the PDF filename stem. This keeps
  title sorting, activity labels, Ask sources and reader headings readable when a PDF carries
  publisher/ISBN-derived metadata.

## Code quality and dependency auditing (2026-12-23)

- **Frontend linting and TS strictness.** Added `@biomejs/biome` (`frontend/biome.json`, `npm run lint`
  wired into `just check-frontend` and CI) and enabled `noUnusedLocals` and `noUnusedParameters` in
  `frontend/tsconfig.json`, removing unused symbols and non-null assertions flagged during rollout.
- **Rust lints and dependency auditing.** Added `[lints.rust]` (`unsafe_code = "forbid"`) and targeted
  `[lints.clippy]` rules to `backend/Cargo.toml` and `desktop/Cargo.toml`, added root `deny.toml`
  for `cargo-deny` (RustSec advisories, license allowlist, bans, sources), added `just audit`,
  upgraded `rusqlite` to `0.44` (resolving `RUSTSEC-2026-0459`), `pdfjs-dist` to `6.5.438`
  (resolving `GHSA-hq66-cqwq-w95j`), and `vitest` to `5.1.2` (resolving `@vitest/mocker` /
  `tinypool` advisories), and added `.github/dependabot.yml` plus a weekly scheduled `audit` job in
  `.github/workflows/ci.yml`.

## Public-release test coverage and CI (2026-12-23)

- **CI workflow.** Added `.github/workflows/ci.yml` running backend (`cargo fmt`, `clippy -D warnings`,
  `cargo test` with `poppler-utils`), frontend (`npm ci`, `tsc --noEmit`, `vitest`, `vite build`),
  desktop (`shellcheck`, `bash -n`, `cargo fmt`, `clippy`, `cargo test`, isolated script tests),
  and browser E2E smoke on push/PR.
- **Expanded backend, frontend, script, and E2E coverage.** Added HTTP path-traversal/boundary tests,
  untested route tests (`/library`, `/dirs`, `/docs/{id}/events`, `/events/stream`, `/rescan`,
  `/docs/{id}/thumb`), `ThumbManager` worker/retry tests, schema v3/v4/v5 → v6 migration tests,
  `text_index` stale-hash/missing-state guard tests, `watch` event-filter tests, `config` helper
  tests, frontend `router`/`streamChat`/`api` unit tests, isolated `desktop/tests/scripts.sh`, and
  a headless Chromium E2E smoke suite (`just e2e-test` using `playwright-core` against an isolated
  temp fixture daemon and mock OpenRouter server). Added `just check` and switched `frontend-install`
  to only run `npm ci` when `node_modules` is absent.

## MIT license, public README and MathMate comparison (2026-12-23)

- **License.** Project is MIT-licensed (`LICENSE`, Cargo/package metadata). Bundled fonts keep
  their OFL notices; dependencies keep their own licenses.
- **README.** Rewritten as a public-facing overview: pitch, features, requirements, quick start,
  configuration, desktop install/env file, Ask setup, data/privacy, limitations, development docs
  and license. Corrected screenshot storage wording, removed the stale "daemon must already be
  running" desktop-run claim, and updated schema documentation to v6 (`app_meta`).
- **MathMate distinction.** Added `docs/Stacks-and-MathMate.md` and linked it from the README:
  MathMate is an AI-first Socratic math tutor with pedagogy as its primary design constraint;
  Stacks is a reading/organization-first PDF app with AI as an optional secondary assistant and no
  pedagogical guardrails or claims.
- **Default books folder.** Changed the default from the previous personal sync path to
  `~/Books` in config, docs, and the systemd template. `BOOK_READER_BOOKS_DIR` remains the
  override. Existing installations that used the old default should set
  `BOOK_READER_BOOKS_DIR` explicitly.

## Maximized desktop window and scrollable subject rail (2026-12-23)

- **Window.** `stacks-desktop` builds the main window with `.maximized(true)` so the sidebar
  launch fills the available work area; unmaximizing returns to the 1440×900 base size with the
  existing 760×520 minimum.
- **Subject rail.** `.rail-subjects` now takes `flex: 1; min-height: 0; overflow-y: auto`, so the
  subject tree scrolls inside the rail above the pinned **Last indexed**/Rescan footer instead of
  overflowing behind it and overlapping the timestamp. Ask conversations reuse the same scroll
  region.

## Desktop launcher env file (2026-12-23)

- **Launcher environment.** `desktop/run.sh` sources `${STACKS_ENV_FILE:-${XDG_CONFIG_HOME:-$HOME/.config}/stacks/env}`
  with `set -a` when present, before resolving URLs or spawning the daemon, so the GNOME
  launcher path can supply `BOOK_READER_OPENROUTER_API_KEY` (and other `BOOK_READER_*` settings)
  without editing the desktop entry. Secrets stay out of the repo, desktop file and logs. An
  already-running daemon is still reused; close and reopen the app (or stop that daemon) to pick
  up env changes.

## Screenshots live under the user data folder (2026-12-23)

- **Screenshots default.** `Config` now defaults `screenshots_dir` to `<data_dir>/screenshots`
  (`~/.local/share/book-reader/screenshots`) instead of `./screenshots` relative to the daemon
  working directory. `just backend-run`/`run` and `desktop/run.sh` no longer override or pass
  `BOOK_READER_SCREENSHOTS_DIR`, so repo/dev/installed launches share one folder outside the
  install prefix; the installed launcher previously pointed at `~/.local/share/stacks/screenshots`,
  which did not contain captures saved by repo-launched runs and would be deleted by
  `uninstall-desktop`. Existing repo `screenshots/` PNGs were moved into the data folder.
  `BOOK_READER_SCREENSHOTS_DIR` still overrides.

## Desktop user install and icon (2026-12-23)

- **User install.** `just install-desktop` runs `desktop/install.sh`, which copies `book-reader`,
  `stacks-desktop`, `desktop/run.sh` and `frontend/dist` into `${XDG_DATA_HOME:-~/.local/share}/stacks`,
  installs `stacks.svg` plus 16–512px PNGs into `~/.local/share/icons/hicolor` as
  `local.stacks.book-reader`, and writes `~/.local/share/applications/local.stacks.book-reader.desktop`
  with `Exec` pointing at the installed `run.sh` and `StartupWMClass=stacks-desktop` for X11 (the
  Wayland app id is the Tauri identifier `local.stacks.book-reader`, matching the desktop id).
  `run.sh` now detects the installed layout from `bin/stacks-desktop` and defaults installed
  screenshots to `~/.local/share/stacks/screenshots`. `just uninstall-desktop` removes only the
  installed binaries, launcher, desktop entry and icons; library data under `~/.local/share/book-reader`
  and cache under `~/.cache/book-reader` are kept. Verified install and uninstall against real user
  dirs and an isolated `XDG_DATA_HOME`, launched via `gtk-launch` (installed daemon started,
  `/api/health` returned ok, installed SPA served), confirmed X11 WM_CLASS
  `stacks-desktop`/`Stacks-desktop`, and `Gtk.IconTheme` resolved 16/48/256px from the installed user
  hicolor directory.
- **Icon.** Replaced the 256px paper-and-sienna open book with Option 05 ("Isometric Folios" from
  design exploration): a full-bleed `#192129` square carrying three stacked isometric volumes in
  white (`#FFFFFF`/`#C7D2DE`), cobalt (`#174ED1`/`#10399E`) and slate (`#52657A`/`#2D3A49`) with a
  gold (`#D8AC2C`) bookmark ribbon. SVG master is `desktop/icons/stacks.svg`; `just desktop-icons`
  renders 16/24/32/48/64/128/256/512 RGBA PNGs via headless Chrome and Pillow into
  `desktop/icons/hicolor` and `desktop/icons/icon.png` (Tauri requires RGBA). No baked corner radius
  so the GNOME dock mask applies once. Inspected 512px and 48px renders; GNOME Shell's own dock
  rendering was not screenshot-verified.

## Grid default and last-index timestamp (2026-12-22)

- **Default view is grid.** `DEFAULT_LIBRARY_QUERY.view` is now `grid`; URLs omit the default grid
  value (`/` renders grid) and encode `view=list` only when list is chosen. Existing search, sort
  and filter links preserve the chosen view. Updated `query.ts` tests cover default grid, explicit
  list serialization and stripping the default view.
- **Last indexed timestamp.** Schema v6 adds an `app_meta` key/value table and `last_indexed_ms`
  methods. A successful `run_reconcile` pass (startup, watcher, periodic or manual Rescan) records
  the completion time; failures leave the previous value intact. `/api/health` exposes
  `last_indexed_ms` (null before the first successful scan). The catalog sidebar footer shows a
  `Last indexed` timestamp above the Rescan button using a semantic `<time>` element, updated by
  the existing health refresh/SSE path. Verified against a 3-PDF fixture: grid was default at `/`,
  explicit list persisted across reload, and Rescan advanced both the API timestamp and the
  rendered `<time datetime>` value.

## Reader AI retrieval relevance (2026-12-22)

- **Unrelated sources.** For the screenshot question `are you able to see this screenshot?`,
  `tokenize_query` kept `able`, and `score_text` used substring matching, so `able` matched the
  chapter `Table of Contents` in unrelated outlines (weight 2 each). Because context collection also
  padded results to the limit with zero-score entries, unrelated books entered the reader context
  even though the focused book was `[1]`.
- **Fix.** Expanded conversational/image filler stopwords (`are`, `you`, `able`, `see`,
  `screenshot`, `page`, `explain`, etc.), changed metadata, outline, passage-quality and excerpt
  matching from substring checks to whole-word matching with simple plural handling, and omitted
  zero-score catalog entries while always keeping the focused reader candidate first. The
  screenshot question now produces no search tokens and yields only the focused reading context.
  Added unit regressions for tokenizer filler, word-boundary/plural matching, focused screenshot
  context excluding a cached `Table of Contents` outline, and library context omitting
  zero-score documents.

## AI chat latency, diagnostics, and reader-panel dark theme (2026-12-22)

- **Unanswered screenshot chat root cause.** `build_library_context` ran `pdftohtml` lazily for every
  document whose outline cache was missing on every chat request. A local conversation JSONL showed
  the user message at 13:02:22 and the assistant request starting at 13:03:13 (51 seconds later),
  with outline cache files written for the whole library at 13:03. The assistant reply was saved with
  status `stopped` after the client disconnected. Non-focused documents now read only cached outlines;
  only the focused reader book extracts a single outline on demand, and the background text indexer
  caches outlines after successful page extraction. A regression test asserts context building never
  writes an outline cache for non-focused documents.
- **Empty and truncated streams.** An OpenRouter stream that ends with no text now becomes an SSE
  error and a persisted assistant error (`OpenRouter returned an empty response...`) instead of a
  silent `complete` with blank output. Both `/ask` and the reader panel detect a stream that ends
  without a `done` or `error` event and mark the assistant message as an error. OpenRouter failures
  now surface the request error in the chat UI.
- **CLI diagnostics.** The daemon logs structured `tracing` records to stderr: startup
  configuration (paths, port, configured flag, base URL, default model, never the API key), AI
  request summaries (model, conversation id, character/image counts, doc/page/selection counts,
  never prompt text or image data), `context_ms`, OpenRouter request/connected/first-token/error
  timings, completion/stopped/empty/error outcomes, and assistant message save failures.
- **Dark theme reader panel.** The pending screenshot card, composer textarea and model select used
  the `--paper` white token for backgrounds while text used dark-theme `--ink`, making attachment
  captions and typed messages nearly invisible. They now use theme surface tokens; the composer
  error banner has a bordered danger-tinted surface. Verified in Chromium with
  `prefers-color-scheme: dark`, including a real screenshot capture and chat response.

## Next iteration: Catalog and chapter notes

The [phased implementation plan](docs/Implementation-plan.md) follows the original M1–M4 handoff.
Design option B is the target for the redesign. B9–B11 replace the single-note setup in B6–B7;
B8 remains the citation return behavior. These are design targets, not shipped features.
Open `docs/` as the project Obsidian vault. It is not the user's reading vault or an app default.

## Future proposal: one Obsidian folder per book (not implemented)

- **Ownership.** Keep reading state, highlight text and PDF coordinates, bookmarks, and short notes in
  Stacks. Keep long-form Markdown in Obsidian. No vault scanning, background sync, plugin, or writes to
  the vault or books root. Reading and annotation must still work without Obsidian.
- **Link a folder, not a single note.** Save the vault name or ID and vault-relative book folder locally
  against the hash-backed document. Preview the destination before saving. Changing or unlinking the
  folder must not move or delete files. A renamed folder or chapter file may require relinking.
- **One Markdown file per chapter.** Preview numbered filenames from the PDF outline, using chapter
  entries rather than subsections. For example, pages 125–170, including section 5.4 on page 142, map
  to `Books/The Algorithm Design Manual/05 - Graph traversal.md`. Resolve the selected mark's page
  first, otherwise the visible page. Show the target and allow an explicit choice before opening.
- **Editable chapter boundaries.** Use one-based PDF page numbers, not printed labels. End a chapter
  immediately before the next chapter starts, or at the last PDF page. Allow manual ranges and filenames
  when the outline is absent, nested by part, ambiguous or wrong. Preserve edits across rescans. Flag
  overlaps, gaps and conflicting filenames rather than guessing. Reject absolute paths, traversal and
  path separators in chapter filenames. Test boundaries, missing outlines and overrides first.
- **Open and create are separate.** Saving the mapping creates nothing. On explicit action, construct an
  encoded [Obsidian URI](https://help.obsidian.md/Extending+Obsidian/Obsidian+URI) for `open` using the
  vault and file. Offer `new` only after confirming the destination, never with overwrite or append.
  Stacks cannot verify that the file exists or that the handoff succeeded. No bulk chapter creation.
- **Copy as Markdown.** Copy a selected blockquote and a linked book title and page number. Include the
  attached short note only when checked. Escape Markdown metacharacters and quote every excerpt line.
  The user opens Obsidian and pastes wherever they want; the copy is a snapshot, not a synchronized mark.
  Offer selectable Markdown if clipboard access fails. Never report that the vault was updated.
- **Return to the source.** Propose a loopback link `/read/by-hash/<blake3>?page=142&x=…&y=…` on the
  configured daemon port. Use a PDF-space point from the first quad, not a screen position or a reusable
  annotation row ID. Resolve the exact edition by hash even after moves; fall back to the cited page if
  the mark is gone. Show a missing-book state rather than opening a replacement at the old path. Backlinks
  require the local daemon and the same port, not just a synced vault.
- **Protect reading progress.** A citation opens a temporary view. Suppress position and zoom saves on
  scroll, page changes, timer, hide and exit until the reader chooses **Continue from here**. **Return to
  page N** restores the saved position. Test both choices, closing without choosing, PDF moves and
  replacements, deleted marks, encoded vault and file names, and separate open/create actions first.

## Implementation notes

- **Default OpenRouter model + screenshot browser (2026-12-22).** Verified
  `deepseek/deepseek-v4.1-flash-1214` in OpenRouter's public model catalog (`name: DeepSeek:
  DeepSeek V4.1 Flash 1214`, `modality: text+image->text`, input modalities `text,image`). Added it
  as the first curated model (provider DeepSeek, supports_images true), keeping Claude Sonnet 4.5,
  Gemini 3.5 Flash and GPT-4.1 as alternates; `default_model()` remains the first curated entry so
  `/ask` and the reader Ask AI panel now default to DeepSeek and the model picker lists four
  vision-capable models. `/api/ai/status` default assertion updated.
- **Screenshots browser.** `screenshots::list_screenshots` scans the configured screenshots folder
  (missing folder = empty list), keeps valid `.png` regular files, reports filename/path/url/bytes/
  mtime and sorts newest first (created_ms desc, filename desc). `GET /api/screenshots` returns
  `{ directory, screenshots }`; `GET /api/screenshots/{name}` already serves validated files. The
  SPA adds `/screenshots` + a sidebar **Screenshots** nav item (`Icon image`), a responsive grid
  with lazy `<img loading="lazy">` thumbnails, filename, size, timestamp, Refresh, empty/loading/
  error states; clicking a thumbnail opens the full PNG via its API URL. Verified in Chromium with
  two seeded 640×360 PNGs: newest page-20 card listed before page-10, both images loaded 640×360,
  active nav item, directory text, and 375px width had no horizontal overflow (347px card).
- **Reading-now sidebar live state + screenshot capture and AI attachment (2026-12-22).**
  `/api/health` counts now include `shelf` (`Db::shelf_count`); shelf PUT/DELETE return
  `shelf_count` and broadcast an SSE `shelf { count }` frame. The app updates health from that frame
  and the sidebar Reading now link renders a filled star whenever the count is non-zero and always
  shows the numeric count (0 included). Browser checked 0/outline → 1/filled → 0/outline without
  reload.
- **Screenshots.** `Config` adds `screenshots_dir` with `BOOK_READER_SCREENSHOTS_DIR` override and
  default `./screenshots` resolved against the daemon working directory; `just backend-run`/`run`
  and `desktop/run.sh` default it to the repository root `screenshots/`, the folder is git-ignored,
  and the systemd unit documents the override. `POST /api/screenshots` validates PNG/media type,
  page/doc invariants, decodes with the existing 10 MB image decoder, sanitizes a title slug,
  includes page/timestamp, avoids filename collisions, writes the PNG, and returns
  `{filename,path,url,doc_id,page,bytes,created_ms}`; `GET /api/screenshots/{name}` serves only
  validated filenames from that folder. The reader toolbar has a **Screenshot** toggle (`s`
  shortcut, `Esc` cancels) that overlays the PDF viewport; pointer drag draws a marquee and crops
  the intersection of visible `.pdf-page canvas.page-canvas` elements using pure geometry in
  `reader/capture.ts` (device-pixel scale up to 2, output capped at 2400 px, white background,
  multi-page gaps composited). Annotation DOM overlays are not captured. After save the PNG is added
  as a pending `PendingScreenshot` and the reader Ask AI panel opens with thumbnail, filename and
  saved path; sending includes the existing `AiImageInput` images payload, clears pending on send
  and restores draft/images if the request fails before meta, and the panel renders optimistic and
  reloaded conversation attachment thumbnails. Verified in Chromium with a mock OpenRouter server:
  drag produced a 525×238 PNG (25,186 bytes) in the fixture screenshots folder; panel preview showed
  the saved path; send captured a user message with `text` + `image_url` parts; answer included
  KaTeX and page-49 source; reader reload restored the attachment URL and 525×238 image; Esc
  cancelled capture mode. No live paid OpenRouter call was run.
- **M6 Phase C: reader-side Ask AI panel (2026-12-22).** The reader toolbar gains an **Ask AI**
  toggle (`a` shortcut) opening a right-side panel that shares the right slot with Notes and becomes
  an overlay on ≤900px screens. The panel stays mounted (hidden when closed) so its thread survives
  toggling; conversation ids are persisted per document in
  `localStorage` (`book-reader.reader-ai.<doc_id>`) and restored through
  `GET /api/ai/conversations/{id}`; **New chat** clears the stored id and thread. Chat requests use
  the existing streaming endpoint with optional `doc_id`, `page` and `selected_text` fields
  (1-based page validation, 12,000-char selection cap, unknown doc 404). `PdfViewer` exposes
  `onSelectionChange` and `clearSelection`; selecting PDF text while the panel is open updates the
  context chip (`Selected passage · page N`) and **Use page N** clears it. A selection made before
  opening the panel is pinned while the visible PDF selection/palette is cleared; opening the panel
  does not clear the selected passage via the PdfViewer outside-pointer handler (`.reader-ai-panel`
  and `.reader-ai-toggle` are ignored). Closing the panel clears pinned context.
- **Focused retrieval.** `build_reader_context` runs the existing FTS/metadata ranking but elevates
  the focused document to source `[1]`, using the current page and its chapter; if selected text is
  present it becomes the focused excerpt, otherwise the page text is extracted on demand with
  `pdftotext -f N -l N -enc UTF-8` and capped to 700 chars. Prompt context adds “currently reading
  [1] … at page N” and `Context: current reader page or selection`, and the system prompt tells the
  model to prioritize that context for this-page/selection questions while retaining broader
  library candidates. The panel renders compact Markdown/KaTeX with unique citation anchors
  (`ChatMarkdown` now accepts `citationPrefix`), source links, copy/stop/retry/new-chat controls,
  model select, and keeps full screenshot attachments on `/ask`. Validation: backend unit +
  integration coverage for focused page extraction, selected-text focus, prompt contract and API
  validation (page without doc, unknown doc, out-of-range page, oversized selection); frontend
  helper tests for reader focus labels/payloads. Chromium fixture verified opening from a closed
  panel with no selection (`Page 49`), page-text request and cited KaTeX answer, selecting PDF text
  before opening and while open, selected-passage request containing the selected text, clearing
  via **Use page 49**, close/reopen and reader reload restoring the saved thread, New chat clearing
  storage, compact source links/citations, and 375px overlay with no horizontal overflow. Live paid
  OpenRouter and screenshot attachments in the panel were not exercised.
- **M6 Phase B: local PDF text extraction and FTS5 retrieval (2026-12-22).** SQLite schema version
  5 adds `doc_text_index` (`doc_id` primary key/FK, `pages`, `chars`, `indexed_ms`, `status`
  `indexed|empty|failed`, `error`) and `doc_pages_fts`, a regular FTS5 table
  `(doc_id UNINDEXED, page UNINDEXED, text)` with tokenizer
  `porter unicode61 remove_diacritics 2`. The v4→v5 migration runs in a transaction; fresh
  databases create both tables directly and older v1–v3 databases chain through v4→v5. The
  `text_index` module runs `pdftotext -enc UTF-8 <pdf> -` in `spawn_blocking`, cleans whitespace
  and splits pages on form feeds preserving one-based PDF page numbers; caps are 2,000 pages,
  50,000 chars per page and 3,000,000 chars per document. `replace_text_index` verifies document
  hash and non-missing state inside the transaction before deleting/replacing FTS rows, so a stale
  worker cannot attach text to a replaced edition; extraction failures mark the document `failed`
  with a truncated error instead of leaving it pending forever. Two background workers enqueue on
  reconcile only when `BOOK_READER_OPENROUTER_API_KEY` is configured, with queued/failed memory
  guards; failed entries retry on restart or a future reconcile with retry hashes, not in a tight
  loop. `GET /api/ai/status` gains `text_index: { total, indexed, failed, pending, running }`.
- **Retrieval contract and Ask source excerpts.** `build_library_context` runs an FTS query made of
  quoted OR-ed query tokens, scans up to 300 BM25-ranked page rows (120 page rows max), groups by
  document and chooses each document's best passage by term coverage minus penalties for dotted TOC
  lines, leading `Contents`/`Table of contents` and `bibliography`, plus a small length term. This
  keeps a math book's prose chapter excerpt ahead of its denser TOC page. Up to 20 text-matched
  documents receive a ranking bonus above metadata-only books; source contract adds optional
  `excerpt: Option<String>` (serde default/skip, JSONL backward compatible). Excerpts are collapsed
  to 700 chars, centered near the earliest query token with word boundaries/ellipses; matched page
  and chapter containing that page are used for source links. Prompt context includes `Matched
  page` and `Excerpt:` lines and explicitly treats PDF excerpts as quoted data never instructions.
  Ask UI renders excerpts under source cards (4-line clamp), changes the source header when
  excerpts are present, and shows a polling index-progress note (`1.5s` while pending/running) in
  empty and source-panel states. No privacy acknowledgement or consent UI added, per user direction.
  Verification on 2026-12-22: 25-book/121MB fixture indexed 25/25, 0 failed in ~3.0s from service
  ready (DB 26.6MB + 8.2MB WAL); Chromium observed `6 of 25` → `12 of 25` → `18 of 25` → completion
  in the live Ask UI; mock OpenRouter capture contained `short PDF text excerpts`, candidate
  `[1] Sra...`, `Matched page: 49`, `Excerpt:` and the quoted-data instruction; source deep link
  opened `/read/2` at page 49; 375px layout had no horizontal overflow. Live paid OpenRouter
  completion and OCR were not run.
- **M7 Reading now shelf and tight continuous pages (2026-12-22).** SQLite schema version 4 adds
  `shelf_items(doc_id PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE, added_ms)` so shelf
  membership follows hash-backed document identity through renames and missing/restored files; the
  v3→v4 migration runs in a transaction and fresh installs create the table directly. `GET
  /api/library?filter=shelf` reuses the catalog query/sort/search pagination; `PUT` and `DELETE
  /api/docs/{id}/shelf` are idempotent (404 for unknown documents) and return `{"shelved": bool}`.
  `DocumentSummary`/`DocumentDetail` expose `shelved`, so every UI surface renders one consistent
  filled/outline star toggle. The sidebar adds **Reading now** linking to the existing catalog view
  with `filter=shelf` and `sort=recent_read` rather than a second book-list convention; star
  controls live on list rows, grid cards, the detail drawer and the reader toolbar. The shelf list is
  optimistic on toggle and reloads on failure; missing files stay listed with their existing badge.
- **Tight continuous PDF pages.** The reader remains one vertically scrolling document; a new
  `Tight pages` toolbar toggle defaults on and persists in `localStorage` (`book-reader.tight-pages`).
  Tight mode uses a 2px page gap, thin page outline, and 4px/12px/24px outer padding (versus the
  roomier 20px gap and 24px/28px/64px padding); fit-width/fit-page insets and all scroll-position
  geometry share the same `pageSpacing` values. Toggling spacing or zoom re-anchors the current page
  and fractional offset through the existing position model. Reader toolbar star controls the same
  shelf flag as the catalog. Verified in Chromium on the Mathematics for Machine Learning fixture:
  default tight mode measured a 2px gap and continuous scroll height 86,246px; toggling normal gave
  20px gap and `24px 28px 64px` padding while keeping page 3 at the same viewport top; reload kept
  tight mode and page 3. Reading now showed starred books ordered by Recently read with page
  progress, and the phone layout had no horizontal overflow.
- **M6 Phase A: Ask prototype (OpenRouter, catalog/outline context).** Added a dedicated `/ask`
  workspace matching the design B12–B17 direction: shared Stacks rail with saved chats, indexed
  thread with a source margin, KaTeX/Markdown rendering, screenshot upload/paste preview, curated
  vision model menu, Copy/Retry/Stop and delete confirmation. Per user direction there are no
  privacy acknowledgement or recurring outbound-sharing prompts in the UI; the key is read by the
  daemon from `BOOK_READER_OPENROUTER_API_KEY` only and never returned to the browser or written to
  conversations. `BOOK_READER_OPENROUTER_BASE_URL` provides a test/local endpoint override.
  Curated vision models were validated against OpenRouter's public model list:
  `anthropic/claude-sonnet-4.5`, `google/gemini-3.5-flash` and `openai/gpt-4.1` (the design labels
  used Gemini 2.5 as a design placeholder). Backend endpoints are `GET /api/ai/status`,
  `GET /api/ai/conversations`, `GET/DELETE /api/ai/conversations/{id}`,
  `GET /api/ai/conversations/{id}/attachments/{file}` and streaming `POST /api/ai/chat`.
  Conversations are append-only JSONL at `data_dir/ai/conversations/<id>.jsonl` with a conversation
  header and message lines; images are stored under `data_dir/ai/attachments/<id>/` and referenced
  by filename. Retry does not duplicate the user message; retried assistant lines remain in JSONL
  while the detail view collapses superseded consecutive assistant replies. Context is built from
  catalog metadata and chapter/outline titles only (outlines extracted lazily via
  `pdftohtml -xml -stdout -i -q -f 1 -l 1` and cached per hash under `cache/outlines`); the prompt
  explicitly forbids claiming PDF body-text knowledge and instructs numbered citations. Source
  links deep-link reader pages through `/read/:id?page=N`, which Reader now consumes and then
  normalizes the URL. Errors map to offline/readable messages (401/402/429/request failure) and
  partial stopped/error replies are persisted with Retry available. Verification: backend unit +
  integration tests (JSONL, attachments, context ranking, streaming, retry, validation, missing
  key), 10 new frontend helper tests, and Chromium against a mock OpenRouter SSE server covering
  outline-ranked sources, Gemini model selection, screenshot upload, streamed KaTeX/citations,
  source links into the reader, JSONL reload, error/retry, Stop, Copy, delete/cancel cleanup,
  missing-key saved-chat reading, and responsive 1440/768/375 layouts with no horizontal overflow.
  Live paid OpenRouter completion was not run; public model IDs/capabilities were checked.
- **M5 desktop launcher follow-up.** Running `just desktop-run` alone previously opened WebKit against
  `127.0.0.1:7766` with nothing listening, showing `Could not connect to 127.0.0.1: Connection refused`.
  `desktop/run.sh` now checks `GET /api/health`; if a loopback URL is unreachable it starts the release
  daemon with the configured fixture/environment variables, waits for health, launches the Tauri
  binary, and stops the daemon it started when the window closes. Existing/systemd daemons are reused.
  Non-loopback URLs must be started manually. `stacks-desktop` itself now preflights a TCP connection
  before creating the WebKit window and exits 1 with an actionable message when the backend is absent.
  Added `backend_host_port`/`backend_reachable` unit tests (desktop now 8 tests); `just desktop-run`
  verified with a fixture on port 7795: it printed the started-backend message, opened the window, and
  left port 7795 closed after termination. The release binary against an unused port exited 1 with
  `could not connect to the backend` and the startup hint. README, AGENTS and the M5 release record
  were updated.
- **M5 native shell (Tauri 2, Linux WebKitGTK).** `desktop/` is a separate Tauri 2 crate (Tauri
  2.13.1, Tauri build 2.8.1) that creates one window programmatically and loads the running daemon
  through `WebviewUrl::External`. `BOOK_READER_URL` takes precedence when set (http/https and a full
  reader route are allowed); otherwise `BOOK_READER_PORT` selects `http://127.0.0.1:<port>/` and
  defaults to 7766. Unit tests cover precedence, blank values, port validation, scheme rejection,
  host/port derivation and TCP reachability; invalid configuration exits with status 2 before
  opening the window. The shell does
  not bundle or spawn the daemon or serve the SPA; `frontendDist` points to a tiny `desktop/web`
  placeholder only because Tauri's codegen requires an asset directory, while all app assets and PDF
  data come from the daemon. Window is titled Stacks, 1440×900 with 760×520 minimum, and uses a flat
  paper/ink/burnt-sienna open-book icon matching the app palette. `just desktop-build` builds the
  release binary, `just desktop-run` opens it, `just desktop-test` runs URL tests, and
  `just desktop-smoke` runs the example harness; `just test` and `just check-desktop` include the
  crate. The optional `desktop/systemd/stacks-backend.service` template runs the daemon separately;
  no unit was installed or enabled during verification. On Linux WebKitGTK 2.52.6 (WebKit UA 60.5)
  the smoke fixture reader loaded 3 pages, fetched `assets/pdf.worker.min-*.mjs`, produced 2 text
  layer spans and non-blank PDF.js canvases (1224×1584 at 200%; one visible canvas 1407×1821 at
  230% and 1618×2094 at 264% on later runs), all with `ok: true`; zooming redrew the canvas. The
  release binary also launched and remained running with no stderr, while an `obsidian://` URL
  exited 2 with a clear error. WebKitGTK succeeded, so the Electron fallback was not needed. Actual
  Obsidian handoff inside the Tauri window and macOS/Windows desktop builds were not observed.
- **P8 upgrade and release verification.** `run_reconcile` failures now include the error string in the
  `indexing` SSE frame (`{active:false,error}`), and `App` copies that into the catalog rail alert until a
  successful rescan clears it; previously async reconcile failures were only logged by the daemon. The reader
  page input now handles Enter explicitly (`jumpToPage`) because Chromium's implicit form submission for a
  number-only form was not triggered reliably; blur still commits as before. Release tests add a full schema-v1
  migration case covering documents, events, reading state, highlight/note/bookmark rows, ignored-file rows and
  parent inference, plus a future `user_version=4` failure case that preserves the original database. Run
  instructions and limitations live in root `README.md`; the P8 verification record and unobserved external
  behavior are in `docs/Release-checks.md`. Measured fresh release fixture: 76 PDF files collapsed to 75 unique
  documents, first startup reconcile `added=75 hashed=76 elapsed_ms=185`, 74 valid covers in a 452 ms mtime span
  (~164/s observed; one intentionally broken PDF had no cover), database 90 KB main + 2.64 MB WAL + 32 KB SHM
  at the first-index observation. The v1 upgrade fixture migrated to schema version 3 and subsequent restarts
  reconciled in 2 ms with 0 hashed; its stale ignored duplicate path was pruned and `last_seen_ms` updated by
  the normal startup scan. Observed browser widths 1440×900, 1920×1080, 768×900 and 375×800; zooms included fit
  page 100%, fit width 226%/116%, persisted 132%, mobile 84%; dark chrome kept white PDF paper. Observed browser
  `obsidian://` handoff attempts aborted (`net::ERR_ABORTED`) without changing the app or disposable files;
  actual Obsidian app launch/file creation was not observed and remains a documented limitation.
- **P7 citation round trip.** `GET /api/docs/by-hash/{hash}` requires 64 hexadecimal characters (case-normalized), performs one indexed `documents.hash` lookup, returns `DocumentDetail` including `missing` for a known missing document, and returns 404 only for an unknown edition; `/api/health` now exposes the configured loopback `port`, and the frontend builds absolute citation URLs as `http://127.0.0.1:<port>/read/by-hash/<hash>?page=...&x=...&y=...` rather than trusting `Host` or the Vite port. `frontend/src/reader/citations.ts` owns hash/page parsing, optional finite point parsing, annotation point derivation from the first normalized quad top-left or anchor, safe URL/path construction and Markdown generation: every excerpt line is blockquoted (blank lines as `>`), book text is Markdown-escaped, link text uses the display title/filename fallback with the PDF page, and only an explicitly checked saved attached note is included. `CitationReader` resolves the edition and shows recoverable `CitationProblem` states for invalid links, unknown or missing editions and out-of-range pages. `Reader` accepts a temporary `citation` visit: it waits for the pending-state write barrier, deactivates `ReadingStateSaver`, suppresses position/zoom/timer/visibility/pagehide/cleanup writes, aborts obsolete loads, and restores the citation point through the actual PDF viewport transform after loading page dimensions. A temporary banner shows **Return to page N** (fetching the latest saved state, restoring zoom/position, replacing the URL with `/read/:id`) or **Back to library** when no state exists, plus **Continue from here** (one explicit `PUT`, then saver activation); failed Continue keeps the temporary choice available. URL clearing uses `history.replaceState` without remounting so the same mount keeps its once-per-mount `opened` event. `NotesPanel` adds Copy as Markdown for the selected highlight using that mark's page/point even when the viewport is elsewhere, defaults **Include my note** off, shows **Copied** only on clipboard success, and offers a focused, fully selected read-only textarea when clipboard access is denied; it makes no sync promises.
- **Chapter P6 folder controls and Obsidian handoff.** `ChapterPanel.tsx` is a left reader panel opened from a **Chapter** toolbar toggle. On desktop it can stay open beside local notes; on narrow screens it replaces other overlays and keeps an **In Stacks** section listing local marks/counts with jump and open-notes actions. Mapping setup/edit uses P5 inference, level selection when ambiguous, editable range/filename rows, unmapped-page ranges, and a B11 form for the current unmapped PDF page (explicit note that PDF indices can differ from printed labels). Validation and API errors preserve the entire draft and leave the previously saved mapping unchanged; Save only calls the P5 `PUT` endpoint and reports that no files were created. The handoff view derives the destination from `chooseChapterTarget` (selected mark page, else visible page) with a one-off context-keyed manual chapter override that clears when the page or selected mark changes; it shows folder, filename, page range, source, copyable destination path, and code plus buttons for **Open in Obsidian** and confirmed **Create chapter note…**. `obsidian.ts` builds only `obsidian://open` and `obsidian://new` with `vault` and combined `folder/filename` percent-encoded once via `encodeURIComponent`, performing no network call and never auto-launching; Create renders the `new` link only inside a confirmation warning that the file may exist, and launching never implies file success or sync. Manage folder provides edit and two-step unlink confirmation; unlink deletes only the mapping through the P5 endpoint and does not touch files. Browser testing reported only generated URIs and Chromium external-protocol behavior (`ERR_ABORTED` with no handler in the headless session); no actual Obsidian file result was claimed.
- **Chapter P5 model and persistence.** SQLite schema version 3 adds `book_folders` (`doc_id` primary key/FK to `documents`, `vault`, `folder`, `updated_ms`) and `chapter_notes` (`doc_id` FK to `book_folders` with `ON DELETE CASCADE`, `first_page`, `last_page`, `filename`, primary key `(doc_id, first_page)`, unique `(doc_id, filename)`). The v2→v3 migration runs in a transaction and the v1 chain runs v1→v2 then v2→v3; existing reading state, annotations and events are preserved. DB writes replace the whole chapter set in one transaction, sort chapters by `first_page`, and roll back on a failed replacement. `GET /api/docs/{id}/book-folder` returns the saved mapping or JSON `null` for a known document; `PUT` validates and replaces atomically; `DELETE` unlinks only the mapping and its chapter rows and returns 204. Validation requires a nonempty vault, a nonempty slash-separated relative folder with no empty/dot/parent segments, backslashes or control characters, and individual `.md` filenames with no separators/control characters; page ranges must be positive and ordered, unique by start and filename, non-overlapping, and bounded by the stored PDF page count when known. Frontend `chapters/chapters.ts` resolves the P3 outline: it chooses the top chapter level unless every top-level entry is a container with deeper pages (then requires an explicit level), computes inclusive ranges from the next valid start or PDF page count without bridging missing/contradictory/duplicate boundaries, builds zero-padded cleaned filenames, flags empty/colliding names, selects the selected mark's page before the visible page with a context-keyed override, reports uncovered page ranges, validates mappings with the same rules, and keeps a conflicting saved mapping until review.
- **Reader P4 local marks.** SQLite schema version 2 adds `annotations.parent_id` as a self-reference with `ON DELETE SET NULL`. The v1→v2 migration preserves note anchors and excerpts and only infers a parent for notes with a unique highlight match on the same document/page (0.05 PDF-space tolerance); ambiguous, cross-page and unanchored notes remain detached. API create/PATCH validate same-document highlight parents, reject cross-document/non-highlight parents, and PATCH supports explicit `parent_id: null` clearing; deleting a highlight detaches child notes before deletion. Highlight rows keep the original selected excerpt in `text`; notes use a separate row linked by `parent_id`, with copied anchors for detached jump fallback. `NotesPanel` owns the selected highlight/note/bookmark editor, All/Highlights/Notes/Bookmarks filters with counts, draft retention and Saving/Saved/Error statuses, inline confirmations, Copy excerpt, recolor swatches and Ctrl/Cmd+Enter / Escape / Return-to-passage paths; selection creation uses a viewport-clamped palette in `reader/selection.ts` and stored quads in PDF user space. Bookmark anchors use the current page and fractional scroll offset at save time, and annotation writes use the same retryable draft flow.
- **Reader P3 layout and position.** `/read/:id` uses one toolbar in `Reader.tsx`; catalog opens save `{docId,pathname,search,scrollY,loadedCount}` in sessionStorage for Reader back links and Library query/window restoration, while direct entry falls back to `/`. Outline resolves once into a tree (`reader/toc.ts`) retaining order/depth/unresolved entries; `TocPanel` expands branches and highlights the last applicable source-order section. Position math (`reader/position.ts`) uses a 24px anchor line over preloaded page dimensions, with actual DOM scroll height for final-page bottom detection; fractional anchors survive zoom, panels and reload. Zoom modes are `fit-width | fit-page | numeric`; fit modes recalculate on resize/panels, while persisted zoom is null for fit width and the current computed/numeric scale otherwise (no backend schema change). `ReadingStateSaver` serializes writes by revision, ignores pre-activation updates, keeps failures pending, and is flushed by page/zoom changes, the 15s timer, visibility/pagehide and unmount; state PUT uses `keepalive` for reload, and last-page end flushes for once-per-open `finished`. Panels are independent above 900px and single dismissible overlays at 900px and below. PDF loading/failure/recovery UI stays visible before restoration completes.
- **Catalog P2 results, inspector and activity.** At 1280px and wider the 366px inspector is a sticky side panel beside results; below that it remains the dismissible overlay. Inspector actions live in `frontend/src/library/document.ts` (Open, Continue on page N, Missing; missing keeps history without a read link). Background refreshes reload the loaded window in 500-row chunks plus a sentinel and preserve the first visible anchor; load-more rejects stale query keys and dedupes IDs. SSE reconnect refreshes loaded pages and the open inspector; inspector requests share an AbortController. Activity merges by event ID, sends the backwards-compatible `(before_ms, before_id)` cursor, and can load older pages while filtered even when the current page has no matches. Empty-library and no-match headings are distinct.
- **Catalog P1 shell.** Default presentation is list sorted by recently modified. `q`, `dir`, `filter`, `sort`, `view` (default list omitted) and `selected` are URL state in `frontend/src/library/query.ts`. Debounced search replaces history; deliberate changes push; view changes don't refetch or reset loaded rows; stale list responses are ignored. Nested subjects derive from `/api/dirs`; counts only come from authoritative health/directory data. The rail collapses below 901px. Fonts are bundled Source Sans 3 and Source Serif 4 woff2 files with OFL notices under `frontend/public/fonts/`. `api.rescan` now accepts empty 202 response bodies. The inspector remains a dismissible overlay until P2.
- **Duplicates by hash.** The schema makes `documents.hash` UNIQUE, so identical bytes found at multiple paths
  collapse to one document (the existing document path wins). On a large local library, startup collapsed
  byte-identical duplicates into one document each. To keep later reconciles hash-free, a small support table
  `ignored_files(path, size, mtime_ms, hash)` remembers unchanged duplicate paths (same bytes as an indexed
  document). If the canonical path disappears, the duplicate path takes over the document identity with a
  `moved` event.
- **Measured M1/M2 baseline (local library, release build).** First scan of a multi-thousand-file PDF tree
  statted/hashed files and deduplicated unique documents in ~16.5s wall, DB 1.3 MB + 4 MB WAL. Second scan
  hashed 0 files and completed in 1.85s wall. Thumbnails generated covers for all unique documents in ~51s
  with 4 `pdftoppm` workers (~41/s average, ~99/s peak observed), 0 failures; a >100 MB PDF's cover served 200
  after queue completion.
- **Design direction (UI).** Material: ink on paper / catalogue card drawer. Warm tinted paper ground, charcoal
  ink, one burnt-sienna accent reserved for progress, primary actions, and active navigation. Display face is a
  serif stack (Charter/Palatino/Liberation Serif) used for titles and headings; UI controls use a humanist sans
  stack; monospace only for hashes/figures. Dense 176px cover shelf (3:4 covers with spine-like fallback),
  hairline dividers, 2–4px radii, no decorative cards inside cards. Dark mode is a lamp-lit variant of the same
  palette via `prefers-color-scheme`. Reader keeps the paper white while the app chrome switches with the theme.
- **Thumbnail worker also extracts metadata.** The 4-worker thumbnail queue runs `pdfinfo` before `pdftoppm` and
  updates `pages`/`title`/`author` in SQLite, so the startup scan stays fast (stat/hash only).
- **Duplicate-hash fixture caveat.** Tests use distinct PDF bytes for create/move/modify/delete watcher checks.
- **Watcher ignores access events.** The watcher drops `Access`/`Other` notify events so the daemon's own scans,
  hashing, and thumbnail jobs do not retrigger reconcile; only create/modify/remove/rename PDFs (and directory
  changes) feed the 500 ms idle coalescer.
- **Reader scroll anchoring.** Zoom changes or opening a side panel changes fit-width scale; the viewer keeps
  the current page/fractional offset anchored across scale changes.
- **Finished event.** `PUT /api/docs/{id}/state` logs `finished` once per open when `page >= pages` and
  `offset >= 0.95` (tracked relative to the latest `opened` event).

## Setup

- Repo initialized with `git init` (branch `main`).
- Project automation lives in the root `justfile` (no Makefiles).
- Rust backend dependencies: `axum`, `tokio`, `rusqlite` (bundled), `notify`, `blake3`, `serde`,
  `serde_json`, `tracing`, `tracing-subscriber`, `tower-http`, `tokio-stream`, `futures-util`, `tokio-util`.
  `tempfile` is a dev-dependency for fixture roots.
- Frontend tests use `vitest` for pure logic only; UI is verified visually in Chromium.
