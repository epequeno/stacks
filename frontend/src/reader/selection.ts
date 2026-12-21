import type { RectBox } from "./coords";

export interface PaletteSize {
  width: number;
  height: number;
}

export interface PalettePosition {
  left: number;
  top: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function selectionBounds(rects: RectBox[]): RectBox | null {
  if (rects.length === 0) return null;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const rect of rects) {
    left = Math.min(left, rect.left);
    top = Math.min(top, rect.top);
    right = Math.max(right, rect.right);
    bottom = Math.max(bottom, rect.bottom);
  }
  return { left, top, right, bottom };
}

/**
 * Prefer below the selected lines, move above when below does not fit, and
 * clamp within the visible scroll area.
 */
export function placeSelectionPalette(
  lines: RectBox,
  viewport: RectBox,
  palette: PaletteSize,
  gap = 8,
  margin = 8,
): PalettePosition {
  const minLeft = viewport.left + margin;
  const maxLeft = viewport.right - palette.width - margin;
  const left = clamp(lines.left, minLeft, maxLeft);

  const minTop = viewport.top + margin;
  const maxTop = viewport.bottom - palette.height - margin;
  const below = lines.bottom + gap;
  const above = lines.top - gap - palette.height;
  let top: number;
  if (below <= maxTop) top = below;
  else if (above >= minTop) top = above;
  else top = clamp(below, minTop, maxTop);

  return { left, top };
}
