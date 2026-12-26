import { beforeEach, describe, expect, it, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import { useAppStore, MAX_GIT_SNAPSHOTS } from "../../src/renderer/src/state/app-store";
import {
  resolveCommitDraftOwner,
  type CommitDraftOwner,
} from "../../src/renderer/src/state/commit-draft";
import { DEFAULT_PREFS } from "../../src/shared/prefs";
import type { TabRecord } from "../../src/shared/session-ipc";
import type { ModelChoice, TextGenerationModelCatalog } from "../../src/shared/text-generation";
import {
  emptyGitSnapshot,
  type GitCommitContext,
  type GitRepoOperation,
  type GitSnapshot,
} from "../../src/shared/git";
import { installBridge, type BridgeHandles } from "./fixtures";

/**
 * The renderer's AI commit-message slice (2026-11-25 plan step 17, per-draft
 * generation in step 6).
 *
 * The host and the prompt are proven elsewhere; this suite pins the store's
 * bookkeeping: the catalogue is cached per folder, a generation carries the
 * staged context's prompt and the saved model, nothing staged never reaches the
 * host, a refusal lands in that owner's `commitGeneration.error`, and Cancel
 * invalidates the reservation immediately.
 *
 * The owner key is the commit-draft key: two tabs sharing a repo own separate
 * runs, a closed tab loses its run, and a reply that settles after a cancel or a
 * newer run is dropped instead of overwriting the live one.
 *
 * It runs with no component mounted — the commit box (step 18) is only a view.
 */

const PROJECT = "/work/app";
const OTHER = "/work/other";
const TAB_A = "tab-a";
const TAB_B = "tab-b";

const MODEL: ModelChoice = { provider: "openai", id: "gpt-5", name: "GPT-5" };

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

/** The owner a tab with this id resolves to for a rail destination. */
function tabOwner(tabId: string, destination = PROJECT): CommitDraftOwner {
  return resolveCommitDraftOwner({ folder: destination, activeTabId: tabId });
}

/** The genuine no-selection owner for a rail destination. */
function fallbackOwner(destination = PROJECT): CommitDraftOwner {
  return resolveCommitDraftOwner({ folder: destination, activeTabId: null });
}

function context(overrides: Partial<GitCommitContext> = {}): GitCommitContext {
  return {
    projectPath: PROJECT,
    branch: "main",
    stat: " src/a.ts | 2 ++\n 1 file changed, 2 insertions(+)",
    patch: "diff --git a/src/a.ts b/src/a.ts\n+const a = 1;",
    truncated: false,
    files: 1,
    insertions: 2,
    deletions: 0,
    recentSubjects: ["feat: seed"],
    ...overrides,
  };
}

function catalogue(
  overrides: Partial<TextGenerationModelCatalog> = {},
): TextGenerationModelCatalog {
  return { models: [MODEL], defaultModel: MODEL, defaultAvailable: true, ...overrides };
}

/** An available snapshot the generation gate accepts, or an in-progress one. */
function gitSnapshot(destination: string, operation: GitRepoOperation | null = null): GitSnapshot {
  return {
    ...emptyGitSnapshot(destination),
    available: true,
    repo: {
      root: destination,
      gitDir: `${destination}/.git`,
      branch: "main",
      head: "abc1234",
      detached: false,
      empty: false,
      upstream: null,
      ahead: 0,
      behind: 0,
      remotes: [],
      identity: { name: "Ada", email: "ada@example.com", source: "global" },
      operation,
    },
  };
}

function resetStore(tabs: TabRecord[] = [], destinations: string[] = [PROJECT, OTHER]): void {
  useAppStore.setState({
    prefs: { ...DEFAULT_PREFS, drafts: {} },
    tabs,
    activeTabId: tabs[0]?.id ?? null,
    commitModels: {},
    commitGeneration: {},
    commitGenerationFallback: {},
    // The start/dispatch gate reads the live snapshot, exactly like the box.
    git: Object.fromEntries(
      destinations.map((destination) => [destination, gitSnapshot(destination)]),
    ),
  });
}

/** Deferreds for `text.generate`, in dispatch order. */
function generationQueue(): Array<(value: unknown) => void> {
  const pending: Array<(value: unknown) => void> = [];
  queue = pending;
  return pending;
}
let queue: Array<(value: unknown) => void> = [];

function generationReply(text: string, model: ModelChoice = MODEL) {
  return (input: { method: string; params?: unknown }): unknown => {
    if (input.method !== "text.generate") return {};
    const params = input.params as { requestId: string };
    return { requestId: params.requestId, text, model };
  };
}

function generationState(owner: CommitDraftOwner) {
  return useAppStore.getState().commitGenerationFor(owner);
}

function generateRequests(handles: BridgeHandles) {
  return handles.hostRequests.filter((call) => call.method === "text.generate");
}

let handles: BridgeHandles;

beforeEach(() => {
  queue = [];
  resetStore();
  handles = installBridge({ gitCommitContext: context() });
});

describe("loadCommitModels", () => {
  it("asks the control host with the folder and caches per folder", async () => {
    handles = installBridge({
      hostRequest: (input) =>
        input.method === "text.models"
          ? { ...catalogue(), models: [{ provider: "openai", id: "gpt-5", name: "GPT-5" }] }
          : {},
    });

    const first = await useAppStore.getState().loadCommitModels(PROJECT);
    expect(first).toEqual({ ok: true, catalog: catalogue() });
    expect(useAppStore.getState().commitModels[PROJECT]).toEqual(catalogue());

    const models = handles.hostRequests.filter((call) => call.method === "text.models");
    expect(models).toEqual([
      { tabId: "control", method: "text.models", params: { cwd: PROJECT, refresh: false } },
    ]);

    // A second open is free: the folder already has a catalogue.
    const again = await useAppStore.getState().loadCommitModels(PROJECT);
    expect(again).toEqual({ ok: true, catalog: catalogue() });
    expect(handles.hostRequests.filter((call) => call.method === "text.models")).toHaveLength(1);

    // Another folder gets its own entry, leaving the first alone.
    await useAppStore.getState().loadCommitModels(OTHER);
    expect(useAppStore.getState().commitModels[OTHER]).toEqual(catalogue());
    expect(useAppStore.getState().commitModels[PROJECT]).toEqual(catalogue());
  });

  it("refresh bypasses the cache and replaces the cached entry on success", async () => {
    handles = installBridge({
      hostRequest: (input) =>
        input.method === "text.models"
          ? { ...catalogue(), models: [{ provider: "openai", id: "gpt-5", name: "GPT-5" }] }
          : {},
    });

    await useAppStore.getState().loadCommitModels(PROJECT);
    const refreshed = await useAppStore.getState().loadCommitModels(PROJECT, { refresh: true });

    expect(refreshed.ok).toBe(true);
    const models = handles.hostRequests.filter((call) => call.method === "text.models");
    expect(models).toHaveLength(2);
    expect(models[1]).toEqual({
      tabId: "control",
      method: "text.models",
      params: { cwd: PROJECT, refresh: true },
    });
  });

  it("a refresh failure keeps the cached catalogue and reports a typed error", async () => {
    let modelsCalls = 0;
    handles = installBridge({
      hostRequest: (input) => {
        if (input.method !== "text.models") return {};
        modelsCalls += 1;
        if (modelsCalls === 2) throw new Error("offline");
        return { ...catalogue(), models: [{ provider: "openai", id: "gpt-5", name: "GPT-5" }] };
      },
    });
    await useAppStore.getState().loadCommitModels(PROJECT);

    // The host now refuses the refresh: the cached entry survives untouched.
    const result = await useAppStore.getState().loadCommitModels(PROJECT, { refresh: true });

    expect(result).toEqual({ ok: false, error: "The model list could not be loaded." });
    expect(useAppStore.getState().commitModels[PROJECT]).toEqual(catalogue());
  });

  it("carries the provider annotations and scope through, dropping bad rows only", async () => {
    handles = installBridge({
      hostRequest: (input) =>
        input.method === "text.models"
          ? {
              models: [
                { provider: "ai-z8", id: "qwen4", name: "Qwen4" },
                { provider: "", id: "broken", name: "Broken row" },
              ],
              defaultModel: null,
              defaultAvailable: false,
              providers: { "ai-z8": { label: "ai-z8", configured: true, apiKey: "nope" } },
              scoped: [{ provider: "ai-z8", id: "qwen4" }],
            }
          : {},
    });

    const result = await useAppStore.getState().loadCommitModels(PROJECT);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The bad row dropped alone; the healthy row survived and the whitelist
    // copy in `normalizeTextGenerationCatalog` stripped the extra field.
    expect(result.catalog.models).toEqual([{ provider: "ai-z8", id: "qwen4", name: "Qwen4" }]);
    expect(result.catalog.providers).toEqual({ "ai-z8": { label: "ai-z8", configured: true } });
    expect(result.catalog.scoped).toEqual([{ provider: "ai-z8", id: "qwen4" }]);
  });

  it("reports the failure when the reply is not a catalogue", async () => {
    handles = installBridge({ hostRequest: () => ({ models: "nope" }) });

    const result = await useAppStore.getState().loadCommitModels(PROJECT);
    expect(result).toEqual({ ok: false, error: "The model list could not be loaded." });
    expect(useAppStore.getState().commitModels[PROJECT]).toBeUndefined();
    expect(useAppStore.getState().hint).toBeTruthy();
  });
});

describe("generateCommitMessage", () => {
  it("posts the staged prompt and returns the cleaned message and model", async () => {
    handles = installBridge({
      gitCommitContext: context(),
      hostRequest: () => ({ text: "```\nfeat: add a thing\n\nbody line\n```", model: MODEL }),
    });

    const result = await useAppStore.getState().generateCommitMessage(fallbackOwner());

    const call = generateRequests(handles)[0];
    expect(call).toBeDefined();
    expect(call?.tabId).toBe("control");
    const params = call?.params as {
      requestId: string;
      cwd: string;
      model: unknown;
      system: string;
      prompt: string;
    };
    expect(params.cwd).toBe(PROJECT);
    // Default: no saved pick, so the host resolves the settings default.
    expect(params.model).toBeNull();
    expect(params.requestId).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(params.system).toContain("commit messages");
    expect(params.prompt).toContain("Branch: main");
    expect(params.prompt).toContain("diff --git a/src/a.ts b/src/a.ts");
    expect(params.prompt).toContain("Recent commit subjects:");

    expect(result).toEqual({ ok: true, message: "feat: add a thing\n\nbody line", model: MODEL });
    expect(generationState(fallbackOwner())).toEqual({
      phase: "idle",
      requestId: null,
      dispatched: false,
      error: null,
    });
    // The fallback is its own bucket; no tab record was invented.
    expect(useAppStore.getState().commitGeneration).toEqual({});
  });

  it("forwards the saved model instead of Default", async () => {
    useAppStore.setState({
      prefs: {
        ...DEFAULT_PREFS,
        commitMessage: { model: { provider: "anthropic", id: "claude-sonnet-4" } },
      },
    });
    handles = installBridge({
      gitCommitContext: context(),
      hostRequest: () => ({ text: "fix: x", model: MODEL }),
    });

    await useAppStore.getState().generateCommitMessage(fallbackOwner());

    const call = generateRequests(handles)[0];
    expect((call?.params as { model: unknown }).model).toEqual({
      provider: "anthropic",
      id: "claude-sonnet-4",
    });
  });

  it("reserves the request id before the staged-context read and rejects a duplicate", async () => {
    let resolveContext!: (value: GitCommitContext) => void;
    const contextRead = new Promise<GitCommitContext>((resolve) => {
      resolveContext = resolve;
    });
    handles = installBridge({ hostRequest: generationReply("feat: deferred") });
    handles.bridge.git.commitContext = vi.fn(() => contextRead);
    resetStore([tab(TAB_A)]);
    const owner = tabOwner(TAB_A);

    const run = useAppStore.getState().generateCommitMessage(owner);

    // The reservation exists before the read resolves: the sparkle can already
    // show Cancel, and a second start cannot race the same owner.
    expect(generationState(owner)).toEqual({
      phase: "running",
      requestId: expect.any(String),
      dispatched: false,
      error: null,
    });
    expect(generateRequests(handles)).toHaveLength(0);

    const second = await useAppStore.getState().generateCommitMessage(owner);
    expect(second).toEqual({ ok: false, error: "already running" });
    expect(generateRequests(handles)).toHaveLength(0);

    resolveContext(context());
    expect(await run).toEqual({ ok: true, message: "feat: deferred", model: MODEL });
    expect(generateRequests(handles)).toHaveLength(1);
  });

  it("refuses when nothing is staged, returns to idle and never dispatches", async () => {
    handles = installBridge({ gitCommitContext: context({ files: 0, stat: "", patch: "" }) });

    const result = await useAppStore.getState().generateCommitMessage(fallbackOwner());

    expect(result).toEqual({
      ok: false,
      error: "Stage the changes you want to commit first.",
    });
    expect(generateRequests(handles)).toHaveLength(0);
    // A refusal is not a run: the reservation is settled back to idle.
    expect(generationState(fallbackOwner())).toEqual({
      phase: "idle",
      requestId: null,
      dispatched: false,
      error: null,
    });
  });

  it("records a host refusal on that owner's generation state", async () => {
    handles = installBridge({
      gitCommitContext: context(),
      hostRequest: () => {
        throw new Error("provider exploded");
      },
    });

    const result = await useAppStore.getState().generateCommitMessage(fallbackOwner());

    expect(result).toEqual({ ok: false, error: "provider exploded" });
    expect(generationState(fallbackOwner())).toEqual({
      phase: "idle",
      requestId: null,
      dispatched: false,
      error: "provider exploded",
    });
  });

  it("gives two tabs of the same repo independent runs and buckets", async () => {
    resetStore([tab(TAB_A), tab(TAB_B)]);
    generationQueue();
    handles = installBridge({
      gitCommitContext: context(),
      hostRequest: (input) =>
        input.method === "text.generate" ? new Promise((resolve) => queue.push(resolve)) : {},
    });

    const ownerA = tabOwner(TAB_A);
    const ownerB = tabOwner(TAB_B, OTHER);
    const runA = useAppStore.getState().generateCommitMessage(ownerA);
    const runB = useAppStore.getState().generateCommitMessage(ownerB);

    await waitFor(() => expect(generateRequests(handles)).toHaveLength(2));
    const idA = generationState(ownerA)?.requestId;
    const idB = generationState(ownerB)?.requestId;
    expect(idA).toBeTruthy();
    expect(idB).toBeTruthy();
    expect(idA).not.toBe(idB);
    expect(useAppStore.getState().commitGeneration[TAB_A]?.[PROJECT]?.phase).toBe("running");
    expect(useAppStore.getState().commitGeneration[TAB_B]?.[OTHER]?.phase).toBe("running");

    // Settle B first: it must not touch A.
    queue[1]?.({ text: "feat: B", model: MODEL });
    expect(await runB).toEqual({ ok: true, message: "feat: B", model: MODEL });
    expect(generationState(ownerB)?.phase).toBe("idle");
    expect(generationState(ownerA)?.phase).toBe("running");

    // Cancelling A leaves B's settled state alone.
    await useAppStore.getState().cancelCommitMessage(ownerA);
    expect(generationState(ownerA)?.phase).toBe("idle");
    expect(generationState(ownerB)).toEqual({
      phase: "idle",
      requestId: null,
      dispatched: false,
      error: null,
    });
    queue[0]?.({ requestId: idA, text: "feat: late A", model: MODEL });
    expect(await runA).toEqual({ ok: false, canceled: true });

    // The project fallback is a third owner, never merged with a tab.
    const fallbackRun = useAppStore.getState().generateCommitMessage(fallbackOwner());
    await waitFor(() => expect(generationState(fallbackOwner())?.phase).toBe("running"));
    expect(generationState(ownerA)?.phase).toBe("idle");
    queue[2]?.({ text: "feat: fallback", model: MODEL });
    expect(await fallbackRun).toEqual({
      ok: true,
      message: "feat: fallback",
      model: MODEL,
    });
  });

  it("keeps a newer run when an older cancelled reply settles late", async () => {
    resetStore([tab(TAB_A)]);
    generationQueue();
    handles = installBridge({
      gitCommitContext: context(),
      hostRequest: (input) =>
        input.method === "text.generate" ? new Promise((resolve) => queue.push(resolve)) : {},
    });
    const owner = tabOwner(TAB_A);

    const first = useAppStore.getState().generateCommitMessage(owner);
    await waitFor(() => expect(generateRequests(handles)).toHaveLength(1));
    const firstId = generationState(owner)?.requestId;

    // Cancel invalidates at once, so a second run may start while the first
    // reply is still on the wire.
    await useAppStore.getState().cancelCommitMessage(owner);
    expect(generationState(owner)?.phase).toBe("idle");

    const second = useAppStore.getState().generateCommitMessage(owner);
    await waitFor(() => expect(generateRequests(handles)).toHaveLength(2));
    const secondId = generationState(owner)?.requestId;
    expect(secondId).not.toBe(firstId);

    // The old reply cannot clear or overwrite the newer request.
    queue[0]?.({ requestId: firstId, text: "feat: old", model: MODEL });
    expect(await first).toEqual({ ok: false, canceled: true });
    expect(generationState(owner)?.requestId).toBe(secondId);
    expect(generationState(owner)?.phase).toBe("running");

    queue[1]?.({ text: "feat: new", model: MODEL });
    expect(await second).toEqual({ ok: true, message: "feat: new", model: MODEL });
    expect(generationState(owner)?.phase).toBe("idle");
  });

  it("drops a closed tab's run and never settles it into a reused id", async () => {
    resetStore([tab(TAB_A)]);
    generationQueue();
    handles = installBridge({
      gitCommitContext: context(),
      hostRequest: (input) =>
        input.method === "text.generate" ? new Promise((resolve) => queue.push(resolve)) : {},
    });
    const owner = tabOwner(TAB_A);
    const run = useAppStore.getState().generateCommitMessage(owner);
    await waitFor(() => expect(generationState(owner)?.phase).toBe("running"));

    useAppStore.getState().applyTabs({ tabs: [], activeTabId: null, revision: 9001 });
    expect(useAppStore.getState().commitGeneration[TAB_A]).toBeUndefined();

    queue[0]?.({ text: "feat: closed", model: MODEL });
    expect(await run).toEqual({ ok: false, canceled: true });
    expect(useAppStore.getState().commitGeneration[TAB_A]).toBeUndefined();

    // The id comes back with a new lifetime; the old attempt still cannot write.
    useAppStore.getState().applyTabs({
      tabs: [tab(TAB_A)],
      activeTabId: TAB_A,
      revision: 9002,
    });
    expect(useAppStore.getState().commitGeneration[TAB_A]).toBeUndefined();
  });

  it("never evicts a live run while trimming older settled destinations", async () => {
    const destinations = Array.from(
      { length: MAX_GIT_SNAPSHOTS + 2 },
      (_, index) => `/work/repo-${index}`,
    );
    const live = fallbackOwner(destinations[0] ?? PROJECT);
    // Every destination the loop touches needs an available snapshot, or the
    // Git gate refuses it before the cache-bound question is reached.
    resetStore([], destinations);
    generationQueue();
    handles = installBridge({
      gitCommitContext: context(),
      hostRequest: (input) =>
        input.method === "text.generate"
          ? new Promise((resolve) => {
              queue.push(resolve);
            })
          : {},
    });

    const running = useAppStore.getState().generateCommitMessage(live);
    await waitFor(() => expect(generationState(live)?.phase).toBe("running"));

    // Settle more destinations than the bound holds, one after another.
    for (const destination of destinations.slice(1)) {
      const run = useAppStore.getState().generateCommitMessage(fallbackOwner(destination));
      await waitFor(() =>
        expect(generationState(fallbackOwner(destination))?.phase).toBe("running"),
      );
      queue.at(-1)?.({ text: "feat: x", model: MODEL });
      await run;
    }

    expect(generationState(live)?.phase).toBe("running");
    expect(Object.keys(useAppStore.getState().commitGenerationFallback).length).toBeLessThanOrEqual(
      MAX_GIT_SNAPSHOTS,
    );

    await useAppStore.getState().cancelCommitMessage(live);
    queue[0]?.({ text: "feat: late", model: MODEL });
    await running;
  });

  it("refuses to start while a Git operation is active", async () => {
    resetStore([tab(TAB_A)]);
    useAppStore.setState({ git: { [PROJECT]: gitSnapshot(PROJECT, "merge") } });
    const owner = tabOwner(TAB_A);

    const result = await useAppStore.getState().generateCommitMessage(owner);

    expect(result).toEqual({ ok: false, blocked: true, error: expect.any(String) });
    // No reservation was written: the box's own guard normally prevents this,
    // and a direct caller must not leave a spinner behind either.
    expect(generationState(owner)).toBeUndefined();
    expect(generateRequests(handles)).toHaveLength(0);
  });

  it("refuses host dispatch when a Git operation starts during the context read", async () => {
    resetStore([tab(TAB_A)]);
    let resolveContext!: (value: GitCommitContext) => void;
    const contextRead = new Promise<GitCommitContext>((resolve) => {
      resolveContext = resolve;
    });
    handles = installBridge({
      gitCommitContext: context(),
      hostRequest: generationReply("feat: never"),
    });
    handles.bridge.git.commitContext = vi.fn(() => contextRead);
    const owner = tabOwner(TAB_A);

    const run = useAppStore.getState().generateCommitMessage(owner);
    // The reservation already exists (so Cancel is available) but nothing is
    // dispatched while the staged read is deferred.
    expect(generationState(owner)?.dispatched).toBe(false);

    useAppStore.setState({ git: { [PROJECT]: gitSnapshot(PROJECT, "rebase") } });
    resolveContext(context());

    expect(await run).toEqual({ ok: false, blocked: true, error: expect.any(String) });
    expect(generateRequests(handles)).toHaveLength(0);
    // The reservation is settled back to idle, not left spinning.
    expect(generationState(owner)).toEqual({
      phase: "idle",
      requestId: null,
      dispatched: false,
      error: null,
    });
  });

  it("releases a failed close's deferred request and accepts a new generation", async () => {
    resetStore([tab(TAB_A)]);
    let resolveContext!: (value: GitCommitContext) => void;
    const contextRead = new Promise<GitCommitContext>((resolve) => {
      resolveContext = resolve;
    });
    handles = installBridge({
      gitCommitContext: context(),
      hostRequest: generationReply("feat: after close"),
    });
    handles.bridge.git.commitContext = vi.fn(() => contextRead);
    // A real failed close: close intent invalidates the lifetime first and the
    // rejected transport leaves the tab (and its record) in place.
    (handles.bridge.sessions as unknown as { close: unknown }).close = vi
      .fn()
      .mockRejectedValueOnce(new Error("close transport failed"));
    const owner = tabOwner(TAB_A);

    const first = useAppStore.getState().generateCommitMessage(owner);
    expect(generationState(owner)?.phase).toBe("running");

    await useAppStore.getState().closeTab(TAB_A);
    expect(useAppStore.getState().tabs.some((entry) => entry.id === TAB_A)).toBe(true);
    expect(generationState(owner)?.phase).toBe("running");

    // The stale-lifetime settlement releases exactly this request instead of
    // leaving the sparkle stuck on "running" with no reply left to settle it.
    resolveContext(context());
    expect(await first).toEqual({ ok: false, canceled: true });
    expect(generationState(owner)).toEqual({
      phase: "idle",
      requestId: null,
      dispatched: false,
      error: null,
    });

    // A successful new generation afterwards proves the owner is usable again.
    handles.bridge.git.commitContext = vi.fn(async () => context());
    const second = await useAppStore.getState().generateCommitMessage(owner);
    expect(second).toEqual({ ok: true, message: "feat: after close", model: MODEL });
    expect(generateRequests(handles)).toHaveLength(1);
    expect(generationState(owner)?.phase).toBe("idle");
  });

  it("releases a dispatched reply after a failed close instead of leaving it running", async () => {
    resetStore([tab(TAB_A)]);
    generationQueue();
    handles = installBridge({
      gitCommitContext: context(),
      hostRequest: (input) =>
        input.method === "text.generate"
          ? new Promise((resolve) => {
              queue.push(resolve);
            })
          : {},
    });
    (handles.bridge.sessions as unknown as { close: unknown }).close = vi
      .fn()
      .mockRejectedValueOnce(new Error("close transport failed"));
    const owner = tabOwner(TAB_A);

    const run = useAppStore.getState().generateCommitMessage(owner);
    await waitFor(() => expect(generateRequests(handles)).toHaveLength(1));
    const requestId = generationState(owner)?.requestId;

    await useAppStore.getState().closeTab(TAB_A);
    expect(useAppStore.getState().tabs.some((entry) => entry.id === TAB_A)).toBe(true);
    expect(generationState(owner)?.phase).toBe("running");

    queue[0]?.({ requestId, text: "feat: late", model: MODEL });
    expect(await run).toEqual({ ok: false, canceled: true });
    expect(generationState(owner)?.phase).toBe("idle");
  });
});

describe("cancelCommitMessage", () => {
  it("invalidates immediately and aborts the dispatched request id", async () => {
    resetStore([tab(TAB_A)]);
    generationQueue();
    handles = installBridge({
      gitCommitContext: context(),
      hostRequest: (input) =>
        input.method === "text.generate" ? new Promise((resolve) => queue.push(resolve)) : {},
    });
    const owner = tabOwner(TAB_A);

    const running = useAppStore.getState().generateCommitMessage(owner);
    await waitFor(() => expect(generateRequests(handles)).toHaveLength(1));
    const live = generationState(owner)?.requestId;

    const cancelling = useAppStore.getState().cancelCommitMessage(owner);
    // The state is idle before the abort round trip: a click on Cancel cannot
    // leave the sparkle showing a run it already abandoned.
    expect(generationState(owner)).toEqual({
      phase: "idle",
      requestId: null,
      dispatched: false,
      error: null,
    });
    await cancelling;

    const cancel = handles.hostRequests.find((call) => call.method === "text.cancel");
    expect(cancel?.params).toEqual({ requestId: live });

    // The aborted reply settles silently instead of being applied as success.
    queue[0]?.({ requestId: live, text: "feat: late", model: MODEL });
    expect(await running).toEqual({ ok: false, canceled: true });
    expect(generationState(owner)?.phase).toBe("idle");
  });

  it("does not post text.cancel while the staged-context read is still in flight", async () => {
    let resolveContext!: (value: GitCommitContext) => void;
    const contextRead = new Promise<GitCommitContext>((resolve) => {
      resolveContext = resolve;
    });
    handles = installBridge({ hostRequest: generationReply("feat: never") });
    handles.bridge.git.commitContext = vi.fn(() => contextRead);
    resetStore([tab(TAB_A)]);
    const owner = tabOwner(TAB_A);

    const running = useAppStore.getState().generateCommitMessage(owner);
    expect(generationState(owner)?.dispatched).toBe(false);

    await useAppStore.getState().cancelCommitMessage(owner);

    expect(handles.hostRequests.some((call) => call.method === "text.cancel")).toBe(false);
    expect(generationState(owner)?.phase).toBe("idle");

    // The late context read must not dispatch a generation for a cancelled run.
    resolveContext(context());
    expect(await running).toEqual({ ok: false, canceled: true });
    expect(generateRequests(handles)).toHaveLength(0);
  });

  it("is a no-op when nothing is running", async () => {
    await useAppStore.getState().cancelCommitMessage(fallbackOwner());

    expect(handles.hostRequests.some((call) => call.method === "text.cancel")).toBe(false);
    expect(generationState(fallbackOwner())).toBeUndefined();
  });
});

describe("setCommitMessageModel", () => {
  it("writes the pick through prefs.set and keeps it on the store", () => {
    useAppStore.getState().setCommitMessageModel({ provider: "openai", id: "gpt-5" });

    expect(useAppStore.getState().prefs.commitMessage.model).toEqual({
      provider: "openai",
      id: "gpt-5",
    });
    expect(handles.prefs.commitMessage.model).toEqual({ provider: "openai", id: "gpt-5" });
  });

  it("restores Default with null", () => {
    useAppStore.getState().setCommitMessageModel({ provider: "openai", id: "gpt-5" });
    useAppStore.getState().setCommitMessageModel(null);

    expect(useAppStore.getState().prefs.commitMessage.model).toBeNull();
    expect(handles.prefs.commitMessage.model).toBeNull();
  });
});
