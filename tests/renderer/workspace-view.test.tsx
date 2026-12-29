import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The session↔editor integration case only needs the editor surface to mount;
// jsdom cannot lay out a real CodeMirror, so keep this test on view-memory wiring.
vi.mock("../../src/renderer/src/views/EditorTabView", () => ({
  EditorTabView: ({ tab }: { tab: { id: string } }) => (
    <div data-testid="editor-surface">{tab.id}</div>
  ),
}));

import {
  createTranscriptState,
  type TranscriptItem,
} from "../../src/renderer/src/session/session-events";
import {
  recallTranscriptView,
  resetTranscriptViewMemory,
} from "../../src/renderer/src/session/transcript-view-memory";
import { useAppStore, type AppStateShape } from "../../src/renderer/src/state/app-store";
import {
  createComposerDraft,
  withDraftSelection,
} from "../../src/renderer/src/session/composer-draft";
import { beginTabDrag } from "../../src/renderer/src/state/tab-drag-session";
import { WorkspaceView } from "../../src/renderer/src/views/WorkspaceView";
import { DEFAULT_PREFS } from "../../src/shared/prefs";
import type { GridLayout } from "../../src/shared/session-grid";
import type { TabRecord } from "../../src/shared/session-ipc";
import { installBridge } from "./fixtures";
import {
  primeTranscriptMemoryGeometry,
  settleMemoryFrames,
} from "./fixtures/transcript-memory-geometry";

/**
 * The session view: grid or solo (2026-11-03 plan step 11).
 *
 * This is the shell's `session` view, so it owns two decisions:
 *
 *  - **which surface** — the remembered grid, or the one tab full-size when the
 *    user opened something no pane holds (`gridMode`, unit tested in shared);
 *  - **what main is told is visible** — the push that keeps a pane's Pi host
 *    awake. One push per actual change, exactly the pane set.
 */

const WORK = "C:/work/app";

function tab(id: string, title: string, lastActiveAt: number): TabRecord {
  return {
    id,
    kind: "session",
    cwd: WORK,
    title,
    sessionFile: null,
    status: "idle",
    createdAt: lastActiveAt,
    lastActiveAt,
    model: null,
  };
}

/**
 * Each test uses its own id prefix.
 *
 * `syncVisibleTabs` dedupes against the last set it pushed, and that key is
 * module state (the store is a singleton, as it is in the app). Distinct ids keep
 * every mount push observable instead of depending on test order.
 */
function setup(
  layout: GridLayout,
  panes: (string | null)[],
  options: { prefix?: string; extra?: Partial<AppStateShape> } = {},
): ReturnType<typeof installBridge> {
  const prefix = options.prefix ?? "tab";
  const handles = installBridge();
  useAppStore.setState({
    view: "session",
    project: { path: WORK, name: "app" },
    projects: [],
    projectsLoaded: true,
    prefs: {
      ...DEFAULT_PREFS,
      drafts: {},
      grid: { layout, lastMultiLayout: layout === "single" ? "two" : layout, panes },
    },
    tabs: Array.from(
      new Set([
        `${prefix}-1`,
        `${prefix}-2`,
        `${prefix}-3`,
        `${prefix}-c`,
        ...panes.filter((id): id is string => id !== null),
      ]),
      (id, index) => tab(id, id, index + 1),
    ),
    activeTabId: `${prefix}-1`,
    panePickerTarget: null,
    transcripts: {},
    sessionStates: {},
    extensionUi: {},
    tuiSurfaces: {},
    hint: null,
    ...options.extra,
  });
  return handles;
}

beforeEach(() => {
  installBridge();
});

