export type ZoomMode = "fit-width" | "fit-page" | number;

export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 4;

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
}

export function fromSavedZoom(zoom: number | null): ZoomMode {
  return zoom == null ? "fit-width" : zoom;
}

export function effectiveScale(
  mode: ZoomMode,
  fitWidth: number,
  fitPage: number,
): number {
  if (typeof mode === "number") return mode;
  return mode === "fit-page" ? fitPage : fitWidth;
}

export function persistedZoom(
  mode: ZoomMode,
  _fitWidth: number,
  fitPage: number,
): number | null {
  if (mode === "fit-width") return null;
  if (mode === "fit-page") return clampZoom(fitPage);
  return mode;
}

export function steppedZoom(
  mode: ZoomMode,
  factor: number,
  fitWidth: number,
  fitPage: number,
): number {
  return clampZoom(effectiveScale(mode, fitWidth, fitPage) * factor);
}
