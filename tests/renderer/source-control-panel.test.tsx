import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SourceControlPanel } from "../../src/renderer/src/rail/SourceControlPanel";
import { recallScroll, resetScrollMemory } from "../../src/renderer/src/rail/scroll-memory";
import { blockTestId } from "../../src/renderer/src/rail/source-control-view";
import { useAppStore } from "../../src/renderer/src/state/app-store";
import {
  emptyGitSnapshot,
  type GitAction,
  type GitRepoInfo,
  type GitSnapshot,
} from "../../src/shared/git";
import { DEFAULT_RAIL_SPLIT, MIN_BLOCK_PX } from "../../src/shared/rail";
import { DEFAULT_PREFS } from "../../src/shared/prefs";
import type { TabRecord } from "../../src/shared/session-ipc";
import { installBridge } from "./fixtures";

/**
 * The Source Control menu body.
 *
 * The composition is the contract here, not the git behaviour (that lives in
 * `rail-git`/`rail-changes`/`rail-commit`/`rail-history`). Three blocks, three
 * independent scrollers, two splitters between them — so a long change list and a
 * long commit log can no longer evict each other, and the user can trade height
 * between them.
 *
 * jsdom has no layout, so the split assertions read the inline `flex` weights the
 * panel renders rather than measuring heights.
 */

const PROJECT = "/work/app";

function repo(overrides: Partial<GitRepoInfo> = {}): GitRepoInfo {
  return {
    root: PROJECT,
    gitDir: `${PROJECT}/.git`,
    branch: "main",
    head: "abc1234",
    detached: false,
    empty: false,
    upstream: "origin/main",
    ahead: 1,
    behind: 0,
    remotes: ["origin"],
    identity: { name: "Ada", email: "ada@example.com", source: "global" },
    operation: null,
    ...overrides,
  };
}

function snapshot(overrides: Partial<GitSnapshot> = {}): GitSnapshot {
  return {
    ...emptyGitSnapshot(PROJECT),
    available: true,
    repo: repo(),
    ...overrides,
  };
}

function seed(value: GitSnapshot, split = DEFAULT_RAIL_SPLIT, projectPath = PROJECT) {
  const handles = installBridge({ git: value });
  useAppStore.setState({
    prefs: {
      ...DEFAULT_PREFS,
      drafts: {},
      rail: { ...DEFAULT_PREFS.rail, split: { ...split } },
    },
    tabs: [],
    activeTabId: null,
    commitDrafts: {},
    commitDraftFallback: {},
    git: { [projectPath]: value },
    gitErrors: {},
    gitLog: {},
  });
  return handles;
}

/** The rendered `flex` weight of a block, as a number of shares. */
function flexOf(id: string): number {
  const style = screen.getByTestId(id).style.flex;
  return Number.parseFloat(style.split(" ")[0] ?? "0");
}

interface Geometry {
  read(): number;
  write(value: number): void;
}

/**
 * jsdom has no layout, so give one scroller a fixed, clamping geometry before
 * driving the hook (the technique `rail-scroll-memory.test.tsx` uses). Keep
 * whatever a restore already wrote, so priming does not erase it.
 */
function primeGeometry(element: HTMLElement, content = 1_000): Geometry {
  const viewport = 400;
  const max = (): number => Math.max(0, content - viewport);
  let top = Math.max(0, Math.min(element.scrollTop, max()));
  Object.defineProperty(element, "scrollHeight", { configurable: true, value: content });
  Object.defineProperty(element, "clientHeight", { configurable: true, value: viewport });
  Object.defineProperty(element, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = Math.max(0, Math.min(value, max()));
    },
  });
  return {
    read: () => top,
    write: (value) => {
      top = Math.max(0, Math.min(value, max()));
    },
  };
}

async function nextFrame(): Promise<void> {
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
}

/** Let the hook's rAF-throttled save/restore work run, inside `act`. */
async function settle(frames = 2): Promise<void> {
  for (let index = 0; index < frames; index += 1) {
    await act(async () => {
      await nextFrame();
    });
  }
}

beforeEach(() => {
  resetScrollMemory();
  seed(snapshot());
});

function tab(id: string, cwd: string, kind: TabRecord["kind"] = "session"): TabRecord {
  return {
    id,
    kind,
    cwd,
    title: id,
    sessionFile: null,
    status: "idle",
    createdAt: 1,
    lastActiveAt: 1,
    model: null,
  };
}

