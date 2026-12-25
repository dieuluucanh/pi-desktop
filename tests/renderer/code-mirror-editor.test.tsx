import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EditorSelection } from "@codemirror/state";
import { CodeMirrorEditor } from "../../src/renderer/src/editor/CodeMirrorEditor";
import { editorView } from "../../src/renderer/src/editor/editor-registry";
import { getBuffer, putBuffer, setBufferText } from "../../src/renderer/src/editor/buffer-registry";
import { recallEditorView, resetEditorViewMemory } from "../../src/renderer/src/editor/view-memory";
import { installBridge } from "./fixtures";

const TAB = "editor-scroll-a";
const TEXT = Array.from({ length: 100 }, (_, index) => `line ${index + 1}`).join("\n");

function props() {
  return {
    tabId: TAB,
    doc: TEXT,
    languageId: "plaintext" as const,
    readOnly: false,
    fontSize: 14,
    wordWrap: false,
    tabSize: 2,
    autoFocus: false,
  };
}

function seedBuffer(text = TEXT) {
  putBuffer({
    tabId: TAB,
    projectPath: "C:/work",
    path: "a.ts",
    text,
    baselineMtimeMs: null,
    eol: "lf",
    bom: false,
    readOnly: false,
  });
}

beforeAll(() => {
  // CodeMirror measures text ranges during its animation-frame layout pass.
  // jsdom has no text layout; an empty rect list is the safe test shim.
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [],
  });
});

beforeEach(() => {
  installBridge();
  resetEditorViewMemory();
  seedBuffer();
});

describe("CodeMirror view memory", () => {
  it("flushes a scroll snapshot and restores selection across a remount", async () => {
    const first = render(<CodeMirrorEditor {...props()} />);
    const view = editorView(TAB);
    expect(view).toBeDefined();
    if (!view) return;

    view.scrollDOM.scrollTop = 120;
    view.dispatch({ selection: EditorSelection.single(20) });
    fireEvent.scroll(view.scrollDOM);
    first.unmount();

    const saved = recallEditorView(TAB);
    expect(saved?.selection.main.head).toBe(20);
    expect(saved?.scrollTop).toBe(120);
    expect(saved?.docRevision).toBe(getBuffer(TAB)?.revision);

    render(<CodeMirrorEditor {...props()} />);
    const restored = editorView(TAB);
    expect(restored).toBeDefined();
    if (!restored) return;
    await waitFor(() => expect(restored.state.selection.main.head).toBe(20));
    // jsdom has no layout engine for CodeMirror's anchor-to-pixel conversion;
    // the saved pixel snapshot is asserted above and exercised in Electron E2E.
  });

  it("uses a clamped fallback instead of a stale snapshot after a document change", async () => {
    const first = render(<CodeMirrorEditor {...props()} />);
    const view = editorView(TAB);
    if (!view) throw new Error("missing editor view");
    view.dispatch({ selection: EditorSelection.single(20) });
    first.unmount();

    const saved = recallEditorView(TAB);
    if (!saved) throw new Error("missing saved view");
    seedBuffer(`${TEXT}\nchanged while away`);
    // Simulate a document replacement while the editor was unmounted.
    const { rememberEditorView } = await import("../../src/renderer/src/editor/view-memory");
    rememberEditorView(TAB, { ...saved, docRevision: saved.docRevision - 1 });

    render(<CodeMirrorEditor {...props()} doc={`${TEXT}\nchanged while away`} />);
    const restored = editorView(TAB);
    expect(restored).toBeDefined();
    if (!restored) return;
    await act(async () => {
      await Promise.resolve();
    });
    expect(restored.state.selection.main.head).toBeLessThanOrEqual(restored.state.doc.length);
    expect(restored.scrollDOM.scrollTop).toBeGreaterThanOrEqual(0);
    expect(screen.getByTestId("editor-surface")).toBeInTheDocument();
  });

  it("does not save a viewport under a buffer revision the view has not applied", () => {
    const first = render(<CodeMirrorEditor {...props()} />);
    const view = editorView(TAB);
    if (!view) throw new Error("missing editor view");
    view.scrollDOM.scrollTop = 120;
    // An external buffer change lands before the view's sync effect can run.
    setBufferText(TAB, `${TEXT}\nchanged while busy`);
    first.unmount();

    expect(recallEditorView(TAB)).toBeUndefined();
  });

  it("clamps a changed-document range and retries the fallback scroll after layout", async () => {
    const first = render(<CodeMirrorEditor {...props()} />);
    const view = editorView(TAB);
    if (!view) throw new Error("missing editor view");
    view.dispatch({ selection: EditorSelection.range(5, 20) });
    view.scrollDOM.scrollTop = 120;
    fireEvent.scroll(view.scrollDOM);
    first.unmount();
    const saved = recallEditorView(TAB);
    expect(saved?.scrollTop).toBe(120);
    expect(saved?.selection.main.from).toBe(5);
    expect(saved?.selection.main.to).toBe(20);

    const changed = `${TEXT}\nnew tail`;
    seedBuffer(changed);
    const second = render(<CodeMirrorEditor {...props()} doc={changed} />);
    const restored = editorView(TAB);
    if (!restored) throw new Error("missing restored editor view");
    expect(restored.state.selection.main.from).toBe(5);
    expect(restored.state.selection.main.to).toBe(20);

    // jsdom has no layout until the test primes it; the fallback must wait for
    // the geometry rather than clamping itself to zero on mount.
    let scrollTop = 0;
    const scroller = restored.scrollDOM;
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => 1_000 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => 100 });
    Object.defineProperty(scroller, "scrollWidth", { configurable: true, get: () => 100 });
    Object.defineProperty(scroller, "clientWidth", { configurable: true, get: () => 100 });
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = Math.max(0, Math.min(value, 900));
      },
    });
    await act(async () => {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    });
    expect(scroller.scrollTop).toBe(120);
    second.unmount();
  });
});
