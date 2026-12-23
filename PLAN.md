# Book Reader — Project Plan and Handoff

This is the implementation brief for a local Linux app over `~/Books`.
Read it end to end before writing code. Decisions marked **locked** are not open for renegotiation; everything
else is a recommendation and you may choose differently if you record why in `DECISIONS.md`.

## 1. Product

A single-user local web app (browser UI + local Rust daemon) that:

- indexes only `*.pdf` under the books folder and ignores everything else;
- shows a library with PDF covers, recently modified / recently read sorting, and a per-book activity timeline;
- reads PDFs in-app with PDF.js: continuous scroll, TOC/section jump, remembers the reading position per book,
  and supports highlights, notes, and bookmarks stored in a local sidecar database;
- tracks activity locally only: file modifications/additions/moves observed on disk, and opens/reading progress
  made in the app. It never talks to cloud-sync APIs and does not attempt to know what other sync clients do.

Non-goals (do not build): syncing reading state or annotations across devices, writing annotations into PDF
files, modifying anything inside the books folder, cloud-sync API integration, access tracking on other machines,
packaging (Flatpak/deb/AppImage), multi-user/auth, backups.

## 2. Locked decisions

| Area | Decision |
|---|---|
| Backend | Rust, single crate, HTTP daemon on `127.0.0.1`; owns SQLite, filesystem watching, hashing, thumbnails, serves the built frontend |
| Frontend | React + TypeScript + Vite SPA (largest corpus and pdf.js examples for coding agents); no SSR framework, no heavy UI kit |
| PDF viewer | `pdfjs-dist` (PDF.js) in the browser; render on canvas; backend serves PDF bytes with HTTP Range |
| Covers | Generated server-side with `pdftoppm` at index time into a cache; PDF.js is not used for thumbnails |
| Storage | SQLite (WAL, `rusqlite` with bundled SQLite) in `$XDG_DATA_HOME/book-reader/library.db`; thumbnails in `$XDG_CACHE_HOME/book-reader/thumbs/` |
| Identity | A document is identified by the **blake3 hash of its bytes**, not its path. paths may change when files are renamed or moved; history, reading state, and annotations attach to the hash. |
| Annotations | Local sidecar DB only; highlights stored as quads in PDF user-space coordinates, never screen pixels |
| App shell | None initially. Backend serves the SPA; UI is developed and verified in Chromium against the backend. A Tauri (or Electron) shell may wrap the same URL in a later phase. |
| Scope | Single user, local only |

## 3. Environment assumptions

Re-verify these assumptions for any new deployment; do not hard-code machine-specific values.

- The books root is configurable (`BOOK_READER_BOOKS_DIR`, default `~/Books`) and contains nested
  PDF folders (`<subject>/<topic>/file.pdf`) plus non-PDF files that must be ignored. New files, renames and
  moves can appear while the daemon is running.
- Rely on PDF metadata (`/Info`, XMP) via PDF.js/poppler when available and fall back to the filename stem; do
  not assume every file follows a strict naming pattern.
- The watcher must coalesce filesystem events and ignore its own reads/scans. A sync client or other process may
  write and rename files in the tree; Stacks never modifies the books root and never talks to sync APIs.
- Poppler utilities (`pdfinfo`, `pdftotext`, `pdftoppm`, `pdfimages`) and the Rust/Node toolchains listed in the
  README are available on `PATH`.

## 4. Architecture

```
~/Books/**/*.pdf
        │  inotify (notify crate), read-only: stat, hash, read bytes
        ▼
┌───────────────────────── backend (rust, 127.0.0.1:PORT) ─────────────────────────┐
│ watcher ──► reconcile/index queue ──► hasher ──► SQLite                          │
│                                       thumbnail queue ──► pdftoppm ──► cache     │
│ HTTP JSON API + SSE event stream + static SPA + PDF file range endpoint          │
└──────────────────────────────────────────────────────────────────────────────────┘
        ▲ HTTP / SSE (same origin in prod; Vite proxy in dev)
        ▼
┌───────────────────────── frontend (React + TS + Vite) ───────────────────────────┐
│ library grid · activity feed · document detail · reader (pdf.js + worker)        │
└──────────────────────────────────────────────────────────────────────────────────┘
```

The backend never writes anywhere inside the books root.

### Configuration

Environment variables read at startup (all expanded with `~`):

