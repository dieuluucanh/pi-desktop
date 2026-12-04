import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { freemem, totalmem } from "node:os";
import { fileURLToPath } from "node:url";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  Menu,
  nativeImage,
  powerMonitor,
  shell,
  webContents,
} from "electron";
import {
  IPC,
  type AppInfo,
  type ProjectOpResponse,
  type SessionDeleteResult,
  type WindowState,
} from "../shared/ipc";
import type { OfficeStopResult } from "../shared/office-bridge";
import type {
  CloneProjectInput,
  CreateProjectInput,
  ProjectActionInput,
  ProjectMutation,
  ProjectOpResult,
} from "../shared/projects";
import type {
  CreateTabInput,
  RetargetEditorTabsInput,
  SessionTabsEnvelope,
  TabKind,
} from "../shared/session-ipc";
import { CONTROL_TAB_ID, isHostBackedTab } from "../shared/session-ipc";
import { HOST_METHODS } from "../shared/host-protocol";
import { menuAcceleratorsFor, resolveDesktopKeymap } from "../shared/desktop-keymap";
import { DEFAULT_ZOOM, clampZoomFactor } from "../shared/zoom";
import { APP_COPYRIGHT, APP_NAME, APP_USER_MODEL_ID, resolveBranding } from "./branding";
import { createAppStore } from "./app-store";
import { createAttachmentStore } from "../attachments/store";
import { prepareDirectAttachment } from "../attachments/prepare";
import {
  isAttachmentId,
  isWellFormedAttachmentText,
  type AttachmentDeliveryRequest,
  type AttachmentPromptResult,
  type AttachmentReason,
  type AttachmentStatusRequest,
  type AttachmentSubmissionStatus,
} from "../shared/attachments";
import { createAttachmentService, type AttachmentService } from "./attachment-service";
import { createAttachmentThumbnailCache } from "./attachment-thumbnails";
import { createHostImageEncoder } from "./attachment-image-host-encoder";
import { createAttachmentDeliveryLeases } from "./attachment-delivery-leases";
import {
  createAttachmentDeliverySubmissionService,
  type AttachmentDeliverySubmissionService,
} from "./attachment-delivery-submission";
import { createNodeAttachmentStoreIo } from "./attachment-store-io";
import { createAttachmentOwnershipReconciler } from "./attachment-ownership";
import {
  createAttachmentConversionStore,
  createNodeConversionStoreIo,
} from "./attachment-conversion-store";
import type { AttachmentConversionStore } from "./attachment-conversion-store";
import { createAttachmentRetention, type AttachmentRetention } from "./attachment-retention";
import { createExtractionSupervisor, type ExtractionSupervisor } from "./extraction-supervisor";
import { createNodeExtractionDeps } from "./extraction-node";
import type {
  AttachmentRetentionClearReport,
  AttachmentStorageReport,
} from "../shared/attachment-storage";
import {
  createAttachmentSubmissionJournal,
  createNodeAttachmentSubmissionJournalIo,
} from "./attachment-submission-journal";
import { stageAttachmentDelivery } from "./attachment-delivery-transfer";
import { parseAttachmentReadinessVerdict } from "./attachment-readiness";
import { resolveAttachmentAvailability } from "./attachment-availability";
import { openSelectedAttachment } from "./attachment-source-io";
import { ATTACHMENT_FILE_DIALOG_FILTERS, pickAttachments } from "./attachment-picker";
import { createNodeFsPort } from "./fs-port";
import { createTerminalLog, type TerminalLog } from "./terminal-log";
import { createHostBuildId } from "./host-build";
import { TerminalHost } from "./terminal-host";
import { createTerminalService, type TerminalService } from "./terminal-service";
import { detectTerminalProfiles } from "./terminal-profiles";
import { DEFAULT_TERMINAL_PREFS, type TerminalPrefs } from "../shared/terminal-prefs";
import { createHostSupervisor } from "./host-supervisor";
import { keepHostAlive } from "./host-policy";
import { createQuitTeardown } from "./lifecycle";
import {
  broadcastToWindows,
  registerIpcHandlers,
  revealPathWithShell,
  sanitizeTitle,
  type IpcAttachmentDeps,
  type IpcSessionDeps,
} from "./ipc";
import { installAppMenu } from "./menu";
import { contextMenuTemplate } from "./context-menu";
import { createCommandRunner } from "./office/exec";
import {
  buildBugReport,
  messagesFromJsonl,
  redactSecrets,
  shareSession,
  summarizeForBugReport,
} from "./share";
import { sanitizeTranscriptJsonl } from "./share-sanitize";
import {
  createAttachmentBundle,
  importAttachmentBundle,
  inspectAttachmentBundle,
} from "./attachment-bundle";
import { attachmentSessionOwner } from "./attachment-ownership";
import { openInExternalEditor } from "./editor";
import { createProjectOps } from "./project-ops";
import { createProjectsService } from "./projects-service";
import { createProjectSettingsService } from "./project-settings-service";
import { createTrustFile } from "./trust-file";
import { createIntegrationsService } from "./integrations-service";
import {
  createSessionService,
  type SessionEmitChannel,
  type SessionService,
} from "./session-service";
import { createWebTabManager } from "./web-tabs";
import { createElectronWebViewHost } from "./web-view-host";
import { isDeletableSessionPath } from "./session-ops";
import { createOfficeSetupService } from "./office/setup-service";
import { bridgeConfiguredInSettings } from "./office/bridge-install";
import { createOfficeDocumentsService } from "./office/documents-service";
import { createOfficeBridgeControl } from "./office/bridge-control";
import { createKillProcess, releasePort } from "./office/port-owner";
import { checkBridgeHealth, createDefaultVerifyDeps } from "./office/verify";
import { createGitPushService } from "./git-service";
import { createCheckpointService } from "./checkpoint-service";
import { createWorkspaceService } from "./workspace-service";
import { createNodeWorkspaceIo } from "./workspace-io";
import { formatWorkspaceText, runFormatterCommand } from "./editor-format";
import { createCheckpointStore } from "../checkpoints/store";
import {
  createNodeCheckpointConfigFs,
  createNodeCheckpointFs,
  createNodeFingerprint,
} from "../checkpoints/fs";
import { projectConfigFromPrefs, readConfig } from "../checkpoints/config";
import { DEFAULT_CHECKPOINT_CONFIG, checkpointsRoot } from "../shared/checkpoints";
import { createNodeGitRunner } from "../git/runner";
import { createGitService } from "../git/service";
import { readUntrackedSource } from "../git/untracked";
import { isGitSnapshotDirty, requireProjectPath } from "../shared/git";
import { createDiagnosticsService } from "./diagnostics-service";
import { createTuiFocusRegistry } from "./tui-focus";
import { createElectronUpdatePort } from "./electron-updater";
import { createUpdateService, type UpdateService } from "./updater";
import { readBuildInfo } from "./build-info";
import {
  autoCheckAllowed,
  inAppUpdatesAllowed,
  initialUpdateState,
  PI_DESKTOP_RELEASES_URL,
  resolveUpdateSupport,
} from "../shared/updates";
import { officeEvidenceLine, type OfficeBridgeEnsureResult } from "../shared/office-setup";
import { PI_OFFICE_BRIDGE } from "../shared/office";
import { officeBridgeCandidateTab, officeBridgeOwnerTab } from "../shared/office-documents";
import { profileModeFromDocument, type ProfileMode } from "../shared/profile";
import {
  isSafeMode,
  resolveAppPaths,
  resolveAppRoots,
  type AppPaths,
  type AppRoots,
} from "./paths";
import { isOfflineEnv, classifyFailure, type DiagnosticsGitInfo } from "../shared/diagnostics";
import type { CheckpointState } from "../shared/checkpoints";
import type { GitSnapshot } from "../shared/git";
import {
  HOST_RSS_TOTAL_SHARE,
  IDLE_HOST_TIMEOUT_MS,
  liveHostBudget,
  hostProcessCeiling,
  createStartupMetrics,
} from "../shared/performance";
import type { DiagnosticsSaveResult } from "../shared/ipc";
import { resolveAppRuntime, resolveWorkflowBundle, type RuntimeResolution } from "./runtime";
import { rendererWindowOptions, sanitizeExternalUrl } from "./security";

/**
 * Electron main process entry.
 *
 * Responsibilities: window lifecycle, the allowlisted IPC surface, app/profile
 * paths, the bundled-runtime resolution and the Office setup service. Tab
 * management, web tabs and the Pi host supervisor are wired in by later steps.
 */

const currentDir = dirname(fileURLToPath(import.meta.url));
const isDev = !app.isPackaged;
const safeMode = isSafeMode();

/**
 * The startup budget (plan step 24), measured from module load to the window's
 * first paint and the first pre-warmed session. The Diagnostics view shows it;
 * the E2E perf test asserts it.
 */
const startup = createStartupMetrics();

// Electron's own state directory can be redirected from the environment. The E2E
// harness needs a guaranteed-private userData (a Chromium switch after the app
// path is not reliably honoured), and it doubles as profile isolation later.
const userDataOverride = process.env.PI_DESKTOP_USER_DATA_DIR?.trim();
if (userDataOverride) app.setPath("userData", userDataOverride);

// Windows groups taskbar buttons and attributes toasts by AppUserModelID. Setting
// the packaged app's id in dev too keeps that identity stable across both, and it
// must happen before the first window exists (plan step 28).
if (process.platform === "win32") app.setAppUserModelId(APP_USER_MODEL_ID);

/**
 * The profile choice lives in app state (plan step 26), but hosts are spawned
 * with a profile at module scope, so it is read once before the paths resolve.
 * A missing or malformed store falls back to the shared profile; the app store
 * itself surfaces the malformed-file error later, and never rewrites it.
 */
function bootstrapProfileMode(appStateFile: string): ProfileMode {
  try {
    return profileModeFromDocument(JSON.parse(readFileSync(appStateFile, "utf8")));
  } catch {
    return "shared";
  }
}

const userDataDir = app.getPath("userData");
const paths: AppPaths = resolveAppPaths({
  userDataDir,
  env: process.env,
  profileMode: bootstrapProfileMode(join(userDataDir, "app-state.json")),
});

// E2E runs print where they landed so a failed launch is diagnosable from the
// harness output (the app is otherwise silent on a successful start).
if (process.env.PI_DESKTOP_E2E === "1") {
  console.error(
    `[pi-desktop] e2e userData=${paths.userData} profile=${paths.profileDir} safeMode=${safeMode}`,
  );
}
const roots: AppRoots = resolveAppRoots({
  isPackaged: app.isPackaged,
  resourcesPath: process.resourcesPath,
  mainDir: currentDir,
});

/**
 * Provenance written by electron-builder's `afterPack` hook. A locally
 * packaged build is still a valid app, but it is not on the update feed: the
 * capability decisions later in this file use `channel` to keep it quiet.
 */
const buildInfo = readBuildInfo({
  isPackaged: app.isPackaged,
  resourcesDir: roots.resourcesDir,
  readTextFile: (file) => {
    try {
      return readFileSync(file, "utf8");
    } catch {
      return null;
    }
  },
  // A dev run has no packaged provenance; the bundled agent version is still
  // readable from the checkout so Diagnostics/About are not blank during dev.
  devPiPackageJson: join(
    app.getAppPath(),
    "node_modules",
    "@earendil-works",
    "pi-coding-agent",
    "package.json",
  ),
});

const runtime: RuntimeResolution = resolveAppRuntime({
  isPackaged: app.isPackaged,
  resourcesPath: roots.resourcesDir,
  appRoot: roots.appRoot,
});

/**
 * Content fingerprint of the host bundle on disk (2026-10-24 stale-host plan).
 * The supervisor stamps each spawn with it and the session service compares it
 * with the running host before trusting completion requests. One provider is
 * shared by both so the comparison is meaningful.
 */
const hostBuildId = createHostBuildId(runtime.piHostPath);

/**
 * The staged Workflow artifact (plan step 27).
 *
 * Main is the only layer that knows the packaged/dev layout (`resources/extensions`
 * vs `out/extensions`), so it resolves the copy **once** and hands the winner to
 * every host as `PI_DESKTOP_WORKFLOW_BUNDLE_DIR`. Both the control host (the
 * Extensions hub) and each session host then register the same named builtin.
 * A missing/invalid stage is not repaired here: nothing is installed, copied or
 * downloaded, and the hosts report why `builtin:workflow` is absent.
 */
const workflowBundle = resolveWorkflowBundle({
  isPackaged: app.isPackaged,
  resourcesPath: roots.resourcesDir,
  appRoot: roots.appRoot,
  env: process.env,
  exists: existsSync,
  readFile: (target) => readFileSync(target, "utf8"),
});
if (!workflowBundle.ok) {
  console.warn(
    `[pi-desktop] bundled Workflow unavailable: ${workflowBundle.problems.join("; ") || workflowBundle.hint}`,
  );
}

