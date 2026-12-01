import { BrowserWindow, ipcMain, shell, type IpcMainInvokeEvent } from "electron";
import {
  ATTACHMENT_LIMITS,
  isAttachmentId,
  isWellFormedAttachmentText,
  type AttachmentDeliveryRequest,
  type AttachmentDraftGrant,
  type AttachmentImportGrant,
  type AttachmentImportRequest,
  type AttachmentDescriptor,
  type AttachmentPickResult,
  type AttachmentPromptResult,
  type AttachmentReadiness,
  type AttachmentReadinessRequest,
  type AttachmentPreview,
  type AttachmentSnapshot,
  type AttachmentStatusRequest,
  type AttachmentSubmissionStatus,
} from "../shared/attachments";
import { isHostMethod, isPrivateHostMethod, type HostMethod } from "../shared/host-protocol";
import { IPC, type AppInfo, type ProjectOpResponse, type SessionDeleteResult } from "../shared/ipc";
import type { UiPrefs } from "../shared/prefs";
import type {
  AttachmentRetentionClearReport,
  AttachmentStorageReport,
} from "../shared/attachment-storage";
import type {
  CloneProjectInput,
  CreateProjectInput,
  ProjectActionInput,
  ProjectMutation,
  ProjectSettingsToggleInput,
  ProjectSettingsToggleResult,
  ProjectsSnapshot,
} from "../shared/projects";
import {
  isControlTabId,
  isPassiveSessionMethod,
  isTabKind,
  type CreateTabInput,
  type RetargetEditorTabsInput,
  type SessionCancellation,
  type SessionTabsEnvelope,
  type TabKind,
} from "../shared/session-ipc";
import { isOfficeSetupStepId } from "../shared/office-setup";
import {
  parseWebCommand,
  sanitizeWebNavigationDecision,
  sanitizeWebTabBounds,
  sanitizeWebUrl,
  type WebCommand,
  type WebNavigationDecision,
  type WebTabBounds,
} from "../shared/web-tabs";
import { cssPxBoundsToDip, senderZoom } from "./web-bounds";
import type { WebTabOpenInput } from "../shared/ipc";
import type { IntegrationsState } from "../shared/integrations";
import type { OfficeDocumentsView } from "../shared/office-documents";
import {
  parseReportedIncident,
  type DiagnosticsExport,
  type DiagnosticsSnapshot,
} from "../shared/diagnostics";
import type { DiagnosticsSaveResult } from "../shared/ipc";
import type { UpdateState } from "../shared/updates";
import { isTrustAnswer } from "../shared/projects";
import {
  isTerminalId,
  isTerminalSize,
  type TerminalAttachResult,
  type TerminalInfo,
} from "../shared/terminal-protocol";
import type { TerminalCreateInput, TerminalCreateOutcome } from "../shared/terminal-ipc";
import type { TerminalProfileSnapshot } from "../shared/terminal-profiles";
import { isTerminalProfileId } from "../shared/terminal-prefs";
import type { OfficeBridgeControlResult, OfficeStopResult } from "../shared/office-bridge";
import type {
  EditorBackup,
  ResolvedEditorConfig,
  WorkspaceCreateInput,
  WorkspaceDeleteInput,
  WorkspaceFileContent,
  WorkspaceFileList,
  WorkspaceListing,
  WorkspaceMutationResult,
  WorkspaceRenameInput,
  WorkspaceResult,
  WorkspaceSearchRequest,
  WorkspaceSearchResult,
  WorkspaceSort,
  WorkspaceStat,
  WorkspaceTransferInput,
  WorkspaceTransferResult,
  WorkspaceWriteInput,
  WorkspaceWriteResult,
  WorkspaceFormatRequest,
  WorkspaceFormatResult,
} from "../shared/workspace";
import { sanitizeEditorBackup } from "../workspace/backup";
import {
  MAX_TRANSFER_SOURCES,
  MAX_WORKSPACE_SEARCH_QUERY_LENGTH,
  isWorkspaceRelativePath,
} from "../shared/workspace";
import {
  parseGitAction,
  parseGitDiffRequest,
  parseGitLogRequest,
  type GitAction,
  type GitActionResult,
  type GitCommitContext,
  type GitCommitEntry,
  type GitDiff,
  type GitDiffRequest,
  type GitLogRequest,
  type GitSnapshot,
} from "../shared/git";
import {
  parseCloneProjectInput,
  parseCreateProjectInput,
  parseProjectActionInput,
  parseProjectMutation,
} from "./projects-service";
import type { OfficeSetupService } from "./office/setup-service";
import {
  parseCheckpointAction,
  type CheckpointAction,
  type CheckpointActionResult,
  type CheckpointState,
} from "../shared/checkpoints";

/**
 * The Electron glue for the allowlisted IPC surface.
 *
 * All validation lives here: the renderer may only ask for channels listed in
 * `src/shared/ipc.ts`, only pass a known wizard step id or a live tab id, only
 * reveal paths that exist, only set a bounded window title, and only call a host
 * method that `isHostMethod` accepts. The services behind these handlers stay
 * Electron-free.
 */

/** The session surface the IPC layer drives (the service in main wires this up). */
export interface IpcSessionDeps {
  /** Tab ids that currently exist; used to reject stale renderer state. */
  knownTabIds(): readonly string[];
  /** True only for a real tab id explicitly retired by the session service. */
  wasRecentlyClosed(tabId: string): boolean;
  list(): SessionTabsEnvelope;
  create(input: CreateTabInput): Promise<SessionTabsEnvelope>;
  close(tabId: string): Promise<SessionTabsEnvelope>;
  closeAll(kind: TabKind): Promise<SessionTabsEnvelope>;
  closeOthers(tabId: string): Promise<SessionTabsEnvelope>;
  closeProject(cwd: string): Promise<SessionTabsEnvelope>;
  setPinned(tabId: string, pinned: boolean): Promise<SessionTabsEnvelope>;
  retargetEditorTabs(input: RetargetEditorTabsInput): Promise<SessionTabsEnvelope>;
  reorder(tabId: string, toIndex: number): Promise<SessionTabsEnvelope>;
  /** Makes one tab the single Office host (plan step 20). */
  promoteOfficeHost(tabId: string): Promise<SessionTabsEnvelope>;
  activate(tabId: string): Promise<SessionTabsEnvelope>;
  /** Wakes the host/session without moving the selection. */
  ensure(tabId: string): Promise<SessionTabsEnvelope>;
  /** Declares the tabs the renderer shows; advisory, parks and spawns nothing. */
  setVisibleTabs(ids: readonly string[]): void;
  /** Clears the active tab without closing or stopping any host. */
  deactivate(): Promise<SessionTabsEnvelope>;
  /** Re-checks host/session readiness after suspend or a missed push. */
  reconcile(): Promise<SessionTabsEnvelope>;
  restore(): Promise<SessionTabsEnvelope>;
  /** Stops and re-spawns a tab's host, resuming its session (plan step 22). */
  restart(tabId: string): Promise<SessionTabsEnvelope>;
  /** Stops a tab's host without closing it; the next activation resumes. */
  stop(tabId: string): Promise<SessionTabsEnvelope>;
  request(input: { tabId: string; method: HostMethod; params?: unknown }): Promise<unknown>;
  /**
   * Deletes a session file to the OS trash (plan step 11). The session service's
   * control host validates the path first; `src/main/index.ts` wires the real
   * implementation (this layer only validates the argument shape).
   */
  deleteSession(sessionFile: string): Promise<SessionDeleteResult>;
}

/**
 * The per-window terminal surface. `windowId` is the WebContents id, so one
 * window's terminals can never be addressed from another window.
 */
