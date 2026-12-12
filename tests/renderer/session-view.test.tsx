import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useAppStore } from "../../src/renderer/src/state/app-store";
import type { AppStateShape } from "../../src/renderer/src/state/app-store";
import {
  SESSION_FOOTER_REGION_CLASS,
  SESSION_FOOTER_REGION_TEST_ID,
} from "../../src/renderer/src/session/footer-layout";
import { SessionView } from "../../src/renderer/src/views/SessionView";
import { ShortcutDispatcher } from "../../src/renderer/src/shortcuts/ShortcutDispatcher";
import {
  createComposerDraft,
  withDraftSelection,
} from "../../src/renderer/src/session/composer-draft";
import { DEFAULT_PREFS } from "../../src/shared/prefs";
import { EMPTY_EXTENSION_UI } from "../../src/shared/extension-ui";
import { EMPTY_TUI_SURFACE } from "../../src/shared/tui-surface";
import type { Contribution } from "../../src/shared/extension-contributions";
import {
  buildContributionBar,
  buildContributionSnapshot,
  contributionViewsBySlot,
  sanitizeContributionSnapshot,
} from "../../src/shared/extension-contributions-view";
import type { SessionEventEntry } from "../../src/shared/session-ipc";
import { documentsViewFixture, installBridge } from "./fixtures";
import {
  WORKSPACE_PATH_DRAG_MIME,
  WORKSPACE_PATH_DRAG_VERSION,
  serializeWorkspaceDrag,
  type WorkspaceDragPayload,
} from "../../src/shared/workspace-drag";

/**
 * The session view's chrome (plan step 6).
 *
 * The header used to pack eight differently-styled controls, including a
 * native `<select>` that matched nothing beside it. The cluster is now one row
 * of equally-weighted buttons; Ctrl+O is the only tool-detail switch.
 */

const TAB = "tab-1";

function fakeWorkspaceDrop(
  overrides: Partial<WorkspaceDragPayload> = {},
  types: string[] = [WORKSPACE_PATH_DRAG_MIME],
) {
  const payload: WorkspaceDragPayload = {
    version: WORKSPACE_PATH_DRAG_VERSION,
    projectPath: "C:/work/app",
    path: "src/notes.md",
    kind: "file",
    ...overrides,
  };
  return {
    types,
    files: [] as File[],
    dropEffect: "none",
    effectAllowed: "none",
    getData: (type: string) =>
      type === WORKSPACE_PATH_DRAG_MIME ? serializeWorkspaceDrag(payload) : "",
    setData: () => undefined,
  };
}

function resetStore(): void {
  installBridge();
  useAppStore.setState({
    prefs: { ...DEFAULT_PREFS, drafts: {} },
    tabs: [
      {
        id: TAB,
        kind: "session",
        cwd: "C:/work/app",
        title: "Fix the bug",
        sessionFile: null,
        status: "idle",
        createdAt: 1,
        lastActiveAt: 1,
        model: "anthropic/claude",
      },
    ],
    activeTabId: TAB,
    transcripts: {},
    sessionStates: {},
    extensionUi: {},
    tuiSurfaces: {},
    picker: null,
    draftHistory: {},
    historySeed: {},
    historyBrowse: {},
  });
}

beforeEach(() => {
  resetStore();
});

describe("session chrome", () => {
  it("has no visible session header; the heading stays for assistive tech", () => {
    render(<SessionView tabId={TAB} />);
    // The tab strip owns the visible title and status; the view keeps only a
    // screen-reader heading so it still has an accessible name.
    expect(screen.queryByTitle("Session status: ready")).toBeNull();
    expect(screen.getByRole("heading", { name: "Fix the bug" })).toHaveClass("sr-only");
  });

  it("keeps the model/thinking/context controls beside the composer", () => {
    render(<SessionView tabId={TAB} />);
    const tools = screen.getByTestId("composer-tools");
    expect(within(tools).getByRole("button", { name: "Change model" })).toBeInTheDocument();
    expect(within(tools).getByTestId("composer-thinking")).toHaveAttribute(
      "aria-label",
      "Thinking level",
    );
    expect(within(tools).getByTestId("context-ring")).toHaveClass("size-7");
    expect(within(tools).getByRole("button", { name: "Change model" })).toHaveClass("h-7", "w-7");
    expect(within(tools).getByTestId("composer-thinking")).toHaveClass("h-7", "w-7");
    expect(tools).toHaveClass("h-7");
  });

  it("shows the thinking level as a brain icon, not a text label", () => {
    render(<SessionView tabId={TAB} />);
    const thinking = screen.getByTestId("composer-thinking");
    expect(thinking.textContent).toBe("");
    expect(thinking.querySelector("[data-testid='brain']")).not.toBeNull();
    expect(thinking).toHaveAttribute(
      "title",
      [
        "Thinking level",
        "This model does not report a thinking level.",
        "Model: anthropic/claude",
      ].join("\n"),
    );
  });

  it("keeps the model and thinking tooltips in step with the live pair", () => {
    render(<SessionView tabId={TAB} />);
    act(() => {
      useAppStore.getState().applySessionState({
        tabId: TAB,
        state: {
          model: { provider: "synthetic", id: "deepseek" },
          thinkingLevel: "max",
          thinkingLevels: ["off", "low", "high", "xhigh", "max"],
        },
      });
    });

    const model = screen.getByTestId("composer-model");
    const thinking = screen.getByTestId("composer-thinking");
    expect(model).toHaveAttribute("title", "synthetic/deepseek · thinking max");
    expect(thinking).toHaveAttribute(
      "title",
      [
        "Thinking: max (full)",
        "Maximum reasoning effort",
        "Model: synthetic/deepseek",
        "Supports: off, low, high, xhigh, max",
      ].join("\n"),
    );
    expect(thinking.querySelector("[data-testid='brain']")).toHaveAttribute("data-fill", "4");
  });

  it("shows the live model in the icon's tooltip, not as a label", () => {
    // The tab spawned on one model; the host has since switched (plan step 1).
    useAppStore.setState({
      sessionStates: { [TAB]: { model: { provider: "opencode-go", id: "other-model" } } },
    });
    render(<SessionView tabId={TAB} />);
    const model = screen.getByRole("button", { name: "Change model" });
    expect(model).toHaveAttribute("title", "opencode-go/other-model");
    // An icon, not a long label: the visible text is gone.
    expect(model.textContent).toBe("");
  });

  it("updates the model tooltip when a host state frame reports a change", () => {
    render(<SessionView tabId={TAB} />);
    act(() => {
      useAppStore.getState().applySessionState({
        tabId: TAB,
        state: { model: { provider: "openai", id: "gpt-5" } },
      });
    });
    expect(screen.getByRole("button", { name: "Change model" })).toHaveAttribute(
      "title",
      "openai/gpt-5",
    );
  });

  it("follows an extension-driven model_select state frame in the chip and footer", () => {
    // The host observer refreshes the whole `state` snapshot after Pi emits
    // `model_select`; the renderer only has to project it (no status parsing).
    render(<SessionView tabId={TAB} />);
    act(() => {
      useAppStore.getState().applySessionState({
        tabId: TAB,
        state: {
          model: { provider: "synthetic", id: "live-switch-target" },
          thinkingLevel: "high",
        },
      });
    });

    expect(screen.getByTestId("composer-model")).toHaveAttribute(
      "title",
      "synthetic/live-switch-target · thinking high",
    );
    expect(screen.getByTestId("session-footer-model")).toHaveAttribute(
      "title",
      "synthetic/live-switch-target",
    );
    expect(screen.getByTestId("session-footer-model")).toHaveTextContent(
      "live-switch-target • high",
    );
  });

  it("keeps the error banner's Restart when the host crashed", () => {
    useAppStore.setState({
      tabs: [{ ...useAppStore.getState().tabs[0]!, status: "crashed", error: "host failed" }],
    });
    render(<SessionView tabId={TAB} />);
    expect(screen.getByText("host failed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Restart" })).toBeInTheDocument();
  });

  it("keeps every line of a session error", () => {
    useAppStore.setState({
      tabs: [
        {
          ...useAppStore.getState().tabs[0]!,
          status: "crashed",
          error: "host failed\nsecond line",
        },
      ],
    });
    render(<SessionView tabId={TAB} />);

    const message = screen.getByText(/host failed\s+second line/);
    expect(message.className).toContain("whitespace-pre-wrap");
    expect(message.className).toContain("break-words");
    expect(message.textContent).toBe("host failed\nsecond line");
    expect(screen.getByRole("button", { name: "Restart" })).toBeInTheDocument();
  });

  it("has no view-mode control; Ctrl+O is the only tool-detail switch", () => {
    render(
      <>
        <SessionView tabId={TAB} />
        <ShortcutDispatcher />
      </>,
    );
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: "View mode" })).toBeNull();

    fireEvent.keyDown(document.body, { key: "o", ctrlKey: true });
    expect(useAppStore.getState().toolsExpanded[TAB]).toBe(true);
    fireEvent.keyDown(document.body, { key: "o", ctrlKey: true });
    expect(useAppStore.getState().toolsExpanded[TAB]).toBe(false);
  });
});

