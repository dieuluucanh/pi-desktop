import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HistorySection, HISTORY_PAGE_SIZE } from "../../src/renderer/src/rail/HistorySection";
import {
  absoluteTime,
  COMMIT_ROW_CHIP_LIMIT,
  commitChipTone,
  commitRefs,
  commitRowChips,
  fullCommitMessage,
  historyKey,
  relativeTime,
} from "../../src/renderer/src/rail/history-view";
import { useAppStore } from "../../src/renderer/src/state/app-store";
import {
  emptyGitSnapshot,
  type GitCommitEntry,
  type GitCommitRef,
  type GitLogResult,
  type GitLogTracking,
  type GitSnapshot,
} from "../../src/shared/git";
import { DEFAULT_PREFS } from "../../src/shared/prefs";
import { installBridge } from "./fixtures";

const PROJECT = "/work/app";
const NOW = 1_700_000_000_000;
const REVISION = "b".repeat(32);
const REFS_KEY = "c".repeat(32);

function ref(
  kind: GitCommitRef["kind"],
  label: string,
  refname = `refs/${kind === "local" ? "heads" : kind === "remote" ? "remotes" : "tags"}/${label}`,
): GitCommitRef {
  return { kind, label, refname };
}

function commit(overrides: Partial<GitCommitEntry> = {}): GitCommitEntry {
  return {
    sha: "a".repeat(40),
    shortSha: "aaaaaaa",
    subject: "feat: add the rail",
    body: "",
    author: "Ada",
    at: NOW - 5 * 60_000,
    parents: [],
    refs: [],
    head: false,
    ...overrides,
  };
}

function tracking(overrides: Partial<GitLogTracking> = {}): GitLogTracking {
  return {
    headSha: null,
    branchRef: "refs/heads/main",
    upstream: { state: "resolved", refname: "refs/remotes/origin/main", sha: "" },
    ...overrides,
  };
}

function pageResult(overrides: Partial<Extract<GitLogResult, { kind: "page" }>> = {}) {
  return {
    kind: "page" as const,
    entries: [commit()],
    hasMore: false,
    revision: REVISION,
    tracking: tracking(),
    ...overrides,
  };
}

function snapshot(overrides: Partial<GitSnapshot> = {}): GitSnapshot {
  const base = emptyGitSnapshot(PROJECT);
  return {
    ...base,
    available: true,
    repo: {
      root: PROJECT,
      gitDir: `${PROJECT}/.git`,
      branch: "main",
      head: "aaaaaaa",
      detached: false,
      empty: false,
      upstream: "origin/main",
      ahead: 0,
      behind: 0,
      remotes: ["origin"],
      identity: { name: "Ada", email: "ada@example.com", source: "global" },
      operation: null,
      historyRefsKey: REFS_KEY,
    },
    ...overrides,
  };
}

let handles: ReturnType<typeof installBridge>;

function seed(
  options: {
    snapshot?: GitSnapshot;
    entries?: GitCommitEntry[];
    hasMore?: boolean;
    loading?: boolean;
    key?: string | null;
    tracking?: GitLogTracking | null;
    restarted?: boolean;
    stale?: boolean;
    error?: string | null;
    revision?: string | null;
    anchor?: string | null;
    result?: GitLogResult;
  } = {},
): void {
  const snap = options.snapshot ?? snapshot();
  const entries = options.entries ?? [commit()];
  handles = installBridge({
    gitLog: entries,
    ...(options.result ? { gitLogResult: options.result } : {}),
    gitLogTracking: options.tracking ?? tracking(),
  });
  useAppStore.setState({
    prefs: { ...DEFAULT_PREFS, drafts: {} },
    git: { [PROJECT]: snap },
    gitLog: {
      [PROJECT]: {
        entries,
        loading: options.loading ?? false,
        hasMore: options.hasMore ?? false,
        key: options.key === undefined ? historyKey(snap.repo) : options.key,
        seq: 0,
        revision: options.revision === undefined ? REVISION : options.revision,
        anchor: options.anchor === undefined ? (entries.at(-1)?.sha ?? null) : options.anchor,
        tracking: options.tracking === undefined ? tracking() : options.tracking,
        stale: options.stale ?? false,
        restarted: options.restarted ?? false,
        error: options.error ?? null,
      },
    },
    gitErrors: {},
  });
}

const originalClipboard = navigator.clipboard;

beforeEach(() => {
  seed();
});

