import { describe, expect, it } from "vitest";

import type { ExtensionWorkingState } from "../../src/shared/extension-ui";
import { extensionOwnsWork } from "../../src/renderer/src/state/extension-working";

/**
 * The dot's work-ownership predicate. It intentionally matches the Escape/busy
 * routing predicate (`extensionWorkingForTab`) and does **not** inherit the
 * working bar's `frames: []` indicator-visibility rule.
 */

function working(overrides: Partial<ExtensionWorkingState> = {}): ExtensionWorkingState {
  return {
    message: null,
    visible: null,
    frames: null,
    intervalMs: null,
    ...overrides,
  };
}

describe("extensionOwnsWork", () => {
  it("is false for a missing working state", () => {
    expect(extensionOwnsWork(null)).toBe(false);
    expect(extensionOwnsWork(undefined)).toBe(false);
  });

  it("is false when the extension hid the working surface", () => {
    expect(extensionOwnsWork(working({ message: "Working", visible: false }))).toBe(false);
  });

  it("is false when there is no working message", () => {
    expect(extensionOwnsWork(working({ message: null, visible: true }))).toBe(false);
  });

  it("is true for a visible working message", () => {
    expect(extensionOwnsWork(working({ message: "Working · ESC to pause", visible: true }))).toBe(
      true,
    );
  });

  it("stays true for a message with empty frames", () => {
    // The working bar hides its indicator when `frames` is an empty array, but
    // that is a rendering choice: the extension still owns the tab's work, so
    // the dot stays accent and Escape still routes as busy.
    expect(extensionOwnsWork(working({ message: "Working", visible: true, frames: [] }))).toBe(
      true,
    );
  });
});
