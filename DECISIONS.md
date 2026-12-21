# Decisions

Deviations and choices not locked by `PLAN.md`. Append newest entries at the top.

## Implementation notes

- **Duplicates by hash.** The schema makes `documents.hash` UNIQUE, so identical bytes found at multiple paths
  collapse to one document (the existing document path wins). On the configured books folder, startup scanned many
  PDF files and indexed unique documents; others are byte-identical duplicates. To keep later
  reconciles hash-free, a small support table `ignored_files(path, size, mtime_ms, hash)` remembers unchanged
  duplicate paths (same bytes as an indexed document). If the canonical path disappears, the duplicate path
  takes over the document identity with a `moved` event.
- **Measured M1/M2 baseline (configured books folder, release build).** First scan: PDF files statted/hashed,
  unique documents, 16.5s wall, DB 1.3 MB + 4 MB WAL. Second scan: 0 files hashed, 1.85s wall. Thumbnails:
  covers / 101 MB in ~51s with 4 `pdftoppm` workers (~41/s average, ~99/s peak observed), 0 failures;
  a >100 MB PDF's cover served 200 after queue completion.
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

- Repo initialized with `git init` (branch `main`); all VCS operations use `git`.
- Project automation lives in the root `justfile` (no Makefiles).
- Rust backend dependencies: `axum`, `tokio`, `rusqlite` (bundled), `notify`, `blake3`, `serde`,
  `serde_json`, `tracing`, `tracing-subscriber`, `tower-http`, `tokio-stream`, `futures-util`, `tokio-util`.
  `tempfile` is a dev-dependency for fixture roots.
- Frontend tests use `vitest` for pure logic only; UI is verified visually in Chromium.