describe("workspace view", () => {
  it("is the solo surface for the single layout", () => {
    setup("single", ["solo-1"], { prefix: "solo" });
    render(<WorkspaceView />);

    expect(screen.getByTestId("workspace-view")).toHaveAttribute("data-grid-mode", "solo");
    expect(screen.queryByTestId("pane-grid")).toBeNull();
    expect(screen.getByTestId("session-view")).toBeInTheDocument();
  });

  it("reveals the last multi layout at reduced opacity while dragging from Single", () => {
    setup("single", [null, null, null, null], { prefix: "drag" });
    useAppStore.setState({
      prefs: {
        ...useAppStore.getState().prefs,
        grid: {
          layout: "single",
          lastMultiLayout: "four",
          panes: ["drag-1", "drag-2", null, null],
        },
      },
    });
    beginTabDrag();

    render(<WorkspaceView />);

    const workspace = screen.getByTestId("workspace-view");
    expect(workspace).toHaveAttribute("data-grid-mode", "grid");
    expect(workspace).toHaveAttribute("data-drag-reveal", "true");
    expect(workspace).toHaveAttribute("data-layout", "four");
    expect(workspace.className).toContain("opacity-80");
    expect(screen.getByTestId("pane-grid")).toHaveAttribute("data-layout", "four");
    expect(screen.getByTestId("pane-1")).toBeInTheDocument();
  });

  it("restores solo when the drag ends without a drop", async () => {
    setup("single", [null, null, null, null], { prefix: "cancel" });
    useAppStore.setState({
      prefs: {
        ...useAppStore.getState().prefs,
        grid: {
          layout: "single",
          lastMultiLayout: "four",
          panes: ["cancel-1", "cancel-2", null, null],
        },
      },
    });
    beginTabDrag();

    render(<WorkspaceView />);
    expect(screen.getByTestId("workspace-view")).toHaveAttribute("data-grid-mode", "grid");

    fireEvent.dragEnd(window);

    await waitFor(() =>
      expect(screen.getByTestId("workspace-view")).toHaveAttribute("data-grid-mode", "solo"),
    );
    expect(screen.queryByTestId("pane-grid")).toBeNull();
  });

  it("shows the remembered grid when a pane holds the active tab", () => {
    setup("two", ["grid-1", "grid-2"], { prefix: "grid" });
    render(<WorkspaceView />);

    expect(screen.getByTestId("workspace-view")).toHaveAttribute("data-grid-mode", "grid");
    expect(screen.getByTestId("pane-grid")).toBeInTheDocument();
    expect(screen.getByTestId("pane-1")).toBeInTheDocument();
  });

  it("goes solo — without forgetting the layout — for a tab no pane holds", () => {
    setup("two", ["keep-1", "keep-2"], {
      prefix: "keep",
      extra: { activeTabId: "keep-3" },
    });
    render(<WorkspaceView />);

    expect(screen.getByTestId("workspace-view")).toHaveAttribute("data-grid-mode", "solo");
    expect(screen.queryByTestId("pane-grid")).toBeNull();
    // The layout and its assignments survive; clicking a pane's tab returns to it.
    expect(useAppStore.getState().prefs.grid).toEqual({
      layout: "two",
      lastMultiLayout: "two",
      panes: ["keep-1", "keep-2"],
    });
  });

  it("returns to the grid when a pane's tab is activated", async () => {
    setup("two", ["back-1", "back-2"], {
      prefix: "back",
      extra: { activeTabId: "back-3" },
    });
    const { rerender } = render(<WorkspaceView />);
    expect(screen.getByTestId("workspace-view")).toHaveAttribute("data-grid-mode", "solo");

    await useAppStore.getState().activateTab("back-2");
    rerender(<WorkspaceView />);

    await waitFor(() =>
      expect(screen.getByTestId("workspace-view")).toHaveAttribute("data-grid-mode", "grid"),
    );
  });

  it("remounts a reassigned pane's composer for the newly assigned tab", () => {
    setup("two", ["swap-1", "swap-2"], { prefix: "swap" });
    useAppStore.setState((state) => ({
      prefs: {
        ...state.prefs,
        drafts: { "swap-1": "first", "swap-3": "third" },
      },
      composerDrafts: {
        "swap-1": withDraftSelection(createComposerDraft("first"), { start: 2, end: 2 }),
        "swap-3": withDraftSelection(createComposerDraft("third"), { start: 0, end: 5 }),
      },
    }));
    const { rerender } = render(<WorkspaceView />);
    expect((screen.getAllByLabelText("Prompt")[0] as HTMLTextAreaElement).value).toBe("first");

    // A pane reassignment reuses the same `TabSurface` slot; the composer is
    // keyed by tab id, so it remounts for the tab now in that pane.
    act(() => {
      useAppStore.setState((state) => ({
        activeTabId: "swap-3",
        prefs: {
          ...state.prefs,
          grid: { ...state.prefs.grid, panes: ["swap-3", "swap-2"] },
        },
      }));
    });
    rerender(<WorkspaceView />);

    const pane = screen.getAllByLabelText("Prompt")[0] as HTMLTextAreaElement;
    expect(pane.value).toBe("third");
    expect([pane.selectionStart, pane.selectionEnd]).toEqual([0, 5]);
    expect(pane).not.toHaveFocus();
  });

  it("renders Welcome when nothing is open", () => {
    setup("single", [], { prefix: "none", extra: { tabs: [], activeTabId: null } });
    render(<WorkspaceView />);

    expect(screen.queryByTestId("session-view")).toBeNull();
    expect(screen.getByRole("heading", { name: "Pi Desktop" })).toBeInTheDocument();
  });
});