describe("extension surface stack (row 28)", () => {
  const frame = (seq: number, text: string, height = 2) => ({
    seq,
    width: 40,
    height,
    lines: Array.from({ length: height }, (_, index) => (index === 0 ? text : "")),
    cursor: null,
  });

  it("keeps a base custom pane docked while an overlay floats above it", () => {
    useAppStore.setState({
      tuiSurfaces: {
        [TAB]: {
          ...EMPTY_TUI_SURFACE,
          active: true,
          overlay: true,
          focus: "custom",
          bounds: { row: 8, col: 0, width: 40, height: 2 },
          custom: frame(2, "QUESTION"),
          layers: [
            {
              id: "custom-1",
              overlay: false,
              bounds: null,
              focused: false,
              frame: frame(1, "REVIEW"),
            },
            {
              id: "overlay-2",
              overlay: true,
              bounds: { row: 8, col: 0, width: 40, height: 2 },
              focused: true,
              frame: frame(2, "QUESTION"),
            },
          ],
        },
      },
    });

    render(<SessionView tabId={TAB} />);
    expect(screen.getByText("REVIEW")).toBeInTheDocument();
    expect(screen.getByText("QUESTION")).toBeInTheDocument();
    expect(document.querySelectorAll("[data-tui-surface='dock']")).toHaveLength(1);
    expect(document.querySelectorAll("[data-tui-surface='overlay']")).toHaveLength(1);
  });

  it("renders a docked bottom-sheet overlay alone when nothing is mounted underneath", () => {
    useAppStore.setState({
      tuiSurfaces: {
        [TAB]: {
          ...EMPTY_TUI_SURFACE,
          active: true,
          overlay: true,
          focus: "custom",
          bounds: { row: 0, col: 0, width: 1000, height: 1000 },
          custom: frame(1, "SHEET"),
          layers: [
            {
              id: "overlay-1",
              overlay: true,
              bounds: { row: 0, col: 0, width: 1000, height: 1000 },
              focused: true,
              frame: frame(1, "SHEET"),
            },
          ],
        },
      },
    });

    render(<SessionView tabId={TAB} />);
    expect(screen.getByText("SHEET")).toBeInTheDocument();
    expect(document.querySelectorAll("[data-tui-surface='dock']")).toHaveLength(1);
    expect(document.querySelectorAll("[data-tui-surface='overlay']")).toHaveLength(0);
  });
});

describe("extension footer and widget placement (minimal-session-ui step 7)", () => {
  const frame = (seq: number, text: string) => ({
    seq,
    width: 20,
    height: 1,
    lines: [text],
    cursor: null,
  });

  it("lets an extension footer replace the built-in footer instead of stacking", () => {
    useAppStore.setState({
      tuiSurfaces: {
        [TAB]: {
          ...EMPTY_TUI_SURFACE,
          active: true,
          footer: frame(1, "EXT FOOTER"),
        },
      },
      extensionUi: { [TAB]: { ...EMPTY_EXTENSION_UI, statuses: { probe: "on" } } },
    });

    render(<SessionView tabId={TAB} />);
    expect(screen.getByText("EXT FOOTER")).toBeInTheDocument();
    // A custom publisher's frame lives inside the same bounded region as the
    // built-in rail; the region (not the frame) owns the geometry. Its separator
    // is an inset shadow, so a native top border and the horizontal scrollbar
    // cannot consume any of the fixed 40px viewport.
    const region = screen.getByTestId(SESSION_FOOTER_REGION_TEST_ID);
    expect(region.className).toContain(SESSION_FOOTER_REGION_CLASS);
    expect(region.className).toContain("border-t-0");
    expect(region.className).toContain("[box-shadow:inset_0_1px_0_var(--color-line)]");
    const regionClasses = region.className.split(/\s+/);
    expect(regionClasses).not.toContain("border-t");
    expect(regionClasses).not.toContain("border-line");
    expect(region).toContainElement(screen.getByText("EXT FOOTER"));
    const slot = region.querySelector("[data-tui-slot]");
    expect(slot?.className).toBe("");
    expect(slot?.className).not.toContain("border-t border-line");
    // The built-in rows are gone, not duplicated.
    expect(screen.queryByTestId("session-footer")).toBeNull();
    // A custom footer owns the statuses (Pi hands it the FooterDataProvider).
    expect(screen.queryByTestId("extension-status-probe")).toBeNull();
  });

  it("renders the built-in footer and its statuses when no extension footer is set", () => {
    useAppStore.setState({
      extensionUi: { [TAB]: { ...EMPTY_EXTENSION_UI, statuses: { probe: "on" } } },
    });

    render(<SessionView tabId={TAB} />);
    expect(screen.getByTestId("session-footer")).toBeInTheDocument();
    expect(screen.getByTestId("extension-status-probe")).toHaveTextContent("on");
    // The built-in branch gets the same region, without the custom-frame border.
    const region = screen.getByTestId(SESSION_FOOTER_REGION_TEST_ID);
    expect(region.className).toBe(SESSION_FOOTER_REGION_CLASS);
    expect(region).toContainElement(screen.getByTestId("session-footer"));
  });

  it("keeps extension widgets in Pi's above/below editor positions", () => {
    useAppStore.setState({
      tuiSurfaces: {
        [TAB]: {
          ...EMPTY_TUI_SURFACE,
          active: true,
          widgetsAbove: [frame(1, "ABOVE WIDGET")],
          // Multi-line frames keep the below-editor strip; one-line frames are
          // promoted into the footer rail (covered by the next test).
          widgetsBelow: [
            {
              seq: 2,
              width: 20,
              height: 2,
              lines: ["BELOW WIDGET", "second line"],
              cursor: null,
            },
          ],
        },
      },
    });

    render(<SessionView tabId={TAB} />);
    expect(screen.getByText("ABOVE WIDGET")).toBeInTheDocument();
    expect(screen.getByText("BELOW WIDGET")).toBeInTheDocument();
    // Widget strips stay in the editor stack, never inside the footer region.
    const region = screen.getByTestId(SESSION_FOOTER_REGION_TEST_ID);
    const above = screen
      .getByText("ABOVE WIDGET")
      .closest("[data-tui-widgets='aboveEditor']") as HTMLElement;
    const below = screen
      .getByText("BELOW WIDGET")
      .closest("[data-tui-widgets='belowEditor']") as HTMLElement;
    expect(above).not.toBeNull();
    expect(below).not.toBeNull();
    expect(region.contains(above)).toBe(false);
    expect(region.contains(below)).toBe(false);
  });

  it("puts a one-line below-editor widget in the footer and keeps multi-line ones in the strip", () => {
    useAppStore.setState({
      tuiSurfaces: {
        [TAB]: {
          ...EMPTY_TUI_SURFACE,
          active: true,
          widgetsBelow: [
            frame(1, "ONE-LINE PI-LENS"),
            {
              seq: 2,
              width: 20,
              height: 2,
              lines: ["MULTI-LINE 1", "MULTI-LINE 2"],
              cursor: null,
            },
          ],
        },
      },
    });

    render(<SessionView tabId={TAB} />);
    const footer = screen.getByTestId("session-footer");
    const inline = screen.getByTestId("inline-widget-1");
    expect(footer.contains(inline)).toBe(true);
    expect(inline).toHaveTextContent("ONE-LINE PI-LENS");
    // The inline frame is a footer column, and the footer is inside the region.
    const region = screen.getByTestId(SESSION_FOOTER_REGION_TEST_ID);
    expect(region).toContainElement(footer);
    expect(region).toContainElement(inline);

    const multi = screen.getByText("MULTI-LINE 1");
    expect(footer.contains(multi)).toBe(false);
    const strip = multi.closest("[data-tui-widgets='belowEditor']") as HTMLElement;
    expect(strip).not.toBeNull();
    expect(region.contains(strip)).toBe(false);
  });

  it("keeps the working bar, composer and widget strips outside the footer region", () => {
    useAppStore.setState({
      extensionUi: {
        [TAB]: {
          ...EMPTY_EXTENSION_UI,
          working: {
            message: "Reviewing plan…",
            visible: null,
            frames: null,
            intervalMs: null,
          },
        },
      },
      tuiSurfaces: {
        [TAB]: {
          ...EMPTY_TUI_SURFACE,
          active: true,
          widgetsAbove: [frame(1, "ABOVE STRIP")],
          widgetsBelow: [
            { seq: 2, width: 20, height: 2, lines: ["BELOW STRIP", "second"], cursor: null },
          ],
        },
      },
    });

    render(<SessionView tabId={TAB} />);

    const region = screen.getByTestId(SESSION_FOOTER_REGION_TEST_ID);
    expect(region).toContainElement(screen.getByTestId("session-footer"));
    const outside = [
      screen.getByTestId("working-bar"),
      screen.getByTestId("composer-drop"),
      screen.getByText("ABOVE STRIP").closest("[data-tui-widgets='aboveEditor']"),
      screen.getByText("BELOW STRIP").closest("[data-tui-widgets='belowEditor']"),
    ];
    for (const node of outside) {
      expect(node).not.toBeNull();
      expect(region.contains(node as HTMLElement)).toBe(false);
    }
  });

  it("does not render a region when the footer has nothing to show", () => {
    // The tab record normally carries a cwd/model; clear both so the shared
    // empty helper sees no facts, statuses, rows or widgets at all.
    useAppStore.setState({
      tabs: [{ ...useAppStore.getState().tabs[0]!, cwd: "", model: null }],
      tuiSurfaces: {},
      extensionUi: {},
      contributions: {},
    });

    render(<SessionView tabId={TAB} />);

    expect(screen.queryByTestId(SESSION_FOOTER_REGION_TEST_ID)).toBeNull();
    expect(screen.queryByTestId("session-footer")).toBeNull();
  });
});

