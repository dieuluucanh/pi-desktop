import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { StatusBar } from "../../src/renderer/src/layout/StatusBar";
import { useAppStore } from "../../src/renderer/src/state/app-store";
import { emptyGitSnapshot, type GitRepoInfo, type GitSnapshot } from "../../src/shared/git";
import { DEFAULT_PREFS } from "../../src/shared/prefs";
import type { TabRecord } from "../../src/shared/session-ipc";
import { initialUpdateState } from "../../src/shared/updates";
import { appInfoFixture, installBridge } from "./fixtures";

/**
 * The status bar's display-zoom cluster (2026-10-30 zoom plan) and the
 * project-only Git branch beside the path (2026-12-14 plan).
 *
 * The branch rule is asserted through the DOM: it reads only the selected
 * project's folder-keyed live snapshot, never a tab, repo root or cached
 * neighbour, and it stays silent when the snapshot has no usable HEAD fact.
 */

const APP = "C:\\work\\app";
const OTHER = "C:\\work\\other";

function repo(overrides: Partial<GitRepoInfo> = {}): GitRepoInfo {
  return {
    root: APP,
    gitDir: `${APP}\\.git`,
    branch: "main",
    head: "abcdef1234",
    detached: false,
    empty: false,
    upstream: null,
    ahead: 0,
    behind: 0,
    remotes: [],
    identity: null,
    operation: null,
    ...overrides,
  };
}

function snapshotFor(path: string, overrides: Partial<GitSnapshot> = {}): GitSnapshot {
  return {
    ...emptyGitSnapshot(path),
    available: true,
    repo: repo({ root: path, gitDir: `${path}\\.git` }),
    ...overrides,
  };
}

function tab(id: string, cwd: string): TabRecord {
  return {
    id,
    kind: "session",
    cwd,
    title: id,
    sessionFile: null,
    status: "idle",
    createdAt: 1,
    lastActiveAt: 1,
    model: null,
  };
}

let handles: ReturnType<typeof installBridge>;

beforeEach(() => {
  handles = installBridge();
  useAppStore.setState({
    prefs: { ...DEFAULT_PREFS },
    info: null,
    project: null,
    tabs: [],
    activeTabId: null,
    git: {},
    hint: null,
    update: null,
  });
});

function selectProject(path: string): void {
  useAppStore.setState({ project: { path, name: "app" } });
}

describe("status bar update chrome", () => {
  it("has no update chip even when a version is offered", () => {
    useAppStore.setState({
      update: { ...initialUpdateState(true), phase: "available", version: "0.4.0" },
    });
    render(<StatusBar />);

    // Update attention lives in the bell and the About & updates sidebar dot.
    expect(screen.queryByTestId("status-update")).toBeNull();
  });
});

describe("status bar project path", () => {
  it("shows the active project with the home folder abbreviated", () => {
    const info = appInfoFixture();
    const path = `${info.homeDir}\\Projects\\pi-desktop`;
    useAppStore.setState({ info, project: { path, name: "pi-desktop" } });

    render(<StatusBar />);
    const chip = screen.getByTestId("status-project");
    expect(chip).toHaveTextContent("~\\Projects\\pi-desktop");
    expect(chip).toHaveAttribute("title", path);
  });

  it("says no project is open when none is selected", () => {
    render(<StatusBar />);
    expect(screen.getByTestId("status-project")).toHaveTextContent("No project open");
  });
});

