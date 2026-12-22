import type {
  ActivityEvent,
  AiConversation,
  AiConversationSummary,
  AiStatus,
  Annotation,
  BookFolderMapping,
  DirCount,
  DocumentDetail,
  DocumentSummary,
  EventCursor,
  EventRow,
  Health,
  LibraryFilter,
  LibrarySort,
  ReadingState,
  SavedScreenshot,
  ScreenshotList,
} from "./types";

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      if (body && typeof body.error === "string") message = body.error;
    } catch {
      // ignore non-JSON errors
    }
    throw new Error(message);
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

function jsonInit(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

export interface ApiOptions {
  signal?: AbortSignal;
}

export interface LibraryParams {
  sort: LibrarySort;
  dir?: string;
  q?: string;
  filter: LibraryFilter;
  limit?: number;
  offset?: number;
}

export const api = {
  health: () => request<Health>("/api/health"),

  library: (params: LibraryParams) => {
    const qs = new URLSearchParams();
    qs.set("sort", params.sort);
    qs.set("filter", params.filter);
    if (params.dir) qs.set("dir", params.dir);
    if (params.q) qs.set("q", params.q);
    if (params.limit != null) qs.set("limit", String(params.limit));
    if (params.offset != null) qs.set("offset", String(params.offset));
    return request<DocumentSummary[]>(`/api/library?${qs.toString()}`);
  },

  dirs: () => request<DirCount[]>("/api/dirs"),
  doc: (id: number, opts?: ApiOptions) =>
    request<DocumentDetail>(
      `/api/docs/${id}`,
      opts?.signal ? { signal: opts.signal } : undefined,
    ),
  docByHash: (hash: string, opts?: ApiOptions) =>
    request<DocumentDetail>(
      `/api/docs/by-hash/${encodeURIComponent(hash)}`,
      opts?.signal ? { signal: opts.signal } : undefined,
    ),
  docEvents: (id: number, limit = 100, opts?: ApiOptions) =>
    request<EventRow[]>(
      `/api/docs/${id}/events?limit=${limit}`,
      opts?.signal ? { signal: opts.signal } : undefined,
    ),
  events: (limit = 100, cursor?: EventCursor) => {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (cursor) {
      qs.set("before_ms", String(cursor.before_ms));
      qs.set("before_id", String(cursor.before_id));
    }
    return request<ActivityEvent[]>(`/api/events?${qs.toString()}`);
  },

  getState: (id: number, opts?: ApiOptions) =>
    request<ReadingState | null>(
      `/api/docs/${id}/state`,
      opts?.signal ? { signal: opts.signal } : undefined,
    ),
  putState: (id: number, state: { page: number; offset: number; zoom: number | null }) =>
    request<ReadingState>(`/api/docs/${id}/state`, {
      ...jsonInit("PUT", state),
      keepalive: true,
    }),
  opened: (id: number) =>
    request<void>(`/api/docs/${id}/opened`, { method: "POST" }),
  setShelf: (id: number, shelved: boolean) =>
    request<{ shelved: boolean }>(`/api/docs/${id}/shelf`, {
      method: shelved ? "PUT" : "DELETE",
    }),
  saveScreenshot: (body: {
    doc_id: number;
    page: number;
    media_type: string;
    data_base64: string;
  }) =>
    request<SavedScreenshot>("/api/screenshots", jsonInit("POST", body)),
  screenshots: () => request<ScreenshotList>("/api/screenshots"),

  annotations: (id: number, opts?: ApiOptions) =>
    request<Annotation[]>(
      `/api/docs/${id}/annotations`,
      opts?.signal ? { signal: opts.signal } : undefined,
    ),
  createAnnotation: (
    id: number,
    body: {
      kind: "highlight" | "note" | "bookmark";
      page: number;
      quads?: QuadInput[] | null;
      color?: string | null;
      text?: string | null;
      anchor_x?: number | null;
      anchor_y?: number | null;
      parent_id?: number | null;
    },
  ) => request<Annotation>(`/api/docs/${id}/annotations`, jsonInit("POST", body)),
  patchAnnotation: (
    annId: number,
    body: {
      quads?: QuadInput[] | null;
      color?: string | null;
      text?: string | null;
      anchor_x?: number | null;
      anchor_y?: number | null;
      parent_id?: number | null;
    },
  ) => request<Annotation>(`/api/annotations/${annId}`, jsonInit("PATCH", body)),
  deleteAnnotation: (annId: number) =>
    request<void>(`/api/annotations/${annId}`, { method: "DELETE" }),

  bookFolder: (id: number, opts?: ApiOptions) =>
    request<BookFolderMapping | null>(
      `/api/docs/${id}/book-folder`,
      opts?.signal ? { signal: opts.signal } : undefined,
    ),
  putBookFolder: (id: number, mapping: BookFolderMapping) =>
    request<BookFolderMapping>(
      `/api/docs/${id}/book-folder`,
      jsonInit("PUT", mapping),
    ),
  deleteBookFolder: (id: number) =>
    request<void>(`/api/docs/${id}/book-folder`, { method: "DELETE" }),

  rescan: () => request<void>("/api/rescan", { method: "POST" }),

  fileUrl: (id: number) => `/api/docs/${id}/file`,
  thumbUrl: (id: number) => `/api/docs/${id}/thumb`,

  aiStatus: (opts?: ApiOptions) =>
    request<AiStatus>(
      "/api/ai/status",
      opts?.signal ? { signal: opts.signal } : undefined,
    ),
  aiConversations: (opts?: ApiOptions) =>
    request<AiConversationSummary[]>(
      "/api/ai/conversations",
      opts?.signal ? { signal: opts.signal } : undefined,
    ),
  aiConversation: (id: string, opts?: ApiOptions) =>
    request<AiConversation>(
      `/api/ai/conversations/${encodeURIComponent(id)}`,
      opts?.signal ? { signal: opts.signal } : undefined,
    ),
  aiDeleteConversation: (id: string) =>
    request<void>(`/api/ai/conversations/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
};

type QuadInput = [number, number, number, number];