| Variable | Default | Meaning |
|---|---|---|
| `BOOK_READER_BOOKS_DIR` | `~/Books` | Root scanned and watched |
| `BOOK_READER_PORT` | `7766` | Bind port on `127.0.0.1` |
| `BOOK_READER_DATA_DIR` | `$XDG_DATA_HOME/book-reader` (or `~/.local/share/book-reader`) | `library.db` lives here |
| `BOOK_READER_CACHE_DIR` | `$XDG_CACHE_HOME/book-reader` (or `~/.cache/book-reader`) | `thumbs/` lives here |
| `BOOK_READER_FRONTEND_DIST` | `frontend/dist` relative to backend crate, if present | Static SPA directory to serve with history fallback |

Logging: `tracing` to stderr, `RUST_LOG`-style filter, default `info`.

### Repository layout (target)

```
book-reader/
├── PLAN.md                     # this file
├── DECISIONS.md                # append any deviation or new choice
├── .gitignore                  # target/, node_modules/, dist/, *.db*, .vite/
├── backend/
│   ├── Cargo.toml
│   └── src/
│       ├── main.rs             # wiring, config, startup order
│       ├── config.rs
│       ├── db.rs               # schema, migrations (PRAGMA user_version), queries
│       ├── index.rs            # scan, hash, reconcile, rename resolution
│       ├── watch.rs            # notify watcher + debounce/coalesce
│       ├── thumbs.rs           # pdftoppm queue
│       ├── api.rs              # axum routes, SSE, range serving, static SPA
│       └── model.rs            # serde types shared with API
├── frontend/
│   ├── package.json · tsconfig.json · vite.config.ts · index.html
│   └── src/
│       ├── main.tsx · App.tsx · api.ts (typed client) · types.ts
│       ├── library/            # grid, filters, sort, search box
│       ├── activity/           # activity feed, doc timeline
│       ├── reader/             # PdfViewer, TocPanel, NotesPanel, overlays
│       └── styles.css
```

Keep dependencies small: backend `axum`, `tokio`, `rusqlite` (bundled), `notify`, `blake3`, `serde`, `serde_json`,
`tracing`, `tracing-subscriber`, `tower-http` (fs/cors), `clap` optional; frontend `react`, `react-dom`,
`pdfjs-dist`, `vite`, `typescript`, `@vitejs/plugin-react`. Add others only if they pay for themselves.

## 5. Data model (SQLite)

Timestamps are unix milliseconds (UTC). Paths are relative to the books root with `/` separators. PDFs only —
anything not matching `*.pdf` case-insensitively, hidden files/dirs (`.*`), and symlinks are skipped.

```sql
documents(
  id INTEGER PRIMARY KEY,
  hash TEXT NOT NULL UNIQUE,          -- blake3 hex of file bytes
  path TEXT NOT NULL,                 -- current relative path
  size INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  pages INTEGER,                      -- from pdfinfo/pdf.js; NULL until known
  title TEXT, author TEXT,            -- metadata if extractable, else UI falls back to filename stem
  added_ms INTEGER NOT NULL,          -- when first indexed
  last_seen_ms INTEGER NOT NULL,      -- last reconcile that saw the path
  missing_ms INTEGER                  -- non-NULL while the file is absent; cleared if it returns
);

events(
  id INTEGER PRIMARY KEY,
  doc_id INTEGER NOT NULL REFERENCES documents(id),
  kind TEXT NOT NULL,                 -- added | modified | moved | deleted | opened | progress | finished
  ts_ms INTEGER NOT NULL,
  detail TEXT                         -- JSON: moved {from,to}; modified {size,mtime}; progress {page}; etc.
);

reading_state(
  doc_id INTEGER PRIMARY KEY REFERENCES documents(id),
  page INTEGER NOT NULL,              -- 1-based
  offset REAL NOT NULL,               -- fraction of page height from top, 0..1
  zoom REAL,                          -- scale or NULL for fit-width
  updated_ms INTEGER NOT NULL
);

annotations(
  id INTEGER PRIMARY KEY,
  doc_id INTEGER NOT NULL REFERENCES documents(id),
  kind TEXT NOT NULL,                 -- highlight | note | bookmark
  page INTEGER NOT NULL,              -- 1-based
  quads TEXT,                         -- JSON [[x1,y1,x2,y2,...], ...] in PDF user-space; NULL for bookmark
  color TEXT,                         -- highlight color key, e.g. "yellow"
  text TEXT,                          -- highlighted excerpt (highlights), note body (notes), label (bookmarks)
  anchor_x REAL, anchor_y REAL,       -- optional PDF-space point for page notes/bookmarks
  created_ms INTEGER NOT NULL,
  updated_ms INTEGER NOT NULL
);
```

