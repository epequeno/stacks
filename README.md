# Stacks

Stacks is a local, single-user PDF library and reader. A Rust daemon indexes a books folder and
stores reading state, activity, annotations and local metadata in SQLite; a React SPA renders PDFs
with PDF.js. The books folder is input-only: Stacks never creates, renames, modifies or deletes
files there, and reading data stays on your machine.

Stacks is reading-first. Its optional AI features are secondary reading tools, not a tutoring
system; see [Stacks and MathMate](docs/Stacks-and-MathMate.md) for how it differs from the separate
MathMate project.

## Features

- **Library catalog:** recursive PDF indexing, BLAKE3 identity across renames, grid and list views,
  search, sort, subject navigation, unread/missing filters, document details, activity feed and
  live filesystem updates.
- **Reader:** continuous scrolling, page navigation, Contents/outline and internal links,
  fit-width/fit-page/numeric zoom, saved position, highlights, notes, bookmarks and a Reading now
  shelf.
- **Screenshots and Ask:** crop rendered PDF pages into local PNGs, browse them on a Screenshots
  page, and ask questions about the current book, page, selection or attached image. Ask streams
  answers over OpenRouter when a key is configured and retrieves local PDF text excerpts.
- **Obsidian handoff:** optional one-folder link per book, chapter range inference from the PDF
  outline, explicit `obsidian://` open/create actions and copyable Markdown citations. Stacks does
  not scan or write your vault.
- **Local-only storage:** SQLite for library data, cache for regenerable thumbnails, local JSONL
  for conversations and local files for attachments and screenshots.

## Requirements

