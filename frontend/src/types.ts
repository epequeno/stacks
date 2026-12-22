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
  shelved: boolean;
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
  shelved: boolean;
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
  counts: { documents: number; indexed: number; missing: number; shelf: number };
  indexing: boolean;
  last_indexed_ms: number | null;
}

export type LibrarySort = "recent_modified" | "recent_read" | "title" | "added";
export type LibraryFilter = "all" | "unread" | "missing" | "shelf";

export interface AiModel {
  id: string;
  name: string;
  provider: string;
  supports_images: boolean;
}

export interface AiTextIndexStatus {
  total: number;
  indexed: number;
  failed: number;
  pending: number;
  running: boolean;
}

export interface AiStatus {
  configured: boolean;
  default_model: string;
  models: AiModel[];
  text_index: AiTextIndexStatus;
}

export interface AiSource {
  n: number;
  doc_id: number;
  title: string;
  author: string | null;
  chapter_title: string | null;
  page: number | null;
  excerpt?: string | null;
}

export interface AiAttachmentView {
  id: string;
  name: string;
  media_type: string;
  url: string;
}

export interface AiMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  images?: AiAttachmentView[];
  model?: string;
  sources?: AiSource[];
  status?: "complete" | "stopped" | "error" | "streaming";
  error?: string;
  created_ms: number;
  completed_ms?: number;
}

export interface AiConversationSummary {
  id: string;
  title: string;
  model: string;
  created_ms: number;
  updated_ms: number;
  message_count: number;
}

export interface AiConversation {
  id: string;
  title: string;
  model: string;
  created_ms: number;
  updated_ms: number;
  messages: AiMessage[];
}

export interface AiImageInput {
  media_type: string;
  data_base64: string;
  filename?: string;
}

export interface SavedScreenshot {
  filename: string;
  path: string;
  url: string;
  doc_id: number | null;
  page: number | null;
  bytes: number;
  created_ms: number;
}

export interface ScreenshotListItem {
  filename: string;
  path: string;
  url: string;
  bytes: number;
  created_ms: number;
}

export interface ScreenshotList {
  directory: string;
  screenshots: ScreenshotListItem[];
}

export interface PendingScreenshot {
  id: string;
  name: string;
  media_type: string;
  data_base64: string;
  data_url: string;
  saved_path?: string;
}

export interface AiChatRequest {
  conversation_id: string | null;
  model: string;
  message?: string;
  images?: AiImageInput[];
  retry?: boolean;
  doc_id?: number;
  page?: number;
  selected_text?: string;
}
