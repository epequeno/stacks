import type { PDFDocumentProxy } from "pdfjs-dist";

export async function resolveDestPage(
  doc: PDFDocumentProxy,
  dest: unknown,
): Promise<number | null> {
  let explicit: unknown = dest;
  if (typeof dest === "string") {
    try {
      explicit = await doc.getDestination(dest);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(explicit) || explicit.length === 0) return null;
  const target = explicit[0];
  if (typeof target === "number") {
    return Number.isInteger(target) && target >= 0 ? target + 1 : null;
  }
  if (target && typeof target === "object") {
    try {
      const index = await doc.getPageIndex(
        target as { num: number; gen: number },
      );
      return Number.isInteger(index) && index >= 0 ? index + 1 : null;
    } catch {
      return null;
    }
  }
  return null;
}
