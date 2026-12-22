# AGENTS.md

Local single-user book reader over `~/Books`. Read `PLAN.md` in full before coding; it is the
implementation brief. Locked decisions in `PLAN.md` §2 are not negotiable. Record deviations and new choices
in `DECISIONS.md` as you make them.

## Ground rules

- **TDD.** Write focused, meaningful tests first (behavior, edge cases, failure paths), see them fail for the
  right reason, then implement the minimum to make them pass. Refactor after green. No tautological tests or
  tests that only mirror implementation details.
  - Backend: Rust `#[test]` / integration tests in `backend/`.
  - Frontend: pure logic (coordinate helpers, state transforms, API client) gets unit tests; verify UI visually
    in Chromium. Do not claim UI behavior you did not observe.
- **Books root is input-only.** Never create, rename, modify, or chmod anything under the books directory.
  All tests use a temp fixture root via `BOOK_READER_BOOKS_DIR`. Only write inside the repository,
  `$BOOK_READER_DATA_DIR`, `$BOOK_READER_CACHE_DIR`, and the configured local screenshots folder.
- **`just` for project automation.** Not Makefiles. Keep recipes in the root `justfile` and use them for build,
  test, lint, run, and dev workflows. Add a recipe when a command is needed repeatedly, and document it via
  `just --list`.
- **`git` for version control.** Use `git` (`init`, `status`, `diff`, `add`, `commit`, `log`, …) rather than
  `git` for normal VCS work. Pass `--json` when parsing output. Commit per milestone with a short message. Fall
  back to `git` only for operations `git` doesn't support, then return to `git`.
- **Observed verification.** Run the backend and curl endpoints; drive the UI in Chromium; report measured
  numbers (PDF count, scan wall time, DB size, thumbnail throughput). For native-shell changes, also exercise
  the Tauri window under WebKitGTK and verify PDF.js canvas/worker rendering (`just desktop-smoke` with a
  fixture backend). Never report behavior you didn't see.
- **No scope creep.** Features beyond `PLAN.md` and the completed optional M5 native shell go in `DECISIONS.md`
  as future notes, not code. Keep the web app and daemon independently runnable.

## Architecture constraints (summary; `PLAN.md` is authoritative)

- Backend: Rust, single crate, HTTP daemon bound to `127.0.0.1`, owns SQLite (WAL, bundled `rusqlite`),
  filesystem watcher, hashing, thumbnails, and serves the built SPA.
- Frontend: React + TypeScript + Vite SPA, no SSR framework, no heavy UI kit.
- Ask (M6 Phase C): dedicated `/ask` page plus reader-side Ask AI panel; daemon proxies OpenRouter
  using `BOOK_READER_OPENROUTER_API_KEY` only, streams SSE, stores append-only JSONL conversations
  under `data_dir/ai/conversations`, images under `data_dir/ai/attachments`, and retrieves context
  from catalog metadata, cached PDF outline metadata and local `pdftotext` page text indexed in
  SQLite FTS5 (`doc_text_index` / `doc_pages_fts`). Reader panel sends optional `doc_id`, `page`
  and `selected_text`; focused book/page becomes source [1] and unmatched current pages are
  extracted on demand. Extract in background only when the key is configured; guard writes by
  current document hash and missing state; keep excerpts capped, citation sources
  page-deep-linkable, source excerpts optional/backward compatible in JSONL, and prompt text treated
  as quoted data. No OCR or embedding retrieval yet. Reader toolbar Screenshot mode crops rendered
  PDF.js canvases into a PNG saved by `POST /api/screenshots` under the configured local screenshots
  folder (default `./screenshots`); saved captures attach to reader Ask AI as `AiImageInput` images
  and are shown as pending attachments with their saved path. `GET /api/screenshots` lists valid
  PNG files in that folder newest first for the sidebar **Screenshots** page (`/screenshots`), which
  shows thumbnails and links to the full PNG. Default curated model is
  `deepseek/deepseek-v4.1-flash-1214`.
- Desktop: Tauri 2 crate in `desktop/` loading the daemon URL in system WebKitGTK. The binary does not
  bundle or spawn the daemon; `desktop/run.sh` (used by `just desktop-run`) starts/stops a loopback
  daemon when needed. `BOOK_READER_URL` takes precedence over `BOOK_READER_PORT` (default 7766).
- PDFs rendered with `pdfjs-dist` in the browser; covers generated server-side with `pdftoppm`.
- Identity is the blake3 hash of file bytes, not path; history, reading state, and annotations attach to the
  hash.
- Annotations live only in the local sidecar DB; highlight quads are PDF user-space coordinates.
- Keep dependencies small; add one only if it clearly pays for itself.

## Layout

```
PLAN.md            implementation brief
DECISIONS.md       deviations and new choices
justfile           project automation (build, test, run, dev)
backend/           Rust daemon crate
  src/               main, config, db, index, watch, thumbs, api, model
frontend/          React + TS + Vite SPA
  src/               api, types, library/, activity/, reader/, ask/
desktop/           Tauri 2 native shell crate (Linux WebKitGTK)
  src/               URL resolution and window entrypoint
  examples/          WebKitGTK PDF.js smoke harness
  systemd/           optional user unit template
```

## Testing guidance

- Unit tests cover pure logic: indexing classification (new/unchanged/modified/move/missing), hash-driven
  rename resolution, reconcile event ordering (no `deleted` for a move), watcher debounce/coalescing,
  PDF↔viewport coordinate round-trips (multiple scales and rotation), annotation CRUD.
- Integration tests use a temp root with a handful of small PDFs. Never run destructive tests against the
  configured library.
- Keep tests deterministic and isolated; they must be safe to run in any order.
- Desktop unit tests cover backend URL/port resolution. The WebKitGTK smoke checks module worker loading,
  non-blank PDF.js canvas rendering, text layer and zoom redraw against a running fixture daemon; it is not a
  substitute for reviewing the actual window when changing shell chrome or navigation.
- Ask tests cover helper parsing, streaming SSE frames, citations, attachment validation, PDF text
  splitting/extraction, FTS5 storage/retrieval, excerpt ranking, screenshot crop geometry/save/API,
  and backend AI JSONL/stream/retry/error behavior with a mock OpenRouter server. Use generated
  minimal PDFs in temp fixtures, not personal library files. Do not put API keys in tests, logs,
  conversations or committed files, and never commit personal screenshots (`screenshots/` ignored).
