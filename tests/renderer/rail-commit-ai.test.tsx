import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CommitBox } from "../../src/renderer/src/rail/CommitBox";
import { useAppStore } from "../../src/renderer/src/state/app-store";
import {
  resolveCommitDraftOwner,
  type CommitDraftOwner,
} from "../../src/renderer/src/state/commit-draft";
import {
  emptyGitSnapshot,
  type GitCommitContext,
  type GitFileEntry,
  type GitSnapshot,
} from "../../src/shared/git";
import { DEFAULT_PREFS } from "../../src/shared/prefs";
import type { TabRecord } from "../../src/shared/session-ipc";
import type { ModelChoice, TextGenerationModelCatalog } from "../../src/shared/text-generation";
import { installBridge, type BridgeHandles, type BridgeOptions } from "./fixtures";

/**
 * The commit box's AI control (2026-11-25 plan step 18).
 *
 * The sparkle is not a second `/commit`: it reads the **staged** diff, asks the
 * control host for a message, and puts the result in the composer. So the cases
 * that matter are the guardrails — nothing staged warns and never stages, a
 * draft is not replaced without a confirmation, a running generation is
 * cancellable, a host refusal leaves the draft alone — plus the model menu that
 * writes `prefs.commitMessage.model` and closes.
 */

const PROJECT = "/work/app";
const TAB_A = "tab-a";
const TAB_B = "tab-b";

const MODEL: ModelChoice = { provider: "openai", id: "gpt-5", name: "GPT-5" };
const OTHER_MODEL: ModelChoice = {
  provider: "anthropic",
  id: "claude-sonnet-4",
  name: "Claude Sonnet 4",
};

function file(path: string, overrides: Partial<GitFileEntry> = {}): GitFileEntry {
  return {
    path,
    origPath: null,
    status: "modified",
    staged: false,
    unstaged: true,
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
      head: "abc1234",
      detached: false,
      empty: false,
      upstream: null,
      ahead: 0,
      behind: 0,
      remotes: [],
      identity: { name: "Ada", email: "ada@example.com", source: "global" },
      operation: null,
    },
    ...overrides,
  };
}

const STAGED = snapshot({
  staged: [file("src/a.ts", { staged: true, unstaged: false })],
});

/** Changes present, index empty: the case the sparkle must refuse. */
const UNSTAGED = snapshot({ changed: [file("src/a.ts")] });

/** The same staged repo with an operation in progress: every write is refused. */
const OPERATING = snapshot({
  staged: [file("src/a.ts", { staged: true, unstaged: false })],
  repo: { ...STAGED.repo!, operation: "rebase" },
});

const CONTEXT: GitCommitContext = {
  projectPath: PROJECT,
  branch: "main",
  stat: " src/a.ts | 2 ++\n 1 file changed, 2 insertions(+)",
  patch: "diff --git a/src/a.ts b/src/a.ts\n+const a = 1;",
  truncated: false,
  files: 1,
  insertions: 2,
  deletions: 0,
  recentSubjects: ["feat: seed"],
};

const CATALOGUE: TextGenerationModelCatalog = {
  models: [MODEL, OTHER_MODEL],
  defaultModel: MODEL,
  defaultAvailable: true,
};

/**
 * The notifications the box raised. `vi.hoisted` keeps the arrays alive before
 * the mocked `sonner` factory runs, the same shape as `rail-commit.test.tsx`.
 */
const { notices, successes, failures } = vi.hoisted(() => ({
  notices: [] as string[],
  successes: [] as string[],
  failures: [] as string[],
}));
vi.mock("sonner", () => ({
  toast: {
    warning: (message: string) => {
      notices.push(message);
      return 0;
    },
    success: (message: string) => {
      successes.push(message);
      return 0;
    },
    error: (message: string) => {
      failures.push(message);
      return 0;
    },
    message: () => 0,
  },
}));

/** A `text.generate` answer for the request the store just posted. */
function generationReply(text: string, model: ModelChoice = MODEL) {
  return (input: { method: string; params?: unknown }): unknown => {
    if (input.method !== "text.generate") return {};
    const params = input.params as { requestId: string };
    return { requestId: params.requestId, text, model };
  };
}

function seed(
  value: GitSnapshot,
  options: BridgeOptions = {},
  tabs: TabRecord[] = [],
): BridgeHandles {
  const handles = installBridge({ git: value, gitCommitContext: CONTEXT, ...options });
  useAppStore.setState({
    prefs: { ...DEFAULT_PREFS, drafts: {} },
    tabs,
    activeTabId: tabs[0]?.id ?? null,
    commitDrafts: {},
    commitDraftFallback: {},
    git: { [PROJECT]: value },
    gitErrors: {},
    commitModels: {},
    commitGeneration: {},
    commitGenerationFallback: {},
  });
  return handles;
}

