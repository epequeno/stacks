export const TIGHT_PAGES_STORAGE_KEY = "book-reader.tight-pages";

export interface PageSpacing {
  gap: number;
  paddingTop: number;
  paddingX: number;
  paddingBottom: number;
  fitInsetX: number;
  fitInsetY: number;
}

export const NORMAL_PAGE_SPACING: PageSpacing = {
  gap: 20,
  paddingTop: 24,
  paddingX: 28,
  paddingBottom: 64,
  fitInsetX: 56,
  fitInsetY: 56,
};

export const TIGHT_PAGE_SPACING: PageSpacing = {
  gap: 2,
  paddingTop: 4,
  paddingX: 12,
  paddingBottom: 24,
  fitInsetX: 24,
  fitInsetY: 28,
};

export function pageSpacing(tight: boolean): PageSpacing {
  return tight ? TIGHT_PAGE_SPACING : NORMAL_PAGE_SPACING;
}

export function parseTightPagesPreference(value: string | null | undefined): boolean {
  return value !== "false";
}
