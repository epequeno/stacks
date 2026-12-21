export function parseDeepLinkPage(search: string): number | null {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const raw = params.get("page")?.trim();
  if (!raw || !/^\d+$/.test(raw)) return null;
  const page = Number(raw);
  if (!Number.isSafeInteger(page) || page < 1) return null;
  return page;
}
