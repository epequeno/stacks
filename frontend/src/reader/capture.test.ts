import { describe, expect, it } from "vitest";
import { buildCaptureLayout, rectFromPoints } from "./capture";

describe("rectFromPoints", () => {
  it("normalizes any drag direction to a positive rectangle", () => {
    expect(rectFromPoints({ x: 50, y: 30 }, { x: 10, y: 70 })).toEqual({
      left: 10,
      top: 30,
      width: 40,
      height: 40,
    });
  });
});

describe("buildCaptureLayout", () => {
  const page = {
    page: 3,
    rect: { left: 100, top: 50, width: 400, height: 200 },
    width: 800,
    height: 400,
  };

  it("maps a single-page selection into canvas pixels and output pixels", () => {
    const layout = buildCaptureLayout(
      { left: 110, top: 60, width: 200, height: 100 },
      [page],
      1,
    );
    expect(layout).toEqual({
      width: 200,
      height: 100,
      page: 3,
      draws: [
        {
          page: 3,
          sx: 20,
          sy: 20,
          sw: 400,
          sh: 200,
          dx: 0,
          dy: 0,
          dw: 200,
          dh: 100,
        },
      ],
    });
  });

  it("caps output dimensions and includes scale in canvas and output mapping", () => {
    const huge = buildCaptureLayout(
      { left: 100, top: 50, width: 400, height: 200 },
      [page],
      2,
    );
    expect(huge?.width).toBe(800);
    expect(huge?.height).toBe(400);
    expect(huge?.draws[0].dw).toBe(800);

    const veryLarge = buildCaptureLayout(
      { left: 0, top: 0, width: 2000, height: 1000 },
      [
        {
          page: 1,
          rect: { left: 0, top: 0, width: 2000, height: 1000 },
          width: 4000,
          height: 2000,
        },
      ],
      2,
    );
    expect(veryLarge?.width).toBe(2400);
    expect(veryLarge?.height).toBe(1200);
    expect(veryLarge?.draws[0].dx).toBe(0);
    expect(veryLarge?.draws[0].dw).toBe(2400);
  });

  it("composes selections crossing a page gap and picks the center page", () => {
    const layout = buildCaptureLayout(
      { left: 10, top: 80, width: 100, height: 100 },
      [
        {
          page: 1,
          rect: { left: 0, top: 0, width: 200, height: 100 },
          width: 200,
          height: 100,
        },
        {
          page: 2,
          rect: { left: 0, top: 120, width: 200, height: 100 },
          width: 200,
          height: 100,
        },
      ],
      1,
    );
    expect(layout?.page).toBe(2);
    expect(layout?.width).toBe(100);
    expect(layout?.height).toBe(100);
    expect(layout?.draws).toHaveLength(2);
    expect(layout?.draws[0]).toMatchObject({ page: 1, dy: 0, dh: 20 });
    expect(layout?.draws[1]).toMatchObject({ page: 2, dy: 40, dh: 60 });
  });

  it("rejects tiny or off-page selections", () => {
    expect(buildCaptureLayout({ left: 0, top: 0, width: 4, height: 4 }, [page], 1)).toBeNull();
    expect(
      buildCaptureLayout({ left: 600, top: 500, width: 100, height: 100 }, [page], 1),
    ).toBeNull();
  });
});
