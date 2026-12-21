import { describe, expect, it } from "vitest";
import {
  catalogReturnHref,
  matchesReturnLocation,
  parseCatalogReturn,
} from "./returnState";

describe("catalog return state", () => {
  it("parses valid saved return state and rejects malformed entries", () => {
    expect(
      parseCatalogReturn(
        JSON.stringify({
          docId: 12,
          pathname: "/",
          search: "?dir=math&view=grid",
          scrollY: 418,
          loadedCount: 60,
        }),
      ),
    ).toEqual({
      docId: 12,
      pathname: "/",
      search: "?dir=math&view=grid",
      scrollY: 418,
      loadedCount: 60,
    });
    expect(parseCatalogReturn("not json")).toBeNull();
    expect(parseCatalogReturn(JSON.stringify({ docId: 1 }))).toBeNull();
    expect(
      parseCatalogReturn(
        JSON.stringify({
          docId: "1",
          pathname: "/",
          search: "",
          scrollY: 0,
        }),
      ),
    ).toBeNull();
  });

  it("returns to the originating query only for the same document", () => {
    const state = {
      docId: 12,
      pathname: "/",
      search: "?dir=math&view=grid",
      scrollY: 418,
      loadedCount: 60,
    };
    expect(catalogReturnHref(state, 12)).toBe("/?dir=math&view=grid");
    expect(catalogReturnHref(state, 13)).toBe("/");
    expect(catalogReturnHref(null, 12)).toBe("/");
    expect(catalogReturnHref({ ...state, search: "" }, 12)).toBe("/");
  });

  it("matches the current catalog location", () => {
    const state = {
      docId: 12,
      pathname: "/",
      search: "?filter=unread",
      scrollY: 10,
      loadedCount: 60,
    };
    expect(matchesReturnLocation(state, "/", "?filter=unread")).toBe(true);
    expect(matchesReturnLocation(state, "/", "?filter=missing")).toBe(false);
    expect(matchesReturnLocation(null, "/", "?filter=unread")).toBe(false);
  });
});
