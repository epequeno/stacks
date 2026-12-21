import { describe, expect, it } from "vitest";
import {
  clientRectToPdfQuad,
  clientRectsToPdfQuads,
  normalizeQuad,
  offsetToPdfY,
  pdfPointToPageFractions,
  pdfYToOffset,
  quadToCssRect,
  type PdfViewportLike,
} from "./coords";

/**
 * Deterministic viewport using PDF.js transform semantics:
 * viewport = [a, b, c, d, e, f] where x' = a*x + c*y + e, y' = b*x + d*y + f.
 */
function makeViewport(
  scale: number,
  rotation: number,
  pageWidth = 600,
  pageHeight = 800,
  offsetX = 0,
  offsetY = 0,
): PdfViewportLike {
  const rad = (rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const a = scale * cos;
  const b = scale * sin;
  const c = scale * sin;
  const d = -scale * cos;
  // Compute translation so the transformed page bounding box starts at 0.
  const corners: [number, number][] = [
    [0, 0],
    [pageWidth, 0],
    [pageWidth, pageHeight],
    [0, pageHeight],
  ];
  const transformed = corners.map(([x, y]) => [a * x + c * y, b * x + d * y]);
  const minX = Math.min(...transformed.map((p) => p[0]));
  const minY = Math.min(...transformed.map((p) => p[1]));
  const e = -minX + offsetX;
  const f = -minY + offsetY;

  const toViewport = (x: number, y: number): [number, number] => [
    a * x + c * y + e,
    b * x + d * y + f,
  ];
  const det = a * d - b * c;
  const toPdf = (X: number, Y: number): [number, number] => {
    const dx = X - e;
    const dy = Y - f;
    return [(d * dx - c * dy) / det, (-b * dx + a * dy) / det];
  };
  return {
    convertToPdfPoint: (x, y) => toPdf(x, y),
    convertToViewportRectangle: (rect) => {
      const [x1, y1, x2, y2] = rect;
      const p1 = toViewport(x1, y1);
      const p2 = toViewport(x2, y2);
      return [p1[0], p1[1], p2[0], p2[1]];
    },
    convertToViewportPoint: (x, y) => toViewport(x, y),
  };
}

describe("coordinate helpers", () => {
  it("normalizes quad corners regardless of order", () => {
    expect(normalizeQuad(10, 20, 2, 4)).toEqual([2, 4, 10, 20]);
    expect(normalizeQuad(-5, 3, 7, -2)).toEqual([-5, -2, 7, 3]);
  });

  for (const scale of [1, 1.5, 2, 3]) {
    for (const rotation of [0, 90, 180, 270]) {
      it(`round-trips client rect ↔ PDF quad at scale ${scale}, rotation ${rotation}`, () => {
        const viewport = makeViewport(scale, rotation);
        const container = { left: 40, top: 25 };
        const rect = {
          left: container.left + 60,
          top: container.top + 120,
          right: container.left + 260,
          bottom: container.top + 150,
        };
        const quad = clientRectToPdfQuad(rect, container, viewport);
        expect(quad[0]).toBeLessThanOrEqual(quad[2]);
        expect(quad[1]).toBeLessThanOrEqual(quad[3]);
        const css = quadToCssRect(quad, viewport);
        expect(css.left).toBeCloseTo(rect.left - container.left, 6);
        expect(css.top).toBeCloseTo(rect.top - container.top, 6);
        expect(css.width).toBeCloseTo(rect.right - rect.left, 6);
        expect(css.height).toBeCloseTo(rect.bottom - rect.top, 6);
      });
    }
  }

  it("round-trips multiline selections at scale and rotation with a nonzero origin", () => {
    const viewport = makeViewport(1.5, 90, 600, 800, 35, -12);
    const container = { left: 40, top: 25 };
    const rects = [
      {
        left: container.left + 60,
        top: container.top + 120,
        right: container.left + 260,
        bottom: container.top + 150,
      },
      {
        left: container.left + 30,
        top: container.top + 154,
        right: container.left + 190,
        bottom: container.top + 180,
      },
    ];
    const quads = clientRectsToPdfQuads(rects, container, viewport);
    expect(quads).toHaveLength(2);
    for (let i = 0; i < rects.length; i++) {
      const css = quadToCssRect(quads[i], viewport);
      expect(css.left).toBeCloseTo(rects[i].left - container.left, 6);
      expect(css.top).toBeCloseTo(rects[i].top - container.top, 6);
      expect(css.width).toBeCloseTo(rects[i].right - rects[i].left, 6);
      expect(css.height).toBeCloseTo(rects[i].bottom - rects[i].top, 6);
    }
  });

  it("converts PDF points through unrotated and rotated page viewports", () => {
    expect(
      pdfPointToPageFractions(
        { width: 612, height: 792, transform: [1, 0, 0, -1, 0, 792] },
        72,
        700,
      ),
    ).toEqual({
      offsetX: 72 / 612,
      offsetY: 92 / 792,
    });
    const rotated = pdfPointToPageFractions(
      { width: 792, height: 612, transform: [0, 1, 1, 0, 0, 0] },
      72,
      700,
    );
    expect(rotated?.offsetX).toBeCloseTo(700 / 792, 6);
    expect(rotated?.offsetY).toBeCloseTo(72 / 612, 6);
    expect(
      pdfPointToPageFractions(
        { width: 612, height: 792, transform: [1, 0, 0, -1, 0, 792] },
        Number.NaN,
        700,
      ),
    ).toBeNull();
  });

  it("converts vertical offsets to PDF y and back", () => {
    expect(offsetToPdfY(0, 700)).toBe(700);
    expect(offsetToPdfY(1, 700)).toBe(0);
    expect(offsetToPdfY(0.25, 700)).toBeCloseTo(525);
    expect(pdfYToOffset(525, 700)).toBeCloseTo(0.25);
    expect(pdfYToOffset(900, 700)).toBe(0);
    expect(pdfYToOffset(-50, 700)).toBe(1);
    expect(pdfYToOffset(100, 0)).toBe(0);
  });
});