export interface IpcTerminalDeps {
  create(windowId: number, input: TerminalCreateInput): Promise<TerminalCreateOutcome>;
  attach(windowId: number, terminalId: string): Promise<TerminalAttachResult | null>;
  write(windowId: number, terminalId: string, data: string): Promise<void>;
  resize(windowId: number, terminalId: string, cols: number, rows: number): Promise<void>;
  close(windowId: number, terminalId: string): Promise<boolean>;
  ack(windowId: number, terminalId: string, bytes: number): void;
  list(windowId: number): Promise<TerminalInfo[]>;
  profiles(windowId: number, force: boolean): Promise<TerminalProfileSnapshot>;
  /** Suppresses menu accelerators while a terminal has focus (Windows/Linux). */
  setFocus(windowId: number, focused: boolean): void;
}

export interface IpcAttachmentDeps {
  isTrustedSender(senderId: number): boolean;
  openDraft(senderId: number, tabId: string, draftId?: unknown): Promise<AttachmentDraftGrant>;
  closeDraft(senderId: number, draft: AttachmentDraftGrant): Promise<void>;
  pick(
    senderId: number,
    draft: AttachmentDraftGrant,
  ): Promise<readonly AttachmentPickResult[] | null>;
  begin(senderId: number, input: AttachmentImportRequest): Promise<AttachmentImportGrant>;
  append(
    senderId: number,
    draft: AttachmentDraftGrant,
    token: string,
    offset: number,
    bytes: Uint8Array,
  ): Promise<number>;
  commit(senderId: number, draft: AttachmentDraftGrant, token: string): Promise<AttachmentSnapshot>;
  cancel(senderId: number, draft: AttachmentDraftGrant, token: string): Promise<void>;
  list(senderId: number, draft: AttachmentDraftGrant): Promise<readonly AttachmentDescriptor[]>;
  preview(
    senderId: number,
    draft: AttachmentDraftGrant,
    id: string,
    maxBytes: number,
  ): Promise<AttachmentPreview>;
  remove(senderId: number, draft: AttachmentDraftGrant, id: string): Promise<void>;
  deliver(senderId: number, input: AttachmentDeliveryRequest): Promise<AttachmentPromptResult>;
  status(senderId: number, input: AttachmentStatusRequest): Promise<AttachmentSubmissionStatus>;
  readiness(
    senderId: number,
    draft: AttachmentDraftGrant,
    attachmentIds: readonly string[],
    text: string,
  ): Promise<AttachmentReadiness>;
  storage(): Promise<AttachmentStorageReport | null>;
  clearStorage(): Promise<AttachmentRetentionClearReport>;
  exportBundle(
    senderId: number,
    tabId: string,
    includeObjects: boolean,
  ): Promise<{ ok: boolean; path?: string; assets?: number; objects?: number; error?: string }>;
  importBundle(
    senderId: number,
    tabId: string,
  ): Promise<{
    ok: boolean;
    path?: string;
    originals?: number;
    representations?: number;
    error?: string;
  }>;
}

export interface IpcTuiDeps {
  /**
   * Records (or clears, with `null`) the extension TUI tab that owns a window's
   * keyboard. The menu and context-menu Paste read it to decide whether the
   * renderer or `webContents.paste()` performs the gesture.
   */
  setFocus(windowId: number, tabId: string | null): void;
}

export interface IpcDependencies {
  appInfo: () => AppInfo;
  openExternal: (url: unknown) => Promise<boolean>;
  /** Native folder picker; returns null when the user cancels. */
  pickDirectory: () => Promise<string | null>;
  /** Native file picker (JSONL import); null when the user cancels. */
  pickFile: (options?: { title?: string; extensions?: string[] }) => Promise<string | null>;
  /** `/share`: upload a session JSONL as a secret gist. */
  shareSession: (sessionFile: unknown) => Promise<unknown>;
  /** `/bug`: build the local zip. */
  shareBugReport: (input: unknown) => Promise<unknown>;
  /** Write the attachment-private transcript to a user-chosen path. */
  exportSanitizedTranscript: (sessionFile: string) => Promise<{
    ok: boolean;
    path?: string;
    bytes?: number;
    error?: string;
    detail?: string;
  }>;
  /** Open the draft in the OS editor (plan step 21). */
  openEditor: (draft: unknown, setting: unknown) => Promise<unknown>;
  /** Reveals a path in the OS file manager; returns false for invalid input. */
  revealPath: (target: unknown) => boolean;
  /** Sets the window title (bounded, sanitized here). */
  setTitle: (title: unknown) => boolean;
  /** Relaunches the app; a profile-mode change needs a restart (plan step 26). */
  relaunch: () => boolean;
  prefs: {
    get: () => Promise<UiPrefs>;
    set: (patch: unknown) => Promise<UiPrefs>;
  };
  sessions: IpcSessionDeps;
  /** File import, scoped to the app's trusted main renderer and a live tab. */
  attachments: IpcAttachmentDeps;
  /** Native terminal surface (2026-11-05 terminal plan). */
  terminal: IpcTerminalDeps;
  /** Extension TUI surface focus (2026-11-18 questionnaire paste plan). */
  tui: IpcTuiDeps;
  /** Projects and workspace management (plan step 10). */
  projects: {
    get(): Promise<ProjectsSnapshot>;
    mutate(input: ProjectMutation): Promise<ProjectsSnapshot>;
    create(input: CreateProjectInput): Promise<ProjectOpResponse>;
    /** Creates the dated project in the OS Documents folder (no git init). */
    createDefault(): Promise<ProjectOpResponse>;
    clone(input: CloneProjectInput): Promise<ProjectOpResponse>;
    action(input: ProjectActionInput): Promise<boolean>;
    setSettings(input: ProjectSettingsToggleInput): Promise<ProjectSettingsToggleResult>;
  };
  officeSetup: OfficeSetupService;
  /** The app's integration record (plan step 19). */
  integrations: {
    get(): Promise<IntegrationsState>;
    recordOffice(patch: unknown): Promise<IntegrationsState>;
  };
  /**
   * The Office run the app can stop. Idle (no Office session, or nothing in
   * flight) until the app owns one — the wizard's health probe is unaffected.
   */
  officeRun: { stop: () => Promise<OfficeStopResult> };
  /** On-demand bridge lifecycle (bridge 0.6+): connect/close/restart. */
  officeControl: {
    connect(tabId: string, options?: { takeover?: boolean }): Promise<OfficeBridgeControlResult>;
    close(tabId: string): Promise<OfficeBridgeControlResult>;
    restart(tabId: string, options?: { takeover?: boolean }): Promise<OfficeBridgeControlResult>;
  };
  /** Live Office pane registry (plan step 20), pushed from main's poll. */
  officeDocuments: {
    get(): OfficeDocumentsView;
    refresh(): Promise<OfficeDocumentsView>;
  };
  /** Web tabs (plan step 21): the isolated page views behind `web` tabs. */
  web: {
    open(input: WebTabOpenInput): Promise<SessionTabsEnvelope>;
    setBounds(tabId: string, bounds: WebTabBounds): boolean;
    command(tabId: string, command: WebCommand): boolean;
    decideNavigation(decision: WebNavigationDecision): Promise<boolean> | boolean;
  };
  /** Diagnostics (plan step 22): snapshot, redacted export and a file save. */
  diagnostics: {
    get(): DiagnosticsSnapshot;
    export(): Promise<DiagnosticsExport>;
    save(): Promise<DiagnosticsSaveResult>;
    record(value: unknown): boolean;
  };
  /** Updates (plan step 26): check GitHub Releases, download and install. */
  updates: {
    get(): UpdateState;
    check(): Promise<UpdateState>;
    download(): Promise<UpdateState>;
    install(): boolean;
    clearProblem(): UpdateState;
  };
  /** Source control (git-checkpoint plan step 7). */
  git: {
    /**
     * Resolves a renderer-supplied folder to one the app has open (a tab's cwd
     * or a remembered project), or throws. The allowlist lives where the data
     * does; the handlers never hold the project list themselves.
     */
    resolveProjectPath(value: unknown): Promise<string>;
    snapshot(projectPath: string): Promise<GitSnapshot>;
    refresh(projectPath: string): Promise<GitSnapshot>;
    watch(projectPath: string, enabled: boolean): boolean;
    action(projectPath: string, action: GitAction): Promise<GitActionResult>;
    diff(projectPath: string, request: GitDiffRequest): Promise<GitDiff>;
    log(projectPath: string, request: GitLogRequest): Promise<GitCommitEntry[]>;
    headMessage(projectPath: string): Promise<string | null>;
    branches(projectPath: string): Promise<string[]>;
    commitContext(projectPath: string): Promise<GitCommitContext>;
  };
  /** Folder checkpoints (git-checkpoint plan step 21). */
  checkpoints: {
    /** Same allowlist as `git.resolveProjectPath`: a folder the app has open. */
    resolveProjectPath(value: unknown): Promise<string>;
    get(projectPath: string): Promise<CheckpointState>;
    refresh(projectPath: string): Promise<CheckpointState>;
    action(projectPath: string, action: CheckpointAction): Promise<CheckpointActionResult>;
  };
  /** Workspace file access for the explorer and editor (2026-11-01 plan). */
  workspace: {
    resolveProjectPath(value: unknown): Promise<string>;
    listDirectory(input: {
      projectPath: string;
      path: string;
    }): Promise<WorkspaceResult<WorkspaceListing>>;
    listFiles(input: {
      projectPath: string;
      limit?: number;
    }): Promise<WorkspaceResult<WorkspaceFileList>>;
    searchFiles(input: WorkspaceSearchRequest): Promise<WorkspaceResult<WorkspaceSearchResult>>;
    readFile(input: {
      projectPath: string;
      path: string;
    }): Promise<WorkspaceResult<WorkspaceFileContent>>;
    stat(input: { projectPath: string; path: string }): Promise<WorkspaceResult<WorkspaceStat>>;
    writeFile(input: WorkspaceWriteInput): Promise<WorkspaceResult<WorkspaceWriteResult>>;
    create(input: WorkspaceCreateInput): Promise<WorkspaceResult<WorkspaceMutationResult>>;
    rename(input: WorkspaceRenameInput): Promise<WorkspaceResult<WorkspaceMutationResult>>;
    delete(input: WorkspaceDeleteInput): Promise<WorkspaceResult<WorkspaceMutationResult>>;
    transfer(input: WorkspaceTransferInput): Promise<WorkspaceResult<WorkspaceTransferResult>>;
    reveal(input: { projectPath: string; path: string }): Promise<WorkspaceResult<boolean>>;
    editorConfig(input: {
      projectPath: string;
      path: string;
    }): Promise<WorkspaceResult<ResolvedEditorConfig>>;
    readBackup(tabId: string): Promise<WorkspaceResult<EditorBackup | null>>;
    writeBackup(backup: EditorBackup): Promise<WorkspaceResult<boolean>>;
    deleteBackup(tabId: string): Promise<WorkspaceResult<boolean>>;
    format(input: WorkspaceFormatRequest): Promise<WorkspaceResult<WorkspaceFormatResult>>;
  };
}

