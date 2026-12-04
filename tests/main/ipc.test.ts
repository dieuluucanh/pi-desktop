import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IpcDependencies } from "../../src/main/ipc";
import { IPC } from "../../src/shared/ipc";
import { DEFAULT_PREFS } from "../../src/shared/prefs";
import type { SessionTabsEnvelope } from "../../src/shared/session-ipc";
import type { WebTabBounds } from "../../src/shared/web-tabs";
import type { ProjectsSnapshot } from "../../src/shared/projects";
import { emptyGitSnapshot, type GitAction, type GitActionResult } from "../../src/shared/git";
import {
  emptyCheckpointState,
  type CheckpointAction,
  type CheckpointActionResult,
} from "../../src/shared/checkpoints";
import { requireProjectPath } from "../../src/shared/git";

/**
 * The IPC layer's refusals (git-checkpoint plan steps 7 and 21).
 *
 * `registerIpcHandlers` is thin on purpose — every rule it enforces is a *refusal*,
 * and a refusal is exactly what a test can pin: an unknown project folder, a `..`
 * path, a bad branch name, an action outside the closed union, an oversized
 * commit message, a ref that is not a sha. The services behind the handlers are
 * faked, so a leaked call would be obvious.
 */

type Handler = (...args: unknown[]) => unknown;

const handlers = new Map<string, Handler>();
const listeners = new Map<string, Handler>();

vi.mock("electron", () => ({
  BrowserWindow: { getAllWindows: (): unknown[] => [] },
  ipcMain: {
    handle: (channel: string, handler: Handler): void => {
      handlers.set(channel, handler);
    },
    on: (channel: string, handler: Handler): void => {
      listeners.set(channel, handler);
    },
    removeListener: (): void => undefined,
  },
  shell: { showItemInFolder: (): void => undefined },
}));

/** Records every call the fake services receive. */
interface Recording {
  gitCalls: { kind: string; arg?: unknown }[];
  checkpointCalls: { kind: string; arg?: unknown }[];
  officeCalls: { kind: string; tabId?: string; takeover?: boolean }[];
  workspaceCalls: { kind: string; input?: unknown }[];
  sessionCalls: { kind: string; arg?: unknown }[];
  sessionRequestCalls: { tabId: string; method: string; params?: unknown }[];
  attachmentCalls: { kind: string; senderId: number; arg?: unknown }[];
  tuiFocusCalls: { windowId: number; tabId: string | null }[];
  webBounds: { tabId: string; bounds: WebTabBounds }[];
}

const OPEN_PROJECT = "/work/app";

let liveTabIds: string[] = ["t1"];
let retiredTabIds = new Set<string>();
let closeOperations = new Map<string, Promise<SessionTabsEnvelope>>();
let heldClose: Promise<void> | null = null;
let releaseHeldClose: (() => void) | null = null;

function envelope(): SessionTabsEnvelope {
  const tabs = liveTabIds.map((id) => ({
    id,
    kind: "session" as const,
    cwd: OPEN_PROJECT,
    title: "app",
    sessionFile: null,
    status: "idle" as const,
    createdAt: 0,
    lastActiveAt: 0,
    model: null,
  }));
  return { tabs, activeTabId: liveTabIds[0] ?? null };
}

function projects(): ProjectsSnapshot {
  return {
    activeProject: OPEN_PROJECT,
    projects: [{ path: OPEN_PROJECT, name: "app", lastOpenedAt: 0 }],
    trust: {},
  } as unknown as ProjectsSnapshot;
}