/** The three-block shell stays; only the commit box is scoped to the tab. */
function expectBlocksWithoutBox(): void {
  expect(screen.getByTestId("source-control-block")).toBeInTheDocument();
  expect(screen.getByTestId("changes-block")).toBeInTheDocument();
  expect(screen.getByTestId("history-block")).toBeInTheDocument();
  expect(screen.queryByTestId("commit-box")).not.toBeInTheDocument();
}

describe("commit box ownership", () => {
  const OTHER = "/work/other";

  function select(tabs: TabRecord[], activeTabId: string | null): void {
    act(() => useAppStore.setState({ tabs, activeTabId }));
  }

  function box(): HTMLElement | null {
    return screen.queryByTestId("commit-box");
  }

  function messageBox(): HTMLTextAreaElement {
    return screen.getByLabelText("Commit message") as HTMLTextAreaElement;
  }

  it("hides the box only while a known non-web cwd disagrees, then shows the tab's own draft", () => {
    render(<SourceControlPanel projectPath={PROJECT} />);
    fireEvent.change(messageBox(), { target: { value: "project draft" } });

    select([tab("t1", OTHER)], "t1");
    expectBlocksWithoutBox();

    // Agreement restores the box, but the project fallback draft is not shown:
    // the tab owns its own bucket for the same destination.
    select([tab("t1", PROJECT)], "t1");
    expect(box()).toBeInTheDocument();
    expect(messageBox()).toHaveValue("");

    // Genuinely empty selection is the only way back to the fallback.
    select([], null);
    expect(messageBox()).toHaveValue("project draft");
  });

  it("omits the box while a selected id has not resolved", () => {
    select([], "ghost");
    render(<SourceControlPanel projectPath={PROJECT} />);
    expectBlocksWithoutBox();

    select([tab("ghost", PROJECT)], "ghost");
    expect(box()).toBeInTheDocument();
  });

  it("gives web and empty-cwd tabs their own drafts instead of the fallback", () => {
    render(<SourceControlPanel projectPath={PROJECT} />);
    fireEvent.change(messageBox(), { target: { value: "project draft" } });

    select([tab("e1", "")], "e1");
    expect(messageBox()).toHaveValue("");
    fireEvent.change(messageBox(), { target: { value: "empty cwd draft" } });

    // A web tab's cwd is not a working tree, so it never mismatches the rail.
    select([tab("e1", ""), tab("w1", OTHER, "web")], "w1");
    expect(messageBox()).toHaveValue("");
    fireEvent.change(messageBox(), { target: { value: "web draft" } });

    select([], null);
    expect(messageBox()).toHaveValue("project draft");

    select([tab("e1", "")], "e1");
    expect(messageBox()).toHaveValue("empty cwd draft");
    select([tab("w1", OTHER, "web")], "w1");
    expect(messageBox()).toHaveValue("web draft");
  });

  it("keeps one web tab's drafts separate across rail destinations", () => {
    seed(snapshot());
    useAppStore.setState((state) => ({
      git: { ...state.git, [OTHER]: { ...snapshot(), projectPath: OTHER } },
      tabs: [tab("w1", OTHER, "web")],
      activeTabId: "w1",
    }));
    const view = render(<SourceControlPanel projectPath={PROJECT} />);

    fireEvent.change(messageBox(), { target: { value: "app side" } });
    view.rerender(<SourceControlPanel projectPath={OTHER} />);
    expect(messageBox()).toHaveValue("");
    fireEvent.change(messageBox(), { target: { value: "other side" } });

    view.rerender(<SourceControlPanel projectPath={PROJECT} />);
    expect(messageBox()).toHaveValue("app side");
    view.rerender(<SourceControlPanel projectPath={OTHER} />);
    expect(messageBox()).toHaveValue("other side");
  });

  it("remounts transient identity state on an owner switch but keeps each message", () => {
    seed(snapshot({ repo: repo({ identity: null }) }));
    select([tab("a", PROJECT), tab("b", PROJECT)], "a");
    render(<SourceControlPanel projectPath={PROJECT} />);

    // The box is keyed by owner, so this dialog belongs to tab a only.
    fireEvent.click(screen.getByRole("button", { name: "Commit options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Set identity" }));
    expect(screen.getByTestId("identity-form")).toBeInTheDocument();
    fireEvent.change(messageBox(), { target: { value: "A message" } });
    // Amend is transient too; it is not part of the stored draft.
    fireEvent.click(screen.getByRole("button", { name: "Commit options" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Amend last commit" }));
    expect(screen.getByRole("button", { name: "Amend commit" })).toBeInTheDocument();

    select([tab("a", PROJECT), tab("b", PROJECT)], "b");
    expect(screen.queryByTestId("identity-form")).not.toBeInTheDocument();
    expect(messageBox()).toHaveValue("");
    fireEvent.change(messageBox(), { target: { value: "B message" } });

    select([tab("a", PROJECT), tab("b", PROJECT)], "a");
    expect(messageBox()).toHaveValue("A message");
    // Transient state is not restored with the draft.
    expect(screen.queryByTestId("identity-form")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Amend commit" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Commit" })).toBeInTheDocument();
  });

  it("clears only the acting tab's submitted message after switching owners", async () => {
    const handles = seed(
      snapshot({
        staged: [
          { path: "a.ts", origPath: null, status: "modified", staged: true, unstaged: false },
        ],
      }),
    );
    select([tab("a", PROJECT), tab("b", PROJECT)], "a");
    let finishCommit!: (value: { ok: true }) => void;
    let sent: GitAction | null = null;
    handles.bridge.git.action = async (_projectPath, action) => {
      sent = action;
      if (action.kind !== "commit") return { ok: true };
      return new Promise((resolve) => {
        finishCommit = resolve;
      });
    };
    render(<SourceControlPanel projectPath={PROJECT} />);

    fireEvent.change(messageBox(), { target: { value: "A message" } });
    fireEvent.click(screen.getByRole("button", { name: "Commit" }));
    await waitFor(() => expect(sent).toMatchObject({ kind: "commit", message: "A message" }));

    select([tab("a", PROJECT), tab("b", PROJECT)], "b");
    fireEvent.change(messageBox(), { target: { value: "B message" } });

    await act(async () => {
      finishCommit({ ok: true });
    });

    await waitFor(() => expect(useAppStore.getState().commitDrafts["a"]?.[PROJECT]?.text).toBe(""));
    // The other owner's draft was never the commit's to clear.
    expect(useAppStore.getState().commitDrafts["b"]?.[PROJECT]?.text).toBe("B message");
    expect(useAppStore.getState().commitDraftFallback[PROJECT]).toBeUndefined();
  });
});

describe("the three blocks", () => {
  it("stacks block 1, splitter, changes, splitter, history in that order", () => {
    render(<SourceControlPanel projectPath={PROJECT} />);

    const order = [
      "source-control-block",
      "rail-splitter-top",
      "changes-block",
      "rail-splitter-middle",
      "history-block",
    ];
    const nodes = order.map((id) => screen.getByTestId(id));
    for (let i = 0; i < nodes.length - 1; i += 1) {
      const before = nodes[i]!;
      const after = nodes[i + 1]!;
      expect(
        before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING,
        `${order[i]} must precede ${order[i + 1]}`,
      ).toBeTruthy();
    }
  });

  it("gives each block exactly its own sections", () => {
    render(<SourceControlPanel projectPath={PROJECT} />);

    const sourceControl = screen.getByTestId("source-control-block");
    for (const id of ["git-section", "commit-box", "git-sync", "git-stashes-section"]) {
      expect(within(sourceControl).getByTestId(id), id).toBeInTheDocument();
    }

    const changes = screen.getByTestId("changes-block");
    expect(within(changes).getByTestId("changes-section")).toBeInTheDocument();
    // The other blocks' bodies must not leak into this one.
    expect(within(changes).queryByTestId("history-section")).not.toBeInTheDocument();
    expect(within(changes).queryByTestId("commit-box")).not.toBeInTheDocument();

    const history = screen.getByTestId("history-block");
    expect(within(history).getByTestId("history-section")).toBeInTheDocument();
    expect(within(history).queryByTestId("changes-section")).not.toBeInTheDocument();
  });

  it("has no divider between the commit box and Stashes", () => {
    render(<SourceControlPanel projectPath={PROJECT} />);
    const commit = screen.getByTestId("commit-box");
    const stashes = screen.getByTestId("git-stashes-section");

    // Adjacent siblings: the old `border-t` wrapper is gone.
    expect(commit.nextElementSibling).toBe(stashes);
    expect(stashes.parentElement).toBe(screen.getByTestId("source-control-block"));
    expect(stashes).not.toHaveClass("border-t");
  });

  it("names the panel for tests and for assistive technology", () => {
    render(<SourceControlPanel projectPath={PROJECT} />);
    const panel = screen.getByTestId("source-control-panel");
    expect(panel).toBeInTheDocument();
    // The rail host labels the section from the menu id, not from this body.
    expect(panel).toHaveClass("min-h-0", "flex-1");
  });

  it("no longer keeps a single pinned/scrolling split", () => {
    render(<SourceControlPanel projectPath={PROJECT} />);
    expect(screen.queryByTestId("source-control-scroll")).not.toBeInTheDocument();
  });
});

describe("scrolling", () => {
  it("has exactly three scroll containers, and they are siblings", () => {
    render(<SourceControlPanel projectPath={PROJECT} />);
    const panel = screen.getByTestId("source-control-panel");
    // Only the three blocks: the auto-growing commit textarea is its own
    // scroller, but it must not count as a block-level one.
    const scrollers = Array.from(panel.children).filter((node) =>
      node.classList.contains("overflow-y-auto"),
    );

    expect(scrollers).toHaveLength(3);
    // No nesting: each block scrolls its own content only.
    for (const outer of scrollers) {
      for (const inner of scrollers) {
        if (outer === inner) continue;
        expect(outer.contains(inner)).toBe(false);
      }
    }
    expect(scrollers.map((node) => node.getAttribute("data-testid"))).toEqual([
      "source-control-block",
      "changes-block",
      "history-block",
    ]);
  });

  it("keeps the composer inside block 1, which scrolls on its own", () => {
    render(<SourceControlPanel projectPath={PROJECT} />);
    const block = screen.getByTestId("source-control-block");
    expect(block).toHaveClass("overflow-y-auto");
    expect(within(block).getByTestId("commit-box")).toBeInTheDocument();
  });
});

describe("per-folder scroll memory", () => {
  const OTHER = "/work/other";
  const LOADING = "/work/loading";

  function changesScroller(): HTMLElement {
    return screen.getByTestId(blockTestId("changes"));
  }

  /** Mount the panel, scroll Changes to `top`, let the save land, then unmount. */
  async function saveChangesOffset(top: number): Promise<void> {
    const view = render(<SourceControlPanel projectPath={PROJECT} />);
    const geometry = primeGeometry(changesScroller());
    geometry.write(top);
    fireEvent.scroll(changesScroller());
    await settle();
    expect(recallScroll(`changes:${PROJECT}`)).toBe(top);
    view.unmount();
  }

  it("restores a folder's Changes offset without carrying it to another folder", async () => {
    await saveChangesOffset(480);

    // A folder with no snapshot yet starts at the top, and the first folder's
    // entry is untouched — isolation, not a shared offset.
    const other = render(<SourceControlPanel projectPath={OTHER} />);
    const otherGeometry = primeGeometry(changesScroller());
    await settle();
    expect(useAppStore.getState().git[OTHER]).toBeUndefined();
    expect(otherGeometry.read()).toBe(0);
    expect(recallScroll(`changes:${PROJECT}`)).toBe(480);
    other.unmount();

    // Back to the first folder, with its snapshot: the offset is restored.
    render(<SourceControlPanel projectPath={PROJECT} />);
    const restored = primeGeometry(changesScroller());
    await waitFor(() => expect(restored.read()).toBe(480));
  });

  it("does not save while the folder has no snapshot", async () => {
    expect(useAppStore.getState().git[LOADING]).toBeUndefined();

    const view = render(<SourceControlPanel projectPath={LOADING} />);
    const geometry = primeGeometry(changesScroller());
    geometry.write(300);
    fireEvent.scroll(changesScroller());
    await settle();

    // The loading block has no list to measure, so nothing was written.
    expect(recallScroll(`changes:${LOADING}`)).toBeUndefined();
    view.unmount();

    // The snapshot arriving does not invent an offset: nothing was saved.
    seed(snapshot({ projectPath: LOADING }), DEFAULT_RAIL_SPLIT, LOADING);
    render(<SourceControlPanel projectPath={LOADING} />);
    const after = primeGeometry(changesScroller());
    await settle();
    expect(after.read()).toBe(0);
  });
});

describe("the persisted split", () => {
  it("renders the default weights", () => {
    render(<SourceControlPanel projectPath={PROJECT} />);
    expect(flexOf("source-control-block")).toBeCloseTo(0.34, 6);
    expect(flexOf("changes-block")).toBeCloseTo(0.4, 6);
    expect(flexOf("history-block")).toBeCloseTo(0.26, 6);
  });

  it("renders a persisted split instead of the default", () => {
    seed(snapshot(), { top: 0.5, middle: 0.25 });
    render(<SourceControlPanel projectPath={PROJECT} />);
    expect(flexOf("source-control-block")).toBeCloseTo(0.5, 6);
    expect(flexOf("changes-block")).toBeCloseTo(0.25, 6);
    expect(flexOf("history-block")).toBeCloseTo(0.25, 6);
  });

  it("keeps every block visible even for a hostile persisted split", () => {
    seed(snapshot(), { top: 5, middle: -1 });
    render(<SourceControlPanel projectPath={PROJECT} />);
    for (const id of ["source-control-block", "changes-block", "history-block"]) {
      expect(flexOf(id), id).toBeGreaterThan(0);
    }
  });
});

describe("dragging a splitter", () => {
  function stubCapture(handle: HTMLElement): void {
    (handle as HTMLElement & { setPointerCapture?: unknown }).setPointerCapture = () => {};
    (handle as HTMLElement & { releasePointerCapture?: unknown }).releasePointerCapture = () => {};
  }

  function stubBodyHeight(px: number): void {
    Object.defineProperty(screen.getByTestId("source-control-panel"), "clientHeight", {
      configurable: true,
      value: px,
    });
  }

  /** The split the store now holds — the real outcome of the gesture. */
  function persistedSplit(): { top: number; middle: number } {
    return { ...useAppStore.getState().prefs.rail.split };
  }

  it("persists a dragged top split and leaves history's weight alone", () => {
    const setRailSplit = vi.spyOn(useAppStore.getState(), "setRailSplit");
    render(<SourceControlPanel projectPath={PROJECT} />);
    stubBodyHeight(500);
    const handle = screen.getByTestId("rail-splitter-top");
    stubCapture(handle);

    fireEvent.pointerDown(handle, { pointerId: 1, clientY: 100 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 130 });
    // Nothing is written mid-drag, but the preview already moved the blocks.
    expect(setRailSplit).not.toHaveBeenCalled();
    expect(flexOf("source-control-block")).toBeCloseTo(0.34 + 30 / 500, 6);
    expect(flexOf("changes-block")).toBeCloseTo(0.4 - 30 / 500, 6);
    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 130 });

    expect(setRailSplit).toHaveBeenCalledTimes(1);
    const split = persistedSplit();
    expect(split.top).toBeCloseTo(0.34 + 30 / 500, 6);
    // Top and Changes trade height; History keeps its 26 %.
    expect(flexOf("source-control-block")).toBeCloseTo(split.top, 6);
    expect(flexOf("changes-block")).toBeCloseTo(0.4 - 30 / 500, 6);
    expect(flexOf("history-block")).toBeCloseTo(0.26, 6);
  });

  it("persists a dragged middle split and leaves the top weight alone", () => {
    render(<SourceControlPanel projectPath={PROJECT} />);
    stubBodyHeight(500);
    const handle = screen.getByTestId("rail-splitter-middle");
    stubCapture(handle);

    fireEvent.pointerDown(handle, { pointerId: 1, clientY: 200 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 170 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 170 });

    const split = persistedSplit();
    expect(split.top).toBe(0.34);
    // Changes shrinks; History (the remainder) grows by the same amount.
    expect(split.middle).toBeCloseTo(0.4 - 30 / 500, 6);
    expect(flexOf("source-control-block")).toBeCloseTo(0.34, 6);
    expect(flexOf("history-block")).toBeCloseTo(0.26 + 30 / 500, 6);
  });

  it("stops a drag at the px floor, not at zero", () => {
    render(<SourceControlPanel projectPath={PROJECT} />);
    stubBodyHeight(500);
    const handle = screen.getByTestId("rail-splitter-top");
    stubCapture(handle);

    fireEvent.pointerDown(handle, { pointerId: 1, clientY: 200 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: -2_000 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientY: -2_000 });

    const split = persistedSplit();
    expect(split.top * 500).toBeCloseTo(MIN_BLOCK_PX, 6);
    // The neighbour dragged against its own floor too, never past it.
    expect(split.middle * 500).toBeGreaterThanOrEqual(MIN_BLOCK_PX - 1e-6);
  });

  it("resets to the default split on double-click", () => {
    seed(snapshot(), { top: 0.5, middle: 0.25 });
    const setRailSplit = vi.spyOn(useAppStore.getState(), "setRailSplit");
    render(<SourceControlPanel projectPath={PROJECT} />);
    fireEvent.doubleClick(screen.getByTestId("rail-splitter-top"));
    expect(setRailSplit).toHaveBeenCalledWith(DEFAULT_RAIL_SPLIT);
    expect(persistedSplit()).toEqual(DEFAULT_RAIL_SPLIT);
  });

  it("applies a keyboard nudge to the store", () => {
    render(<SourceControlPanel projectPath={PROJECT} />);
    stubBodyHeight(500);
    fireEvent.keyDown(screen.getByTestId("rail-splitter-top"), { key: "ArrowDown" });
    const split = persistedSplit();
    expect(split.top).toBeCloseTo(0.34 + 16 / 500, 6);
    expect(flexOf("source-control-block")).toBeCloseTo(split.top, 6);
  });
});