function requireAttachmentSender(deps: IpcDependencies, event: IpcMainInvokeEvent): number {
  if (
    !event.senderFrame ||
    event.senderFrame !== event.sender.mainFrame ||
    !deps.attachments.isTrustedSender(event.sender.id)
  ) {
    throw new Error("attachments: untrusted renderer");
  }
  return event.sender.id;
}

const MAX_TITLE_LENGTH = 200;
/** One tab id from the renderer's TUI focus ping. */
const MAX_TUI_TAB_ID_LENGTH = 128;

/** Pushes a main → renderer event to every live window. */
export function broadcastToWindows(channel: string, payload: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(channel, payload);
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function parseWorkspacePath(
  value: unknown,
  allowEmpty = false,
): { projectPath: string; path: string } {
  const record = asRecord(value);
  const projectPath = record.projectPath;
  if (typeof projectPath !== "string" || projectPath.length === 0) {
    throw new Error("workspace: a project folder is required");
  }
  const path = record.path;
  if (typeof path !== "string" || (!allowEmpty && path.length === 0)) {
    throw new Error("workspace: a project-relative path is required");
  }
  return { projectPath, path };
}

function parseWorkspaceWrite(value: unknown): WorkspaceWriteInput {
  const record = asRecord(value);
  const base = parseWorkspacePath(record);
  if (typeof record.text !== "string") {
    throw new Error("workspace: write text is required");
  }
  const input: WorkspaceWriteInput = { ...base, text: record.text };
  if (record.eol === "lf" || record.eol === "crlf") input.eol = record.eol;
  if (typeof record.bom === "boolean") input.bom = record.bom;
  if (record.expectedMtimeMs === null) input.expectedMtimeMs = null;
  else if (typeof record.expectedMtimeMs === "number" && Number.isFinite(record.expectedMtimeMs)) {
    input.expectedMtimeMs = record.expectedMtimeMs;
  }
  if (typeof record.force === "boolean") input.force = record.force;
  return input;
}

const WORKSPACE_SORTS: readonly WorkspaceSort[] = ["name", "type", "modified"];

function parseWorkspaceDirectory(value: unknown): {
  projectPath: string;
  path: string;
  sort?: WorkspaceSort;
} {
  const record = asRecord(value);
  const base = parseWorkspacePath(record, true);
  const sort = record.sort;
  if (sort === undefined) return base;
  if (typeof sort !== "string" || !(WORKSPACE_SORTS as readonly string[]).includes(sort)) {
    throw new Error("workspace: unsupported sort order");
  }
  return { ...base, sort: sort as WorkspaceSort };
}

function requireWorkspaceString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`workspace: ${label} is required`);
  }
  return value;
}

function parseWorkspaceCreate(value: unknown): WorkspaceCreateInput {
  const record = asRecord(value);
  const base = parseWorkspacePath(record);
  if (record.kind !== "file" && record.kind !== "directory") {
    throw new Error("workspace: a new entry must be a file or a directory");
  }
  return { ...base, kind: record.kind };
}

function parseWorkspaceRename(value: unknown): WorkspaceRenameInput {
  const record = asRecord(value);
  const base = parseWorkspacePath(record);
  return {
    ...base,
    toPath: requireWorkspaceString(record.toPath, "the new path"),
  };
}

function parseWorkspaceDelete(value: unknown): WorkspaceDeleteInput {
  return parseWorkspacePath(value);
}

function parseWorkspaceTransfer(value: unknown): WorkspaceTransferInput {
  const record = asRecord(value);
  const sourceProjectPath = requireWorkspaceString(record.sourceProjectPath, "the source project");
  const targetProjectPath = requireWorkspaceString(record.targetProjectPath, "the target project");
  if (!Array.isArray(record.sources) || record.sources.length === 0) {
    throw new Error("workspace: choose at least one entry to paste");
  }
  if (record.sources.length > MAX_TRANSFER_SOURCES) {
    throw new Error(`workspace: paste supports at most ${MAX_TRANSFER_SOURCES} entries`);
  }
  const sources = record.sources.map((source) => requireWorkspaceString(source, "a source path"));
  if (typeof record.targetDirectory !== "string") {
    throw new Error("workspace: the target folder is required");
  }
  if (record.operation !== "copy" && record.operation !== "move") {
    throw new Error("workspace: a transfer must be copy or move");
  }
  return {
    sourceProjectPath,
    targetProjectPath,
    sources,
    targetDirectory: record.targetDirectory,
    operation: record.operation,
  };
}

function parseWorkspaceSearch(value: unknown): WorkspaceSearchRequest {
  const record = asRecord(value);
  const projectPath = record.projectPath;
  if (typeof projectPath !== "string" || projectPath.length === 0) {
    throw new Error("workspace: a project folder is required");
  }
  if (typeof record.query !== "string") {
    throw new Error("workspace: a search query is required");
  }
  if (record.query.length > MAX_WORKSPACE_SEARCH_QUERY_LENGTH) {
    throw new Error("workspace: the search query is too long");
  }
  const request: WorkspaceSearchRequest = { projectPath, query: record.query };
  if (typeof record.includeHidden === "boolean") request.includeHidden = record.includeHidden;
  if (typeof record.includeIgnored === "boolean") request.includeIgnored = record.includeIgnored;
  if (typeof record.limit === "number" && Number.isFinite(record.limit) && record.limit > 0) {
    request.limit = record.limit;
  }
  return request;
}

