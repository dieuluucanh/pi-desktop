import type { AppInfo, PiDesktopBridge, WebTabOpenInput } from "../../src/shared/ipc";
import type { CreateTabInput } from "../../src/shared/session-ipc";
import type { TerminalCreateInput } from "../../src/shared/terminal-ipc";
import type { TerminalProfileSnapshot } from "../../src/shared/terminal-profiles";
import { HOST_METHODS } from "../../src/shared/host-protocol";
import type { DiagnosticsSnapshot } from "../../src/shared/diagnostics";
import type {
  WebCommand,
  WebNavigationDecision,
  WebNavigationRequest,
  WebTabBounds,
  WebTabState,
} from "../../src/shared/web-tabs";
import type { OfficeSetupView } from "../../src/shared/office-setup";
import type { OfficeDocumentsView } from "../../src/shared/office-documents";
import { emptyIntegrationsState, type IntegrationsState } from "../../src/shared/integrations";
import { DEFAULT_PREFS } from "../../src/shared/prefs";
import type { UiPrefs } from "../../src/shared/prefs";
import { initialUpdateState, type UpdateState } from "../../src/shared/updates";
import {
  emptyGitSnapshot,
  type GitAction,
  type GitActionResult,
  type GitCommitContext,
  type GitCommitEntry,
  type GitDiff,
  type GitLogResult,
  type GitLogTracking,
  type GitSnapshot,
} from "../../src/shared/git";
import {
  emptyCheckpointState,
  type CheckpointActionResult,
  type CheckpointState,
} from "../../src/shared/checkpoints";
import {
  projectNameOf,
  type ProjectRecord,
  type ProjectsSnapshot,
} from "../../src/shared/projects";
import { useAppStore } from "../../src/renderer/src/state/app-store";

/** Shared renderer-test fixtures (plan step 1). */

export function appInfoFixture(overrides: Partial<AppInfo> = {}): AppInfo {
  return {
    name: "Pi Desktop",
    version: "0.0.1",
    electron: "44.4.3",
    chrome: "152.0.0",
    node: "24.21.0",
    platform: "win32",
    arch: "x64",
    isDev: true,
    buildChannel: "dev",
    buildVersion: null,
    buildCommit: null,
    builtAt: null,
    piVersion: null,
    safeMode: false,
    piOffline: false,
    userDataDir: "C:\\state",
    homeDir: "C:\\Users\\test",
    logsDir: "C:\\state\\logs",
    blobCacheDir: "C:\\state\\blobs",
    profileDir: "C:\\Users\\test\\.pi\\agent",
    profileMode: "shared",
    settingsFile: "C:\\Users\\test\\.pi\\agent\\settings.json",
    authFile: "C:\\Users\\test\\.pi\\agent\\auth.json",
    modelsFile: "C:\\Users\\test\\.pi\\agent\\models.json",
    appStateFile: "C:\\state\\app-state.json",
    runtimeSource: "bundled",
    runtimeNodeVersion: "24.21.0",
    runtimeProblems: [],
    hostMethods: [...HOST_METHODS],
    ...overrides,
  };
}

export function officeViewFixture(overrides: Partial<OfficeSetupView> = {}): OfficeSetupView {
  return {
    status: "idle",
    currentStep: null,
    running: false,
    startedAt: null,
    finishedAt: null,
    dryRun: false,
    port: 38617,
    steps: [],
    detection: null,
    bridge: null,
    sideload: null,
    openOffice: null,
    health: null,
    bridgeConnect: null,
    compatibility: null,
    run: null,
    panes: [],
    troubleshooting: [],
    diagnostics: "",
    redactions: 0,
    error: null,
    log: [],
    ...overrides,
  };
}

/** An empty-but-available pane registry (no panes attached). */
export function documentsViewFixture(
  overrides: Partial<OfficeDocumentsView> = {},
): OfficeDocumentsView {
  return {
    available: false,
    configured: false,
    port: 38617,
    status: "unknown",
    serverVersion: null,
    protocolVersion: null,
    catalogVersion: null,
    compatibility: null,
    owner: null,
    manualLifecycle: false,
    panes: [],
    fetchedAt: new Date(0).toISOString(),
    error: null,
    ...overrides,
  };
}

