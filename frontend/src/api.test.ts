import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("api.rescan", () => {
  it("accepts an empty 202 response without parsing JSON", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(api.rescan()).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith("/api/rescan", { method: "POST" });
  });

  it("sends both cursor fields when paging older activity", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await api.events(150, { before_ms: 1_000, before_id: 42 });
    const url = new URL(String(fetchMock.mock.calls[0][0]), "http://localhost");
    expect(url.pathname).toBe("/api/events");
    expect(url.searchParams.get("limit")).toBe("150");
    expect(url.searchParams.get("before_ms")).toBe("1000");
    expect(url.searchParams.get("before_id")).toBe("42");
  });

  it("omits cursor fields for the first activity page", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await api.events(150);
    const url = new URL(String(fetchMock.mock.calls[0][0]), "http://localhost");
    expect(url.searchParams.has("before_ms")).toBe(false);
    expect(url.searchParams.has("before_id")).toBe(false);
  });

  it("passes an abort signal through document requests", async () => {
    const response = () =>
      new Response(JSON.stringify({}), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => response(),
    );
    vi.stubGlobal("fetch", fetchMock);
    const controller = new AbortController();
    await api.doc(3, { signal: controller.signal });
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(controller.signal);
  });

  it("sends parent highlight references on annotation create and patch", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await api.createAnnotation(7, {
      kind: "note",
      page: 2,
      text: "short note",
      anchor_x: 1,
      anchor_y: 4,
      parent_id: 42,
    });
    const created = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(created.parent_id).toBe(42);
    expect(created.text).toBe("short note");

    await api.patchAnnotation(3, { parent_id: null, text: "edited" });
    const patched = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
    expect(patched.parent_id).toBeNull();
    expect(patched.text).toBe("edited");
  });

  it("looks up citation editions by hash", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const hash = "a".repeat(64);
    await api.docByHash(hash);
    expect(String(fetchMock.mock.calls[0][0])).toBe(`/api/docs/by-hash/${hash}`);
  });

  it("gets, replaces and unlinks book folder mappings", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify(null), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await api.bookFolder(7);
    expect(String(fetchMock.mock.calls[0][0])).toBe("/api/docs/7/book-folder");

    await api.putBookFolder(7, {
      vault: "Fieldbook",
      folder: "Books/The Algorithm Design Manual",
      chapters: [{ first_page: 125, last_page: 170, filename: "05 - Graph traversal.md" }],
    });
    const putCall = fetchMock.mock.calls[1];
    expect(String(putCall[0])).toBe("/api/docs/7/book-folder");
    expect(putCall[1]?.method).toBe("PUT");
    expect(JSON.parse(String(putCall[1]?.body)).chapters[0].first_page).toBe(125);

    await api.deleteBookFolder(7);
    const deleteCall = fetchMock.mock.calls[2];
    expect(String(deleteCall[0])).toBe("/api/docs/7/book-folder");
    expect(deleteCall[1]?.method).toBe("DELETE");
  });

  it("keeps error messages from non-empty error responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ error: "library is busy" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    await expect(api.rescan()).rejects.toThrow("library is busy");
  });
});
