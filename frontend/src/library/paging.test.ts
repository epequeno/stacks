import { describe, expect, it } from "vitest";
import {
  appendPageForQuery,
  appendUniqueById,
  finishLoadedWindow,
  scrollOffsetForAnchor,
  windowFetchSizes,
} from "./paging";

describe("windowFetchSizes", () => {
  it("fetches a sentinel row after the loaded window", () => {
    expect(windowFetchSizes(60)).toEqual([61]);
    expect(windowFetchSizes(0)).toEqual([1]);
  });

  it("chunks windows above the API page cap without truncating loaded rows", () => {
    expect(windowFetchSizes(500)).toEqual([500, 1]);
    expect(windowFetchSizes(650)).toEqual([500, 151]);
    expect(windowFetchSizes(1200)).toEqual([500, 500, 201]);
  });
});

describe("finishLoadedWindow", () => {
  const rows = Array.from({ length: 651 }, (_, i) => i);

  it("slices the sentinel and reports whether more rows exist", () => {
    expect(finishLoadedWindow(rows, 650)).toEqual({
      items: rows.slice(0, 650),
      hasMore: true,
    });
    expect(finishLoadedWindow(rows.slice(0, 650), 650)).toEqual({
      items: rows.slice(0, 650),
      hasMore: false,
    });
    expect(finishLoadedWindow(rows.slice(0, 60), 60).hasMore).toBe(false);
    expect(finishLoadedWindow(rows.slice(0, 61), 60).hasMore).toBe(true);
  });
});

describe("appendUniqueById", () => {
  it("appends incoming rows while dropping duplicate ids and preserving order", () => {
    const existing = [
      { id: 1, name: "a" },
      { id: 2, name: "b" },
    ];
    const incoming = [
      { id: 2, name: "b-again" },
      { id: 3, name: "c" },
      { id: 3, name: "c-again" },
    ];
    expect(appendUniqueById(existing, incoming)).toEqual([
      { id: 1, name: "a" },
      { id: 2, name: "b" },
      { id: 3, name: "c" },
    ]);
    expect(existing).toHaveLength(2);
  });
});

describe("appendPageForQuery", () => {
  it("drops a late page whose query key no longer matches", () => {
    const existing = [{ id: 1 }];
    const late = [{ id: 2 }];
    expect(appendPageForQuery("new", "old", existing, late)).toBe(existing);
    expect(appendPageForQuery("new", "new", existing, late)).toEqual([
      { id: 1 },
      { id: 2 },
    ]);
  });
});

describe("scrollOffsetForAnchor", () => {
  it("offsets scroll by the element delta to keep it visually fixed", () => {
    expect(scrollOffsetForAnchor(200, 150, 1000)).toBe(950);
    expect(scrollOffsetForAnchor(200, 250, 1000)).toBe(1050);
    expect(scrollOffsetForAnchor(200, 200, 1000)).toBe(1000);
  });
});