async function register(recording: Recording): Promise<void> {
  const { registerIpcHandlers } = await import("../../src/main/ipc");
  const knownProjects = [OPEN_PROJECT];
  const deps: IpcDependencies = {
    appInfo: () => ({ name: "Pi", version: "1.0.0" }) as never,
    openExternal: async () => true,
    pickDirectory: async () => null,
    pickFile: async () => null,
    shareSession: async () => ({}),
    exportSanitizedTranscript: async () => ({ ok: false, error: "cancelled" }),
    shareBugReport: async () => ({}),
    openEditor: async () => ({}),
    revealPath: () => true,
    setTitle: () => true,
    relaunch: () => true,
    prefs: { get: async () => DEFAULT_PREFS, set: async () => DEFAULT_PREFS },
    terminal: {
      create: async () => ({ kind: "error", code: "not_found", message: "unused" }) as never,
      attach: async () => null,
      write: async () => undefined,
      resize: async () => undefined,
      close: async () => false,
      ack: () => undefined,
      list: async () => [],
      profiles: async () => ({ profiles: [], defaultProfileId: null, problems: [] }),
      setFocus: () => undefined,
    },
    tui: {
      setFocus: (windowId, tabId) => {
        recording.tuiFocusCalls.push({ windowId, tabId });
      },
    },
    sessions: {
      knownTabIds: () => [...liveTabIds],
      wasRecentlyClosed: (tabId) => retiredTabIds.has(tabId),
      list: envelope,
      create: async (input) => {
        recording.sessionCalls.push({ kind: "create", arg: input });
        return envelope();
      },
      close: (tabId) => {
        const existing = closeOperations.get(tabId);
        if (existing) return existing;
        if (!liveTabIds.includes(tabId)) return Promise.resolve(envelope());
        recording.sessionCalls.push({ kind: "close", arg: tabId });
        liveTabIds = liveTabIds.filter((id) => id !== tabId);
        retiredTabIds.add(tabId);
        const operation = (async () => {
          if (heldClose) await heldClose;
          return envelope();
        })();
        closeOperations.set(tabId, operation);
        return operation;
      },
      closeAll: async (kind) => {
        recording.sessionCalls.push({ kind: "closeAll", arg: kind });
        return envelope();
      },
      closeOthers: async (tabId) => {
        recording.sessionCalls.push({ kind: "closeOthers", arg: tabId });
        return envelope();
      },
      closeProject: async (cwd) => {
        recording.sessionCalls.push({ kind: "closeProject", arg: cwd });
        return envelope();
      },
      setPinned: async (tabId, pinned) => {
        recording.sessionCalls.push({ kind: "setPinned", arg: { tabId, pinned } });
        return envelope();
      },
      retargetEditorTabs: async (input) => {
        recording.sessionCalls.push({ kind: "retargetEditorTabs", arg: input });
        return envelope();
      },
      reorder: async () => envelope(),
      promoteOfficeHost: async () => envelope(),
      activate: async () => envelope(),
      setVisibleTabs: (ids) => {
        recording.sessionCalls.push({ kind: "setVisibleTabs", arg: [...ids] });
      },
      deactivate: async () => envelope(),
      reconcile: async () => envelope(),
      restore: async () => envelope(),
      restart: async () => envelope(),
      stop: async () => envelope(),
      ensure: async () => envelope(),
      request: async (input) => {
        recording.sessionRequestCalls.push({
          tabId: input.tabId,
          method: input.method,
          params: input.params,
        });
        recording.sessionCalls.push({ kind: "request", arg: input });
        return null;
      },
      deleteSession: async () => ({ ok: true }) as never,
    },
    attachments: {
      isTrustedSender: (senderId) => senderId === 10,
      openDraft: async (senderId, tabId, draftId) => {
        recording.attachmentCalls.push({ kind: "openDraft", senderId, arg: { tabId, draftId } });
        return { tabId, draftId: "123e4567-e89b-42d3-a456-426614174000", token: "grant" };
      },
      closeDraft: async (senderId, draft) => {
        recording.attachmentCalls.push({ kind: "closeDraft", senderId, arg: draft });
      },
      pick: async (senderId, draft) => {
        recording.attachmentCalls.push({ kind: "pick", senderId, arg: draft });
        return null;
      },
      begin: async (senderId, input) => {
        recording.attachmentCalls.push({ kind: "begin", senderId, arg: input });
        return { attachmentId: "attachment", token: "grant" };
      },
      append: async () => 0,
      commit: async () => ({ id: "attachment", name: "a", mimeType: "text/plain", size: 0 }),
      cancel: async () => {},
      list: async () => [],
      preview: async () => ({
        bytes: new Uint8Array(),
        size: 0,
        truncated: false,
        kind: "text",
        mimeType: "text/plain",
      }),
      remove: async () => {},
      deliver: async (senderId, input) => {
        recording.attachmentCalls.push({ kind: "deliver", senderId, arg: input });
        return {
          outcome: "blocked",
          reasons: ["busy"],
          turnId: input.turnId,
          attemptId: input.attemptId,
        };
      },
      status: async (senderId, input) => {
        recording.attachmentCalls.push({ kind: "status", senderId, arg: input });
        return {
          version: 1,
          phase: "none",
          turnId: null,
          attemptId: null,
          result: null,
          retryOfAttemptId: null,
          textMatches: false,
          filesMatch: false,
          originalIds: [],
          representationIds: [],
          updatedAt: null,
        };
      },
      readiness: async (senderId, draft, attachmentIds, text) => {
        recording.attachmentCalls.push({
          kind: "status",
          senderId,
          arg: { draft, attachmentIds, text },
        });
        return {
          version: 1,
          outcome: "blocked",
          files: [],
          reasons: ["unavailable"],
          estimatedTokens: 0,
          model: null,
          revision: "unavailable",
        };
      },
      storage: async () => null,
      clearStorage: async () => ({
        clearedAt: 0,
        paused: null,
        assetsRemoved: 0,
        staleStagingRemoved: 0,
        bytesFreed: 0,
        errors: 0,
      }),
      exportBundle: async () => ({ ok: false, error: "cancelled" }),
      importBundle: async () => ({ ok: false, error: "cancelled" }),
    },
    projects: {
      get: async () => projects(),
      mutate: async () => projects(),
      create: async () => ({ ok: true }) as never,
      createDefault: async () => ({ ok: true }) as never,
      clone: async () => ({ ok: true }) as never,
      action: async () => true,
      setSettings: async () => ({ ok: true }) as never,
    },
    officeSetup: {} as never,
    integrations: { get: async () => ({}) as never, recordOffice: async () => ({}) as never },
    officeRun: { stop: async () => ({ ok: true }) as never },
    officeControl: {
      connect: async (tabId, options) => {
        recording.officeCalls.push({ kind: "connect", tabId, ...options });
        return { ok: true, reason: "connected" };
      },
      close: async (tabId) => {
        recording.officeCalls.push({ kind: "close", tabId });
        return { ok: true, reason: "closed" };
      },
      restart: async (tabId, options) => {
        recording.officeCalls.push({ kind: "restart", tabId, ...options });
        return { ok: true, reason: "connected" };
      },
    },
    officeDocuments: {
      get: () => ({ available: false, panes: [] }) as never,
      refresh: async () => ({ available: false, panes: [] }) as never,
    },
    web: {
      open: async () => envelope(),
      setBounds: (tabId, bounds) => {
        recording.webBounds.push({ tabId, bounds });
        return true;
      },
      command: () => true,
      decideNavigation: () => true,
    },
    diagnostics: {
      get: () => ({ web: { tabs: 0, liveViews: 0, limit: 0, views: [] } }) as never,
      export: async () => ({}) as never,
      save: async () => ({}) as never,
      record: () => true,
    },
    updates: {
      get: () => ({}) as never,
      check: async () => ({}) as never,
      download: async () => ({}) as never,
      install: () => true,
      clearProblem: () => ({}) as never,
    },
    git: {
      // The real allowlist function under test, not a stub.
      resolveProjectPath: async (value) => requireProjectPath(knownProjects, value),
      snapshot: async (projectPath) => {
        recording.gitCalls.push({ kind: "snapshot", arg: projectPath });
        return emptyGitSnapshot(projectPath);
      },
      refresh: async (projectPath) => {
        recording.gitCalls.push({ kind: "refresh", arg: projectPath });
        return emptyGitSnapshot(projectPath);
      },
      watch: () => true,
      action: async (_projectPath, action: GitAction): Promise<GitActionResult> => {
        recording.gitCalls.push({ kind: "action", arg: action });
        return { ok: true };
      },
      diff: async () => {
        recording.gitCalls.push({ kind: "diff" });
        return { scope: "working", files: [], tooLarge: false, truncated: false };
      },
      log: async () => {
        recording.gitCalls.push({ kind: "log" });
        return {
          kind: "page" as const,
          entries: [],
          hasMore: false,
          revision: "a".repeat(32),
          tracking: {
            headSha: null,
            branchRef: null,
            upstream: { state: "none" as const },
          },
        };
      },
      headMessage: async () => null,
      branches: async () => [],
      commitContext: async (projectPath) => {
        recording.gitCalls.push({ kind: "commit-context", arg: projectPath });
        return {
          projectPath,
          branch: null,
          stat: "",
          patch: "",
          truncated: false,
          files: 0,
          insertions: 0,
          deletions: 0,
          recentSubjects: [],
        };
      },
    },
    checkpoints: {
      resolveProjectPath: async (value) => requireProjectPath(knownProjects, value),
      get: async (projectPath) => {
        recording.checkpointCalls.push({ kind: "get", arg: projectPath });
        return emptyCheckpointState(projectPath, 0);
      },
      refresh: async (projectPath) => {
        recording.checkpointCalls.push({ kind: "refresh", arg: projectPath });
        return emptyCheckpointState(projectPath, 0);
      },
      action: async (_projectPath, action: CheckpointAction): Promise<CheckpointActionResult> => {
        recording.checkpointCalls.push({ kind: "action", arg: action });
        return { ok: true };
      },
    },
    workspace: {
      resolveProjectPath: async (value) => requireProjectPath(knownProjects, value),
      listDirectory: async (input) => ({
        ok: true as const,
        value: {
          root: input.projectPath,
          path: input.path,
          entries: [],
          truncated: false,
        },
      }),
      listFiles: async (input) => ({
        ok: true as const,
        value: { root: input.projectPath, files: [], truncated: false },
      }),
      searchFiles: async (input) => {
        recording.workspaceCalls.push({ kind: "search", input });
        return {
          ok: true as const,
          value: {
            root: input.projectPath,
            query: input.query,
            matches: [],
            truncated: false,
            scanned: 0,
          },
        };
      },
      readFile: async () => ({
        ok: false as const,
        error: { code: "not_found" as const, message: "no file" },
      }),
      stat: async () => ({
        ok: false as const,
        error: { code: "not_found" as const, message: "no file" },
      }),
      writeFile: async () => ({
        ok: false as const,
        error: { code: "bad_request" as const, message: "not implemented" },
      }),
      create: async (input) => {
        recording.workspaceCalls.push({ kind: "create", input });
        return {
          ok: true as const,
          value: { path: input.path, absolutePath: `/abs/${input.path}`, kind: input.kind },
        };
      },
      rename: async (input) => {
        recording.workspaceCalls.push({ kind: "rename", input });
        return {
          ok: true as const,
          value: {
            path: input.toPath,
            absolutePath: `/abs/${input.toPath}`,
            kind: "file" as const,
            previousPath: input.path,
          },
        };
      },
      delete: async (input) => {
        recording.workspaceCalls.push({ kind: "delete", input });
        return {
          ok: true as const,
          value: { path: input.path, absolutePath: `/abs/${input.path}`, kind: "file" as const },
        };
      },
      transfer: async (input) => {
        recording.workspaceCalls.push({ kind: "transfer", input });
        return {
          ok: true as const,
          value: { operation: input.operation, transferred: [] },
        };
      },
      reveal: async () => ({ ok: true as const, value: true }),
      editorConfig: async () => ({
        ok: true as const,
        value: {
          indentStyle: "space" as const,
          indentSize: 2,
          tabWidth: 2,
          endOfLine: "lf" as const,
          insertFinalNewline: true,
          trimTrailingWhitespace: true,
        },
      }),
      readBackup: async () => ({ ok: true as const, value: null }),
      writeBackup: async () => ({ ok: true as const, value: true }),
      deleteBackup: async () => ({ ok: true as const, value: true }),
      format: async () => ({
        ok: false as const,
        error: { code: "not_configured" as const, message: "no formatter" },
      }),
    },
  };
  registerIpcHandlers(deps);
}

