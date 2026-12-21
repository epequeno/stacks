import { describe, expect, it } from "vitest";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { activeTocEntryId, resolveOutline, tocAncestorIds } from "./toc";

const doc = {
  async getDestination(name: string) {
    if (name === "ch1") return [0];
    if (name === "deep") return [4];
    return null;
  },
  async getPageIndex() {
    throw new Error("unused");
  },
} as unknown as PDFDocumentProxy;

const outline = [
  {
    title: "Part I",
    dest: null,
    items: [
      { title: "Chapter 1", dest: "ch1" },
      {
        title: "Broken branch",
        dest: "missing",
        items: [{ title: "Deep section", dest: "deep" }],
      },
    ],
  },
  {
    title: "Part II",
    dest: [9],
    items: [{ title: "   ", dest: undefined }],
  },
];

describe("resolveOutline", () => {
  it("preserves source order, depth, unresolved entries and children", async () => {
    const tree = await resolveOutline(doc, outline);
    expect(tree.map((e) => e.id)).toEqual(["0", "1"]);
    expect(tree[0]).toMatchObject({
      id: "0",
      title: "Part I",
      page: null,
      depth: 0,
    });
    expect(tree[0].children.map((e) => e.id)).toEqual(["0.0", "0.1"]);
    expect(tree[0].children[0]).toMatchObject({
      title: "Chapter 1",
      page: 1,
      depth: 1,
      children: [],
    });
    expect(tree[0].children[1]).toMatchObject({
      title: "Broken branch",
      page: null,
      depth: 1,
    });
    expect(tree[0].children[1].children[0]).toMatchObject({
      id: "0.1.0",
      title: "Deep section",
      page: 5,
      depth: 2,
    });
    expect(tree[1]).toMatchObject({ title: "Part II", page: 10, depth: 0 });
    expect(tree[1].children[0]).toMatchObject({
      title: "Untitled",
      page: null,
      depth: 1,
    });
  });
});

describe("activeTocEntryId", () => {
  const tree = [
    {
      id: "0",
      title: "Ch 1",
      page: 1,
      depth: 0,
      children: [
        { id: "0.0", title: "Sec 1.1", page: 3, depth: 1, children: [] },
        { id: "0.1", title: "Section 1.2", page: 3, depth: 1, children: [] },
      ],
    },
    { id: "1", title: "Unresolved", page: null, depth: 0, children: [] },
    { id: "2", title: "Ch 2", page: 8, depth: 0, children: [] },
  ];

  it("keeps the last applicable section through page gaps", () => {
    expect(activeTocEntryId(tree, 0)).toBeNull();
    expect(activeTocEntryId(tree, 1)).toBe("0");
    expect(activeTocEntryId(tree, 2)).toBe("0");
    expect(activeTocEntryId(tree, 3)).toBe("0.1");
    expect(activeTocEntryId(tree, 7)).toBe("0.1");
    expect(activeTocEntryId(tree, 8)).toBe("2");
    expect(activeTocEntryId(tree, 99)).toBe("2");
  });

  it("finds branch ancestors for expansion", () => {
    expect(tocAncestorIds(tree, "0.1")).toEqual(["0"]);
    expect(tocAncestorIds(tree, "2")).toEqual([]);
    expect(tocAncestorIds(tree, "missing")).toEqual([]);
  });
});
