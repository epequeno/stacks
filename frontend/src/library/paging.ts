const MAX_API_PAGE = 500;

/** Page sizes needed to reload `targetCount` rows plus one row to detect more. */
export function windowFetchSizes(targetCount: number): number[] {
  let remaining = Math.max(0, Math.floor(targetCount)) + 1;
  const sizes: number[] = [];
  while (remaining > 0) {
    const size = Math.min(MAX_API_PAGE, remaining);
    sizes.push(size);
    remaining -= size;
  }
  return sizes;
}

export function finishLoadedWindow<T>(
  rows: T[],
  targetCount: number,
): { items: T[]; hasMore: boolean } {
  const count = Math.max(0, Math.floor(targetCount));
  return { items: rows.slice(0, count), hasMore: rows.length > count };
}

export function appendUniqueById<T extends { id: number }>(
  existing: T[],
  incoming: T[],
): T[] {
  const seen = new Set(existing.map((item) => item.id));
  const out = [...existing];
  for (const item of incoming) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

export function appendPageForQuery<T extends { id: number }>(
  currentKey: string,
  requestedKey: string,
  existing: T[],
  incoming: T[],
): T[] {
  return currentKey === requestedKey ? appendUniqueById(existing, incoming) : existing;
}

export function scrollOffsetForAnchor(
  beforeTop: number,
  afterTop: number,
  scrollY: number,
): number {
  return scrollY + (afterTop - beforeTop);
}
