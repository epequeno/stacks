import { describe, expect, it } from "vitest";
import { buildSubjectTree, subjectAncestors } from "./subjects";

describe("buildSubjectTree", () => {
  it("nests cumulative folder counts under their parent subjects", () => {
    const tree = buildSubjectTree([
      { path: "computing", count: 12 },
      { path: "computing/algorithms", count: 5 },
      { path: "computing/algorithms/graphs", count: 2 },
      { path: "computing/systems", count: 4 },
      { path: "history", count: 3 },
    ]);
    expect(tree).toEqual([
      {
        path: "computing",
        name: "computing",
        count: 12,
        children: [
          {
            path: "computing/algorithms",
            name: "algorithms",
            count: 5,
            children: [
              { path: "computing/algorithms/graphs", name: "graphs", count: 2, children: [] },
            ],
          },
          { path: "computing/systems", name: "systems", count: 4, children: [] },
        ],
      },
      { path: "history", name: "history", count: 3, children: [] },
    ]);
  });

  it("creates missing intermediate parents and sorts siblings case-insensitively", () => {
    const tree = buildSubjectTree([
      { path: "science/biology/plants", count: 3 },
      { path: "Science/Physics", count: 4 },
      { path: "", count: 99 },
    ]);
    expect(tree).toEqual([
      {
        path: "Science",
        name: "Science",
        count: null,
        children: [{ path: "Science/Physics", name: "Physics", count: 4, children: [] }],
      },
      {
        path: "science",
        name: "science",
        count: null,
        children: [
          {
            path: "science/biology",
            name: "biology",
            count: null,
            children: [
              { path: "science/biology/plants", name: "plants", count: 3, children: [] },
            ],
          },
        ],
      },
    ]);
  });

  it("preserves names with punctuation and ignores duplicate slash segments", () => {
    const tree = buildSubjectTree([{ path: "C++//a & b", count: 2 }]);
    expect(tree[0].children[0]).toMatchObject({
      path: "C++/a & b",
      name: "a & b",
      count: 2,
    });
  });
});

describe("subjectAncestors", () => {
  it("returns parent paths from the root down, excluding the subject itself", () => {
    expect(subjectAncestors("computing/algorithms/graphs")).toEqual([
      "computing",
      "computing/algorithms",
    ]);
    expect(subjectAncestors("computing")).toEqual([]);
    expect(subjectAncestors("")).toEqual([]);
  });
});
