import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildContributionSnapshot,
  type ContributionSnapshot,
} from "../../src/shared/extension-contributions-view";
import type { ActionContribution, Contribution } from "../../src/shared/extension-contributions";
import {
  COMPOSER_TRANSFORM_CONTRACT,
  type ComposerControlContribution,
  type ComposerTransformStartRequest,
} from "../../src/shared/composer-transform";
import { DEFAULT_PREFS } from "../../src/shared/prefs";
import type { TabRecord } from "../../src/shared/session-ipc";
import { WORKFLOW_OWNER_ID } from "../../src/shared/workflow-bundle";
import { useAppStore } from "../../src/renderer/src/state/app-store";
import type { HostCommandEntry } from "../../src/renderer/src/completion/command-source";
import { installBridge } from "./fixtures";

/**
 * In-flight fencing for the real Workflow refinement.
 *
 * A live operation must survive a benign owner-revision bump (a status/progress
 * contribution, or an equivalent hello) but never a real retarget, and any
 * invalidation must stop the exact host job instead of leaving it running with
 * no applicable target.
 */

const TAB = "tab-1";
const OWNER = WORKFLOW_OWNER_ID;
const PUBLIC_COMMAND = "prompt";
const SOURCE_INFO = { path: "/workflow/index.ts", source: "npm:@dieulc/workflow", scope: "user" };
const BINDING = {
  sessionId: "session-1",
  epoch: 1,
  bindingId: "host-11223344556677889900aabbccddeeff",
  hostGeneration: 1,
};

function control(over: Partial<ComposerControlContribution> = {}): ComposerControlContribution {
  return {
    id: "refine-prompt",
    kind: "composer-control",
    slot: "composer-actions",
    tone: "accent",
    order: 0,
    label: "Refine prompt",
    icon: "sparkles",
    checked: false,
    enabled: true,
    behavior: "one-shot-return",
    actionRef: "refine-prompt-toggle",
    transformActionRef: "refine-prompt-transform",
    operation: {
      contract: COMPOSER_TRANSFORM_CONTRACT,
      publicCommand: PUBLIC_COMMAND,
      companionCommand: "prompt-refine-companion",
    },
    ...over,
  };
}

function action(id: string, name: string): ActionContribution {
  return {
    id,
    kind: "action",
    slot: "action",
    label: id,
    tone: "neutral",
    order: 0,
    command: { name },
    enabled: true,
  };
}

function snapshot(
  over: {
    control?: Partial<ComposerControlContribution>;
    revision?: number;
    extra?: Contribution[];
  } = {},
): ContributionSnapshot {
  const contributions: Contribution[] = [
    control(over.control),
    action("refine-prompt-toggle", "prompt-refine"),
    action("refine-prompt-transform", PUBLIC_COMMAND),
    ...(over.extra ?? []),
  ];
  return buildContributionSnapshot(
    [{ ownerId: OWNER, epoch: 0, revision: over.revision ?? 1, contributions }],
    { supported: true, updatedAt: 1 },
  );
}

function tab(): TabRecord {
  return {
    id: TAB,
    kind: "session",
    cwd: "/work/app",
    title: "app",
    sessionFile: "/profile/s1.jsonl",
    status: "idle",
    createdAt: 0,
    lastActiveAt: 0,
    model: "test-model",
  };
}

const COMMANDS: HostCommandEntry[] = [
  { name: PUBLIC_COMMAND, source: "extension", sourceInfo: SOURCE_INFO },
  { name: "prompt-refine", source: "extension", sourceInfo: SOURCE_INFO },
];

function started(input: unknown, operationId = "op-1"): unknown {
  const request = input as ComposerTransformStartRequest;
  return {
    contract: COMPOSER_TRANSFORM_CONTRACT,
    requestId: request.requestId,
    operationId,
    status: "started",
    binding: request.binding,
    startedAt: 1_700_000_000_000,
  };
}