Indexes: `documents(path)`, `documents(missing_ms)`, `events(doc_id, ts_ms DESC)`, `events(ts_ms DESC)`,
`annotations(doc_id, page)`. Enable `PRAGMA journal_mode=WAL`, `foreign_keys=ON`.

Semantics to implement exactly:

- **Indexing**: walk the tree; for each PDF stat `(size, mtime_ms)`. Unchanged and already-known → touch
  `last_seen_ms`. New/unknown → hash (blake3, streamed), then:
  - hash matches existing doc whose path differs → it's a **move/rename**: update `path`, clear `missing_ms`, log
    `moved {from,to}`.
  - hash matches existing doc at same path with changed size/mtime → shouldn't happen (hash equal); treat as touch.
  - hash unknown → insert doc, log `added`.
  Files recorded before whose path no longer exists and whose hash was not found elsewhere this pass → set
  `missing_ms`, log `deleted`. Never delete rows automatically.
- **Modification**: known path with changed `size`/`mtime_ms` → rehash. Same hash (e.g. touched only) → update
  `mtime_ms`, no event. New hash → log `modified` on the old doc, mark old doc `missing_ms`, insert the new hash as
  a new document at the same path with its own `added` event. Reading state/annotations do not migrate across a
  content change (they belong to the old bytes).
- **Rename storm safety**: the organizer may move a file between directories in two steps; treat a missing old
  path + new unknown path as a move whenever hashes match, regardless of order. Do not log a `deleted` event for a
  doc that turns out to be moved in the same reconcile pass — reconcile should compute the whole pass, then emit
  events.
- **Watcher**: recursive watch on the books root (`notify`), filter to `.pdf` paths, debounce/coalesce per path
  with a ~500 ms idle window, then feed the same reconcile logic for those paths. Sync clients may create files via
  temp names and rename; only act once the file is stable (size/mtime unchanged across one debounce tick, or
  `IN_CLOSE_WRITE`/`MOVED_TO` seen and readable). Never block the watcher thread on hashing large files — use a
  bounded queue/worker.
- **Reconcile**: full walk at startup (after opening DB) and every 10 minutes, plus `POST /api/rescan`.
  Walk must not hash unchanged files.
- **Thumbnails**: for every doc without a cached thumbnail and not `missing`, enqueue
  `pdftoppm -f 1 -l 1 -scale-to 400 -png -singlefile <abs path> <cache>/<hash>` (write to temp name, rename on
  success). Concurrency 4; failures produce no retry storm (record failed hash in memory; retry after `modified`).
  Serve `404` (or `202` while queued) when absent; the UI shows a placeholder.
- **Reading state**: last-write-wins single row per doc. `progress` events are logged when the saved page changes
  (not on every throttled save). Opening the reader logs `opened`. Finishing the last page (offset ≥ 0.95) logs
  `finished` once per open.
- **Events retention**: none needed; the table is tiny.

## 6. HTTP API (backend)

All JSON; errors `{ "error": "message" }` with appropriate status. Never expose paths outside the books root.
The frontend client in `src/api.ts` must mirror these types.