/** A zeroed commit context for the fixture's git fake. */
function emptyGitCommitContext(projectPath: string): GitCommitContext {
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
}

export interface BridgeOptions {
  appInfo?: Partial<AppInfo>;
  prefs?: Partial<UiPrefs>;
  office?: OfficeSetupView;
  documents?: OfficeDocumentsView;
  projects?: ProjectRecord[];
  activeProject?: string | null;
  integrations?: IntegrationsState;
  diagnostics?: Partial<DiagnosticsSnapshot>;
  /** The updater's starting state (plan step 26); defaults to "unsupported". */
  update?: UpdateState;
  /** Source control (git-checkpoint plan step 9). */
  git?: GitSnapshot;
  /** What `git.refresh` answers, so a read-failure retry can recover. */
  gitRefresh?: GitSnapshot | (() => GitSnapshot);
  gitDiff?: GitDiff;
  gitLog?: GitCommitEntry[];
  /** A full log result, for changed/error/restart tests. */
  gitLogResult?: GitLogResult;
  /** Tracking facts the page reports; defaults derive from the snapshot. */
  gitLogTracking?: GitLogTracking;
  gitAction?: GitActionResult | ((action: GitAction) => Promise<GitActionResult>);
  /** HEAD's commit message the amend box prefills from. */
  headMessage?: string | null;
  /** Local branch names the checkout menu offers. */
  branches?: string[];
  /** Folder checkpoints (git-checkpoint plan step 21). */
  checkpoints?: CheckpointState;
  checkpointsAction?: CheckpointActionResult;
  /** Shell profiles the terminal bridge reports. */
  terminalProfiles?: TerminalProfileSnapshot;
  /** The staged diff `git.commitContext` answers with (defaults to empty). */
  gitCommitContext?: GitCommitContext;
  /**
   * Answers a `sessions.request` host call other than the default
   * `session.list`. Every call is recorded on {@link BridgeHandles.hostRequests}.
   */
  hostRequest?: (input: { tabId: string; method: string; params?: unknown }) => unknown;
}

export interface BridgeHandles {
  bridge: PiDesktopBridge;
  prefs: UiPrefs;
  webOpened: WebTabOpenInput[];
  webCommands: Array<{ tabId: string; command: WebCommand }>;
  webBounds: Array<{ tabId: string; bounds: WebTabBounds }>;
  webDecisions: WebNavigationDecision[];
  /** Every `session:set-visible` push, in order (2026-11-03 grid plan). */
  visibleTabPushes: string[][];
  updateCalls: string[];
  /** Every git bridge call, in order, with its payload. */
  gitCalls: Array<{ kind: string; projectPath: string; payload?: unknown }>;
  /** Every terminal:create request, in order. */
  terminalCalls: TerminalCreateInput[];
  /** Every `tui.setFocus` ping, in order. */
  tuiFocusCalls: Array<{ tabId: string; focused: boolean }>;
  emitTuiPaste(tabId: string): void;
  /** Every session:create request, in order. */
  sessionCreateCalls: CreateTabInput[];
  /** Every `sessions.request` host call, in order, with its params. */
  hostRequests: Array<{ tabId: string; method: string; params?: unknown }>;
  checkpointCalls: Array<{ kind: string; projectPath: string; payload?: unknown }>;
  emitCheckpointState: (state: CheckpointState) => void;
  emitWebState(state: WebTabState): void;
  emitWebNavigationRequest(request: WebNavigationRequest): void;
  emitUpdateState(state: UpdateState): void;
  /** Pushes a git snapshot to the renderer, like main's poll would. */
  emitGitSnapshot(snapshot: GitSnapshot): void;
}