function resetStore(over: Record<string, unknown> = {}): void {
  useAppStore.setState({
    prefs: { ...DEFAULT_PREFS },
    tabs: [tab()],
    activeTabId: TAB,
    transcripts: {},
    sessionStates: {
      [TAB]: {
        sessionId: "session-1",
        composerTransform: {
          contractVersion: 1,
          kinds: ["composer-control"],
          slots: ["composer-actions"],
          maxFrameBytes: 33_554_432,
          icons: ["sparkles"],
          binding: BINDING,
        },
      },
    },
    sessionEpochs: { [TAB]: 1 },
    contributions: { [TAB]: snapshot() },
    completionCommands: { [TAB]: COMMANDS },
    refinementProvenance: {
      [TAB]: {
        ownerId: OWNER,
        command: PUBLIC_COMMAND,
        builtin: true,
        source: "builtin" as const,
        version: "0.17.8-dev.0",
        identity: "builtin:workflow",
        ready: true,
        publicInvocation: PUBLIC_COMMAND,
        publicSource: SOURCE_INFO,
        compatible: true,
        incompatibleReason: null,
      },
    },
    composerDrafts: {},
    composerOperations: {},
    composerApplyReceipts: {},
    draftHistory: {},
    historyBrowse: {},
    pasteBodies: {},
    pasteCounter: 1,
    hint: null,
    composerNotices: {},
    ...over,
  });
}

function stubAdapter(
  options: {
    onTransform?: (params: unknown) => Promise<unknown>;
  } = {},
) {
  const calls: Array<{ method: string; params?: unknown }> = [];
  const request = vi.fn(async (input: { method: string; params?: unknown }) => {
    calls.push(input);
    if (input.method === "contributions.state") {
      return useAppStore.getState().contributions[TAB] ?? snapshot();
    }
    if (input.method === "commands.list") return { commands: COMMANDS };
    if (input.method === "composer.transform") {
      return options.onTransform ? options.onTransform(input.params) : started(input.params);
    }
    if (input.method === "composer.cancel") {
      return {
        contract: COMPOSER_TRANSFORM_CONTRACT,
        requestId: (input.params as { requestId?: string })?.requestId ?? "req",
        operationId: (input.params as { operationId?: string })?.operationId ?? "op-1",
        state: "cancelled",
        at: 1,
      };
    }
    if (input.method === "composer.current") return { operation: null };
    return {};
  });
  (window.pi as unknown as { sessions: { request: unknown } }).sessions.request = request;
  return { calls, request };
}

function cancelledCalls(calls: Array<{ method: string }>): number {
  return calls.filter((call) => call.method === "composer.cancel").length;
}

/** Let fire-and-forget host cancellation settle. */
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

/** Publishes a contribution update through the store's real host path. */
async function publish(snap: ContributionSnapshot): Promise<void> {
  useAppStore.setState((state) => ({ contributions: { ...state.contributions, [TAB]: snap } }));
  await useAppStore.getState().refreshContributions(TAB);
}

beforeEach(() => {
  installBridge();
  resetStore();
});

describe("benign republish vs retarget", () => {
  it("keeps the live operation when only the owner revision moved", async () => {
    const { calls } = stubAdapter();
    useAppStore.getState().setDraft(TAB, "make this clearer");
    await useAppStore.getState().refinePromptFromButton(TAB);
    expect(useAppStore.getState().composerOperationView(TAB).isRunning).toBe(true);

    await publish(
      snapshot({
        revision: 2,
        extra: [
          {
            id: "status",
            kind: "status",
            slot: "status",
            text: "Build",
            tone: "neutral",
            order: 0,
          },
        ],
      }),
    );

    const view = useAppStore.getState().composerOperationView(TAB);
    expect(view.isRunning).toBe(true);
    expect(view.isConflict).toBe(false);
    expect(cancelledCalls(calls)).toBe(0);
  });

  it("cancels the exact host job when the control is retargeted", async () => {
    const { calls } = stubAdapter();
    useAppStore.getState().setDraft(TAB, "make this clearer");
    await useAppStore.getState().refinePromptFromButton(TAB);

    // A different same-owner action means the operation no longer targets the
    // control it started against.
    const retargeted = buildContributionSnapshot(
      [
        {
          ownerId: OWNER,
          epoch: 0,
          revision: 2,
          contributions: [
            control({ actionRef: "other-toggle" }),
            action("other-toggle", "prompt-refine"),
            action("refine-prompt-transform", PUBLIC_COMMAND),
          ],
        },
      ],
      { supported: true, updatedAt: 1 },
    );
    await publish(retargeted);

    const view = useAppStore.getState().composerOperationView(TAB);
    expect(view.isConflict).toBe(true);
    expect(view.conflict?.kind).toBe("stale-descriptor");
    await flush();
    expect(cancelledCalls(calls)).toBeGreaterThan(0);
    const cancel = calls.find((call) => call.method === "composer.cancel");
    expect((cancel?.params as { requestId?: string })?.requestId).toBeDefined();
  });

  it("cancels the exact host job when the control is withdrawn", async () => {
    const { calls } = stubAdapter();
    useAppStore.getState().setDraft(TAB, "make this clearer");
    await useAppStore.getState().refinePromptFromButton(TAB);

    const withdrawn = buildContributionSnapshot(
      [
        {
          ownerId: OWNER,
          epoch: 0,
          revision: 2,
          contributions: [action("refine-prompt-toggle", "prompt-refine")],
        },
      ],
      { supported: true, updatedAt: 1 },
    );
    await publish(withdrawn);

    expect(useAppStore.getState().composerOperationView(TAB).isRunning).toBe(false);
    await flush();
    expect(cancelledCalls(calls)).toBeGreaterThan(0);
  });
});

