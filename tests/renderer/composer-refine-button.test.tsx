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
import {
  WORKFLOW_OWNER_ID,
  type WorkflowRefinementProvenance,
} from "../../src/shared/workflow-bundle";
import {
  WORKFLOW_REFINEMENT_BUSY_NOTICE,
  WORKFLOW_REFINEMENT_FILES_NOTICE,
  useAppStore,
} from "../../src/renderer/src/state/app-store";
import type { HostCommandEntry } from "../../src/renderer/src/completion/command-source";
import { installBridge } from "./fixtures";

/**
 * The composer's single Refine button and the narrow Send rules around it.
 *
 * Desktop has no refinement ARMING step. One click on the canonical Workflow
 * control starts the typed operation for the current draft; refusals are
 * composer-local, preserve the draft and never fall through to a parent send.
 */

const PUBLIC_COMMAND = "prompt";
const SOURCE_INFO = { path: "/workflow/index.ts", source: "npm:@dieulc/workflow", scope: "user" };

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

function workflowSnapshot(over: Partial<ContributionSnapshot> = {}): ContributionSnapshot {
  const contributions: Contribution[] = [
    control(),
    action("refine-prompt-toggle", "prompt-refine"),
    action("refine-prompt-transform", PUBLIC_COMMAND),
  ];
  return {
    ...buildContributionSnapshot(
      [{ ownerId: WORKFLOW_OWNER_ID, epoch: 0, revision: 1, contributions }],
      { supported: true, updatedAt: 1 },
    ),
    ...over,
  };
}

function tab(status: TabRecord["status"] = "idle"): TabRecord {
  return {
    id: "tab-1",
    kind: "session",
    cwd: "/work/app",
    title: "app",
    sessionFile: "/profile/s1.jsonl",
    status,
    createdAt: 0,
    lastActiveAt: 0,
    model: "test-model",
  };
}

function startedReceipt(input: unknown): unknown {
  const request = input as ComposerTransformStartRequest;
  return {
    contract: COMPOSER_TRANSFORM_CONTRACT,
    requestId: request.requestId,
    operationId: "op-1",
    status: "started",
    binding: request.binding,
    startedAt: 1_700_000_000_000,
  };
}

function stubRequest(options: { commands?: HostCommandEntry[] } = {}) {
  const request = vi.fn(async (input: { method: string; params?: unknown }) => {
    if (input.method === "contributions.state") {
      return useAppStore.getState().contributions["tab-1"] ?? workflowSnapshot();
    }
    if (input.method === "commands.list") {
      return { commands: options.commands ?? DEFAULT_COMMANDS };
    }
    if (input.method === "composer.transform") return startedReceipt(input.params);
    if (input.method === "prompt") return { accepted: true };
    return {};
  });
  (window.pi as unknown as { sessions: { request: unknown } }).sessions.request = request;
  return request;
}

const DEFAULT_COMMANDS: HostCommandEntry[] = [
  { name: PUBLIC_COMMAND, source: "extension", sourceInfo: SOURCE_INFO },
];

function provenance(
  over: Partial<WorkflowRefinementProvenance> = {},
): WorkflowRefinementProvenance {
  return {
    ownerId: WORKFLOW_OWNER_ID,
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
    ...over,
  };
}