| Method & path | Purpose |
|---|---|
| `GET /api/health` | `{ ok, books_dir, counts: {documents, indexed, missing}, indexing: bool }` |
| `GET /api/library?sort=recent_modified\|recent_read\|title\|added&dir=<prefix>&q=<text>&filter=all\|unread\|missing&limit=&offset=` | Paged list. Item: `{ id, hash, path, title, author, pages, size, mtime_ms, added_ms, missing, last_opened_ms?, read_page?, has_thumb }`. `recent_read` = last `opened`/`progress` event per doc, unread/last; sort by title uses `title` then filename. `dir` filters by path prefix; `q` is case-insensitive substring on path/title/author. |
| `GET /api/docs/{id}` | Full doc row + `read_state` (or null) + `annotation_counts` + absolute-free metadata (`abs path` not required). |
| `GET /api/docs/{id}/events?limit=` | Events for the doc, newest first. |
| `GET /api/events?limit=&before_ms=` | Global activity feed, newest first, each with `{ doc_id, doc_title, kind, ts_ms, detail }`. |
| `GET /api/docs/{id}/file` | PDF bytes with `Content-Type: application/pdf`, `Accept-Ranges: bytes`, correct `206`/`416` handling for `Range`. Reads from current path; `404` if missing. |
| `GET /api/docs/{id}/thumb` | PNG bytes or `404`; `Cache-Control: public, max-age=31536000, immutable` (hash-keyed). |
| `GET /api/docs/{id}/state` | `{ page, offset, zoom, updated_ms }` or `null`. |
| `PUT /api/docs/{id}/state` | Body `{ page, offset, zoom }`; upsert; logs `progress` event when page changed; returns saved state. |
| `POST /api/docs/{id}/opened` | Logs `opened`; returns 204. Called once when the reader loads the doc. |
| `GET /api/docs/{id}/annotations` | All annotations for doc, ordered by page. |
| `POST /api/docs/{id}/annotations` | Body `{ kind, page, quads?, color?, text?, anchor_x?, anchor_y? }`; returns created row with `id`. |
| `PATCH /api/annotations/{id}` | Partial update of `color`, `text`, `quads`, `anchor_*`; bumps `updated_ms`. |
| `DELETE /api/annotations/{id}` | Delete. |
| `GET /api/dirs` | Sorted distinct directory prefixes with counts, for the subject filter tree. |
| `POST /api/rescan` | Trigger reconcile; 202. |
| `GET /api/events/stream` | `text/event-stream` of live changes: named events `doc` (created/updated/moved/missing summary), `activity` (new event row), `thumb` (`{doc_id}` when a thumbnail becomes available), `indexing` (`{active}`). Send a `ping` comment every 15 s. |
| `GET /*` | Static SPA from `BOOK_READER_FRONTEND_DIST` with history fallback to `index.html` (unknown `/api/*` still 404 JSON). |

In dev, Vite serves the SPA on its own port and proxies `/api` to `http://127.0.0.1:7766`.
Bind loopback only; no CORS needed in prod; add permissive CORS only for the Vite origin if you don't use the proxy.

## 7. Frontend requirements

Design for a desktop browser window, light/dark via `prefers-color-scheme`. Keep it clean and dense rather than
decorative. Routes: `/` library, `/activity` activity feed, `/read/:id` reader (deep-linkable, restores state).

**Library (`/`)**
- Responsive cover grid (card ~160–200 px wide: thumbnail/placeholder, title, page count, subtle badge for
  recently modified / in-progress with page number). Toggle to a compact list view.
- Toolbar: search box (`q`), sort select (recently modified, recently read, title, added), filter (all/unread/
  missing), subject directory filter populated from `/api/dirs`.
- Updates live from SSE (`doc`, `thumb`); no full reloads. Infinite scroll or "load more" via `limit`/`offset`.
- Clicking a card opens the reader; a secondary action opens the detail drawer/panel showing metadata, path,
  read state, annotation counts, and the event timeline.
- Empty/error states: no books yet / indexing in progress with a count.

**Activity (`/activity`)**
- Reverse-chronological feed from `/api/events`, grouped by day, each row: time, kind label, book title (linking
  to reader), detail (e.g. "moved from … to …", "page 142"). Live prepend via SSE. Filter by kind.

**Reader (`/read/:id`)**
- Toolbar: back link, title, page `N / total` input, zoom controls (fit width default, fit page, −/+), TOC toggle,
  notes/highlights panel toggle, bookmarks toggle.
- Continuous scroll with one canvas per page, lazy render via `IntersectionObserver` (visible ±1 page), task
  cancellation for scrolled-out pages, canvas capped at a sane pixel budget using `devicePixelRatio`. Show page
  placeholders sized by viewport until rendered.
- Load with `pdfjs-dist`: configure `GlobalWorkerOptions.workerSrc` with a bundled Vite worker URL, and set
  `cMapUrl`/`cMapPacked` and `standardFontDataUrl` from files copied into `public/` (or resolved via Vite) so
  PDFs with non-embedded fonts render. Load document from `/api/docs/{id}/file` (range requests enabled).
- **TOC**: `getOutline()` sidebar; entries with dests resolved via `getDestination()` + `getPageIndex()`; also
  handle internal link annotations on pages.
- **Position**: after scroll settles, topmost visible page + fractional vertical offset inside it (0..1); zoom
  clamped to `[0.5, 4]`. Restore on load before revealing. Save via `PUT state` throttled to 15 s when dirty, on
  page changes, on `visibilitychange`/`pagehide`, and on route leave. Log `finished` (per session) when reaching
  the bottom of the last page. Log `opened` once per reader mount.
