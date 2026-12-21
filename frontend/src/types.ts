export interface DocumentSummary {
  id: number;
  hash: string;
  path: string;
  title: string | null;
  author: string | null;
  pages: number | null;
  size: number;
  mtime_ms: number;
  added_ms: number;
  missing: boolean;
  last_opened_ms: number | null;
  read_page: number | null;
  has_thumb: boolean;
}

export interface ReadingState {
  page: number;
  offset: number;
  zoom: number | null;
  updated_ms: number;
}

export interface AnnotationCounts {
  highlight: number;
  note: number;
  bookmark: number;
}

export interface DocumentDetail {
  id: number;
  hash: string;
  path: string;
  title: string | null;
  author: string | null;
  pages: number | null;
  size: number;
  mtime_ms: number;
  added_ms: number;
  last_seen_ms: number;
  missing: boolean;
  missing_ms: number | null;
  read_state: ReadingState | null;
  annotation_counts: AnnotationCounts;
  last_opened_ms: number | null;
  has_thumb: boolean;
}

export interface EventRow {
  id: number;
  doc_id: number;
  kind: string;
  ts_ms: number;
  detail: Record<string, unknown> | null;
}

export interface ActivityEvent extends EventRow {
  doc_title: string;
}

export interface EventCursor {
  before_ms: number;
  before_id: number;
}

export type Quad = [number, number, number, number];

export interface Annotation {
  id: number;
  doc_id: number;
  kind: "highlight" | "note" | "bookmark";
  page: number;
  quads: Quad[] | null;
  color: string | null;
  text: string | null;
  anchor_x: number | null;
  anchor_y: number | null;
  parent_id: number | null;
  created_ms: number;
  updated_ms: number;
}

export interface DirCount {
  path: string;
  count: number;
}

export interface ChapterNote {
  first_page: number;
  last_page: number;
  filename: string;
}

export interface BookFolderMapping {
  vault: string;
  folder: string;
  chapters: ChapterNote[];
}

export interface Health {
  ok: boolean;
  books_dir: string;
  port: number;
  counts: { documents: number; indexed: number; missing: number };
  indexing: boolean;
}

export type LibrarySort = "recent_modified" | "recent_read" | "title" | "added";
export type LibraryFilter = "all" | "unread" | "missing";
