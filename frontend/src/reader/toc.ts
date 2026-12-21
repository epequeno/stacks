import type { PDFDocumentProxy } from "pdfjs-dist";
import { resolveDestPage } from "./pdf";

export interface RawOutlineNode {
  title?: string;
  dest?: string | unknown[] | null;
  items?: RawOutlineNode[];
}

export interface TocEntry {
  id: string;
  title: string;
  page: number | null;
  depth: number;
  children: TocEntry[];
}

export async function resolveOutline(
  doc: PDFDocumentProxy,
  nodes: RawOutlineNode[],
): Promise<TocEntry[]> {
  const walk = async (
    items: RawOutlineNode[],
    depth: number,
    prefix: string,
  ): Promise<TocEntry[]> => {
    const out: TocEntry[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const id = prefix ? `${prefix}.${i}` : String(i);
      let page: number | null = null;
      if (item.dest != null) {
        try {
          page = await resolveDestPage(doc, item.dest);
        } catch {
          page = null;
        }
      }
      const entry: TocEntry = {
        id,
        title: item.title?.trim() || "Untitled",
        page,
        depth,
        children: [],
      };
      if (item.items && item.items.length > 0) {
        entry.children = await walk(item.items, depth + 1, id);
      }
      out.push(entry);
    }
    return out;
  };
  return walk(nodes, 0, "");
}

export function flattenToc(entries: TocEntry[]): TocEntry[] {
  const out: TocEntry[] = [];
  const walk = (items: TocEntry[]) => {
    for (const entry of items) {
      out.push(entry);
      if (entry.children.length > 0) walk(entry.children);
    }
  };
  walk(entries);
  return out;
}

/** Last outline entry in source order whose page starts at or before the current page. */
export function activeTocEntryId(
  entries: TocEntry[],
  currentPage: number,
): string | null {
  let active: string | null = null;
  for (const entry of flattenToc(entries)) {
    if (entry.page != null && entry.page <= currentPage) active = entry.id;
  }
  return active;
}

export function tocAncestorIds(entries: TocEntry[], targetId: string): string[] {
  const walk = (items: TocEntry[], ancestors: string[]): string[] | null => {
    for (const entry of items) {
      if (entry.id === targetId) return ancestors;
      if (entry.children.length > 0) {
        const found = walk(entry.children, [...ancestors, entry.id]);
        if (found) return found;
      }
    }
    return null;
  };
  return walk(entries, []) ?? [];
}