afterEach(() => {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: originalClipboard,
  });
  vi.restoreAllMocks();
});

describe("relative time", () => {
  it("uses a terse scale", () => {
    expect(relativeTime(NOW - 5_000, NOW)).toBe("just now");
    expect(relativeTime(NOW - 5 * 60_000, NOW)).toBe("5m ago");
    expect(relativeTime(NOW - 3 * 3_600_000, NOW)).toBe("3h ago");
    expect(relativeTime(NOW - 2 * 86_400_000, NOW)).toBe("2d ago");
    expect(relativeTime(NOW - 3 * 7 * 86_400_000, NOW)).toBe("3w ago");
    expect(relativeTime(NOW - 90 * 86_400_000, NOW)).toBe("3mo ago");
    expect(relativeTime(NOW - 800 * 86_400_000, NOW)).toBe("2y ago");
  });

  it("says unknown for a missing timestamp", () => {
    expect(relativeTime(0, NOW)).toBe("unknown");
    expect(relativeTime(Number.NaN, NOW)).toBe("unknown");
    expect(absoluteTime(0)).toBe("unknown");
  });
});

describe("typed commit refs", () => {
  it("keeps every decoration in the card order", () => {
    const refs = [ref("local", "main"), ref("remote", "origin/main"), ref("tag", "v1")];
    expect(commitRefs(commit({ refs }))).toEqual(refs);
  });

  it("does not invent an upstream for an unpushed head", () => {
    const entry = commit({ refs: [ref("local", "main")], head: true });
    expect(commitRowChips(entry, tracking(), ["origin"])).toEqual({
      chips: [
        {
          key: "local:main",
          label: "main",
          remotes: [],
          local: true,
          kind: "local",
          tone: "accent",
          current: true,
          upstream: false,
        },
      ],
      hidden: 0,
    });
  });

  it("folds a local branch and its remote-tracking ref into one chip", () => {
    const entry = commit({ refs: [ref("local", "main"), ref("remote", "origin/main")] });
    expect(commitRowChips(entry, tracking(), ["origin"])).toEqual({
      chips: [
        {
          key: "local:main",
          label: "main",
          remotes: ["origin"],
          local: true,
          kind: "local",
          tone: "accent",
          current: true,
          upstream: true,
        },
      ],
      hidden: 0,
    });
  });

  it("shows a remote-only ref as an info chip", () => {
    expect(
      commitRowChips(commit({ refs: [ref("remote", "origin/main")] }), tracking(), ["origin"]),
    ).toEqual({
      chips: [
        {
          key: "remote:main",
          label: "main",
          remotes: ["origin"],
          local: false,
          kind: "remote",
          tone: "info",
          current: false,
          upstream: true,
        },
      ],
      hidden: 0,
    });
  });

  it("never treats a tag named like a remote as the upstream", () => {
    const entry = commit({ refs: [ref("tag", "origin/main")] });
    const { chips } = commitRowChips(entry, tracking(), ["origin"]);
    expect(chips[0]?.upstream).toBe(false);
    expect(chips[0]?.kind).toBe("tag");
  });

  it("caps the row and counts the rest", () => {
    const entry = commit({
      refs: [ref("local", "main"), ref("tag", "v1"), ref("tag", "v2"), ref("local", "feat/x")],
    });
    const { chips, hidden } = commitRowChips(entry, tracking(), ["origin"]);
    expect(chips).toHaveLength(COMMIT_ROW_CHIP_LIMIT);
    expect(hidden).toBe(2);
  });
});

describe("chip tones", () => {
  it("accents the exact current branch", () => {
    expect(commitChipTone(ref("local", "main"), tracking())).toBe("accent");
    expect(commitChipTone(ref("local", "main", "refs/heads/other"), tracking())).toBe("neutral");
  });

  it("highlights remote-tracking refs and leaves tags neutral", () => {
    expect(commitChipTone(ref("remote", "upstream/feature"), tracking())).toBe("info");
    expect(commitChipTone(ref("tag", "v1.0"), tracking())).toBe("neutral");
  });
});

describe("the full commit message", () => {
  it("joins the subject and body with a blank line", () => {
    expect(fullCommitMessage(commit({ subject: "feat: x", body: "Body" }))).toBe("feat: x\n\nBody");
  });
});