function invoke(channel: string, ...args: unknown[]): unknown {
  return invokeWithEvent({}, channel, ...args);
}

/** Same as `invoke`, with a controllable IPC event (e.g. a zoomed sender). */
function invokeWithEvent(event: unknown, channel: string, ...args: unknown[]): unknown {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`no handler for ${channel}`);
  // The first argument of a real `ipcMain.handle` callback is the event.
  return handler(event, ...args);
}

/** Delivers one `ipcMain.on` frame from a fake window, like a renderer send. */
function send(channel: string, senderId: number, payload: unknown): void {
  const listener = listeners.get(channel);
  if (!listener) throw new Error(`no listener for ${channel}`);
  listener({ sender: { id: senderId } }, payload);
}

let recording: Recording;

beforeEach(async () => {
  handlers.clear();
  recording = {
    gitCalls: [],
    checkpointCalls: [],
    officeCalls: [],
    workspaceCalls: [],
    sessionCalls: [],
    sessionRequestCalls: [],
    attachmentCalls: [],
    tuiFocusCalls: [],
    webBounds: [],
  };
  liveTabIds = ["t1"];
  retiredTabIds = new Set();
  closeOperations = new Map();
  heldClose = null;
  releaseHeldClose = null;
  await register(recording);
});

describe("attachment IPC trust boundary", () => {
  it("accepts only the trusted main frame and a live tab", async () => {
    const handler = handlers.get(IPC.attachmentsOpenDraft)!;
    const frame = {};
    const event = { sender: { id: 10, mainFrame: frame }, senderFrame: frame };
    const draftId = "123e4567-e89b-42d3-a456-426614174001";
    await expect(handler(event, "t1", draftId)).resolves.toEqual({
      tabId: "t1",
      draftId: "123e4567-e89b-42d3-a456-426614174000",
      token: "grant",
    });
    expect(recording.attachmentCalls).toEqual([
      { kind: "openDraft", senderId: 10, arg: { tabId: "t1", draftId } },
    ]);
    expect(() => handler(event, "control")).toThrow(/control host/);
    expect(() => handler(event, "missing")).toThrow(/unknown tab/);
    expect(() =>
      handler({ sender: { id: 11, mainFrame: frame }, senderFrame: frame }, "t1"),
    ).toThrow(/untrusted renderer/);
    expect(() => handler({ sender: { id: 10, mainFrame: frame }, senderFrame: {} }, "t1")).toThrow(
      /untrusted renderer/,
    );
    expect(() => handler({}, "t1")).toThrow(/untrusted renderer/);
    expect(recording.attachmentCalls).toHaveLength(1);
  });

  it("closes only an authenticated attachment draft through its dedicated route", async () => {
    const handler = handlers.get(IPC.attachmentsCloseDraft)!;
    const frame = {};
    const event = { sender: { id: 10, mainFrame: frame }, senderFrame: frame };
    const draft = {
      tabId: "t1",
      draftId: "123e4567-e89b-42d3-a456-426614174000",
      token: "123e4567-e89b-42d3-a456-426614174001",
    };
    await expect(handler(event, draft)).resolves.toBeUndefined();
    expect(recording.attachmentCalls).toEqual([{ kind: "closeDraft", senderId: 10, arg: draft }]);
    expect(() => handler({}, draft)).toThrow(/untrusted renderer/);
  });

  it("routes only validated attachment intent through the trusted private delivery channel", async () => {
    const frame = {};
    const event = { sender: { id: 10, mainFrame: frame }, senderFrame: frame };
    const input = {
      draft: {
        tabId: "t1",
        draftId: "123e4567-e89b-42d3-a456-426614174000",
        token: "123e4567-e89b-42d3-a456-426614174001",
      },
      attachmentIds: ["123e4567-e89b-42d3-a456-426614174004"],
      turnId: "123e4567-e89b-42d3-a456-426614174000",
      attemptId: "123e4567-e89b-42d3-a456-426614174005",
      explicitRetry: false,
      text: "please inspect",
    };
    await expect(handlers.get(IPC.attachmentsSubmit)!(event, input)).resolves.toMatchObject({
      outcome: "blocked",
      reasons: ["busy"],
    });
    expect(recording.attachmentCalls).toEqual([
      {
        kind: "deliver",
        senderId: 10,
        arg: input,
      },
    ]);
    expect(() =>
      handlers.get(IPC.attachmentsSubmit)!(event, { ...input, path: "C:/secret" }),
    ).toThrow(/invalid delivery request/);
    expect(() => handlers.get(IPC.attachmentsSubmit)!(event, { ...input, text: "\ud800" })).toThrow(
      /invalid delivery request/,
    );
    expect(() => handlers.get(IPC.attachmentsSubmit)!({}, input)).toThrow(/untrusted renderer/);
    expect(recording.attachmentCalls).toHaveLength(1);
  });

  it("forwards a validated attachment status request without reading file content", async () => {
    const frame = { url: "file:///app/index.html" };
    const event = { sender: { id: 10, mainFrame: frame }, senderFrame: frame };
    const input = {
      draft: {
        tabId: "t1",
        draftId: "123e4567-e89b-42d3-a456-426614174000",
        token: "123e4567-e89b-42d3-a456-426614174001",
      },
      text: "please inspect",
      attachmentIds: ["123e4567-e89b-42d3-a456-426614174004"],
    };
    await expect(handlers.get(IPC.attachmentsStatus)!(event, input)).resolves.toMatchObject({
      phase: "none",
    });
    expect(recording.attachmentCalls).toContainEqual({ kind: "status", senderId: 10, arg: input });
    expect(() =>
      handlers.get(IPC.attachmentsStatus)!(event, { ...input, path: "C:/secret" }),
    ).toThrow(/invalid status request/);
    expect(() => handlers.get(IPC.attachmentsStatus)!({}, input)).toThrow(/untrusted renderer/);
  });

  it("does not allow private transfer operations through the generic session request", () => {
    for (const method of [
      "attachments.transfer.begin",
      "attachments.transfer.chunk",
      "attachments.transfer.seal",
      "attachments.transfer.cancel",
    ]) {
      expect(() => invoke(IPC.sessionRequest, { tabId: "t1", method, params: {} })).toThrow(
        /authorized route/,
      );
    }
    expect(recording.sessionCalls).toEqual([]);
  });

  it("does not allow attachment delivery through the generic session request", async () => {
    expect(() =>
      invoke(IPC.sessionRequest, {
        tabId: "t1",
        method: "attachments.prompt",
        params: { version: 1, planId: "forged", turnId: "forged", text: "hello" },
      }),
    ).toThrow(/authorized route/);
    expect(recording.sessionCalls).toEqual([]);
    const ordinary = { tabId: "t1", method: "prompt", params: { message: "hello" } };
    await invoke(IPC.sessionRequest, ordinary);
    expect(recording.sessionCalls).toEqual([{ kind: "request", arg: ordinary }]);
  });

  it("rejects an untrusted frame on every attachment channel", () => {
    for (const key of [
      IPC.attachmentsOpenDraft,
      IPC.attachmentsPick,
      IPC.attachmentsBegin,
      IPC.attachmentsAppend,
      IPC.attachmentsCommit,
      IPC.attachmentsCancel,
      IPC.attachmentsList,
      IPC.attachmentsPreview,
      IPC.attachmentsRemove,
      IPC.attachmentsSubmit,
    ]) {
      expect(() => handlers.get(key)!({}, "t1")).toThrow(/untrusted renderer/);
    }
    expect(recording.attachmentCalls).toEqual([]);
  });
});

