import { describe, expect, it } from "vitest";
import { documentAction, readingProgressPercent } from "./document";

const state = (page: number, offset = 0) => ({
  page,
  offset,
  zoom: null,
  updated_ms: 1,
});

describe("documentAction", () => {
  it("offers Open for an untouched document", () => {
    expect(documentAction({ missing: false, read_state: null })).toEqual({
      kind: "open",
      label: "Open",
    });
  });

  it("offers Continue on the saved page", () => {
    expect(documentAction({ missing: false, read_state: state(142) })).toEqual({
      kind: "continue",
      label: "Continue on page 142",
    });
  });

  it("reports Missing even when progress exists, without an open action", () => {
    const action = documentAction({ missing: true, read_state: state(142) });
    expect(action).toEqual({ kind: "missing", label: "File missing" });
  });
});

describe("readingProgressPercent", () => {
  it("computes bounded progress from page and total pages", () => {
    expect(readingProgressPercent({ pages: 10, read_state: state(5) })).toBe(50);
    expect(readingProgressPercent({ pages: 10, read_state: state(12) })).toBe(100);
    expect(readingProgressPercent({ pages: 10, read_state: state(0) })).toBeNull();
    expect(readingProgressPercent({ pages: null, read_state: state(5) })).toBeNull();
  });
});
