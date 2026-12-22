import { describe, expect, it } from "vitest";
import { readerContextLabel, readerFocus } from "./readerAsk";

describe("reader AI focus helpers", () => {
  it("uses the current page when there is no selection", () => {
    expect(readerFocus(null, 12)).toEqual({ page: 12 });
    expect(readerContextLabel(null, 12)).toBe("Page 12");
  });

  it("uses the selected passage and its page when present", () => {
    expect(readerFocus({ page: 4, text: "  selected passage  " }, 12)).toEqual({
      page: 4,
      selected_text: "selected passage",
    });
    expect(readerContextLabel({ page: 4, text: "selected passage" }, 12)).toBe(
      "Selected passage · page 4",
    );
  });

  it("falls back to the current page for blank selections", () => {
    expect(readerFocus({ page: 4, text: "   " }, 12)).toEqual({ page: 12 });
    expect(readerContextLabel({ page: 4, text: "   " }, 12)).toBe("Page 12");
  });
});
