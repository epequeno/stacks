import type { AiChatRequest, AiSource } from "../types";

export type ChatStreamEvent =
  | {
      type: "meta";
      conversation_id: string;
      title: string;
      assistant_id: string;
      model: string;
      sources: AiSource[];
    }
  | { type: "delta"; text: string }
  | { type: "sources"; sources: AiSource[] }
  | { type: "done"; status?: string; usage?: Record<string, unknown> | null }
  | { type: "error"; message: string };

export interface SseParseResult {
  events: ChatStreamEvent[];
  rest: string;
}

export function parseSseBuffer(buffer: string): SseParseResult {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const frames = normalized.split("\n\n");
  const rest = frames.pop() ?? "";
  const events: ChatStreamEvent[] = [];
  for (const frame of frames) {
    const data = frame
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) continue;
    try {
      const value = JSON.parse(data) as ChatStreamEvent;
      if (
        value &&
        typeof value === "object" &&
        (value.type === "meta" ||
          value.type === "delta" ||
          value.type === "sources" ||
          value.type === "done" ||
          value.type === "error")
      ) {
        events.push(value);
      }
    } catch {
      // Ignore malformed frames; the connection state handles real failures.
    }
  }
  return { events, rest };
}

export async function streamChat(
  request: AiChatRequest,
  options: {
    signal?: AbortSignal;
    onEvent: (event: ChatStreamEvent) => void;
  },
): Promise<void> {
  const response = await fetch("/api/ai/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
    signal: options.signal,
  });
  if (!response.ok) {
    let message = `${response.status} ${response.statusText}`;
    try {
      const body = await response.json();
      if (body && typeof body.error === "string") message = body.error;
    } catch {
      // Ignore non-JSON errors.
    }
    throw new Error(message);
  }
  if (!response.body) throw new Error("Streaming response is unavailable.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const dispatch = (events: ChatStreamEvent[]) => {
    for (const event of events) options.onEvent(event);
  };
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parsed = parseSseBuffer(buffer);
    buffer = parsed.rest;
    dispatch(parsed.events);
  }
  buffer += decoder.decode();
  if (buffer.trim()) {
    const parsed = parseSseBuffer(`${buffer}\n\n`);
    dispatch(parsed.events);
  }
}
