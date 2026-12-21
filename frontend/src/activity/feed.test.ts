import { describe, expect, it } from "vitest";
import type { ActivityEvent } from "../types";
import { filterEventsByKind, mergeEvents, nextEventCursor } from "./feed";

const make = (id: number, ts_ms: number, kind = "progress"): ActivityEvent => ({
  id,
  doc_id: 7,
  doc_title: "Book",
  kind,
  ts_ms,
  detail: null,
});

describe("mergeEvents", () => {
  it("deduplicates by id and orders newest timestamp then highest id first", () => {
    const existing = [make(5, 2_000), make(3, 1_000), make(1, 1_000)];
    const incoming = [make(5, 2_000), make(4, 2_000), make(2, 1_000)];
    expect(mergeEvents(existing, incoming).map((e) => e.id)).toEqual([5, 4, 3, 2, 1]);
  });

  it("keeps all rows from an older page", () => {
    const existing = [make(9, 2_000), make(8, 1_500)];
    const incoming = [make(7, 1_000), make(6, 1_000)];
    expect(mergeEvents(existing, incoming).map((e) => e.id)).toEqual([9, 8, 7, 6]);
  });
});

describe("nextEventCursor", () => {
  it("uses both timestamp and id from the oldest loaded row", () => {
    const events = [make(9, 2_000), make(4, 1_000), make(2, 1_000)];
    expect(nextEventCursor(events)).toEqual({ before_ms: 1_000, before_id: 2 });
    expect(nextEventCursor([])).toBeNull();
  });
});

describe("filterEventsByKind", () => {
  const events = [make(3, 2_000, "progress"), make(2, 1_000, "moved")];
  it("returns all rows for all and matches only the requested kind", () => {
    expect(filterEventsByKind(events, "all")).toHaveLength(2);
    expect(filterEventsByKind(events, "moved").map((e) => e.id)).toEqual([2]);
    expect(filterEventsByKind(events, "deleted")).toEqual([]);
  });
});