function parseWorkspaceTabId(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("workspace: a tab id is required");
  }
  return value;
}

function parseSessionKind(value: unknown): TabKind {
  if (!isTabKind(value)) throw new Error(`session: unsupported tab kind ${String(value)}`);
  return value;
}

function parseSessionString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`session: ${label} is required`);
  }
  return value;
}

function parseRetargetEditorTabs(value: unknown): RetargetEditorTabsInput {
  const record = asRecord(value);
  const fromProjectPath = parseSessionString(record.fromProjectPath, "the source project");
  const toProjectPath = parseSessionString(record.toProjectPath, "the target project");
  const fromPath = record.fromPath;
  const toPath = record.toPath;
  if (!isWorkspaceRelativePath(fromPath) || !isWorkspaceRelativePath(toPath)) {
    throw new Error("session: editor paths must be project-relative");
  }
  if (record.kind !== "file" && record.kind !== "directory") {
    throw new Error("session: editor retarget kind must be file or directory");
  }
  return { fromProjectPath, fromPath, toProjectPath, toPath, kind: record.kind };
}

/** Rejects a missing, malformed, or no-longer-live tab id. */
function requireTabId(deps: IpcDependencies, value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("session: a tab id is required");
  }
  if (isControlTabId(value)) return value;
  if (!deps.sessions.knownTabIds().includes(value)) {
    throw new Error(`session: unknown tab ${value}`);
  }
  return value;
}

/** Rejects the control host: a web tab is always a real, live tab. */
function requireRealTabId(deps: IpcDependencies, value: unknown): string {
  const id = requireTabId(deps, value);
  if (isControlTabId(id)) throw new Error("web: the control host is not a tab");
  return id;
}

/**
 * Components in a visibility push.
 *
 * `session:set-visible` is advisory (the renderer may be shutting down, or hold a
 * stale `prefs.grid`), so a malformed payload is answered with "nothing is
 * visible" rather than an exception. The bound matches the largest layout plus
 * the focused tab; `visibleTabIds()` bounds again in the service.
 */
const MAX_VISIBLE_TAB_IDS = 5;

function parseVisibleTabIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const id = entry.trim();
    if (id.length === 0 || id.length > 128) continue;
    if (ids.includes(id)) continue;
    ids.push(id);
    if (ids.length >= MAX_VISIBLE_TAB_IDS) break;
  }
  return ids;
}

/** Validates the project-panel settings toggle input. */
function parseBridgeTabId(value: unknown): string {
  const tabId = typeof value === "string" ? value.trim() : "";
  if (tabId.length === 0) {
    throw new Error("office: bridge control requires a session tab id");
  }
  return tabId;
}

function parseBridgeControlInput(value: unknown): { tabId: string; takeover: boolean } {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  if (record.takeover !== undefined && typeof record.takeover !== "boolean") {
    throw new Error("office: takeover must be a boolean");
  }
  return {
    tabId: parseBridgeTabId(record.tabId),
    takeover: record.takeover === true,
  };
}

function parseProjectSettingsToggle(value: unknown): ProjectSettingsToggleInput {
  const record = asRecord(value);
  const path = typeof record.path === "string" ? record.path.trim() : "";
  if (path.length === 0) throw new Error("projects: path is required");
  if (typeof record.enabled !== "boolean") {
    throw new Error("projects: enabled must be a boolean");
  }
  return { path, enabled: record.enabled };
}

/** Validates the `web:open` input: a permitted URL, an optional folder and link. */
function parseAttachmentDelivery(value: unknown): AttachmentDeliveryRequest {
  const input = asRecord(value);
  const draft = asRecord(input.draft);
  const ids = input.attachmentIds;
  const grantKeys = Object.keys(draft);
  if (
    Object.keys(input).length !== 6 ||
    !Object.keys(input).every((key) =>
      ["draft", "attachmentIds", "turnId", "attemptId", "explicitRetry", "text"].includes(key),
    ) ||
    grantKeys.length !== 3 ||
    !grantKeys.every((key) => ["tabId", "draftId", "token"].includes(key)) ||
    typeof draft.tabId !== "string" ||
    !isAttachmentId(draft.draftId) ||
    !isAttachmentId(draft.token) ||
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > ATTACHMENT_LIMITS.filesPerDraft ||
    ids.some((id) => !isAttachmentId(id)) ||
    new Set(ids).size !== ids.length ||
    !isAttachmentId(input.turnId) ||
    !isAttachmentId(input.attemptId) ||
    typeof input.explicitRetry !== "boolean" ||
    typeof input.text !== "string" ||
    !isWellFormedAttachmentText(input.text)
  ) {
    throw new Error("attachments: invalid delivery request");
  }
  return {
    draft: { tabId: draft.tabId, draftId: draft.draftId, token: draft.token },
    attachmentIds: ids,
    turnId: input.turnId,
    attemptId: input.attemptId,
    explicitRetry: input.explicitRetry,
    text: input.text,
  };
}

function parseAttachmentStatus(value: unknown): AttachmentStatusRequest {
  const input = asRecord(value);
  const draft = asRecord(input.draft);
  const ids = input.attachmentIds;
  const grantKeys = Object.keys(draft);
  if (
    Object.keys(input).length !== 3 ||
    !Object.keys(input).every((key) => ["draft", "text", "attachmentIds"].includes(key)) ||
    grantKeys.length !== 3 ||
    !grantKeys.every((key) => ["tabId", "draftId", "token"].includes(key)) ||
    typeof draft.tabId !== "string" ||
    !isAttachmentId(draft.draftId) ||
    !isAttachmentId(draft.token) ||
    typeof input.text !== "string" ||
    !isWellFormedAttachmentText(input.text) ||
    input.text.length > 4 * 1024 * 1024 ||
    !Array.isArray(ids) ||
    ids.length > ATTACHMENT_LIMITS.filesPerDraft ||
    ids.some((id) => !isAttachmentId(id)) ||
    new Set(ids).size !== ids.length
  ) {
    throw new Error("attachments: invalid status request");
  }
  return {
    draft: { tabId: draft.tabId, draftId: draft.draftId, token: draft.token },
    text: input.text,
    attachmentIds: ids as string[],
  };
}

function parseAttachmentReadiness(value: unknown): AttachmentReadinessRequest {
  const input = asRecord(value);
  const draft = asRecord(input.draft);
  const ids = input.attachmentIds;
  const grantKeys = Object.keys(draft);
  if (
    Object.keys(input).length !== 3 ||
    !Object.keys(input).every((key) => ["draft", "text", "attachmentIds"].includes(key)) ||
    grantKeys.length !== 3 ||
    !grantKeys.every((key) => ["tabId", "draftId", "token"].includes(key)) ||
    typeof draft.tabId !== "string" ||
    !isAttachmentId(draft.draftId) ||
    !isAttachmentId(draft.token) ||
    typeof input.text !== "string" ||
    !isWellFormedAttachmentText(input.text) ||
    input.text.length > 4 * 1024 * 1024 ||
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > ATTACHMENT_LIMITS.filesPerDraft ||
    ids.some((id) => !isAttachmentId(id)) ||
    new Set(ids).size !== ids.length
  ) {
    throw new Error("attachments: invalid readiness request");
  }
  return {
    draft: { tabId: draft.tabId, draftId: draft.draftId, token: draft.token },
    text: input.text,
    attachmentIds: ids as string[],
  };
}

