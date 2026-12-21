import type {
  ActivityEvent,
  Annotation,
  DirCount,
  DocumentDetail,
  DocumentSummary,
  EventRow,
  Health,
  LibraryFilter,
  LibrarySort,
  ReadingState,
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
  doc: (id: number) => request<DocumentDetail>(`/api/docs/${id}`),
  docEvents: (id: number, limit = 100) =>
    request<EventRow[]>(`/api/docs/${id}/events?limit=${limit}`),
  events: (limit = 100, beforeMs?: number) =>
    request<ActivityEvent[]>(
      `/api/events?limit=${limit}${beforeMs != null ? `&before_ms=${beforeMs}` : ""}`,
    ),

  getState: (id: number) => request<ReadingState | null>(`/api/docs/${id}/state`),
  putState: (id: number, state: { page: number; offset: number; zoom: number | null }) =>
    request<ReadingState>(`/api/docs/${id}/state`, jsonInit("PUT", state)),
  opened: (id: number) =>
    request<void>(`/api/docs/${id}/opened`, { method: "POST" }),

  annotations: (id: number) => request<Annotation[]>(`/api/docs/${id}/annotations`),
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
    },
  ) => request<Annotation>(`/api/annotations/${annId}`, jsonInit("PATCH", body)),
  deleteAnnotation: (annId: number) =>
    request<void>(`/api/annotations/${annId}`, { method: "DELETE" }),

  rescan: () => request<void>("/api/rescan", { method: "POST" }),

  fileUrl: (id: number) => `/api/docs/${id}/file`,
  thumbUrl: (id: number) => `/api/docs/${id}/thumb`,
};

type QuadInput = [number, number, number, number];
