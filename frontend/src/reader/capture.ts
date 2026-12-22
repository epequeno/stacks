export interface CapturePoint {
  x: number;
  y: number;
}

export interface CaptureRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface CaptureCanvasSource {
  page: number;
  rect: CaptureRect;
  width: number;
  height: number;
}

export interface CaptureDraw {
  page: number;
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

export interface CaptureLayout {
  width: number;
  height: number;
  page: number;
  draws: CaptureDraw[];
}

export const MIN_CAPTURE_SIZE = 8;
const MAX_CAPTURE_DIMENSION = 2400;

export function rectFromPoints(a: CapturePoint, b: CapturePoint): CaptureRect {
  return {
    left: Math.min(a.x, b.x),
    top: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x),
    height: Math.abs(b.y - a.y),
  };
}

export function buildCaptureLayout(
  selection: CaptureRect,
  sources: CaptureCanvasSource[],
  devicePixelRatio = 1,
): CaptureLayout | null {
  if (
    selection.width < MIN_CAPTURE_SIZE ||
    selection.height < MIN_CAPTURE_SIZE ||
    sources.length === 0
  ) {
    return null;
  }
  const baseScale = Math.min(2, Math.max(1, devicePixelRatio || 1));
  const scale = Math.min(
    baseScale,
    MAX_CAPTURE_DIMENSION / selection.width,
    MAX_CAPTURE_DIMENSION / selection.height,
  );
  const width = Math.max(1, Math.round(selection.width * scale));
  const height = Math.max(1, Math.round(selection.height * scale));
  const selectionRight = selection.left + selection.width;
  const selectionBottom = selection.top + selection.height;
  const centerX = selection.left + selection.width / 2;
  const centerY = selection.top + selection.height / 2;

  const draws: CaptureDraw[] = [];
  let containingPage: number | null = null;
  let largestPage: number | null = null;
  let largestArea = 0;

  for (const source of sources) {
    if (source.rect.width <= 0 || source.rect.height <= 0) continue;
    const sourceRight = source.rect.left + source.rect.width;
    const sourceBottom = source.rect.top + source.rect.height;
    const left = Math.max(selection.left, source.rect.left);
    const top = Math.max(selection.top, source.rect.top);
    const right = Math.min(selectionRight, sourceRight);
    const bottom = Math.min(selectionBottom, sourceBottom);
    if (right <= left || bottom <= top) continue;
    const area = (right - left) * (bottom - top);
    if (
      centerX >= source.rect.left &&
      centerX <= sourceRight &&
      centerY >= source.rect.top &&
      centerY <= sourceBottom
    ) {
      containingPage = source.page;
    }
    if (area > largestArea) {
      largestArea = area;
      largestPage = source.page;
    }
    const scaleX = source.width / source.rect.width;
    const scaleY = source.height / source.rect.height;
    draws.push({
      page: source.page,
      sx: (left - source.rect.left) * scaleX,
      sy: (top - source.rect.top) * scaleY,
      sw: (right - left) * scaleX,
      sh: (bottom - top) * scaleY,
      dx: (left - selection.left) * scale,
      dy: (top - selection.top) * scale,
      dw: (right - left) * scale,
      dh: (bottom - top) * scale,
    });
  }
  if (draws.length === 0) return null;
  return {
    width,
    height,
    page: containingPage ?? largestPage ?? draws[0].page,
    draws,
  };
}
