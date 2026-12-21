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
