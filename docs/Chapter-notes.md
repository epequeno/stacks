# Chapter notes

[Implementation plan](Implementation-plan.md) · [Catalog and reader](Catalog-and-reader.md) · Next: [Citations](Citations.md)

**Target:** one user-selected Obsidian folder per book, normally one Markdown file per chapter. Stacks suggests a destination and remembers corrections. Obsidian owns the files. No note is required to read a PDF. The repository’s `docs/` vault is for project documentation only.

## P5 Chapter mappings

### Test the destination rule first

Use a small outline with chapters 4, 5 and 6 beginning on PDF pages 97, 125 and 171. Section 5.4 begins on page 142. For a fixture vault called `Fieldbook` and a book folder called `Books/The Algorithm Design Manual`, the proposed destination for 142 is:

```text
Fieldbook/
  Books/
    The Algorithm Design Manual/
      04 - Sorting and searching.md
      05 - Graph traversal.md
      06 - Weighted graphs.md
```

These are **suggested paths**, not a claim that the files exist. A user may keep other files in the folder. There is no required overview or template.

| Input | Expected result |
| --- | --- |
| Pages 124, 125, 142, 170, 171 | Chapters 4, 5, 5, 5, 6 respectively. Page 142 does not create a section file. |
| Page 180 visible, highlight on page 142 selected | Suggest chapter 5. Clearing selection returns to chapter 6. |
| User explicitly chooses another chapter | Show that choice for this handoff. Do not rewrite a range or move the PDF. Clear the override when the selection or reading context changes. |
| Front matter, gap, absent outline, unresolved boundary | Offer manual setup. Never silently assign a page to an arbitrary file. |
| Parts above chapters, duplicate destinations or chapters starting on the same page | Let the reader choose the chapter level or enter ranges. Do not guess between ambiguous targets. |
| File renamed or moved; same bytes duplicated | Preserve the single document mapping. A different hash at the original path must not inherit it. |
| Duplicate filenames, overlapping ranges, invalid page numbers or unsafe paths | Explain the exact conflict. Reject the save without modifying the last valid mapping. |

### Resolve chapters in the frontend

- Reuse the resolved PDF.js outline from P3. Keep source hierarchy separate from the chosen chapter level. Use one-based PDF indices, not Roman numerals or printed page labels. Show page numbers in the preview.
- Suggest chapter-level entries in outline order. Use the next valid chapter start minus one for an inclusive end and the document’s PDF page count for the final end. Do not bridge a missing or contradictory boundary. If a new inference conflicts with saved data, keep the saved mapping until the user reviews it.
- Suggest a zero-padded chapter number and cleaned title with one `.md` suffix. Avoid repeating a leading chapter number. Allow custom filenames, international text and spaces. Flag ambiguous or empty results rather than resolving collisions by silently changing paths.
- Model manual entries as explicit inclusive ranges. Permit partial setup: show uncovered pages as unmapped. Store only confirmed mappings. Never rederive them just because the PDF was reopened, the display title changed or the filesystem was rescanned.

### Persist only the link and confirmed chapter data

Proposed additions to `backend/src/db.rs`, `model.rs`, `api.rs`, `frontend/src/types.ts` and `api.ts`. These contracts do **not** exist in the current application.

1. Add the next versioned `PRAGMA user_version` migration after any P4 changes. Run it transactionally. Use the existing document ID as the foreign key to the unique hash-backed document. Do not store the PDF path as an identity.
2. A `book_folders` row has `doc_id` as primary key, `vault` and relative `folder`. `chapter_notes` rows reference that mapping and contain `first_page`, `last_page`, `filename`. Enforce positive ordered bounds, unique start and unique filename per document. Check overlap across rows before replacing the set. Deleting the mapping removes only its chapter rows.
3. Proposed `/api/docs/{id}/book-folder`: `GET` returns the mapping or JSON `null` for an unlinked known document. `PUT` validates and replaces the whole mapping atomically, returning the saved representation. `DELETE` unlinks and returns `204`. Return `404` for an unknown document and an actionable JSON `400` for invalid data. A failed write must leave the previous mapping intact.
4. Validate on both sides. Require a nonempty vault name or ID, a nonempty slash-separated relative folder, and individual Markdown filenames. Reject absolute paths, empty or dot segments, parent traversal, backslashes, embedded separators in filenames, and control characters. Use PDF.js page count client-side and enforce the upper bound server-side when the document count is known. Treat names as data, not arbitrary URIs or OS paths.
5. Test fresh and upgraded SQLite files, rollback of a bad replacement, rename, missing/return, unlink, reopen and a second document with identical chapter names. No network call or vault access belongs in these tests.

Example `PUT` body for one manually mapped chapter:

```json
{
  "vault": "Fieldbook",
  "folder": "Books/The Algorithm Design Manual",
  "chapters": [
    { "first_page": 125, "last_page": 170, "filename": "05 - Graph traversal.md" }
  ]
}
```

**Accept P5.** A restarted daemon returns the confirmed mapping after a rename. A changed edition returns no mapping. Unlinking leaves reading state, annotations, events and all external files intact.

## P6 Folder and chapter controls

**Test first.** Encode a vault and filename containing spaces, `&`, `#`, `%` and Unicode. Round-trip each parameter exactly once. Saving, navigation, selection and reload must not launch another application. Create and Open must generate distinct actions; neither may append or overwrite. Test cancel, unavailable handler and invalid form data.

### Reader interaction

- **B9 · Set up a book folder.** Keep local annotations visible. Ask for the vault name or ID and the book folder relative to it. Preview filenames and page ranges from P5, highlight the current chapter and allow editing. **Save folder link** only saves data in SQLite. It does not provision files.
- **B10 · Open the current chapter.** Show the folder, selected filename and page range above **In Stacks**. Choose the destination from the selected mark, otherwise the current page. Allow a one-off manual selection. Keep the destination visible before launching. **Manage folder** edits the mapping or unlinks it after confirmation; it must not rename files.
- **B11 · Correct or add a chapter.** For unmapped pages, show the current PDF page and editable first page, last page and filename. Explain that printed page labels can differ. Preserve entered values on validation or API errors. A user with an existing custom note can save its filename without creating anything.

### External handoff

Use the [official Obsidian URI protocol](https://help.obsidian.md/Extending+Obsidian/Obsidian+URI). Build URLs from the stored fields, never by launching arbitrary pasted schemes. The browser initiates the handoff from a deliberate click, not from Rust or a render effect.

- **Open in Obsidian:** `obsidian://open` with `vault` and `file` (the combined relative folder and filename). Percent-encode parameter values, including slashes and spaces. Show a copyable destination if the user needs to open it manually.
- **Create chapter note…:** confirm the exact destination and warn that the file may already exist. Request `obsidian://new` only on confirmation. Do not set `overwrite`, `append` or send selected text. Never pre-create every chapter. Let the user update a mapping after a rename or duplicate.
- A URI launch does not prove a file was opened or created. Do not show a synced indicator or report a successful write. A cancelled browser prompt, missing application or moved vault must not block local reading, marking or Markdown copying.

**Accept P6.** Run B9 through B11 with a disposable vault. Confirm that entering page 142 selects chapter 5, crossing into page 171 updates the suggestion, and selecting the earlier mark restores chapter 5. Verify Open, explicit Create, Cancel, manual filename correction and unlink. Check the actual file in Obsidian before claiming success; otherwise report only the generated URI and browser behavior.