/** Where the brand icons are (plan step 28): `resources/branding` or `assets/`. */
const branding = resolveBranding({
  isPackaged: app.isPackaged,
  resourcesPath: roots.resourcesDir,
  appRoot: roots.appRoot,
});

/** The app's own state (tabs, recents, UI preferences) — never Pi state. */
const appState = createAppStore({
  file: paths.appStateFile,
  onError: (error) => {
    console.error("[pi-desktop] app state:", error instanceof Error ? error.message : error);
  },
});

let mainWindow: BrowserWindow | null = null;
/**
 * Which extension TUI tab owns each window's keyboard (2026-11-18 paste plan).
 * The menu and context-menu Paste use it to route the gesture to the renderer
 * instead of the native paste command, which a non-editable frame ignores.
 */
const tuiFocus = createTuiFocusRegistry();

/**
 * Raise the app when a review web tab is opened/activated. The review handoff
 * is the user's requested destination in Desktop; a system browser or another
 * window must not keep the in-app tab behind it.
 */
function focusMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/**
 * Update checking (plan step 26). Created in `whenReady` because resolving the
 * `electron-updater` port is async; null until then, and in a build with no feed.
 */
let updateService: UpdateService | null = null;
let updateCheckTimer: ReturnType<typeof setTimeout> | null = null;

/** The remembered project list (plan step 10): `app-state.json` is its only writer. */
const projectsService = createProjectsService({ store: appState });

/** The per-project settings toggle: snapshots/empties `.pi/settings.json`. */
const projectTrustFile = createTrustFile({
  fs: createNodeFsPort(),
  agentDir: paths.profileDir,
});
const projectSettingsService = createProjectSettingsService({
  fs: createNodeFsPort(),
  store: appState,
  isProjectTrusted: (projectPath) => projectTrustFile.isProjectTrusted(projectPath),
});

/** The app's integration record (plan step 19): consented installs, setup timestamps. */
const integrationsService = createIntegrationsService({ store: appState });

/**
 * The OS Documents folder. Resolved lazily because this module builds
 * `projectOps` before `whenReady`, and `app.getPath` is only reliable after it.
 * Falls back to `<home>/Documents` when Electron cannot resolve the platform
 * folder (a fresh Linux/XDG profile, for example).
 */
function documentsDirectory(): string | null {
  try {
    const documents = app.getPath("documents");
    if (documents.trim().length > 0) return documents;
  } catch {
    // Fall through to the conventional location.
  }
  try {
    return join(app.getPath("home"), "Documents");
  } catch {
    return null;
  }
}

/** Create/clone/reveal/terminal/clipboard for projects (plan step 10). */
const projectOps = createProjectOps({
  fs: createNodeFsPort(),
  runner: createCommandRunner(),
  reveal: revealPathWithShell,
  openTerminal: launchTerminal,
  copyText: async (text) => {
    clipboard.writeText(text);
    return true;
  },
  documentsDir: documentsDirectory,
});

/**
 * Persists a created project and makes it active. A failed op still returns the
 * current list, so the caller can render the error without a second round trip.
 */
const finishProjectOp = async (result: ProjectOpResult): Promise<ProjectOpResponse> => {
  if (!result.ok || !result.path) return { ...result, ...(await projectsService.snapshot()) };
  return {
    ...result,
    ...(await projectsService.mutate({ action: "add", path: result.path })),
  };
};

/** The IPC channel each session push channel maps to. */
const SESSION_CHANNELS: Record<SessionEmitChannel, string> = {
  event: IPC.sessionEvent,
  state: IPC.sessionState,
  tabs: IPC.sessionTabsChanged,
};

// The service is initialized lazily below; tab pushes must not start it.
const attachmentTabReconciler: { current: (ids: readonly string[]) => void } = {
  current: () => {},
};

/**
 * One host process per session tab (plan step 4). Hosts are started by the tab
 * layer (plan step 11); main owns their lifetime so a quit always cleans up.
 */
/**
 * The live bridge owner, read by the supervisor's idle check. The supervisor is
 * constructed before the documents poller, so the lookup is a mutable holder
 * filled in immediately after the poller exists.
 */
const bridgeOwnerSessionId: { current: () => string | null } = {
  current: () => null,
};

/**
 * The active tab, read by the supervisor's idle check. A mutable holder avoids a
 * forward reference to the session service (created just below) and is updated
 * on every tab push.
 */
const activeSessionId: { current: string | null } = { current: null };

/**
 * The tabs the renderer shows — the grid's panes, or the single solo tab
 * (2026-11-03 plan). A mutable holder for the same reason as `activeSessionId`:
 * the supervisor is built before the session service exists. It is filled from
 * the `session:set-visible` push, never from a tab-table publish, because panes
 * are a renderer fact.
 */
const visibleSessionIds: { current: ReadonlySet<string> } = { current: new Set<string>() };

/**
 * Sessions whose Plannotator/web tab is active or visible. The web tab is a view
 * of that session, so its host must be protected like the session tab itself.
 * The closure reads `sessions` after it is initialized; the supervisor only
 * calls it from its own timers.
 */
function linkedWebSessionIds(): ReadonlySet<string> {
  const linked = new Set<string>();
  const active = activeSessionId.current;
  const visible = visibleSessionIds.current;
  for (const tab of sessions?.tabs() ?? []) {
    if (tab.kind !== "web" || !tab.sessionTabId) continue;
    if (tab.id === active || visible.has(tab.id)) linked.add(tab.sessionTabId);
  }
  return linked;
}

/**
 * The soft live-host target for this machine. Total memory is stable for the
 * app's lifetime; the control host is included in the count, and the value is
 * never a hard session limit (see `liveHostBudget`).
 */
const totalMemory = totalmem();
const liveHostTarget = liveHostBudget(totalMemory);
const hostProcessLimit = hostProcessCeiling(totalMemory);
const hostRssLimit = Math.round(totalMemory * HOST_RSS_TOTAL_SHARE);

const hosts = runtime.nodePath
  ? createHostSupervisor({
      nodePath: runtime.nodePath,
      hostPath: runtime.piHostPath,
      binDir: runtime.binDir,
      nodeBinDir: runtime.nodeBinDir,
      logDir: paths.logs,
      blobDir: paths.blobCache,
      backupDir: join(paths.userData, "backups"),
      profileDir: paths.profileDir,
      ...(runtime.npmCliPath ? { npmCliPath: runtime.npmCliPath } : {}),
      // The real Pi CLI child agents run (Workflow plan step 30). Never the host
      // entry point: that one speaks this app's service protocol.
      ...(runtime.piCliPath ? { piCliPath: runtime.piCliPath } : {}),
      // Safe mode (plan step 22): every host loads no third-party resources and
      // refuses package mutations.
      safeMode,
      // The staged Workflow artifact (plan step 27) → `builtin:workflow` in every
      // host, including the control host the Extensions hub uses.
      ...(workflowBundle.ok ? { workflowBundleDir: workflowBundle.dir } : {}),
      // The same resolved Workflow, injected into child CLI runs so their bash
      // gate exists exactly once (Workflow plan step 30).
      ...(workflowBundle.ok && workflowBundle.entryPath
        ? { workflowBundleEntry: workflowBundle.entryPath }
        : {}),
      // The running host reports this id in `host.hello`; a later rebuild makes
      // it differ from the file on disk (2026-10-24 stale-host plan).
      hostBuildId,
      // The soft target parks idle sessions before spawning; the hard ceiling is
      // only a protocol/port sanity guard, never a session limit.
      maxHosts: hostProcessLimit,
      // Sleep a session after 15 minutes without real traffic. The active tab,
      // every visible pane, the control host, an Office host and the bridge
      // owner are protected from idle sleep and from the RSS watchdog.
      idleTimeoutMs: IDLE_HOST_TIMEOUT_MS,
      isPinned: (sessionId) =>
        keepHostAlive(sessionId, {
          activeSessionId: activeSessionId.current,
          visibleSessionIds: visibleSessionIds.current,
          bridgeOwnerSessionId: bridgeOwnerSessionId.current(),
          linkedSessionIds: linkedWebSessionIds(),
        }),
      // The bridge owner keeps port 38617 alive; the RSS guard never stops an
      // active/visible host either (it warns instead).
      isBridgeOwner: (sessionId) => bridgeOwnerSessionId.current() === sessionId,
    })
  : null;

/**
 * Frees the Office bridge port before a promoted session binds it
 * (2026-10-30 project-scoped rail plan).
 *
 * Stopping our own host is not enough: an earlier app run, terminal Pi, or an
 * unrelated program can still hold 38617, and the bridge extension would then
 * report `EADDRINUSE` instead of listening. This terminates the holder — never
 * this app's own processes — and verifies the port answers nothing afterwards.
 */
const releaseOfficePort = async (input: {
  port: number;
  ownPids: readonly number[];
}): Promise<{ ok: boolean; detail?: string }> => {
  const runner = createCommandRunner();
  return releasePort(
    { port: input.port, ownPids: input.ownPids, force: true },
    {
      runner,
      kill: createKillProcess(runner),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      probe: async (port) =>
        checkBridgeHealth(createDefaultVerifyDeps(), { port, timeoutMs: 1_500 }),
    },
  );
};

/**
 * The isolated web tabs (plan step 21): one `WebContentsView` per `web` tab,
 * reconciled from the tab table. Created before the session service because that
 * service's tab push is what drives the reconciliation.
 */
const webTabs = createWebTabManager({
  createView: createElectronWebViewHost({ window: () => mainWindow }),
  emitState: (state) => broadcastToWindows(IPC.webState, state),
  emitNavigationRequest: (request) => broadcastToWindows(IPC.webNavigationRequest, request),
  requestClose: (tabId) => {
    // Defer so the adapter finishes dispatching close-requested/destroyed before
    // a publish can synchronously tear the view down from inside the listener
    // (the destroyed fallback is synchronous). A page can ask to close before
    // the session service exists only during shutdown; the guard covers it.
    queueMicrotask(() => {
      void sessions?.closeTab(tabId).catch(() => undefined);
    });
  },
});

/**
 * One terminal service per window (2026-11-05 terminal plan). Terminal tabs are
 * not Pi hosts: they have no session, no Office port and no idle recycling, so
 * they are owned by a separate, lazily created supervisor per window.
 */
const terminalServices = new Map<number, TerminalService>();

/** The prefs the terminal reads synchronously; kept in step with `prefs.set`. */
let terminalPrefs: TerminalPrefs = DEFAULT_TERMINAL_PREFS;

/**
 * Terminal host lines land on the console (dev) and in `<logs>/terminal.log`,
 * which is the only copy a packaged AppImage user can hand to support. Created
 * lazily so it never runs while the app is still resolving its paths.
 */
let terminalLog: TerminalLog | null = null;

function terminalLogPath(): string {
  return join(paths.logs, "terminal.log");
}

function logTerminal(line: string): void {
  console.error(`[terminal] ${line}`);
  terminalLog ??= createTerminalLog({ file: terminalLogPath(), fs: createNodeFsPort() });
  terminalLog.write(line);
}

/**
 * The terminal service for one window, created on first use. The window's
 * WebContents id is the key, so a second window can never address the first
 * window's PTYs and a destroyed window disposes its own host.
 */
function terminalServiceFor(windowId: number): TerminalService {
  const existing = terminalServices.get(windowId);
  if (existing) return existing;
  const contents = webContents.fromId(windowId);
  if (!contents || contents.isDestroyed()) {
    throw new Error("terminal: the window is gone");
  }
  if (!runtime.ok || !runtime.nodePath) {
    throw new Error("The bundled Pi runtime is unavailable, so no terminal can start.");
  }

  const send = (frame: unknown): void => {
    if (!contents.isDestroyed()) contents.send(IPC.terminalEvent, frame);
  };
  const host = new TerminalHost({
    nodePath: runtime.nodePath,
    hostPath: runtime.terminalHostPath,
    cwd: process.cwd(),
    profileDir: paths.profileDir,
    binDir: runtime.binDir,
    nodeBinDir: runtime.nodeBinDir,
    env: process.env,
    log: logTerminal,
    onEvent: send,
    onExit: () => terminalServices.get(windowId)?.handleHostExit(),
  });

  const platform =
    process.platform === "win32" ? "win32" : process.platform === "darwin" ? "darwin" : "linux";
  const service = createTerminalService({
    host,
    tabs: () => sessions?.tabs() ?? [],
    isProjectTrusted: (cwd) => projectTrustFile.isProjectTrusted(cwd),
    preferences: () => ({
      defaultProfile: terminalPrefs.defaultProfile,
      shellPath: terminalPrefs.shellPath,
    }),
    detectProfiles: (preferences) =>
      detectTerminalProfiles({
        platform,
        env: process.env,
        fs: createNodeFsPort(),
        runner: createCommandRunner(),
        preferences,
      }),
    isDirectory: async (path) => (await createNodeFsPort().pathKind(path)) === "directory",
    emit: (frame) => send(frame),
    env: process.env,
    platform: process.platform,
    profileDir: paths.profileDir,
    termProgramVersion: app.getVersion(),
    logFile: terminalLogPath(),
    log: logTerminal,
  });

  terminalServices.set(windowId, service);
  const releaseFocus = (): void => {
    if (process.platform !== "darwin" && !contents.isDestroyed()) {
      contents.setIgnoreMenuShortcuts(false);
    }
  };
  contents.on("blur", releaseFocus);
  contents.once("destroyed", () => {
    terminalServices.delete(windowId);
    void service.dispose().catch(() => undefined);
  });
  return service;
}