describe("cancel before the started receipt", () => {
  it("stops the host job once the late receipt names it", async () => {
    let resolveTransform: (value: unknown) => void = () => {};
    const pending = new Promise<unknown>((resolve) => {
      resolveTransform = resolve;
    });
    const { calls } = stubAdapter({ onTransform: () => pending });
    useAppStore.getState().setDraft(TAB, "make this clearer");
    const starting = useAppStore.getState().refinePromptFromButton(TAB);

    // Let the store reach `starting` and send the request, then cancel while the
    // receipt is still in flight.
    await flush();
    await useAppStore.getState().cancelComposerOperation(TAB);
    expect(useAppStore.getState().composerOperationView(TAB).isRunning).toBe(false);

    const sent = calls.find((call) => call.method === "composer.transform");
    resolveTransform(started(sent?.params, "op-late"));
    await starting;
    await flush();

    // The late receipt must not revive the operation, and the host job is
    // cancelled by the id the receipt finally named.
    expect(useAppStore.getState().composerOperationView(TAB).isRunning).toBe(false);
    const cancel = calls.find((call) => call.method === "composer.cancel");
    expect((cancel?.params as { operationId?: string })?.operationId).toBe("op-late");
  });
});

describe("retained results", () => {
  it("discards a candidate without touching the draft and releases the host job", async () => {
    const { calls } = stubAdapter();
    useAppStore.getState().setDraft(TAB, "make this clearer");
    await useAppStore.getState().refinePromptFromButton(TAB);
    const operation = useAppStore.getState().composerOperations[TAB]?.operation;
    expect(operation?.operationId).toBeDefined();

    useAppStore.getState().applyComposerOperationEvent(TAB, {
      type: "candidate",
      candidate: {
        contract: COMPOSER_TRANSFORM_CONTRACT,
        requestId: operation!.requestId,
        operationId: operation!.operationId!,
        candidateRevision: 1,
        text: "Make this clearer.",
        at: 2,
      },
    });
    // Force a conflict so the result is retained rather than applied.
    useAppStore.getState().setDraft(TAB, "newer typing wins");

    await expect(useAppStore.getState().discardComposerCandidate(TAB)).resolves.toBe(true);

    expect(useAppStore.getState().composerOperations[TAB]?.operation?.status).toBe("cancelled");
    expect(useAppStore.getState().prefs.drafts[TAB]).toBe("newer typing wins");
    await flush();
    expect(cancelledCalls(calls)).toBeGreaterThan(0);
  });

  it("refuses Replace for an operation that is no longer authorized", async () => {
    const { calls } = stubAdapter();
    useAppStore.getState().setDraft(TAB, "make this clearer");
    await useAppStore.getState().refinePromptFromButton(TAB);
    const operation = useAppStore.getState().composerOperations[TAB]!.operation!;
    useAppStore.getState().applyComposerOperationEvent(TAB, {
      type: "candidate",
      candidate: {
        contract: COMPOSER_TRANSFORM_CONTRACT,
        requestId: operation.requestId,
        operationId: operation.operationId!,
        candidateRevision: 1,
        text: "Make this clearer.",
        at: 2,
      },
    });
    useAppStore.getState().applyComposerOperationEvent(TAB, { type: "cancel" });

    const outcome = await useAppStore.getState().replaceComposerCandidate(TAB);

    expect(outcome?.status).toBe("refused");
    expect((outcome as { reason?: string }).reason).toBe("not-authorized");
    expect(useAppStore.getState().prefs.drafts[TAB]).toBe("make this clearer");
    expect(calls.filter((call) => call.method === "composer.applied")).toHaveLength(0);
  });
});
