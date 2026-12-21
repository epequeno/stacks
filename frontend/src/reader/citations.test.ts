import { describe, expect, it } from "vitest";
import type { Annotation } from "../types";
import {
  annotationCitation,
  buildCitationMarkdown,
  buildCitationPath,
  buildCitationUrl,
  citationOriginForPort,
  isValidCitationHash,
  parseCitationSearch,
  validateCitationPage,
} from "./citations";

const hash = "a".repeat(64);
const origin = "http://127.0.0.1:7766";

function ann(overrides: Partial<Annotation>): Annotation {
  return {
    id: 1,
    doc_id: 1,
    kind: "highlight",
    page: 142,
    quads: null,
    color: "yellow",
    text: "quote",
    anchor_x: null,
    anchor_y: null,
    parent_id: null,
    created_ms: 1,
    updated_ms: 1,
    ...overrides,
  };
}

describe("citation links", () => {
  it("validates hashes and parses page plus optional point pairs", () => {
    expect(isValidCitationHash(hash)).toBe(true);
    expect(isValidCitationHash("A".repeat(64))).toBe(true);
    expect(isValidCitationHash("a".repeat(63))).toBe(false);
    expect(isValidCitationHash("g".repeat(64))).toBe(false);

    expect(parseCitationSearch("?page=142&x=72.5&y=700")).toEqual({
      page: 142,
      point: { x: 72.5, y: 700 },
      error: null,
    });
    expect(parseCitationSearch("?page=142")).toEqual({
      page: 142,
      point: null,
      error: null,
    });
    expect(parseCitationSearch("?page=142&x=72.5")).toMatchObject({
      page: 142,
      point: null,
      error: null,
    });
    expect(parseCitationSearch("?page=142&x=72.5&y=NaN")).toMatchObject({
      page: 142,
      point: null,
      error: null,
    });
    for (const search of ["", "?page=", "?page=0", "?page=1.5", "?page=abc"]) {
      const parsed = parseCitationSearch(search);
      expect(parsed.page, search).toBeNull();
      expect(parsed.error, search).toBeTruthy();
    }
  });

  it("rejects out-of-range pages when the edition count is known", () => {
    expect(validateCitationPage(142, 220)).toBeNull();
    expect(validateCitationPage(1, 1)).toBeNull();
    expect(validateCitationPage(142, null)).toBeNull();
    expect(validateCitationPage(221, 220)).toContain("220");
    expect(validateCitationPage(0, 220)).toContain("invalid");
  });

  it("normalizes the first quad or uses the bookmark anchor point", () => {
    expect(
      annotationCitation(
        ann({ quads: [[50, 40, 10, 20], [1, 2, 3, 4]] }),
      ),
    ).toEqual({ page: 142, point: { x: 10, y: 40 } });
    expect(
      annotationCitation(ann({ kind: "bookmark", quads: null, anchor_x: 0, anchor_y: 300 })),
    ).toEqual({ page: 142, point: { x: 0, y: 300 } });
    expect(
      annotationCitation(ann({ quads: [[1, 2, 3, 4]], anchor_x: 5, anchor_y: 6 })),
    ).toEqual({ page: 142, point: { x: 1, y: 4 } });
    expect(annotationCitation(ann({ quads: null, anchor_x: 4, anchor_y: null }))).toEqual({
      page: 142,
      point: null,
    });
    expect(annotationCitation(ann({ page: 0 }))).toBeNull();
  });

  it("builds loopback URLs from only hash, page and point", () => {
    expect(citationOriginForPort(7766)).toBe(origin);
    expect(citationOriginForPort(0)).toBeNull();
    expect(citationOriginForPort(null)).toBeNull();
    expect(buildCitationPath(hash, 142, null)).toBe(
      `/read/by-hash/${hash}?page=142`,
    );
    expect(buildCitationPath(hash, 142, { x: 72.5, y: 700 })).toBe(
      `/read/by-hash/${hash}?page=142&x=72.5&y=700`,
    );
    expect(buildCitationUrl(origin, hash, 142, null)).toBe(
      `http://127.0.0.1:7766/read/by-hash/${hash}?page=142`,
    );
    expect(buildCitationUrl(`${origin}/`, hash, 142, { x: 10, y: 20 })).toBe(
      `http://127.0.0.1:7766/read/by-hash/${hash}?page=142&x=10&y=20`,
    );
    const url = buildCitationUrl(origin, hash, 142, { x: 1, y: 2 });
    expect(url).not.toContain("vault");
    expect(url).not.toContain("annotation");
    expect(url).not.toContain("note");
  });
});

describe("citation Markdown", () => {
  const base = {
    quote: "Line one\n\nLine [two] \\ *bold*",
    bookTitle: "Book [1] \\ Title",
    page: 142,
    hash,
    origin,
    point: { x: 72.5, y: 700 },
    note: "A private note [kept] *literal*",
    includeNote: false,
  };

  it("quotes every line, escapes book text and links title and page", () => {
    expect(buildCitationMarkdown(base)).toBe(
      [
        "> Line one",
        ">",
        "> Line \\[two\\] \\\\ \\*bold\\*",
        "",
        `[Book \\[1\\] \\\\ Title, p. 142](${origin}/read/by-hash/${hash}?page=142&x=72.5&y=700)`,
      ].join("\n"),
    );
  });

  it("includes only the explicitly requested note and is repeatable", () => {
    const withNote = buildCitationMarkdown({ ...base, includeNote: true });
    expect(withNote).toContain("> Line \\[two\\]");
    expect(withNote).toContain(
      "A private note [kept] *literal*",
    );
    expect(withNote.indexOf("A private note")).toBeGreaterThan(withNote.indexOf("> Line"));
    expect(withNote.indexOf("A private note")).toBeLessThan(withNote.indexOf("[Book"));
    expect(buildCitationMarkdown({ ...base, includeNote: true })).toBe(withNote);
    expect(buildCitationMarkdown({ ...base, note: "   ", includeNote: true })).toBe(
      buildCitationMarkdown(base),
    );
  });

  it("uses page-only URLs and preserves Unicode", () => {
    const markdown = buildCitationMarkdown({
      ...base,
      quote: "第五章 图\n\n— explanation",
      bookTitle: "算法设计 手册",
      point: null,
    });
    expect(markdown).toContain("> 第五章 图");
    expect(markdown).toContain(">\n> — explanation");
    expect(markdown).toContain(`[算法设计 手册, p. 142](${origin}/read/by-hash/${hash}?page=142)`);
  });
});