- **Text selection & highlights**: render the PDF.js text layer; on selection inside a page, compute client rects
  from the range, convert each rect's corners with `viewport.convertToPdfPoint`, normalize to `[x1,y1,x2,y2]`
  (min/max), store quads + `text` excerpt + chosen color. Render highlights as absolutely positioned overlay
  elements computed with `viewport.convertToViewportRectangle` for the current scale/rotation — they must stay
  aligned across zoom and window resize. Clicking a highlight opens a small popover to recolor, delete, or attach
  a note. Support a handful of named colors stored as keys, styled in CSS.
- **Notes & bookmarks**: panel lists all annotations/bookmarks for the doc (page, excerpt/note, color), clicking
  jumps to the page/offset. Bookmark button adds a labeled bookmark at the current position; notes can also be
  standalone page notes. Editing/deleting via the annotation endpoints.
- Keyboard: `←/→` or `PageUp/PageDown` page steps, `Home/End` first/last page, `+/-` zoom, `t` TOC.

## 8. Milestones and acceptance

Implement in order; keep the app runnable after each milestone. Commit per milestone with a short message.
Pure logic gets unit tests (no UI/browser automation required unless easy); otherwise verify by running the
backend against the configured books folder and by using the UI in Chromium. Report measured numbers.

**M1 — Backend skeleton, index, thumbnails**
- `git init`; `.gitignore`; backend crate builds and runs; `GET /api/health` works.
- Startup scan of the configured books folder completes and reports PDF/document count, wall time and DB size.
  Non-PDF files ignored; dotfiles/symlinks skipped.
- Second scan hashes nothing, completes in ~seconds. Unit tests cover: new/unchanged/modified/move/missing
  classification, hash-driven rename resolution, reconcile event ordering (no `deleted` for a move).
- Thumbnail queue generates covers in background; `GET /api/docs/{id}/thumb` returns PNG for a sample incl. one
  >100 MB file. Report queue throughput and total time for the library.

**M2 — Watcher, API, library UI, activity UI**
- Live watcher: creating, touching, moving, and deleting a test PDF under a temp root produces correct events
  within ~2 s; a rename is not a delete+add. Debounce prevents duplicate events. Unit tests for coalescing.
- All listed API endpoints implemented and exercised (curl/script). Range serving verified with a `206` request.
- Library grid with covers, search/sort/filter/dir filter, live SSE updates; detail panel with timeline;
  activity feed with live prepend. Verified in Chromium against the configured library (screenshots or explicit
  description of what was checked).

**M3 — PDF.js reader with position memory**
- Reader loads a real book, scrolls smoothly through a large (>100 MB) one without unbounded memory growth;
  TOC jumps; internal links work; zoom works.
- Position saved and restored across reloads (page + fractional offset, zoom), and survives a file rename
  (state is hash-keyed). `opened`, `progress`, `finished` events appear in the activity feed.
- Deep link `/read/:id` works on hard reload through the backend static fallback (prod mode).

**M4 — Highlights, notes, bookmarks**
- Selection creates highlights that remain aligned after zooming and resizing (verify visually at ≥2 zoom levels).
  Recolor/edit/delete work; notes attach to highlights and standalone; bookmarks jump to position.
- Unit tests for the coordinate conversion helpers (round-trip PDF↔viewport at multiple scales using a known
  viewport, including rotation) and for API-level annotation CRUD.
- Reloading the reader restores all annotations from the sidecar DB.

**M5 (deferred, not required for handoff) — Native shell**
- Tauri window pointing at the backend URL; check PDF.js canvas/worker behavior in WebKitGTK before committing.
  If WebKitGTK fails, Electron with the same frontend is the fallback. Optional `systemd --user` unit.

## 9. Working agreements for the implementing agent

- Read `PLAN.md` fully, then keep `DECISIONS.md` updated with anything this plan left open or that changed
  (library versions, component choices, deviations).
- Only read/write inside the repository, `$BOOK_READER_DATA_DIR`, and `$BOOK_READER_CACHE_DIR`. The books folder
  is input-only: never create, rename, or modify files there, even for tests — use a temp root via
  `BOOK_READER_BOOKS_DIR` for fixtures.
- Never run destructive tests against the configured books folder; use a small temp fixture (a handful of PDFs,
  produced e.g. with `pdftoppm`/`pdfunite` from existing books or `printf` minimal PDFs) for unit/integration
  tests.
- Verification must be observed: run the backend, curl the endpoints, drive the UI in Chromium (the harness
  browser), and state the numbers (index time, counts, thumbnail throughput). Do not claim UI behavior you did
  not see.
- Avoid scope creep: features beyond this document go in `DECISIONS.md` as future notes, not in code.
- Stop after M4 with a short report: what works, how to run it, measured numbers, known limitations, and what
  was deferred.
