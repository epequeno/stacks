export interface CatalogReturnState {
  docId: number;
  pathname: string;
  search: string;
  scrollY: number;
  loadedCount: number;
}

const STORAGE_KEY = "stacks.catalogReturn";

export function parseCatalogReturn(raw: string | null): CatalogReturnState | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.docId !== "number" || !Number.isInteger(v.docId)) return null;
  if (typeof v.pathname !== "string" || typeof v.search !== "string") return null;
  if (typeof v.scrollY !== "number" || !Number.isFinite(v.scrollY) || v.scrollY < 0) {
    return null;
  }
  const loadedCount =
    typeof v.loadedCount === "number" && Number.isFinite(v.loadedCount)
      ? Math.max(0, Math.floor(v.loadedCount))
      : 0;
  return {
    docId: v.docId,
    pathname: v.pathname,
    search: v.search,
    scrollY: v.scrollY,
    loadedCount,
  };
}

export function saveCatalogReturn(state: CatalogReturnState): void {
  if (typeof sessionStorage === "undefined") return;
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage may be unavailable in private or locked-down browser contexts.
  }
}

export function readCatalogReturn(): CatalogReturnState | null {
  if (typeof sessionStorage === "undefined") return null;
  try {
    return parseCatalogReturn(sessionStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

export function catalogReturnHref(
  state: CatalogReturnState | null,
  docId: number,
): string {
  if (!state || state.docId !== docId) return "/";
  return `${state.pathname || "/"}${state.search}`;
}

export function matchesReturnLocation(
  state: CatalogReturnState | null,
  pathname: string,
  search: string,
): boolean {
  return state != null && state.pathname === pathname && state.search === search;
}
