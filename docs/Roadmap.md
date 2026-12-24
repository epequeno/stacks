# Stacks · Roadmap

Loose direction, not commitments. Items move between sections as they get picked up; anything
that changes the locked architecture in [PLAN.md](../PLAN.md) needs a decision note in
[DECISIONS.md](../DECISIONS.md) first.

## Now

- Local Linux desktop/web app: catalog, reader, annotations, chapter notes, Ask.
- macOS app bundle (`just install-desktop-macos`): works on the maintainer's Mac, still untested
  beyond that.

## Next

- Verify the macOS desktop shell: window behavior, PDF.js canvas in system WebKit, icon, updates.
- First-run guidance for an empty or missing books folder (currently only a log warning).

## Maybe

### Cloud sync between machines (Mac laptop + Linux desktop)

Not committed. Books already travel through Dropbox; only the small local state (reading
positions, annotations, bookmarks, shelf, chapter mappings, folder links, conversations,
screenshots) would need syncing. Documents are keyed by BLAKE3 hash, so identity survives
different paths on each machine.

| Option | Shape | Notes |
| --- | --- | --- |
| Remote daemon | One machine runs the daemon; the other points `BOOK_READER_URL` at it through Tailscale or an SSH tunnel | Zero sync code today, but needs an always-on host, no offline use, and the daemon has no auth and binds loopback only |
| Sync `library.db` directly | Put the data folder in Dropbox/Syncthing | Rejected: SQLite WAL with two writers corrupts or creates conflict copies |
| Local-first state sync | Per-device append-only op log in a shared folder; daemon merges last-writer-wins per record, keyed by doc hash + stable record ids | Preferred if this is built: offline-first, tiny data, no server, fits the existing watcher. Needs schema work (device id, annotation UUIDs, `updated_ms`/tombstones) |
| Sync server or CRDT | Small service or Automerge/Loro document | Real-time and clean, but new service, auth and hosting for a single user |

Open questions: which transport (Dropbox subfolder vs. Syncthing), whether reading state/notes
should be encrypted in the shared folder, and whether the per-machine text index rebuild cost is
acceptable.

### Other candidates

- OCR or semantic retrieval for image-only PDFs (Ask is keyword/BM25 over `pdftotext` today).
- Windows and mobile shells.
- Bundled installer and native menu bar.
- Multi-user or shared libraries (currently explicitly out of scope).

## Not doing

- Telemetry, cloud sync of the library itself, or third-party API use beyond explicitly
  configured Ask requests.
- Writing to the books folder or to an Obsidian vault.
- Multi-user mode without a separate design and decision record.
