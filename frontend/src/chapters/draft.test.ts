import { describe, expect, it } from "vitest";
import type { TocEntry } from "../reader/toc";
import type { BookFolderMapping } from "../types";
import { inferChapters } from "./chapters";
import {
  defaultManualRow,
  draftToMapping,
  mappingToDraft,
  rowDraftToChapter,
  rowsFromInference,
} from "./draft";

const toc: TocEntry[] = [
  { id: "0", title: "4 Sorting and searching", page: 97, depth: 0, children: [] },
  { id: "1", title: "5 Graph traversal", page: 125, depth: 0, children: [] },
  { id: "2", title: "6 Weighted graphs", page: 171, depth: 0, children: [] },
];

describe("chapter setup drafts", () => {
  it("round-trips a saved mapping into editable string rows", () => {
    const mapping: BookFolderMapping = {
      vault: "Fieldbook",
      folder: "Books/Algorithm",
      chapters: [
        { first_page: 97, last_page: 124, filename: "04 - Sorting.md" },
        { first_page: 125, last_page: 170, filename: "05 - Graph.md" },
      ],
    };
    const draft = mappingToDraft(mapping);
    expect(draft).toEqual({
      vault: "Fieldbook",
      folder: "Books/Algorithm",
      rows: [
        { first_page: "97", last_page: "124", filename: "04 - Sorting.md" },
        { first_page: "125", last_page: "170", filename: "05 - Graph.md" },
      ],
    });
    expect(
      draftToMapping(draft.vault, draft.folder, draft.rows, 220),
    ).toEqual({ mapping, errors: [] });
  });

  it("preserves invalid input values by returning exact validation errors", () => {
    const badPages = draftToMapping(
      "Fieldbook",
      "Books/Algorithm",
      [{ first_page: "ninety", last_page: "124", filename: "04 - Sorting.md" }],
      220,
    );
    expect(badPages.mapping).toBeNull();
    expect(badPages.errors.join(" ")).toMatch(/first_page/i);

    const badOrder = draftToMapping(
      "Fieldbook",
      "Books/Algorithm",
      [{ first_page: "125", last_page: "120", filename: "05 - Graph.md" }],
      220,
    );
    expect(badOrder.mapping).toBeNull();
    expect(badOrder.errors.join(" ")).toMatch(/last_page/i);

    const badFilename = draftToMapping(
      "Fieldbook",
      "Books/Algorithm",
      [{ first_page: "125", last_page: "170", filename: "05 / Graph" }],
      220,
    );
    expect(badFilename.mapping).toBeNull();
    expect(badFilename.errors.join(" ")).toMatch(/filename/i);

    const overlap = draftToMapping(
      "Fieldbook",
      "Books/Algorithm",
      [
        { first_page: "97", last_page: "140", filename: "04 - Sorting.md" },
        { first_page: "125", last_page: "170", filename: "05 - Graph.md" },
      ],
      220,
    );
    expect(overlap.mapping).toBeNull();
    expect(overlap.errors.join(" ")).toMatch(/overlap/i);
  });

  it("builds preview rows only from complete inferred chapters", () => {
    const ok = inferChapters(toc, 220);
    expect(rowsFromInference(ok)).toEqual([
      { first_page: "97", last_page: "124", filename: "04 - Sorting and searching.md" },
      { first_page: "125", last_page: "170", filename: "05 - Graph traversal.md" },
      { first_page: "171", last_page: "220", filename: "06 - Weighted graphs.md" },
    ]);
    const unresolved = inferChapters(
      [
        { id: "0", title: "4 Four", page: 97, depth: 0, children: [] },
        { id: "1", title: "5 Five", page: 125, depth: 0, children: [] },
        { id: "2", title: "6 Six", page: null, depth: 0, children: [] },
      ],
      220,
    );
    expect(rowsFromInference(unresolved)).toEqual([
      { first_page: "97", last_page: "124", filename: "04 - Four.md" },
    ]);
  });

  it("creates editable manual rows for unmapped PDF pages", () => {
    expect(defaultManualRow(142)).toEqual({
      first_page: "142",
      last_page: "142",
      filename: "Page 142.md",
    });
    expect(rowDraftToChapter(defaultManualRow(142), 220)).toEqual({
      chapter: { first_page: 142, last_page: 142, filename: "Page 142.md" },
      errors: [],
    });
    const invalid = rowDraftToChapter(
      { first_page: "142", last_page: "142", filename: "missing-extension" },
      220,
    );
    expect(invalid.chapter).toBeNull();
    expect(invalid.errors.join(" ")).toMatch(/filename/i);
  });
});