describe("the log list", () => {
  it("draws one compact line with the graph gutter and sr-only metadata", () => {
    render(<HistorySection projectPath={PROJECT} />);
    const row = screen.getByTestId("commit-aaaaaaa");

    // The row height is the shared graph row pitch, applied as a number rather
    // than a Tailwind width/height class the rail ownership test forbids.
    expect(row.style.height).toBe("24px");
    expect(row.className).toContain("items-center");
    expect(row).not.toHaveAttribute("title");
    expect(screen.getByTestId("commit-graph-aaaaaaa")).toBeInTheDocument();
    expect(screen.getByTestId("commit-subject")).toHaveTextContent("feat: add the rail");
    expect(row).toHaveTextContent("Commit aaaaaaa by Ada");
    expect(row).not.toHaveTextContent("5m ago");
  });

  it("marks HEAD and the configured upstream tip with text labels", () => {
    const sha = "d".repeat(40);
    seed({
      entries: [commit({ sha, shortSha: "ddddddd", head: true, refs: [ref("local", "main")] })],
      tracking: tracking({
        headSha: sha,
        upstream: { state: "resolved", refname: "refs/remotes/origin/main", sha },
      }),
    });
    render(<HistorySection projectPath={PROJECT} />);

    expect(screen.getByTestId("commit-head-label")).toHaveTextContent("HEAD");
    expect(screen.getByTestId("commit-upstream-label")).toHaveTextContent("origin/main");
    expect(screen.getByTestId("commit-graph-ddddddd")).toHaveAttribute("data-head", "true");
    expect(screen.getByTestId("commit-graph-ddddddd")).toHaveAttribute("data-upstream", "true");
  });

  it("draws one continuous list-level graph with colored straight and curved lanes", () => {
    const child = "a".repeat(40);
    const side = "b".repeat(40);
    const base = "c".repeat(40);
    seed({
      entries: [
        commit({ sha: child, shortSha: "aaaaaaa", parents: [side, base], head: true }),
        commit({ sha: side, shortSha: "bbbbbbb", parents: [base] }),
        commit({ sha: base, shortSha: "ccccccc" }),
      ],
    });
    render(<HistorySection projectPath={PROJECT} />);

    // One SVG for the whole list, decorative and pointer-transparent.
    const graphs = screen.getAllByTestId("commit-graph");
    expect(graphs).toHaveLength(1);
    const svg = graphs[0]!;
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveAttribute("focusable", "false");
    expect(svg).toHaveAttribute("height", "72");
    expect(svg).toHaveAttribute("viewBox", "0 0 35 72");
    expect(svg.getAttribute("class")).toContain("pointer-events-none");
    expect(svg.querySelectorAll("[tabindex]")).toHaveLength(0);

    // A straight lane runs through both row centres; the side lane is a full
    // interval cubic whose endpoints sit on the two lane centres.
    const straight = svg.querySelector('[data-graph-kind="lane"]');
    expect(straight).not.toBeNull();
    expect(straight).toHaveAttribute("data-graph-row", "0");
    expect(straight).toHaveAttribute("data-graph-from", "0");
    expect(straight).toHaveAttribute("data-graph-to", "0");
    expect(straight).toHaveAttribute("d", "M 4 12 L 4 36");
    expect(straight!.getAttribute("class")).toContain("stroke-graph-lane-1");

    const fanout = svg.querySelector('[data-graph-kind="fanout"]');
    expect(fanout).not.toBeNull();
    expect(fanout).toHaveAttribute("data-graph-from", "0");
    expect(fanout).toHaveAttribute("data-graph-to", "1");
    expect(fanout).toHaveAttribute("data-graph-color", "1");
    expect(fanout!.getAttribute("class")).toContain("stroke-graph-lane-2");
    expect(fanout!.getAttribute("d")).toBe("M 4 12 C 4 31.2 11 16.8 11 36");

    // The side lane converges into the shared parent dot in its own colour.
    const join = svg.querySelector('[data-graph-kind="join"]');
    expect(join).toHaveAttribute("data-graph-row", "1");
    expect(join).toHaveAttribute("data-graph-from", "1");
    expect(join).toHaveAttribute("data-graph-to", "0");
    expect(join).toHaveAttribute("data-graph-color", "1");

    // The dot and its straight lane use the same slot, independently of colour.
    expect(screen.getByTestId("commit-graph-aaaaaaa")).toHaveAttribute("data-lane", "0");
    expect(svg.querySelector('[data-graph-dot="true"]')?.getAttribute("data-graph-color")).toBe(
      "0",
    );
  });

  it("dashes continuations and overflow, and draws no stroke from a root", () => {
    const missing = "f".repeat(40);
    seed({ entries: [commit({ parents: [missing] })] });
    render(<HistorySection projectPath={PROJECT} />);
    const svg = screen.getByTestId("commit-graph");

    const tail = svg.querySelector('[data-graph-kind="tail"]');
    expect(tail).not.toBeNull();
    expect(tail).toHaveAttribute("stroke-dasharray", "2 2");
    expect(tail).toHaveAttribute("data-graph-color", "0");
    // A tail is a half interval: from the dot to the list's bottom edge.
    expect(tail).toHaveAttribute("d", "M 4 12 L 4 24");
  });

  it("draws nothing from an isolated root", () => {
    render(<HistorySection projectPath={PROJECT} />);
    const svg = screen.getByTestId("commit-graph");
    expect(svg.querySelectorAll("[data-graph-kind]")).toHaveLength(0);
    expect(svg.querySelector('[data-graph-dot="true"]')).not.toBeNull();
  });

  it("marks only the resolved upstream sha, never a look-alike tag", () => {
    const middle = "b".repeat(40);
    seed({
      entries: [
        commit({ sha: "a".repeat(40), shortSha: "aaaaaaa", refs: [ref("remote", "origin/main")] }),
        commit({
          sha: middle,
          shortSha: "bbbbbbb",
          refs: [ref("remote", "origin/main")],
        }),
        commit({ sha: "c".repeat(40), shortSha: "ccccccc", refs: [ref("tag", "origin/main")] }),
      ],
      tracking: tracking({
        headSha: null,
        upstream: { state: "resolved", refname: "refs/remotes/origin/main", sha: middle },
      }),
    });
    render(<HistorySection projectPath={PROJECT} />);

    expect(screen.getByTestId("commit-graph-bbbbbbb")).toHaveAttribute("data-upstream", "true");
    expect(screen.getByTestId("commit-graph-aaaaaaa")).not.toHaveAttribute("data-upstream");
    expect(screen.getByTestId("commit-graph-ccccccc")).not.toHaveAttribute("data-upstream");
    expect(screen.getByTestId("commit-upstream-label")).toBeInTheDocument();

    // A tag that merely shares the label never claims the tip.
    expect(screen.getByTestId("commit-ccccccc")).not.toHaveTextContent("upstream tip");
    expect(screen.getByTestId("commit-aaaaaaa")).not.toHaveTextContent("upstream tip");
    expect(screen.getByTestId("commit-bbbbbbb")).toHaveTextContent("upstream tip origin/main");
  });

  it("follows the resolved upstream sha when it moves", () => {
    const first = "d".repeat(40);
    seed({
      entries: [
        commit({ sha: first, shortSha: "ddddddd" }),
        commit({ sha: "e".repeat(40), shortSha: "eeeeeee" }),
      ],
      tracking: tracking({
        upstream: { state: "resolved", refname: "refs/remotes/origin/main", sha: first },
      }),
    });
    render(<HistorySection projectPath={PROJECT} />);
    expect(screen.getByTestId("commit-graph-ddddddd")).toHaveAttribute("data-upstream", "true");
    expect(screen.getByTestId("commit-graph-eeeeeee")).not.toHaveAttribute("data-upstream");
  });

  it("shows the exact tracking pair under the header", () => {
    render(<HistorySection projectPath={PROJECT} />);
    expect(screen.getByTestId("history-tracking")).toHaveTextContent("main → origin/main");
  });

  it("keeps a long configured upstream on one line and readable in full", async () => {
    const user = userEvent.setup();
    const sha = "e".repeat(40);
    const upstreamLeaf = `feature/${"very-long-upstream-".repeat(5)}tip`;
    const upstreamRefname = `refs/remotes/origin/${upstreamLeaf}`;
    seed({
      entries: [
        commit({
          sha,
          shortSha: "eeeeeee",
          head: true,
          refs: [ref("local", "main"), ref("remote", `origin/${upstreamLeaf}`), ref("tag", "v1.0")],
        }),
        commit({ sha: "f".repeat(40), shortSha: "fffffff" }),
      ],
      tracking: tracking({
        headSha: sha,
        upstream: { state: "resolved", refname: upstreamRefname, sha },
      }),
    });
    render(<HistorySection projectPath={PROJECT} />);

    // The row badge is bounded and its text truncates, so the arrow and the
    // whole upstream name cannot wrap into a second line inside the 24 px row.
    const row = screen.getByTestId("commit-eeeeeee");
    const badge = screen.getByTestId("commit-upstream-label");
    const text = screen.getByTestId("commit-upstream-text");
    expect(text).toHaveTextContent(`↑ origin/${upstreamLeaf}`);
    expect(badge).toHaveClass("min-w-0", "max-w-[50%]", "overflow-hidden");
    expect(badge.querySelector("svg")).toHaveClass("shrink-0");
    expect(text).toHaveClass("min-w-0", "truncate");
    expect(screen.getByTestId("commit-head-label")).toHaveTextContent("HEAD");
    expect(screen.getByTestId("commit-head-label")).toHaveClass("whitespace-nowrap");
    expect(within(row).getAllByTestId(/^commit-ref-/).length).toBeGreaterThan(0);

    // The tracking summary is one bounded line; the full pair is its title.
    const summary = screen.getByTestId("history-tracking");
    expect(summary).toHaveClass("min-w-0", "truncate");
    expect(summary).toHaveTextContent(`main → origin/${upstreamLeaf}`);
    expect(summary).toHaveAttribute("title", `main → origin/${upstreamLeaf}`);

    // The card keeps the whole upstream even though the row ellipsised it.
    await user.hover(row);
    const card = await screen.findByTestId("commit-hover-eeeeeee");
    expect(card).toBeInTheDocument();
    expect(screen.getByTestId("commit-hover-upstream-eeeeeee")).toHaveTextContent(
      `Upstream: origin/${upstreamLeaf}`,
    );
  });

  it("states a gone upstream without inventing a target", () => {
    seed({
      tracking: tracking({ upstream: { state: "gone", refname: "refs/remotes/origin/main" } }),
    });
    render(<HistorySection projectPath={PROJECT} />);
    expect(screen.getByTestId("history-tracking")).toHaveTextContent("origin/main (gone)");
  });

  it("folds the local branch and its origin into one cloud chip", () => {
    seed({
      entries: [
        commit({
          refs: [ref("local", "main"), ref("remote", "origin/main"), ref("tag", "v1.0")],
          head: true,
        }),
      ],
    });
    render(<HistorySection projectPath={PROJECT} />);
    const row = screen.getByTestId("commit-aaaaaaa");

    const branch = screen.getByTestId("commit-ref-main");
    expect(branch).toHaveTextContent("main");
    expect(branch).toHaveClass("text-accent");
    expect(screen.getByTestId("commit-ref-cloud-main")).toHaveClass("text-info");
    expect(within(row).queryByText("origin/main")).not.toBeInTheDocument();
    expect(screen.getByTestId("commit-ref-v1.0")).toHaveClass("text-ink-muted");
  });

  it("keeps the full typed refs and parents in the hover card", async () => {
    const user = userEvent.setup();
    const sha = "b".repeat(40);
    seed({
      entries: [
        commit({
          sha,
          shortSha: "bbbbbbb",
          body: "Body line one",
          parents: ["c".repeat(40), "d".repeat(40)],
          refs: [ref("local", "main"), ref("remote", "origin/main"), ref("tag", "v1.0")],
        }),
      ],
    });
    render(<HistorySection projectPath={PROJECT} />);

    await user.hover(screen.getByTestId("commit-bbbbbbb"));
    const card = await screen.findByTestId("commit-hover-bbbbbbb");
    expect(card).toHaveTextContent("Body line one");
    expect(screen.getByTestId("commit-hover-ref-main")).toHaveClass("text-accent");
    expect(screen.getByTestId("commit-hover-ref-origin/main")).toHaveClass("text-info");
    expect(screen.getByTestId("commit-hover-ref-v1.0")).toHaveClass("text-ink-muted");
    expect(screen.getByTestId("commit-parents-bbbbbbb")).toHaveTextContent("ccccccc, ddddddd");
  });

  it("opens the commit diff with the full sha", async () => {
    const user = userEvent.setup();
    render(<HistorySection projectPath={PROJECT} />);
    await user.click(screen.getByTestId("commit-aaaaaaa"));
    expect(handles.gitCalls.find((call) => call.kind === "diff")?.payload).toEqual({
      commit: "a".repeat(40),
    });
  });
});

