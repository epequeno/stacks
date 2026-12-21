export const ANCHOR_INSET = 24;

export interface PageSize {
  page: number;
  width: number;
  height: number;
}

export interface PageBox {
  page: number;
  top: number;
  height: number;
}

export interface ReadingPosition {
  page: number;
  offset: number;
}

export interface ScrollMetrics {
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function layoutPages(
  sizes: PageSize[],
  scale: number,
  gap: number,
  paddingTop: number,
): PageBox[] {
  let y = paddingTop;
  return sizes.map((size) => {
    const height = size.height * scale;
    const box: PageBox = { page: size.page, top: y, height };
    y += height + gap;
    return box;
  });
}

export function scrollHeightForLayout(
  boxes: PageBox[],
  clientHeight: number,
  paddingBottom: number,
): number {
  if (boxes.length === 0) return clientHeight;
  const last = boxes[boxes.length - 1];
  return Math.max(clientHeight, last.top + last.height + paddingBottom);
}

export function scrollTopForPosition(
  boxes: PageBox[],
  position: ReadingPosition,
  metrics: ScrollMetrics,
  anchorInset = ANCHOR_INSET,
): number {
  if (boxes.length === 0) return 0;
  const first = boxes[0];
  const last = boxes[boxes.length - 1];
  const page = clamp(Math.round(position.page), first.page, last.page);
  const box =
    boxes.find((candidate) => candidate.page === page) ??
    (page <= first.page ? first : last);
  const offset = clamp(position.offset, 0, 1);
  const raw = box.top + offset * box.height - anchorInset;
  const maxScroll = Math.max(0, metrics.scrollHeight - metrics.clientHeight);
  return clamp(raw, 0, maxScroll);
}

export function positionForScroll(
  boxes: PageBox[],
  metrics: ScrollMetrics,
  anchorInset = ANCHOR_INSET,
): ReadingPosition {
  if (boxes.length === 0) return { page: 1, offset: 0 };
  const maxScroll = Math.max(0, metrics.scrollHeight - metrics.clientHeight);
  const last = boxes[boxes.length - 1];
  if (maxScroll > 0.5 && metrics.scrollTop >= maxScroll - 0.5) {
    return { page: last.page, offset: 1 };
  }
  const probe = metrics.scrollTop + anchorInset;
  for (const box of boxes) {
    if (probe < box.top + box.height) {
      if (probe <= box.top) return { page: box.page, offset: 0 };
      return {
        page: box.page,
        offset: clamp((probe - box.top) / Math.max(1, box.height), 0, 1),
      };
    }
  }
  return { page: last.page, offset: 1 };
}