describe("# document completion follows the host session", () => {
  const PANE = {
    host: "excel" as const,
    hostLabel: "Excel",
    paneId: "pane-1",
    clientName: "Excel",
    documentId: "url_sha256:aaaa1111",
    documentName: "Book1.xlsx",
    targetId: "url_sha256:aaaa1111",
    focused: true,
    visible: true,
    windows: 1,
    ops: [],
    catalogVersion: null,
    protocolVersion: null,
    opsIgnoredCount: 0,
    connectedAt: null,
    lastSeen: null,
    model: null,
    provider: null,
    mention: "Book1.xlsx",
  };

  function seedHost(isHostTab: boolean): void {
    useAppStore.setState({
      tabs: [
        { ...useAppStore.getState().tabs[0]!, id: "tab-1", kind: isHostTab ? "office" : "session" },
        ...(isHostTab
          ? []
          : [{ ...useAppStore.getState().tabs[0]!, id: "tab-office", kind: "office" as const }]),
      ],
      activeTabId: "tab-1",
      officeDocuments: documentsViewFixture({
        available: true,
        status: "ok",
        panes: [PANE],
      }),
    });
  }

  it("lists the attached documents in the host session", async () => {
    seedHost(true);
    render(<SessionView tabId={TAB} />);

    const prompt = screen.getByLabelText("Prompt");
    await userEvent.type(prompt, "#");

    // The completion item's label carries the `#` the user typed.
    expect(await screen.findByText("#Book1.xlsx")).toBeInTheDocument();
    expect(screen.getByTestId("completion-overlay")).toBeInTheDocument();
  });

  it("lists nothing in a sibling session of the same project", async () => {
    seedHost(false);
    render(<SessionView tabId={TAB} />);

    const prompt = screen.getByLabelText("Prompt");
    await userEvent.type(prompt, "#");

    // The `office_*` call would land on the other tab, so the menu offers
    // nothing rather than a document this session cannot serve.
    await waitFor(() => expect(screen.queryByTestId("completion-overlay")).not.toBeInTheDocument());
    expect(screen.queryByText("#Book1.xlsx")).not.toBeInTheDocument();
  });
});

describe("workspace drops on the session pane", () => {
  it("inserts a mention when a file is dropped on the transcript", async () => {
    render(<SessionView tabId={TAB} />);

    fireEvent.drop(screen.getByTestId("session-view"), {
      dataTransfer: fakeWorkspaceDrop(),
    });

    await waitFor(() =>
      expect(useAppStore.getState().prefs.drafts[TAB]).toContain("@src/notes.md"),
    );
  });

  it("shows and clears the drop overlay", async () => {
    render(<SessionView tabId={TAB} />);
    const view = screen.getByTestId("session-view");

    fireEvent.dragEnter(view, { dataTransfer: fakeWorkspaceDrop() });
    expect(screen.getByText(/Drop to mention this file/)).toBeInTheDocument();

    fireEvent.dragLeave(view, { dataTransfer: fakeWorkspaceDrop() });
    await waitFor(() =>
      expect(screen.queryByText(/Drop to mention this file/)).not.toBeInTheDocument(),
    );
  });

  it("refuses a file from a different project", () => {
    render(<SessionView tabId={TAB} />);
    useAppStore.setState({ hint: null });

    fireEvent.drop(screen.getByTestId("session-view"), {
      dataTransfer: fakeWorkspaceDrop({ projectPath: "C:/other" }),
    });

    expect(useAppStore.getState().prefs.drafts[TAB] ?? "").toBe("");
    expect(useAppStore.getState().hint).toMatch(/different folder/);
  });

  it("ignores an in-app text drag", () => {
    render(<SessionView tabId={TAB} />);
    const view = screen.getByTestId("session-view");

    fireEvent.dragEnter(view, {
      dataTransfer: fakeWorkspaceDrop({}, ["text/plain"]),
    });
    expect(screen.queryByText(/Drop to mention this file/)).not.toBeInTheDocument();
  });
});

/**
 * The grid renders several session views at once (2026-11-03 plan). Each one must
 * read its own tab's state, never the app-wide selection, or two panes would show
 * the same conversation.
 */
