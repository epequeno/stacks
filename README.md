# Stacks

Local single-user PDF reader over a books folder. The Rust daemon indexes PDFs and stores reading
position, activity and annotations in a local SQLite database; the React SPA reads PDFs in the
browser with PDF.js. The books folder is input-only: Stacks never creates, renames, modifies or
deletes files there.

## Requirements

- Rust toolchain (edition 2024) and Cargo
- Node.js and npm
- [`just`](https://github.com/casey/just) for project automation
- Poppler utilities `pdfinfo` and `pdftoppm` on `PATH` for metadata and covers
- A current Chromium or Firefox browser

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
| Loopback port | `7766` | `BOOK_READER_PORT` |
| Built SPA directory | `frontend/dist` | `BOOK_READER_FRONTEND_DIST` |

Useful recipes:

- `just --list` — list recipes
- `just backend-run` — run the debug daemon against the configured folders
- `just frontend-dev` — run Vite with `/api` proxied to `http://127.0.0.1:7766`; run the daemon separately
- `just test` — backend and frontend tests
- `just check-backend` / `just check-frontend` — formatting, Clippy, TypeScript
- `just backend-test` / `just frontend-test` — individual test suites
- `just build` — debug daemon and production SPA

Never point destructive tests at a configured library. Development and release checks use an isolated
fixture under the ignored `backend/test-tmp/` with separate `books/`, `data/` and `cache/` folders
and an unused port, then confirm `/api/health` reports that fixture before changing files.

## What it does

- Indexes `*.pdf` recursively. Identical bytes collapse to one document by BLAKE3 hash; later
  renames follow the hash. Non-PDF files are ignored. Duplicate paths are remembered in a small
  ignored-files table so later scans stay hash-free.
- Catalog with list/grid, URL-backed search, sort, unread/missing filters, subject tree, inspector
  timeline, activity feed and live SSE updates from the filesystem watcher and rescans.
- Reader with continuous scroll, page input, keyboard navigation, Contents/TOC and internal PDF
  links, fit-width/fit-page/numeric zoom, restore of page/fractional offset/zoom, and local
  highlights, short notes and bookmarks anchored in PDF coordinates. Nearest-page canvases are
  rendered while page placeholders stay bounded in memory.
- Optional one-Obsidian-folder link per book. Chapter ranges come from the PDF outline or manual
  edits. Opening and creating are separate, explicitly confirmed `obsidian://` handoffs; Stacks
  does not scan or write the vault. Copy as Markdown creates a selected-highlight blockquote plus a
  linked citation URL, optionally including the attached short note.
- Citation links use `/read/by-hash/<64-hex-hash>?page=…&x=…&y=…`. A citation opens a temporary
  reader that suppresses position/zoom saves until the reader chooses **Return to page N** or
  **Continue from here**. A known missing or replaced edition shows a missing-edition state rather
  than opening a different file at the old path.

## Data and upgrades

SQLite schema version is 3. Version 1/2 databases migrate automatically on startup, preserving
document identities, events, saved reading state, annotation text/colors/quads/anchors and
bookmarks. A future/unsupported schema version fails startup without resetting or replacing the
database. Back up the data folder before major upgrades.

Thumbnails are regenerable cache files. Reading state, book folders, chapter mappings and
annotations live in the SQLite database and are never written into PDFs. There is no cloud sync,
no cloud-sync API use and no remote asset loading; fonts, PDF.js worker assets and covers are served
by the loopback daemon.

## Known limitations

- Local single-user browser app only. The native Tauri shell remains deferred; there is no mobile
  app, multi-user mode or cross-device/sync service.
- No full-text PDF search. Catalog search covers titles, authors and paths.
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
  confirmed external handler; disposable-vault files were checked on disk directly.
