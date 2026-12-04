import { describe, expect, it } from "vitest";
import { extractAccentFromRgbaPixels } from "./org-logo-accent";

function solidPixels(r: number, g: number, b: number, a = 255, count = 16): Uint8ClampedArray {
  const data = new Uint8ClampedArray(count * 4);
  for (let i = 0; i < count; i++) {
    data[i * 4] = r;
    data[i * 4 + 1] = g;
    data[i * 4 + 2] = b;
    data[i * 4 + 3] = a;
  }
  return data;
}

describe("extractAccentFromRgbaPixels", () => {
  it("extracts a clamped hsl accent from a chromatic logo", () => {
    const accent = extractAccentFromRgbaPixels(solidPixels(24, 144, 255));
    expect(accent).toMatch(/^hsl\(\d+ \d+% 46%\)$/);
  });

  it("returns null for grayscale, black, white, or transparent logos", () => {
    expect(extractAccentFromRgbaPixels(solidPixels(0, 0, 0, 255))).toBeNull();
    expect(extractAccentFromRgbaPixels(solidPixels(255, 255, 255, 255))).toBeNull();
    expect(extractAccentFromRgbaPixels(solidPixels(128, 128, 128, 255))).toBeNull();
    expect(extractAccentFromRgbaPixels(solidPixels(24, 144, 255, 0))).toBeNull();
  });
});
