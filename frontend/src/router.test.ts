import { describe, expect, it } from "vitest";
import { matchRoute } from "./router";

describe("matchRoute", () => {
  it("matches top-level routes with optional trailing slashes", () => {
    expect(matchRoute("")).toEqual({ name: "library" });
    expect(matchRoute("/")).toEqual({ name: "library" });
    expect(matchRoute("/activity")).toEqual({ name: "activity" });
    expect(matchRoute("/screenshots")).toEqual({ name: "screenshots" });
    expect(matchRoute("/screenshots/")).toEqual({ name: "screenshots" });
    expect(matchRoute("/ask")).toEqual({ name: "ask" });
    expect(matchRoute("/ask/")).toEqual({ name: "ask" });
  });

  it("decodes ask conversation ids and falls back on malformed percent-encoding", () => {
    expect(matchRoute("/ask/conv-123")).toEqual({
      name: "ask",
      conversationId: "conv-123",
    });
    expect(matchRoute("/ask/conv%201/")).toEqual({
      name: "ask",
      conversationId: "conv 1",
    });
    expect(matchRoute("/ask/%E0%A4%A")).toEqual({
      name: "ask",
      conversationId: "%E0%A4%A",
    });
  });

  it("matches numeric reader routes and hash citation routes", () => {
    expect(matchRoute("/read/42")).toEqual({ name: "reader", docId: 42 });
    expect(matchRoute("/read/42/")).toEqual({ name: "reader", docId: 42 });
    expect(matchRoute("/read/by-hash/abcdef1234")).toEqual({
      name: "citation",
      hash: "abcdef1234",
    });
    expect(matchRoute("/read/by-hash/%E0%A4%A/")).toEqual({
      name: "citation",
      hash: "%E0%A4%A",
    });
  });

  it("returns notfound for unknown or nested invalid routes", () => {
    expect(matchRoute("/read/abc")).toEqual({ name: "notfound" });
    expect(matchRoute("/read/42/extra")).toEqual({ name: "notfound" });
    expect(matchRoute("/ask/a/b")).toEqual({ name: "notfound" });
    expect(matchRoute("/unknown")).toEqual({ name: "notfound" });
  });
});
