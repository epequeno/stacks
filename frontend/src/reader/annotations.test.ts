import { describe, expect, it } from "vitest";
import type { Annotation } from "../types";
import {
  annotationFilterCounts,
  attachedNoteFor,
  filterAnnotations,
  jumpTarget,
  sortAnnotations,
} from "./annotations";

function ann(overrides: Partial<Annotation> = {}): Annotation {
  return {
    id: 1,
    doc_id: 1,
    kind: "highlight",
    page: 2,
    quads: [[1, 2, 3, 4]],
    color: "yellow",
    text: "excerpt",
    anchor_x: null,
    anchor_y: null,
    parent_id: null,
    created_ms: 1,
    updated_ms: 1,
    ...overrides,
  };
}

describe("annotation filters and counts", () => {
  const list = [
    ann({ id: 1, kind: "highlight", page: 1, created_ms: 20 }),
    ann({ id: 2, kind: "note", page: 3, created_ms: 10, text: "note" }),
    ann({ id: 3, kind: "bookmark", page: 2, created_ms: 5, text: "mark" }),
    ann({ id: 4, kind: "highlight", page: 4, created_ms: 30 }),
    ann({ id: 5, kind: "note", page: 1, created_ms: 40, text: "another" }),
  ];

  it("counts every filter independently", () => {
    expect(annotationFilterCounts(list)).toEqual({
      all: 5,
      highlights: 2,
      notes: 2,
      bookmarks: 1,
    });
  });

  it("filters without changing order", () => {
    expect(filterAnnotations(list, "all").map((a) => a.id)).toEqual([
      1, 2, 3, 4, 5,
    ]);
    expect(filterAnnotations(list, "highlights").map((a) => a.id)).toEqual([
      1, 4,
    ]);
    expect(filterAnnotations(list, "notes").map((a) => a.id)).toEqual([2, 5]);
    expect(filterAnnotations(list, "bookmarks").map((a) => a.id)).toEqual([3]);
  });

  it("sorts by page, creation time and id", () => {
    expect(sortAnnotations(list).map((a) => a.id)).toEqual([1, 5, 3, 2, 4]);
  });
});

describe("explicit parent highlight links", () => {
  const highlight = ann({ id: 10, kind: "highlight", page: 2, quads: [[1, 2, 3, 4]] });
  const samePositionButDetached = ann({
    id: 11,
    kind: "note",
    page: 2,
    text: "old coordinate match",
    anchor_x: 1,
    anchor_y: 4,
    parent_id: null,
  });
  const attached = ann({
    id: 12,
    kind: "note",
    page: 2,
    text: "attached note",
    anchor_x: 1,
    anchor_y: 4,
    parent_id: 10,
  });
  const otherParent = ann({
    id: 13,
    kind: "note",
    page: 2,
    text: "other parent",
    parent_id: 99,
  });
  const all = [highlight, samePositionButDetached, attached, otherParent];

  it("matches attached notes by parent_id only, not coordinates", () => {
    expect(attachedNoteFor(highlight, all)?.id).toBe(12);
    expect(attachedNoteFor({ ...highlight, id: 55 }, all)).toBeUndefined();
  });

  it("jumps a parented note to its highlight and detached notes to themselves", () => {
    expect(jumpTarget(attached, all).id).toBe(10);
    expect(jumpTarget(samePositionButDetached, all).id).toBe(11);
    expect(jumpTarget(otherParent, all).id).toBe(13);
    expect(jumpTarget(highlight, all).id).toBe(10);
  });
});
