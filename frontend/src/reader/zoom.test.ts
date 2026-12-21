import { describe, expect, it } from "vitest";
import {
  effectiveScale,
  fromSavedZoom,
  persistedZoom,
  steppedZoom,
} from "./zoom";
import { isEditableTarget } from "./keyboard";

describe("zoom modes", () => {
  it("restores fit-width by default and numeric zoom when saved", () => {
    expect(fromSavedZoom(null)).toBe("fit-width");
    expect(fromSavedZoom(1.25)).toBe(1.25);
  });

  it("derives effective scale for fit and custom modes", () => {
    expect(effectiveScale("fit-width", 0.9, 0.7)).toBe(0.9);
    expect(effectiveScale("fit-page", 0.9, 0.7)).toBe(0.7);
    expect(effectiveScale(1.4, 0.9, 0.7)).toBe(1.4);
  });

  it("persists null for fit width, computed scale for fit page and numeric zoom", () => {
    expect(persistedZoom("fit-width", 0.9, 0.7)).toBeNull();
    expect(persistedZoom("fit-page", 0.9, 0.7)).toBe(0.7);
    expect(persistedZoom(1.3, 0.9, 0.7)).toBe(1.3);
  });

  it("steps from the effective scale and clamps zoom", () => {
    expect(steppedZoom("fit-width", 1.2, 1, 0.8)).toBeCloseTo(1.2, 9);
    expect(steppedZoom("fit-page", 1.2, 1, 0.8)).toBeCloseTo(0.96, 9);
    expect(steppedZoom(3.8, 1.5, 1, 0.8)).toBe(4);
    expect(steppedZoom(0.6, 0.5, 1, 0.8)).toBe(0.5);
  });
});

describe("isEditableTarget", () => {
  it("detects form fields and contenteditable elements", () => {
    expect(isEditableTarget({ tagName: "INPUT" })).toBe(true);
    expect(isEditableTarget({ tagName: "TEXTAREA" })).toBe(true);
    expect(isEditableTarget({ tagName: "SELECT" })).toBe(true);
    expect(isEditableTarget({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(isEditableTarget({ tagName: "BUTTON" })).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });
});
