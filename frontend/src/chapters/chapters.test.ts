import { describe, expect, it } from "vitest";
import type { TocEntry } from "../reader/toc";
import type { BookFolderMapping } from "../types";
import {
  chapterForPage,
  chapterLevels,
  chooseChapterTarget,
  handoffContextKey,
  inferChapters,
  proposedChapterPath,
  reconcileChapterMapping,
  suggestChapterDepth,
  suggestChapterFilename,
  unmappedPageRanges,
  validateBookFolderMapping,
} from "./chapters";

const toc: TocEntry[] = [
  { id: "0", title: "4 Sorting and searching", page: 97, depth: 0, children: [] },
  {
    id: "1",
    title: "5 Graph traversal",
    page: 125,
    depth: 0,
    children: [
      { id: "1.0", title: "5.4 Shortest paths", page: 142, depth: 1, children: [] },
    ],
  },
  { id: "2", title: "6 Weighted graphs", page: 171, depth: 0, children: [] },
];

const pageCount = 220;
const inferred = inferChapters(toc, pageCount);
const chapters = inferred.chapters.map((chapter) => ({
  first_page: chapter.first_page ?? 0,
  last_page: chapter.last_page ?? 0,
  filename: chapter.filename ?? "",
}));

describe("chapter inference", () => {
  it("proposes chapter-level ranges and filenames without creating section files", () => {
    expect(suggestChapterDepth(toc)).toBe(0);
    expect(inferred.status).toBe("ok");
    expect(inferred.depth).toBe(0);
    expect(chapters).toEqual([
      { first_page: 97, last_page: 124, filename: "04 - Sorting and searching.md" },
      { first_page: 125, last_page: 170, filename: "05 - Graph traversal.md" },
      { first_page: 171, last_page: 220, filename: "06 - Weighted graphs.md" },
    ]);
    expect(chapterForPage(chapters, 124)?.filename).toBe("04 - Sorting and searching.md");
    expect(chapterForPage(chapters, 125)?.filename).toBe("05 - Graph traversal.md");
    expect(chapterForPage(chapters, 142)?.filename).toBe("05 - Graph traversal.md");
    expect(chapterForPage(chapters, 170)?.filename).toBe("05 - Graph traversal.md");
    expect(chapterForPage(chapters, 171)?.filename).toBe("06 - Weighted graphs.md");
    expect(chapterForPage(chapters, 1)).toBeNull();
    expect(proposedChapterPath("Fieldbook", "Books/The Algorithm Design Manual", "05 - Graph traversal.md")).toBe(
      "Fieldbook/Books/The Algorithm Design Manual/05 - Graph traversal.md",
    );
  });

  it("suggests from the selected mark over the visible page and clears overrides on context change", () => {
    const mark = chooseChapterTarget(chapters, { visiblePage: 180, selectedMarkPage: 142 });
    expect(mark).toMatchObject({
      chapter: chapters[1],
      page: 142,
      source: "mark",
      manual: false,
    });
    const cleared = chooseChapterTarget(chapters, { visiblePage: 180, selectedMarkPage: null });
    expect(cleared).toMatchObject({
      chapter: chapters[2],
      page: 180,
      source: "page",
      manual: false,
    });
    const contextKey = handoffContextKey(180, 142);
    const override = { filename: "04 - Sorting and searching.md", contextKey };
    expect(
      chooseChapterTarget(chapters, {
        visiblePage: 180,
        selectedMarkPage: 142,
        override,
      }),
    ).toMatchObject({ chapter: chapters[0], source: "override" });
    // A changed selected mark invalidates the override.
    expect(
      chooseChapterTarget(chapters, {
        visiblePage: 180,
        selectedMarkPage: null,
        override,
      }),
    ).toMatchObject({ chapter: chapters[2], source: "page" });
    // A changed visible context also invalidates it.
    expect(
      chooseChapterTarget(chapters, {
        visiblePage: 181,
        selectedMarkPage: 142,
        override,
      }),
    ).toMatchObject({ chapter: chapters[1], source: "mark" });
  });

  it("maps front matter, gaps and absent outlines to manual setup", () => {
    expect(chooseChapterTarget(chapters, { visiblePage: 40 }).manual).toBe(true);
    const gapped = [chapters[0], chapters[2]];
    expect(chooseChapterTarget(gapped, { visiblePage: 150 })).toMatchObject({
      chapter: null,
      page: 150,
      source: "unmapped",
      manual: true,
    });
    expect(inferChapters([], 220).status).toBe("needs-manual");
    expect(unmappedPageRanges(chapters, 220)).toEqual([{ first_page: 1, last_page: 96 }]);
    expect(unmappedPageRanges(chapters.slice(0, 1), 220)).toEqual([
      { first_page: 1, last_page: 96 },
      { first_page: 125, last_page: 220 },
    ]);
  });

  it("does not guess when parts above chapters create multiple levels", () => {
    const withParts: TocEntry[] = [
      {
        id: "0",
        title: "Part I",
        page: 1,
        depth: 0,
        children: [
          { id: "0.0", title: "1 One", page: 3, depth: 1, children: [] },
          { id: "0.1", title: "2 Two", page: 50, depth: 1, children: [] },
        ],
      },
      {
        id: "1",
        title: "Part II",
        page: 100,
        depth: 0,
        children: [{ id: "1.0", title: "3 Three", page: 101, depth: 1, children: [] }],
      },
    ];
    expect(chapterLevels(withParts).map((l) => [l.depth, l.withPage])).toEqual([
      [0, 2],
      [1, 3],
    ]);
    expect(suggestChapterDepth(withParts)).toBeNull();
    const ambiguous = inferChapters(withParts, 220);
    expect(ambiguous.status).toBe("needs-level");
    expect(ambiguous.levels.length).toBe(2);
    const explicit = inferChapters(withParts, 220, 1);
    expect(explicit.status).toBe("ok");
    expect(explicit.chapters.map((c) => c.filename)).toEqual([
      "01 - One.md",
      "02 - Two.md",
      "03 - Three.md",
    ]);
  });

  it("does not bridge unresolved, duplicate or contradictory boundaries", () => {
    const unresolved: TocEntry[] = [
      { id: "0", title: "4 Four", page: 97, depth: 0, children: [] },
      { id: "1", title: "5 Five", page: 125, depth: 0, children: [] },
      { id: "2", title: "6 Six", page: null, depth: 0, children: [] },
    ];
    const missing = inferChapters(unresolved, 220);
    expect(missing.status).toBe("needs-manual");
    expect(missing.reason).toContain("Unresolved outline page");
    expect(missing.chapters[1].last_page).toBeNull();

    const duplicate: TocEntry[] = [
      { id: "0", title: "4 Four", page: 97, depth: 0, children: [] },
      { id: "1", title: "5 Five", page: 125, depth: 0, children: [] },
      { id: "2", title: "6 Six", page: 125, depth: 0, children: [] },
    ];
    const duplicateResult = inferChapters(duplicate, 220);
    expect(duplicateResult.status).toBe("needs-manual");
    expect(duplicateResult.reason).toContain("Duplicate outline destination");

    const backward: TocEntry[] = [
      { id: "0", title: "4 Four", page: 125, depth: 0, children: [] },
      { id: "1", title: "5 Five", page: 97, depth: 0, children: [] },
    ];
    const backwardResult = inferChapters(backward, 220);
    expect(backwardResult.status).toBe("needs-manual");
    expect(backwardResult.reason).toContain("contradictory");
  });

  it("cleans chapter filenames, avoids repeated numbers, and flags empty or colliding names", () => {
    expect(suggestChapterFilename("Chapter 4: Sorting and searching", 9)).toBe(
      "04 - Sorting and searching.md",
    );
    expect(suggestChapterFilename("5 5 Graph traversal", 9)).toBe(
      "05 - Graph traversal.md",
    );
    expect(suggestChapterFilename("Chapter 5")).toBeNull();
    expect(suggestChapterFilename("6: Weighted graphs.md", 9)).toBe(
      "06 - Weighted graphs.md",
    );
    expect(suggestChapterFilename("第五章 图", 5)).toBe("05 - 第五章 图.md");
    expect(suggestChapterFilename("4 A/B: test", 1)).toBe("04 - A B test.md");

    const colliding: TocEntry[] = [
      { id: "0", title: "4 Same title", page: 10, depth: 0, children: [] },
      { id: "1", title: "4 Same title", page: 20, depth: 0, children: [] },
    ];
    const result = inferChapters(colliding, 40);
    expect(result.status).toBe("needs-manual");
    expect(result.reason).toContain("Duplicate suggested filename");
  });

  it("keeps saved mapping when new inference conflicts", () => {
    const saved: BookFolderMapping = {
      vault: "Fieldbook",
      folder: "Books/The Algorithm Design Manual",
      chapters: [{ first_page: 97, last_page: 220, filename: "old.md" }],
    };
    const same = reconcileChapterMapping(saved, {
      vault: "Fieldbook",
      folder: "Books/The Algorithm Design Manual",
      chapters: saved.chapters,
    });
    expect(same.requiresReview).toBe(false);
    expect(same.mapping).toEqual(saved);
    const conflicting = reconcileChapterMapping(saved, {
      vault: "Fieldbook",
      folder: "Books/The Algorithm Design Manual",
      chapters: chapters,
    });
    expect(conflicting.requiresReview).toBe(true);
    expect(conflicting.mapping).toEqual(saved);
    expect(conflicting.conflicts.length).toBeGreaterThan(0);
    expect(reconcileChapterMapping(null, {
      vault: "Fieldbook",
      folder: "Books/The Algorithm Design Manual",
      chapters,
    }).mapping?.chapters).toEqual(chapters);
  });
});