- Rust toolchain (edition 2024) and Cargo
- Node.js and npm
- [`just`](https://github.com/casey/just) for project automation
- `curl` for the desktop launcher health check and release checks
- Poppler utilities `pdfinfo`, `pdftoppm`, `pdftotext` and `pdftohtml` on `PATH`
- A current Chromium or Firefox browser
- For the optional native desktop shell: WebKitGTK 4.1, GTK 3 and libsoup 3 development packages
  (on Ubuntu: `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libsoup-3.0-dev`). Tauri 2 builds through
  Cargo; the Tauri CLI is not required.

## Quick start

From the repository root:

```sh
just build
just run
```

Open <http://127.0.0.1:7766>. To point Stacks at another folder:

```sh
BOOK_READER_BOOKS_DIR=~/Books just run
```

Defaults:

| Setting | Default | Environment override |
| --- | --- | --- |
| Books folder | `~/Books` | `BOOK_READER_BOOKS_DIR` |
| Data folder / SQLite database | `~/.local/share/book-reader/library.db` | `BOOK_READER_DATA_DIR` |
| Cache folder / thumbnails | `~/.cache/book-reader/thumbs` | `BOOK_READER_CACHE_DIR` |
| Screenshots folder | `~/.local/share/book-reader/screenshots` | `BOOK_READER_SCREENSHOTS_DIR` |
| Loopback port | `7766` | `BOOK_READER_PORT` |
| Built SPA directory | `frontend/dist` | `BOOK_READER_FRONTEND_DIST` |
| Ignored folders (comma-separated, relative to the books folder; skipped and removed from the library) | none | `BOOK_READER_IGNORE_DIRS` |

Useful recipes (`just --list` shows all of them):

- `just backend-run` — run the debug daemon against the configured folders
- `just frontend-dev` — run Vite with `/api` proxied to `http://127.0.0.1:7766`
- `just desktop-run` — build and open the Tauri desktop shell, starting a loopback daemon when needed
- `just install-desktop` — install the desktop shell, daemon, launcher and icons for the current user
- `just test` — backend, frontend and desktop shell tests
- `just check-backend` / `just check-frontend` / `just check-desktop` — formatting, Clippy, TypeScript

## Desktop app

The optional Tauri 2 window loads the local daemon URL in WebKitGTK. The `stacks-desktop` binary
does not bundle or start the daemon itself; `desktop/run.sh` starts a loopback daemon when one is
not already reachable and stops that daemon when the window closes. An already-running daemon, for
example under systemd, is reused.

```sh
just build
just desktop-run
```

The window opens maximized (restoring to 1440×900) with a 760×520 minimum. Override the backend URL
with `BOOK_READER_URL=http://127.0.0.1:7795/read/1 just desktop-run`, or select another loopback port
with `BOOK_READER_PORT=7795`. The desktop daemon log is written to
`${TMPDIR:-/tmp}/stacks-backend-<port>.log`.

Install a sidebar launcher for the current user:

```sh
just install-desktop
```

This copies the binaries, SPA, launcher and icons into `~/.local/share/stacks`, writes
`~/.local/share/applications/local.stacks.book-reader.desktop`, and does not touch library data.
`just uninstall-desktop` removes the installed application and keeps `~/.local/share/book-reader`
and `~/.cache/book-reader`.

For a daemon managed independently by user systemd, adjust
`desktop/systemd/stacks-backend.service` and install it under `~/.config/systemd/user/`; the
template documents the `BOOK_READER_*` paths and environment overrides.

## Ask (OpenRouter)

Ask is off unless the daemon is started with an OpenRouter key:

```sh
BOOK_READER_OPENROUTER_API_KEY=... just backend-run
# open http://127.0.0.1:7766/ask
```

For the desktop launcher, including the installed sidebar icon, create
`~/.config/stacks/env` (or `$XDG_CONFIG_HOME/stacks/env`, or the file named by `STACKS_ENV_FILE`):

```sh
install -d -m 700 ~/.config/stacks
printf 'BOOK_READER_OPENROUTER_API_KEY=%s\n' 'sk-or-...' > ~/.config/stacks/env
chmod 600 ~/.config/stacks/env
```

`desktop/run.sh` sources that file before starting the daemon, so reopen the app after changing it.
The key is read only by the Rust daemon and is never returned to the browser or written to
conversations. `BOOK_READER_OPENROUTER_BASE_URL` overrides the default
`https://openrouter.ai/api/v1` endpoint. With no key, `/ask` shows setup instructions and saved
conversations remain readable.

Ask sends messages, attached images, selected passages and matching catalog/outline/PDF excerpts to
the chosen OpenRouter model. The default curated model is
`deepseek/deepseek-v4.1-flash-1214`; Claude Sonnet 4.5, Gemini 3.5 Flash and GPT-4.1 are also
offered. Answers render Markdown and LaTeX with KaTeX and link back to cited pages. Context combines
catalog metadata, cached PDF outlines and local `pdftotext` excerpts indexed in SQLite FTS5
(background indexing runs when a key is configured, capped at 2,000 pages, 50,000 characters per
page and 3,000,000 characters per document). Follow-up questions inherit keywords from recent
user messages, a small rewrite call resolves references like "this topic" into search terms, and
the model can call a local `search_library` tool to pull in more candidates. Conversations are append-only JSONL files under
`data/ai/conversations/<id>.jsonl`; attachments live under `data/ai/attachments/<id>/`.

In the reader, toggle **Ask AI** (or press `a`) to ask about the current page or selected passage in
a side panel. Press `s` to enter Screenshot mode, drag over rendered pages, and attach the saved PNG
to Ask AI. Browse saved captures from **Screenshots** in the sidebar or `/screenshots`.

## Data, privacy and upgrades

- **Data folder:** `library.db` holds documents, events, reading state, annotations, bookmarks,
  shelf membership, chapter mappings, extracted PDF text and the last indexed timestamp.
- **Cache:** thumbnails and outline caches are regenerable and can be deleted.
- **Screenshots:** saved as PNGs under `~/.local/share/book-reader/screenshots` by default.
- **No telemetry, cloud sync or third-party API use:** fonts, PDF.js worker assets and covers are
  served by the loopback daemon. Only explicitly configured Ask requests leave the machine.
- **Schema:** SQLite schema version 6. Older databases migrate automatically on startup; an
  unsupported future schema fails without resetting or replacing the database. Back up the data
  folder before major upgrades.

Reading data is never written into PDFs. The books folder is treated as input-only; tests use a
temporary fixture root via `BOOK_READER_BOOKS_DIR`.

## Known limitations

- Local single-user app for Linux desktop/web. The Tauri shell requires WebKitGTK; macOS, Windows
  and mobile apps are untested. There is no multi-user mode, sync, bundled installer or menu bar.
- Catalog search covers titles, authors and paths. Ask uses keyword/BM25 retrieval over extracted
  PDF text; there is no OCR for image-only PDFs and no embedding or semantic retrieval. Indexing
  runs in the background only when an OpenRouter key is configured.
- Reader screenshots capture rendered PDF.js page canvases only, not annotation overlays, and need
  the target pages in the viewport. Output is capped at 2400 px and uploads at 10 MB.
- Obsidian support is limited to folder-link metadata, chapter mapping, `obsidian://` handoff and
  Markdown copy. Stacks cannot confirm whether Obsidian opened or created a file and never modifies
  the vault.
- Citation links require the local daemon and the cited edition in the database. A moved PDF is
  found by hash; a different file at the old path is reported as the old edition missing.
- Corrupt, encrypted or unusual PDFs may lack covers or fail to open; large PDFs render
  asynchronously with only nearby canvases mounted.
- Clipboard and Obsidian handoff behavior depends on browser permissions and a configured URI
  handler. Data is stored in a plain local SQLite file, not encrypted.

Detailed verification notes and environment checks are in
[docs/Release-checks.md](docs/Release-checks.md).

## Development and documentation

- [docs/Home.md](docs/Home.md) — design and delivery notes
- [PLAN.md](PLAN.md) — original implementation brief and locked architecture
- [DECISIONS.md](DECISIONS.md) — decisions, deviations and rationale
- [AGENTS.md](AGENTS.md) — contributor and agent workflow rules
- [docs/Stacks-and-MathMate.md](docs/Stacks-and-MathMate.md) — relationship to the MathMate project
- [docs/Roadmap.md](docs/Roadmap.md) — loose direction and open ideas

Run `just check` for all lint, type, unit, integration and script checks, `just audit` for Rust
(`cargo-deny`) and npm security/license checks, and `just e2e-test` for the headless Chromium smoke
test against an isolated temp fixture daemon. Never point destructive tests
at a configured library; use an isolated fixture under the ignored `backend/test-tmp/` with separate
books, data and cache folders.

## License

MIT — see [LICENSE](LICENSE). Copyright © 2026 Steven Pequeno.

Bundled Source Sans 3 and Source Serif 4 fonts are licensed under the SIL Open Font License; their
notices are in `frontend/public/fonts/`. Third-party dependencies retain their own licenses.
