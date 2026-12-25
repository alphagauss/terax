import { describe, expect, it } from "vitest";
import {
  clampEditorFontSize,
  clampEditorLineHeight,
  EDITOR_FONT_SIZE_DEFAULT,
  EDITOR_FONT_SIZE_MAX,
  EDITOR_FONT_SIZE_MIN,
  EDITOR_LINE_HEIGHT_DEFAULT,
  EDITOR_LINE_HEIGHT_MAX,
  EDITOR_LINE_HEIGHT_MIN,
} from "./store";

describe("clampEditorFontSize", () => {
  it("rounds and clamps valid values", () => {
    expect(clampEditorFontSize(14.6)).toBe(15);
    expect(clampEditorFontSize(EDITOR_FONT_SIZE_MIN - 1)).toBe(
      EDITOR_FONT_SIZE_MIN,
    );
    expect(clampEditorFontSize(EDITOR_FONT_SIZE_MAX + 1)).toBe(
      EDITOR_FONT_SIZE_MAX,
    );
  });

  it("falls back for non-finite values", () => {
    expect(clampEditorFontSize(Number.NaN)).toBe(EDITOR_FONT_SIZE_DEFAULT);
    expect(clampEditorFontSize(Number.POSITIVE_INFINITY)).toBe(
      EDITOR_FONT_SIZE_DEFAULT,
    );
  });
});

describe("clampEditorLineHeight", () => {
  it("rounds to two decimals and clamps to bounds", () => {
    expect(clampEditorLineHeight(1.546)).toBe(1.55);
    expect(clampEditorLineHeight(EDITOR_LINE_HEIGHT_MIN - 0.5)).toBe(
      EDITOR_LINE_HEIGHT_MIN,
    );
    expect(clampEditorLineHeight(EDITOR_LINE_HEIGHT_MAX + 1)).toBe(
      EDITOR_LINE_HEIGHT_MAX,
    );
  });

  it("falls back for non-finite values", () => {
    expect(clampEditorLineHeight(Number.NaN)).toBe(EDITOR_LINE_HEIGHT_DEFAULT);
    expect(clampEditorLineHeight(Number.NEGATIVE_INFINITY)).toBe(
      EDITOR_LINE_HEIGHT_DEFAULT,
    );
  });
});