export function parseWebOpen(value: unknown): WebTabOpenInput {
  const record = asRecord(value);
  const url = sanitizeWebUrl(record.url);
  if (!url) throw new Error("web: a permitted http(s) URL is required");
  const input: WebTabOpenInput = { url };
  if (typeof record.cwd === "string" && record.cwd.length > 0) input.cwd = record.cwd;
  if (typeof record.sessionTabId === "string" && record.sessionTabId.length > 0) {
    input.sessionTabId = record.sessionTabId;
  }
  // These were previously dropped, so a tool-result URL opened in the
  // foreground and a reused review URL could not be reloaded.
  if (typeof record.activate === "boolean") input.activate = record.activate;
  if (typeof record.reload === "boolean") input.reload = record.reload;
  return input;
}

/** Validates a `session.request` envelope and its method before stale-id classification. */
function parseSessionRequest(
  deps: IpcDependencies,
  value: unknown,
): { tabId: string; method: HostMethod; params?: unknown } | SessionCancellation {
  const record = asRecord(value);
  const tabId = record.tabId;
  if (typeof tabId !== "string" || tabId.length === 0) {
    throw new Error("session: a tab id is required");
  }
  const method = record.method;
  if (!isHostMethod(method)) {
    throw new Error(`session: unsupported host method ${String(method)}`);
  }
  // A generic request carries no authenticated draft grant or host pin. The
  // private attachment methods must be rejected before any early return.
  if (method === "attachments.prompt" || isPrivateHostMethod(method)) {
    throw new Error("session: attachment delivery requires an authorized route");
  }
  if (isControlTabId(tabId)) {
    return "params" in record ? { tabId, method, params: record.params } : { tabId, method };
  }
  if (!deps.sessions.knownTabIds().includes(tabId)) {
    if (isPassiveSessionMethod(method) && deps.sessions.wasRecentlyClosed(tabId)) {
      return { cancelled: { reason: "tab-closed", tabId } };
    }
    throw new Error(`session: unknown tab ${tabId}`);
  }
  return "params" in record ? { tabId, method, params: record.params } : { tabId, method };
}

/** Validates the create-tab input; unknown fields are dropped, not forwarded. */
function parseCreateTab(value: unknown): CreateTabInput {
  const record = asRecord(value);
  const cwd = record.cwd;
  if (typeof cwd !== "string" || cwd.length === 0) {
    throw new Error("session: a project folder (cwd) is required");
  }
  const kind = record.kind;
  if (kind !== undefined && !isTabKind(kind)) {
    throw new Error(`session: unsupported tab kind ${String(kind)}`);
  }
  const input: CreateTabInput = { cwd };
  if (isTabKind(kind)) input.kind = kind;
  if (record.activate !== undefined) {
    if (typeof record.activate !== "boolean") {
      throw new Error("session: activate must be a boolean");
    }
    input.activate = record.activate;
  }
  if (record.profileId !== undefined && record.profileId !== null) {
    if (kind !== "terminal") {
      throw new Error("session: profileId is only valid for a terminal tab");
    }
    if (!isTerminalProfileId(record.profileId)) {
      throw new Error("session: invalid terminal profile id");
    }
    input.profileId = record.profileId;
  }
  if (kind === "editor") {
    if (typeof record.filePath !== "string" || !isWorkspaceRelativePath(record.filePath)) {
      throw new Error("session: an editor tab requires a project-relative file");
    }
    input.filePath = record.filePath;
  }
  if (typeof record.sessionFile === "string" && record.sessionFile.length > 0) {
    input.sessionFile = record.sessionFile;
  }
  if (typeof record.model === "string" && record.model.length > 0) input.model = record.model;
  if (typeof record.thinking === "string" && record.thinking.length > 0) {
    input.thinking = record.thinking;
  }
  if (record.trust !== undefined) {
    if (!isTrustAnswer(record.trust)) throw new Error("session: invalid trust answer");
    input.trust = record.trust;
  }
  return input;
}

export function parseTerminalCreateInput(value: unknown): TerminalCreateInput {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const tabId = record.tabId;
  if (typeof tabId !== "string" || tabId.length === 0) {
    throw new Error("terminal: a tab id is required");
  }
  if (!isTerminalSize(record.cols, record.rows)) {
    throw new Error("terminal: invalid terminal size");
  }
  const profileId = record.profileId;
  if (profileId !== undefined && profileId !== null && !isTerminalProfileId(profileId)) {
    throw new Error("terminal: invalid profile id");
  }
  const trust = isTrustAnswer(record.trust) ? record.trust : undefined;
  return {
    tabId,
    cols: record.cols as number,
    rows: record.rows as number,
    ...(typeof profileId === "string" ? { profileId } : {}),
    ...(trust ? { trust } : {}),
  };
}

function parseTerminalId(value: unknown): string {
  if (!isTerminalId(value)) throw new Error("terminal: invalid terminal id");
  return value;
}

function parseTerminalWrite(value: unknown): { terminalId: string; data: string } {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const terminalId = parseTerminalId(record.terminalId);
  if (typeof record.data !== "string") throw new Error("terminal: invalid input");
  return { terminalId, data: record.data };
}

function parseTerminalResize(value: unknown): { terminalId: string; cols: number; rows: number } {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const terminalId = parseTerminalId(record.terminalId);
  if (!isTerminalSize(record.cols, record.rows)) throw new Error("terminal: invalid size");
  return { terminalId, cols: record.cols as number, rows: record.rows as number };
}

function parseTerminalAck(value: unknown): { terminalId: string; bytes: number } {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const terminalId = parseTerminalId(record.terminalId);
  const bytes = record.bytes;
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) {
    throw new Error("terminal: invalid credit");
  }
  return { terminalId, bytes };
}

/**
 * A `tui:focus` frame. A malformed frame is dropped instead of clearing another
 * tab's focus, because a wrong clear would silently disable menu Paste.
 */
function parseTuiFocus(value: unknown): { tabId: string; focused: boolean } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.focused !== "boolean") return null;
  if (
    typeof record.tabId !== "string" ||
    record.tabId.length === 0 ||
    record.tabId.length > MAX_TUI_TAB_ID_LENGTH
  ) {
    return null;
  }
  return { tabId: record.tabId, focused: record.focused };
}

