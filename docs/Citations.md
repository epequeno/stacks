# Citations

[Implementation plan](Implementation-plan.md) · [Chapter notes](Chapter-notes.md) · Next: [Release checks](Release-checks.md)

## P7 Citation round trip

**User story:** I’m reading page 219. An Obsidian note refers to a highlight on page 142. I can check the source, scroll around it and close the tab without changing the page or zoom I’ll get next time.

Implement the receiving route before exposing **Copy as Markdown**. Design B8 describes the return visit; B10 describes the outgoing quote and optional local note.

### 1. Resolve the edition and location

**Red:** Test moved and replaced PDFs, deleted annotations, a missing or unknown edition, invalid hashes, out-of-range pages, incomplete coordinates and a rotated page. Verify a hard reload through the Rust SPA fallback, not just client-side navigation.

- Preserve `/read/:id` for ordinary reading. Add `/read/by-hash/<blake3>?page=142&x=…&y=…` to `frontend/src/router.tsx`. Generate absolute URLs from the configured loopback daemon origin, not the Vite port. If needed expose the configured port through `GET /api/health` and mirror it in the frontend type. Do not trust an arbitrary incoming Host header.
- Add a direct indexed lookup such as `GET /api/docs/by-hash/{hash}` to `backend/src/api.rs` and `db.rs`. Require 64 hexadecimal characters. Resolve one edition by hash, not a path search or a scan through library pages. Distinguish an unknown edition from a known document whose PDF is currently missing. Never substitute new bytes at the old path.
- Use a one-based PDF page and an optional finite pair of PDF user-space coordinates from the first normalized quad or bookmark anchor. Convert through the actual page viewport after loading the selected page. Do not persist screen pixels. Use page-only navigation if no usable point exists. If the mark has been deleted, show the cited page without inventing a highlight. Show a recoverable message for invalid pages or a missing edition.
- A copied link contains no vault name, PDF path, annotation database ID or private note text. It requires Stacks running on the same loopback port with the edition indexed. A synced vault alone does not make the link portable.

### 2. Protect the saved position

**Red:** Seed a saved page, offset and zoom. Visit a citation and exercise every save trigger, including a pending timer and route cleanup. Assert that the database row and progress/finished events are unchanged until the user explicitly resumes normal reading. Repeat with no previous state.

| Reader state | User action | Result |
| --- | --- | --- |
| Normal | Open a citation | Finish any pending normal save before entering the visit. Load the target, not the ordinary restore position. |
| Temporary visit | Scroll, jump, zoom, hide, reload, leave or close | Do not write reading state or log progress or completion. Keep bookmarks and explicit annotation edits usable. |
| Temporary visit | Return to page N | Restore saved page, fractional offset and zoom before normal saves resume. If another tab advanced the book, read the latest state. |
| Temporary visit | Continue from here | Adopt the visible position and zoom, persist once, then resume normal saving. Keep the choice available if saving fails. |
| Temporary visit, no saved state | Leave or continue | Offer Back to library instead of a nonexistent return position. Only continuing creates a reading state. |

Implement a single mode-aware save boundary in `reader/Reader.tsx`; a guard only on initial mount is insufficient. Cancel obsolete requests and scheduled callbacks when switching documents. Clear the citation URL with history replacement after either explicit return action so refresh does not reopen the temporary view. Keep the original once-per-mount `opened` rule, not a second event on mode change. A citation visit can therefore appear in recent activity even though it does not move the saved position.

### 3. Copy a quote into the right chapter

**Red:** Assert the exact Markdown for multiline excerpts, blank lines, brackets and backslashes in titles, Unicode, repeated copy, omitted and included notes, page-only links, and a rejected clipboard request. Test the selected highlight’s page when the viewport shows a different chapter.

- In `reader/NotesPanel.tsx`, use the selected mark for both the target chapter and citation. Quote every line, including blank lines. Escape literal Markdown so book text cannot break the citation. Use the document’s display title or filename fallback and the PDF page number as link text.
- Keep **Include my note** unchecked by default. Include only the explicitly attached short note, not the whole page’s notes. Do not infer a note by excerpt text. Leave local annotations untouched if no vault is configured.
- Copy a snapshot on click using the clipboard API. Show “Copied” only on success. On denial offer selected, copyable Markdown. **Open in Obsidian** is a separate user action; the user decides where to paste. Never imply that clipboards, existing notes or future highlight edits are synchronized.

**Accept P7.** Copy from the chapter 5 highlight, paste into a disposable note, then follow the citation after progressing to page 219. Confirm page 142 opens with the correct edition and the saved state survives a temporary visit. Try both return choices, a rename, a deleted mark and a replacement at the old path. The link must never silently target the replacement.
