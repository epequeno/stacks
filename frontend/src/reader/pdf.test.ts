import { describe, expect, it } from "vitest";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { resolveDestPage } from "./pdf";

function fakeDoc(opts: {
  named?: Record<string, unknown>;
  pageIndex?: (ref: unknown) => Promise<number>;
}): PDFDocumentProxy {
  return {
    async getDestination(name: string) {
      return opts.named?.[name] ?? null;
    },
    async getPageIndex(ref: unknown) {
      if (opts.pageIndex) return opts.pageIndex(ref);
      throw new Error("unknown ref");
    },
  } as unknown as PDFDocumentProxy;
}

describe("resolveDestPage", () => {
  it("maps explicit page-index destinations to one-based pages", async () => {
    const doc = fakeDoc({});
    await expect(resolveDestPage(doc, [0, { name: "XYZ" }])).resolves.toBe(1);
    await expect(resolveDestPage(doc, [4, { name: "Fit" }])).resolves.toBe(5);
  });

  it("resolves named destinations once through getDestination", async () => {
    const doc = fakeDoc({ named: { intro: [2, { name: "Fit" }] } });
    await expect(resolveDestPage(doc, "intro")).resolves.toBe(3);
  });

  it("resolves page references through getPageIndex", async () => {
    const seen: unknown[] = [];
    const doc = fakeDoc({
      named: { chapter: [{ num: 7, gen: 0 }, { name: "XYZ" }] },
      pageIndex: async (ref) => {
        seen.push(ref);
        return 6;
      },
    });
    await expect(resolveDestPage(doc, "chapter")).resolves.toBe(7);
    expect(seen).toEqual([{ num: 7, gen: 0 }]);
  });

  it("returns null for unresolved, invalid and negative destinations", async () => {
    const doc = fakeDoc({
      named: { broken: [{ num: 1, gen: 0 }] },
      pageIndex: async () => {
        throw new Error("no such page");
      },
    });
    await expect(resolveDestPage(doc, null)).resolves.toBeNull();
    await expect(resolveDestPage(doc, [])).resolves.toBeNull();
    await expect(resolveDestPage(doc, [-1])).resolves.toBeNull();
    await expect(resolveDestPage(doc, "missing")).resolves.toBeNull();
    await expect(resolveDestPage(doc, "broken")).resolves.toBeNull();
    await expect(resolveDestPage(doc, ["not-a-page"])).resolves.toBeNull();
  });
});