describe("view range across layouts and tab kinds", () => {
  function noticeItems(prefix: string, count: number): TranscriptItem[] {
    return Array.from({ length: count }, (_, index) => ({
      kind: "notice",
      id: `${prefix}-${index}`,
      notice: {
        id: `${prefix}-n-${index}`,
        severity: "info",
        event: "notice",
        text: `notice ${index}`,
      },
    }));
  }

  function seedTranscripts(entries: Record<string, TranscriptItem[]>): void {
    useAppStore.setState({
      transcripts: Object.fromEntries(
        Object.entries(entries).map(([tabId, items]) => [
          tabId,
          { ...createTranscriptState(), items, hydrated: true },
        ]),
      ),
    });
  }

  beforeEach(() => {
    resetTranscriptViewMemory();
  });

  it("preserves a session's reading range across grid → solo → grid", async () => {
    setup("two", ["ws-a", "ws-b"], {
      prefix: "ws",
      extra: { activeTabId: "ws-a" },
    });
    seedTranscripts({ "ws-a": noticeItems("a", 3), "ws-b": noticeItems("b", 3) });

    const { rerender } = render(<WorkspaceView />);
    expect(screen.getByTestId("workspace-view")).toHaveAttribute("data-grid-mode", "grid");
    const left = primeTranscriptMemoryGeometry(
      screen.getByTestId("pane-0").querySelector('[data-testid="transcript"]') as HTMLElement,
    );
    left.write(200);
    fireEvent.scroll(left.element);
    left.write(150);
    fireEvent.scroll(left.element);
    await settleMemoryFrames();
    expect(recallTranscriptView("ws-a")).toMatchObject({
      anchorItemId: "a-1",
      anchorOffsetPx: 50,
      pinned: false,
    });

    // Solo the other tab; the ws-a pane unmounts and saves its range.
    act(() => {
      useAppStore.setState((state) => ({
        activeTabId: "ws-b",
        prefs: {
          ...state.prefs,
          grid: { layout: "single", lastMultiLayout: "two", panes: ["ws-b"] },
        },
      }));
    });
    rerender(<WorkspaceView />);
    expect(screen.getByTestId("workspace-view")).toHaveAttribute("data-grid-mode", "solo");
    expect(recallTranscriptView("ws-a")).toMatchObject({
      anchorItemId: "a-1",
      pinned: false,
    });

    // Back to the grid: ws-a remounts on its saved range.
    act(() => {
      useAppStore.setState((state) => ({
        prefs: {
          ...state.prefs,
          grid: { layout: "two", lastMultiLayout: "two", panes: ["ws-a", "ws-b"] },
        },
      }));
    });
    rerender(<WorkspaceView />);
    const restored = primeTranscriptMemoryGeometry(
      screen.getByTestId("pane-0").querySelector('[data-testid="transcript"]') as HTMLElement,
    );
    await settleMemoryFrames();
    expect(restored.read()).toBe(150);
  });

  it("preserves a session's reading range across session → editor → session", async () => {
    setup("single", ["se-session"], {
      prefix: "se",
      extra: { activeTabId: "se-session" },
    });
    act(() => {
      useAppStore.setState((state) => ({
        tabs: [
          ...state.tabs,
          {
            id: "se-editor",
            kind: "editor",
            cwd: WORK,
            title: "a.ts",
            filePath: "a.ts",
            sessionFile: null,
            status: "idle",
            createdAt: 10,
            lastActiveAt: 10,
            model: null,
          },
        ],
      }));
    });
    seedTranscripts({ "se-session": noticeItems("s", 3) });

    render(<WorkspaceView />);
    expect(screen.getByTestId("workspace-view")).toHaveAttribute("data-grid-mode", "solo");
    const session = primeTranscriptMemoryGeometry(screen.getByTestId("transcript"));
    session.write(200);
    fireEvent.scroll(session.element);
    session.write(150);
    fireEvent.scroll(session.element);
    await settleMemoryFrames();
    expect(recallTranscriptView("se-session")).toMatchObject({
      anchorItemId: "s-1",
      pinned: false,
    });

    act(() => {
      useAppStore.setState({ activeTabId: "se-editor" });
    });
    await waitFor(() => expect(screen.getByTestId("editor-surface")).toBeInTheDocument());
    expect(recallTranscriptView("se-session")).toMatchObject({
      anchorItemId: "s-1",
      pinned: false,
    });

    act(() => {
      useAppStore.setState({ activeTabId: "se-session" });
    });
    const restored = primeTranscriptMemoryGeometry(screen.getByTestId("transcript"));
    await settleMemoryFrames();
    expect(restored.read()).toBe(150);
  });
});