describe("degraded repositories", () => {
  it("still renders the three blocks when git cannot read the folder", () => {
    seed(emptyGitSnapshot(PROJECT, "not_a_repo"));
    render(<SourceControlPanel projectPath={PROJECT} />);
    // The shell stays so the menu is never a blank column; the bodies explain.
    expect(screen.getByTestId("source-control-panel")).toBeInTheDocument();
    expect(screen.getByTestId("source-control-block")).toBeInTheDocument();
    expect(screen.getByTestId("changes-block")).toBeInTheDocument();
    expect(screen.getByTestId("history-block")).toBeInTheDocument();
    expect(screen.getByTestId("changes-empty")).toBeInTheDocument();
    // The git facts that need a repository are absent.
    expect(screen.queryByTestId("git-section")).not.toBeInTheDocument();
    expect(screen.queryByTestId("git-sync")).not.toBeInTheDocument();
  });

  it("keeps the commit box usable but blocked when no identity is configured", () => {
    seed(
      snapshot({
        // `identity` is `| null`: an empty object is still truthy, and only a
        // null identity makes the box say who git needs.
        repo: repo({ identity: null }),
        // Readiness checks the tree, then the message, then the identity — so the
        // fixture needs a change *and* a typed message to reach this reason.
        changed: [
          { path: "a.ts", origPath: null, status: "modified", staged: false, unstaged: true },
        ],
      }),
    );
    render(<SourceControlPanel projectPath={PROJECT} />);
    fireEvent.change(screen.getByLabelText("Commit message"), { target: { value: "fix: x" } });
    // No warning row is spent on it (2026-10-30 plan); the blocker is announced on
    // the button and explained on the press.
    expect(screen.queryByTestId("commit-reason")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stage all and commit" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("keeps the splitters operable with no repository at all", () => {
    seed(emptyGitSnapshot(PROJECT, "not_a_repo"));
    render(<SourceControlPanel projectPath={PROJECT} />);
    // The split is a layout fact, not a git one: losing the repository must not
    // strand the user with an unsplittable column.
    expect(screen.getByTestId("rail-splitter-top")).toHaveAttribute("tabIndex", "0");
    expect(screen.getByTestId("rail-splitter-middle")).toHaveAttribute("tabIndex", "0");
  });
});

describe("the operation notice", () => {
  it.each([
    ["merge", /Merge in progress/],
    ["rebase", /Rebase in progress/],
    ["rebase-apply", /Rebase or patch application in progress/],
    ["cherry-pick", /Cherry-pick in progress/],
    ["revert", /Revert in progress/],
    ["sequencer", /Cherry-pick or revert sequence in progress/],
    ["unknown", /could not be checked/],
  ] as const)("renders one status notice above the branch row for %s", (operation, title) => {
    seed(snapshot({ repo: repo({ operation }) }));
    render(<SourceControlPanel projectPath={PROJECT} />);

    const notices = screen
      .getAllByRole("status")
      .filter((element) => element.getAttribute("data-testid") === "git-operation-notice");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toHaveTextContent(title);
    expect(notices[0]).toHaveTextContent(/read-only|could not be checked/i);

    const block = screen.getByTestId("source-control-block");
    const notice = screen.getByTestId("git-operation-notice");
    const branch = screen.getByTestId("git-section");
    expect(block.contains(notice)).toBe(true);
    expect(notice.compareDocumentPosition(branch) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    cleanup();
  });

  it("renders no notice for a verified absence", () => {
    seed(snapshot());
    render(<SourceControlPanel projectPath={PROJECT} />);
    expect(screen.queryByTestId("git-operation-notice")).not.toBeInTheDocument();
  });

  it("renders no notice when the repository is unavailable", () => {
    seed(emptyGitSnapshot(PROJECT, "status_failed"));
    render(<SourceControlPanel projectPath={PROJECT} />);
    expect(screen.queryByTestId("git-operation-notice")).not.toBeInTheDocument();
  });
});