describe("history states", () => {
  it("shows an explicit verification failure, never a false empty list", () => {
    const snap = snapshot();
    seed({
      snapshot: { ...snap, repo: snap.repo ? { ...snap.repo, historyRefsKey: null } : snap.repo },
      entries: [],
      key: null,
    });
    render(<HistorySection projectPath={PROJECT} />);
    expect(screen.getByTestId("history-unknown")).toHaveTextContent(
      "Could not verify history refs",
    );
    expect(screen.queryByText("No commits to show.")).not.toBeInTheDocument();
    expect(screen.queryByText("No commits yet.")).not.toBeInTheDocument();
  });

  it("shows the restart notice the store sets after losing older pages", () => {
    seed({ restarted: true });
    render(<HistorySection projectPath={PROJECT} />);
    expect(screen.getByTestId("history-restarted")).toHaveTextContent(
      "History restarted after refs changed",
    );
  });

  it("keeps prior rows and marks them stale after a failed read", () => {
    seed({ stale: true, error: "Could not read the commit history." });
    render(<HistorySection projectPath={PROJECT} />);
    expect(screen.getByTestId("history-stale")).toBeInTheDocument();
    expect(screen.getByTestId("commit-aaaaaaa")).toBeInTheDocument();
  });

  it("says No commits yet only for a successful empty graph", async () => {
    seed({
      snapshot: {
        ...snapshot(),
        repo: snapshot().repo ? { ...snapshot().repo!, empty: true } : undefined,
      },
      entries: [],
      result: pageResult({ entries: [] }),
    });
    render(<HistorySection projectPath={PROJECT} />);
    expect(await screen.findByTestId("history-empty")).toHaveTextContent("No commits yet.");
  });
});

