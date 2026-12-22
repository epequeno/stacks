import { describe, expect, it } from "vitest";
import {
  DEFAULT_LIBRARY_QUERY,
  libraryHref,
  parseLibraryQuery,
  updateLibrarySearch,
  type LibraryQuery,
} from "./query";

describe("parseLibraryQuery", () => {
  it("uses grid, recently modified, all books defaults", () => {
    expect(parseLibraryQuery(new URLSearchParams())).toEqual(DEFAULT_LIBRARY_QUERY);
  });

  it("accepts the shelf filter and round-trips it", () => {
    const search = updateLibrarySearch(new URLSearchParams(), { filter: "shelf" });
    expect(parseLibraryQuery(new URLSearchParams(search)).filter).toBe("shelf");
    const cleared = updateLibrarySearch(new URLSearchParams(search), { filter: "all" });
    expect(cleared).toBe("");
  });

  it("falls back for unknown options and invalid document selections", () => {
    const qs = new URLSearchParams(
      "sort=bogus&filter=finished&view=cards&selected=not-a-number",
    );
    expect(parseLibraryQuery(qs)).toEqual(DEFAULT_LIBRARY_QUERY);
    for (const bad of ["0", "-3", "1.5", "12abc", "", "9007199254740992"]) {
      expect(parseLibraryQuery(new URLSearchParams({ selected: bad })).selected).toBeNull();
    }
  });

  it("parses valid options, encoded subjects and a selected document", () => {
    const query = parseLibraryQuery(
      new URLSearchParams({
        q: "  graph & trees  ",
        dir: "computing/algorithms & data",
        filter: "unread",
        sort: "title",
        view: "grid",
        selected: "142",
      }),
    );
    expect(query).toEqual({
      q: "graph & trees",
      dir: "computing/algorithms & data",
      filter: "unread",
      sort: "title",
      view: "grid",
      selected: 142,
    });
  });

  it("does not mutate the supplied parameters", () => {
    const qs = new URLSearchParams("sort=title&selected=7");
    parseLibraryQuery(qs);
    expect(qs.toString()).toBe("sort=title&selected=7");
  });
});

describe("updateLibrarySearch", () => {
  const base = new URLSearchParams(
    "q=queue&dir=algorithms&filter=unread&sort=title&selected=7&view=grid&tab=notes",
  );

  it("keeps filters, selection and unrelated keys when switching view", () => {
    const next = new URLSearchParams(updateLibrarySearch(base, { view: "list" }));
    expect(next.get("view")).toBe("list");
    expect(next.get("q")).toBe("queue");
    expect(next.get("dir")).toBe("algorithms");
    expect(next.get("filter")).toBe("unread");
    expect(next.get("sort")).toBe("title");
    expect(next.get("selected")).toBe("7");
    expect(next.get("tab")).toBe("notes");
  });

  it("omits default grid and keeps explicit list without mutating input", () => {
    expect(updateLibrarySearch(base, { filter: "all", sort: "recent_modified", view: "grid" })).toBe(
      "q=queue&dir=algorithms&selected=7&tab=notes",
    );
    expect(updateLibrarySearch(new URLSearchParams(), { view: "list" })).toBe("view=list");
    expect(base.get("filter")).toBe("unread");
    expect(updateLibrarySearch(base, { q: "" })).not.toContain("q=");
  });

  it("encodes round-trippable subject and search values", () => {
    const patch = { q: "C++ & #1", dir: "computing/a&b#c" };
    const search = updateLibrarySearch(new URLSearchParams(), patch);
    const parsed = parseLibraryQuery(new URLSearchParams(search));
    expect(parsed.q).toBe(patch.q);
    expect(parsed.dir).toBe(patch.dir);
  });

  it("round-trips a selected document and removes it with null", () => {
    const selected = new URLSearchParams(updateLibrarySearch(base, { selected: 31 }));
    expect(parseLibraryQuery(selected).selected).toBe(31);
    const cleared = new URLSearchParams(updateLibrarySearch(selected, { selected: null }));
    expect(parseLibraryQuery(cleared).selected).toBeNull();
  });

  it("ignores an invalid selection value at runtime", () => {
    const next = new URLSearchParams(
      updateLibrarySearch(base, { selected: Number.NaN }),
    );
    expect(next.get("selected")).toBeNull();
  });
});

describe("libraryHref", () => {
  const query: LibraryQuery = {
    q: "queue",
    dir: "computing/algorithms",
    filter: "unread",
    sort: "title",
    view: "grid",
    selected: 7,
  };

  it("builds an href that preserves unrelated parameters", () => {
    const href = libraryHref("/", "?ref=activity&keep=yes", {
      ...query,
      q: "graph & trees",
      selected: null,
    });
    const url = new URL(href, "http://localhost");
    expect(url.pathname).toBe("/");
    expect(parseLibraryQuery(url.searchParams)).toEqual({
      ...query,
      q: "graph & trees",
      selected: null,
    });
    expect(url.searchParams.get("ref")).toBe("activity");
    expect(url.searchParams.get("keep")).toBe("yes");
  });

  it("returns a bare path when the resulting query is empty", () => {
    expect(
      libraryHref("/", "?view=grid&filter=unread&selected=7", {
        q: null,
        dir: null,
        filter: "all",
        sort: "recent_modified",
        view: "grid",
        selected: null,
      }),
    ).toBe("/");
  });
});
