import type { LibraryFilter, LibrarySort } from "../types";

export type LibraryView = "list" | "grid";

export interface LibraryQuery {
  q: string;
  dir: string;
  filter: LibraryFilter;
  sort: LibrarySort;
  view: LibraryView;
  selected: number | null;
}

export const DEFAULT_LIBRARY_QUERY: LibraryQuery = {
  q: "",
  dir: "",
  filter: "all",
  sort: "recent_modified",
  view: "grid",
  selected: null,
};

const SORTS: Record<LibrarySort, true> = {
  recent_modified: true,
  recent_read: true,
  title: true,
  added: true,
};
const FILTERS: Record<LibraryFilter, true> = {
  all: true,
  unread: true,
  missing: true,
  shelf: true,
};
const VIEWS: Record<LibraryView, true> = { list: true, grid: true };

function isSort(value: string | null): value is LibrarySort {
  return value != null && Object.hasOwn(SORTS, value);
}
function isFilter(value: string | null): value is LibraryFilter {
  return value != null && Object.hasOwn(FILTERS, value);
}
function isView(value: string | null): value is LibraryView {
  return value != null && Object.hasOwn(VIEWS, value);
}

function parseSelected(raw: string | null): number | null {
  if (!raw || !/^[1-9]\d*$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

export function parseLibraryQuery(params: URLSearchParams): LibraryQuery {
  const sort = params.get("sort");
  const filter = params.get("filter");
  const view = params.get("view");
  return {
    q: (params.get("q") ?? "").trim(),
    dir: params.get("dir") ?? "",
    filter: isFilter(filter) ? filter : DEFAULT_LIBRARY_QUERY.filter,
    sort: isSort(sort) ? sort : DEFAULT_LIBRARY_QUERY.sort,
    view: isView(view) ? view : DEFAULT_LIBRARY_QUERY.view,
    selected: parseSelected(params.get("selected")),
  };
}

export interface LibraryQueryPatch {
  q?: string | null;
  dir?: string | null;
  filter?: LibraryFilter | null;
  sort?: LibrarySort | null;
  view?: LibraryView | null;
  selected?: number | null;
}

function setOrDelete(next: URLSearchParams, key: string, value: string | null) {
  if (value == null || value === "") next.delete(key);
  else next.set(key, value);
}

export function updateLibrarySearch(
  params: URLSearchParams,
  patch: LibraryQueryPatch,
): string {
  const next = new URLSearchParams(params);
  if (patch.q !== undefined) setOrDelete(next, "q", (patch.q ?? "").trim());
  if (patch.dir !== undefined) setOrDelete(next, "dir", patch.dir);
  if (patch.filter !== undefined) {
    setOrDelete(next, "filter", patch.filter === "all" ? null : patch.filter);
  }
  if (patch.sort !== undefined) {
    setOrDelete(next, "sort", patch.sort === "recent_modified" ? null : patch.sort);
  }
  if (patch.view !== undefined) {
    setOrDelete(next, "view", patch.view === "grid" ? null : patch.view);
  }
  if (patch.selected !== undefined) {
    const id = patch.selected;
    setOrDelete(
      next,
      "selected",
      id != null && Number.isSafeInteger(id) && id > 0 ? String(id) : null,
    );
  }
  return next.toString();
}

export function libraryHref(
  pathname: string,
  search: string,
  patch: LibraryQueryPatch,
): string {
  const qs = updateLibrarySearch(new URLSearchParams(search), patch);
  return `${pathname}${qs ? `?${qs}` : ""}`;
}
