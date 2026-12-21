import type { PDFDocumentProxy } from "pdfjs-dist";

export async function resolveDestPage(
  doc: PDFDocumentProxy,
  dest: unknown,
): Promise<number | null> {
  let explicit: unknown = dest;
  if (typeof dest === "string") {
    explicit = await doc.getDestination(dest);
  }
  if (!Array.isArray(explicit) || explicit.length === 0) return null;
  const target = explicit[0];
  if (typeof target === "number") return target + 1;
  if (target && typeof target === "object") {
    try {
      const index = await doc.getPageIndex(
        target as { num: number; gen: number },
      );
      return index + 1;
    } catch {
      return null;
    }
  }
  return null;
}
