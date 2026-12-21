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
  `$BOOK_READER_DATA_DIR`, and `$BOOK_READER_CACHE_DIR`.
- **`just` for project automation.** Not Makefiles. Keep recipes in the root `justfile` and use them for build,
  test, lint, run, and dev workflows. Add a recipe when a command is needed repeatedly, and document it via
  `just --list`.
- **`git` for version control.** Use `git` (`init`, `status`, `diff`, `add`, `commit`, `log`, …) rather than
  `git` for normal VCS work. Pass `--json` when parsing output. Commit per milestone with a short message. Fall
  back to `git` only for operations `git` doesn't support, then return to `git`.
- **Observed verification.** Run the backend and curl endpoints; drive the UI in Chromium; report measured
  numbers (PDF count, scan wall time, DB size, thumbnail throughput). Never report behavior you didn't see.
- **No scope creep.** Features beyond `PLAN.md` go in `DECISIONS.md` as future notes, not code. M5 is deferred;
  stop after M4 with the handoff report described in `PLAN.md` §9.

## Architecture constraints (summary; `PLAN.md` is authoritative)

- Backend: Rust, single crate, HTTP daemon bound to `127.0.0.1`, owns SQLite (WAL, bundled `rusqlite`),
  filesystem watcher, hashing, thumbnails, and serves the built SPA.
- Frontend: React + TypeScript + Vite SPA, no SSR framework, no heavy UI kit.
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
backend/           Rust crate
  src/               main, config, db, index, watch, thumbs, api, model
frontend/          React + TS + Vite SPA
  src/               api, types, library/, activity/, reader/
```

## Testing guidance

- Unit tests cover pure logic: indexing classification (new/unchanged/modified/move/missing), hash-driven
  rename resolution, reconcile event ordering (no `deleted` for a move), watcher debounce/coalescing,
  PDF↔viewport coordinate round-trips (multiple scales and rotation), annotation CRUD.
- Integration tests use a temp root with a handful of small PDFs. Never run destructive tests against the
  configured library.
- Keep tests deterministic and isolated; they must be safe to run in any order.
