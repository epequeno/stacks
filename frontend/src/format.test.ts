import { describe, expect, it } from "vitest";
import {
  displayTitle,
  eventDetailText,
  filenameStem,
  formatBytes,
  groupByDay,
  kindLabel,
} from "./format";

describe("format helpers", () => {
  it("falls back to filename stem when title is missing", () => {
    expect(filenameStem("math/algebra/Linear Algebra.pdf")).toBe("Linear Algebra");
    expect(displayTitle(null, "a/b/The Book.pdf")).toBe("The Book");
    expect(displayTitle("  ", "a/b/The Book.pdf")).toBe("The Book");
    expect(displayTitle("Real Title", "a/b/ignored.pdf")).toBe("Real Title");
  });

  it("ignores filename, ISBN, and untitled PDF metadata", () => {
    const path = "math/general-math/Tao - Solving Mathematical Problems (2006).pdf";
    expect(displayTitle("0199205612.pdf", path)).toBe(
      "Tao - Solving Mathematical Problems (2006)",
    );
    expect(displayTitle("978-0-19-920561-2", path)).toBe(
      "Tao - Solving Mathematical Problems (2006)",
    );
    expect(displayTitle("Untitled", path)).toBe("Tao - Solving Mathematical Problems (2006)");
    expect(displayTitle("Operating.PDF", path)).toBe("Tao - Solving Mathematical Problems (2006)");
    expect(displayTitle("Text.djvu", path)).toBe("Tao - Solving Mathematical Problems (2006)");
    expect(displayTitle("A Real Book: Subtitle", path)).toBe("A Real Book: Subtitle");
  });

  it("formats byte sizes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(100 * 1024 * 1024)).toBe("100 MB");
  });

  it("groups consecutive events by local day", () => {
    const day1 = new Date(2026, 0, 10, 9, 0).getTime();
    const day2 = new Date(2026, 0, 11, 9, 0).getTime();
    const groups = groupByDay([
      { id: 1, ts_ms: day2 + 1000 },
      { id: 2, ts_ms: day2 },
      { id: 3, ts_ms: day1 },
    ]);
    expect(groups.map((g) => g.events.length)).toEqual([2, 1]);
  });

  it("describes move and progress event details", () => {
    expect(kindLabel("moved")).toBe("Moved");
    expect(
      eventDetailText({
        id: 1,
        doc_id: 1,
        kind: "moved",
        ts_ms: 1,
        detail: { from: "a.pdf", to: "b.pdf" },
      }),
    ).toBe("from a.pdf to b.pdf");
    expect(
      eventDetailText({
        id: 1,
        doc_id: 1,
        kind: "progress",
        ts_ms: 1,
        detail: { page: 42 },
      }),
    ).toBe("page 42");
  });
});