/** Kills every window's PTY host before the app exits. */
async function disposeTerminalServices(): Promise<void> {
  const services = [...terminalServices.values()];
  terminalServices.clear();
  await Promise.all(services.map((service) => service.dispose().catch(() => undefined)));
}

/**
 * The session service (plan step 3): the app's only path to a Pi host. It needs a
 * supervisor, so it is absent when the bundled runtime could not be resolved —
 * in which case the renderer gets a precise error instead of a silent no-op.
 */
const sessions: SessionService | null = hosts
  ? createSessionService({
      supervisor: hosts,
      store: appState,
      controlCwd: app.getPath("home"),
      // Compare the running host's build id with the bundle on disk; an idle,
      // stale host is recycled before the next request (2026-10-24 plan).
      hostBuildId,
      // Promotion must really take port 38617, and must never kill a process this
      // app owns: the supervisor stops its own hosts and waits for their exit.
      releaseOfficePort,
      ownPids: () => [
        process.pid,
        ...(hosts?.list() ?? [])
          .map((host) => host.info()?.pids.pid)
          .filter((pid): pid is number => typeof pid === "number"),
      ],
      officeBridgePort: PI_OFFICE_BRIDGE.defaultPort,
      maxLiveHosts: liveHostTarget,
      hostRssLimitBytes: hostRssLimit,
      emit: (channel, payload) => {
        broadcastToWindows(SESSION_CHANNELS[channel], payload);
        if (channel === "tabs") {
          const envelope = payload as SessionTabsEnvelope;
          activeSessionId.current = envelope.activeTabId;
          // The tab table is the web-tab service's reconciliation input: a web
          // tab opened, closed, reordered or restored is reflected in one place.
          webTabs.sync(envelope);
          // And the terminal service's: every close path (close, close-others,
          // close-project, restore) lands here, so a PTY cannot outlive its tab.
          for (const service of terminalServices.values()) service.syncTabs();
          attachmentTabReconciler.current(
            envelope.tabs.filter((tab) => isHostBackedTab(tab.kind)).map((tab) => tab.id),
          );
        }
      },
    })
  : null;

/**
 * The aggregate memory guard. The pre-spawn `makeRoom` keeps the live count
 * bounded; this tick catches the slower case (several moderately large hosts,
 * or a host that grew after its last spawn) without waiting for the user to
 * open another session. It is unref'd so it cannot hold the app open.
 */
const hostReclaimTimer: ReturnType<typeof setInterval> | null = sessions
  ? setInterval(() => {
      if (!sessions) return;
      const capacity = sessions.capacity();
      if (capacity.overTarget || capacity.overMemory) {
        void sessions.reclaimHosts().catch(() => undefined);
      }
    }, 30_000)
  : null;
if (hostReclaimTimer) hostReclaimTimer.unref();
function webTabCwd(explicit?: string): string {
  if (explicit && explicit.length > 0) return explicit;
  const active = sessions?.activeTabId();
  const tab = active ? sessions?.tabs().find((entry) => entry.id === active) : undefined;
  return tab && tab.cwd.length > 0 ? tab.cwd : app.getPath("home");
}

function requireSessions(): SessionService {
  if (!sessions) {
    throw new Error("The bundled Pi runtime is unavailable, so no session can start.");
  }
  return sessions;
}

function isTrustedAttachmentSender(senderId: number): boolean {
  return (
    mainWindow !== null &&
    !mainWindow.isDestroyed() &&
    !mainWindow.webContents.isDestroyed() &&
    mainWindow.webContents.id === senderId
  );
}

interface AttachmentServiceRuntime extends AttachmentService {
  /** Main-only delivery; renderer input is reduced to owner-checked original IDs. */
  submitDelivery(
    input: Parameters<AttachmentDeliverySubmissionService["submit"]>[0],
  ): ReturnType<AttachmentDeliverySubmissionService["submit"]>;
  deliver(senderId: number, input: AttachmentDeliveryRequest): Promise<AttachmentPromptResult>;
  status(senderId: number, input: AttachmentStatusRequest): Promise<AttachmentSubmissionStatus>;
  disposeDelivery(): void;
  /** Main-owned conversion proposals/approvals (plan step 19). */
  conversions: AttachmentConversionStore;
  /** Main-owned recovery/retention policy (plan step 13). */
  retention: AttachmentRetention;
  storage(): Promise<AttachmentStorageReport | null>;
  clearStorage(): Promise<AttachmentRetentionClearReport>;
  bundleExport(
    tabId: string,
    includeObjects: boolean,
  ): Promise<Awaited<ReturnType<typeof createAttachmentBundle>>>;
  bundleImport(
    tabId: string,
    zip: Uint8Array,
  ): Promise<{ originals: number; representations: number }>;
}

/**
 * Trusted product gate, independent of protocol support (plan step 8). Packaged
 * builds stay off until step 16 verifies milestone A; development/tests enable
 * it through `PI_DESKTOP_ATTACHMENTS`, never through renderer readiness.
 */
const attachmentAvailability = resolveAttachmentAvailability({
  packaged: app.isPackaged,
  env: process.env,
});

/**
 * Document extraction is a separate process and a separate release gate (plan
 * step 18). It is created lazily: no worker spawns until a conversion service
 * asks for one. Safe mode hard-disables it; packaged milestone-B builds stay
 * off until their gate is enabled with the trusted environment override.
 */
let extractionSupervisorPromise: Promise<ExtractionSupervisor> | null = null;
function documentExtractionSupervisor(): Promise<ExtractionSupervisor> {
  if (!extractionSupervisorPromise) {
    extractionSupervisorPromise = (async () => {
      if (!runtime.ok || !runtime.nodePath) {
        throw new Error("document extraction requires the bundled Node runtime");
      }
      return createExtractionSupervisor(
        createNodeExtractionDeps({
          nodePath: runtime.nodePath,
          workerPath: runtime.extractionWorkerPath,
          tempRoot: join(paths.userData, "extraction"),
          enabled: !app.isPackaged || process.env.PI_DESKTOP_DOCUMENT_EXTRACTION === "1",
          safeMode,
        }),
      );
    })();
  }
  return extractionSupervisorPromise;
}

let attachmentServicePromise: Promise<AttachmentServiceRuntime> | null = null;
/** Bounded, content-addressed prepared-image thumbnails (never raw originals). */
const attachmentThumbnails = createAttachmentThumbnailCache();
function attachmentService(): Promise<AttachmentServiceRuntime> {
  if (!attachmentServicePromise) {
    attachmentServicePromise = (async () => {
      let canonicalProfile: string;
      try {
        canonicalProfile = await realpath(paths.profileDir);
      } catch {
        throw new Error("attachments: the Pi profile is unavailable");
      }
      const identity =
        process.platform === "win32" ? canonicalProfile.toLowerCase() : canonicalProfile;
      const profile = createHash("sha256").update(identity).digest("hex");
      const store = createAttachmentStore({
        profile,
        io: createNodeAttachmentStoreIo({ root: paths.attachments }),
        newId: randomUUID,
        now: Date.now,
      });
      const journal = createAttachmentSubmissionJournal({
        root: paths.attachments,
        profileKey: profile,
        io: createNodeAttachmentSubmissionJournalIo(),
        now: Date.now,
      });
      const conversions = createAttachmentConversionStore({
        root: paths.attachments,
        profileKey: profile,
        io: createNodeConversionStoreIo(),
        now: Date.now,
      });
      // A restart never resumes an in-flight conversion: stale active jobs are
      // failed and must be requested again explicitly (plan step 19).
      void conversions.reconcile().catch(() => undefined);
      const ownership = createAttachmentOwnershipReconciler({
        store,
        journal,
        profileKey: profile,
        isRetired: (owner) => store.isRetired(owner),
        clearTombstone: (owner) => store.clearTombstone(owner),
        markReconciled: (entry) => journal.markOwnershipReconciled(entry.turnId, entry.attemptId),
        report: (incident) => console.warn(`[attachments] ${incident}`),
      });
      const retention = createAttachmentRetention({
        profileKey: profile,
        store,
        journal,
        ownership,
        now: Date.now,
        report: (incident) => console.warn(`[attachments] ${incident}`),
      });
      // A crash between durable acceptance and promotion is repaired without a
      // host, and never by resending the turn (plan steps 12-13).
      void retention.sweep().catch(() => undefined);
      const service = createAttachmentService({
        store,
        prepareDirect: async (owner, attachmentId, context) => {
          const prepared = await prepareDirectAttachment(
            {
              store,
              encoder: createHostImageEncoder(
                {
                  pin: () => requireSessions().pinSessionHost(context.tabId),
                  newId: randomUUID,
                  sha256: async (bytes) => createHash("sha256").update(bytes).digest("hex"),
                  thumbnails: attachmentThumbnails,
                },
                { tabId: context.tabId, originalId: attachmentId },
              ),
              sha256: async (bytes) => createHash("sha256").update(bytes).digest("hex"),
            },
            owner,
            attachmentId,
          );
          return prepared.status === "ready"
            ? { status: "ready" as const, representationId: prepared.representation.id }
            : { status: "needs_conversion" as const };
        },
        authorize: (senderId, tabId) =>
          isTrustedAttachmentSender(senderId) &&
          (sessions?.tabs().some((tab) => tab.id === tabId && isHostBackedTab(tab.kind)) ?? false),
        imageThumbnail: (representationSha256) => attachmentThumbnails.get(representationSha256),
        evaluateReadiness: async (assets, text, context) => {
          if (!attachmentAvailability.available) {
            return { ok: false as const, reason: "release_unavailable" as const };
          }
          let pin: ReturnType<SessionService["pinSessionHost"]>;
          try {
            pin = requireSessions().pinSessionHost(context.tabId);
          } catch {
            return { ok: false as const, reason: "unavailable" as const };
          }
          try {
            if (!pin.attachmentDelivery.supported) {
              return { ok: false as const, reason: "host_unsupported" as const };
            }
            const raw = await pin.request("attachments.readiness", {
              profileKey: profile,
              text,
              files: assets.map((asset) => ({
                id: asset.id,
                originalKind: asset.originalKind,
                originalBytes: asset.originalBytes,
                modality: asset.modality,
                representationBytes: asset.representationBytes,
                image: asset.image,
              })),
            });
            const verdict = parseAttachmentReadinessVerdict(
              raw,
              assets.map((asset) => asset.id),
            );
            return verdict
              ? { ok: true as const, verdict }
              : { ok: false as const, reason: "unavailable" as const };
          } catch {
            return { ok: false as const, reason: "unavailable" as const };
          } finally {
            pin.release();
          }
        },
        newId: randomUUID,
        now: Date.now,
        createHash: () => {
          const hash = createHash("sha256");
          return {
            update: (bytes) => {
              hash.update(bytes);
            },
            digest: () => hash.digest("hex"),
          };
        },
      });
      const deliveries = createAttachmentDeliveryLeases({
        profileKey: profile,
        drafts: service,
        sessions: { pinSessionHost: (tabId) => requireSessions().pinSessionHost(tabId) },
        store,
        conversions,
        newAuthorityId: randomUUID,
        // Profile paths are fixed for this main-process lifetime.
        profileCurrent: () => true,
        now: Date.now,
        schedule: (delayMs, callback) => {
          const timer = setTimeout(callback, delayMs);
          timer.unref();
          return () => clearTimeout(timer);
        },
        sha256: async (bytes) => createHash("sha256").update(bytes).digest("hex"),
      });
      const submission = createAttachmentDeliverySubmissionService({
        open: (input) => deliveries.open(input),
        stage: (lease) =>
          stageAttachmentDelivery({ pin: lease.hostPin, lease, journal, ownership }),
        closeDraft: (senderId, draft) => service.closeDraft(senderId, draft),
      });
      return Object.assign(service, {
        conversions,
        retention,
        storage: () => retention.report(),
        clearStorage: () => retention.clear(),
        async bundleExport(tabId: string, includeObjects: boolean) {
          const pin = requireSessions().pinSessionHost(tabId);
          try {
            const owner = attachmentSessionOwner(profile, pin.sessionId);
            const assets = await store.list(owner);
            if (assets.length === 0) throw new Error("attachments: no owned files to bundle");
            return await createAttachmentBundle({
              assets,
              read: async (asset) =>
                (await store.readForPreparation(asset.id, owner, asset.size)).bytes,
              includeObjects,
              now: Date.now(),
            });
          } finally {
            pin.release();
          }
        },
        async bundleImport(tabId: string, zip: Uint8Array) {
          const inspection = inspectAttachmentBundle(zip);
          if (!inspection.ok) {
            throw new Error(`attachments: ${inspection.error}`);
          }
          const pin = requireSessions().pinSessionHost(tabId);
          try {
            const owner = attachmentSessionOwner(profile, pin.sessionId);
            return await importAttachmentBundle(store, owner, inspection.bundle);
          } finally {
            pin.release();
          }
        },
        submitDelivery: (input: Parameters<AttachmentDeliverySubmissionService["submit"]>[0]) =>
          submission.submit(input),
        async deliver(
          senderId: number,
          request: AttachmentDeliveryRequest,
        ): Promise<AttachmentPromptResult> {
          const { draft, attachmentIds, turnId, attemptId, explicitRetry, text } = request;
          const blocked = (reason: AttachmentReason): AttachmentPromptResult => ({
            outcome: "blocked",
            reasons: [reason],
            turnId,
            attemptId,
          });
          if (
            !isWellFormedAttachmentText(text) ||
            !isAttachmentId(turnId) ||
            turnId !== draft.draftId ||
            !isAttachmentId(attemptId) ||
            typeof explicitRetry !== "boolean" ||
            !Array.isArray(attachmentIds) ||
            attachmentIds.length === 0 ||
            attachmentIds.some((id) => !isAttachmentId(id))
          ) {
            return blocked("unavailable");
          }
          if (!attachmentAvailability.available) return blocked("release_unavailable");
          let pin: ReturnType<SessionService["pinSessionHost"]> | null = null;
          try {
            pin = requireSessions().pinSessionHost(draft.tabId);
            // Negotiate before any preparation or staging: an old, newer or
            // malformed host gets zero bytes and no legacy text-only fallback.
            if (!pin.attachmentDelivery.supported) return blocked("host_unsupported");
            const prepared = await service.prepareForDelivery(senderId, draft, attachmentIds);
            if ("reasons" in prepared) {
              return {
                outcome: "blocked",
                reasons: prepared.reasons,
                turnId,
                attemptId,
              } satisfies AttachmentPromptResult;
            }
            const rawContext = await pin.request("attachments.context", {});
            if (!rawContext || typeof rawContext !== "object" || Array.isArray(rawContext)) {
              return blocked("unavailable");
            }
            const context = rawContext as Record<string, unknown>;
            if (
              Object.keys(context).length !== 4 ||
              !Object.keys(context).every((key) =>
                ["sessionId", "sessionEpoch", "branchId", "revision"].includes(key),
              ) ||
              context.sessionId !== pin.sessionId ||
              context.sessionEpoch !== pin.sessionEpoch ||
              (context.branchId !== null && typeof context.branchId !== "string") ||
              typeof context.revision !== "string" ||
              context.revision.length === 0
            ) {
              return blocked("unavailable");
            }
            return await submission.submit({
              senderId,
              draft,
              representationIds: prepared.representationIds,
              context: {
                sessionId: pin.sessionId,
                sessionEpoch: pin.sessionEpoch,
                branchId: context.branchId as string | null,
                revision: context.revision,
                isCurrent: () => pin?.isCurrent() === true,
              },
              turnId,
              attemptId,
              text,
              ...(explicitRetry ? { explicitRetry: true } : {}),
            });
          } catch (error) {
            const reason: AttachmentReason =
              error &&
              typeof error === "object" &&
              "code" in error &&
              (error as { code: unknown }).code === "busy"
                ? "busy"
                : "unavailable";
            return blocked(reason);
          } finally {
            pin?.release();
          }
        },
        async status(
          senderId: number,
          request: AttachmentStatusRequest,
        ): Promise<AttachmentSubmissionStatus> {
          service.authorizeDraft(senderId, request.draft);
          const turnId = request.draft.draftId;
          // `list` also normalizes a dispatching record whose owning process is
          // gone into `uncertain`; this process's in-flight set protects live work.
          const entries = await journal.list();
          let entry = entries.filter((candidate) => candidate.turnId === turnId).at(-1) ?? null;
          if (!entry) {
            // A retired terminal attempt keeps its compact status: a missing
            // full record must never look like a fresh draft or disable retry.
            const retired = await journal.findRetired(turnId);
            if (retired) {
              return {
                version: 1,
                phase: retired.state,
                turnId: retired.turnId,
                attemptId: retired.attemptId,
                result: retired.result,
                retryOfAttemptId: retired.retryOfAttemptId,
                textMatches: false,
                filesMatch: false,
                originalIds: [],
                representationIds: [],
                updatedAt: retired.retiredAt,
              };
            }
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
          }
          // Reconcile against durable SDK history when the session host is
          // available. Failure keeps the last durable journal state; it never
          // turns uncertainty into acceptance.
          try {
            const pin = requireSessions().pinSessionHost(entry.scope.tabId);
            try {
              if (pin.sessionId === entry.scope.sessionId) {
                const raw = await pin.request("attachments.submissions.list", {});
                const associations =
                  raw && typeof raw === "object" && !Array.isArray(raw)
                    ? (raw as Record<string, unknown>).associations
                    : undefined;
                if (Array.isArray(associations)) {
                  const reconciled = await journal.reconcile(entry.scope, associations);
                  await ownership.reconcile(reconciled);
                  await ownership.adopt({
                    sessionId: pin.sessionId,
                    branchId: null,
                    associations,
                  });
                  entry = (await journal.get(entry.turnId, entry.attemptId)) ?? entry;
                }
              }
            } finally {
              pin.release();
            }
          } catch {
            // Durable status remains authoritative until a live read succeeds.
          }
          const originalIds = entry.representations.map(
            (representation) => representation.originalId,
          );
          const representationIds = entry.representations.map(
            (representation) => representation.representationId,
          );
          const textDigest = createHash("sha256").update(request.text, "utf8").digest("hex");
          return {
            version: 1,
            phase: entry.state,
            turnId: entry.turnId,
            attemptId: entry.attemptId,
            result: entry.result,
            retryOfAttemptId: entry.retryOfAttemptId,
            textMatches: textDigest === entry.sourceTextSha256,
            filesMatch:
              originalIds.length === request.attachmentIds.length &&
              originalIds.every((id, index) => id === request.attachmentIds[index]),
            originalIds,
            representationIds,
            updatedAt: entry.updatedAt,
          };
        },
        disposeDelivery: () => deliveries.dispose(),
      });
    })().catch((error: unknown) => {
      attachmentServicePromise = null;
      throw error;
    });
  }
  return attachmentServicePromise!;
}