describe("office bridge control channels", () => {
  it("forwards connect with the takeover flag", async () => {
    await invoke(IPC.officeBridgeConnect, { tabId: "t1", takeover: true });
    expect(recording.officeCalls).toEqual([{ kind: "connect", tabId: "t1", takeover: true }]);
  });

  it("forwards close and restart", async () => {
    await invoke(IPC.officeBridgeClose, "t1");
    await invoke(IPC.officeBridgeRestart, { tabId: "t1" });
    expect(recording.officeCalls).toEqual([
      { kind: "close", tabId: "t1" },
      { kind: "restart", tabId: "t1", takeover: false },
    ]);
  });

  it("requires a non-empty tab id", () => {
    expect(() => invoke(IPC.officeBridgeConnect, { tabId: "  " })).toThrow(/tab id/);
    expect(() => invoke(IPC.officeBridgeClose, null)).toThrow(/tab id/);
  });

  it("rejects a non-boolean takeover", () => {
    expect(() => invoke(IPC.officeBridgeRestart, { tabId: "t1", takeover: "yes" })).toThrow(
      /takeover must be a boolean/,
    );
  });
});

describe("default project channel", () => {
  it("creates the dated project without renderer input", async () => {
    await expect(invoke(IPC.projectsCreateDefault)).resolves.toEqual({ ok: true });
  });
});