export function registerIpcHandlers(deps: IpcDependencies): void {
  ipcMain.handle(IPC.appInfo, () => deps.appInfo());
  ipcMain.handle(IPC.openExternal, (_event, url: unknown) => deps.openExternal(url));
  ipcMain.handle(IPC.appPickDirectory, () => deps.pickDirectory());
  ipcMain.handle(IPC.appPickFile, (_event, options: unknown) =>
    deps.pickFile(
      options && typeof options === "object"
        ? (options as { title?: string; extensions?: string[] })
        : undefined,
    ),
  );
  ipcMain.handle(IPC.shareSession, (_event, sessionFile: unknown) =>
    deps.shareSession(sessionFile),
  );
  ipcMain.handle(IPC.shareBugReport, (_event, input: unknown) => deps.shareBugReport(input));
  ipcMain.handle(IPC.shareExportSanitized, (_event, sessionFile: unknown) =>
    deps.exportSanitizedTranscript(typeof sessionFile === "string" ? sessionFile : ""),
  );
  ipcMain.handle(IPC.editorOpen, (_event, draft: unknown, setting: unknown) =>
    deps.openEditor(draft, setting),
  );
  ipcMain.handle(IPC.appRevealPath, (_event, target: unknown) => deps.revealPath(target));
  ipcMain.handle(IPC.appSetTitle, (_event, title: unknown) => deps.setTitle(title));
  ipcMain.handle(IPC.appRelaunch, () => deps.relaunch());
  ipcMain.handle(IPC.prefsGet, () => deps.prefs.get());
  ipcMain.handle(IPC.prefsSet, (_event, patch: unknown) => deps.prefs.set(patch));

  ipcMain.handle(IPC.attachmentsOpenDraft, (event, tabId: unknown, draftId: unknown) =>
    deps.attachments.openDraft(
      requireAttachmentSender(deps, event),
      requireRealTabId(deps, tabId),
      draftId,
    ),
  );
  ipcMain.handle(IPC.attachmentsCloseDraft, (event, draft: unknown) =>
    deps.attachments.closeDraft(
      requireAttachmentSender(deps, event),
      draft as AttachmentDraftGrant,
    ),
  );
  ipcMain.handle(IPC.attachmentsPick, (event, draft: unknown) =>
    deps.attachments.pick(requireAttachmentSender(deps, event), draft as AttachmentDraftGrant),
  );
  ipcMain.handle(IPC.attachmentsBegin, (event, input: unknown) =>
    deps.attachments.begin(requireAttachmentSender(deps, event), input as AttachmentImportRequest),
  );
  ipcMain.handle(
    IPC.attachmentsAppend,
    (event, draft: unknown, token: unknown, offset: unknown, bytes: unknown) =>
      deps.attachments.append(
        requireAttachmentSender(deps, event),
        draft as AttachmentDraftGrant,
        token as string,
        offset as number,
        bytes as Uint8Array,
      ),
  );
  ipcMain.handle(IPC.attachmentsCommit, (event, draft: unknown, token: unknown) =>
    deps.attachments.commit(
      requireAttachmentSender(deps, event),
      draft as AttachmentDraftGrant,
      token as string,
    ),
  );
  ipcMain.handle(IPC.attachmentsCancel, (event, draft: unknown, token: unknown) =>
    deps.attachments.cancel(
      requireAttachmentSender(deps, event),
      draft as AttachmentDraftGrant,
      token as string,
    ),
  );
  ipcMain.handle(IPC.attachmentsList, (event, draft: unknown) =>
    deps.attachments.list(requireAttachmentSender(deps, event), draft as AttachmentDraftGrant),
  );
  ipcMain.handle(IPC.attachmentsPreview, (event, draft: unknown, id: unknown, maxBytes: unknown) =>
    deps.attachments.preview(
      requireAttachmentSender(deps, event),
      draft as AttachmentDraftGrant,
      id as string,
      maxBytes as number,
    ),
  );
  ipcMain.handle(IPC.attachmentsRemove, (event, draft: unknown, id: unknown) =>
    deps.attachments.remove(
      requireAttachmentSender(deps, event),
      draft as AttachmentDraftGrant,
      id as string,
    ),
  );
  ipcMain.handle(IPC.attachmentsSubmit, (event, input: unknown) => {
    const senderId = requireAttachmentSender(deps, event);
    const request = parseAttachmentDelivery(input);
    return deps.attachments.deliver(senderId, request);
  });
  ipcMain.handle(IPC.attachmentsStatus, (event, input: unknown) => {
    const senderId = requireAttachmentSender(deps, event);
    return deps.attachments.status(senderId, parseAttachmentStatus(input));
  });
  ipcMain.handle(IPC.attachmentsReadiness, (event, input: unknown) => {
    const senderId = requireAttachmentSender(deps, event);
    const request = parseAttachmentReadiness(input);
    return deps.attachments.readiness(senderId, request.draft, request.attachmentIds, request.text);
  });
  ipcMain.handle(IPC.attachmentsStorage, (event) => {
    requireAttachmentSender(deps, event);
    return deps.attachments.storage();
  });
  ipcMain.handle(IPC.attachmentsClearStorage, (event) => {
    requireAttachmentSender(deps, event);
    return deps.attachments.clearStorage();
  });
  ipcMain.handle(IPC.attachmentsExportBundle, (event, input: unknown) => {
    const senderId = requireAttachmentSender(deps, event);
    const record = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    const tabId = requireRealTabId(deps, record.tabId);
    return deps.attachments.exportBundle(senderId, tabId, record.includeObjects === true);
  });
  ipcMain.handle(IPC.attachmentsImportBundle, (event, input: unknown) => {
    const senderId = requireAttachmentSender(deps, event);
    const record = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return deps.attachments.importBundle(senderId, requireRealTabId(deps, record.tabId));
  });

  ipcMain.handle(IPC.sessionTabs, () => deps.sessions.list());
  ipcMain.handle(IPC.sessionRestore, () => deps.sessions.restore());
  ipcMain.handle(IPC.sessionCreate, (_event, input: unknown) =>
    deps.sessions.create(parseCreateTab(input)),
  );
  ipcMain.handle(IPC.sessionClose, (_event, tabId: unknown) => {
    if (typeof tabId !== "string" || tabId.length === 0) {
      throw new Error("session: a tab id is required");
    }
    if (isControlTabId(tabId)) throw new Error("session: the control host is not a tab");
    return deps.sessions.close(tabId);
  });
  ipcMain.handle(IPC.sessionCloseOthers, (_event, tabId: unknown) =>
    deps.sessions.closeOthers(requireTabId(deps, tabId)),
  );
  ipcMain.handle(IPC.sessionCloseAll, (_event, kind: unknown) =>
    deps.sessions.closeAll(parseSessionKind(kind)),
  );
  ipcMain.handle(IPC.sessionCloseProject, (_event, cwd: unknown) =>
    deps.sessions.closeProject(parseSessionString(cwd, "a project folder")),
  );
  ipcMain.handle(IPC.sessionSetPinned, (_event, tabId: unknown, pinned: unknown) => {
    if (typeof pinned !== "boolean") throw new Error("session: pinned must be a boolean");
    return deps.sessions.setPinned(requireRealTabId(deps, tabId), pinned);
  });
  ipcMain.handle(IPC.sessionRetargetEditor, (_event, input: unknown) =>
    deps.sessions.retargetEditorTabs(parseRetargetEditorTabs(input)),
  );
  ipcMain.handle(IPC.sessionReorder, (_event, tabId: unknown, toIndex: unknown) => {
    const id = requireTabId(deps, tabId);
    if (typeof toIndex !== "number" || !Number.isFinite(toIndex)) {
      throw new Error("session: a numeric tab index is required");
    }
    return deps.sessions.reorder(id, Math.floor(toIndex));
  });
  ipcMain.handle(IPC.sessionPromoteOffice, (_event, tabId: unknown) =>
    deps.sessions.promoteOfficeHost(requireTabId(deps, tabId)),
  );
  ipcMain.handle(IPC.sessionActivate, (_event, tabId: unknown) =>
    deps.sessions.activate(requireTabId(deps, tabId)),
  );
  ipcMain.handle(IPC.sessionEnsure, (_event, tabId: unknown) =>
    deps.sessions.ensure(requireTabId(deps, tabId)),
  );
  ipcMain.handle(IPC.sessionDeactivate, () => deps.sessions.deactivate());
  ipcMain.handle(IPC.sessionSetVisible, (_event, ids: unknown) => {
    // Advisory by design: a close or a drop races this push, so an unknown id or
    // an odd shape must never surface as an error the user has to dismiss.
    deps.sessions.setVisibleTabs(parseVisibleTabIds(ids));
  });
  ipcMain.handle(IPC.sessionReconcile, () => deps.sessions.reconcile());
  ipcMain.handle(IPC.sessionRestart, (_event, tabId: unknown) =>
    deps.sessions.restart(requireTabId(deps, tabId)),
  );
  ipcMain.handle(IPC.sessionStop, (_event, tabId: unknown) =>
    deps.sessions.stop(requireTabId(deps, tabId)),
  );
  ipcMain.handle(IPC.sessionRequest, (_event, input: unknown) => {
    const parsed = parseSessionRequest(deps, input);
    if ("cancelled" in parsed) return parsed;
    return deps.sessions.request(parsed);
  });
  ipcMain.handle(IPC.sessionDelete, (_event, sessionFile: unknown) => {
    if (typeof sessionFile !== "string" || sessionFile.length === 0) {
      return { ok: false, error: "session: a session file is required" } as SessionDeleteResult;
    }
    return deps.sessions.deleteSession(sessionFile);
  });

  ipcMain.handle(IPC.terminalCreate, (event, input: unknown) =>
    deps.terminal.create(event.sender.id, parseTerminalCreateInput(input)),
  );
  ipcMain.handle(IPC.terminalAttach, (event, terminalId: unknown) =>
    deps.terminal.attach(event.sender.id, parseTerminalId(terminalId)),
  );
  ipcMain.handle(IPC.terminalWrite, (event, input: unknown) => {
    const parsed = parseTerminalWrite(input);
    return deps.terminal.write(event.sender.id, parsed.terminalId, parsed.data);
  });
  ipcMain.handle(IPC.terminalResize, (event, input: unknown) => {
    const parsed = parseTerminalResize(input);
    return deps.terminal.resize(event.sender.id, parsed.terminalId, parsed.cols, parsed.rows);
  });
  ipcMain.handle(IPC.terminalClose, (event, terminalId: unknown) =>
    deps.terminal.close(event.sender.id, parseTerminalId(terminalId)),
  );
  ipcMain.handle(IPC.terminalList, (event) => deps.terminal.list(event.sender.id));
  ipcMain.handle(IPC.terminalProfiles, (event, force: unknown) =>
    deps.terminal.profiles(event.sender.id, force === true),
  );
  // Flow control and focus are fire-and-forget: a keystroke must not wait for a
  // round trip, and a malformed credit frame is dropped rather than surfaced.
  ipcMain.on(IPC.terminalAck, (event, input: unknown) => {
    try {
      const parsed = parseTerminalAck(input);
      deps.terminal.ack(event.sender.id, parsed.terminalId, parsed.bytes);
    } catch {
      // An invalid credit frame only delays the PTY; it is not user-facing.
    }
  });
  ipcMain.on(IPC.terminalFocus, (event, focused: unknown) => {
    if (typeof focused === "boolean") deps.terminal.setFocus(event.sender.id, focused);
  });
  // The extension TUI surface reports keyboard ownership so main can route a
  // menu/context-menu Paste that `webContents.paste()` cannot deliver to a
  // non-editable frame (2026-11-18 questionnaire paste plan).
  ipcMain.on(IPC.tuiFocus, (event, input: unknown) => {
    const parsed = parseTuiFocus(input);
    if (parsed) deps.tui.setFocus(event.sender.id, parsed.focused ? parsed.tabId : null);
  });

  ipcMain.handle(IPC.projectsGet, () => deps.projects.get());
  ipcMain.handle(IPC.projectsMutate, (_event, input: unknown) =>
    deps.projects.mutate(parseProjectMutation(input)),
  );
  ipcMain.handle(IPC.projectsCreate, (_event, input: unknown) =>
    deps.projects.create(parseCreateProjectInput(input)),
  );
  ipcMain.handle(IPC.projectsCreateDefault, () => deps.projects.createDefault());
  ipcMain.handle(IPC.projectsClone, (_event, input: unknown) =>
    deps.projects.clone(parseCloneProjectInput(input)),
  );
  ipcMain.handle(IPC.projectsAction, (_event, input: unknown) =>
    deps.projects.action(parseProjectActionInput(input)),
  );
  ipcMain.handle(IPC.projectsSetSettings, (_event, input: unknown) =>
    deps.projects.setSettings(parseProjectSettingsToggle(input)),
  );

  ipcMain.handle(IPC.officeGet, () => deps.officeSetup.getView());
  ipcMain.handle(IPC.officeStart, () => deps.officeSetup.start());
  ipcMain.handle(IPC.officeRetry, (_event, step: unknown) => {
    if (!isOfficeSetupStepId(step)) {
      throw new Error(`office: unknown setup step ${String(step)}`);
    }
    return deps.officeSetup.retryStep(step);
  });
  ipcMain.handle(IPC.officeCancel, () => deps.officeSetup.cancel());
  ipcMain.handle(IPC.officeRefreshHealth, () => deps.officeSetup.refreshHealth());
  ipcMain.handle(IPC.officeUnsideload, () => deps.officeSetup.unsideload());
  ipcMain.handle(IPC.officeDiagnostics, () => deps.officeSetup.diagnostics());
  ipcMain.handle(IPC.officeStopRun, () => deps.officeRun.stop());
  ipcMain.handle(IPC.officeDocuments, () => deps.officeDocuments.get());
  ipcMain.handle(IPC.officeDocumentsRefresh, () => deps.officeDocuments.refresh());
  ipcMain.handle(IPC.officeBridgeConnect, (_event, input: unknown) => {
    const { tabId, takeover } = parseBridgeControlInput(input);
    return deps.officeControl.connect(tabId, { takeover });
  });
  ipcMain.handle(IPC.officeBridgeClose, (_event, tabId: unknown) => {
    return deps.officeControl.close(parseBridgeTabId(tabId));
  });
  ipcMain.handle(IPC.officeBridgeRestart, (_event, input: unknown) => {
    const { tabId, takeover } = parseBridgeControlInput(input);
    return deps.officeControl.restart(tabId, { takeover });
  });
  // Same implementation as `app:reveal-path` — one path-validation rule.
  ipcMain.handle(IPC.officeReveal, (_event, target: unknown) => deps.revealPath(target));

  ipcMain.handle(IPC.integrationsGet, () => deps.integrations.get());
  ipcMain.handle(IPC.integrationsRecordOffice, (_event, patch: unknown) =>
    deps.integrations.recordOffice(patch),
  );

  ipcMain.handle(IPC.webOpen, (_event, input: unknown) => deps.web.open(parseWebOpen(input)));
  ipcMain.handle(IPC.webSetBounds, (event, tabId: unknown, bounds: unknown) => {
    const id = requireRealTabId(deps, tabId);
    const parsed = sanitizeWebTabBounds(bounds);
    if (!parsed) throw new Error("web: a bounds rectangle is required");
    // The renderer measures CSS pixels; Electron's setBounds takes window DIPs.
    return deps.web.setBounds(id, cssPxBoundsToDip(parsed, senderZoom(event)));
  });
  ipcMain.handle(IPC.webCommand, (_event, tabId: unknown, command: unknown) => {
    const id = requireRealTabId(deps, tabId);
    const parsed = parseWebCommand(command);
    if (!parsed) throw new Error("web: unsupported web command");
    return deps.web.command(id, parsed);
  });
  ipcMain.handle(IPC.webNavigationDecision, (_event, decision: unknown) => {
    const parsed = sanitizeWebNavigationDecision(decision);
    if (!parsed) throw new Error("web: invalid navigation decision");
    return deps.web.decideNavigation(parsed);
  });

  ipcMain.handle(IPC.diagnosticsGet, () => deps.diagnostics.get());
  ipcMain.handle(IPC.diagnosticsExport, () => deps.diagnostics.export());
  ipcMain.handle(IPC.diagnosticsSave, () => deps.diagnostics.save());
  ipcMain.handle(IPC.diagnosticsRecord, (_event, value: unknown) => {
    // Validation lives here: an unknown/malformed report is dropped, not stored.
    if (!parseReportedIncident(value)) return false;
    return deps.diagnostics.record(value);
  });

  ipcMain.handle(IPC.updatesGet, () => deps.updates.get());
  ipcMain.handle(IPC.updatesCheck, () => deps.updates.check());
  ipcMain.handle(IPC.updatesDownload, () => deps.updates.download());
  ipcMain.handle(IPC.updatesInstall, () => deps.updates.install());
  ipcMain.handle(IPC.updatesClearProblem, () => deps.updates.clearProblem());

  // Source control (git-checkpoint plan step 7). Every handler resolves the
  // folder against the allowlist first, so git only ever runs in a folder the
  // user opened; the action payload is then parsed against the closed union.
  ipcMain.handle(IPC.gitSnapshot, async (_event, projectPath: unknown) =>
    deps.git.snapshot(await deps.git.resolveProjectPath(projectPath)),
  );
  ipcMain.handle(IPC.gitRefresh, async (_event, projectPath: unknown) =>
    deps.git.refresh(await deps.git.resolveProjectPath(projectPath)),
  );
  ipcMain.handle(IPC.gitWatch, async (_event, projectPath: unknown, enabled: unknown) => {
    const path = await deps.git.resolveProjectPath(projectPath);
    if (typeof enabled !== "boolean") throw new Error("git: enabled must be a boolean");
    return deps.git.watch(path, enabled);
  });
  ipcMain.handle(IPC.gitAction, async (_event, projectPath: unknown, action: unknown) => {
    const path = await deps.git.resolveProjectPath(projectPath);
    const parsed = parseGitAction(action);
    if (!parsed) throw new Error("git: unsupported action");
    return deps.git.action(path, parsed);
  });
  ipcMain.handle(IPC.gitDiff, async (_event, projectPath: unknown, request: unknown) =>
    deps.git.diff(await deps.git.resolveProjectPath(projectPath), parseGitDiffRequest(request)),
  );
  ipcMain.handle(IPC.gitLog, async (_event, projectPath: unknown, request: unknown) =>
    deps.git.log(await deps.git.resolveProjectPath(projectPath), parseGitLogRequest(request)),
  );
  ipcMain.handle(IPC.gitHeadMessage, async (_event, projectPath: unknown) =>
    deps.git.headMessage(await deps.git.resolveProjectPath(projectPath)),
  );
  ipcMain.handle(IPC.gitBranches, async (_event, projectPath: unknown) =>
    deps.git.branches(await deps.git.resolveProjectPath(projectPath)),
  );
  ipcMain.handle(IPC.gitCommitContext, async (_event, projectPath: unknown) =>
    deps.git.commitContext(await deps.git.resolveProjectPath(projectPath)),
  );

  // Folder checkpoints (git-checkpoint plan step 21). Same two rules as git: the
  // folder must be one the app has open, and the action must parse against the
  // closed union before the store sees it. `restore` is the one action that can
  // overwrite work, so it re-validates its ref here as well.
  ipcMain.handle(IPC.checkpointsGet, async (_event, projectPath: unknown) =>
    deps.checkpoints.get(await deps.checkpoints.resolveProjectPath(projectPath)),
  );
  ipcMain.handle(IPC.checkpointsRefresh, async (_event, projectPath: unknown) =>
    deps.checkpoints.refresh(await deps.checkpoints.resolveProjectPath(projectPath)),
  );
  ipcMain.handle(IPC.checkpointsAction, async (_event, projectPath: unknown, action: unknown) => {
    const path = await deps.checkpoints.resolveProjectPath(projectPath);
    const parsed = parseCheckpointAction(action);
    if (!parsed) throw new Error("checkpoints: unsupported action");
    return deps.checkpoints.action(path, parsed);
  });

  // Workspace file access (2026-11-01 plan). The folder allowlist is applied
  // before the service sees the request; the service then applies the realpath
  // containment guard and returns a result envelope.
  ipcMain.handle(IPC.workspaceListDirectory, async (_event, input: unknown) => {
    const request = parseWorkspaceDirectory(input);
    const projectPath = await deps.workspace.resolveProjectPath(request.projectPath);
    return deps.workspace.listDirectory({ ...request, projectPath });
  });
  ipcMain.handle(IPC.workspaceListFiles, async (_event, input: unknown) => {
    const record = asRecord(input);
    const projectPath = await deps.workspace.resolveProjectPath(record.projectPath);
    const limit =
      typeof record.limit === "number" && Number.isFinite(record.limit) ? record.limit : undefined;
    return deps.workspace.listFiles({ projectPath, ...(limit === undefined ? {} : { limit }) });
  });
  ipcMain.handle(IPC.workspaceSearchFiles, async (_event, input: unknown) => {
    const request = parseWorkspaceSearch(input);
    const projectPath = await deps.workspace.resolveProjectPath(request.projectPath);
    return deps.workspace.searchFiles({ ...request, projectPath });
  });
  ipcMain.handle(IPC.workspaceReadFile, async (_event, input: unknown) => {
    const request = parseWorkspacePath(input);
    const projectPath = await deps.workspace.resolveProjectPath(request.projectPath);
    return deps.workspace.readFile({ ...request, projectPath });
  });
  ipcMain.handle(IPC.workspaceStat, async (_event, input: unknown) => {
    const request = parseWorkspacePath(input);
    const projectPath = await deps.workspace.resolveProjectPath(request.projectPath);
    return deps.workspace.stat({ ...request, projectPath });
  });
  ipcMain.handle(IPC.workspaceWriteFile, async (_event, input: unknown) => {
    const request = parseWorkspaceWrite(input);
    const projectPath = await deps.workspace.resolveProjectPath(request.projectPath);
    return deps.workspace.writeFile({ ...request, projectPath });
  });
  ipcMain.handle(IPC.workspaceCreate, async (_event, input: unknown) => {
    const request = parseWorkspaceCreate(input);
    const projectPath = await deps.workspace.resolveProjectPath(request.projectPath);
    return deps.workspace.create({ ...request, projectPath });
  });
  ipcMain.handle(IPC.workspaceRename, async (_event, input: unknown) => {
    const request = parseWorkspaceRename(input);
    const projectPath = await deps.workspace.resolveProjectPath(request.projectPath);
    return deps.workspace.rename({ ...request, projectPath });
  });
  ipcMain.handle(IPC.workspaceDelete, async (_event, input: unknown) => {
    const request = parseWorkspaceDelete(input);
    const projectPath = await deps.workspace.resolveProjectPath(request.projectPath);
    return deps.workspace.delete({ ...request, projectPath });
  });
  ipcMain.handle(IPC.workspaceTransfer, async (_event, input: unknown) => {
    const request = parseWorkspaceTransfer(input);
    const [sourceProjectPath, targetProjectPath] = await Promise.all([
      deps.workspace.resolveProjectPath(request.sourceProjectPath),
      deps.workspace.resolveProjectPath(request.targetProjectPath),
    ]);
    return deps.workspace.transfer({ ...request, sourceProjectPath, targetProjectPath });
  });
  ipcMain.handle(IPC.workspaceReveal, async (_event, input: unknown) => {
    const request = parseWorkspacePath(input);
    const projectPath = await deps.workspace.resolveProjectPath(request.projectPath);
    return deps.workspace.reveal({ ...request, projectPath });
  });
  ipcMain.handle(IPC.workspaceEditorConfig, async (_event, input: unknown) => {
    const request = parseWorkspacePath(input);
    const projectPath = await deps.workspace.resolveProjectPath(request.projectPath);
    return deps.workspace.editorConfig({ ...request, projectPath });
  });
  ipcMain.handle(IPC.workspaceReadBackup, (_event, tabId: unknown) =>
    deps.workspace.readBackup(parseWorkspaceTabId(tabId)),
  );
  ipcMain.handle(IPC.workspaceWriteBackup, (_event, value: unknown) => {
    const backup = sanitizeEditorBackup(value);
    if (!backup) throw new Error("workspace: invalid editor backup");
    return deps.workspace.writeBackup(backup);
  });
  ipcMain.handle(IPC.workspaceDeleteBackup, (_event, tabId: unknown) =>
    deps.workspace.deleteBackup(parseWorkspaceTabId(tabId)),
  );
  ipcMain.handle(IPC.workspaceFormat, async (_event, value: unknown) => {
    const record = asRecord(value);
    const base = parseWorkspacePath(record);
    if (typeof record.languageId !== "string" || typeof record.text !== "string") {
      throw new Error("workspace: format requires a language and text");
    }
    const projectPath = await deps.workspace.resolveProjectPath(base.projectPath);
    return deps.workspace.format({
      ...base,
      projectPath,
      languageId: record.languageId,
      text: record.text,
    });
  });
}

/** The default `revealPath` implementation: a non-empty string reveals, nothing else. */
export function revealPathWithShell(target: unknown): boolean {
  if (typeof target !== "string" || target.length === 0) return false;
  try {
    shell.showItemInFolder(target);
    return true;
  } catch {
    return false;
  }
}

/** The default `setTitle` implementation: bounded, single-line. */
export function sanitizeTitle(title: unknown): string | null {
  if (typeof title !== "string") return null;
  const cleaned = title.replace(/[\r\n\t]+/g, " ").trim();
  if (cleaned.length === 0) return null;
  return cleaned.slice(0, MAX_TITLE_LENGTH);
}
