import { afterEach, describe, expect, it, vi } from "vitest";
import { streamChat, type ChatStreamEvent } from "./stream";

afterEach(() => {
  vi.unstubAllGlobals();
});

function makeStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

describe("streamChat", () => {
  it("dispatches chunked SSE events and flushes a trailing frame without final newline", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          makeStream([
            'data: {"type":"meta","conversation_id":"c1","title":"T","assistant_id":"a1","model":"m","sources":[]}\n\n',
            'data: {"type":"del',
            'ta","text":"Hello"}\n\ndata: {"type":"done","status":"complete"}',
          ]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const controller = new AbortController();
    const events: ChatStreamEvent[] = [];
    await streamChat(
      { conversation_id: null, model: "m", message: "hi" },
      { signal: controller.signal, onEvent: (event) => events.push(event) },
    );

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/ai/chat",
      expect.objectContaining({
        method: "POST",
        signal: controller.signal,
      }),
    );
    expect(events).toEqual([
      {
        type: "meta",
        conversation_id: "c1",
        title: "T",
        assistant_id: "a1",
        model: "m",
        sources: [],
      },
      { type: "delta", text: "Hello" },
      { type: "done", status: "complete" },
    ]);
  });

  it("extracts JSON error messages and falls back to HTTP status text", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "API key missing" }), {
            status: 503,
            statusText: "Service Unavailable",
            headers: { "Content-Type": "application/json" },
          }),
      ),
    );
    await expect(
      streamChat({ conversation_id: null, model: "m", message: "hi" }, { onEvent: () => {} }),
    ).rejects.toThrow("API key missing");

    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("bad gateway", {
            status: 502,
            statusText: "Bad Gateway",
          }),
      ),
    );
    await expect(
      streamChat({ conversation_id: null, model: "m", message: "hi" }, { onEvent: () => {} }),
    ).rejects.toThrow("502 Bad Gateway");
  });

  it("errors when the response has no readable stream body", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, body: null })),
    );
    await expect(
      streamChat({ conversation_id: null, model: "m", message: "hi" }, { onEvent: () => {} }),
    ).rejects.toThrow("Streaming response is unavailable.");
  });
});