describe("the project-folder allowlist", () => {
  it("accepts a folder the app has open", async () => {
    const snapshot = await invoke(IPC.gitSnapshot, OPEN_PROJECT);
    expect(snapshot).toMatchObject({ projectPath: OPEN_PROJECT });
    expect(recording.gitCalls).toEqual([{ kind: "snapshot", arg: OPEN_PROJECT }]);
  });

  it("accepts a Windows spelling of the same folder", async () => {
    await invoke(IPC.gitSnapshot, "\\work\\app\\");
    expect(recording.gitCalls).toHaveLength(1);
  });

  it("refuses an unknown folder and never reaches the engine", async () => {
    await expect(invoke(IPC.gitSnapshot, "/etc")).rejects.toThrow(/not an open project/);
    expect(recording.gitCalls).toEqual([]);
  });

  it("refuses a traversal path", async () => {
    await expect(invoke(IPC.gitRefresh, "/work/app/../../etc")).rejects.toThrow(
      /not an open project/,
    );
  });

  it("refuses a non-string folder", async () => {
    await expect(invoke(IPC.gitSnapshot, { path: OPEN_PROJECT })).rejects.toThrow(
      /project folder is required/,
    );
  });

  it("resolves the folder before reading the commit context", async () => {
    const context = await invoke(IPC.gitCommitContext, OPEN_PROJECT);
    expect(context).toMatchObject({ projectPath: OPEN_PROJECT });
    expect(recording.gitCalls).toEqual([{ kind: "commit-context", arg: OPEN_PROJECT }]);
  });

  it("refuses an unknown folder for the commit context", async () => {
    await expect(invoke(IPC.gitCommitContext, "/etc")).rejects.toThrow(/not an open project/);
    expect(recording.gitCalls).toEqual([]);
  });

  it("applies the same rule to the checkpoint channels", async () => {
    await expect(invoke(IPC.checkpointsGet, "/etc")).rejects.toThrow(/not an open project/);
    expect(recording.checkpointCalls).toEqual([]);
  });
});

describe("git action validation", () => {
  const actions: GitAction[] = [
    { kind: "stage", paths: ["src/a.ts"] },
    { kind: "commit", message: "feat: x", amend: false },
    { kind: "checkout-branch", branch: "dev" },
  ];

  it.each(actions)("passes a valid $kind action through", async (action) => {
    await invoke(IPC.gitAction, OPEN_PROJECT, action);
    expect(recording.gitCalls.at(-1)).toEqual({ kind: "action", arg: action });
  });

  it("refuses an unknown action kind", async () => {
    await expect(invoke(IPC.gitAction, OPEN_PROJECT, { kind: "rm-rf" })).rejects.toThrow(
      /unsupported action/,
    );
    expect(recording.gitCalls).toEqual([]);
  });

  it("refuses a non-object action", async () => {
    await expect(invoke(IPC.gitAction, OPEN_PROJECT, "commit")).rejects.toThrow(
      /unsupported action/,
    );
  });

  it("refuses a branch name git itself would reject", async () => {
    await expect(
      invoke(IPC.gitAction, OPEN_PROJECT, { kind: "checkout-branch", branch: "..bad" }),
    ).rejects.toThrow(/unsupported action/);
  });

  it("refuses a `..` path inside a stage action", async () => {
    await expect(
      invoke(IPC.gitAction, OPEN_PROJECT, { kind: "stage", paths: ["../outside.txt"] }),
    ).rejects.toThrow(/unsupported action/);
  });

  it("refuses an oversized identity", async () => {
    await expect(
      invoke(IPC.gitAction, OPEN_PROJECT, {
        kind: "set-identity",
        name: "n".repeat(500),
        email: "a@b.c",
      }),
    ).rejects.toThrow(/unsupported action/);
  });
});

