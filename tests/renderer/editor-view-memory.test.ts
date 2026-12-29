import { beforeEach, describe, expect, it } from "vitest";
import { EditorSelection } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import {
  clearBuffersExcept,
  getBuffer,
  putBuffer,
  setBufferText,
  updateBufferPath,
} from "../../src/renderer/src/editor/buffer-registry";
import {
  EDITOR_VIEW_MEMORY_LIMIT,
  fallbackEditorPosition,
  fallbackEditorSelection,
  forgetEditorView,
  pruneEditorViewMemory,
  recallEditorView,
  rememberEditorView,
  resetEditorViewMemory,
  editorViewGeneration,
  type EditorViewEntry,
} from "../../src/renderer/src/editor/view-memory";

function entry(overrides: Partial<EditorViewEntry> = {}): EditorViewEntry {
  return {
    docRevision: 1,
    scrollSnapshot: {} as ReturnType<EditorView["scrollSnapshot"]>,
    selection: EditorSelection.single(4),
    scrollTop: 120,
    scrollLeft: 0,
    line: 2,
    column: 3,
    ...overrides,
  };
}

beforeEach(() => {
  resetEditorViewMemory();
  clearBuffersExcept(new Set());
});

describe("editor buffer revisions", () => {
  it("advances only when document text changes", () => {
    putBuffer({
      tabId: "revision-tab",
      projectPath: "C:/work",
      path: "a.ts",
      text: "one",
      baselineMtimeMs: null,
      eol: "lf",
      bom: false,
      readOnly: false,
    });
    const initial = getBuffer("revision-tab")!.revision;
    putBuffer({
      tabId: "revision-tab",
      projectPath: "C:/work",
      path: "a.ts",
      text: "one",
      baselineMtimeMs: 2,
      eol: "lf",
      bom: false,
      readOnly: false,
    });
    expect(getBuffer("revision-tab")!.revision).toBe(initial);
    setBufferText("revision-tab", "two");
    expect(getBuffer("revision-tab")!.revision).toBe(initial + 1);
    setBufferText("revision-tab", "two");
    expect(getBuffer("revision-tab")!.revision).toBe(initial + 1);
  });

  it("bumps the revision when the buffer path identity changes", () => {
    putBuffer({
      tabId: "path-tab",
      projectPath: "C:/work",
      path: "a.ts",
      text: "one",
      baselineMtimeMs: null,
      eol: "lf",
      bom: false,
      readOnly: false,
    });
    const initial = getBuffer("path-tab")!.revision;
    updateBufferPath("path-tab", "C:/work", "a.ts");
    expect(getBuffer("path-tab")!.revision).toBe(initial);
    updateBufferPath("path-tab", "C:/work", "b.ts");
    expect(getBuffer("path-tab")!.revision).toBe(initial + 1);
  });
});

describe("editor view memory", () => {
  it("round-trips snapshots and isolates tabs", () => {
    const saved = entry();
    rememberEditorView("a", saved);
    rememberEditorView("b", entry({ docRevision: 2, scrollTop: 500 }));
    expect(recallEditorView("a")).toBe(saved);
    expect(recallEditorView("b")?.scrollTop).toBe(500);
  });

  it("evicts least-recently-used entries and supports explicit cleanup", () => {
    for (let index = 0; index < EDITOR_VIEW_MEMORY_LIMIT; index += 1) {
      rememberEditorView(`tab-${index}`, entry({ docRevision: index }));
    }
    expect(recallEditorView("tab-0")).toBeDefined();
    rememberEditorView("new", entry());
    expect(recallEditorView("tab-1")).toBeUndefined();
    forgetEditorView("tab-0");
    expect(recallEditorView("tab-0")).toBeUndefined();
    resetEditorViewMemory();
    expect(recallEditorView("new")).toBeUndefined();
  });

  it("rejects writes from an invalidated lifecycle and prunes orphaned tabs", () => {
    const generation = editorViewGeneration("a");
    rememberEditorView("a", entry());
    rememberEditorView("b", entry());
    forgetEditorView("a");
    rememberEditorView("a", entry(), generation);
    expect(recallEditorView("a")).toBeUndefined();

    pruneEditorViewMemory(new Set(["b"]));
    expect(recallEditorView("a")).toBeUndefined();
    expect(recallEditorView("b")).toBeDefined();
  });

  it("prunes never-captured generations and never revalidates stale tokens", () => {
    const liveToken = editorViewGeneration("live-never-captured");
    const staleToken = editorViewGeneration("closed-never-captured");
    pruneEditorViewMemory(new Set(["live-never-captured"]));

    expect(editorViewGeneration("live-never-captured")).toBe(liveToken);
    expect(editorViewGeneration("closed-never-captured")).not.toBe(staleToken);
    rememberEditorView("closed-never-captured", entry(), staleToken);
    expect(recallEditorView("closed-never-captured")).toBeUndefined();
  });

  it("rejects invalid revisions and offsets", () => {
    rememberEditorView("bad", entry({ docRevision: -1 }));
    rememberEditorView("bad-offset", entry({ scrollTop: Number.NaN }));
    expect(recallEditorView("bad")).toBeUndefined();
    expect(recallEditorView("bad-offset")).toBeUndefined();
  });

  it("clamps fallback positions to the current document", () => {
    const doc = {
      lines: 2,
      line: (line: number) => ({ from: line === 1 ? 0 : 6, length: line === 1 ? 5 : 3 }),
    };
    expect(fallbackEditorPosition(doc, entry({ line: 2, column: 2 }))).toBe(7);
    expect(fallbackEditorPosition(doc, entry({ line: 99, column: 99 }))).toBe(9);
  });

  it("clamps every fallback selection range and keeps its metadata", () => {
    const doc = {
      length: 9,
      lines: 2,
      line: (line: number) => ({ from: line === 1 ? 0 : 6, length: line === 1 ? 5 : 3 }),
    };
    const saved = entry({
      line: 99,
      column: 99,
      selection: EditorSelection.create(
        [EditorSelection.range(0, 3), EditorSelection.cursor(500, -1, 2, 9)],
        1,
      ),
    });
    const selection = fallbackEditorSelection(doc, saved);

    expect(selection.ranges).toHaveLength(2);
    expect(selection.mainIndex).toBe(1);
    expect(selection.main.head).toBe(9);
    expect(selection.main.goalColumn).toBe(9);
    expect(selection.main.assoc).toBe(-1);
    expect(selection.main.bidiLevel).toBe(2);
    expect(selection.ranges[0]?.from).toBe(0);
    expect(selection.ranges[0]?.to).toBe(3);
  });

  it("keeps an undirectional range clamped and undirectional", () => {
    const doc = {
      length: 5,
      lines: 1,
      line: () => ({ from: 0, length: 5 }),
    };
    const saved = entry({
      line: 1,
      column: 2,
      selection: EditorSelection.create([EditorSelection.undirectionalRange(3, 99)], 0),
    });
    const selection = fallbackEditorSelection(doc, saved);

    expect(selection.ranges).toHaveLength(1);
    expect(selection.main.undirectional).toBe(true);
    expect(selection.main.from).toBe(1);
    expect(selection.main.to).toBe(3);
  });
});