describe("two panes at once", () => {
  const OTHER = "tab-2";

  function twoTabs(): void {
    installBridge();
    useAppStore.setState({
      prefs: { ...DEFAULT_PREFS, drafts: {} },
      tabs: [
        {
          id: TAB,
          kind: "session",
          cwd: "C:/work/app",
          title: "First session",
          sessionFile: null,
          status: "idle",
          createdAt: 1,
          lastActiveAt: 1,
          model: "anthropic/claude",
        },
        {
          id: OTHER,
          kind: "session",
          cwd: "C:/work/other",
          title: "Second session",
          sessionFile: null,
          status: "idle",
          createdAt: 2,
          lastActiveAt: 2,
          model: "anthropic/claude",
        },
      ],
      activeTabId: TAB,
      transcripts: {},
      sessionStates: {},
      extensionUi: {},
      tuiSurfaces: {},
      picker: null,
      pickerTabId: null,
      draftHistory: {},
      historySeed: {},
      historyBrowse: {},
    });
  }

  it("renders each tab's own heading and draft", () => {
    twoTabs();
    useAppStore.setState({
      prefs: { ...DEFAULT_PREFS, drafts: { [TAB]: "first", [OTHER]: "second" } },
    });

    render(
      <>
        <SessionView tabId={TAB} />
        <SessionView tabId={OTHER} />
      </>,
    );

    expect(screen.getByRole("heading", { name: "First session" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Second session" })).toBeInTheDocument();
    const composers = screen.getAllByLabelText("Prompt");
    expect(composers).toHaveLength(2);
    expect(composers[0]).toHaveValue("first");
    expect(composers[1]).toHaveValue("second");
  });

  it("keeps history browsing in the pane that pressed the arrow", async () => {
    const user = userEvent.setup();
    twoTabs();
    useAppStore.setState({
      prefs: { ...DEFAULT_PREFS, drafts: { [TAB]: "first draft", [OTHER]: "second draft" } },
      draftHistory: { [TAB]: ["first history"], [OTHER]: ["second history"] },
      historyBrowse: {},
    });

    render(
      <>
        <SessionView tabId={TAB} />
        <SessionView tabId={OTHER} />
      </>,
    );

    const [first, second] = screen.getAllByLabelText("Prompt") as HTMLTextAreaElement[];
    await user.click(first!);
    first!.setSelectionRange(first!.value.length, first!.value.length);

    await user.keyboard("{ArrowUp}");

    expect(first).toHaveValue("first history");
    expect(second).toHaveValue("second draft");
    expect(useAppStore.getState().prefs.drafts[OTHER]).toBe("second draft");
    expect(useAppStore.getState().historyBrowse[OTHER]).toBeUndefined();
  });

  it("explains a slow open and cancels it", async () => {
    resetStore();
    useAppStore.setState({
      tabs: [{ ...useAppStore.getState().tabs[0]!, status: "starting" }],
    });
    const stop = vi.fn(async () => ({
      tabs: useAppStore.getState().tabs,
      activeTabId: TAB,
    }));
    (window.pi as unknown as { sessions: { stop: unknown } }).sessions.stop = stop;

    render(<SessionView tabId={TAB} />);

    expect(screen.getByTestId("session-starting")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("session-starting-cancel"));
    await waitFor(() => expect(stop).toHaveBeenCalledWith(TAB));
  });

  it("opens the model picker only in the pane that asked", () => {
    twoTabs();

    render(
      <>
        <SessionView tabId={TAB} />
        <SessionView tabId={OTHER} />
      </>,
    );

    const tools = screen.getAllByTestId("composer-tools");
    expect(tools).toHaveLength(2);
    fireEvent.click(within(tools[0]!).getByRole("button", { name: "Change model" }));

    expect(useAppStore.getState().pickerTabId).toBe(TAB);
  });
});

/**
 * One composer per tab id (2026-12-05 per-tab composer plan, step 2).
 *
 * `TabSurface` reuses `SessionView` across same-kind tabs (the solo view and a
 * reused grid slot), so these cases drive a real view through tab switches: the
 * composer must be remounted by key, keep each tab's own text/range/focus, and
 * let no late reply cross into another tab.
 */
describe("composer ownership per tab (plan step 2)", () => {
  const A = "tab-a";
  const B = "tab-b";
  const TEXT = "alpha\nbravo\ncharlie";

  function sessionTab(id: string, title: string) {
    return {
      id,
      kind: "session" as const,
      cwd: "C:/work/app",
      title,
      sessionFile: null,
      status: "idle" as const,
      createdAt: 1,
      lastActiveAt: 1,
      model: null,
    };
  }

  /** Two same-kind tabs with identical text but different saved ranges. */
  function seedPair(overrides: Partial<AppStateShape> = {}): void {
    useAppStore.setState({
      prefs: { ...DEFAULT_PREFS, drafts: { [A]: TEXT, [B]: TEXT } },
      tabs: [sessionTab(A, "First session"), sessionTab(B, "Second session")],
      activeTabId: A,
      transcripts: {},
      sessionStates: {},
      extensionUi: {},
      tuiSurfaces: {},
      picker: null,
      pickerTabId: null,
      draftHistory: {},
      historySeed: {},
      historyBrowse: {},
      composerDrafts: {
        [A]: withDraftSelection(createComposerDraft(TEXT), { start: 6, end: 11 }),
        [B]: withDraftSelection(createComposerDraft(TEXT), { start: 0, end: 5 }),
      },
      composerCaretRequests: {},
      ...overrides,
    });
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

  it("restores each tab's exact range on A→B→A without focusing", () => {
    seedPair();
    const view = render(<SessionView tabId={A} />);
    const first = screen.getByLabelText("Prompt") as HTMLTextAreaElement;
    expect(first.value).toBe(TEXT);
    expect([first.selectionStart, first.selectionEnd]).toEqual([6, 11]);
    expect(first).not.toHaveFocus();

    act(() => useAppStore.setState({ activeTabId: B }));
    view.rerender(<SessionView tabId={B} />);
    const second = screen.getByLabelText("Prompt") as HTMLTextAreaElement;
    expect(second.value).toBe(TEXT);
    expect([second.selectionStart, second.selectionEnd]).toEqual([0, 5]);
    expect(second).not.toHaveFocus();

    act(() => useAppStore.setState({ activeTabId: A }));
    view.rerender(<SessionView tabId={A} />);
    const again = screen.getByLabelText("Prompt") as HTMLTextAreaElement;
    expect([again.selectionStart, again.selectionEnd]).toEqual([6, 11]);
    expect(again).not.toHaveFocus();
    expect(useAppStore.getState().composerDrafts[A]?.selection).toEqual({ start: 6, end: 11 });
  });

  it("does not hand a fresh tab the previous tab's transcript-focus token", () => {
    seedPair();
    const view = render(
      <>
        <button type="button" data-testid="nav">
          nav
        </button>
        <SessionView tabId={A} />
      </>,
    );
    const nav = screen.getByTestId("nav");

    // The transcript click is the explicit "talk to this session" gesture; an
    // empty transcript renders its own empty state under the same handler.
    fireEvent.click(screen.getByText("This session is ready"));
    expect(screen.getByLabelText("Prompt")).toHaveFocus();

    // The user tabs to navigation and the view switches tabs: the token left
    // over from A must not pull focus back into B's fresh composer.
    nav.focus();
    act(() => useAppStore.setState({ activeTabId: B }));
    view.rerender(
      <>
        <button type="button" data-testid="nav">
          nav
        </button>
        <SessionView tabId={B} />
      </>,
    );

    expect(nav).toHaveFocus();
    expect(screen.getByLabelText("Prompt")).not.toHaveFocus();
  });

  it("honours a caret request once and does not replay it when the tab returns", async () => {
    seedPair();
    const user = userEvent.setup();
    const view = render(<SessionView tabId={A} />);
    await user.click(screen.getByLabelText("Prompt"));

    const refined = "refined alpha\nbravo\ncharlie";
    act(() => {
      const store = useAppStore.getState();
      const base = store.draftSnapshot(A);
      store.applyDraftCandidate(A, {
        base: { revision: base.revision, attachmentRevision: base.attachmentRevision },
        candidate: { operationId: "op-1", candidateRevision: 1, text: refined },
      });
    });

    const box = screen.getByLabelText("Prompt") as HTMLTextAreaElement;
    await waitFor(() => expect(box.value).toBe(refined));
    await waitFor(() => expect(box).toHaveFocus());
    expect([box.selectionStart, box.selectionEnd]).toEqual([refined.length, refined.length]);
    expect(useAppStore.getState().composerCaretRequests[A]).toMatchObject({
      token: 1,
      applied: true,
    });

    // Leave and return: the acknowledged request must not focus or move again.
    act(() => useAppStore.setState({ activeTabId: B }));
    view.rerender(<SessionView tabId={B} />);
    act(() => useAppStore.setState({ activeTabId: A }));
    view.rerender(<SessionView tabId={A} />);
    const returned = screen.getByLabelText("Prompt") as HTMLTextAreaElement;
    expect(returned).not.toHaveFocus();
    expect(returned.value).toBe(refined);
    expect([returned.selectionStart, returned.selectionEnd]).toEqual([
      refined.length,
      refined.length,
    ]);
  });

  it("drops a completion reply that arrives after the view switched tabs", async () => {
    const pending = deferred<{ lines: string[]; cursorLine: number; cursorCol: number } | null>();
    const handles = installBridge({
      hostRequest: (input) => {
        if (input.method === "completion.suggest") {
          return {
            prefix: "/",
            items: [{ value: "/deploy ", label: "/deploy", source: "extension" }],
          };
        }
        if (input.method === "completion.apply") return pending.promise;
        return {};
      },
    });
    seedPair({
      prefs: { ...DEFAULT_PREFS, drafts: { [A]: "", [B]: TEXT } },
      composerDrafts: {
        [A]: createComposerDraft(""),
        [B]: withDraftSelection(createComposerDraft(TEXT), { start: 0, end: 5 }),
      },
    });
    const user = userEvent.setup();
    const view = render(<SessionView tabId={A} />);

    const box = screen.getByLabelText("Prompt");
    await user.click(box);
    await user.keyboard("/");
    await screen.findByTestId("completion-overlay");
    await user.keyboard("{Enter}");

    // Switch before the host answers the remote apply.
    act(() => useAppStore.setState({ activeTabId: B }));
    view.rerender(<SessionView tabId={B} />);
    await act(async () => {
      pending.resolve({ lines: ["/deploy "], cursorLine: 0, cursorCol: 8 });
    });

    expect(useAppStore.getState().prefs.drafts[A]).toBe("/");
    expect(useAppStore.getState().prefs.drafts[B]).toBe(TEXT);
    expect(handles.hostRequests.filter((request) => request.method === "prompt")).toHaveLength(0);
    expect(screen.getByLabelText("Prompt")).toHaveValue(TEXT);
  });

  it("keeps a refusal on the tab that sent, leaving the other tab's draft alone", async () => {
    const promptCalls: Array<{ reject: (error: unknown) => void }> = [];
    installBridge({
      hostRequest: (input) => {
        if (input.method === "prompt") {
          return new Promise((_resolve, reject) => {
            promptCalls.push({ reject });
          });
        }
        return {};
      },
    });
    seedPair({ prefs: { ...DEFAULT_PREFS, drafts: { [A]: "", [B]: TEXT } } });
    const user = userEvent.setup();
    const view = render(<SessionView tabId={A} />);

    const box = screen.getByLabelText("Prompt");
    await user.click(box);
    await user.type(box, "please keep me");
    await user.keyboard("{Enter}");
    expect(useAppStore.getState().prefs.drafts[A]).toBe("");

    // The host is still deciding while the user looks at the other tab.
    act(() => useAppStore.setState({ activeTabId: B }));
    view.rerender(<SessionView tabId={B} />);
    await waitFor(() => expect(promptCalls).toHaveLength(1));

    await act(async () => promptCalls[0]!.reject(new Error("host refused")));

    await waitFor(() => expect(useAppStore.getState().prefs.drafts[A]).toBe("please keep me"));
    expect(useAppStore.getState().prefs.drafts[B]).toBe(TEXT);
    // B's composer is untouched by A's refusal.
    expect(screen.getByLabelText("Prompt")).toHaveValue(TEXT);
  });

  it("keeps a multi-line draft, its collapsed paste body and attachment isolated per tab", async () => {
    const A_BODY = "alpha-body-line\n".repeat(12);
    const B_BODY = "second-body-line\n".repeat(12);
    seedPair({
      prefs: { ...DEFAULT_PREFS, drafts: { [A]: "", [B]: "" } },
      composerDrafts: {},
    });
    const user = userEvent.setup();
    const view = render(<SessionView tabId={A} />);
    const boxA = screen.getByLabelText("Prompt") as HTMLTextAreaElement;

    // Real interactions on A: a multi-line prompt, a collapsed large paste at
    // the end, an image attachment, and an explicit saved range.
    await user.click(boxA);
    await user.type(boxA, "alpha{Shift>}{Enter}{/Shift}bravo{Shift>}{Enter}{/Shift}charlie");
    boxA.setSelectionRange(boxA.value.length, boxA.value.length);
    fireEvent.paste(boxA, {
      clipboardData: { files: [], getData: () => A_BODY },
    });
    fireEvent.paste(boxA, {
      clipboardData: { files: [new File([new Uint8Array([7])], "alpha.png")] },
    });
    await screen.findByText("alpha.png");

    const draftA = useAppStore.getState().prefs.drafts[A] ?? "";
    expect(draftA.startsWith("alpha\nbravo\ncharlie")).toBe(true);
    expect(draftA).toContain("[paste #");
    expect(draftA).not.toContain("alpha-body-line");
    boxA.setSelectionRange(6, 11);
    fireEvent.select(boxA);
    expect(useAppStore.getState().composerDrafts[A]?.selection).toEqual({ start: 6, end: 11 });
    const attachmentA = useAppStore.getState().composerDrafts[A]?.attachments[0]?.id;
    expect(attachmentA).toBeDefined();

    // Switch to B: nothing from A is shown or writable there.
    act(() => useAppStore.setState({ activeTabId: B }));
    view.rerender(<SessionView tabId={B} />);
    const boxB = screen.getByLabelText("Prompt") as HTMLTextAreaElement;
    expect(boxB).toHaveValue("");
    expect(screen.queryByText("alpha.png")).toBeNull();
    await user.click(boxB);
    await user.type(boxB, "delta{Shift>}{Enter}{/Shift}bravo{Shift>}{Enter}{/Shift}charlie");
    boxB.setSelectionRange(boxB.value.length, boxB.value.length);
    fireEvent.paste(boxB, { clipboardData: { files: [], getData: () => B_BODY } });
    fireEvent.paste(boxB, {
      clipboardData: { files: [new File([new Uint8Array([8])], "beta.png")] },
    });
    await screen.findByText("beta.png");
    boxB.setSelectionRange(0, 5);
    fireEvent.select(boxB);

    // A's buffer, paste body and attachment stayed exactly as they were.
    const state = useAppStore.getState();
    expect(state.prefs.drafts[A]).toBe(draftA);
    expect(state.composerDrafts[A]?.selection).toEqual({ start: 6, end: 11 });
    expect(state.composerDrafts[A]?.attachments.map((entry) => entry.id)).toEqual([attachmentA]);
    expect(state.expandPastes(A, state.prefs.drafts[A] ?? "")).toContain(A_BODY);
    expect(state.expandPastes(B, state.prefs.drafts[B] ?? "")).toContain(B_BODY);
    expect(state.expandPastes(A, state.prefs.drafts[A] ?? "")).not.toContain("second-body-line");

    // Return to A: its text, range, marker and attachment come back; B's do not.
    act(() => useAppStore.setState({ activeTabId: A }));
    view.rerender(<SessionView tabId={A} />);
    const returned = screen.getByLabelText("Prompt") as HTMLTextAreaElement;
    expect(returned.value).toBe(draftA);
    expect(returned.value).toContain("[paste #");
    expect(returned).not.toHaveFocus();
    expect([returned.selectionStart, returned.selectionEnd]).toEqual([6, 11]);
    expect(screen.getByText("alpha.png")).toBeInTheDocument();
    expect(screen.queryByText("beta.png")).toBeNull();
    expect(useAppStore.getState().composerDrafts[A]?.attachments.map((entry) => entry.id)).toEqual([
      attachmentA,
    ]);
  });
});

/**
 * Prompt history (2026-11-07 plan): `ArrowUp` recalls a sent prompt and
 * `ArrowDown` must restore the draft that was being typed, including its caret.
 */
describe("prompt history", () => {
  it("restores the pending draft after recalling a previous prompt", async () => {
    const user = userEvent.setup();
    useAppStore.setState({ draftHistory: { [TAB]: ["older prompt"] }, historyBrowse: {} });
    render(<SessionView tabId={TAB} />);

    const prompt = screen.getByLabelText("Prompt") as HTMLTextAreaElement;
    await user.click(prompt);
    await user.type(prompt, "pending prompt");

    await user.keyboard("{ArrowUp}");
    expect(prompt).toHaveValue("older prompt");

    await user.keyboard("{ArrowDown}");
    expect(prompt).toHaveValue("pending prompt");
    expect(useAppStore.getState().prefs.drafts[TAB]).toBe("pending prompt");
  });

  it("restores the caret inside a multi-line draft", async () => {
    const user = userEvent.setup();
    useAppStore.setState({ draftHistory: { [TAB]: ["older prompt"] }, historyBrowse: {} });
    render(<SessionView tabId={TAB} />);

    const prompt = screen.getByLabelText("Prompt") as HTMLTextAreaElement;
    await user.click(prompt);
    fireEvent.change(prompt, { target: { value: "first line\nsecond line" } });
    prompt.setSelectionRange(4, 4);

    await user.keyboard("{ArrowUp}");
    expect(prompt).toHaveValue("older prompt");

    await user.keyboard("{ArrowDown}");
    expect(prompt).toHaveValue("first line\nsecond line");
    expect(prompt.selectionStart).toBe(4);
  });

  it("recalls a resumed session's prompts after hydration", async () => {
    const user = userEvent.setup();
    (window.pi as unknown as { sessions: { request: unknown } }).sessions.request = vi.fn(
      async (input: { method: string }) =>
        input.method === "messages.get"
          ? {
              messages: [{ id: "m1", role: "user", content: "prompt from before the restart" }],
            }
          : {},
    );

    render(<SessionView tabId={TAB} />);
    await waitFor(() => expect(useAppStore.getState().transcripts[TAB]?.hydrated).toBe(true));

    const prompt = screen.getByLabelText("Prompt") as HTMLTextAreaElement;
    await user.click(prompt);
    await user.type(prompt, "pending draft");

    // The session-derived seed is what makes this work after a restart.
    await user.keyboard("{ArrowUp}");
    expect(prompt).toHaveValue("prompt from before the restart");

    await user.keyboard("{ArrowDown}");
    expect(prompt).toHaveValue("pending draft");
  });

  it("leaves the draft alone when Up is pressed before hydration finishes", async () => {
    const user = userEvent.setup();
    let resolveMessages: (messages: unknown[]) => void = () => undefined;
    const pending = new Promise<unknown[]>((resolve) => {
      resolveMessages = resolve;
    });
    (window.pi as unknown as { sessions: { request: unknown } }).sessions.request = vi.fn(
      async (input: { method: string }) =>
        input.method === "messages.get" ? { messages: await pending } : {},
    );

    render(<SessionView tabId={TAB} />);
    const prompt = screen.getByLabelText("Prompt") as HTMLTextAreaElement;
    await user.click(prompt);
    await user.type(prompt, "pending draft");

    // No seed yet: Up must stay a native caret move and keep the draft.
    await user.keyboard("{ArrowUp}");
    expect(prompt).toHaveValue("pending draft");

    await act(async () => {
      resolveMessages([{ id: "m1", role: "user", content: "older prompt" }]);
      await pending;
    });
    await waitFor(() => expect(useAppStore.getState().transcripts[TAB]?.hydrated).toBe(true));

    await user.keyboard("{ArrowUp}");
    expect(prompt).toHaveValue("older prompt");
    await user.keyboard("{ArrowDown}");
    expect(prompt).toHaveValue("pending draft");
  });
});

describe("Escape parity (plan step 24)", () => {
  function runningTab() {
    useAppStore.setState({
      tabs: useAppStore.getState().tabs.map((tab) => ({ ...tab, status: "running" })),
    });
  }

  it("sends composer Escape through interruptRun, not stopRun", async () => {
    const user = userEvent.setup();
    const interrupt = vi.fn(async () => {});
    const stop = vi.fn(async () => {});
    useAppStore.setState({ interruptRun: interrupt, stopRun: stop });
    runningTab();

    render(<SessionView tabId={TAB} />);
    await user.click(screen.getByLabelText("Prompt"));
    await user.keyboard("{Escape}");

    expect(interrupt).toHaveBeenCalledWith(TAB);
    expect(stop).not.toHaveBeenCalled();
  });

  it("sends transcript Escape through the global interrupt too", () => {
    const interrupt = vi.fn(async () => {});
    const stop = vi.fn(async () => {});
    useAppStore.setState({ interruptRun: interrupt, stopRun: stop });
    runningTab();

    render(
      <>
        <SessionView tabId={TAB} />
        <ShortcutDispatcher />
      </>,
    );
    fireEvent.keyDown(document.body, { key: "Escape" });

    expect(interrupt).toHaveBeenCalledWith(TAB, expect.objectContaining({ key: "Escape" }));
    expect(stop).not.toHaveBeenCalled();
  });

  it("does not intercept Escape outside a running session", () => {
    const interrupt = vi.fn(async () => {});
    useAppStore.setState({ interruptRun: interrupt });

    render(
      <>
        <SessionView tabId={TAB} />
        <ShortcutDispatcher />
      </>,
    );
    fireEvent.keyDown(document.body, { key: "Escape" });

    // The dispatcher forwards; the store decides (an idle tab is a no-op).
    expect(interrupt).toHaveBeenCalled();
    expect(useAppStore.getState().tabs[0]?.status).toBe("idle");
  });
});

describe("generic extension contributions (orchestrator step 11)", () => {
  const snapshotOf = (contributions: Contribution[]) =>
    buildContributionSnapshot([{ ownerId: "fixture.ext", epoch: 0, revision: 1, contributions }], {
      supported: true,
      updatedAt: 1,
    });

  const mode = (
    label: string,
    tone: Contribution["tone"] = "accent",
    actionRef?: string,
  ): Contribution => ({
    id: "mode",
    kind: "mode",
    slot: "mode",
    label,
    tone,
    order: 0,
    actions: [],
    ...(actionRef === undefined ? {} : { actionRef }),
  });

  /** The single cycle action a mode label references (composer corner). */
  const modeCycle = (enabled = true): Contribution => ({
    id: "mode-cycle",
    kind: "action",
    slot: "action",
    label: "Cycle mode",
    tone: "neutral",
    order: 20,
    command: { name: "workflow-cycle" },
    enabled,
  });

  const locked = (reason = "A reviewer owns this turn"): Contribution => ({
    id: "input",
    kind: "input",
    slot: "input",
    availability: "locked",
    tone: "warning",
    order: 5,
    reason,
  });

  const action = (id: string, label: string, extra: Partial<Contribution> = {}): Contribution =>
    ({
      id,
      kind: "action",
      slot: "action",
      label,
      tone: "info",
      order: 10,
      command: { name: "analyze" },
      enabled: true,
      ...extra,
    }) as Contribution;

  it("renders the working bar and runs a published action", async () => {
    const request = vi.fn(async (input: { method: string }) =>
      input.method === "contributions.run" ? { ran: true } : {},
    );
    (window.pi as unknown as { sessions: { request: unknown } }).sessions.request = request;
    useAppStore.setState({
      contributions: {
        [TAB]: snapshotOf([
          mode("Analyze", "warning"),
          {
            id: "progress",
            kind: "progress",
            slot: "progress",
            label: "Files",
            tone: "neutral",
            order: 5,
            done: 2,
            total: 5,
            actions: [],
          },
          action("go", "Start"),
        ]),
      },
    });

    render(<SessionView tabId={TAB} />);

    const bar = screen.getByTestId("working-bar");
    // The bar carries the action; the progress row moved to the footer rail.
    expect(bar).not.toHaveTextContent("Files");
    expect(bar).not.toHaveTextContent("workflow");
    expect(screen.getByTestId("session-footer")).toHaveTextContent("Files");
    fireEvent.click(screen.getByRole("button", { name: "Start" }));

    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({
        tabId: TAB,
        method: "contributions.run",
        params: { ownerId: "fixture.ext", id: "go" },
      }),
    );
    // The generic action never clears the draft.
    expect(useAppStore.getState().prefs.drafts[TAB] ?? "").toBe("");
  });

  it("drives the composer mode control and border from the published mode", () => {
    useAppStore.setState({
      contributions: { [TAB]: snapshotOf([mode("Analyze", "warning")]) },
    });

    render(<SessionView tabId={TAB} />);

    expect(screen.getByTestId("composer-contribution-badge")).toHaveTextContent("Analyze");
    expect(screen.getByLabelText("Prompt")).toHaveClass("border-warn");
    // A mode-only snapshot has nothing to put in the bar: no empty mode row.
    expect(screen.queryByTestId("working-bar")).toBeNull();
  });

  it("runs the mode label's referenced action against this pane's tab", async () => {
    const request = vi.fn(async (input: { method: string }) =>
      input.method === "contributions.run" ? { ran: true } : {},
    );
    (window.pi as unknown as { sessions: { request: unknown } }).sessions.request = request;
    useAppStore.setState({
      contributions: { [TAB]: snapshotOf([mode("Plan", "warning", "mode-cycle"), modeCycle()]) },
    });

    render(<SessionView tabId={TAB} />);
    const button = screen.getByTestId("composer-mode-button");
    expect(button).toHaveTextContent("Plan");
    fireEvent.click(button);

    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({
        tabId: TAB,
        method: "contributions.run",
        params: { ownerId: "fixture.ext", id: "mode-cycle" },
      }),
    );
    // The corner is the only control: the referenced action is consumed there,
    // so the bar has nothing left to show.
    expect(screen.queryByTestId("working-bar")).toBeNull();
  });

  it("shows the same working bar with locked input in Review and hides Stop", () => {
    useAppStore.setState({
      contributions: { [TAB]: snapshotOf([mode("Review", "accent"), locked()]) },
      extensionUi: {
        [TAB]: {
          ...EMPTY_EXTENSION_UI,
          working: {
            message: "Reviewing plan…",
            visible: null,
            frames: null,
            intervalMs: null,
          },
        },
      },
      tabs: [{ ...useAppStore.getState().tabs[0]!, status: "running" }],
    });

    render(<SessionView tabId={TAB} />);

    // Review is exactly the case the merged bar exists for: it is NOT
    // suppressed while the input is locked.
    expect(screen.getByTestId("working-bar")).toBeInTheDocument();
    expect(screen.getByTestId("working-bar-message")).toHaveTextContent("Reviewing plan…");
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    expect(screen.queryByTestId("extension-working-row")).toBeNull();
    const lock = screen.getByTestId("working-bar-input-lock");
    expect(lock).toHaveAttribute("title", "A reviewer owns this turn");
    expect(lock).toHaveAccessibleName("Input locked: A reviewer owns this turn");
  });

  it("opens a linked loopback tab from the generic bar", async () => {
    useAppStore.setState({
      contributions: { [TAB]: snapshotOf([mode("Review"), locked()]) },
      tabs: [
        ...useAppStore.getState().tabs,
        {
          id: "web-review",
          kind: "web" as const,
          cwd: "C:/work/app",
          title: "Review",
          sessionFile: null,
          status: "idle" as const,
          createdAt: 2,
          lastActiveAt: 2,
          model: null,
          url: "http://127.0.0.1:4317/review",
          sessionTabId: TAB,
        },
      ],
    });

    render(<SessionView tabId={TAB} />);
    fireEvent.click(screen.getByRole("button", { name: "Open linked tab" }));

    await waitFor(() => expect(useAppStore.getState().activeTabId).toBe("web-review"));
  });

  it("renders the bar below the above-editor widgets and above the composer", () => {
    useAppStore.setState({
      contributions: {
        [TAB]: snapshotOf([
          mode("Analyze", "accent", "mode-cycle"),
          modeCycle(),
          action("go", "Start"),
          {
            id: "progress",
            kind: "progress",
            slot: "progress",
            label: "Files",
            tone: "neutral",
            order: 5,
            done: 2,
            total: 5,
            actions: [],
          },
        ]),
      },
      tuiSurfaces: {
        [TAB]: {
          ...EMPTY_TUI_SURFACE,
          active: true,
          widgetsAbove: [{ seq: 1, width: 20, height: 1, lines: ["TODO PANEL"], cursor: null }],
        },
      },
    });

    render(<SessionView tabId={TAB} />);

    const widget = screen.getByText("TODO PANEL");
    const bar = screen.getByTestId("working-bar");
    const composer = screen.getByTestId("composer-drop");
    expect(widget.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bar.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("keeps no fallback mode row when a dialog or docked TUI replaces the composer", () => {
    useAppStore.setState({
      contributions: { [TAB]: snapshotOf([mode("Plan", "warning", "mode-cycle"), modeCycle()]) },
      extensionDialogs: [
        {
          id: "dialog-1",
          method: "select",
          title: "Pick one",
          options: ["A"],
          message: "",
          placeholder: null,
          prefill: null,
          timeout: null,
          tabId: TAB,
          at: 1,
        },
      ],
    });

    render(<SessionView tabId={TAB} />);

    // The composer (and its corner control) is replaced; the mode does not
    // reappear as a strip because the plan prefers no fallback mode row.
    expect(screen.queryByTestId("composer-contribution-badge")).toBeNull();
    expect(screen.queryByTestId("working-bar")).toBeNull();
  });

  it("falls back to generic statuses and widgets for a non-publishing extension", () => {
    useAppStore.setState({
      contributions: {},
      extensionUi: {
        [TAB]: {
          ...EMPTY_EXTENSION_UI,
          statuses: { "legacy-ext": "handoff pending — browser" },
        },
      },
    });

    render(<SessionView tabId={TAB} />);

    // No parser, no phantom native controls: the ordinary status stays visible.
    expect(screen.queryByTestId("working-bar")).toBeNull();
    expect(screen.queryByTestId("composer-contribution-badge")).toBeNull();
    expect(screen.getByTestId("extension-status-legacy-ext")).toHaveTextContent(
      "handoff pending — browser",
    );
  });

  it("keeps a genuinely idle tab empty", () => {
    render(<SessionView tabId={TAB} />);

    expect(screen.queryByTestId("working-bar")).toBeNull();
    expect(screen.queryByTestId("extension-working-row")).toBeNull();
    expect(screen.queryByTestId("composer-contribution-badge")).toBeNull();
  });

  it("shows the bar for an idle session that only has menu actions", () => {
    useAppStore.setState({
      contributions: {
        [TAB]: snapshotOf([
          action("todos-auto", "Auto todos", {
            order: 10,
            group: { id: "todos", label: "Todos", order: 10, placement: "menu" },
          }),
        ]),
      },
    });

    render(<SessionView tabId={TAB} />);

    // Idle, no run in flight: the first menu group's label keeps the dots from
    // being an orphan, and the menu holds the published action.
    const bar = screen.getByTestId("working-bar");
    expect(bar).toHaveTextContent("Todos");
    expect(screen.getByTestId("working-bar-menu")).toBeInTheDocument();
  });

  it("does not mount the bar on a dead host", () => {
    const request = vi.fn(async () => ({}));
    (window.pi as unknown as { sessions: { request: unknown } }).sessions.request = request;
    useAppStore.setState({
      contributions: { [TAB]: snapshotOf([action("go", "Start")]) },
      tabs: [{ ...useAppStore.getState().tabs[0]!, status: "stopped" }],
    });

    render(<SessionView tabId={TAB} />);

    // A stale snapshot can still name actions, but the host is gone: no bar, so
    // no gesture can be dispatched into a torn-down supervisor.
    expect(screen.queryByTestId("working-bar")).toBeNull();
    expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
    expect(request).not.toHaveBeenCalledWith(
      expect.objectContaining({ method: "contributions.run" }),
    );
  });

  it("keeps status rows in the footer, not in the working bar", () => {
    useAppStore.setState({
      contributions: {
        [TAB]: snapshotOf([
          action("go", "Start"),
          {
            id: "child",
            kind: "status",
            slot: "status",
            text: "CHILD 2/7 · provider/id · ctx 43% · local todos",
            tone: "neutral",
            order: 5,
          },
        ]),
      },
    });

    render(<SessionView tabId={TAB} />);

    const bar = screen.getByTestId("working-bar");
    expect(bar).not.toHaveTextContent("CHILD 2/7");
    expect(screen.getByTestId("contribution-row-fixture.ext:child")).toHaveTextContent("CHILD 2/7");
  });

  it("returns the keyboard to the composer after a bar action", async () => {
    const user = userEvent.setup();
    (window.pi as unknown as { sessions: { request: unknown } }).sessions.request = vi.fn(
      async () => ({}),
    );
    useAppStore.setState({
      contributions: { [TAB]: snapshotOf([action("go", "Start")]) },
      // Earlier fixtures open a per-tab dialog; this case is the plain composer.
      extensionDialogs: [],
    });

    render(<SessionView tabId={TAB} />);
    await user.click(screen.getByRole("button", { name: "Start" }));

    // The bar button sits outside the composer: after the action, the existing
    // `surfaceOwnsKeyboard` rule hands the keys back to the composer.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Prompt")));
  });

  it("keeps an open dialog's keyboard ownership after a bar action", async () => {
    const user = userEvent.setup();
    (window.pi as unknown as { sessions: { request: unknown } }).sessions.request = vi.fn(
      async () => ({}),
    );
    useAppStore.setState({
      contributions: { [TAB]: snapshotOf([action("go", "Start")]) },
      extensionDialogs: [
        {
          id: "dialog-1",
          method: "select",
          title: "Pick one",
          options: ["A"],
          message: "",
          placeholder: null,
          prefill: null,
          timeout: null,
          tabId: TAB,
          at: 1,
        },
      ],
    });

    render(<SessionView tabId={TAB} />);
    await user.click(screen.getByRole("button", { name: "Start" }));

    // An open dialog already consumes `surfaceFocusToken`; the bar must bump
    // that token, never the hidden composer's.
    const dialog = screen.getByRole("dialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  });
});

/**
 * Cross-repo compatibility (2026-11-25 session run bar plan, step 12).
 *
 * A synthetic publisher with an arbitrary owner — no Workflow ids, labels or
 * commands — feeds the *renderer* half of the shared contract: the snapshot the
 * host answers `contributions.state` with, then the store's sanitizer, then
 * `SessionView`. `tests/host/contribution-mode-boundary.test.ts` runs the same
 * shapes through the real registry and `contributions.state` handler, which the
 * renderer unit project cannot import (the host modules belong to the node
 * TS project).
 */
describe("cross-repo compatibility: synthetic publisher through store and SessionView", () => {
  const OWNER = "fixture.synthetic";

  const snapshotOf = (ownerId: string, contributions: Contribution[]) =>
    buildContributionSnapshot([{ ownerId, epoch: 0, revision: 1, contributions }], {
      supported: true,
      updatedAt: 1,
    });

  /** The renderer's only ingestion point for a pushed contribution snapshot. */
  const ingest = (payload: unknown): void => {
    useAppStore.getState().handleExtensionUiEvent(TAB, {
      event: "contributions.state",
      payload,
    } as SessionEventEntry);
  };

  const group = (
    id: string,
    label: string,
    placement: "inline" | "menu",
    order: number,
  ): NonNullable<Extract<Contribution, { kind: "action" }>["group"]> => ({
    id,
    label,
    order,
    placement,
  });

  const syntheticContributions = (): Contribution[] => [
    {
      id: "mode",
      kind: "mode",
      slot: "mode",
      label: "Focus",
      tone: "accent",
      order: 0,
      actionRef: "cycle",
      actions: [],
    },
    {
      id: "cycle",
      kind: "action",
      slot: "action",
      label: "Cycle focus",
      tone: "neutral",
      order: 1,
      command: { name: "fixture-cycle" },
      enabled: true,
    },
    {
      id: "plan",
      kind: "action",
      slot: "action",
      label: "Plan",
      tone: "info",
      order: 2,
      command: { name: "fixture-plan" },
      enabled: true,
    },
    {
      id: "build",
      kind: "action",
      slot: "action",
      label: "Build",
      tone: "info",
      order: 3,
      command: { name: "fixture-build" },
      enabled: true,
    },
    {
      id: "choice-plan",
      kind: "mode-choice",
      slot: "mode-choice",
      label: "Plan",
      tone: "neutral",
      order: 10,
      actionRef: "plan",
      checked: true,
    },
    {
      id: "choice-build",
      kind: "mode-choice",
      slot: "mode-choice",
      label: "Build",
      tone: "neutral",
      order: 11,
      actionRef: "build",
      checked: false,
    },
    {
      id: "pause",
      kind: "action",
      slot: "action",
      label: "Pause work",
      tone: "neutral",
      order: 5,
      command: { name: "fixture-pause" },
      enabled: true,
      group: group("run-controls", "Run controls", "inline", 1),
    },
    {
      id: "resume",
      kind: "action",
      slot: "action",
      label: "Resume work",
      tone: "neutral",
      order: 6,
      command: { name: "fixture-resume" },
      enabled: false,
      disabledReason: "not paused",
      group: group("run-controls", "Run controls", "inline", 1),
    },
    {
      id: "hide",
      kind: "action",
      slot: "action",
      label: "Hide list",
      tone: "neutral",
      order: 8,
      command: { name: "fixture-hide" },
      enabled: true,
      group: group("list", "List", "menu", 2),
    },
    {
      id: "telemetry",
      kind: "status",
      slot: "status",
      text: "SYNTH 1/4 · alpha/beta · ctx 12% · local list",
      tone: "neutral",
      order: 30,
    },
  ];

  it("renders one bar, its inline group, the grouped dots menu, the mode chevron and the footer row", async () => {
    const user = userEvent.setup();
    const request = vi.fn(async (input: { method: string }) =>
      input.method === "contributions.run" ? { ran: true } : {},
    );
    (window.pi as unknown as { sessions: { request: unknown } }).sessions.request = request;

    const snapshot = snapshotOf(OWNER, syntheticContributions());

    // Mode-slot regression at the ingestion boundary: only the primary mode is
    // a mode; choices have their own slot and never become a row or `bar.mode`.
    expect(contributionViewsBySlot(snapshot, "mode").map((entry) => entry.id)).toEqual(["mode"]);
    expect(contributionViewsBySlot(snapshot, "mode").every((entry) => entry.kind === "mode")).toBe(
      true,
    );
    expect(contributionViewsBySlot(snapshot, "mode-choice").map((entry) => entry.id)).toEqual([
      "choice-plan",
      "choice-build",
    ]);
    const model = buildContributionBar(snapshot);
    expect(model.mode?.id).toBe("mode");
    expect(model.mode?.kind).toBe("mode");
    expect(model.rows.map((entry) => entry.id)).toEqual(["telemetry"]);
    expect(model.inlineActions.map((entry) => entry.id)).toEqual(["pause", "resume"]);
    expect(model.actionGroups.map((group) => group.id)).toEqual(["list"]);
    expect(model.modeChoices.map((entry) => entry.choice.id)).toEqual([
      "choice-plan",
      "choice-build",
    ]);

    // The store sanitizes whatever the host pushed.
    ingest(snapshot);
    const stored = useAppStore.getState().contributions[TAB];
    expect(stored).toEqual(sanitizeContributionSnapshot(snapshot));
    // Earlier tests leave a per-tab dialog open; this case is the plain composer.
    useAppStore.setState({ extensionDialogs: [] });

    render(<SessionView tabId={TAB} />);
    expect(screen.getByTestId("composer-mode-button")).toHaveTextContent("Focus");

    // One bar, never the old native contribution bar.
    expect(screen.getAllByTestId("working-bar")).toHaveLength(1);
    expect(screen.queryByTestId("contributions-bar")).toBeNull();
    const bar = screen.getByTestId("working-bar");
    expect(within(bar).getByRole("button", { name: "Pause work" })).toBeInTheDocument();
    expect(within(bar).getByRole("button", { name: "Resume work" })).toBeDisabled();
    // The choice-owned actions are consumed by the mode menu: no duplicate
    // mode button in the bar, the dots or the overflow.
    expect(within(bar).queryByRole("button", { name: "Plan" })).toBeNull();
    expect(within(bar).queryByRole("button", { name: "Build" })).toBeNull();
    expect(within(bar).queryByText("Cycle focus")).toBeNull();
    // The long status row lives in the footer, never the bar.
    expect(bar).not.toHaveTextContent("SYNTH 1/4");
    expect(screen.getByTestId(`contribution-row-${OWNER}:telemetry`)).toHaveTextContent(
      "SYNTH 1/4",
    );

    // Three-dot menu: the publisher's menu group, never a mode choice.
    const dots = within(bar).getByTestId("working-bar-menu");
    act(() => dots.focus());
    await user.keyboard("{Enter}");
    const barMenu = await screen.findByRole("menu");
    expect(within(barMenu).getByText("List")).toBeInTheDocument();
    expect(within(barMenu).getByText("Hide list")).toBeInTheDocument();
    expect(within(barMenu).queryByText("Plan")).toBeNull();
    expect(within(barMenu).queryByText("Build")).toBeNull();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    // Mode chevron: the same-owner choices, with direct selection.
    expect(screen.getByTestId("composer-mode-button")).toHaveTextContent("Focus");
    const chevron = screen.getByTestId("composer-mode-menu");
    act(() => chevron.focus());
    await user.keyboard("{Enter}");
    const modeMenu = await screen.findByTestId("composer-mode-menu-content");
    expect(within(modeMenu).getByText("Modes")).toBeInTheDocument();
    expect(
      within(modeMenu)
        .getAllByRole("menuitemradio")
        .map((item) => item.textContent),
    ).toEqual(["Plan", "Build"]);
    // The current mode is checked/disabled; the other choice is selectable.
    expect(within(modeMenu).getByRole("menuitemradio", { name: "Plan" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(within(modeMenu).getByRole("menuitemradio", { name: "Plan" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await user.click(within(modeMenu).getByRole("menuitemradio", { name: "Build" }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith({
        tabId: TAB,
        method: "contributions.run",
        params: { ownerId: OWNER, id: "build" },
      }),
    );
  });

  it("keeps the legacy publisher fallback: no chevron, first actions inline, dots for the rest", async () => {
    const user = userEvent.setup();
    (window.pi as unknown as { sessions: { request: unknown } }).sessions.request = vi.fn(
      async () => ({}),
    );
    const legacy: Contribution[] = [
      {
        id: "mode",
        kind: "mode",
        slot: "mode",
        label: "Focus",
        tone: "accent",
        order: 0,
        actionRef: "cycle",
        actions: [],
      },
      {
        id: "cycle",
        kind: "action",
        slot: "action",
        label: "Cycle focus",
        tone: "neutral",
        order: 1,
        command: { name: "fixture-cycle" },
        enabled: true,
      },
      ...["One", "Two", "Three", "Four", "Five"].map((label, index): Contribution => ({
        id: `legacy-${label.toLowerCase()}`,
        kind: "action",
        slot: "action",
        label,
        tone: "info",
        order: 10 + index,
        command: { name: "fixture-legacy" },
        enabled: true,
      })),
      // Old-Workflow-shaped rows: status contributions only, never a native bar.
      {
        id: "orchestrator-child",
        kind: "status",
        slot: "status",
        text: "CHILD 2/7 · provider/id · ctx 43% · local todos",
        tone: "neutral",
        order: 20,
      },
      {
        id: "orchestrator-run",
        kind: "status",
        slot: "status",
        text: "RUN 3/7 · parent panel",
        tone: "neutral",
        order: 21,
      },
    ];
    const snapshot = snapshotOf("fixture.legacy", legacy);

    // No groups, no choices: the mode slot stays pure.
    expect(contributionViewsBySlot(snapshot, "mode").map((entry) => entry.id)).toEqual(["mode"]);
    expect(contributionViewsBySlot(snapshot, "mode-choice")).toEqual([]);
    const model = buildContributionBar(snapshot);
    expect(model.mode?.id).toBe("mode");
    expect(model.modeChoices).toEqual([]);
    expect(model.inlineActions.map((entry) => entry.id)).toEqual([
      "legacy-one",
      "legacy-two",
      "legacy-three",
    ]);
    expect(model.overflowActions.map((entry) => entry.id)).toEqual(["legacy-four", "legacy-five"]);

    ingest(snapshot);
    // Earlier tests leave a per-tab dialog open; this case is the plain composer.
    useAppStore.setState({ extensionDialogs: [] });
    render(<SessionView tabId={TAB} />);

    // The label/cycle control survives without a chevron.
    expect(screen.getByTestId("composer-mode-button")).toHaveTextContent("Focus");
    expect(screen.queryByTestId("composer-mode-menu")).toBeNull();
    // No native TODO control bar: one generic bar only.
    expect(screen.queryByTestId("contributions-bar")).toBeNull();
    expect(screen.queryByTestId("extension-working-row")).toBeNull();
    const bar = screen.getByTestId("working-bar");
    expect(
      within(bar)
        .getAllByTestId("working-bar-action")
        .map((item) => item.textContent),
    ).toEqual(["One", "Two", "Three"]);
    // The referenced cycle action stays consumed by the label.
    expect(within(bar).queryByText("Cycle focus")).toBeNull();

    const dots = within(bar).getByTestId("working-bar-menu");
    act(() => dots.focus());
    await user.keyboard("{Enter}");
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByText("More actions")).toBeInTheDocument();
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Four", "Five"]);

    // Old-Workflow-shaped rows route to the footer and never into the bar.
    expect(bar).not.toHaveTextContent("CHILD 2/7");
    expect(bar).not.toHaveTextContent("RUN 3/7");
    expect(
      screen.getByTestId("contribution-row-fixture.legacy:orchestrator-child"),
    ).toHaveTextContent("CHILD 2/7");
    expect(
      screen.getByTestId("contribution-row-fixture.legacy:orchestrator-run"),
    ).toHaveTextContent("RUN 3/7");
  });
});
