import { describe, expect, it } from "vitest";
import {
  clampBoundsToViewport,
  cssPxBoundsToDip,
  senderZoom,
  type WebBoundsSender,
} from "../../src/main/web-bounds";
import type { WebTabBounds } from "../../src/shared/web-tabs";

function rect(overrides: Partial<WebTabBounds> = {}): WebTabBounds {
  return { x: 12.4, y: 8.6, width: 300.2, height: 200.6, visible: true, ...overrides };
}

function eventWithZoom(factor: unknown): { sender: WebBoundsSender } {
  return { sender: { getZoomFactor: () => factor as number } };
}

describe("senderZoom", () => {
  it("uses the sender's finite positive factor", () => {
    expect(senderZoom(eventWithZoom(0.9))).toBe(0.9);
    expect(senderZoom(eventWithZoom(2))).toBe(2);
  });

  it("falls back to 1 without a sender or with a non-finite factor", () => {
    expect(senderZoom({})).toBe(1);
    expect(senderZoom(null)).toBe(1);
    expect(senderZoom(eventWithZoom(Number.NaN))).toBe(1);
    expect(senderZoom(eventWithZoom(-1))).toBe(1);
    expect(senderZoom({ sender: {} })).toBe(1);
  });
});

describe("cssPxBoundsToDip", () => {
  it("scales every supported zoom level and rounds", () => {
    for (const factor of [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.25, 2, 3]) {
      const dip = cssPxBoundsToDip(rect(), factor);
      expect(dip.x).toBe(Math.round(12.4 * factor));
      expect(dip.y).toBe(Math.round(8.6 * factor));
      expect(dip.width).toBe(Math.round(300.2 * factor));
      expect(dip.height).toBe(Math.round(200.6 * factor));
    }
  });

  it("falls back to 1 for invalid factors and never returns negative sizes", () => {
    expect(cssPxBoundsToDip(rect(), Number.NaN)).toEqual(cssPxBoundsToDip(rect(), 1));
    expect(cssPxBoundsToDip(rect({ width: -5, height: -9 }), 0.9)).toMatchObject({
      width: 0,
      height: 0,
    });
  });

  it("preserves visible, including the hidden overlay state", () => {
    expect(cssPxBoundsToDip(rect({ visible: false }), 0.9).visible).toBe(false);
  });

  it("uses the new zoom when a fresh report arrives after a zoom change", () => {
    const windowDipWidth = 1000;
    const chromeCssWidth = 268 + 320 + 44;
    const hostCssAt = (factor: number): number =>
      (windowDipWidth - factor * chromeCssWidth) / factor;
    const before = cssPxBoundsToDip(rect({ x: 0, y: 0, width: hostCssAt(0.9), height: 100 }), 0.9);
    const after = cssPxBoundsToDip(rect({ x: 0, y: 0, width: hostCssAt(0.8), height: 100 }), 0.8);
    expect(before.width).toBe(431);
    expect(after.width).toBe(494);
    expect(after.width).not.toBe(before.width);
  });
});

describe("clampBoundsToViewport", () => {
  it("clips inside the window content area and preserves visible", () => {
    expect(
      clampBoundsToViewport(rect({ x: 900, y: 700, width: 500, height: 300, visible: false }), {
        width: 1000,
        height: 800,
      }),
    ).toEqual({ x: 900, y: 700, width: 100, height: 100, visible: false });
  });

  it("clamps negative origins and ignores an invalid viewport", () => {
    expect(
      clampBoundsToViewport(rect({ x: -20, y: -10, width: 300, height: 200 }), {
        width: 1000,
        height: 800,
      }),
    ).toMatchObject({ x: 0, y: 0, width: 300, height: 200 });
    const bounds = rect();
    expect(clampBoundsToViewport(bounds, { width: Number.NaN, height: 800 })).toEqual(bounds);
  });
});