describe("book folder validation", () => {
  const valid: BookFolderMapping = {
    vault: "Fieldbook",
    folder: "Books/The Algorithm Design Manual",
    chapters: [
      { first_page: 125, last_page: 170, filename: "05 - Graph traversal.md" },
      { first_page: 171, last_page: 220, filename: "06 - Weighted graphs.md" },
    ],
  };

  it("accepts valid mappings with spaces, symbols and Unicode", () => {
    expect(validateBookFolderMapping(valid, 220)).toEqual([]);
    expect(
      validateBookFolderMapping(
        {
          vault: "My Vault & Notes",
          folder: "Books/Algorithm #1",
          chapters: [
            { first_page: 1, last_page: 1, filename: "第五章 图 & 表 % .md" },
          ],
        },
        null,
      ),
    ).toEqual([]);
    expect(
      validateBookFolderMapping({ vault: "Fieldbook", folder: "Books", chapters: [] }, 220),
    ).toEqual([]);
  });

  it("rejects unsafe vault, folder and filename values", () => {
    expect(validateBookFolderMapping({ ...valid, vault: " " })[0]).toMatch(/vault/i);
    expect(validateBookFolderMapping({ ...valid, vault: "a/b" })[0]).toMatch(/vault/i);
    for (const folder of ["", "/abs", "Books/", "Books//Sub", "Books/../Sub", "Books/./Sub", "Books\\Sub", "Books/\nSub"]) {
      expect(validateBookFolderMapping({ ...valid, folder }).length, folder).toBeGreaterThan(0);
    }
    for (const filename of ["", "note", ".md", "a/b.md", "a\\b.md", "..md", "bad\n.md"]) {
      expect(
        validateBookFolderMapping({
          ...valid,
          chapters: [{ first_page: 1, last_page: 1, filename }],
        }).length,
        filename,
      ).toBeGreaterThan(0);
    }
  });

  it("rejects invalid page bounds, duplicates and overlaps", () => {
    expect(
      validateBookFolderMapping({
        ...valid,
        chapters: [{ first_page: 0, last_page: 1, filename: "a.md" }],
      })[0],
    ).toMatch(/first_page/i);
    expect(
      validateBookFolderMapping({
        ...valid,
        chapters: [{ first_page: 5, last_page: 4, filename: "a.md" }],
      })[0],
    ).toMatch(/last_page/i);
    expect(
      validateBookFolderMapping({
        ...valid,
        chapters: [{ first_page: 1, last_page: 221, filename: "a.md" }],
      }, 220)[0],
    ).toMatch(/exceeds/i);
    expect(
      validateBookFolderMapping({
        ...valid,
        chapters: [
          { first_page: 10, last_page: 20, filename: "a.md" },
          { first_page: 10, last_page: 25, filename: "b.md" },
        ],
      })[0],
    ).toMatch(/duplicate chapter start/i);
    expect(
      validateBookFolderMapping({
        ...valid,
        chapters: [
          { first_page: 10, last_page: 20, filename: "a.md" },
          { first_page: 21, last_page: 30, filename: "a.md" },
        ],
      })[0],
    ).toMatch(/duplicate chapter filename/i);
    expect(
      validateBookFolderMapping({
        ...valid,
        chapters: [
          { first_page: 10, last_page: 30, filename: "a.md" },
          { first_page: 20, last_page: 40, filename: "b.md" },
        ],
      })[0],
    ).toMatch(/overlap/i);
  });
});
