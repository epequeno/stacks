import type { ActivityEvent, EventCursor } from "../types";

export function mergeEvents(
  existing: ActivityEvent[],
  incoming: ActivityEvent[],
): ActivityEvent[] {
  const byId = new Map<number, ActivityEvent>();
  for (const event of existing) byId.set(event.id, event);
  for (const event of incoming) byId.set(event.id, event);
  return Array.from(byId.values()).sort(
    (a, b) => b.ts_ms - a.ts_ms || b.id - a.id,
  );
}

export function nextEventCursor(events: ActivityEvent[]): EventCursor | null {
  const last = events[events.length - 1];
  return last ? { before_ms: last.ts_ms, before_id: last.id } : null;
}

export function filterEventsByKind(
  events: ActivityEvent[],
  kind: string,
): ActivityEvent[] {
  return kind === "all" ? events : events.filter((event) => event.kind === kind);
}