describe("checkpoint action validation", () => {
  it("accepts each action in the closed union", async () => {
    await invoke(IPC.checkpointsAction, OPEN_PROJECT, { kind: "create" });
    await invoke(IPC.checkpointsAction, OPEN_PROJECT, { kind: "preview", ref: "a".repeat(40) });
    await invoke(IPC.checkpointsAction, OPEN_PROJECT, {
      kind: "restore",
      ref: "b".repeat(40),
      removeAdded: true,
    });
    await invoke(IPC.checkpointsAction, OPEN_PROJECT, { kind: "prune" });
    await invoke(IPC.checkpointsAction, OPEN_PROJECT, { kind: "usage" });
    expect(recording.checkpointCalls).toHaveLength(5);
  });

  it("refuses a ref that is not a full sha", async () => {
    await expect(
      invoke(IPC.checkpointsAction, OPEN_PROJECT, { kind: "restore", ref: "HEAD~1" }),
    ).rejects.toThrow(/unsupported action/);
    await expect(
      invoke(IPC.checkpointsAction, OPEN_PROJECT, { kind: "preview", ref: "a".repeat(39) }),
    ).rejects.toThrow(/unsupported action/);
  });

  it("refuses a ref that tries to inject an option", async () => {
    await expect(
      invoke(IPC.checkpointsAction, OPEN_PROJECT, { kind: "restore", ref: "--hard" }),
    ).rejects.toThrow(/unsupported action/);
  });

  it("refuses a non-boolean removeAdded", async () => {
    await expect(
      invoke(IPC.checkpointsAction, OPEN_PROJECT, {
        kind: "restore",
        ref: "c".repeat(40),
        removeAdded: "yes",
      }),
    ).rejects.toThrow(/unsupported action/);
  });

  it("refuses an unknown action kind", async () => {
    await expect(
      invoke(IPC.checkpointsAction, OPEN_PROJECT, { kind: "rewind-all" }),
    ).rejects.toThrow(/unsupported action/);
    expect(recording.checkpointCalls).toEqual([]);
  });

  it("drops an over-long label rather than passing it to the store", async () => {
    await invoke(IPC.checkpointsAction, OPEN_PROJECT, { kind: "create", label: "x".repeat(900) });
    const action = recording.checkpointCalls[0]?.arg as CheckpointAction;
    expect(action.kind).toBe("create");
    expect((action as { label?: string }).label?.length).toBe(300);
  });
});

describe("session close/request race channels", () => {
  it("coalesces deferred duplicate closes and settles late closes after retirement", async () => {
    heldClose = new Promise<void>((resolve) => {
      releaseHeldClose = resolve;
    });
    const first = invoke(IPC.sessionClose, "t1") as Promise<SessionTabsEnvelope>;
    expect(liveTabIds).toEqual([]);
    const concurrent = invoke(IPC.sessionClose, "t1") as Promise<SessionTabsEnvelope>;
    const late = invoke(IPC.sessionClose, "t1") as Promise<SessionTabsEnvelope>;
    expect(invoke(IPC.sessionRequest, { tabId: "t1", method: "messages.get" })).toEqual({
      cancelled: { reason: "tab-closed", tabId: "t1" },
    });
    expect(recording.sessionRequestCalls).toEqual([]);
    expect(recording.sessionCalls).toEqual([{ kind: "close", arg: "t1" }]);
    releaseHeldClose?.();
    await expect(Promise.all([first, concurrent, late])).resolves.toEqual([
      { tabs: [], activeTabId: null },
      { tabs: [], activeTabId: null },
      { tabs: [], activeTabId: null },
    ]);
    await expect(invoke(IPC.sessionClose, "t1")).resolves.toEqual({
      tabs: [],
      activeTabId: null,
    });
    expect(recording.sessionCalls).toHaveLength(1);
  });

  it("returns cancellation only for a validated passive request to a retired id", async () => {
    liveTabIds = [];
    retiredTabIds.add("t1");
    expect(invoke(IPC.sessionRequest, { tabId: "t1", method: "messages.get" })).toEqual({
      cancelled: { reason: "tab-closed", tabId: "t1" },
    });
    expect(recording.sessionRequestCalls).toEqual([]);

    await expect(
      Promise.resolve().then(() =>
        invoke(IPC.sessionRequest, { tabId: "made-up", method: "messages.get" }),
      ),
    ).rejects.toThrow(/unknown tab/);
    await expect(
      Promise.resolve().then(() =>
        invoke(IPC.sessionRequest, { tabId: "t1", method: "not.a.method" }),
      ),
    ).rejects.toThrow(/unsupported host method/);
    await expect(
      Promise.resolve().then(() =>
        invoke(IPC.sessionRequest, { tabId: "t1", method: "session.create" }),
      ),
    ).rejects.toThrow(/unknown tab/);
    for (const method of [
      "prompt",
      "contributions.run",
      "composer.transform",
      "composer.cancel",
      "composer.applied",
    ]) {
      await expect(
        Promise.resolve().then(() => invoke(IPC.sessionRequest, { tabId: "t1", method })),
      ).rejects.toThrow(/unknown tab/);
    }
    expect(() => invoke(IPC.sessionActivate, "t1")).toThrow(/unknown tab/);
    expect(() => invoke(IPC.sessionEnsure, "t1")).toThrow(/unknown tab/);
    expect(recording.sessionRequestCalls).toEqual([]);
  });

  it("rejects malformed/control addresses and preserves live/control requests", async () => {
    for (const value of [null, 0, "", undefined]) {
      expect(() => invoke(IPC.sessionClose, value)).toThrow(/tab id/);
      expect(() => invoke(IPC.sessionRequest, { tabId: value, method: "messages.get" })).toThrow(
        /tab id/,
      );
    }
    expect(() => invoke(IPC.sessionClose, "control")).toThrow(/control host/);
    expect(() => invoke(IPC.sessionRequest, { tabId: "control", method: "unsupported" })).toThrow(
      /unsupported host method/,
    );
    await expect(
      invoke(IPC.sessionRequest, { tabId: "t1", method: "messages.get", params: { limit: 3 } }),
    ).resolves.toBeNull();
    await expect(
      invoke(IPC.sessionRequest, { tabId: "control", method: "settings.get" }),
    ).resolves.toBeNull();
    expect(recording.sessionRequestCalls).toEqual([
      { tabId: "t1", method: "messages.get", params: { limit: 3 } },
      { tabId: "control", method: "settings.get", params: undefined },
    ]);
  });

  it("forwards a valid absent close to the service without weakening live-target operations", async () => {
    liveTabIds = [];
    await expect(invoke(IPC.sessionClose, "t1")).resolves.toEqual({ tabs: [], activeTabId: null });
    expect(() => invoke(IPC.sessionActivate, "t1")).toThrow(/unknown tab/);
    expect(() => invoke(IPC.sessionEnsure, "t1")).toThrow(/unknown tab/);
    expect(recording.sessionCalls).toEqual([]);
  });
});