function tab(id: string, cwd = PROJECT): TabRecord {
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

/** The commit-draft/generation owner a tab resolves to for this rail folder. */
function tabOwner(tabId: string): CommitDraftOwner {
  return resolveCommitDraftOwner({ folder: PROJECT, activeTabId: tabId });
}

/**
 * `text.generate` answers that stay pending until the test settles them by the
 * request id the store posted. Each helper instance is one call sequence, so an
 * older reply can be resolved after a newer request has started.
 */
function deferredGenerations() {
  const pending: Array<{ requestId: string; resolve: (value: unknown) => void }> = [];
  return {
    pending,
    hostRequest: (input: { method: string; params?: unknown }): unknown => {
      if (input.method !== "text.generate") return {};
      const requestId = (input.params as { requestId: string }).requestId;
      return new Promise((resolve) => {
        pending.push({ requestId, resolve });
      });
    },
    resolve: (requestId: string, text: string): void => {
      pending
        .find((entry) => entry.requestId === requestId)
        ?.resolve({ requestId, text, model: MODEL });
    },
    lastRequestId: (): string => pending.at(-1)?.requestId ?? "",
  };
}

function messageBox(): HTMLTextAreaElement {
  return screen.getByLabelText("Commit message");
}

function generateRequests(handles: BridgeHandles) {
  return handles.hostRequests.filter((call) => call.method === "text.generate");
}

beforeEach(() => {
  notices.length = 0;
  successes.length = 0;
  failures.length = 0;
  seed(STAGED);
});

describe("the control", () => {
  it("puts the sparkle and the model chevron in the textarea's corner", () => {
    render(<CommitBox projectPath={PROJECT} />);

    const sparkle = screen.getByTestId("commit-generate");
    expect(sparkle).toHaveAttribute("aria-label", "Generate commit message");
    // The title names the two facts that matter: staged-only, and the model.
    expect(sparkle).toHaveAttribute("title", "Generate from staged changes (Default mode model)");

    const chevron = screen.getByTestId("commit-model");
    expect(chevron).toHaveAttribute("aria-label", "Commit message model");
    expect(chevron).toHaveAttribute("aria-expanded", "false");
    expect(chevron).toHaveAttribute("aria-controls", "commit-model-menu");

    // Text never runs under the control.
    expect(messageBox()).toHaveClass("pr-12");
  });

  it("names the saved model in the sparkle's title", () => {
    seed(STAGED);
    useAppStore.setState({
      prefs: {
        ...DEFAULT_PREFS,
        drafts: {},
        commitMessage: { model: { provider: "anthropic", id: "claude-sonnet-4" } },
      },
    });
    render(<CommitBox projectPath={PROJECT} />);

    expect(screen.getByTestId("commit-generate")).toHaveAttribute(
      "title",
      "Generate from staged changes (anthropic/claude-sonnet-4)",
    );
  });

  it("still commits with Ctrl+Enter and leaves generation to the button", async () => {
    const handles = seed(STAGED);
    render(<CommitBox projectPath={PROJECT} />);

    await userEvent.type(messageBox(), "feat: manual");
    fireEvent.keyDown(messageBox(), { key: "Enter", ctrlKey: true });

    await waitFor(() =>
      expect(handles.gitCalls.find((call) => call.kind === "action")?.payload).toEqual({
        kind: "commit",
        message: "feat: manual",
        amend: false,
      }),
    );
    expect(generateRequests(handles)).toHaveLength(0);
  });
});

describe("generating", () => {
  it("warns and never stages when nothing is staged", async () => {
    const handles = seed(UNSTAGED, { hostRequest: generationReply("feat: never") });
    render(<CommitBox projectPath={PROJECT} />);

    await userEvent.click(screen.getByTestId("commit-generate"));

    expect(notices.at(-1)).toBe("Stage the changes you want to commit first.");
    // `git add` is the one thing the generator must never do.
    expect(handles.gitCalls.some((call) => call.kind === "action")).toBe(false);
    expect(generateRequests(handles)).toHaveLength(0);
    expect(messageBox()).toHaveValue("");
  });

  it("fills an empty draft from the staged prompt", async () => {
    const handles = seed(STAGED, { hostRequest: generationReply("feat: generated subject") });
    render(<CommitBox projectPath={PROJECT} />);

    await userEvent.click(screen.getByTestId("commit-generate"));

    await waitFor(() => expect(messageBox()).toHaveValue("feat: generated subject"));

    const call = generateRequests(handles)[0];
    const params = call?.params as { cwd: string; model: unknown; prompt: string };
    expect(params.cwd).toBe(PROJECT);
    // Default: no saved pick, so the host resolves the settings default.
    expect(params.model).toBeNull();
    expect(params.prompt).toContain("Branch: main");
    expect(params.prompt).toContain("diff --git a/src/a.ts b/src/a.ts");
    expect(successes.at(-1)).toBe("Message generated with openai/gpt-5");
    // The message lands in the composer; the generator never commits or stages.
    expect(handles.gitCalls.some((call) => call.kind === "action")).toBe(false);
  });

  it("asks before replacing a draft and sends nothing when cancelled", async () => {
    const handles = seed(STAGED, { hostRequest: generationReply("feat: replaced") });
    render(<CommitBox projectPath={PROJECT} />);

    await userEvent.type(messageBox(), "my own draft");
    await userEvent.click(screen.getByTestId("commit-generate"));

    const dialog = await screen.findByTestId("confirm-dialog");
    expect(dialog).toHaveTextContent("Replace the current commit message?");
    expect(screen.getByRole("button", { name: "Replace draft" })).toBeInTheDocument();
    // Nothing has been requested yet, and the draft is untouched.
    expect(generateRequests(handles)).toHaveLength(0);
    expect(messageBox()).toHaveValue("my own draft");

    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByTestId("confirm-dialog")).not.toBeInTheDocument());
    expect(messageBox()).toHaveValue("my own draft");
    expect(generateRequests(handles)).toHaveLength(0);
  });

  it("generates once the replacement is confirmed", async () => {
    const handles = seed(STAGED, { hostRequest: generationReply("feat: replaced") });
    render(<CommitBox projectPath={PROJECT} />);

    await userEvent.type(messageBox(), "my own draft");
    await userEvent.click(screen.getByTestId("commit-generate"));
    await userEvent.click(await screen.findByRole("button", { name: "Replace draft" }));

    await waitFor(() => expect(messageBox()).toHaveValue("feat: replaced"));
    expect(generateRequests(handles)).toHaveLength(1);
  });

  it("becomes a cancel button while running and posts text.cancel", async () => {
    let resolveGenerate!: (value: unknown) => void;
    const handles = seed(STAGED, {
      hostRequest: (input) =>
        input.method === "text.generate"
          ? new Promise((resolve) => {
              resolveGenerate = resolve;
            })
          : {},
    });
    render(<CommitBox projectPath={PROJECT} />);

    await userEvent.click(screen.getByTestId("commit-generate"));

    await waitFor(() =>
      expect(screen.getByTestId("commit-generate")).toHaveAttribute(
        "aria-label",
        "Cancel commit message generation",
      ),
    );
    expect(screen.getByTestId("commit-generate-spinner")).toHaveClass("animate-spin");

    const requestId = (generateRequests(handles)[0]?.params as { requestId: string }).requestId;
    await userEvent.click(screen.getByTestId("commit-generate"));

    await waitFor(() =>
      expect(
        handles.hostRequests.some(
          (call) =>
            call.method === "text.cancel" &&
            (call.params as { requestId: string }).requestId === requestId,
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(screen.getByTestId("commit-generate")).toHaveAttribute(
        "aria-label",
        "Generate commit message",
      ),
    );

    // Settle the aborted request: a canceled run is a silent drop, not text.
    resolveGenerate({ requestId, text: "feat: late", model: MODEL });
    await waitFor(() =>
      expect(screen.getByTestId("commit-generate")).toHaveAttribute(
        "aria-label",
        "Generate commit message",
      ),
    );
    // Reversed from the pre-step-6 expectation: cancelled text must never land.
    expect(messageBox()).toHaveValue("");
    expect(successes).toHaveLength(0);
    expect(failures).toHaveLength(0);
  });

  it("refuses to generate while a commit is in flight", async () => {
    seed(STAGED, {
      // A commit that never settles keeps `busy` true for the assertion.
      gitAction: () => new Promise(() => undefined),
    });
    render(<CommitBox projectPath={PROJECT} />);

    await userEvent.type(messageBox(), "feat: mine");
    await userEvent.click(screen.getByRole("button", { name: "Commit" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Commit" })).toBeDisabled());
    // One writer at a time: the box belongs to the commit it is running.
    expect(screen.getByTestId("commit-generate")).toBeDisabled();
  });

  it("surfaces a host refusal as a toast and leaves the draft intact", async () => {
    const handles = seed(STAGED, {
      hostRequest: (input) => {
        if (input.method === "text.generate") throw new Error("provider exploded");
        return {};
      },
    });
    render(<CommitBox projectPath={PROJECT} />);

    await userEvent.type(messageBox(), "my own draft");
    await userEvent.click(screen.getByTestId("commit-generate"));
    await userEvent.click(await screen.findByRole("button", { name: "Replace draft" }));

    await waitFor(() => expect(failures.at(-1)).toBe("provider exploded"));
    expect(messageBox()).toHaveValue("my own draft");
    expect(generateRequests(handles)).toHaveLength(1);
    expect(successes).toHaveLength(0);
  });
});

describe("generation ownership", () => {
  it("reserves the request before the staged-context read, so Cancel needs no host abort", async () => {
    let resolveContext!: (value: GitCommitContext) => void;
    const contextRead = new Promise<GitCommitContext>((resolve) => {
      resolveContext = resolve;
    });
    const handles = seed(STAGED, { hostRequest: generationReply("feat: never") }, [tab(TAB_A)]);
    handles.bridge.git.commitContext = vi.fn(() => contextRead);
    render(<CommitBox projectPath={PROJECT} owner={tabOwner(TAB_A)} />);

    await userEvent.click(screen.getByTestId("commit-generate"));

    // The run is reserved while the context read is deferred: the control is
    // already Cancel, and nothing has been dispatched to the host.
    await waitFor(() =>
      expect(screen.getByTestId("commit-generate")).toHaveAttribute(
        "aria-label",
        "Cancel commit message generation",
      ),
    );
    expect(generateRequests(handles)).toHaveLength(0);

    await userEvent.click(screen.getByTestId("commit-generate"));
    await waitFor(() =>
      expect(handles.hostRequests.some((call) => call.method === "text.cancel")).toBe(false),
    );

    // The late context reply must not dispatch a generation for a cancelled run.
    await act(async () => resolveContext(CONTEXT));
    expect(generateRequests(handles)).toHaveLength(0);
    expect(messageBox()).toHaveValue("");
    expect(successes).toHaveLength(0);
    expect(failures).toHaveLength(0);
  });

  it("writes nothing and toasts nothing when the box unmounts before the reply", async () => {
    const generation = deferredGenerations();
    seed(STAGED, { hostRequest: generation.hostRequest }, [tab(TAB_A)]);
    const owner = tabOwner(TAB_A);
    const view = render(<CommitBox projectPath={PROJECT} owner={owner} />);

    await userEvent.click(screen.getByTestId("commit-generate"));
    await waitFor(() => expect(generation.pending).toHaveLength(1));
    const requestId = generation.lastRequestId();

    view.unmount();
    await act(async () => generation.resolve(requestId, "feat: late"));

    expect(useAppStore.getState().commitDraftFor(owner).text).toBe("");
    expect(successes).toHaveLength(0);
    expect(failures).toHaveLength(0);
  });

  it("never applies a late result to the tab the box was remounted for", async () => {
    const generation = deferredGenerations();
    seed(STAGED, { hostRequest: generation.hostRequest }, [tab(TAB_A), tab(TAB_B)]);
    const ownerA = tabOwner(TAB_A);
    const ownerB = tabOwner(TAB_B);
    const view = render(<CommitBox key="a" projectPath={PROJECT} owner={ownerA} />);

    await userEvent.click(screen.getByTestId("commit-generate"));
    await waitFor(() => expect(generation.pending).toHaveLength(1));
    const requestId = generation.lastRequestId();

    // The owner switch remounts the box: the old instance must not apply its
    // reply in the background, and B must never receive A's text.
    view.rerender(<CommitBox key="b" projectPath={PROJECT} owner={ownerB} />);
    await act(async () => generation.resolve(requestId, "feat: A only"));

    expect(useAppStore.getState().commitDraftFor(ownerA).text).toBe("");
    expect(useAppStore.getState().commitDraftFor(ownerB).text).toBe("");
    expect(messageBox()).toHaveValue("");
    expect(successes).toHaveLength(0);
  });

  it("drops a generated message when the draft moved on while it ran", async () => {
    const generation = deferredGenerations();
    seed(STAGED, { hostRequest: generation.hostRequest }, [tab(TAB_A)]);
    render(<CommitBox projectPath={PROJECT} owner={tabOwner(TAB_A)} />);

    await userEvent.type(messageBox(), "my draft");
    await userEvent.click(screen.getByTestId("commit-generate"));
    await userEvent.click(await screen.findByRole("button", { name: "Replace draft" }));
    await waitFor(() => expect(generation.pending).toHaveLength(1));
    const requestId = generation.lastRequestId();

    // Typing during the run moves the revision past the captured base (an ABA
    // edit of the original text is the same case).
    fireEvent.change(messageBox(), { target: { value: "my draft plus more" } });

    await act(async () => generation.resolve(requestId, "feat: generated"));

    expect(messageBox()).toHaveValue("my draft plus more");
    expect(successes).toHaveLength(0);
    expect(failures).toHaveLength(0);
  });

  it("keeps a newer run when the cancelled one settles late", async () => {
    const generation = deferredGenerations();
    seed(STAGED, { hostRequest: generation.hostRequest }, [tab(TAB_A)]);
    render(<CommitBox projectPath={PROJECT} owner={tabOwner(TAB_A)} />);

    await userEvent.click(screen.getByTestId("commit-generate"));
    await waitFor(() => expect(generation.pending).toHaveLength(1));
    const first = generation.lastRequestId();

    await userEvent.click(screen.getByTestId("commit-generate"));
    await waitFor(() =>
      expect(screen.getByTestId("commit-generate")).toHaveAttribute(
        "aria-label",
        "Generate commit message",
      ),
    );

    // A second run may start as soon as the first is invalidated.
    await userEvent.click(screen.getByTestId("commit-generate"));
    await waitFor(() => expect(generation.pending).toHaveLength(2));
    const second = generation.lastRequestId();
    expect(second).not.toBe(first);

    await act(async () => generation.resolve(first, "feat: old"));
    expect(messageBox()).toHaveValue("");
    expect(successes).toHaveLength(0);

    await act(async () => generation.resolve(second, "feat: new"));
    await waitFor(() => expect(messageBox()).toHaveValue("feat: new"));
    expect(successes).toEqual(["Message generated with openai/gpt-5"]);
  });

  it("keys two same-repo tabs to their own runs and drafts", async () => {
    const generation = deferredGenerations();
    seed(STAGED, { hostRequest: generation.hostRequest }, [tab(TAB_A), tab(TAB_B)]);
    const ownerA = tabOwner(TAB_A);
    const ownerB = tabOwner(TAB_B);
    const view = render(<CommitBox key="a" projectPath={PROJECT} owner={ownerA} />);

    await userEvent.click(screen.getByTestId("commit-generate"));
    await waitFor(() => expect(generation.pending).toHaveLength(1));
    const idA = generation.lastRequestId();

    view.rerender(<CommitBox key="b" projectPath={PROJECT} owner={ownerB} />);
    // B has its own state: A's run does not make B's control a Cancel button.
    expect(screen.getByTestId("commit-generate")).toHaveAttribute(
      "aria-label",
      "Generate commit message",
    );

    await userEvent.click(screen.getByTestId("commit-generate"));
    await waitFor(() => expect(generation.pending).toHaveLength(2));
    const idB = generation.lastRequestId();
    expect(idB).not.toBe(idA);

    // A's reply lands on an unmounted box: it must leave both drafts empty.
    await act(async () => generation.resolve(idA, "feat: A"));
    expect(useAppStore.getState().commitDraftFor(ownerA).text).toBe("");
    expect(useAppStore.getState().commitDraftFor(ownerB).text).toBe("");
    expect(successes).toHaveLength(0);

    await act(async () => generation.resolve(idB, "feat: B"));
    await waitFor(() => expect(messageBox()).toHaveValue("feat: B"));
    expect(useAppStore.getState().commitDraftFor(ownerB).text).toBe("feat: B");
    expect(useAppStore.getState().commitDraftFor(ownerA).text).toBe("");
  });

  it("drops a closed tab's run and never writes into a reused id", async () => {
    const generation = deferredGenerations();
    seed(STAGED, { hostRequest: generation.hostRequest }, [tab(TAB_A)]);
    const owner = tabOwner(TAB_A);
    const view = render(<CommitBox projectPath={PROJECT} owner={owner} />);

    await userEvent.click(screen.getByTestId("commit-generate"));
    await waitFor(() => expect(generation.pending).toHaveLength(1));
    const requestId = generation.lastRequestId();

    act(() => useAppStore.getState().applyTabs({ tabs: [], activeTabId: null, revision: 4242 }));
    view.unmount();
    expect(useAppStore.getState().commitGeneration[TAB_A]).toBeUndefined();

    await act(async () => generation.resolve(requestId, "feat: closed"));

    // The id comes back as a new owner; the old attempt must not be inherited.
    act(() =>
      useAppStore.getState().applyTabs({
        tabs: [tab(TAB_A)],
        activeTabId: TAB_A,
        revision: 4243,
      }),
    );
    expect(useAppStore.getState().commitGeneration[TAB_A]).toBeUndefined();
    expect(useAppStore.getState().commitDraftFor(owner).text).toBe("");
    expect(successes).toHaveLength(0);
  });

  it("does not launch from an open replace confirmation when a Git operation starts", async () => {
    const handles = seed(STAGED, { hostRequest: generationReply("feat: never") });
    render(<CommitBox projectPath={PROJECT} />);

    await userEvent.type(messageBox(), "my own draft");
    await userEvent.click(screen.getByTestId("commit-generate"));
    const confirm = await screen.findByRole("button", { name: "Replace draft" });

    // The operation begins while the confirmation is open; confirming it must
    // revalidate the live Git guard instead of launching into a read-only rail.
    act(() => useAppStore.setState({ git: { [PROJECT]: OPERATING } }));
    await userEvent.click(confirm);

    expect(generateRequests(handles)).toHaveLength(0);
    expect(notices.at(-1)).toMatch(/in progress/i);
    expect(messageBox()).toHaveValue("my own draft");
    expect(successes).toHaveLength(0);
    expect(failures).toHaveLength(0);
  });

  it("stops a deferred generation when a Git operation starts before dispatch", async () => {
    let resolveContext!: (value: GitCommitContext) => void;
    const contextRead = new Promise<GitCommitContext>((resolve) => {
      resolveContext = resolve;
    });
    const handles = seed(STAGED, { hostRequest: generationReply("feat: never") }, [tab(TAB_A)]);
    handles.bridge.git.commitContext = vi.fn(() => contextRead);
    render(<CommitBox projectPath={PROJECT} owner={tabOwner(TAB_A)} />);

    await userEvent.click(screen.getByTestId("commit-generate"));
    // The reservation is live and cancellable while the read is deferred.
    await waitFor(() =>
      expect(screen.getByTestId("commit-generate")).toHaveAttribute(
        "aria-label",
        "Cancel commit message generation",
      ),
    );

    act(() => useAppStore.setState({ git: { [PROJECT]: OPERATING } }));
    await act(async () => resolveContext(CONTEXT));

    expect(generateRequests(handles)).toHaveLength(0);
    await waitFor(() =>
      expect(screen.getByTestId("commit-generate")).toHaveAttribute(
        "aria-label",
        "Generate commit message",
      ),
    );
    expect(notices.at(-1)).toMatch(/in progress/i);
    expect(messageBox()).toHaveValue("");
    expect(failures).toHaveLength(0);
  });
});

describe("the model menu", () => {
  async function openMenu(): Promise<HTMLElement> {
    await userEvent.click(screen.getByTestId("commit-model"));
    return screen.findByTestId("commit-model-menu");
  }

  it("lists the default and the catalogue, and saves the pick", async () => {
    const handles = seed(STAGED, {
      hostRequest: (input) => (input.method === "text.models" ? CATALOGUE : {}),
    });
    render(<CommitBox projectPath={PROJECT} />);
    const chevron = screen.getByTestId("commit-model");

    await openMenu();
    expect(chevron).toHaveAttribute("aria-expanded", "true");

    const defaultRow = await screen.findByTestId("commit-model-default");
    expect(defaultRow).toHaveTextContent("Default (openai/gpt-5)");
    // Default is the current choice when no ref is saved.
    expect(defaultRow).toHaveAttribute("aria-pressed", "true");

    const row = await screen.findByTestId("commit-model-anthropic/claude-sonnet-4");
    expect(row).toHaveAttribute("aria-pressed", "false");

    await userEvent.click(row);

    await waitFor(() =>
      expect(useAppStore.getState().prefs.commitMessage.model).toEqual({
        provider: "anthropic",
        id: "claude-sonnet-4",
      }),
    );
    expect(screen.queryByTestId("commit-model-menu")).not.toBeInTheDocument();
    // Persisted through the one writer (`prefs.set`), not a second copy.
    await waitFor(() =>
      expect(handles.prefs.commitMessage.model).toEqual({
        provider: "anthropic",
        id: "claude-sonnet-4",
      }),
    );
    // The request still names Default/the pick and never a hard-coded model.
    expect(generateRequests(handles)).toHaveLength(0);
  });

  it("restores Default from the Default row", async () => {
    const handles = seed(STAGED, {
      hostRequest: (input) => (input.method === "text.models" ? CATALOGUE : {}),
    });
    render(<CommitBox projectPath={PROJECT} />);

    await openMenu();
    await userEvent.click(await screen.findByTestId("commit-model-anthropic/claude-sonnet-4"));
    await waitFor(() => expect(useAppStore.getState().prefs.commitMessage.model).not.toBeNull());

    await openMenu();
    const defaultRow = await screen.findByTestId("commit-model-default");
    expect(defaultRow).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(defaultRow);

    await waitFor(() => expect(useAppStore.getState().prefs.commitMessage.model).toBeNull());
    await waitFor(() => expect(handles.prefs.commitMessage.model).toBeNull());
    expect(screen.queryByTestId("commit-model-menu")).not.toBeInTheDocument();
  });

  it("filters by name, provider or id", async () => {
    seed(STAGED, { hostRequest: (input) => (input.method === "text.models" ? CATALOGUE : {}) });
    render(<CommitBox projectPath={PROJECT} />);

    await openMenu();
    await screen.findByTestId("commit-model-openai/gpt-5");

    await userEvent.type(screen.getByLabelText("Filter models"), "claude");

    expect(screen.getByTestId("commit-model-anthropic/claude-sonnet-4")).toBeInTheDocument();
    expect(screen.queryByTestId("commit-model-openai/gpt-5")).not.toBeInTheDocument();
  });

  it("places one accessible refresh icon inside the model search box", async () => {
    seed(STAGED, { hostRequest: (input) => (input.method === "text.models" ? CATALOGUE : {}) });
    render(<CommitBox projectPath={PROJECT} />);

    await openMenu();
    await screen.findByTestId("commit-model-openai/gpt-5");

    const search = screen.getByTestId("commit-model-search");
    const input = screen.getByLabelText("Filter models");
    const refresh = screen.getByRole("button", { name: "Refresh models" });
    const list = screen.getByTestId("commit-model-list");

    expect(search.contains(input)).toBe(true);
    expect(search.contains(refresh)).toBe(true);
    expect(list.contains(refresh)).toBe(false);
    expect(refresh).toHaveAttribute("data-testid", "commit-model-refresh");
    expect(refresh).toHaveAttribute("title", "Refresh models");
    expect(refresh).toHaveClass("absolute", "right-1");
    expect(input).toHaveClass("pr-8");
    expect(refresh.textContent).toBe("");
    expect(screen.getAllByTestId("commit-model-refresh")).toHaveLength(1);
  });

  it("closes on Escape and returns focus to the chevron", async () => {
    seed(STAGED, { hostRequest: (input) => (input.method === "text.models" ? CATALOGUE : {}) });
    render(<CommitBox projectPath={PROJECT} />);
    const chevron = screen.getByTestId("commit-model");

    await openMenu();
    expect(screen.getByTestId("commit-model-menu")).toBeInTheDocument();

    await userEvent.keyboard("{Escape}");

    expect(screen.queryByTestId("commit-model-menu")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(chevron);
  });

  it("says the default is unavailable when the catalogue cannot resolve it", async () => {
    seed(STAGED, {
      hostRequest: (input) =>
        input.method === "text.models"
          ? {
              models: [OTHER_MODEL],
              defaultModel: { provider: "openai", id: "gpt-5", name: "gpt-5" },
              defaultAvailable: false,
            }
          : {},
    });
    render(<CommitBox projectPath={PROJECT} />);

    await openMenu();

    const defaultRow = await screen.findByTestId("commit-model-default");
    expect(defaultRow).toHaveTextContent("This model is unavailable");
  });

  it("names a saved model the catalogue no longer lists", async () => {
    seed(STAGED, {
      hostRequest: (input) =>
        input.method === "text.models"
          ? {
              models: [OTHER_MODEL],
              defaultModel: { provider: "openai", id: "gpt-5", name: "gpt-5" },
              defaultAvailable: false,
            }
          : {},
    });
    useAppStore.setState({
      prefs: {
        ...DEFAULT_PREFS,
        drafts: {},
        commitMessage: { model: { provider: "openai", id: "gpt-5" } },
      },
    });
    render(<CommitBox projectPath={PROJECT} />);

    await openMenu();

    // The list still renders, and one line names the missing pick.
    expect(await screen.findByTestId("commit-model-anthropic/claude-sonnet-4")).toBeInTheDocument();
    expect(screen.getByTestId("commit-model-saved-missing")).toHaveTextContent(
      "The saved model openai/gpt-5 is unavailable",
    );
  });

  it("shows loading, then the error line and the Default row when the host fails", async () => {
    seed(STAGED, {
      hostRequest: () => {
        throw new Error("host refused");
      },
    });
    render(<CommitBox projectPath={PROJECT} />);

    await userEvent.click(screen.getByTestId("commit-model"));

    expect(await screen.findByTestId("commit-model-error")).toHaveTextContent(
      "The model list could not be loaded.",
    );
    // The Default row is still there, disabled because nothing could resolve.
    const defaultRow = screen.getByTestId("commit-model-default");
    expect(defaultRow).toBeInTheDocument();
    expect(defaultRow).toBeDisabled();
  });

  const Z8: ModelChoice = { provider: "ai-z8", id: "qwen4", name: "Qwen4" };
  const Z8_SECOND: ModelChoice = { provider: "ai-z8", id: "hy4-flash", name: "Hy4 Flash" };

  it("groups rows under provider headers with labels, and never invents a group for a zero-row provider", async () => {
    seed(STAGED, {
      hostRequest: (input) =>
        input.method === "text.models"
          ? {
              models: [Z8, Z8_SECOND, MODEL],
              defaultModel: MODEL,
              defaultAvailable: true,
              providers: {
                "ai-z8": { label: "Z8 Gateway", configured: true },
                openai: { label: "OpenAI", configured: true },
                // Known to the runtime but no rows (unconfigured): no header.
                ghost: { label: "Ghost Provider", configured: false },
              },
            }
          : {},
    });
    render(<CommitBox projectPath={PROJECT} />);

    await openMenu();
    const z8Header = await screen.findByTestId("commit-model-group-ai-z8");
    expect(z8Header).toHaveTextContent("Z8 Gateway");
    expect(z8Header).toHaveTextContent("2");
    expect(screen.getByTestId("commit-model-group-openai")).toHaveTextContent("OpenAI");
    // The unconfigured zero-row provider contributes nothing — like terminal Pi.
    expect(screen.queryByTestId("commit-model-group-ghost")).not.toBeInTheDocument();
    expect(screen.queryByText("Ghost Provider")).not.toBeInTheDocument();
    // The rows themselves keep their stable test ids.
    expect(screen.getByTestId("commit-model-ai-z8/qwen4")).toBeInTheDocument();
  });

  it("keeps the server's order: a scoped foreign model renders above its provider's run", async () => {
    // Server order is scope-first: openai (scoped) before ai-z8 (bulk).
    seed(STAGED, {
      hostRequest: (input) =>
        input.method === "text.models"
          ? {
              models: [MODEL, Z8, OTHER_MODEL],
              defaultModel: null,
              defaultAvailable: false,
              scoped: [{ provider: "openai", id: "gpt-5" }],
              providers: {
                openai: { label: "OpenAI", configured: true },
                "ai-z8": { label: "Z8 Gateway", configured: true },
                anthropic: { label: "Anthropic", configured: true },
              },
            }
          : {},
    });
    render(<CommitBox projectPath={PROJECT} />);

    await openMenu();
    await screen.findByTestId("commit-model-openai/gpt-5");
    const list = screen.getByTestId("commit-model-list");
    const order = [...list.querySelectorAll("[data-testid^='commit-model-group-']")].map((node) =>
      node.getAttribute("data-testid"),
    );
    expect(order).toEqual([
      "commit-model-group-openai",
      "commit-model-group-ai-z8",
      "commit-model-group-anthropic",
    ]);
  });

  it("mutes unconfigured fallback rows and shows the sign-in hint once per group", async () => {
    seed(STAGED, {
      hostRequest: (input) =>
        input.method === "text.models"
          ? {
              models: [Z8, Z8_SECOND],
              defaultModel: null,
              defaultAvailable: false,
              providers: { "ai-z8": { label: "Z8 Gateway", configured: false } },
            }
          : {},
    });
    render(<CommitBox projectPath={PROJECT} />);

    await openMenu();
    const hint = await screen.findByTestId("commit-model-hint-ai-z8");
    expect(hint).toHaveTextContent("Connections");
    // Rows are present (offline fallback catalogue) but muted.
    const row = screen.getByTestId("commit-model-ai-z8/qwen4");
    expect(row.className).toContain("opacity-60");
    // One hint per group, not one per row.
    expect(screen.getAllByTestId("commit-model-hint-ai-z8")).toHaveLength(1);
  });

  it("filters by the provider label the header shows, not only the id", async () => {
    seed(STAGED, {
      hostRequest: (input) =>
        input.method === "text.models"
          ? {
              models: [MODEL, OTHER_MODEL],
              defaultModel: MODEL,
              defaultAvailable: true,
              providers: {
                openai: { label: "OpenAI", configured: true },
                anthropic: { label: "Claude World", configured: true },
              },
            }
          : {},
    });
    render(<CommitBox projectPath={PROJECT} />);

    await openMenu();
    await userEvent.type(screen.getByLabelText("Filter models"), "claude world");

    expect(screen.getByTestId("commit-model-anthropic/claude-sonnet-4")).toBeInTheDocument();
    expect(screen.queryByTestId("commit-model-openai/gpt-5")).not.toBeInTheDocument();
  });

  it("points at Connections when the catalogue is fully empty", async () => {
    seed(STAGED, {
      hostRequest: (input) =>
        input.method === "text.models"
          ? { models: [], defaultModel: null, defaultAvailable: false }
          : {},
    });
    render(<CommitBox projectPath={PROJECT} />);

    await openMenu();
    expect(await screen.findByTestId("commit-model-empty")).toHaveTextContent(
      "No models are available.",
    );
    expect(screen.getByTestId("commit-model-empty-hint")).toHaveTextContent("Connections");
  });

  it("refreshes on request: the store is asked with refresh and the result toasts", async () => {
    let modelsCalls = 0;
    const handles = seed(STAGED, {
      hostRequest: (input) => {
        if (input.method !== "text.models") return {};
        modelsCalls += 1;
        return modelsCalls === 1 ? CATALOGUE : { ...CATALOGUE, models: [MODEL, Z8] };
      },
    });
    render(<CommitBox projectPath={PROJECT} />);

    await openMenu();
    await screen.findByTestId("commit-model-openai/gpt-5");

    await userEvent.click(screen.getByTestId("commit-model-refresh"));

    await waitFor(() =>
      expect(handles.hostRequests.filter((call) => call.method === "text.models")).toHaveLength(2),
    );
    const refreshCall = handles.hostRequests.filter((call) => call.method === "text.models")[1];
    expect(refreshCall).toEqual({
      tabId: "control",
      method: "text.models",
      params: { cwd: PROJECT, refresh: true },
    });
    await waitFor(() => expect(successes).toContain("Model list refreshed"));
    expect(screen.getByTestId("commit-model-ai-z8/qwen4")).toBeInTheDocument();
  });

  it("a failed refresh keeps the open menu's rows and toasts the reason", async () => {
    let modelsCalls = 0;
    seed(STAGED, {
      hostRequest: (input) => {
        if (input.method !== "text.models") return {};
        modelsCalls += 1;
        if (modelsCalls === 2) throw new Error("offline");
        return CATALOGUE;
      },
    });
    render(<CommitBox projectPath={PROJECT} />);

    await openMenu();
    await screen.findByTestId("commit-model-openai/gpt-5");

    await userEvent.click(screen.getByTestId("commit-model-refresh"));

    await waitFor(() => expect(notices).toContain("The model list could not be loaded."));
    // The menu stays open with the cached rows: a failed refresh never empties it.
    expect(screen.getByTestId("commit-model-menu")).toBeInTheDocument();
    expect(screen.getByTestId("commit-model-openai/gpt-5")).toBeInTheDocument();
  });
});
