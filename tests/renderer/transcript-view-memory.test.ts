import { beforeEach, describe, expect, it } from "vitest";
import {
  TRANSCRIPT_VIEW_MEMORY_LIMIT,
  captureTranscriptView,
  fallbackTranscriptScrollTop,
  forgetTranscriptView,
  recallTranscriptView,
  rememberTranscriptView,
  resetTranscriptViewMemory,
  resolveTranscriptAnchor,
  transcriptViewGeneration,
  type TranscriptViewEntry,
} from "../../src/renderer/src/session/transcript-view-memory";

function items(count: number): { id: string }[] {
  return Array.from({ length: count }, (_, index) => ({ id: `item-${index}` }));
}

function entry(overrides: Partial<TranscriptViewEntry> = {}): TranscriptViewEntry {
  return {
    anchorItemId: "item-4",
    anchorIndex: 4,
    anchorOffsetPx: 12,
    savedScrollTop: 400,
    pinned: false,
    neighbors: [
      { itemId: "item-2", index: 2 },
      { itemId: "item-3", index: 3 },
      { itemId: "item-5", index: 5 },
      { itemId: "item-6", index: 6 },
    ],
    ...overrides,
  };
}

beforeEach(() => resetTranscriptViewMemory());

describe("transcript view memory", () => {
  it("round-trips pinned state and isolates entries by tab", () => {
    rememberTranscriptView("a", entry({ pinned: true }));
    rememberTranscriptView("b", entry({ anchorItemId: "other", savedScrollTop: 99 }));

    expect(recallTranscriptView("a")).toMatchObject({ pinned: true, savedScrollTop: 400 });
    expect(recallTranscriptView("b")).toMatchObject({
      anchorItemId: "other",
      savedScrollTop: 99,
      pinned: false,
    });
  });

  it("evicts the least-recently-used entry and promotes reads", () => {
    for (let index = 0; index < TRANSCRIPT_VIEW_MEMORY_LIMIT; index += 1) {
      rememberTranscriptView(`tab-${index}`, entry({ savedScrollTop: index }));
    }
    expect(recallTranscriptView("tab-0")?.savedScrollTop).toBe(0);
    rememberTranscriptView("new", entry());

    expect(recallTranscriptView("tab-1")).toBeUndefined();
    expect(recallTranscriptView("tab-0")).toBeDefined();
    expect(recallTranscriptView("new")).toBeDefined();
  });

  it("forgets and resets explicitly, and clones returned entries", () => {
    const saved = entry();
    rememberTranscriptView("a", saved);
    saved.neighbors = [];
    const recalled = recallTranscriptView("a");
    recalled!.neighbors = [];
    expect(recallTranscriptView("a")?.neighbors).toHaveLength(4);

    forgetTranscriptView("a");
    expect(recallTranscriptView("a")).toBeUndefined();
    rememberTranscriptView("b", entry());
    resetTranscriptViewMemory();
    expect(recallTranscriptView("b")).toBeUndefined();
  });

  it("rejects writes from an invalidated lifecycle", () => {
    const generation = transcriptViewGeneration("a");
    forgetTranscriptView("a");
    rememberTranscriptView("a", entry(), generation);
    expect(recallTranscriptView("a")).toBeUndefined();
  });

  it("invalidates outstanding generations on reset", () => {
    const generation = transcriptViewGeneration("a");
    resetTranscriptViewMemory();
    rememberTranscriptView("a", entry(), generation);
    expect(recallTranscriptView("a")).toBeUndefined();
  });

  it("normalizes invalid numeric values instead of storing bad offsets", () => {
    rememberTranscriptView("a", entry({ savedScrollTop: Number.NaN }));
    expect(recallTranscriptView("a")).toBeUndefined();
    rememberTranscriptView("b", entry({ savedScrollTop: -20, anchorOffsetPx: -4 }));
    expect(recallTranscriptView("b")).toMatchObject({
      savedScrollTop: 0,
      anchorOffsetPx: 0,
    });
  });
});

describe("transcript anchor capture and resolution", () => {
  it("captures a partially visible row and its intra-row offset", () => {
    const captured = captureTranscriptView({
      items: items(8),
      rows: [
        { itemId: "item-2", index: 2, start: 200, size: 100 },
        { itemId: "item-3", index: 3, start: 300, size: 100 },
        { itemId: "item-4", index: 4, start: 400, size: 100 },
      ],
      scrollTop: 350,
      scrollHeight: 800,
      clientHeight: 100,
      pinned: false,
    });

    expect(captured).toMatchObject({
      anchorItemId: "item-3",
      anchorIndex: 3,
      anchorOffsetPx: 50,
      savedScrollTop: 350,
      pinned: false,
    });
    expect(captured?.neighbors).toEqual([
      { itemId: "item-1", index: 1 },
      { itemId: "item-2", index: 2 },
      { itemId: "item-4", index: 4 },
      { itemId: "item-5", index: 5 },
    ]);
  });

  it("uses the nearest visible virtual row rather than requiring every row in the DOM", () => {
    const captured = captureTranscriptView({
      items: items(100),
      rows: [
        { itemId: "item-40", index: 40, start: 3_840, size: 96 },
        { itemId: "item-41", index: 41, start: 3_936, size: 96 },
      ],
      scrollTop: 3_950,
      scrollHeight: 9_600,
      clientHeight: 400,
      pinned: false,
    });

    expect(captured).toMatchObject({ anchorItemId: "item-41", anchorOffsetPx: 14 });
  });

  it("returns null for empty or unreadable geometry", () => {
    expect(
      captureTranscriptView({
        items: [],
        rows: [],
        scrollTop: 0,
        scrollHeight: 0,
        clientHeight: 400,
        pinned: true,
      }),
    ).toBeNull();
    expect(
      captureTranscriptView({
        items: items(1),
        rows: [],
        scrollTop: 0,
        scrollHeight: 100,
        clientHeight: 400,
        pinned: true,
      }),
    ).toBeNull();
    expect(
      captureTranscriptView({
        items: items(1),
        rows: [{ itemId: "item-0", index: 0, start: 0, size: 100 }],
        scrollTop: Number.NaN,
        scrollHeight: 100,
        clientHeight: 400,
        pinned: true,
      }),
    ).toBeNull();
  });

  it("prefers an exact surviving anchor and preserves its offset", () => {
    expect(resolveTranscriptAnchor(entry(), items(8))).toEqual({
      itemId: "item-4",
      index: 4,
      offsetPx: 12,
      source: "anchor",
    });
  });

  it("uses the nearest surviving neighbor when the anchor was pruned", () => {
    const current = items(8).filter((item) => item.id !== "item-4" && item.id !== "item-5");
    expect(resolveTranscriptAnchor(entry(), current)).toMatchObject({
      itemId: "item-3",
      index: 3,
      offsetPx: 0,
      source: "neighbor",
    });
  });

  it("returns null when no anchor or neighbor survives", () => {
    expect(
      resolveTranscriptAnchor(
        entry({
          anchorItemId: "gone",
          neighbors: [{ itemId: "also-gone", index: 1 }],
        }),
        items(3),
      ),
    ).toBeNull();
  });

  it("clamps the pixel fallback to the current content", () => {
    expect(fallbackTranscriptScrollTop(entry({ savedScrollTop: 900 }), 1_000, 400)).toBe(600);
    expect(fallbackTranscriptScrollTop(entry({ savedScrollTop: 100 }), 1_000, 400)).toBe(100);
    expect(fallbackTranscriptScrollTop(entry(), 100, 400)).toBe(0);
  });
});