describe("paging", () => {
  it("loads page one for a key it has not attempted yet", async () => {
    seed({ key: "stale-key" });
    render(<HistorySection projectPath={PROJECT} />);
    await vi.waitFor(() => {
      expect(handles.gitCalls.find((call) => call.kind === "log")?.payload).toEqual({
        limit: HISTORY_PAGE_SIZE,
      });
    });
  });

  it("appends with the revision and anchor, not a bare offset", async () => {
    const user = userEvent.setup();
    seed({ entries: [commit()], hasMore: true });
    render(<HistorySection projectPath={PROJECT} />);

    handles.bridge.git.log = async (projectPath, request) => {
      handles.gitCalls.push({ kind: "log", projectPath, payload: request });
      return pageResult({
        entries: [commit({ sha: "f".repeat(40), shortSha: "fffffff" })],
        hasMore: false,
      });
    };
    await user.click(screen.getByRole("button", { name: `Load ${HISTORY_PAGE_SIZE} more` }));

    expect(handles.gitCalls.at(-1)?.payload).toEqual({
      limit: HISTORY_PAGE_SIZE,
      skip: 1,
      revision: REVISION,
      anchor: "a".repeat(40),
    });
    expect(screen.getByTestId("commit-fffffff")).toBeInTheDocument();
    expect(screen.getByTestId("commit-aaaaaaa")).toBeInTheDocument();
  });

  it("restarts at page one when the reader reports a moved ref", async () => {
    seed({
      entries: [commit(), commit({ sha: "e".repeat(40), shortSha: "eeeeeee" })],
      hasMore: true,
    });
    let call = 0;
    handles.bridge.git.log = async (projectPath, request) => {
      handles.gitCalls.push({ kind: "log", projectPath, payload: request });
      call += 1;
      if (call === 1) return { kind: "changed" };
      return pageResult();
    };

    await useAppStore.getState().loadGitLog(PROJECT, { more: true });

    const page = useAppStore.getState().gitLog[PROJECT];
    expect(page?.entries).toHaveLength(1);
    expect(page?.restarted).toBe(false);
    expect(handles.gitCalls.at(-1)?.payload).toEqual({ limit: HISTORY_PAGE_SIZE });
  });

  it("reports a restart when an automatic reset discarded older pages", async () => {
    const many = Array.from({ length: HISTORY_PAGE_SIZE + 5 }, (_, index) =>
      commit({
        sha: index.toString(16).padStart(40, "0"),
        shortSha: index.toString(16).padStart(7, "0"),
      }),
    );
    seed({ entries: many, hasMore: true, key: "old-key" });
    handles.bridge.git.log = async () => pageResult({ entries: [commit()] });

    await useAppStore.getState().loadGitLog(PROJECT, { key: REFS_KEY, auto: true });

    const page = useAppStore.getState().gitLog[PROJECT];
    expect(page?.restarted).toBe(true);
    expect(page?.entries).toHaveLength(1);
  });
});