attachmentTabReconciler.current = (ids) => {
  if (attachmentServicePromise) {
    void attachmentServicePromise
      .then((service) => service.reconcileTabs(ids))
      .catch(() => undefined);
  }
};

const attachmentsIpc: IpcAttachmentDeps = {
  isTrustedSender: isTrustedAttachmentSender,
  openDraft: async (senderId, tabId, draftId) =>
    (await attachmentService()).openDraft(senderId, tabId, draftId),
  closeDraft: async (senderId, draft) => (await attachmentService()).closeDraft(senderId, draft),
  pick: async (senderId, draft) => {
    const service = await attachmentService();
    return pickAttachments(
      {
        service,
        select: async () => {
          if (!mainWindow || mainWindow.isDestroyed())
            throw new Error("attachments: window unavailable");
          const result = await dialog.showOpenDialog(mainWindow, {
            title: "Attach files",
            properties: ["openFile", "multiSelections"],
            filters: ATTACHMENT_FILE_DIALOG_FILTERS.map(({ name, extensions }) => ({
              name,
              extensions: [...extensions],
            })),
          });
          return result.canceled ? null : result.filePaths;
        },
        openSelected: openSelectedAttachment,
      },
      senderId,
      draft,
    );
  },
  begin: async (senderId, input) => (await attachmentService()).begin(senderId, input),
  append: async (senderId, draft, token, offset, bytes) =>
    (await attachmentService()).append(senderId, draft, token, offset, bytes),
  commit: async (senderId, draft, token) =>
    (await attachmentService()).commit(senderId, draft, token),
  cancel: async (senderId, draft, token) =>
    (await attachmentService()).cancel(senderId, draft, token),
  list: async (senderId, draft) => (await attachmentService()).list(senderId, draft),
  preview: async (senderId, draft, id, maxBytes) =>
    (await attachmentService()).preview(senderId, draft, id, maxBytes),
  remove: async (senderId, draft, id) => (await attachmentService()).remove(senderId, draft, id),
  deliver: async (senderId, input) => (await attachmentService()).deliver(senderId, input),
  status: async (senderId, input) => (await attachmentService()).status(senderId, input),
  readiness: async (senderId, draft, attachmentIds, text) =>
    (await attachmentService()).readiness(senderId, draft, attachmentIds, text),
  storage: async () => (await attachmentService()).storage(),
  clearStorage: async () => (await attachmentService()).clearStorage(),
  exportBundle: async (_senderId, tabId, includeObjects) => {
    try {
      const bundle = await (await attachmentService()).bundleExport(tabId, includeObjects);
      const { canceled, filePath } = await dialog.showSaveDialog({
        title: "Export attachment bundle",
        defaultPath: `pi-attachments-${new Date().toISOString().slice(0, 10)}.zip`,
        filters: [{ name: "Attachment bundle", extensions: ["zip"] }],
      });
      if (canceled || !filePath) return { ok: false, error: "cancelled" };
      await writeFile(filePath, bundle.zip);
      return {
        ok: true,
        path: filePath,
        assets: bundle.manifest.assets.length,
        objects: bundle.objects,
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
  importBundle: async (_senderId, tabId) => {
    try {
      const picked = await dialog.showOpenDialog({
        title: "Import attachment bundle",
        properties: ["openFile"],
        filters: [{ name: "Attachment bundle", extensions: ["zip"] }],
      });
      const path = picked.canceled ? undefined : picked.filePaths[0];
      if (!path) return { ok: false, error: "cancelled" };
      const zip = new Uint8Array(await readFile(path));
      const result = await (await attachmentService()).bundleImport(tabId, zip);
      return { ok: true, path, ...result };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },
};

/** The validated session surface the IPC layer drives. */
const sessionsIpc: IpcSessionDeps = {
  knownTabIds: () => sessions?.tabs().map((tab) => tab.id) ?? [],
  wasRecentlyClosed: (tabId: string) => sessions?.wasRecentlyClosed(tabId) ?? false,
  list: () => sessions?.envelope() ?? { tabs: [], activeTabId: null },
  create: (input: CreateTabInput) => requireSessions().createTab(input),
  close: (tabId: string) => requireSessions().closeTab(tabId),
  closeAll: (kind: TabKind) => requireSessions().closeAll(kind),
  closeOthers: (tabId: string) => requireSessions().closeOthers(tabId),
  closeProject: (cwd: string) => requireSessions().closeForProject(cwd),
  setPinned: (tabId: string, pinned: boolean) => requireSessions().setPinned(tabId, pinned),
  retargetEditorTabs: (input: RetargetEditorTabsInput) =>
    requireSessions().retargetEditorTabs(input),
  reorder: (tabId: string, toIndex: number) => requireSessions().reorderTab(tabId, toIndex),
  promoteOfficeHost: async (tabId: string) => {
    const envelope = await requireSessions().promoteToOfficeHost(tabId);
    // The promoted host re-binds the bridge asynchronously; probe now so the
    // Documents panel stops saying "waiting" as soon as the port answers.
    void officeDocuments.refresh();
    return envelope;
  },
  activate: async (tabId: string) => {
    const envelope = await requireSessions().activateTab(tabId);
    const tab = envelope.tabs.find((entry) => entry.id === tabId);
    // A review web tab is a handoff destination, not a background utility:
    // raise the app so the user sees the new plan.
    if (tab?.kind === "web" && tab.sessionTabId) focusMainWindow();
    return envelope;
  },
  ensure: (tabId: string) => requireSessions().ensureTab(tabId),
  setVisibleTabs: (ids: readonly string[]) => {
    // Mirror the push into the supervisor's holder before the service stores it:
    // the idle reaper reads the holder on its own timer, so a visible pane must
    // be protected even if the service call below is still in flight.
    visibleSessionIds.current = new Set(ids);
    requireSessions().setVisibleTabs(ids);
  },
  deactivate: () => requireSessions().deactivate(),
  reconcile: () => requireSessions().reconcile(),
  restore: () => requireSessions().restoreTabs(),
  restart: (tabId: string) => requireSessions().restartTab(tabId),
  stop: (tabId: string) => requireSessions().stopTab(tabId),
  request: (input) => requireSessions().request(input.tabId, input.method, input.params),
  deleteSession: deleteSessionFile,
};

/**
 * Deletes a session to the OS trash (plan step 11). The control host resolves
 * the path against Pi's own session index; main then trashes it with a second,
 * path-containment check in between, so only a real session file inside the
 * shared profile can ever reach `shell.trashItem`.
 */
async function deleteSessionFile(sessionFile: string): Promise<SessionDeleteResult> {
  if (!sessions) {
    return {
      ok: false,
      error: "The bundled Pi runtime is unavailable, so sessions cannot be listed.",
    };
  }
  if (!isDeletableSessionPath(sessionFile, paths.profileDir)) {
    return { ok: false, error: "That path is not a session file in the Pi profile." };
  }
  try {
    const resolved = (await sessions.request(CONTROL_TAB_ID, "session.delete", {
      sessionFile,
    })) as { path?: unknown; id?: unknown } | undefined;
    const path = typeof resolved?.path === "string" ? resolved.path : sessionFile;
    if (!isDeletableSessionPath(path, paths.profileDir)) {
      return { ok: false, error: "The host resolved a path outside the Pi profile." };
    }
    const sessionId =
      typeof resolved?.id === "string" && resolved.id.length > 0 ? resolved.id : null;
    let retention: AttachmentRetention | null = null;
    if (sessionId) {
      try {
        retention = (await attachmentService()).retention;
      } catch {
        return {
          ok: false,
          error: "Attachment storage is unavailable, so the session was not deleted.",
        };
      }
      try {
        // Write the 30-day tombstone before the JSONL moves to the trash: a
        // crash after this point leaves recoverable assets, never a missing
        // association with live owners.
        await retention.retireSession(sessionId);
      } catch {
        return {
          ok: false,
          error: "The session's attachment copies could not be secured, so it was not deleted.",
        };
      }
    }
    try {
      await shell.trashItem(path);
    } catch (error) {
      if (retention && sessionId) {
        await retention.restoreSession(sessionId).catch(() => undefined);
      }
      throw error;
    }
    return { ok: true, path };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Only these schemes may be handed to the operating system (plan step 22/23). */
export async function openExternal(rawUrl: unknown): Promise<boolean> {
  const url = sanitizeExternalUrl(rawUrl);
  if (url === null) return false;
  await shell.openExternal(url);
  return true;
}

function currentAppInfo(): AppInfo {
  return {
    name: APP_NAME,
    version: app.getVersion(),
    electron: process.versions.electron ?? "unknown",
    chrome: process.versions.chrome ?? "unknown",
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    isDev,
    buildChannel: buildInfo.channel,
    buildVersion: buildInfo.version,
    buildCommit: buildInfo.commit,
    builtAt: buildInfo.builtAt,
    piVersion: buildInfo.piVersion,
    safeMode,
    piOffline: isOfflineEnv(process.env.PI_OFFLINE),
    userDataDir: paths.userData,
    homeDir: app.getPath("home"),
    logsDir: paths.logs,
    blobCacheDir: paths.blobCache,
    profileDir: paths.profileDir,
    profileMode: paths.profileMode,
    settingsFile: join(paths.profileDir, "settings.json"),
    authFile: join(paths.profileDir, "auth.json"),
    modelsFile: join(paths.profileDir, "models.json"),
    appStateFile: paths.appStateFile,
    runtimeSource: runtime.source,
    runtimeNodeVersion: runtime.nodeVersion,
    runtimeProblems: runtime.problems,
    // A copy of the allowlist this main process was built with. A hot-reloaded
    // renderer uses it to detect a main process that predates a new method.
    hostMethods: [...HOST_METHODS],
  };
}

function windowStateOf(window: BrowserWindow): WindowState {
  return {
    focused: window.isFocused(),
    maximized: window.isMaximized(),
    fullScreen: window.isFullScreen(),
  };
}

/** Opens an external terminal rooted at `path`; the process is detached. */
function launchTerminal(path: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const command =
      process.platform === "win32"
        ? "cmd.exe"
        : process.platform === "darwin"
          ? "open"
          : (process.env.TERMINAL ?? "x-terminal-emulator");
    const args =
      process.platform === "win32"
        ? ["/c", "start", "", "cmd.exe"]
        : process.platform === "darwin"
          ? ["-a", "Terminal", path]
          : [];
    try {
      const child = spawn(command, args, {
        cwd: path,
        detached: true,
        stdio: "ignore",
        windowsHide: false,
      });
      child.on("error", () => resolve(false));
      child.unref();
      resolve(true);
    } catch {
      resolve(false);
    }
  });
}

/** Native folder picker used by “Open project…” (plan step 1). */
async function pickProjectDirectory(): Promise<string | null> {
  const result = await dialog.showOpenDialog({
    title: "Open project folder",
    properties: ["openDirectory", "createDirectory"],
  });
  const first = result.filePaths[0];
  return result.canceled || !first ? null : first;
}

/**
 * The session-JSONL picker (`/import`, plan step 14). Mirrors the folder picker:
 * the renderer supplies only a label and an extension list, never a path.
 */
async function pickSessionFile(options?: {
  title?: string;
  extensions?: string[];
}): Promise<string | null> {
  const extensions = (
    options?.extensions && options.extensions.length > 0 ? options.extensions : ["jsonl"]
  ).map((extension) => extension.replace(/^\./, ""));
  const result = await dialog.showOpenDialog({
    title: options?.title ?? "Import a session",
    properties: ["openFile"],
    filters: [{ name: "Pi session", extensions }],
  });
  const first = result.filePaths[0];
  return result.canceled || !first ? null : first;
}

/** The renderer owns the window title; this bounds and applies it. */
function setWindowTitle(title: unknown): boolean {
  const clean = sanitizeTitle(title);
  if (!clean || !mainWindow || mainWindow.isDestroyed()) return false;
  mainWindow.setTitle(clean);
  return true;
}

/** The renderer owns the zoom preference; main applies it to every window. */
let windowZoomFactor: number = DEFAULT_ZOOM;

function applyZoom(factor: unknown): void {
  windowZoomFactor = clampZoomFactor(factor);
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.setZoomFactor(windowZoomFactor);
  }
}

function createWindow(): BrowserWindow {
  // The window's security posture is declared once in `./security.ts`; the test
  // in `tests/main/security.test.ts` reads those options, so this call site
  // cannot quietly drop `sandbox` or add `nodeIntegration`.
  //
  // macOS ignores a window icon (the bundle's `.icns` owns the Dock), so the path
  // is only supplied elsewhere — one less file read on a platform that would
  // discard it (plan step 28).
  const window = new BrowserWindow(
    rendererWindowOptions(
      join(currentDir, "../preload/index.cjs"),
      process.platform === "darwin" ? undefined : { icon: branding.ico },
      attachmentAvailability.available,
    ),
  );

  window.once("ready-to-show", () => {
    startup.markWindowInteractive();
    window.show();
  });

  // Chromium keeps a per-origin zoom map; without re-applying the stored factor
  // on load a previous session's zoom could win (2026-10-30 zoom plan).
  window.webContents.on("did-finish-load", () => {
    if (!window.isDestroyed()) window.webContents.setZoomFactor(windowZoomFactor);
  });

  const forwardState = (): void => {
    if (!window.isDestroyed()) window.webContents.send(IPC.windowState, windowStateOf(window));
  };
  window.on("focus", forwardState);
  window.on("blur", forwardState);
  window.on("maximize", forwardState);
  window.on("unmaximize", forwardState);
  window.on("enter-full-screen", forwardState);
  window.on("leave-full-screen", forwardState);

  // The app chrome never opens windows itself; anything that wants a browser
  // goes through the OS, and web tabs are created deliberately (plan step 20).
  window.webContents.setWindowOpenHandler(({ url }) => {
    void openExternal(url);
    return { action: "deny" };
  });

  // Electron has no default context menu. The template is pure and tested; this
  // call site only supplies the window's editing commands (2026-10-30 copy plan).
  window.webContents.on("context-menu", (_event, params) => {
    const contents = window.webContents;
    const withContents = (action: () => void): void => {
      if (!window.isDestroyed() && !contents.isDestroyed()) action();
    };
    const template = contextMenuTemplate(
      {
        selectionText: params.selectionText,
        isEditable: params.isEditable,
        canUndo: params.editFlags.canUndo,
        canRedo: params.editFlags.canRedo,
        canCut: params.editFlags.canCut,
        canCopy: params.editFlags.canCopy,
        canPaste: params.editFlags.canPaste,
        canSelectAll: params.editFlags.canSelectAll,
        // Resolved once, at menu-build time: the popup must not lose its target
        // if DOM focus moves while the menu is open.
        tuiTabId: tuiFocus.tabId(window.webContents.id),
      },
      {
        undo: () => withContents(() => contents.undo()),
        redo: () => withContents(() => contents.redo()),
        cut: () => withContents(() => contents.cut()),
        copy: () => withContents(() => contents.copy()),
        paste: () => {
          // `webContents.paste()` is a no-op on the extension frame; ask the
          // renderer that owns the frame to read the clipboard and deliver a
          // bracketed paste (2026-11-18 questionnaire paste plan).
          const tabId = tuiFocus.tabId(window.webContents.id);
          withContents(() => (tabId ? contents.send(IPC.tuiPaste, tabId) : contents.paste()));
        },
        selectAll: () => withContents(() => contents.selectAll()),
      },
    );
    if (template.length === 0) return;
    Menu.buildFromTemplate(template).popup({ window });
  });

  window.on("closed", () => {
    tuiFocus.clear(window.id);
    mainWindow = null;
  });

  const devServerUrl = process.env.ELECTRON_RENDERER_URL;
  if (devServerUrl) {
    void window.loadURL(devServerUrl);
  } else {
    void window.loadFile(join(currentDir, "../renderer/index.html"));
  }

  return window;
}

/** The last evidence line written to the log, so a poll loop does not spam it. */
let lastOfficeEvidence: string | null = null;
/**
 * The stable "the bridge package is configured" fact behind the Documents menu
 * (2026-10-30 rail-headers plan).
 *
 * It is deliberately separate from the live `/health` probe: one failed probe
 * while a promoted host re-binds port 38617 must not remove the menu from the
 * rail. Read once at startup and again whenever the setup wizard reports a
 * bridge install.
 */
let bridgeConfigured = false;
/** The wizard's last bridge-step status, so one install is handled once. */
let lastBridgeStatus: string | null = null;

const officeSetup = createOfficeSetupService({
  agentDir: paths.profileDir,
  cwd: app.getPath("home"),
  manifestPath: roots.manifestPath,
  nodePath: runtime.nodePath,
  npmCliPath: runtime.npmCliPath,
  dryRun: process.env.PI_DESKTOP_OFFICE_DRY_RUN === "1",
  backupDir: join(paths.userData, "backups"),
  // The wizard is explicit: setup asks a Pi session to connect before it opens
  // Office. The implementation is declared below (after the control service)
  // and only runs when the user starts the wizard.
  ensureBridge: ensureOfficeBridge,
  openPath: (target) => shell.openPath(target),
  openExternal: async (url) => {
    // Defence in depth: every other `openExternal` path runs the protocol
    // allowlist, and the Office wizard's URLs are hardcoded today (plan step 27).
    const safe = sanitizeExternalUrl(url);
    if (safe) await shell.openExternal(safe);
  },
  appInfo: {
    name: APP_NAME,
    version: app.getVersion(),
    electron: process.versions.electron ?? null,
    node: process.versions.node,
    chrome: process.versions.chrome ?? null,
    platform: process.platform,
    arch: process.arch,
    osRelease: process.getSystemVersion?.() ?? null,
  },
  onView: (view) => {
    broadcastToWindows(IPC.officeState, view);
    // Keep the evidence trail in the main-process log too (plan step 19): a
    // support log should show what the Integrations card showed. Only on change,
    // so the wizard's poll loop cannot spam it.
    const evidence = officeEvidenceLine(view);
    if (evidence !== lastOfficeEvidence) {
      lastOfficeEvidence = evidence;
      console.log(`[pi-desktop] office: ${evidence}`);
    }
    // A wizard that just installed (or updated) the bridge changes the stable
    // fact the Documents menu is built from, so pick it up without a restart.
    const bridgeStatus = view.bridge?.status ?? null;
    if (bridgeStatus !== lastBridgeStatus) {
      lastBridgeStatus = bridgeStatus;
      if (bridgeStatus !== null && bridgeStatus !== "failed") {
        bridgeConfigured = true;
        void officeDocuments.refresh();
      }
    }
  },
});

/**
 * The live Office pane registry (plan step 20). It polls the bridge's `/health`
 * continuously — the Documents panel, `#` mentions and the office tool cards
 * need it even when the setup wizard is closed.
 */
const officeDocuments = createOfficeDocumentsService({
  // The menu's presence comes from this stable fact, not from one probe
  // (2026-10-30 rail-headers plan).
  configured: () => bridgeConfigured,
  onView: (view) => broadcastToWindows(IPC.officeDocumentsState, view),
});

bridgeOwnerSessionId.current = () => officeDocuments.get().owner?.sessionId ?? null;

/**
 * The on-demand bridge actions. Main owns the sequence (close the old owner,
 * free a foreign port, connect the target) so the renderer never races two
 * commands or kills a process itself.
 */
/**
 * The wizard's bridge step. Prefer the live owner, then an existing office tab,
 * then any non-web session; create one only when the app has none. Never takes
 * over a foreign port silently — the wizard reports the conflict instead.
 */
async function ensureOfficeBridge(): Promise<OfficeBridgeEnsureResult> {
  if (!sessions) {
    return { ok: false, error: "The Pi runtime is unavailable, so no bridge can start." };
  }
  const tabs = sessions.tabs();
  const target = officeBridgeCandidateTab(officeDocuments.get(), tabs);

  let tabId = target?.id ?? null;
  if (tabId === null) {
    try {
      await sessions.createTab({ cwd: app.getPath("home"), kind: "office" });
      tabId = sessions.activeTabId();
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
  if (tabId === null) {
    return { ok: false, error: "Could not open a Pi session for the Office bridge." };
  }

  const result = await officeControl.connect(tabId, { takeover: false });
  if (result.ok) {
    return { ok: true, error: null, detail: `tab ${tabId}` };
  }
  return {
    ok: false,
    error: result.message ?? `Bridge connect failed (${result.reason}).`,
    detail: result.reason,
  };
}

const officeControl = createOfficeBridgeControl({
  tabs: () => sessions?.tabs() ?? [],
  probe: () => officeDocuments.refresh(),
  request: (tabId, method, params) => {
    if (!sessions) {
      return Promise.reject(new Error("The Pi runtime is unavailable, so no bridge can start."));
    }
    return sessions.request(tabId, method, params);
  },
  releasePort: releaseOfficePort,
  ownPids: () => [
    process.pid,
    ...(hosts?.list() ?? [])
      .map((host) => host.info()?.pids.pid)
      .filter((pid): pid is number => typeof pid === "number"),
  ],
});

/**
 * Re-reads the bridge-package fact from the user-scope Pi settings file and asks
 * the registry for one immediate probe, so the renderer sees the new value
 * without waiting out the 5 s poll.
 *
 * A malformed settings file is surfaced, never repaired (AGENTS rule 5). The rail
 * then falls back to the live probe and the office-tab rule, which is a missing
 * menu at worst — never a crash or a rewritten file.
 */
async function refreshBridgeConfigured(): Promise<void> {
  try {
    bridgeConfigured = await bridgeConfiguredInSettings(
      createNodeFsPort(),
      join(paths.profileDir, "settings.json"),
    );
  } catch (error) {
    console.warn(
      `[pi-desktop] could not read the bridge package setting: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    bridgeConfigured = false;
  }
  void officeDocuments.refresh();
}

/**
 * Folder checkpoints (git-checkpoint plan step 20).
 *
 * Declared before the git engine so its `preOpSnapshot` port can be wired at
 * construction: a discard or a branch switch snapshots the folder *first*, and a
 * snapshot that cannot be taken aborts the action instead of being skipped (D11).
 *
 * The store is the shadow-repo engine; this service decides *when* to snapshot.
 * Every platform-shaped fact is a port right here, which is what keeps
 * `checkpoint-service.ts` in `CORE_FILES`:
 *
 *  - `attachedPanes` is the live Office registry — the idle scan only runs while
 *    a document is open, because a tool hook cannot see Word save a file (D15).
 *  - `tabs` is the session table, so the scan never snapshots a folder while the
 *    agent is mid-edit.
 *  - `trash` is `shell.trashItem`, so a `removeAdded` restore stays recoverable.
 */
/**
 * What the rail last saw, for Diagnostics (git-checkpoint plan step 28).
 *
 * Bounded: the map holds the same handful of folders `MAX_GIT_SNAPSHOTS` bounds in
 * the renderer, and a stale entry is overwritten rather than accumulated.
 */
const lastGitSnapshots = new Map<string, GitSnapshot>();
let lastCheckpointState: CheckpointState | null = null;
let gitVersion: string | null = null;
const checkpointRootDir = checkpointsRoot(paths.profileDir);

const checkpointFs = createNodeCheckpointFs();
const checkpointStore = createCheckpointStore({
  runner: createNodeGitRunner(),
  fs: checkpointFs,
  profileDir: paths.profileDir,
  trash: {
    trash: async (target) => {
      try {
        await shell.trashItem(target);
        return true;
      } catch {
        return false;
      }
    },
  },
});

/**
 * Projects the checkpoint preferences to `<profile>/checkpoints/config.json`
 * (D19: **one writer**). Prefs stay the app-owned source; the host-side
 * extension can only read this file, so nothing else may write it.
 */
async function projectCheckpointConfig(prefsValue: unknown): Promise<void> {
  try {
    await projectConfigFromPrefs(
      {
        fs: createNodeCheckpointConfigFs(),
        profileDir: paths.profileDir,
        token: () => String(process.pid),
      },
      prefsValue,
    );
  } catch (error) {
    // A projection failure must not fail the prefs write the user asked for; it
    // is logged (and visible in Diagnostics) and retried on the next change.
    console.warn(
      `[pi-desktop] checkpoint config projection failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

const checkpointService = createCheckpointService({
  store: checkpointStore,
  // The projected file is the one source of truth (D19), so a Settings change
  // applies to the next capture without restarting main.
  config: async () => {
    try {
      return (await readConfig({ fs: checkpointFs, profileDir: paths.profileDir })).config;
    } catch {
      // A malformed file is reported and kept (step 19); the rail falls back to
      // the defaults for this read rather than refusing to open at all.
      return DEFAULT_CHECKPOINT_CONFIG;
    }
  },
  attachedPanes: () => officeDocuments.get().panes,
  tabs: () => sessions?.tabs() ?? [],
  // The folder the bridge's owning session works in. The live owner is
  // `/health.owner.sessionId`; the legacy office-tab fallback lives in the
  // shared projection, so the renderer and main cannot disagree.
  officeHostProjectPath: () => {
    const tab = officeBridgeOwnerTab(officeDocuments.get(), sessions?.tabs() ?? []);
    return tab?.cwd ?? null;
  },
  runSnapshots: () => !safeMode,
  onChange: (state) => {
    lastCheckpointState = state;
    broadcastToWindows(IPC.checkpointsPushed, state);
  },
  safeMode: () => safeMode,
  fingerprint: createNodeFingerprint({ exclude: DEFAULT_CHECKPOINT_CONFIG.exclude }),
});

/**
 * Source control (git-checkpoint plan step 8).
 *
 * `gitEngine` answers git's questions; `gitPush` decides when to ask and pushes
 * a changed snapshot to the rail. The two ports that need the OS live here, in
 * main, because the engine itself must stay Electron- and fs-free:
 * `shell.trashItem` makes an untracked discard recoverable, and a plain `stat`
 * is the folder probe the availability reasons need.
 */
/**
 * One Node filesystem adapter shared by the editor and the untracked-file diff.
 * Both go through the same containment guard and the same binary heuristic, so
 * a new file cannot be text in one view and binary in the other.
 */
const workspaceIo = createNodeWorkspaceIo({
  trash: async (target) => {
    await shell.trashItem(target);
  },
});

const gitEngine = createGitService({
  runner: createNodeGitRunner(),
  pathKind: async (target) => {
    try {
      const info = await stat(target);
      if (info.isDirectory()) return "directory";
      if (info.isFile()) return "file";
      return null;
    } catch {
      // The folder probe's old behaviour: an unreadable path is "no folder".
      return null;
    }
  },
  // The per-work-tree operation probe is separate from the folder probe: a
  // confirmed ENOENT is absence, but a permission/I/O/type surprise must reach
  // the engine as `unknown` so writes fail closed instead of being skipped.
  metadataProbe: async (target) => {
    try {
      const info = await stat(target);
      if (info.isFile()) return "file";
      if (info.isDirectory()) return "directory";
      return "other";
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      // Only a confirmed missing entry is absence. ENOTDIR means a parent is a
      // file (for example a file named `sequencer`), which is malformed
      // metadata, not an absent `sequencer/todo`.
      if (code === "ENOENT") return null;
      if (code === "ENOTDIR") return "other";
      throw error;
    }
  },
  trash: {
    trash: async (target) => {
      try {
        // The OS trash, never a bare delete: a discard must stay recoverable.
        await shell.trashItem(target);
        return true;
      } catch {
        return false;
      }
    },
  },
  // D11: a destructive action snapshots first. A throw aborts the action — a
  // safety snapshot that cannot be taken must not be silently skipped.
  preOpSnapshot: (projectPath, note) => checkpointService.snapshotBefore(projectPath, note),
  // The synthetic untracked diff reuses the editor's reader: containment,
  // binary/UTF-16 detection and the read cap all live in one place.
  readUntrackedFile: (root, path) => readUntrackedSource(workspaceIo, root, path),
});

const gitPush = createGitPushService({
  git: gitEngine,
  // One emission point for both consumers: the renderer's rail and the
  // Diagnostics registry (step 28), so the bundle reports what the rail saw.
  emit: (snapshot) => {
    lastGitSnapshots.set(snapshot.projectPath, snapshot);
    broadcastToWindows(IPC.gitPushed, snapshot);
  },
  isFocused: () => mainWindow?.isFocused() ?? true,
});

/**
 * The workspace file service behind the explorer and editor (2026-11-01
 * plan). The IO adapter is the only Node/fs contact; the shell reveal is an
 * injected port so the service stays Electron-free and unit-testable.
 */
const workspaceService = createWorkspaceService({
  io: workspaceIo,
  backupsDir: paths.editorBackups,
  reveal: (target) => {
    shell.showItemInFolder(target);
    return true;
  },
});

/**
 * The folders a renderer may point git at: every open tab's cwd plus the
 * remembered projects. Rebuilt per request (a cheap set) so opening a project
 * makes it addressable without a restart, and closed so a renderer cannot name a
 * folder the user never opened.
 */
async function resolveGitProjectPath(value: unknown): Promise<string> {
  const known = new Set<string>();
  for (const tab of sessions?.tabs() ?? []) {
    if (tab.cwd) known.add(tab.cwd);
  }
  const state = await appState.read();
  if (state.activeProject) known.add(state.activeProject);
  for (const project of state.projects) known.add(project.path);
  return requireProjectPath([...known], value);
}

/**
 * The app-wide diagnostics service (plan step 22). It reads what already exists —
 * hosts and their logs, incidents, extension errors, the Office probe — and
 * renders the redacted support bundle. `save` lives here because it is the one
 * step that needs Electron's dialog.
 */

/** One repository, flattened for the support bundle. */
function diagnosticRepo(snapshot: GitSnapshot): DiagnosticsGitInfo["repos"][number] {
  return {
    root: snapshot.repo?.root ?? snapshot.projectPath,
    branch: snapshot.repo?.branch ?? null,
    dirty: isGitSnapshotDirty(snapshot),
    lastStatusMs: null,
    // The sentence the rail already showed; `redactSecrets` strips an address
    // out of it before the bundle is written.
    lastError: snapshot.error?.message ?? null,
  };
}

/** `git --version`'s first line, once, in the background. */
async function probeGitVersion(): Promise<void> {
  const result = await createNodeGitRunner().run(process.cwd(), ["--version"], {
    timeoutMs: 5_000,
  });
  // Only the first line matters (`git version 2.x`); the runner returns raw stdout.
  const line = result.stdout.trim().split("\n")[0]?.trim();
  gitVersion = result.code === 0 && line ? line : null;
}

const diagnostics = createDiagnosticsService({
  appInfo: currentAppInfo,
  sessions: sessions
    ? {
        hosts: () => sessions.diagnosticsHosts(),
        incidents: () => sessions.incidents(),
        extensionErrors: () => sessions.extensionErrors(),
        capacity: () => sessions.capacity(),
      }
    : null,
  office: () => {
    const view = officeDocuments.get();
    return {
      available: view.available,
      status: view.status,
      port: view.port,
      protocolVersion: view.protocolVersion,
      panes: view.panes.length,
      ...(view.error ? { error: view.error } : {}),
    };
  },
  officeBundle: async () => officeSetup.diagnostics(),
  startup: () => startup.report(),
  env: process.env,
  // Source control and folder checkpoints (git-checkpoint plan step 28). Both
  // read small registries maintained below, so the bundle reports what the *rail*
  // saw rather than the outcome of a second, differently-timed probe.
  git: () => ({ version: gitVersion, repos: [...lastGitSnapshots.values()].map(diagnosticRepo) }),
  checkpoints: () => ({
    root: checkpointRootDir,
    enabled: lastCheckpointState?.enabled ?? true,
    projects: [],
    runSnapshots: lastCheckpointState?.runSnapshots ?? false,
  }),
  // Machine memory is a system fact, not a policy input (the target uses total
  // RAM); it lets a support bundle distinguish host pressure from an app-wide
  // shortfall. Electron's API is kilobytes; the os fallback is bytes.
  systemMemory: () => {
    const info = process.getSystemMemoryInfo?.();
    if (info) return { totalBytes: info.total * 1024, freeBytes: info.free * 1024 };
    return { totalBytes: totalmem(), freeBytes: freemem() };
  },
  web: () => ({
    tabs: sessions?.tabs().filter((tab) => tab.kind === "web").length ?? 0,
    liveViews: webTabs.liveViewCount(),
    limit: webTabs.webViewLimit(),
    views: webTabs.bounds(),
  }),
  // One entry per window: whether its terminal host is up, what `terminal.info`
  // said about the native module, and the log file a support request should
  // attach (2026-11-08 linux-terminal plan, step 3).
  terminal: () => ({
    hosts: [...terminalServices.entries()].map(([windowId, service]) => {
      const view = service.diagnostics();
      return {
        windowId,
        running: view.host?.running ?? false,
        nodePath: view.host?.nodePath ?? runtime.nodePath ?? "",
        hostPath: view.host?.hostPath ?? runtime.terminalHostPath,
        pty: view.info
          ? { loaded: view.info.pty.loaded, path: view.info.pty.path, error: view.info.pty.error }
          : null,
        lastExit: view.host?.lastExit ?? null,
        lastError: view.host?.lastError ?? null,
        logFile: view.logFile ?? terminalLogPath(),
      };
    }),
  }),
});

/** Asks where to save, then writes the already-redacted bundle. */
async function saveDiagnosticsBundle(): Promise<DiagnosticsSaveResult> {
  const bundle = await diagnostics.exportBundle();
  const { canceled, filePath } = await dialog.showSaveDialog({
    title: "Save diagnostics bundle",
    defaultPath: `pi-desktop-diagnostics-${new Date(bundle.generatedAt).toISOString().slice(0, 10)}.txt`,
    filters: [{ name: "Text", extensions: ["txt"] }],
  });
  if (canceled || !filePath) return { ok: false };
  try {
    await writeFile(filePath, bundle.text, "utf8");
    return { ok: true, path: filePath };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

// Process-level failures are captured before anything else can go wrong, so a
// rejection during startup still shows up in Diagnostics (plan step 22).
process.on("unhandledRejection", (reason) => {
  const message = reason instanceof Error ? reason.message : String(reason);
  const detail = reason instanceof Error ? reason.stack : undefined;
  const kind = classifyFailure(message);
  diagnostics.recordMain(kind === "unknown" ? "unhandled_rejection" : kind, message, detail);
});
process.on("uncaughtException", (error) => {
  diagnostics.recordMain("uncaught_exception", error.message, error.stack);
});

if (!app.requestSingleInstanceLock()) {
  // Another instance owns this userData directory (including a developer's dev
  // window or a stale E2E run). Say so instead of vanishing.
  console.error(`[pi-desktop] another instance owns ${paths.userData}; exiting.`);
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    startup.markAppReady();

    // One-time default-off pass: snapshot/empty any existing project settings
    // document before the first session can read it. A failure is logged and
    // retried on the next launch; the renderer shows the project warning.
    const migration = await projectSettingsService.migrate();
    if (!migration.migrated) {
      console.warn(
        `[pi-desktop] project settings migration: ${migration.errors.join("; ") || "incomplete"}`,
      );
    }

    // Updates (plan step 26): only a packaged build can have a feed, the
    // Electron adapter answers whether `electron-updater` loaded, and the build
    // provenance decides whether this package is local or a released CI build.
    const updateOffline = isOfflineEnv(process.env.PI_OFFLINE);
    // One predicate for the port and the support state: a macOS package that is
    // not signed with a Developer ID can never satisfy Squirrel.Mac's update
    // check, so `electron-updater` is not even constructed there.
    const updateGate = { platform: process.platform, macSigning: buildInfo.macSigning };
    const updatePort =
      app.isPackaged && !safeMode && !updateOffline && inAppUpdatesAllowed(updateGate)
        ? await createElectronUpdatePort()
        : null;
    const updateSupport = resolveUpdateSupport({
      isPackaged: app.isPackaged,
      safeMode,
      offline: updateOffline,
      portAvailable: updatePort !== null,
      ...updateGate,
    });
    const bootstrapPrefs = (await appState.read()).prefs;
    let autoCheckDone = false;
    let lastAutoCheckPref = bootstrapPrefs.updates.autoCheck;
    const cancelAutoCheck = (): void => {
      if (updateCheckTimer) clearTimeout(updateCheckTimer);
      updateCheckTimer = null;
    };
    const scheduleAutoCheck = (autoCheck: boolean): void => {
      if (updateCheckTimer || autoCheckDone) return;
      if (
        !autoCheckAllowed({
          support: updateSupport,
          autoCheck,
          buildChannel: buildInfo.channel,
        })
      ) {
        return;
      }
      updateCheckTimer = setTimeout(() => {
        updateCheckTimer = null;
        autoCheckDone = true;
        void updateService?.check({ automatic: true });
      }, 10_000);
    };
    updateService = createUpdateService({
      port: updatePort,
      supported: updateSupport.supported,
      unsupportedReason: updateSupport.reason,
      currentVersion: app.getVersion(),
      onChange: (state) => broadcastToWindows(IPC.updatesState, state),
    });
    const fallbackUpdateState = () =>
      initialUpdateState(false, {
        unsupportedReason: "updater-unavailable",
        currentVersion: app.getVersion(),
      });

    // Brand identity (plan step 28). On macOS the Dock icon comes from the
    // bundle's `.icns` once packaged, but a dev run has no bundle to read it
    // from, so it is set from the same PNG every time. `applicationIcon` is a
    // linux/win32-only option — macOS takes the about-panel icon from the bundle
    // — and the 512px source is the largest available (Windows would prefer 48,
    // which the set does not carry; the shell scales).
    if (process.platform === "darwin" && app.dock) {
      const dockIcon = nativeImage.createFromPath(branding.png512);
      if (!dockIcon.isEmpty()) app.dock.setIcon(dockIcon);
    }
    app.setAboutPanelOptions({
      applicationName: APP_NAME,
      applicationVersion: app.getVersion(),
      copyright: APP_COPYRIGHT,
      website: PI_DESKTOP_RELEASES_URL,
      ...(process.platform === "darwin" ? {} : { applicationIcon: branding.png512 }),
    });

    // The application menu is the app's command surface; its items never touch
    // windows directly — they forward a MenuCommand to the renderer.
    // Menu accelerators come from the desktop keymap (session-parity plan step
    // 23), so remapping a desktop action moves the menu item too.
    const installMenu = async (): Promise<void> => {
      const { prefs } = await appState.read();
      await installAppMenu({
        appName: APP_NAME,
        isMac: process.platform === "darwin",
        onCommand: (command) => broadcastToWindows(IPC.appMenuCommand, command),
        onOpenExternal: (url) => {
          void openExternal(url);
        },
        accelerators: menuAcceleratorsFor(resolveDesktopKeymap(prefs.desktopKeybindings)),
        onPaste: (contents) => {
          if (!contents || contents.isDestroyed()) return;
          const tabId = tuiFocus.tabId(contents.id);
          if (tabId) contents.send(IPC.tuiPaste, tabId);
          else contents.paste();
        },
      });
    };
    await installMenu();

    registerIpcHandlers({
      appInfo: currentAppInfo,
      openExternal,
      pickDirectory: pickProjectDirectory,
      pickFile: pickSessionFile,
      // `/share`: copy the session JSONL (redacted) into the app's scratch area
      // and upload it as a secret gist (plan step 18).
      shareSession: (sessionFile: unknown) => {
        if (typeof sessionFile !== "string" || sessionFile.length === 0) {
          return Promise.resolve({ ok: false, error: "no_file" });
        }
        return shareSession(
          {
            fs: createNodeFsPort(),
            runner: createCommandRunner(),
            scratchDir: join(paths.userData, "share"),
            env: process.env,
          },
          sessionFile,
        );
      },
      // Ctrl+G's OS-editor path (plan step 21): spawned without a shell and
      // awaited, so a GUI editor that exits immediately still reports honestly.
      openEditor: (draft: unknown, setting: unknown) =>
        openInExternalEditor(
          {
            fs: createNodeFsPort(),
            runner: createCommandRunner(),
            scratchDir: join(paths.userData, "editor"),
            setting: typeof setting === "string" ? setting : null,
            env: process.env,
          },
          typeof draft === "string" ? draft : "",
        ),
      // `/bug`: a local zip; nothing is uploaded from the app (Radius upload is
      // documented as not wired in this build).
      exportSanitizedTranscript: async (sessionFile: string) => {
        if (typeof sessionFile !== "string" || sessionFile.length === 0) {
          return { ok: false, error: "no_file" };
        }
        const raw = await createNodeFsPort().readTextFile(sessionFile);
        if (raw === null || raw.length === 0) return { ok: false, error: "no_file" };
        let sanitized: string;
        try {
          sanitized = redactSecrets(sanitizeTranscriptJsonl(raw).jsonl);
        } catch {
          return {
            ok: false,
            error: "sanitize_failed",
            detail: "The session could not be sanitized safely.",
          };
        }
        const { canceled, filePath } = await dialog.showSaveDialog({
          title: "Export sanitized transcript",
          defaultPath: `pi-session-${new Date().toISOString().slice(0, 10)}-sanitized.jsonl`,
          filters: [{ name: "JSONL (sanitized, not reimportable)", extensions: ["jsonl"] }],
        });
        if (canceled || !filePath) return { ok: false };
        try {
          await writeFile(filePath, sanitized, "utf8");
          return { ok: true, path: filePath, bytes: Buffer.byteLength(sanitized, "utf8") };
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
      },
      shareBugReport: async (input: unknown) => {
        const request = (input ?? {}) as {
          sessionFile?: string | null;
          includeTranscript?: boolean;
          hint?: string | null;
          versions?: Record<string, string | null | undefined>;
          diagnostics?: unknown;
        };
        const fs = createNodeFsPort();
        const raw =
          request.includeTranscript === true &&
          typeof request.sessionFile === "string" &&
          request.sessionFile.length > 0
            ? await fs.readTextFile(request.sessionFile)
            : null;
        let transcript: string | null = null;
        if (raw !== null) {
          try {
            transcript = sanitizeTranscriptJsonl(raw).jsonl;
          } catch {
            return {
              ok: false,
              error: "The session transcript could not be sanitized safely.",
            };
          }
        }
        return buildBugReport(
          {
            fs,
            runner: createCommandRunner(),
            scratchDir: join(paths.userData, "share"),
            env: process.env,
          },
          {
            versions: request.versions ?? {},
            diagnostics: request.diagnostics ?? null,
            transcript,
            transcriptSanitized: true,
            hint: request.hint ?? null,
            // The summary is derived from the same sanitized projection as the
            // attached transcript, before any field reaches the zip.
            summary: summarizeForBugReport(messagesFromJsonl(transcript ?? "")),
          },
        );
      },
      revealPath: revealPathWithShell,
      setTitle: setWindowTitle,
      relaunch: () => {
        // A profile-mode change is applied at the next launch, so the wizard can
        // offer a real restart. `quit` (not `exit`) runs `before-quit`, which
        // flushes the tab table and stops every host.
        app.relaunch();
        app.quit();
        return true;
      },
      prefs: {
        get: async () => (await appState.read()).prefs,
        set: async (patch) => {
          const prefs = await appState.updatePrefs(patch);
          // Terminal preferences are read synchronously when a shell spawns.
          terminalPrefs = prefs.terminal;
          // A desktop-keymap edit rebuilds the menu so its accelerators match
          // the new chords (plan step 23).
          if (patch && typeof patch === "object" && "desktopKeybindings" in patch) {
            void installMenu();
          }
          // D19: prefs are the source, `<profile>/checkpoints/config.json` is the
          // projection the host-side extension can read. Only a patch that
          // actually touches checkpoints rewrites it, so dragging the rail's
          // width does not re-serialize the file on every mouse move.
          if (patch && typeof patch === "object" && "checkpoints" in patch) {
            await projectCheckpointConfig(prefs.checkpoints);
          }
          // Display zoom is a window property, not a renderer style: apply it
          // here so a menu click or the status-bar cluster takes effect at once.
          if (patch && typeof patch === "object" && "zoomFactor" in patch) {
            applyZoom(prefs.zoomFactor);
          }
          // Update checks follow the preference immediately. Turning it off
          // cancels a pending startup timer; turning it on schedules one (but
          // only for a supported, non-local build).
          if (patch && typeof patch === "object" && "updates" in patch) {
            if (!prefs.updates.autoCheck) {
              cancelAutoCheck();
            } else if (!lastAutoCheckPref) {
              autoCheckDone = false;
              scheduleAutoCheck(prefs.updates.autoCheck);
            }
            lastAutoCheckPref = prefs.updates.autoCheck;
          }
          return prefs;
        },
      },
      sessions: sessionsIpc,
      attachments: attachmentsIpc,
      terminal: {
        create: (windowId, input) => terminalServiceFor(windowId).create(input),
        attach: (windowId, terminalId) => terminalServiceFor(windowId).attach(terminalId),
        write: (windowId, terminalId, data) => terminalServiceFor(windowId).write(terminalId, data),
        resize: (windowId, terminalId, cols, rows) =>
          terminalServiceFor(windowId).resize(terminalId, cols, rows),
        close: (windowId, terminalId) => terminalServiceFor(windowId).close(terminalId),
        ack: (windowId, terminalId, bytes) => terminalServiceFor(windowId).ack(terminalId, bytes),
        list: async (windowId) => terminalServiceFor(windowId).list(),
        profiles: (windowId, force) => terminalServiceFor(windowId).profiles(force),
        setFocus: (windowId, focused) => {
          const contents = webContents.fromId(windowId);
          if (!contents || contents.isDestroyed()) return;
          // macOS accelerators are Cmd-based and do not collide with the shell's
          // Ctrl keys; on Windows/Linux the shell must receive Ctrl+N/W/B/G.
          if (process.platform !== "darwin") contents.setIgnoreMenuShortcuts(focused);
        },
      },
      tui: {
        setFocus: (windowId, tabId) => tuiFocus.set(windowId, tabId),
      },
      projects: {
        get: () => projectsService.snapshot(),
        mutate: async (input: ProjectMutation) => {
          // Defense in depth for requirement 3: even a caller that forgets to
          // close the project's tabs first cannot leave orphan tabs behind.
          if (input.action === "remove") await sessions?.closeForProject(input.path);
          return projectsService.mutate(input);
        },
        create: async (input: CreateProjectInput): Promise<ProjectOpResponse> =>
          finishProjectOp(await projectOps.createBlank(input)),
        createDefault: async (): Promise<ProjectOpResponse> =>
          finishProjectOp(await projectOps.createDefault()),
        clone: async (input: CloneProjectInput): Promise<ProjectOpResponse> =>
          finishProjectOp(await projectOps.cloneRepo(input)),
        action: (input: ProjectActionInput) => projectOps.action(input.path, input.action),
        setSettings: (input) => projectSettingsService.setEnabled(input),
      },
      officeSetup,
      integrations: {
        get: () => integrationsService.get(),
        recordOffice: (patch: unknown) => integrationsService.recordOffice(patch),
      },
      // The Office session owns the bridge and the app owns the session, so Stop
      // aborts that session's run — which ends a pane's answer for every bridge
      // version (protocol v3 additionally lets a pane stop its own run).
      officeControl,
      officeRun: {
        stop: async (): Promise<OfficeStopResult> => {
          const view = officeDocuments.get();
          const ownerTab = officeBridgeOwnerTab(view, sessions?.envelope().tabs ?? []);
          const host = ownerTab ? hosts?.get(ownerTab.id) : undefined;
          if (!host) {
            // A terminal/foreign process owns the bridge; the app cannot abort
            // a run it does not host, and saying "idle" would be a lie.
            return { ok: false, reason: view.available && view.owner ? "external" : "idle" };
          }
          try {
            await host.request("abort");
            return { ok: true };
          } catch (error) {
            return {
              ok: false,
              reason: "failed",
              error: error instanceof Error ? error.message : String(error),
            };
          }
        },
      },
      diagnostics: {
        get: () => diagnostics.snapshot(),
        export: () => diagnostics.exportBundle(),
        save: () => saveDiagnosticsBundle(),
        record: (value: unknown) => diagnostics.recordReported(value),
      },
      updates: {
        get: () => updateService?.state() ?? fallbackUpdateState(),
        check: async () => {
          // A user gesture wins over the pending startup check.
          cancelAutoCheck();
          autoCheckDone = true;
          return updateService ? updateService.check() : fallbackUpdateState();
        },
        download: async () => (updateService ? updateService.download() : fallbackUpdateState()),
        install: () => updateService?.install() ?? false,
        clearProblem: () => updateService?.clearProblem() ?? fallbackUpdateState(),
      },
      officeDocuments: {
        get: () => officeDocuments.get(),
        refresh: () => officeDocuments.refresh(),
      },
      git: {
        resolveProjectPath: resolveGitProjectPath,
        snapshot: (projectPath) => gitPush.snapshot(projectPath),
        refresh: (projectPath) => gitPush.refresh(projectPath),
        watch: (projectPath, enabled) => gitPush.watch(projectPath, enabled),
        action: (projectPath, action) => gitPush.action(projectPath, action),
        diff: (projectPath, request) => gitPush.diff(projectPath, request),
        log: (projectPath, request) => gitPush.log(projectPath, request),
        headMessage: (projectPath) => gitPush.headMessage(projectPath),
        branches: (projectPath) => gitPush.branches(projectPath),
        commitContext: (projectPath) => gitPush.commitContext(projectPath),
      },
      checkpoints: {
        // The same folder allowlist the git rail uses: one rule, one place.
        resolveProjectPath: resolveGitProjectPath,
        get: (projectPath) => checkpointService.get(projectPath),
        refresh: (projectPath) => checkpointService.refresh(projectPath),
        action: (projectPath, action) => checkpointService.action(projectPath, action),
      },
      workspace: {
        // One allowlist for git, checkpoints and the explorer: the folder must
        // be an open tab's cwd or a remembered project.
        resolveProjectPath: resolveGitProjectPath,
        listDirectory: (input) => workspaceService.listDirectory(input),
        listFiles: (input) => workspaceService.listFiles(input),
        searchFiles: (input) => workspaceService.searchFiles(input),
        readFile: (input) => workspaceService.readFile(input),
        stat: (input) => workspaceService.stat(input),
        writeFile: (input) => workspaceService.writeFile(input),
        create: (input) => workspaceService.create(input),
        rename: (input) => workspaceService.rename(input),
        delete: (input) => workspaceService.delete(input),
        transfer: (input) => workspaceService.transfer(input),
        reveal: (input) => workspaceService.reveal(input),
        editorConfig: (input) => workspaceService.editorConfig(input),
        readBackup: (tabId) => workspaceService.readBackup(tabId),
        writeBackup: (backup) => workspaceService.writeBackup(backup),
        deleteBackup: (tabId) => workspaceService.deleteBackup(tabId),
        format: async (input) => {
          const prefs = (await appState.read()).prefs.editor;
          const config = await workspaceService.editorConfig({
            projectPath: input.projectPath,
            path: input.path,
          });
          return formatWorkspaceText(input, {
            policy: {
              commandFormattersAllowed: async () => prefs.allowCommandFormatters,
              commandFor: async (languageId) => prefs.formatters[languageId] ?? null,
            },
            editorConfig: async () =>
              config.ok
                ? config.value
                : {
                    indentStyle: "space",
                    indentSize: 2,
                    tabWidth: 2,
                    endOfLine: "lf",
                    insertFinalNewline: true,
                    trimTrailingWhitespace: true,
                  },
            runCommand: runFormatterCommand,
          });
        },
      },
      web: {
        open: async (input) => {
          // Opening the same page twice reuses the tab: a repeated notification
          // (or a double "chat about this") must not spawn a second review view.
          const existing = sessions
            ?.tabs()
            .find((tab) => tab.kind === "web" && tab.url === input.url);
          if (existing) {
            // A reused review URL belongs to the session that just handed it
            // off; the first opener must not keep the link forever. This runs
            // for a background open too, before the early return below.
            if (input.sessionTabId) {
              await requireSessions().linkWebTabSession(existing.id, input.sessionTabId);
            }
            if (input.activate === false) return requireSessions().envelope();
            // Activate first: the tabs emit runs webTabs.sync, which creates a
            // parked view before the reload command runs. Sending reload before
            // the view exists was the round-2 stale-plan bug.
            const envelope = await requireSessions().activateTab(existing.id);
            if (input.reload === true) {
              webTabs.command(existing.id, { command: "reload" });
            }
            focusMainWindow();
            return envelope;
          }
          const envelope = await requireSessions().createTab({
            kind: "web",
            cwd: webTabCwd(input.cwd),
            url: input.url,
            ...(input.sessionTabId ? { sessionTabId: input.sessionTabId } : {}),
            ...(input.activate === false ? { activate: false } : {}),
          });
          if (input.activate !== false) focusMainWindow();
          return envelope;
        },
        setBounds: (tabId, bounds) => {
          webTabs.setBounds(tabId, bounds);
          return true;
        },
        command: (tabId, command) => {
          webTabs.command(tabId, command);
          return true;
        },
        decideNavigation: async (decision) => {
          if (decision.action === "current-tab") {
            return webTabs.navigate(decision.tabId, decision.url);
          }
          if (decision.action === "new-tab") {
            const existing = sessions
              ?.tabs()
              .find((tab) => tab.kind === "web" && tab.url === decision.url);
            if (existing) {
              if (decision.sessionTabId) {
                await requireSessions().linkWebTabSession(existing.id, decision.sessionTabId);
              }
              await requireSessions().activateTab(existing.id);
              return true;
            }
            await requireSessions().createTab({
              kind: "web",
              cwd: webTabCwd(),
              url: decision.url,
              ...(decision.sessionTabId ? { sessionTabId: decision.sessionTabId } : {}),
            });
            return true;
          }
          if (decision.action === "external") return openExternal(decision.url);
          return true;
        },
      },
    });
    // Load the persisted display zoom before the window paints; `applyZoom`
    // after creation covers the already-loaded case and every extra window.
    const startupPrefs = (await appState.read()).prefs;
    terminalPrefs = startupPrefs.terminal;
    windowZoomFactor = clampZoomFactor(startupPrefs.zoomFactor);
    mainWindow = createWindow();
    applyZoom(windowZoomFactor);
    // Check once, unobtrusively, in the background. A user can always ask from
    // Help → Check for Updates; this is the "there is a newer build" path.
    // Local/dev/offline/safe-mode builds are excluded by `autoCheckAllowed`,
    // and the timer is cleared on quit.
    scheduleAutoCheck(lastAutoCheckPref);
    // The registry poll is cheap (one loopback GET) and the panel must reflect a
    // bridge that a terminal Pi session owns, so it runs whenever the app does.
    // Safe mode starts with zero third-party code, so the poll stays off there.
    if (!safeMode) {
      // Read the stable install fact before the first probe, so a restart with a
      // configured bridge paints the Documents menu on the first frame rather
      // than waiting for `/health` to answer.
      await refreshBridgeConfigured();
      officeDocuments.start();
    }
    // Git polling is not third-party code, so it runs in safe mode too; it only
    // costs anything while the rail's Git section is open.
    gitPush.start();
    // The idle scan (D15) only snapshots a folder that has an attached Office
    // pane and an open session, and only every `scanIntervalMs`; the ticker is
    // unref'd so it can never hold the app open.
    checkpointService.start();
    // `git --version`, once, for Diagnostics. A missing git is a normal state
    // (R1), not an error, so the probe is fire-and-forget.
    void probeGitVersion();
    // Project the current checkpoint preferences once at startup, so a profile
    // that has never opened Settings still has a readable `config.json` for the
    // host-side extension (D19: main is the only writer).
    await projectCheckpointConfig((await appState.read()).prefs.checkpoints);

    // A suspended machine can lose a child process or miss status pushes. Make
    // the tab table truthful on return; the renderer's focus resync wakes the
    // active tab. `reconcile` never spawns, so background tabs stay asleep.
    const reconcileSessions = (): void => {
      void sessions?.reconcile().catch(() => undefined);
    };
    powerMonitor.on("resume", reconcileSessions);
    powerMonitor.on("unlock-screen", reconcileSessions);

    // Restore the tab table without spawning anything, then warm the most
    // recently used tab in the background (plan step 24 pre-warm). Safe mode
    // starts lazily: no session host runs until the user opens a tab.
    void sessions?.restoreTabs().then(async () => {
      if (safeMode) return undefined;
      // Pre-warm the most recently used tab and record how long a warm session
      // takes to be ready (plan step 24). Only a session that actually became
      // ready is recorded, so an empty install keeps the mark honest.
      const warmed = await sessions?.prewarmLast();
      if (warmed) startup.markSessionReady(undefined, true);
      return undefined;
    });

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  // `before-quit` is synchronous, so the async teardown (flush the tab table,
  // stop every host including control) must defer the quit and quit again when
  // it finishes; discarding the promise let the process exit mid-teardown and
  // risked losing the tab table (plan step 27). `lifecycle.ts` owns the
  // ordering so it is unit tested.
  const quitTeardown = createQuitTeardown({
    dispose: async () => {
      if (updateCheckTimer) clearTimeout(updateCheckTimer);
      if (hostReclaimTimer) clearInterval(hostReclaimTimer);
      updateService?.dispose();
      officeDocuments.dispose();
      gitPush.dispose();
      checkpointService.dispose();
      webTabs.dispose();
      const attachmentRuntime = await attachmentServicePromise?.catch(() => null);
      attachmentRuntime?.disposeDelivery();
      if (extractionSupervisorPromise) {
        // Only dispose a supervisor that was actually created; this must not
        // spawn a worker just to shut it down.
        const extraction = await documentExtractionSupervisor().catch(() => null);
        extraction?.dispose();
      }
      // PTYs first: the terminal host owns shell processes, and a session host
      // shutdown must not race a shell that is still writing to its tab.
      await disposeTerminalServices();
      await (sessions ? sessions.dispose() : hosts?.stopAll());
    },
    quit: () => app.quit(),
    onError: (error) => {
      console.error("quit teardown failed", error);
    },
  });
  app.on("before-quit", (event) => quitTeardown.handleBeforeQuit(event));
}