describe("status bar project branch", () => {
  it("shows the local branch only, even when the upstream differs", () => {
    selectProject(APP);
    useAppStore.setState({
      git: { [APP]: snapshotFor(APP, { repo: repo({ upstream: "origin/elsewhere" }) }) },
    });
    render(<StatusBar />);

    const branch = screen.getByTestId("status-branch");
    expect(branch).toHaveTextContent("main");
    expect(branch).toHaveAttribute("title", "main");
    expect(branch).not.toHaveTextContent("origin/elsewhere");
    expect(screen.getByTestId("status-branch-text")).toHaveClass("min-w-0", "truncate");
    expect(branch.querySelector("svg")).toHaveClass("shrink-0");
    expect(handles.gitCalls).toHaveLength(0);
  });

  it("works for a selected project with no open tab", () => {
    selectProject(APP);
    useAppStore.setState({ git: { [APP]: snapshotFor(APP) } });
    render(<StatusBar />);

    expect(screen.getByTestId("status-branch")).toHaveTextContent("main");
  });

  it("ignores the active tab's folder when a project is selected", () => {
    selectProject(APP);
    useAppStore.setState({
      tabs: [tab("t1", OTHER)],
      activeTabId: "t1",
      git: {
        [APP]: snapshotFor(APP),
        [OTHER]: snapshotFor(OTHER, { repo: repo({ root: OTHER, branch: "other-branch" }) }),
      },
    });
    render(<StatusBar />);

    expect(screen.getByTestId("status-branch")).toHaveTextContent("main");
    expect(screen.queryByText("other-branch")).not.toBeInTheDocument();
  });

  it("stays project-only with no project, even when a tab has a folder", () => {
    useAppStore.setState({
      tabs: [tab("t1", OTHER)],
      activeTabId: "t1",
      git: { [OTHER]: snapshotFor(OTHER, { repo: repo({ root: OTHER, branch: "other-branch" }) }) },
    });
    render(<StatusBar />);

    expect(screen.getByTestId("status-project")).toHaveTextContent("No project open");
    expect(screen.queryByTestId("status-branch")).not.toBeInTheDocument();
  });

  it("drops the branch when the selected project has no cached snapshot", () => {
    selectProject(APP);
    useAppStore.setState({ git: { [APP]: snapshotFor(APP) } });
    const { rerender } = render(<StatusBar />);
    expect(screen.getByTestId("status-branch")).toHaveTextContent("main");

    act(() => selectProject(OTHER));
    rerender(<StatusBar />);
    expect(screen.queryByTestId("status-branch")).not.toBeInTheDocument();
  });

  it("ignores a late snapshot for the previously selected folder", () => {
    selectProject(OTHER);
    const { rerender } = render(<StatusBar />);
    expect(screen.queryByTestId("status-branch")).not.toBeInTheDocument();

    act(() =>
      useAppStore
        .getState()
        .applyGitSnapshot(snapshotFor(APP, { repo: repo({ root: APP, branch: "stale-branch" }) })),
    );
    rerender(<StatusBar />);
    expect(screen.queryByTestId("status-branch")).not.toBeInTheDocument();
    expect(screen.queryByText("stale-branch")).not.toBeInTheDocument();
  });

  it("shows the next snapshot for the selected folder", () => {
    selectProject(OTHER);
    const { rerender } = render(<StatusBar />);
    expect(screen.queryByTestId("status-branch")).not.toBeInTheDocument();

    act(() =>
      useAppStore
        .getState()
        .applyGitSnapshot(
          snapshotFor(OTHER, { repo: repo({ root: OTHER, branch: "fresh-branch" }) }),
        ),
    );
    rerender(<StatusBar />);
    expect(screen.getByTestId("status-branch")).toHaveTextContent("fresh-branch");
  });

  it("keeps the path alone when the snapshot is unavailable", () => {
    selectProject(APP);
    const reasons = ["not_a_repo", "git_missing", "timeout", "status_failed"] as const;
    const { rerender } = render(<StatusBar />);
    for (const reason of reasons) {
      act(() =>
        useAppStore.setState({
          git: {
            [APP]: {
              ...emptyGitSnapshot(APP),
              available: false,
              reason,
            },
          },
        }),
      );
      rerender(<StatusBar />);
      expect(screen.queryByTestId("status-branch"), reason).not.toBeInTheDocument();
      expect(screen.getByTestId("status-project")).toHaveTextContent("app");
    }
  });

  it("names a detached HEAD by its short sha", () => {
    selectProject(APP);
    useAppStore.setState({
      git: {
        [APP]: snapshotFor(APP, {
          repo: repo({ detached: true, branch: null, head: "abcdef1234" }),
        }),
      },
    });
    render(<StatusBar />);

    expect(screen.getByTestId("status-branch")).toHaveTextContent("detached at abcdef1");
  });

  it("names an unborn branch and an unborn detached repository", () => {
    selectProject(APP);
    useAppStore.setState({
      git: {
        [APP]: snapshotFor(APP, { repo: repo({ empty: true, head: null, branch: "main" }) }),
      },
    });
    const { rerender } = render(<StatusBar />);
    expect(screen.getByTestId("status-branch")).toHaveTextContent("main (no commits yet)");

    act(() =>
      useAppStore.setState({
        git: {
          [APP]: snapshotFor(APP, { repo: repo({ empty: true, head: null, branch: null }) }),
        },
      }),
    );
    rerender(<StatusBar />);
    expect(screen.getByTestId("status-branch")).toHaveTextContent("no commits yet");
  });

  it("shows no branch indicator for an attached repository that cannot name its branch", () => {
    selectProject(APP);
    useAppStore.setState({
      git: {
        [APP]: snapshotFor(APP, { repo: repo({ branch: null, detached: false, empty: false }) }),
      },
    });
    render(<StatusBar />);

    expect(screen.getByTestId("status-project")).toHaveTextContent("app");
    expect(screen.queryByTestId("status-branch")).not.toBeInTheDocument();
  });
});

describe("status bar zoom", () => {
  it("shows the current percentage and steps through the levels", async () => {
    const user = userEvent.setup();
    render(<StatusBar />);

    const cluster = screen.getByTestId("status-zoom");
    expect(cluster).toHaveTextContent("100%");

    await user.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(cluster).toHaveTextContent("110%");

    await user.click(screen.getByRole("button", { name: "Zoom out" }));
    expect(cluster).toHaveTextContent("100%");
  });

  it("resets to 100% from the percentage button", async () => {
    const user = userEvent.setup();
    render(<StatusBar />);
    const reset = screen.getByRole("button", { name: "Reset zoom" });

    await user.click(screen.getByRole("button", { name: "Zoom in" }));
    await user.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(reset).toHaveTextContent("125%");

    await user.click(reset);
    expect(reset).toHaveTextContent("100%");
  });
});
