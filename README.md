# Stacks

Local single-user PDF reader over a books folder. The Rust daemon indexes PDFs and stores reading
position, activity and annotations in a local SQLite database; the React SPA reads PDFs in the
browser with PDF.js. The books folder is input-only: Stacks never creates, renames, modifies or
deletes files there.

## Requirements

- Rust toolchain (edition 2024) and Cargo
- Node.js and npm
- [`just`](https://github.com/casey/just) for project automation
- `curl` for the desktop launcher health check and release checks
- Poppler utilities `pdfinfo`, `pdftoppm` and `pdftohtml` on `PATH` for metadata, covers and
  PDF-outline extraction
- A current Chromium or Firefox browser
- For the optional native desktop shell: WebKitGTK 4.1, GTK 3 and libsoup 3 development packages
  (on Ubuntu: `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libsoup-3.0-dev`). Tauri 2 is built through
  Cargo; the Tauri CLI is not required.

## Run

From the repository root:

```sh
just build
just run
```

Open <http://127.0.0.1:7766>. `just run` builds the release daemon, builds the SPA into
`frontend/dist`, and serves the SPA and API from the daemon.

Defaults:

| Setting | Default | Environment override |
| --- | --- | --- |
| Books folder | `~/Books` | `BOOK_READER_BOOKS_DIR` |
| Data folder / SQLite database | `~/.local/share/book-reader/library.db` | `BOOK_READER_DATA_DIR` |
| Cache folder / thumbnails | `~/.cache/book-reader/thumbs` | `BOOK_READER_CACHE_DIR` |
| Screenshots folder | `~/.local/share/book-reader/screenshots` | `BOOK_READER_SCREENSHOTS_DIR` |
| Loopback port | `7766` | `BOOK_READER_PORT` |
| Built SPA directory | `frontend/dist` | `BOOK_READER_FRONTEND_DIST` |

Useful recipes:

- `just --list` — list recipes
- `just backend-run` — run the debug daemon against the configured folders
- `just frontend-dev` — run Vite with `/api` proxied to `http://127.0.0.1:7766`; run the daemon separately
- `just desktop-build` — build the Tauri desktop shell pointing at the backend URL
- `just desktop-run` — build and open the desktop shell (the daemon must already be running)
- `just desktop-smoke` — verify PDF.js canvas/worker in WebKitGTK against `BOOK_READER_URL`
- `just test` — backend, frontend and desktop shell tests
- `just check-backend` / `just check-frontend` / `just check-desktop` — formatting, Clippy, TypeScript
- `just backend-test` / `just frontend-test` / `just desktop-test` — individual test suites
- `just build` — debug daemon and production SPA

Never point destructive tests at a configured library. Development and release checks use an isolated
fixture under the ignored `backend/test-tmp/` with separate `books/`, `data/` and `cache/` folders
and an unused port, then confirm `/api/health` reports that fixture before changing files.

## Logs and troubleshooting

The daemon writes structured tracing logs to stderr. `just backend-run` prints them in the
terminal; `just desktop-run` writes them to `${TMPDIR:-/tmp}/stacks-backend-<port>.log`. The default
level is `info`; use `RUST_LOG=book_reader=debug just backend-run` (or `RUST_LOG=debug`) for
watcher and SSE detail.

Startup logs paths, the port, whether an OpenRouter key is configured, the OpenRouter base URL and
the default model, without logging the key. AI chat logs include the model, conversation id,
message character count and image count (never prompt text or image data), `context_ms`, OpenRouter
connect/first-token/error details, the completion/stopped/empty/error outcome, and message-save
failures. The reader panel and `/ask` show request and stream errors in the UI, including empty
responses or streams that end before completion.

## Desktop shell

M5 provides a small Tauri 2 window that loads the Stacks daemon URL in the system WebKitGTK view.
The `stacks-desktop` binary does not bundle the app or start the daemon itself. `just desktop-run`
starts the release daemon when a loopback URL is not already reachable and stops that daemon when
the window closes. If a daemon is already running (for example under systemd), the launcher reuses
it.

```sh
just build
just desktop-run
```

By default the window opens `http://127.0.0.1:7766/`. Override it with
`BOOK_READER_URL=http://127.0.0.1:7795/read/1 just desktop-run` (full route allowed) or set
`BOOK_READER_PORT=7795`. The shell binary is `desktop/target/release/stacks-desktop`; its window is
titled Stacks, opens maximized (1440×900 restored size if unmaximized), with a 760×520 minimum. Running the binary directly without a
reachable backend exits with a clear connection error instead of opening WebKit. The daemon log
when started by `desktop-run` is written to `${TMPDIR:-/tmp}/stacks-backend-<port>.log`.

The optional user unit template is `desktop/systemd/stacks-backend.service` for keeping the daemon
running independently of the desktop window. Adjust its repository paths if needed, and add
`BOOK_READER_OPENROUTER_API_KEY` via a user-unit override if using Ask. Then:

```sh
mkdir -p ~/.config/systemd/user
cp desktop/systemd/stacks-backend.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now stacks-backend.service
```

WebKitGTK was verified against a fixture reader: PDF.js loaded its module worker, rendered a
non-blank canvas with a text layer, and redrew after zoom. On this Linux workstation environment
the Electron fallback was not needed; the `just desktop-smoke` example repeats this check when
given a running daemon and `BOOK_READER_URL` pointing at a reader route.

## What it does

- Indexes `*.pdf` recursively. Identical bytes collapse to one document by BLAKE3 hash; later
  renames follow the hash. Non-PDF files are ignored. Duplicate paths are remembered in a small
  ignored-files table so later scans stay hash-free.
- Catalog with grid (default) and list views, URL-backed search, sort, unread/missing filters,
  subject tree, inspector timeline, activity feed and live SSE updates from the filesystem watcher
  and rescans. The sidebar near Rescan shows the last successful library index timestamp.
- **Reading now** shelf: click the star on any book card, list row, details drawer or reader toolbar
  to pin/unpin it. The Reading now view shows starred books, sorted by Recent read by default, with
  their saved page/progress; selecting a book resumes at the saved position. Shelf membership is
  stored in SQLite against the document identity, so renames do not lose it.
- Reader with continuous scroll, page input, keyboard navigation, Contents/TOC and internal PDF
  links, fit-width/fit-page/numeric zoom, restore of page/fractional offset/zoom, and local
  highlights, short notes and bookmarks anchored in PDF coordinates. **Tight pages** is on by
  default: pages stack continuously with a 2px gap and minimal outer padding, reducing visual
  separation at page breaks; toggle it in the toolbar to use the roomier sheet layout. The setting
  is remembered locally and the reading position is anchored when toggled. Nearest-page canvases
  are rendered while page placeholders stay bounded in memory.
- Optional one-Obsidian-folder link per book. Chapter ranges come from the PDF outline or manual
  edits. Opening and creating are separate, explicitly confirmed `obsidian://` handoffs; Stacks
  does not scan or write the vault. Copy as Markdown creates a selected-highlight blockquote plus a
  linked citation URL, optionally including the attached short note.
- Citation links use `/read/by-hash/<64-hex-hash>?page=…&x=…&y=…`. A citation opens a temporary
  reader that suppresses position/zoom saves until the reader chooses **Return to page N** or
  **Continue from here**. A known missing or replaced edition shows a missing-edition state rather
  than opening a different file at the old path.

## Ask (OpenRouter)

Ask is available at `/ask` in the navigation. It is off unless the daemon is started with an
OpenRouter key:

```sh
BOOK_READER_OPENROUTER_API_KEY=... just backend-run
# then open http://127.0.0.1:7766/ask
```

For the desktop launcher (including the installed sidebar icon), put the key in
`~/.config/stacks/env` (or `$XDG_CONFIG_HOME/stacks/env`, or the file named by `STACKS_ENV_FILE`):

```sh
install -d -m 700 ~/.config/stacks
printf 'BOOK_READER_OPENROUTER_API_KEY=%s\n' 'sk-or-...' > ~/.config/stacks/env
chmod 600 ~/.config/stacks/env
```

`desktop/run.sh` sources that file before starting the daemon, so closing and reopening the app
applies changes. It also works for repo runs (`just desktop-run`).

The key is read only by the Rust daemon and is never returned to the browser or written to
conversation files. `BOOK_READER_OPENROUTER_BASE_URL` overrides the default
`https://openrouter.ai/api/v1` endpoint (used for local testing). With no key, `/ask` shows setup
instructions and saved conversations remain readable.

Ask is curated and vision-first:

- **DeepSeek V4.1 Flash 1214** (`deepseek/deepseek-v4.1-flash-1214`, <https://openrouter.ai/deepseek/deepseek-v4.1-flash-1214>)
  is the default. Claude Sonnet 4.5, Gemini 3.5 Flash and GPT-4.1 are also offered; all four
  accept text and image inputs.
- Type a question or attach/paste screenshots. The composer uses Enter to send, Shift+Enter for a
  newline, and shows Stop while a response streams.
- Answers render Markdown and LaTeX with KaTeX. Citation links point to the book and chapter/page;
  the source margin shows the matched PDF excerpt and links directly into the reader at that page.
- Context combines catalog metadata, chapter outlines and short excerpts from locally extracted PDF
  text. When an OpenRouter key is configured, the daemon extracts PDF pages with `pdftotext` into
  SQLite FTS5 in the background (two workers; up to 2,000 pages, 50,000 characters per page and
  3,000,000 characters per document). Ask shows progress such as `Indexing PDF text: 6 of 25
  books ready.` and prefers prose passages over dense table-of-contents or bibliography pages when
  selecting an excerpt. Cached outlines under `cache/outlines/<hash>.json` are read without running
  subprocesses; the focused reader book and the background text indexer populate missing caches
  with `pdftohtml` one book at a time, so building chat context does not extract outlines for the
  whole library. Retrieval ignores common conversational and screenshot-question words, matches
  whole words (with simple plurals) instead of substrings, and omits catalog entries with no
  positive match; the focused reader candidate is always retained first.
- Conversations are append-only JSONL files under `data/ai/conversations/<id>.jsonl`; uploaded
  images are stored under `data/ai/attachments/<id>/`. They stay local until deleted, and deleting a
  chat removes its attachment folder. Retrying a failed reply appends a new assistant entry; the
  detail view hides superseded consecutive assistant replies while preserving the JSONL history.
  Source excerpts are persisted with the assistant message so older conversations still load.

### Reader-side Ask AI

In the reader, toggle **Ask AI** in the toolbar (or press `a`) to open a right-side chat panel
without leaving the PDF. The panel's context follows your current page, or the passage you selected
in the PDF; a selection is pinned as `Selected passage · page N` with a **Use page N** escape. The
focused book and page become source `[1]`, and when the page has no indexed excerpt yet the daemon
extracts just that page text on demand with `pdftotext`. Other matching books remain available as
additional sources.

The panel supports streaming answers, Markdown/KaTeX, copy, stop, retry, curated model selection,
source links into the reader, and per-book chat restoration from browser local storage (with **New
chat** to clear it). It uses the same JSONL conversations and endpoint as `/ask`, so panel chats
also appear in the Ask history. Captured reader screenshots attach directly in the panel; arbitrary
file uploads remain available on the full `/ask` page.

### Screenshot capture

In the reader, click **Screenshot** in the toolbar (or press `s`) and drag a rectangle over the
rendered PDF area. Releasing the drag crops the selected region from the visible PDF.js page
canvases into a PNG, saves it to the local `screenshots/` folder (or `BOOK_READER_SCREENSHOTS_DIR`),
and opens Ask AI with the screenshot attached and its saved path shown. You can add a question and
send it; the image is sent to OpenRouter as an image input and stored as a conversation attachment
in `data/ai/attachments`, while the original PNG stays in the screenshots folder. Press `Esc` or
click Screenshot again to cancel capture mode. Screenshots name themselves from the book title,
page and timestamp; the output is white-backed and capped at 2400 px on its longest side.

Open **Screenshots** in the sidebar (or go to `/screenshots`) to browse every saved capture in the
configured folder, newest first. Each card loads the saved PNG from `/api/screenshots/{filename}`;
clicking a thumbnail opens the full PNG in a new tab. The page shows the folder path, a Refresh
button and an empty state pointing back to the reader.

## Data and upgrades

SQLite schema version is 5. Version 1/2/3/4 databases migrate automatically on startup, preserving
document identities, events, saved reading state, annotation text/colors/quads/anchors and
bookmarks; version 4 adds shelf membership and version 5 adds local PDF text-index tables
(`doc_text_index` plus the `doc_pages_fts` FTS5 table). A future/unsupported schema version fails
startup without resetting or replacing the database. Back up the data folder before major upgrades.

Thumbnails are regenerable cache files. Reading state, book folders, chapter mappings, annotations,
Reading now shelf membership and extracted PDF text live in the SQLite database and are never
written into PDFs. There is no cloud sync,
no cloud-sync API use and no remote asset loading; fonts, PDF.js worker assets and covers are served
by the loopback daemon.

## Known limitations

- Local single-user app only. The Tauri native shell targets Linux WebKitGTK; `just desktop-run`
  starts/stops a loopback daemon automatically, while the standalone binary requires a running
  daemon (use the optional systemd user unit or start it manually). Automatic startup supports
  loopback `http://127.0.0.1`/`localhost` URLs only; use a running daemon for other URLs. It does not
  ship a bundled installer or menu bar. macOS/Windows desktop builds and mobile apps were not tested.
  There is no multi-user mode or cross-device/sync service.
- Reading now is a single starred shelf; manual drag ordering is not implemented. The existing
  sort options apply, and the sidebar link defaults it to Recently read.
- Catalog search still covers titles, authors and paths. Ask uses local keyword/BM25 retrieval over
  extracted PDF text; there is no OCR for image-only PDFs and no embedding or semantic retrieval.
  Indexed text is capped per document (2,000 pages, 50,000 chars per page, 3,000,000 chars total),
  failed extractions are counted in `/api/ai/status`, and text indexing runs in the background only
  when an OpenRouter key is configured. Large libraries can take time to finish indexing, and Ask
  answers use the excerpts indexed so far.
- Ask requires network access to OpenRouter; messages, attached screenshots, selected passage and
  matching catalog, outline and PDF excerpt context are sent to the selected OpenRouter model. The
  model list is a static curated four-model set with DeepSeek V4.1 Flash 1214 as the default;
  update it in `backend/src/ai.rs` when model availability changes. An attached image is capped at
  10 MB and four images per message. The
  reader-side Ask AI panel attaches captured reader screenshots; use `/ask` for arbitrary image
  files.
- Reader screenshots crop the rendered PDF.js page canvases only, not annotation/highlight DOM
  overlays, and need the target pages rendered in the viewport. Crossing a page break includes the
  white page gap; output is capped at 2400 px on the longest side and PNG uploads at 10 MB. The
  default screenshots folder is `~/.local/share/book-reader/screenshots` (under the data folder);
  set `BOOK_READER_SCREENSHOTS_DIR` to choose another local folder.
- Obsidian support is limited to folder-link metadata, chapter mapping and `obsidian://` open/new
  URI handoff plus Markdown copy. Stacks cannot confirm whether Obsidian opened or created a file,
  cannot read or sync long-form notes, and does not overwrite or append files. If no URI handler is
  available or the browser declines the handoff, the browser stays on Stacks.
- One folder link per edition. Renaming the vault folder or a chapter note may require relinking;
  chapter inference depends on the PDF outline and can require manual ranges/filenames. Unlink is
  recoverable by linking again, but manually edited ranges are not retained after unlink.
- Citation links require the local daemon on the configured port and the cited edition still in
  the database. If a PDF is moved, hash lookup follows it; if a different edition is placed at the
  old path, the old citation reports the old edition as missing. Restoring the file and rescanning
  restores access.
- Corrupt, encrypted or unusual PDFs may have no cover or fail to open; `pdfinfo`/`pdftoppm`
  failures are non-fatal and leave the document in the library. Large PDFs render asynchronously
  and keep all page placeholders in the DOM while only nearby canvases are mounted; many
  simultaneous browser tabs share the browser's per-origin connection limit with the local daemon.
- Clipboard writes depend on browser permission/security context; on denial the Markdown is shown
  in a focused, selectable textarea instead. The user still pastes into Obsidian manually.
- Reading position can normalize by a small fractional amount when a normal reader restores a
  saved offset; temporary citation visits do not write reading state. Data is stored in a plain
  local SQLite file, not encrypted.
- Release verification did not inspect an actual Obsidian app window or confirm file creation by
  Obsidian. Browser handoff was observed only as an attempted `obsidian://` navigation with no
  confirmed external handler; disposable-vault files were checked on disk directly. The desktop
  WebKitGTK verification covered catalog/reader rendering, PDF.js worker, canvas redraw and text
  layer; Obsidian handoff from inside the Tauri window was not separately verified. Ask Phase A was
  verified against a local mock OpenRouter SSE server and curated model IDs were checked against
  OpenRouter's public model list (current default `deepseek/deepseek-v4.1-flash-1214` is listed as
  `text+image->text`); a live paid completion with a configured key was not run during the release
  check.