function resetStore(over: Record<string, unknown> = {}): void {
  const snapshot = workflowSnapshot();
  useAppStore.setState({
    prefs: { ...DEFAULT_PREFS },
    tabs: [tab()],
    activeTabId: "tab-1",
    transcripts: {},
    sessionStates: {
      "tab-1": {
        sessionId: "session-1",
        composerTransform: {
          contractVersion: 1,
          kinds: ["composer-control"],
          slots: ["composer-actions"],
          maxFrameBytes: 33_554_432,
          icons: ["sparkles"],
          binding: {
            sessionId: "session-1",
            epoch: 1,
            bindingId: "host-11223344556677889900aabbccddeeff",
            hostGeneration: 1,
          },
        },
      },
    },
    sessionEpochs: { "tab-1": 1 },
    contributions: { "tab-1": snapshot },
    completionCommands: { "tab-1": DEFAULT_COMMANDS },
    refinementProvenance: { "tab-1": provenance() },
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

function methods(request: ReturnType<typeof stubRequest>): string[] {
  return request.mock.calls.map((call) => call[0].method);
}

beforeEach(() => {
  installBridge();
  resetStore();
});

describe("the composer Refine button starts directly", () => {
  it("starts one typed refinement with no arming step", async () => {
    const request = stubRequest();
    useAppStore.getState().setDraft("tab-1", "make this request clearer");

    await expect(useAppStore.getState().refinePromptFromButton("tab-1")).resolves.toBe("refining");

    expect(methods(request)).toContain("composer.transform");
    expect(methods(request)).not.toContain("commands.run");
    expect(methods(request)).not.toContain("prompt");
    // No visible arm state: the operation is live, not checked.
    const derived = useAppStore.getState().composerOperationView("tab-1");
    expect(derived.isRunning).toBe(true);
    expect(derived.armed).toEqual([]);
    // The draft is never cleared before the candidate applies.
    expect(useAppStore.getState().prefs.drafts["tab-1"]).toBe("make this request clearer");
  });

  it("refuses a blank draft with a local notice and starts nothing", async () => {
    const request = stubRequest();
    useAppStore.getState().setDraft("tab-1", "   ");

    await expect(useAppStore.getState().refinePromptFromButton("tab-1")).resolves.toBe("refused");

    expect(methods(request)).not.toContain("composer.transform");
    expect(useAppStore.getState().composerNotices["tab-1"]).toMatch(/Enter a prompt first/);
  });

  it("refuses a command draft and points at Enter or Send", async () => {
    const request = stubRequest();
    useAppStore.getState().setDraft("tab-1", "/prompt make this clearer");

    await expect(useAppStore.getState().refinePromptFromButton("tab-1")).resolves.toBe("refused");

    expect(methods(request)).not.toContain("composer.transform");
    expect(useAppStore.getState().composerNotices["tab-1"]).toMatch(/press Enter or Send/);
  });

  it("refuses while a refinement is already live", async () => {
    const request = stubRequest();
    useAppStore.getState().setDraft("tab-1", "first draft");
    await useAppStore.getState().refinePromptFromButton("tab-1");

    await expect(useAppStore.getState().refinePromptFromButton("tab-1")).resolves.toBe("refused");

    expect(methods(request).filter((method) => method === "composer.transform")).toHaveLength(1);
    expect(useAppStore.getState().composerNotices["tab-1"]).toBe(WORKFLOW_REFINEMENT_BUSY_NOTICE);
  });
});

describe("managed files are never silently refined", () => {
  it("refuses the button with the refinement notice", async () => {
    const request = stubRequest();
    const { setAttachmentDraftPresence } =
      await import("../../src/renderer/src/attachments/lifecycle");
    setAttachmentDraftPresence((id) => id === "tab-1");
    try {
      useAppStore.getState().setDraft("tab-1", "make this clearer");

      await expect(useAppStore.getState().refinePromptFromButton("tab-1")).resolves.toBe("refused");

      expect(methods(request)).not.toContain("composer.transform");
      expect(useAppStore.getState().composerNotices["tab-1"]).toBe(
        WORKFLOW_REFINEMENT_FILES_NOTICE,
      );
      expect(useAppStore.getState().prefs.drafts["tab-1"]).toBe("make this clearer");
    } finally {
      setAttachmentDraftPresence(null);
    }
  });

  it("refuses typed /prompt with the same notice instead of the generic command refusal", async () => {
    const request = stubRequest();
    const { setAttachmentDraftPresence } =
      await import("../../src/renderer/src/attachments/lifecycle");
    setAttachmentDraftPresence((id) => id === "tab-1");
    try {
      useAppStore.getState().setDraft("tab-1", "/prompt make this clearer");

      await expect(
        useAppStore.getState().sendPrompt("tab-1", "/prompt make this clearer"),
      ).resolves.toBe("refused");

      expect(methods(request)).not.toContain("composer.transform");
      expect(methods(request)).not.toContain("commands.run");
      expect(useAppStore.getState().composerNotices["tab-1"]).toBe(
        WORKFLOW_REFINEMENT_FILES_NOTICE,
      );
    } finally {
      setAttachmentDraftPresence(null);
    }
  });
});

describe("the narrow second-Send rule", () => {
  it("refuses an ordinary Send while refinement is live, keeping the draft", async () => {
    const request = stubRequest();
    useAppStore.getState().setDraft("tab-1", "make this clearer");
    await useAppStore.getState().refinePromptFromButton("tab-1");

    await expect(useAppStore.getState().sendPrompt("tab-1", "make this clearer")).resolves.toBe(
      "refused",
    );

    expect(methods(request)).not.toContain("prompt");
    expect(useAppStore.getState().composerNotices["tab-1"]).toBe(WORKFLOW_REFINEMENT_BUSY_NOTICE);
    expect(useAppStore.getState().prefs.drafts["tab-1"]).toBe("make this clearer");
  });

  it("allows an ordinary Send once the refinement settles", async () => {
    const request = stubRequest();
    useAppStore.getState().setDraft("tab-1", "make this clearer");
    await useAppStore.getState().refinePromptFromButton("tab-1");
    useAppStore.getState().applyComposerOperationEvent("tab-1", { type: "cancel" });

    await expect(useAppStore.getState().sendPrompt("tab-1", "send this instead")).resolves.toBe(
      "sent",
    );

    expect(methods(request)).toContain("prompt");
  });
});

describe("the legacy /prompt-refine arm is retired in Desktop", () => {
  it("gives guidance instead of toggling the control", async () => {
    const request = stubRequest();
    useAppStore.getState().setDraft("tab-1", "/prompt-refine on");

    const result = await useAppStore.getState().sendPrompt("tab-1", "/prompt-refine on");

    expect(result).toBe("handled-command");
    expect(methods(request)).not.toContain("commands.run");
    expect(useAppStore.getState().hint).toMatch(/Unknown command/);
  });

  it("never lets a published checked flag reroute an ordinary Send", async () => {
    const snapshot = buildContributionSnapshot(
      [
        {
          ownerId: WORKFLOW_OWNER_ID,
          epoch: 0,
          revision: 1,
          contributions: [
            control({ checked: true }),
            action("refine-prompt-toggle", "prompt-refine"),
            action("refine-prompt-transform", PUBLIC_COMMAND),
          ],
        },
      ],
      { supported: true, updatedAt: 1 },
    );
    const request = stubRequest();
    resetStore({ contributions: { "tab-1": snapshot } });
    useAppStore.getState().setDraft("tab-1", "an ordinary prompt");

    await expect(useAppStore.getState().sendPrompt("tab-1", "an ordinary prompt")).resolves.toBe(
      "sent",
    );

    expect(methods(request)).toContain("prompt");
    expect(methods(request)).not.toContain("composer.transform");
  });
});