/** Installs a `window.pi` stub and returns the prefs store it writes to. */
export function installBridge(options: BridgeOptions = {}): BridgeHandles {
  const prefs: UiPrefs = { ...DEFAULT_PREFS, ...options.prefs };
  const info = appInfoFixture(options.appInfo);
  const view = options.office ?? officeViewFixture();
  const documents = options.documents ?? documentsViewFixture();
  let integrationsState: IntegrationsState = options.integrations ?? emptyIntegrationsState();
  const webStateListeners = new Set<(state: WebTabState) => void>();
  const webNavListeners = new Set<(request: WebNavigationRequest) => void>();
  const webOpened: WebTabOpenInput[] = [];
  const webCommands: Array<{ tabId: string; command: WebCommand }> = [];
  const webBounds: Array<{ tabId: string; bounds: WebTabBounds }> = [];
  const webDecisions: WebNavigationDecision[] = [];
  const visibleTabPushes: string[][] = [];
  const updateListeners = new Set<(state: UpdateState) => void>();
  const updateCalls: string[] = [];
  let updateState: UpdateState = options.update ?? initialUpdateState(false);
  const projectsState: ProjectsSnapshot = {
    projects: options.projects ?? [],
    activeProject: options.activeProject ?? null,
  };
  const diagnosticsView: DiagnosticsSnapshot = {
    ...diagnosticsSnapshot(info),
    ...options.diagnostics,
  };

  const gitListeners = new Set<(snapshot: GitSnapshot) => void>();
  const gitCalls: Array<{ kind: string; projectPath: string; payload?: unknown }> = [];
  const terminalCalls: TerminalCreateInput[] = [];
  const tuiFocusCalls: Array<{ tabId: string; focused: boolean }> = [];
  const tuiPasteListeners = new Set<(tabId: string) => void>();
  const sessionCreateCalls: CreateTabInput[] = [];
  const hostRequests: Array<{ tabId: string; method: string; params?: unknown }> = [];
  const terminalProfiles: TerminalProfileSnapshot = options.terminalProfiles ?? {
    profiles: [],
    defaultProfileId: null,
    problems: [],
  };
  const checkpointCalls: Array<{ kind: string; projectPath: string; payload?: unknown }> = [];
  const checkpointListeners = new Set<(state: CheckpointState) => void>();
  const checkpointValue: CheckpointState =
    options.checkpoints ?? emptyCheckpointState("/work/app", 1_700_000_000_000);
  const checkpointActionResult: CheckpointActionResult = options.checkpointsAction ?? { ok: true };
  const gitSnapshotValue: GitSnapshot = options.git ?? emptyGitSnapshot("/work/app");
  /** The snapshot a refresh answers with; defaults to the seeded one. */
  const nextGitRefresh = (): GitSnapshot =>
    typeof options.gitRefresh === "function"
      ? options.gitRefresh()
      : (options.gitRefresh ?? gitSnapshotValue);
  const gitDiffValue: GitDiff = options.gitDiff ?? {
    scope: "working",
    files: [],
    tooLarge: false,
    truncated: false,
  };
  const gitLogValue: GitCommitEntry[] = options.gitLog ?? [];
  const gitLogTracking: GitLogTracking = options.gitLogTracking ?? {
    headSha: null,
    branchRef: gitSnapshotValue.repo?.branch ? `refs/heads/${gitSnapshotValue.repo.branch}` : null,
    upstream: gitSnapshotValue.repo?.upstream
      ? {
          state: "resolved",
          refname: gitSnapshotValue.repo.upstream.startsWith("refs/")
            ? gitSnapshotValue.repo.upstream
            : `refs/remotes/${gitSnapshotValue.repo.upstream}`,
          sha: "",
        }
      : { state: "none" },
  };
  const gitActionResult: GitActionResult | ((action: GitAction) => Promise<GitActionResult>) =
    options.gitAction ?? { ok: true };
  const gitHeadMessage: string | null = options.headMessage ?? null;
  const gitBranches: string[] = options.branches ?? [];

  const bridge: PiDesktopBridge = {
    getAppInfo: async () => info,
    openExternal: async () => true,
    pickDirectory: async () => null,
    pickFile: async () => null,
    share: {
      session: async () => ({
        ok: true,
        gistUrl: "https://gist.github.com/abc",
        viewerUrl: "https://pi.dev/session/#abc",
      }),
      bugReport: async () => ({ ok: true, path: "/tmp/report.zip", bytes: 10 }),
      exportSanitized: async () => ({ ok: true, path: "/tmp/sanitized.jsonl", bytes: 10 }),
      editor: async () => ({ ok: false, error: "No external editor is configured." }),
    },
    revealPath: async () => true,
    setTitle: async () => true,
    relaunch: async () => true,
    onWindowState: () => () => undefined,
    onMenuCommand: () => () => undefined,
    terminal: {
      create: async (input) => {
        terminalCalls.push(input);
        return { kind: "unavailable", message: "unused", profiles: [] };
      },
      attach: async () => null,
      write: async () => undefined,
      resize: async () => undefined,
      close: async () => false,
      ack: () => undefined,
      list: async () => [],
      profiles: async () => terminalProfiles,
      setFocus: () => undefined,
      onEvent: () => () => undefined,
    },
    tui: {
      setFocus: (tabId, focused) => {
        tuiFocusCalls.push({ tabId, focused });
      },
      onPasteRequest: (listener) => {
        tuiPasteListeners.add(listener);
        return () => tuiPasteListeners.delete(listener);
      },
    },
    prefs: {
      get: async () => ({ ...prefs }),
      set: async (patch) => {
        Object.assign(prefs, patch);
        return { ...prefs };
      },
    },
    sessions: {
      list: async () => ({ tabs: [], activeTabId: null }),
      create: async (input) => {
        sessionCreateCalls.push(input);
        return { tabs: [], activeTabId: null };
      },
      close: async () => ({ tabs: [], activeTabId: null }),
      closeAll: async (kind) => ({
        tabs: useAppStore.getState().tabs.filter((tab) => tab.kind !== kind || tab.pinned === true),
        activeTabId: useAppStore.getState().activeTabId,
      }),
      closeOthers: async () => ({ tabs: [], activeTabId: null }),
      closeProject: async (cwd: string) => ({
        tabs: useAppStore.getState().tabs.filter((tab) => tab.cwd !== cwd),
        activeTabId: useAppStore.getState().activeTabId,
      }),
      setPinned: async (tabId: string, pinned: boolean) => ({
        tabs: useAppStore
          .getState()
          .tabs.map((tab) =>
            tab.id === tabId
              ? pinned
                ? { ...tab, pinned: true }
                : { ...tab, pinned: undefined }
              : tab,
          ),
        activeTabId: useAppStore.getState().activeTabId,
      }),
      retargetEditorTabs: async (input) => ({
        tabs: useAppStore.getState().tabs.map((tab) => {
          if (tab.kind !== "editor" || tab.cwd !== input.fromProjectPath || !tab.filePath) {
            return tab;
          }
          if (tab.filePath !== input.fromPath && !tab.filePath.startsWith(`${input.fromPath}/`)) {
            return tab;
          }
          const suffix = input.kind === "file" ? "" : tab.filePath.slice(input.fromPath.length);
          return { ...tab, cwd: input.toProjectPath, filePath: `${input.toPath}${suffix}` };
        }),
        activeTabId: useAppStore.getState().activeTabId,
      }),
      reorder: async () => ({ tabs: [], activeTabId: null }),
      promoteOfficeHost: async () => ({ tabs: [], activeTabId: null }),
      // `activate` (and `deactivate`) must answer with the *current* tab table:
      // the store applies the response, so an empty envelope would wipe the tabs
      // on any host wake (a keystroke, a click on the composer). Main always
      // publishes its real table here, and so must the fake.
      activate: async (tabId: string) => ({
        tabs: useAppStore.getState().tabs,
        activeTabId: tabId,
      }),
      // Liveness only: never moves the selection in the fake either.
      ensure: async () => ({
        tabs: useAppStore.getState().tabs,
        activeTabId: useAppStore.getState().activeTabId,
      }),
      deactivate: async () => ({ tabs: useAppStore.getState().tabs, activeTabId: null }),
      // Advisory pinning hint (2026-11-03 grid plan): recorded so a test can
      // assert what the renderer told main was on screen.
      setVisibleTabs: async (ids: readonly string[]) => {
        visibleTabPushes.push([...ids]);
      },
      reconcile: async () => ({ tabs: [], activeTabId: null }),
      restore: async () => ({ tabs: [], activeTabId: null }),
      restart: async () => ({ tabs: [], activeTabId: null }),
      stop: async () => ({ tabs: [], activeTabId: null }),
      request: async (input: { tabId: string; method: string; params?: unknown }) => {
        hostRequests.push(input);
        if (input.method === "session.list") {
          return { sessions: [], total: 0, matched: 0, truncated: false, error: null };
        }
        return options.hostRequest?.(input) ?? {};
      },
      deleteSession: async (sessionFile: string) => ({ ok: true, path: sessionFile }),
      onEvent: () => () => undefined,
      onState: () => () => undefined,
      onTabs: () => () => undefined,
    },
    projects: {
      get: async () => ({
        projects: [...projectsState.projects],
        activeProject: projectsState.activeProject,
      }),
      mutate: async (input) => {
        // A small in-memory stand-in for the main-process store, so store tests
        // exercise add/activate/remove without a real app-state.json.
        if (input.action === "add") {
          const existing = projectsState.projects.find((project) => project.path === input.path);
          const record: ProjectRecord = existing ?? {
            path: input.path,
            name: projectNameOf(input.path),
            addedAt: 1,
            lastOpenedAt: 1,
          };
          projectsState.projects = [
            record,
            ...projectsState.projects.filter((project) => project.path !== input.path),
          ];
          projectsState.activeProject = record.path;
        } else if (input.action === "activate") {
          projectsState.activeProject = input.path;
        } else if (input.action === "remove") {
          projectsState.projects = projectsState.projects.filter(
            (project) => project.path !== input.path,
          );
          if (projectsState.activeProject === input.path) {
            projectsState.activeProject = projectsState.projects[0]?.path ?? null;
          }
        }
        return {
          projects: [...projectsState.projects],
          activeProject: projectsState.activeProject,
        };
      },
      create: async () => ({ ok: false, path: null, error: "not configured", ...projectsState }),
      createDefault: async () => {
        // The one-click flow always lands in Documents/Pi-Desktop with a dated
        // folder; tests assert the session opens against this path.
        const path = "C:\\Users\\test\\Documents\\Pi-Desktop\\2026-11-03T10-15-42";
        const record: ProjectRecord = {
          path,
          name: projectNameOf(path),
          addedAt: 1,
          lastOpenedAt: 1,
        };
        projectsState.projects = [
          record,
          ...projectsState.projects.filter((project) => project.path !== path),
        ];
        projectsState.activeProject = path;
        return {
          ok: true,
          path,
          projects: [...projectsState.projects],
          activeProject: path,
        };
      },
      clone: async () => ({ ok: false, path: null, error: "not configured", ...projectsState }),
      action: async () => true,
      setSettings: async (input) => {
        const project = projectsState.projects.find((entry) => entry.path === input.path);
        if (project) {
          if (input.enabled) project.useProjectSettings = true;
          else delete project.useProjectSettings;
        }
        return {
          projects: [...projectsState.projects],
          activeProject: projectsState.activeProject,
          enabled: input.enabled,
          saved: false,
          restored: false,
          keptCurrent: false,
          settingsPath: `${input.path}/.pi/settings.json`,
        };
      },
    },
    office: {
      get: async () => view,
      start: async () => view,
      retry: async () => view,
      cancel: async () => view,
      refreshHealth: async () => view,
      unsideload: async () => view,
      diagnostics: async () => "",
      reveal: async () => true,
      stopRun: async () => ({ ok: true }),
      onState: () => () => undefined,
      documents: async () => documents,
      refreshDocuments: async () => documents,
      onDocuments: () => () => undefined,
      connectBridge: async () => ({ ok: true, reason: "connected" }),
      closeBridge: async () => ({ ok: true, reason: "closed" }),
      restartBridge: async () => ({ ok: true, reason: "connected" }),
    },
    integrations: {
      get: async () => integrationsState,
      recordOffice: async (patch) => {
        integrationsState = {
          office: {
            bridgeInstalledAt:
              "bridgeInstalledAt" in patch
                ? (patch.bridgeInstalledAt ?? null)
                : integrationsState.office.bridgeInstalledAt,
            lastSetupAt:
              "lastSetupAt" in patch
                ? (patch.lastSetupAt ?? null)
                : integrationsState.office.lastSetupAt,
          },
        };
        return integrationsState;
      },
    },
    web: {
      open: async (input) => {
        webOpened.push(input);
        return { tabs: [], activeTabId: null };
      },
      setBounds: async (tabId, bounds) => {
        webBounds.push({ tabId, bounds });
        return true;
      },
      command: async (tabId, command) => {
        webCommands.push({ tabId, command });
        return true;
      },
      decideNavigation: async (decision) => {
        webDecisions.push(decision);
        return true;
      },
      onState: (listener) => {
        webStateListeners.add(listener);
        return () => webStateListeners.delete(listener);
      },
      onNavigationRequest: (listener) => {
        webNavListeners.add(listener);
        return () => webNavListeners.delete(listener);
      },
    },
    diagnostics: {
      get: async () => diagnosticsView,
      export: async () => ({ text: "bundle", redactions: 0, generatedAt: 0 }),
      save: async () => ({ ok: true, path: "C:\\bundle.txt" }),
      record: async () => true,
    },
    updates: {
      get: async () => {
        updateCalls.push("get");
        return updateState;
      },
      check: async () => {
        updateCalls.push("check");
        return updateState;
      },
      download: async () => {
        updateCalls.push("download");
        return updateState;
      },
      clearProblem: async () => {
        updateCalls.push("clearProblem");
        return updateState;
      },
      install: async () => {
        updateCalls.push("install");
        return true;
      },
      onState: (listener) => {
        updateListeners.add(listener);
        return () => updateListeners.delete(listener);
      },
    },
    git: {
      snapshot: async (projectPath) => {
        gitCalls.push({ kind: "snapshot", projectPath });
        return { ...gitSnapshotValue, projectPath };
      },
      refresh: async (projectPath) => {
        gitCalls.push({ kind: "refresh", projectPath });
        return { ...nextGitRefresh(), projectPath };
      },
      watch: async (projectPath, enabled) => {
        gitCalls.push({ kind: "watch", projectPath, payload: enabled });
        return enabled;
      },
      action: async (projectPath, action) => {
        gitCalls.push({ kind: "action", projectPath, payload: action });
        return typeof gitActionResult === "function" ? gitActionResult(action) : gitActionResult;
      },
      diff: async (projectPath, request) => {
        gitCalls.push({ kind: "diff", projectPath, payload: request });
        return gitDiffValue;
      },
      log: async (projectPath, request) => {
        gitCalls.push({ kind: "log", projectPath, payload: request });
        return (
          options.gitLogResult ?? {
            kind: "page" as const,
            entries: gitLogValue,
            hasMore: gitLogValue.length >= 30,
            revision: "a".repeat(32),
            tracking: gitLogTracking,
          }
        );
      },
      headMessage: async (projectPath) => {
        gitCalls.push({ kind: "head-message", projectPath });
        return gitHeadMessage;
      },
      branches: async (projectPath) => {
        gitCalls.push({ kind: "branches", projectPath });
        return gitBranches;
      },
      commitContext: async (projectPath) => {
        gitCalls.push({ kind: "commit-context", projectPath });
        return { ...(options.gitCommitContext ?? emptyGitCommitContext(projectPath)), projectPath };
      },
      onSnapshot: (listener) => {
        gitListeners.add(listener);
        return () => gitListeners.delete(listener);
      },
    },
    checkpoints: {
      get: async (projectPath) => {
        checkpointCalls.push({ kind: "get", projectPath });
        return { ...checkpointValue, projectPath };
      },
      refresh: async (projectPath) => {
        checkpointCalls.push({ kind: "refresh", projectPath });
        return { ...checkpointValue, projectPath };
      },
      action: async (projectPath, action) => {
        checkpointCalls.push({ kind: "action", projectPath, payload: action });
        return checkpointActionResult;
      },
      onState: (listener) => {
        checkpointListeners.add(listener);
        return () => checkpointListeners.delete(listener);
      },
    },
    workspace: {
      listDirectory: async () => ({
        ok: true as const,
        value: { root: "", path: "", entries: [], truncated: false },
      }),
      listFiles: async () => ({
        ok: true as const,
        value: { root: "", files: [], truncated: false },
      }),
      searchFiles: async (input) => ({
        ok: true as const,
        value: {
          root: input.projectPath,
          query: input.query,
          matches: [],
          truncated: false,
          scanned: 0,
        },
      }),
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
      create: async () => ({
        ok: false as const,
        error: { code: "bad_request" as const, message: "not implemented" },
      }),
      rename: async () => ({
        ok: false as const,
        error: { code: "bad_request" as const, message: "not implemented" },
      }),
      delete: async () => ({
        ok: false as const,
        error: { code: "bad_request" as const, message: "not implemented" },
      }),
      transfer: async () => ({
        ok: false as const,
        error: { code: "bad_request" as const, message: "not implemented" },
      }),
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

  (window as unknown as { pi: PiDesktopBridge }).pi = bridge;
  return {
    bridge,
    prefs,
    terminalCalls,
    tuiFocusCalls,
    /** Pushes a menu/context-menu Paste to the focused extension frame. */
    emitTuiPaste: (tabId: string) => {
      for (const listener of tuiPasteListeners) listener(tabId);
    },
    sessionCreateCalls,
    hostRequests,
    gitCalls,
    emitGitSnapshot: (snapshot: GitSnapshot) => {
      for (const listener of gitListeners) listener(snapshot);
    },
    checkpointCalls,
    emitCheckpointState: (state: CheckpointState) => {
      for (const listener of checkpointListeners) listener(state);
    },
    webOpened,
    webCommands,
    webBounds,
    webDecisions,
    visibleTabPushes,
    updateCalls,
    emitWebState: (state) => {
      for (const listener of webStateListeners) listener(state);
    },
    emitWebNavigationRequest: (request) => {
      for (const listener of webNavListeners) listener(request);
    },
    emitUpdateState: (state) => {
      updateState = state;
      for (const listener of updateListeners) listener(state);
    },
  };
}

export function removeBridge(): void {
  delete (window as unknown as { pi?: PiDesktopBridge }).pi;
}

/** A minimal, consistent diagnostics snapshot for renderer tests (plan step 22). */
function diagnosticsSnapshot(info: AppInfo): DiagnosticsSnapshot {
  return {
    generatedAt: 1,
    safeMode: info.safeMode,
    app: {
      name: info.name,
      version: info.version,
      electron: info.electron,
      chrome: info.chrome,
      node: info.node,
      platform: info.platform,
      arch: info.arch,
      isDev: info.isDev,
      buildChannel: info.buildChannel,
      buildVersion: info.buildVersion,
      buildCommit: info.buildCommit,
      builtAt: info.builtAt,
      safeMode: info.safeMode,
    },
    runtime: {
      source: info.runtimeSource,
      nodeVersion: info.runtimeNodeVersion,
      piVersion: info.piVersion,
      problems: info.runtimeProblems,
    },
    paths: {
      userDataDir: info.userDataDir,
      homeDir: info.homeDir,
      logsDir: info.logsDir,
      blobCacheDir: info.blobCacheDir,
      profileDir: info.profileDir,
      settingsFile: info.settingsFile,
      authFile: info.authFile,
      modelsFile: info.modelsFile,
      appStateFile: info.appStateFile,
    },
    hosts: [],
    terminal: { hosts: [] },
    capacity: {
      liveHosts: 0,
      targetHosts: 6,
      ceilingHosts: 8,
      overTarget: false,
      hostRssBytes: 0,
      hostRssLimitBytes: 8_589_934_592,
      overMemory: false,
      openSessions: 0,
      asleepSessions: 0,
      editorTabs: 0,
      visibleSessions: 0,
    },
    memory: {
      budgetBytes: 536_870_912,
      restartBytes: 1_073_741_824,
      totalBytes: 17_179_869_184,
      freeBytes: 8_589_934_592,
    },
    web: { tabs: 0, liveViews: 0, limit: 4, views: [] },
    incidents: [],
    extensionErrors: [],
    office: {
      available: false,
      status: "unreachable",
      port: 38617,
      protocolVersion: null,
      panes: 0,
    },
    environment: {},
    startup: {
      startedAt: 0,
      appReadyAt: null,
      windowInteractiveAt: null,
      sessionReadyAt: null,
      sessionWarm: false,
      appReadyMs: null,
      windowInteractiveMs: null,
      sessionReadyMs: null,
      windowInteractive: {
        label: "Window interactive",
        budgetMs: 2_500,
        actualMs: null,
        status: "unknown",
      },
      sessionReady: {
        label: "Warm session ready",
        budgetMs: 5_000,
        actualMs: null,
        status: "unknown",
      },
      status: "unknown",
    },
    // Source control and folder checkpoints (git-checkpoint plan step 28).
    git: { version: null, repos: [] },
    checkpoints: { root: null, enabled: false, projects: [], runSnapshots: false },
  };
}
