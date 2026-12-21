import { describe, expect, it } from "vitest";
import {
  ANCHOR_INSET,
  layoutPages,
  positionForScroll,
  scrollHeightForLayout,
  scrollTopForPosition,
  type PageBox,
} from "./position";

const sizes = [
  { page: 1, width: 600, height: 700 },
  { page: 2, width: 700, height: 500 },
  { page: 3, width: 500, height: 800 },
];

function metricsFor(boxes: PageBox[], clientHeight = 600) {
  const scrollHeight = scrollHeightForLayout(boxes, clientHeight, 64);
  return { clientHeight, scrollHeight, maxScroll: Math.max(0, scrollHeight - clientHeight) };
}

describe("reader position geometry", () => {
  it("lays out mixed page sizes with gaps and padding", () => {
    const boxes = layoutPages(sizes, 1, 20, 24);
    expect(boxes).toEqual([
      { page: 1, top: 24, height: 700 },
      { page: 2, top: 744, height: 500 },
      { page: 3, top: 1264, height: 800 },
    ]);
    const metrics = metricsFor(boxes);
    expect(metrics.scrollHeight).toBe(2128);
    expect(ANCHOR_INSET).toBe(24);
  });

  it("maps a scroll position in a page gap to the next page start", () => {
    const boxes = layoutPages(sizes, 1, 20, 24);
    const m = metricsFor(boxes);
    // probe = scrollTop + inset = 734, inside the 724..744 gap after page 1.
    const pos = positionForScroll(
      boxes,
      {
        scrollTop: 734 - ANCHOR_INSET,
        clientHeight: m.clientHeight,
        scrollHeight: m.scrollHeight,
      },
    );
    expect(pos).toEqual({ page: 2, offset: 0 });
  });

  it("round-trips fractional anchors across mixed page sizes", () => {
    const boxes = layoutPages(sizes, 1, 20, 24);
    const m = metricsFor(boxes);
    const target = { page: 2, offset: 0.4 };
    const scrollTop = scrollTopForPosition(boxes, target, {
      scrollTop: 0,
      clientHeight: m.clientHeight,
      scrollHeight: m.scrollHeight,
    });
    const back = positionForScroll(boxes, {
      scrollTop,
      clientHeight: m.clientHeight,
      scrollHeight: m.scrollHeight,
    });
    expect(back.page).toBe(2);
    expect(back.offset).toBeCloseTo(0.4, 9);
  });

  it("restores the bottom of the final page without drifting", () => {
    const boxes = layoutPages(sizes, 1, 20, 24);
    const m = metricsFor(boxes);
    const target = { page: 3, offset: 1 };
    const scrollTop = scrollTopForPosition(boxes, target, {
      scrollTop: 0,
      clientHeight: m.clientHeight,
      scrollHeight: m.scrollHeight,
    });
    expect(scrollTop).toBe(m.maxScroll);
    expect(
      positionForScroll(boxes, {
        scrollTop,
        clientHeight: m.clientHeight,
        scrollHeight: m.scrollHeight,
      }),
    ).toEqual({ page: 3, offset: 1 });
  });

  it("does not drift after repeated zoom changes", () => {
    let scale = 1;
    let boxes = layoutPages(sizes, scale, 20, 24);
    let m = metricsFor(boxes, 640);
    let scrollTop = scrollTopForPosition(
      boxes,
      { page: 2, offset: 0.35 },
      { scrollTop: 0, clientHeight: m.clientHeight, scrollHeight: m.scrollHeight },
    );
    let got = positionForScroll(boxes, {
      scrollTop,
      clientHeight: m.clientHeight,
      scrollHeight: m.scrollHeight,
    });
    expect(got.page).toBe(2);
    expect(got.offset).toBeCloseTo(0.35, 9);

    for (const nextScale of [1.5, 2, 0.75, 1.25, 1]) {
      scale = nextScale;
      boxes = layoutPages(sizes, scale, 20, 24);
      m = metricsFor(boxes, 640);
      scrollTop = scrollTopForPosition(
        boxes,
        got,
        { scrollTop: 0, clientHeight: m.clientHeight, scrollHeight: m.scrollHeight },
      );
      got = positionForScroll(boxes, {
        scrollTop,
        clientHeight: m.clientHeight,
        scrollHeight: m.scrollHeight,
      });
      expect(got.page).toBe(2);
      expect(got.offset).toBeCloseTo(0.35, 6);
    }
  });
});
