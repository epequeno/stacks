import type { Quad } from "../types";

export interface PdfViewportLike {
  convertToPdfPoint(x: number, y: number): number[];
  convertToViewportRectangle(rect: number[]): number[];
  convertToViewportPoint?(x: number, y: number): number[];
}

export interface RectBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface PdfViewportTransformLike {
  width: number;
  height: number;
  transform: number[];
}

/** Convert a PDF user-space point through the actual page viewport transform. */
export function pdfPointToPageFractions(
  viewport: PdfViewportTransformLike,
  x: number,
  y: number,
): { offsetX: number; offsetY: number } | null {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (!(viewport.width > 0) || !(viewport.height > 0)) return null;
  const transform = viewport.transform;
  if (transform.length < 6 || !transform.every(Number.isFinite)) return null;
  const [a, b, c, d, e, f] = transform;
  const vx = a * x + c * y + e;
  const vy = b * x + d * y + f;
  if (!Number.isFinite(vx) || !Number.isFinite(vy)) return null;
  return {
    offsetX: clamp(vx / viewport.width, 0, 1),
    offsetY: clamp(vy / viewport.height, 0, 1),
  };
}

export function normalizeQuad(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): Quad {
  return [
    Math.min(x1, x2),
    Math.min(y1, y2),
    Math.max(x1, x2),
    Math.max(y1, y2),
  ];
}

/** Convert a browser client rect on a rendered page into a PDF user-space quad. */
export function clientRectToPdfQuad(
  rect: RectBox,
  container: { left: number; top: number },
  viewport: PdfViewportLike,
): Quad {
  const x = rect.left - container.left;
  const y = rect.top - container.top;
  const x2 = rect.right - container.left;
  const y2 = rect.bottom - container.top;
  const p1 = viewport.convertToPdfPoint(x, y);
  const p2 = viewport.convertToPdfPoint(x2, y2);
  return normalizeQuad(p1[0], p1[1], p2[0], p2[1]);
}

export function clientRectsToPdfQuads(
  rects: RectBox[],
  container: { left: number; top: number },
  viewport: PdfViewportLike,
): Quad[] {
  return rects.map((rect) => clientRectToPdfQuad(rect, container, viewport));
}

/** Convert a PDF user-space quad back to a CSS-pixel rect relative to the page. */
export function quadToCssRect(
  quad: Quad,
  viewport: PdfViewportLike,
): { left: number; top: number; width: number; height: number } {
  const r = viewport.convertToViewportRectangle([quad[0], quad[1], quad[2], quad[3]]);
  const left = Math.min(r[0], r[2]);
  const top = Math.min(r[1], r[3]);
  return {
    left,
    top,
    width: Math.abs(r[2] - r[0]),
    height: Math.abs(r[3] - r[1]),
  };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Vertical offset (0 = page top, 1 = page bottom) to PDF user-space y. */
export function offsetToPdfY(offset: number, pageHeightPdf: number): number {
  return (1 - clamp(offset, 0, 1)) * pageHeightPdf;
}

/** PDF user-space y to vertical offset (0 = page top, 1 = page bottom). */
export function pdfYToOffset(yPdf: number, pageHeightPdf: number): number {
  if (pageHeightPdf <= 0) return 0;
  return clamp(1 - yPdf / pageHeightPdf, 0, 1);
}