describe("session tab lifecycle channels", () => {
  it("forwards a terminal profile id and rejects it elsewhere", async () => {
    await invoke(IPC.sessionCreate, {
      cwd: OPEN_PROJECT,
      kind: "terminal",
      profileId: "git-bash",
    });
    expect(recording.sessionCalls).toEqual([
      {
        kind: "create",
        arg: { cwd: OPEN_PROJECT, kind: "terminal", profileId: "git-bash" },
      },
    ]);

    expect(() =>
      invoke(IPC.sessionCreate, { cwd: OPEN_PROJECT, kind: "session", profileId: "git-bash" }),
    ).toThrow(/only valid for a terminal/);
    expect(() =>
      invoke(IPC.sessionCreate, { cwd: OPEN_PROJECT, kind: "terminal", profileId: "../x" }),
    ).toThrow(/invalid terminal profile/);
  });

  it("forwards kind-scoped close, project close, pin and retarget", async () => {
    await invoke(IPC.sessionCloseAll, "editor");
    await invoke(IPC.sessionCloseProject, "/work/app/");
    await invoke(IPC.sessionSetPinned, "t1", true);
    await invoke(IPC.sessionRetargetEditor, {
      fromProjectPath: "/work/app",
      fromPath: "src",
      toProjectPath: "/work/app",
      toPath: "lib",
      kind: "directory",
    });

    expect(recording.sessionCalls).toEqual([
      { kind: "closeAll", arg: "editor" },
      { kind: "closeProject", arg: "/work/app/" },
      { kind: "setPinned", arg: { tabId: "t1", pinned: true } },
      {
        kind: "retargetEditorTabs",
        arg: {
          fromProjectPath: "/work/app",
          fromPath: "src",
          toProjectPath: "/work/app",
          toPath: "lib",
          kind: "directory",
        },
      },
    ]);
  });

  it("rejects malformed session lifecycle input", async () => {
    expect(() => invoke(IPC.sessionCloseAll, "popup")).toThrow(/unsupported tab kind/);
    expect(() => invoke(IPC.sessionCloseProject, "  ")).toThrow(/project folder/);
    expect(() => invoke(IPC.sessionSetPinned, "t1", "yes")).toThrow(/boolean/);
    expect(() =>
      invoke(IPC.sessionRetargetEditor, {
        fromProjectPath: "/work/app",
        fromPath: "../secret",
        toProjectPath: "/work/app",
        toPath: "lib",
        kind: "file",
      }),
    ).toThrow(/project-relative/);
    expect(recording.sessionCalls).toEqual([]);
  });

  it("forwards a visibility push, trimmed and de-duplicated", async () => {
    // The grid's panes are a renderer fact, so the payload is advisory: the
    // handler normalizes it instead of rejecting an odd shape.
    await invoke(IPC.sessionSetVisible, [" t1 ", "t1", "t2"]);
    expect(recording.sessionCalls).toEqual([{ kind: "setVisibleTabs", arg: ["t1", "t2"] }]);
  });

  it("treats a malformed visibility push as nothing visible", async () => {
    await invoke(IPC.sessionSetVisible, "t1");
    await invoke(IPC.sessionSetVisible, null);
    await invoke(IPC.sessionSetVisible, [{ tabId: "t1" }, 42, "", "  "]);
    expect(recording.sessionCalls).toEqual([
      { kind: "setVisibleTabs", arg: [] },
      { kind: "setVisibleTabs", arg: [] },
      { kind: "setVisibleTabs", arg: [] },
    ]);
  });

  it("bounds a visibility push to the largest layout plus the focused tab", async () => {
    const ids = ["a", "b", "c", "d", "e", "f", "g"];
    await invoke(IPC.sessionSetVisible, ids);
    expect(recording.sessionCalls).toEqual([
      { kind: "setVisibleTabs", arg: ["a", "b", "c", "d", "e"] },
    ]);
  });
});

describe("workspace search channel", () => {
  it("resolves the project and forwards the search options", async () => {
    await invoke(IPC.workspaceSearchFiles, {
      projectPath: OPEN_PROJECT,
      query: "2026-11-01",
      includeHidden: true,
      includeIgnored: true,
      limit: 25,
    });
    expect(recording.workspaceCalls).toEqual([
      {
        kind: "search",
        input: {
          projectPath: OPEN_PROJECT,
          query: "2026-11-01",
          includeHidden: true,
          includeIgnored: true,
          limit: 25,
        },
      },
    ]);
  });

  it("defaults the flags when they are omitted", async () => {
    await invoke(IPC.workspaceSearchFiles, { projectPath: OPEN_PROJECT, query: "app" });
    expect(recording.workspaceCalls[0]?.input).toEqual({
      projectPath: OPEN_PROJECT,
      query: "app",
    });
  });

  it("refuses a missing query or an unknown folder", async () => {
    await expect(invoke(IPC.workspaceSearchFiles, { projectPath: OPEN_PROJECT })).rejects.toThrow(
      /search query/,
    );
    await expect(
      invoke(IPC.workspaceSearchFiles, { projectPath: "/etc", query: "app" }),
    ).rejects.toThrow(/not an open project/);
    expect(recording.workspaceCalls).toEqual([]);
  });

  it("refuses an oversized query", async () => {
    await expect(
      invoke(IPC.workspaceSearchFiles, {
        projectPath: OPEN_PROJECT,
        query: "x".repeat(513),
      }),
    ).rejects.toThrow(/too long/);
  });
});

