import { describe, expect, it } from "vitest";
import {
  extractCitationNumbers,
  formatModelLabel,
  sourceHref,
  sourceMatchSummary,
  textIndexProgress,
  validateImageFile,
  visibleSources,
} from "./askModel";
import { parseSseBuffer } from "./stream";
import type { AiModel, AiSource, AiTextIndexStatus } from "../types";

const sources: AiSource[] = [
  {
    n: 1,
    doc_id: 7,
    title: "Deep Learning",
    author: "Ian Goodfellow",
    chapter_title: "Optimization",
    page: 287,
  },
  {
    n: 2,
    doc_id: 9,
    title: "Convex Optimization",
    author: "Stephen Boyd",
    chapter_title: null,
    page: null,
  },
  {
    n: 3,
    doc_id: 11,
    title: "Third Book",
    author: null,
    chapter_title: "Chapter 1",
    page: 1,
  },
  {
    n: 4,
    doc_id: 12,
    title: "Fourth Book",
    author: null,
    chapter_title: null,
    page: null,
  },
];

describe("Ask stream parser", () => {
  it("parses complete SSE frames and retains a partial frame", () => {
    const first = parseSseBuffer(
      'data: {"type":"meta","conversation_id":"c1","title":"T","assistant_id":"a1","model":"m","sources":[]}\n\ndata: {"type":"delta","text":"Hel"}\n\ndata: {"type":"del',
    );
    expect(first.events).toEqual([
      {
        type: "meta",
        conversation_id: "c1",
        title: "T",
        assistant_id: "a1",
        model: "m",
        sources: [],
      },
      { type: "delta", text: "Hel" },
    ]);
    expect(first.rest).toBe('data: {"type":"del');
    const second = parseSseBuffer(`${first.rest}ta","text":"lo"}\n\n`);
    expect(second.events).toEqual([{ type: "delta", text: "lo" }]);
    expect(second.rest).toBe("");
  });

  it("handles CRLF, done and errors and ignores noise", () => {
    const parsed = parseSseBuffer(
      ': ping\r\n\r\ndata: {"type":"done","status":"complete","usage":{"total_tokens":4}}\r\n\r\ndata: {"type":"error","message":"lost"}\r\n\r\n',
    );
    expect(parsed.events).toEqual([
      { type: "done", status: "complete", usage: { total_tokens: 4 } },
      { type: "error", message: "lost" },
    ]);
  });
});

describe("Ask citations and sources", () => {
  it("extracts unique citation numbers in order", () => {
    expect(extractCitationNumbers("See [2], then [1] and [2] again.")).toEqual([2, 1]);
    expect(extractCitationNumbers("No citations here")).toEqual([]);
  });

  it("builds reader links with optional page", () => {
    expect(sourceHref(sources[0])).toBe("/read/7?page=287");
    expect(sourceHref(sources[1])).toBe("/read/9");
  });

  it("shows cited sources when present and falls back to the first three", () => {
    expect(visibleSources("Use [2] for theory.", sources).map((s) => s.n)).toEqual([2]);
    expect(visibleSources("No explicit citation", sources).map((s) => s.n)).toEqual([1, 2, 3]);
  });

  it("describes catalog-only versus excerpt-backed matches", () => {
    expect(sourceMatchSummary(sources)).toContain("catalog metadata and chapter titles");
    expect(
      sourceMatchSummary([
        { ...sources[0], excerpt: "Backpropagation computes gradients." },
      ]),
    ).toContain("PDF excerpts");
  });

  it("formats full-text indexing progress and failure states", () => {
    const base: AiTextIndexStatus = {
      total: 10,
      indexed: 0,
      failed: 0,
      pending: 10,
      running: false,
    };
    expect(textIndexProgress({ ...base, indexed: 3, pending: 7, running: true })).toBe(
      "Indexing PDF text: 3 of 10 books ready.",
    );
    expect(textIndexProgress({ ...base, indexed: 9, pending: 0, failed: 1 })).toBe(
      "9 of 10 books indexed; 1 failed.",
    );
    expect(textIndexProgress({ ...base, indexed: 10, pending: 0 })).toBeNull();
    expect(textIndexProgress({ ...base, total: 0, pending: 0 })).toBeNull();
    expect(textIndexProgress(undefined)).toBeNull();
  });

  it("resolves model display names", () => {
    const models: AiModel[] = [
      {
        id: "anthropic/claude-sonnet-4.5",
        name: "Claude Sonnet 4.5",
        provider: "Anthropic",
        supports_images: true,
      },
    ];
    expect(formatModelLabel(models, models[0].id)).toBe("Claude Sonnet 4.5");
    expect(formatModelLabel(models, "unknown/model")).toBe("unknown/model");
  });
});

describe("Ask image validation", () => {
  it("accepts supported images up to limits", () => {
    expect(validateImageFile({ media_type: "image/png", size: 1024 }, 0)).toBeNull();
    expect(validateImageFile({ media_type: "image/jpeg", size: 10 * 1024 * 1024 }, 3)).toBeNull();
  });

  it("rejects unsupported types, empty/oversize files and too many images", () => {
    expect(validateImageFile({ media_type: "image/svg+xml", size: 10 }, 0)).toContain("PNG");
    expect(validateImageFile({ media_type: "image/png", size: 0 }, 0)).toContain("empty");
    expect(validateImageFile({ media_type: "image/png", size: 10 * 1024 * 1024 + 1 }, 0)).toContain("10 MB");
    expect(validateImageFile({ media_type: "image/png", size: 10 }, 4)).toContain("4 images");
  });
});
