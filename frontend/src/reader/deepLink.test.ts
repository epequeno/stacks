import { describe, expect, it } from "vitest";
import { parseDeepLinkPage } from "./deepLink";

describe("reader deep-link page parsing", () => {
  it("reads a positive integer page query", () => {
    expect(parseDeepLinkPage("?page=287")).toBe(287);
    expect(parseDeepLinkPage("?foo=1&page=12")).toBe(12);
  });

  it("ignores missing, malformed and out-of-range values", () => {
    for (const search of ["", "?page=", "?page=0", "?page=-2", "?page=1.5", "?page=abc"]) {
      expect(parseDeepLinkPage(search)).toBeNull();
    }
  });
});