describe("workspace mutation channels", () => {
  it("forwards create, rename and delete after resolving the project", async () => {
    await invoke(IPC.workspaceCreate, {
      projectPath: OPEN_PROJECT,
      path: "src/new.ts",
      kind: "file",
    });
    await invoke(IPC.workspaceRename, {
      projectPath: OPEN_PROJECT,
      path: "src/new.ts",
      toPath: "src/renamed.ts",
    });
    await invoke(IPC.workspaceDelete, { projectPath: OPEN_PROJECT, path: "src/renamed.ts" });

    expect(recording.workspaceCalls).toEqual([
      {
        kind: "create",
        input: { projectPath: OPEN_PROJECT, path: "src/new.ts", kind: "file" },
      },
      {
        kind: "rename",
        input: { projectPath: OPEN_PROJECT, path: "src/new.ts", toPath: "src/renamed.ts" },
      },
      { kind: "delete", input: { projectPath: OPEN_PROJECT, path: "src/renamed.ts" } },
    ]);
  });

  it("resolves both projects for a transfer", async () => {
    await invoke(IPC.workspaceTransfer, {
      sourceProjectPath: OPEN_PROJECT,
      targetProjectPath: OPEN_PROJECT,
      sources: ["a.ts"],
      targetDirectory: "src",
      operation: "copy",
    });
    expect(recording.workspaceCalls).toEqual([
      {
        kind: "transfer",
        input: {
          sourceProjectPath: OPEN_PROJECT,
          targetProjectPath: OPEN_PROJECT,
          sources: ["a.ts"],
          targetDirectory: "src",
          operation: "copy",
        },
      },
    ]);
  });

  it("rejects malformed mutation input before reaching the service", async () => {
    await expect(
      invoke(IPC.workspaceCreate, { projectPath: OPEN_PROJECT, path: "a.ts", kind: "symlink" }),
    ).rejects.toThrow(/file or a directory/);
    await expect(
      invoke(IPC.workspaceRename, { projectPath: OPEN_PROJECT, path: "a.ts" }),
    ).rejects.toThrow(/new path/);
    await expect(
      invoke(IPC.workspaceTransfer, {
        sourceProjectPath: OPEN_PROJECT,
        targetProjectPath: OPEN_PROJECT,
        sources: [],
        targetDirectory: "",
        operation: "copy",
      }),
    ).rejects.toThrow(/at least one/);
    await expect(
      invoke(IPC.workspaceTransfer, {
        sourceProjectPath: OPEN_PROJECT,
        targetProjectPath: "/etc",
        sources: ["a.ts"],
        targetDirectory: "",
        operation: "move",
      }),
    ).rejects.toThrow(/not an open project/);
    expect(recording.workspaceCalls).toEqual([]);
  });
});

describe("extension TUI focus frames", () => {
  it("records the focused tab and clears it when focus leaves", () => {
    send(IPC.tuiFocus, 7, { tabId: "t1", focused: true });
    expect(recording.tuiFocusCalls).toEqual([{ windowId: 7, tabId: "t1" }]);

    send(IPC.tuiFocus, 7, { tabId: "t1", focused: false });
    expect(recording.tuiFocusCalls).toEqual([
      { windowId: 7, tabId: "t1" },
      { windowId: 7, tabId: null },
    ]);
  });

  it("drops a malformed frame instead of clearing another tab", () => {
    const malformed = [
      null,
      {},
      { tabId: "", focused: true },
      { tabId: "t1", focused: "yes" },
      { tabId: 1, focused: true },
      { tabId: "x".repeat(129), focused: true },
    ];
    for (const payload of malformed) send(IPC.tuiFocus, 7, payload);
    expect(recording.tuiFocusCalls).toEqual([]);
  });
});

describe("web:set-bounds conversion", () => {
  const cssBounds = { x: 10.4, y: 20.6, width: 300.2, height: 200.9, visible: false };
  const eventWithZoom = (getZoomFactor: unknown): unknown => ({
    sender: { getZoomFactor: () => getZoomFactor },
  });

  it("converts sanitized CSS pixels to DIP with the sender's zoom", () => {
    const cases = [
      [0.9, { x: 9, y: 19, width: 270, height: 181 }],
      [1, { x: 10, y: 21, width: 300, height: 201 }],
      [2, { x: 20, y: 42, width: 600, height: 402 }],
    ] as const;
    for (const [factor, expected] of cases) {
      expect(invokeWithEvent(eventWithZoom(factor), IPC.webSetBounds, "t1", cssBounds)).toBe(true);
      expect(recording.webBounds.at(-1)).toEqual({
        tabId: "t1",
        bounds: { ...expected, visible: false },
      });
    }
  });

  it("falls back to zoom 1 without a usable sender", () => {
    for (const event of [{}, null, eventWithZoom(Number.NaN)]) {
      expect(invokeWithEvent(event, IPC.webSetBounds, "t1", cssBounds)).toBe(true);
      expect(recording.webBounds.at(-1)?.bounds).toEqual({
        x: 10,
        y: 21,
        width: 300,
        height: 201,
        visible: false,
      });
    }
  });

  it("still refuses a malformed rectangle or an unknown tab", () => {
    expect(() => invokeWithEvent(eventWithZoom(0.9), IPC.webSetBounds, "t1", { x: 0 })).toThrow(
      /bounds rectangle/,
    );
    expect(() =>
      invokeWithEvent(eventWithZoom(0.9), IPC.webSetBounds, "missing", cssBounds),
    ).toThrow();
    expect(recording.webBounds).toEqual([]);
  });
});
