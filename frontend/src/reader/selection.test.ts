import { describe, expect, it } from "vitest";
import { placeSelectionPalette, selectionBounds } from "./selection";

describe("selectionBounds", () => {
  it("unions multiline selection rects and returns null when empty", () => {
    expect(selectionBounds([])).toBeNull();
    expect(
      selectionBounds([
        { left: 10, top: 100, right: 210, bottom: 120 },
        { left: 40, top: 124, right: 160, bottom: 142 },
      ]),
    ).toEqual({ left: 10, top: 100, right: 210, bottom: 142 });
  });
});

describe("placeSelectionPalette", () => {
  const viewport = { left: 0, top: 0, right: 1000, bottom: 800 };
  const palette = { width: 280, height: 90 };

  it("places the palette below selected lines when it fits", () => {
    expect(
      placeSelectionPalette(
        { left: 120, top: 100, right: 300, bottom: 140 },
        viewport,
        palette,
      ),
    ).toEqual({ left: 120, top: 148 });
  });

  it("moves above selected lines when below would leave the visible scroll area", () => {
    expect(
      placeSelectionPalette(
        { left: 120, top: 700, right: 300, bottom: 740 },
        viewport,
        palette,
      ),
    ).toEqual({ left: 120, top: 602 });
  });

  it("clamps horizontally to the visible scroll area", () => {
    expect(
      placeSelectionPalette(
        { left: 900, top: 100, right: 980, bottom: 140 },
        viewport,
        palette,
      ).left,
    ).toBe(712);
    expect(
      placeSelectionPalette(
        { left: -80, top: 100, right: 120, bottom: 140 },
        viewport,
        palette,
      ).left,
    ).toBe(8);
  });

  it("clamps vertically when neither side has room", () => {
    const placed = placeSelectionPalette(
      { left: 100, top: 100, right: 900, bottom: 700 },
      viewport,
      palette,
    );
    expect(placed.top).toBeGreaterThanOrEqual(8);
    expect(placed.top + palette.height).toBeLessThanOrEqual(792);
  });
});
