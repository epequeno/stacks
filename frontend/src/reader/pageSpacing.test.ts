import { describe, expect, it } from "vitest";
import {
  NORMAL_PAGE_SPACING,
  TIGHT_PAGE_SPACING,
  pageSpacing,
  parseTightPagesPreference,
} from "./pageSpacing";

describe("reader page spacing modes", () => {
  it("uses tight gaps and margins when tight pages are enabled", () => {
    const tight = pageSpacing(true);
    expect(tight).toEqual(TIGHT_PAGE_SPACING);
    expect(tight.gap).toBeLessThan(NORMAL_PAGE_SPACING.gap);
    expect(tight.paddingTop).toBeLessThan(NORMAL_PAGE_SPACING.paddingTop);
    expect(tight.paddingBottom).toBeLessThan(NORMAL_PAGE_SPACING.paddingBottom);
    expect(tight.fitInsetX).toBeLessThan(NORMAL_PAGE_SPACING.fitInsetX);
  });

  it("defaults the tight pages preference on and respects an explicit off", () => {
    expect(parseTightPagesPreference(null)).toBe(true);
    expect(parseTightPagesPreference(undefined)).toBe(true);
    expect(parseTightPagesPreference("true")).toBe(true);
    expect(parseTightPagesPreference("false")).toBe(false);
    expect(parseTightPagesPreference("unexpected")).toBe(true);
  });
});
