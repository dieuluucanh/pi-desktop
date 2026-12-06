import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ExpandedEditorDialog } from "../../src/renderer/src/sessions/ExpandedEditorDialog";
import { ShortcutDispatcher } from "../../src/renderer/src/shortcuts/ShortcutDispatcher";
import { useAppStore } from "../../src/renderer/src/state/app-store";
import type { TabRecord } from "../../src/shared/session-ipc";
import { DEFAULT_PREFS } from "../../src/shared/prefs";
import { installBridge } from "./fixtures";

/**
 * Ctrl+G and the expanded editor (session-parity plan step 21).
 *
 * The dialog is the guaranteed path (terminal editors have no TTY here): it
 * opens with the expanded draft, shows a live count, saves back into the
 * composer and collapses a pasted document again on the way.
 *
 * Per-tab drafts plan step 3: the dialog captures the tab it was opened for, so
 * a tab switch (or a late OS-editor reply) cannot write A's text into B.
 */

const TAB = "tab-1";
const TAB_B = "tab-2";

function tab(id: string, title = id): TabRecord {
  return {
    id,
    kind: "session",
    cwd: "/work/app",
    title,
    sessionFile: `/profile/${id}.jsonl`,
    status: "idle",
    createdAt: 0,
    lastActiveAt: 0,
    model: "test-model",
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function stubEditor(editor: unknown): void {
  (window.pi as unknown as { share: { editor: unknown } }).share.editor = editor;
}

function openEditorFor(tabId: string): void {
  useAppStore.getState().openExpandedEditor(tabId);
}

function seed(): void {
  installBridge();
  useAppStore.setState({
    prefs: { ...DEFAULT_PREFS, drafts: { [TAB]: "hello", [TAB_B]: "other" } },
    tabs: [tab(TAB), tab(TAB_B)],
    activeTabId: TAB,
    expandedEditorOpen: false,
    expandedEditorTabId: null,
    expandedEditorError: null,
    expandedEditorBusy: false,
    pasteBodies: {},
    pasteCounter: 1,
    composerDrafts: {},
    keybindings: null,
    shortcutsHelpOpen: false,
    paletteOpen: false,
    shortcuts: { shortcuts: [] } as never,
  });
}

beforeEach(seed);

describe("ExpandedEditorDialog", () => {
  it("seeds the origin draft, counts it and saves back", async () => {
    openEditorFor(TAB);
    render(<ExpandedEditorDialog />);

    const box = screen.getByLabelText("Expanded prompt");
    expect(box).toHaveValue("hello");
    expect(screen.getByTestId("expanded-editor-count")).toHaveTextContent("5 chars · 1 lines");

    await userEvent.clear(box);
    await userEvent.type(box, "a{enter}b");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(useAppStore.getState().prefs.drafts[TAB]).toBe("a\nb");
    expect(useAppStore.getState().expandedEditorOpen).toBe(false);
    expect(useAppStore.getState().expandedEditorTabId).toBeNull();
  });

  it("cancels without touching the draft", async () => {
    openEditorFor(TAB);
    render(<ExpandedEditorDialog />);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(useAppStore.getState().prefs.drafts[TAB]).toBe("hello");
    expect(useAppStore.getState().expandedEditorOpen).toBe(false);
    expect(useAppStore.getState().expandedEditorTabId).toBeNull();
  });

  it("keeps the Save button on the origin tab after a tab switch", async () => {
    openEditorFor(TAB);
    render(<ExpandedEditorDialog />);
    useAppStore.setState({ activeTabId: TAB_B });

    const box = screen.getByLabelText("Expanded prompt");
    // The dialog still shows the text it was opened with; the switch only moves
    // the live selection.
    expect(box).toHaveValue("hello");
    await userEvent.clear(box);
    await userEvent.type(box, "edited for A");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(useAppStore.getState().prefs.drafts[TAB]).toBe("edited for A");
    expect(useAppStore.getState().prefs.drafts[TAB_B]).toBe("other");
  });

  it("keeps Ctrl+Enter on the origin tab after a tab switch", async () => {
    openEditorFor(TAB);
    render(<ExpandedEditorDialog />);
    useAppStore.setState({ activeTabId: TAB_B });

    const box = screen.getByLabelText("Expanded prompt");
    await userEvent.clear(box);
    await userEvent.type(box, "keyboard save for A");
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });

    expect(useAppStore.getState().prefs.drafts[TAB]).toBe("keyboard save for A");
    expect(useAppStore.getState().prefs.drafts[TAB_B]).toBe("other");
    expect(useAppStore.getState().expandedEditorOpen).toBe(false);
  });

  it("registers a collapsed paste for the origin tab, not the selected one", async () => {
    openEditorFor(TAB);
    render(<ExpandedEditorDialog />);
    useAppStore.setState({ activeTabId: TAB_B });

    const long = Array.from({ length: 12 }, (_, index) => `line ${index}`).join("\n");
    fireEvent.change(screen.getByLabelText("Expanded prompt"), { target: { value: long } });
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(useAppStore.getState().prefs.drafts[TAB]).toBe("[paste #1 +12 lines]");
    expect(useAppStore.getState().pasteBodies[TAB]?.[1]).toBe(long);
    expect(useAppStore.getState().pasteBodies[TAB_B]).toBeUndefined();
    expect(useAppStore.getState().prefs.drafts[TAB_B]).toBe("other");
  });

  it("writes an OS-editor result back and collapses a long result", async () => {
    const long = Array.from({ length: 40 }, (_, index) => `line ${index}`).join("\n");
    const editor = vi.fn(async () => ({ ok: true, text: long }));
    stubEditor(editor);

    await useAppStore.getState().openExternalEditor(TAB);

    expect(editor).toHaveBeenCalledWith("hello", null);
    expect(useAppStore.getState().prefs.drafts[TAB]).toBe("[paste #1 +40 lines]");
    expect(useAppStore.getState().prefs.drafts[TAB_B]).toBe("other");
  });

  it("opens the in-app editor when no OS editor is configured", async () => {
    stubEditor(async () => ({ ok: false, error: "No external editor is configured." }));

    await useAppStore.getState().openExternalEditor(TAB);

    expect(useAppStore.getState().expandedEditorOpen).toBe(true);
    expect(useAppStore.getState().expandedEditorTabId).toBe(TAB);
    expect(useAppStore.getState().expandedEditorError).toContain("No external editor");
  });

  it("keeps a deferred OS success on the captured origin after a tab switch", async () => {
    const pending = deferred<{ ok: boolean; text?: string }>();
    const editor = vi.fn(() => pending.promise);
    stubEditor(editor);
    openEditorFor(TAB);
    render(<ExpandedEditorDialog />);
    useAppStore.setState({ activeTabId: TAB_B });

    const running = useAppStore.getState().openExternalEditor(TAB);
    await waitFor(() => expect(editor).toHaveBeenCalledWith("hello", null));
    pending.resolve({ ok: true, text: "from the OS editor" });
    await running;

    expect(useAppStore.getState().prefs.drafts[TAB]).toBe("from the OS editor");
    expect(useAppStore.getState().prefs.drafts[TAB_B]).toBe("other");
    expect(useAppStore.getState().expandedEditorOpen).toBe(false);
  });

  it("keeps a deferred OS fallback on the captured origin after a tab switch", async () => {
    const pending = deferred<{ ok: boolean; error?: string }>();
    stubEditor(() => pending.promise);
    openEditorFor(TAB);
    render(<ExpandedEditorDialog />);
    useAppStore.setState({ activeTabId: TAB_B });

    const running = useAppStore.getState().openExternalEditor(TAB);
    pending.resolve({ ok: false, error: "No external editor is configured." });
    await running;

    expect(useAppStore.getState().expandedEditorOpen).toBe(true);
    expect(useAppStore.getState().expandedEditorTabId).toBe(TAB);
    expect(useAppStore.getState().expandedEditorError).toContain("No external editor");
    expect(useAppStore.getState().prefs.drafts[TAB]).toBe("hello");
    expect(useAppStore.getState().prefs.drafts[TAB_B]).toBe("other");
  });

  it("clears a stale shortcut invocation's busy state with no dialog open", async () => {
    const pending = deferred<{ ok: boolean; text?: string }>();
    stubEditor(() => pending.promise);

    // A plain Ctrl+G (no in-app dialog): the invocation still owns the pending
    // busy flag, because there is no dialog whose state would carry it.
    const running = useAppStore.getState().openExternalEditor(TAB);
    expect(useAppStore.getState().expandedEditorOpen).toBe(false);
    expect(useAppStore.getState().expandedEditorTabId).toBe(TAB);
    expect(useAppStore.getState().expandedEditorBusy).toBe(true);

    useAppStore.getState().setDraft(TAB, "newer text");
    pending.resolve({ ok: true, text: "stale editor text" });
    await running;

    expect(useAppStore.getState().prefs.drafts[TAB]).toBe("newer text");
    expect(useAppStore.getState().expandedEditorBusy).toBe(false);
    expect(useAppStore.getState().expandedEditorOpen).toBe(false);
    expect(useAppStore.getState().expandedEditorTabId).toBeNull();
  });

  it("completes a shortcut OS success on the unchanged origin after a tab switch", async () => {
    const pending = deferred<{ ok: boolean; text?: string }>();
    const editor = vi.fn(() => pending.promise);
    stubEditor(editor);

    const running = useAppStore.getState().openExternalEditor(TAB);
    useAppStore.setState({ activeTabId: TAB_B });
    pending.resolve({ ok: true, text: "shortcut text" });
    await running;

    expect(editor).toHaveBeenCalledWith("hello", null);
    expect(useAppStore.getState().prefs.drafts[TAB]).toBe("shortcut text");
    expect(useAppStore.getState().prefs.drafts[TAB_B]).toBe("other");
    expect(useAppStore.getState().expandedEditorOpen).toBe(false);
    expect(useAppStore.getState().expandedEditorBusy).toBe(false);
  });

  it("opens a shortcut fallback dialog on the captured origin after a tab switch", async () => {
    const pending = deferred<{ ok: boolean; error?: string }>();
    stubEditor(() => pending.promise);

    const running = useAppStore.getState().openExternalEditor(TAB);
    useAppStore.setState({ activeTabId: TAB_B });
    pending.resolve({ ok: false, error: "No external editor is configured." });
    await running;

    expect(useAppStore.getState().expandedEditorOpen).toBe(true);
    expect(useAppStore.getState().expandedEditorTabId).toBe(TAB);
    expect(useAppStore.getState().expandedEditorError).toContain("No external editor");
    expect(useAppStore.getState().prefs.drafts[TAB]).toBe("hello");
    expect(useAppStore.getState().prefs.drafts[TAB_B]).toBe("other");
  });

  it("does not take the busy flag from a dialog open for another tab", async () => {
    const pending = deferred<{ ok: boolean; text?: string }>();
    stubEditor(() => pending.promise);
    openEditorFor(TAB_B);
    render(<ExpandedEditorDialog />);

    const running = useAppStore.getState().openExternalEditor(TAB);
    expect(useAppStore.getState().expandedEditorOpen).toBe(true);
    expect(useAppStore.getState().expandedEditorTabId).toBe(TAB_B);
    expect(useAppStore.getState().expandedEditorBusy).toBe(false);

    pending.resolve({ ok: true, text: "stale A text" });
    await running;

    expect(screen.getByLabelText("Expanded prompt")).toHaveValue("other");
    expect(useAppStore.getState().expandedEditorOpen).toBe(true);
    expect(useAppStore.getState().expandedEditorTabId).toBe(TAB_B);
    expect(useAppStore.getState().expandedEditorBusy).toBe(false);
    expect(useAppStore.getState().prefs.drafts[TAB]).toBe("hello");
    expect(useAppStore.getState().prefs.drafts[TAB_B]).toBe("other");
  });

  it("ignores a shortcut for another tab while that tab's dialog has a pending OS request", async () => {
    const pending = deferred<{ ok: boolean; text?: string }>();
    const editor = vi.fn(() => pending.promise);
    stubEditor(editor);
    openEditorFor(TAB_B);
    render(<ExpandedEditorDialog />);

    // B's own OS request is genuinely pending.
    const runningB = useAppStore.getState().openExternalEditor(TAB_B);
    await waitFor(() => expect(editor).toHaveBeenCalledTimes(1));
    expect(useAppStore.getState().expandedEditorBusy).toBe(true);

    // A shortcut aimed at A must not invalidate B: no second editor, no state change.
    await useAppStore.getState().openExternalEditor(TAB);
    expect(editor).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().expandedEditorTabId).toBe(TAB_B);
    expect(useAppStore.getState().expandedEditorBusy).toBe(true);

    pending.resolve({ ok: true, text: "B result" });
    await runningB;

    expect(editor).toHaveBeenCalledWith("other", null);
    expect(useAppStore.getState().prefs.drafts[TAB_B]).toBe("B result");
    expect(useAppStore.getState().prefs.drafts[TAB]).toBe("hello");
    expect(useAppStore.getState().expandedEditorOpen).toBe(false);
    expect(useAppStore.getState().expandedEditorBusy).toBe(false);
  });

  it("does not reopen a cancelled dialog when its OS fallback lands late", async () => {
    const pending = deferred<{ ok: boolean; error?: string }>();
    stubEditor(() => pending.promise);
    openEditorFor(TAB);
    render(<ExpandedEditorDialog />);

    const running = useAppStore.getState().openExternalEditor(TAB);
    expect(useAppStore.getState().expandedEditorBusy).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(useAppStore.getState().expandedEditorOpen).toBe(false);

    pending.resolve({ ok: false, error: "No external editor is configured." });
    await running;

    expect(useAppStore.getState().expandedEditorOpen).toBe(false);
    expect(useAppStore.getState().expandedEditorTabId).toBeNull();
    expect(useAppStore.getState().expandedEditorBusy).toBe(false);
    expect(useAppStore.getState().expandedEditorError).toBeNull();
    expect(useAppStore.getState().prefs.drafts[TAB]).toBe("hello");
  });

  it("ignores a late OS result after a synchronous Save closed the dialog", async () => {
    const pending = deferred<{ ok: boolean; text?: string }>();
    stubEditor(() => pending.promise);
    openEditorFor(TAB);
    render(<ExpandedEditorDialog />);

    const running = useAppStore.getState().openExternalEditor(TAB);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    pending.resolve({ ok: true, text: "late editor text" });
    await running;

    expect(useAppStore.getState().prefs.drafts[TAB]).toBe("hello");
    expect(useAppStore.getState().expandedEditorOpen).toBe(false);
    expect(useAppStore.getState().expandedEditorBusy).toBe(false);
    expect(useAppStore.getState().expandedEditorTabId).toBeNull();
  });

  it("drops a late OS result when the origin draft changed meanwhile", async () => {
    const pending = deferred<{ ok: boolean; text?: string }>();
    stubEditor(() => pending.promise);
    openEditorFor(TAB);
    render(<ExpandedEditorDialog />);

    const running = useAppStore.getState().openExternalEditor(TAB);
    // Newer typing on the origin after the capture was taken.
    useAppStore.getState().setDraft(TAB, "newer text");
    pending.resolve({ ok: true, text: "stale editor text" });
    await running;

    expect(useAppStore.getState().prefs.drafts[TAB]).toBe("newer text");
    expect(useAppStore.getState().expandedEditorBusy).toBe(false);
    expect(useAppStore.getState().expandedEditorOpen).toBe(true);
  });

  it("drops a late OS result without disturbing a newer dialog for another tab", async () => {
    const pending = deferred<{ ok: boolean; text?: string }>();
    stubEditor(() => pending.promise);
    openEditorFor(TAB);
    render(<ExpandedEditorDialog />);

    const running = useAppStore.getState().openExternalEditor(TAB);
    // The user opens the dialog for B while A's OS editor is still running.
    openEditorFor(TAB_B);
    await waitFor(() => expect(screen.getByLabelText("Expanded prompt")).toHaveValue("other"));

    pending.resolve({ ok: true, text: "stale A text" });
    await running;

    expect(screen.getByLabelText("Expanded prompt")).toHaveValue("other");
    expect(useAppStore.getState().expandedEditorOpen).toBe(true);
    expect(useAppStore.getState().expandedEditorTabId).toBe(TAB_B);
    expect(useAppStore.getState().prefs.drafts[TAB]).toBe("hello");
    expect(useAppStore.getState().prefs.drafts[TAB_B]).toBe("other");
  });

  it("ignores Save after the origin tab closed", async () => {
    openEditorFor(TAB);
    render(<ExpandedEditorDialog />);
    useAppStore.setState({ tabs: [tab(TAB_B)] });

    const long = Array.from({ length: 12 }, (_, index) => `line ${index}`).join("\n");
    fireEvent.change(screen.getByLabelText("Expanded prompt"), { target: { value: long } });
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(useAppStore.getState().prefs.drafts[TAB]).toBe("hello");
    expect(useAppStore.getState().pasteBodies[TAB]).toBeUndefined();
    expect(useAppStore.getState().pasteCounter).toBe(1);
    expect(useAppStore.getState().expandedEditorOpen).toBe(false);
    expect(useAppStore.getState().expandedEditorTabId).toBeNull();
  });

  it("dismisses the dialog for a late OS result whose origin closed", async () => {
    const pending = deferred<{ ok: boolean; text?: string }>();
    stubEditor(() => pending.promise);
    openEditorFor(TAB);
    render(<ExpandedEditorDialog />);

    const running = useAppStore.getState().openExternalEditor(TAB);
    useAppStore.setState({ tabs: [tab(TAB_B)] });
    pending.resolve({ ok: true, text: "late text" });
    await running;

    expect(useAppStore.getState().prefs.drafts[TAB]).toBe("hello");
    expect(useAppStore.getState().expandedEditorOpen).toBe(false);
    expect(useAppStore.getState().expandedEditorTabId).toBeNull();
  });
});

describe("ShortcutDispatcher app.editor.external", () => {
  it("opens the expanded editor on Ctrl+G from inside the composer", async () => {
    const open = vi.fn(async () => undefined);
    useAppStore.setState({ openExternalEditor: open });
    render(
      <div>
        <ShortcutDispatcher />
        <textarea aria-label="composer" />
      </div>,
    );
    const box = screen.getByLabelText("composer");
    box.focus();
    const event = new KeyboardEvent("keydown", {
      key: "g",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    box.dispatchEvent(event);
    await waitFor(() => expect(open).toHaveBeenCalledWith(TAB));
    expect(event.defaultPrevented).toBe(true);
  });
});