describe("the visible-set push", () => {
  it("sends every pane's tab once, after mount", async () => {
    const { visibleTabPushes } = setup("two", ["push1-a", "push1-b"], {
      prefix: "push1",
      extra: { activeTabId: "push1-a" },
    });

    render(<WorkspaceView />);

    await waitFor(() => expect(visibleTabPushes.at(-1)).toEqual(["push1-a", "push1-b"]));
  });

  it("sends the revealed panes while dragging and narrows again on cancel", async () => {
    const { visibleTabPushes } = setup("single", [null, null, null, null], {
      prefix: "push-drag",
    });
    useAppStore.setState({
      prefs: {
        ...useAppStore.getState().prefs,
        grid: {
          layout: "single",
          lastMultiLayout: "two",
          panes: ["push-drag-1", "push-drag-2", null, null],
        },
      },
    });
    beginTabDrag();

    render(<WorkspaceView />);

    await waitFor(() => expect(visibleTabPushes.at(-1)).toEqual(["push-drag-1", "push-drag-2"]));

    fireEvent.dragEnd(window);

    await waitFor(() => expect(visibleTabPushes.at(-1)).toEqual(["push-drag-1"]));
  });

  it("sends only the active tab in solo", async () => {
    const { visibleTabPushes } = setup("two", ["push2-a", "push2-b"], {
      prefix: "push2",
      extra: { activeTabId: "push2-c" },
    });

    render(<WorkspaceView />);

    await waitFor(() => expect(visibleTabPushes.at(-1)).toEqual(["push2-c"]));
  });

  it("sends nothing again for an unchanged set", async () => {
    const { visibleTabPushes } = setup("two", ["push3-a", "push3-b"], {
      prefix: "push3",
      extra: { activeTabId: "push3-a" },
    });
    const { rerender } = render(<WorkspaceView />);
    await waitFor(() => expect(visibleTabPushes.at(-1)).toEqual(["push3-a", "push3-b"]));
    const count = visibleTabPushes.length;

    rerender(<WorkspaceView />);

    expect(visibleTabPushes.length).toBe(count);
  });

  it("follows a pane change", async () => {
    const { visibleTabPushes } = setup("two", ["push4-a", "push4-b"], {
      prefix: "push4",
      extra: { activeTabId: "push4-a" },
    });
    render(<WorkspaceView />);
    await waitFor(() => expect(visibleTabPushes.at(-1)).toEqual(["push4-a", "push4-b"]));

    // The focused tab comes first, then the other panes.
    await useAppStore.getState().assignPaneTab(1, "push4-c");
    expect(useAppStore.getState().activeTabId).toBe("push4-c");

    await waitFor(() => expect(visibleTabPushes.at(-1)).toEqual(["push4-c", "push4-a"]));
  });
});
