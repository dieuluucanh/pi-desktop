import type { HostMethod } from "../shared/host-protocol";
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  ATTACHMENT_DELIVERY_VERSION,
  ATTACHMENT_LIMITS,
  attachmentTranscriptCard,
  isAttachmentId,
  isWellFormedAttachmentText,
  validateAttachmentPromptRequest,
  type AttachmentAttemptId,
  type AttachmentDeliveryPlan,
  type AttachmentDeliveryScope,
  type AttachmentPlanId,
  type AttachmentModelIdentity,
  type AttachmentPromptResult,
  type AttachmentSubmissionAssociation,
  type AttachmentTranscriptCard,
  type AttachmentTurnId,
  type AuthorizedAttachmentAsset,
} from "../shared/attachments";
import {
  createAttachmentPlanInput,
  createAttachmentReadinessPolicyContext,
  estimateAttachmentHistory,
} from "./attachment-context";
import { evaluateModelChange, evaluatePromptRoute } from "./prompt-route-policy";
import { createAttachmentDispatchCoordinator } from "./attachment-dispatch";
import {
  createAttachmentPlanner,
  evaluateAttachmentPolicy,
  type AttachmentPlanInput,
  type AttachmentPolicyAsset,
} from "./attachment-plan";
import { validateLegacyImages } from "./legacy-image-compat";
import {
  materializeAttachmentPrompt,
  type MaterializedAttachmentPrompt,
} from "./attachment-materialize";
import type { AttachmentTransferReader, AttachmentTransferStore } from "./attachment-transfer";
import type {
  AttachmentImagePreparationStore,
  PreparationPart,
} from "./attachment-image-preparation";
import {
  KEYBINDING_DEFINITIONS,
  resolveKeybindings as resolveEffectiveKeybindings,
} from "../shared/keybindings";
import {
  SCOPE_PATTERN_MAX_LENGTH,
  effectiveScopePatterns,
  hasExactScopeRef,
  normalizeScopePatterns,
  scopeKeys,
  scopeWriteTarget,
} from "../shared/model-scope";
import type { ScopeDiagnosticInfo, ScopeSnapshot } from "../shared/model-scope";
import type { ExtensionRuntimeErrorSummary } from "../shared/resources";
import type { SettingsScope } from "../shared/settings-schema";
import type { HostOpenTimings } from "../shared/performance";
import {
  eventToFrame,
  sessionSnapshot,
  type SessionSnapshot,
  type SessionStateLike,
} from "./events";
import {
  createProjectTrust,
  type ProjectTrust,
  type TrustAnswer,
  type TrustStoreLike,
} from "./project-trust";
import { createCommandHandlers, runCommand, type CommandRunner } from "./commands";
import {
  createContributionHost,
  type ContributionBridge,
  type ContributionBus,
  type ContributionHost,
} from "./contributions";
import {
  type ComposerTransformControlPort,
  type ComposerTransformHost,
} from "./composer-transform";
import { COMPOSER_CONTROL_KIND as COMPOSER_CONTROL_CONTRIBUTION_KIND } from "../shared/composer-transform";
import {
  resolveComposerControlTargets,
  resolveComposerOperationCommands,
} from "../shared/composer-transform";
import {
  WORKFLOW_OWNER_ID,
  WORKFLOW_PUBLIC_COMMAND,
  resolveWorkflowRefinementSource,
  type WorkflowRefinementProvenance,
} from "../shared/workflow-bundle";
import {
  createSessionHostBridge,
  type RelatedSessionOwner,
  type SessionHostBridge,
} from "./related-sessions";
import {
  RELATED_SESSION_VERSION,
  validateBootstrapEntries,
  type RelatedSessionCapabilities,
  type SessionBootstrapEntry,
} from "../shared/related-sessions";
import { isTrustAnswer } from "../shared/projects";
import { createPromptOriginTracker } from "./prompt-origin";
import { createQueueOriginTracker, type QueueKind } from "./queue-origin";
import { createSettingsHandlers, SettingsError, type SettingsPort } from "./settings";
import { createShortcutHandlers, ShortcutError, type ShortcutRunner } from "./shortcuts";
import { createThemeHandlers, type ThemePort } from "./themes";
import {
  createKeybindingHandlers,
  parseKeybindingsDocument,
  type KeybindingPort,
} from "./keybindings";
import { buildResourcesSnapshot } from "./resources";
import type { WorkflowBuiltinResolution } from "./workflow-builtin";
import type { FileListing } from "../workspace/file-listing";
import type { WorkspaceReadResult } from "../workspace/workspace-files";
import type { HostHandler } from "./service";

/**
 * The host's session core (plan step 5): it owns the live `AgentSession`, keeps
 * the app's state snapshot fresh, mirrors SDK events into host frames and answers
 * the session/conversation/state methods of the protocol.
 *
 * Every SDK contact is injected (`createRuntime`, `trustStore`, `requiresTrust`,
 * `bindSession`), so this module has no `@earendil-works/*` import: the
 * composition root `src/host/index.ts` supplies the real adapters from
 * `src/host/sdk/index.ts`.
 */

/** What `clearQueue` reports back about the messages it removed. */
export interface ClearedQueue {
  steering?: readonly string[];
  followUp?: readonly string[];
}

/**
 * The host's `clearQueue` answer: the user's cleared texts plus how many
 * extension-owned turns the SDK's all-or-nothing clear discarded.
 */
export interface ClearQueueResult {
  cleared: ClearedQueue | null;
  dropped: number;
}

/**
 * Opaque, Pi-owned payloads forwarded verbatim (session tree nodes, `Settings`
 * objects, statistics). Their fields belong to the SDK, so the host hands them
 * through instead of re-declaring a shape it would then have to keep in sync.
 */
export type PiPayload = object;

/** The narrow `AgentSession` surface the core drives. */
export interface HostSession extends SessionStateLike {
  subscribe?(listener: (event: { type: string; [key: string]: unknown }) => void): () => void;
  prompt(text: string, options?: unknown): Promise<void>;
  steer?(text: string, images?: unknown, options?: { source?: string }): Promise<unknown>;
  followUp?(text: string, images?: unknown, options?: { source?: string }): Promise<unknown>;
  abort?(): Promise<void>;
  clearQueue?(): ClearedQueue;
  executeBash?(
    command: string,
    onChunk?: (chunk: string) => void,
    options?: { excludeFromContext?: boolean; id?: string; operations?: unknown },
  ): Promise<BashResultLike>;
  /** Records a result an extension already produced (`user_bash` replacement). */
  recordBashResult?(
    command: string,
    result: BashResultLike,
    options?: { excludeFromContext?: boolean },
  ): void;
  abortBash?(): void;
  isBashRunning?: boolean;
  setModel?(model: unknown, options?: unknown): Promise<void>;
  cycleModel?(direction?: "forward" | "backward", options?: unknown): Promise<unknown>;
  setThinkingLevel?(level: string, options?: unknown): void;
  /** Returns the new level upstream; the host reports it through the snapshot. */
  cycleThinkingLevel?(options?: unknown): void;
  setActiveToolsByName?(names: string[]): void;
  setAutoCompactionEnabled?(enabled: boolean): void;
  setAutoRetryEnabled?(enabled: boolean): void;
  abortRetry?(): void;
  abortCompaction?(): void;
  abortBranchSummary?(): void;
  setSteeringMode?(mode: string): void;
  setFollowUpMode?(mode: string): void;
  getLastAssistantText?(): string | undefined;
  /** Models the user has scoped through `enabledModels`, with their own thinking level. */
  scopedModels?: readonly unknown[];
  /**
   * Replaces the live scope (Pi's `AgentSession.setScopedModels`). The model
   * dialog's star applies a scope edit to the running session without waiting
   * for a reload, so extension pickers and `cycleModel` see it immediately.
   */
  setScopedModels?(scopedModels: readonly unknown[]): void;
  /**
   * Pi's `ModelRuntime`, reached the way the RPC mode does: the picker needs the
   * available catalog and the per-provider credential state (plan step 8), and
   * both are forwarded rather than re-derived from the environment.
   */
  modelRuntime?: {
    getAvailableSnapshot?(): readonly unknown[];
    getProviderAuthStatus?(
      providerId: string,
    ): { configured?: boolean; source?: string; label?: string } | undefined;
  };
  /** Command/template/skill sources, mirroring Pi's RPC `get_commands`. */
  extensionRunner?: {
    getRegisteredCommands?: () => readonly unknown[];
    /**
     * The entry-renderer lookup (`registerEntryRenderer`), used to tell the app
     * whether a bare `custom` entry has anything to display. Structural so the
     * core stays SDK-free.
     */
    getEntryRenderer?: (customType: string) => unknown;
    /**
     * Live `extension_error` history (plan step 13): Pi reports an error an
     * extension threw while handling an event, which a loader error cannot show.
     */
    onError?: (listener: (error: unknown) => void) => () => void;
    /**
     * Extension-registered shortcuts (plan step 15). The composition root
     * wraps this in an SDK adapter; the core only checks presence and
     * forwards it opaquely, so the fields stay `unknown` and any SDK shape
     * satisfies them.
     */
    getShortcuts?: unknown;
    getShortcutDiagnostics?: unknown;
    createContext?: unknown;
  };
  promptTemplates?: readonly unknown[];
  resourceLoader?: {
    getSkills?: () => { skills?: readonly unknown[] };
    /** The four loader collections the Extensions hub reports (plan step 13). */
    getExtensions?: () => unknown;
    getPrompts?: () => unknown;
    getThemes?: () => unknown;
  };
  compact?(instructions?: string): Promise<unknown>;
  reload?(options?: unknown): Promise<void>;
  /** Blocks until the session is idle; `ExtensionCommandContextActions.waitForIdle`. */
  waitForIdle?(): Promise<void>;
  /**
   * Branch navigation inside the session file (plan step 11): unlike `fork`,
   * which creates a new JSONL, this moves the leaf in place. The session owns it
   * because it also refreshes agent state and emits the SDK's `session_tree`
   * event, which the TUI selector relies on.
   */
  navigateTree?(
    targetId: string,
    options?: {
      summarize?: boolean;
      customInstructions?: string;
      replaceInstructions?: boolean;
      label?: string;
    },
  ): Promise<{ editorText?: string; cancelled: boolean }>;
  /** Exports the session to a standalone HTML file; returns the written path. */
  exportToHtml?(outputPath?: string, options?: { themeName?: string }): Promise<string>;
  /** Pi's own JSONL export (plan step 14); synchronous and path-returning. */
  exportToJsonl?(outputPath?: string): string;
}

export interface SessionManagerLike {
  /** Creates a new on-disk session (the JSONL header is written by the SDK). */
  create(cwd: string, sessionDir?: string): SessionManagerHandle;
  open(path: string, sessionDir?: string, cwdOverride?: string): SessionManagerHandle;
  list?(cwd: string, sessionDir?: string): Promise<unknown[]>;
}

export interface SessionManagerHandle {
  /** Persists the session (the SDK writes the v3 JSONL header) and names it. */
  appendSessionInfo?(name: string): string;
  /**
   * Writes one entry to the JSONL before the runtime is created. Used for the
   * bounded related-session bootstrap, which must be visible to extensions on
   * their `session_start` (never as a turn trigger).
   */
  appendMessage?(message: unknown): string;
  getSessionFile?(): string | undefined;
  /** Session tree access for `entries.get` / `tree.get` / `session.forkMessages`. */
  getEntries?(): readonly unknown[];
  getBranch?(fromId?: string): readonly unknown[];
  getTree?(): PiPayload;
  getLeafId?(): string | undefined;
  /** Sets or clears a display label on a tree entry (plan step 11). */
  appendLabelChange?(targetId: string, label: string | undefined): string;
  [key: string]: unknown;
}

export interface RuntimeHandleLike {
  readonly session: HostSession;
  readonly services: { settingsManager?: SettingsLike; cwd?: string } | undefined;
}

/** Pi's `BashResult`, structurally: `executeBash` resolves to exactly this. */
export interface BashResultLike {
  output: string;
  exitCode?: number;
  cancelled?: boolean;
  truncated?: boolean;
  fullOutputPath?: string;
}

/**
 * Pi's `user_bash` hook (plan step 7): an extension may supply `operations` for
 * the real executor or replace the execution with its own `result`. The port
 * lives in `src/host/sdk/bash.ts`; the core only sees this narrow shape.
 */
export interface BashRunOutcome {
  operations?: unknown;
  result?: BashResultLike;
}

export interface BashPort {
  run(
    command: string,
    options: { excludeFromContext: boolean; cwd: string },
  ): Promise<BashRunOutcome>;
}

export interface AttachmentDispatchPortInput {
  readonly session: HostSession;
  readonly turnId: AttachmentTurnId;
  readonly attemptId: AttachmentAttemptId;
  readonly planId: AttachmentPlanId;
  readonly sourceTextSha256: string;
  readonly scope: AttachmentDeliveryScope;
  readonly assets: readonly AuthorizedAttachmentAsset[];
  readonly expectedModel: AttachmentModelIdentity;
  readonly text: string;
  readonly images: MaterializedAttachmentPrompt["images"];
  revalidate(): Promise<boolean>;
  isCurrent(): boolean;
  onLateFailure?(): void;
}

export interface RuntimeLike {
  get session(): HostSession;
  get services(): { settingsManager?: SettingsLike; cwd?: string };
  newSession?(options?: unknown): Promise<{ cancelled: boolean }>;
  switchSession?(path: string, options?: unknown): Promise<{ cancelled: boolean }>;
  clone?(options?: unknown): Promise<{ cancelled: boolean }>;
  fork?(entryId: string, options?: unknown): Promise<{ cancelled: boolean; selectedText?: string }>;
  /** JSONL import (plan step 14): replaces the live session from a file. */
  importFromJsonl?(inputPath: string, cwdOverride?: string): Promise<{ cancelled: boolean }>;
  setRebindSession?(rebind?: () => Promise<void>): void;
  dispose?(): Promise<void>;
}

export interface SettingsLike {
  /** Pi's `Settings` objects, forwarded verbatim (see the control core). */
  getGlobalSettings?(): PiPayload;
  getProjectSettings?(): PiPayload;
  /** The effective `enabledModels` after Pi's project-over-global merge. */
  getEnabledModels?(): string[] | undefined;
  reload?(): Promise<void>;
  flush?(): Promise<void>;
  drainErrors?(): unknown[];
}

/** One scope diagnostic, shared with the renderer's model-scope snapshot. */
export type ModelScopeDiagnosticInfo = ScopeDiagnosticInfo;

export interface ModelScopeResolution {
  scopedModels: readonly unknown[];
  diagnostics: readonly ModelScopeDiagnosticInfo[];
}

export interface ModelScopeToggleInput {
  patterns: readonly string[] | undefined;
  runtime: unknown;
  provider: string;
  id: string;
  enabled: boolean;
  /** The project settings toggle's target; absent means derive from the file. */
  scope?: SettingsScope;
}

export interface ModelScopeToggleResult extends ModelScopeResolution {
  /** `undefined` means "no scope": the handler deletes `enabledModels`. */
  patterns: string[] | undefined;
}

/**
 * The model-scope adapter (implemented in `src/host/sdk/model-scope.ts`).
 * Injected so this core stays SDK-free: it resolves `enabledModels` into models
 * and rewrites the pattern list for one star toggle.
 */
export interface ModelScopePort {
  resolve(patterns: readonly string[] | undefined, runtime: unknown): Promise<ModelScopeResolution>;
  toggle(input: ModelScopeToggleInput): Promise<ModelScopeToggleResult>;
}

export interface SessionRuntimeRequest {
  cwd: string;
  agentDir: string;
  sessionManager: SessionManagerHandle;
  npmCommand?: readonly string[] | null;
  /**
   * The shared extension event bus (`pi.events`), supplied by the composition
   * root from `src/host/sdk`. Passing it into the runtime loader is what makes
   * an extension's `pi.events` the same instance the contribution bridge uses.
   */
  eventBus?: ContributionBus | null;
  /** Safe mode (plan step 22): load no third-party extensions/skills/prompts/themes. */
  safeMode?: boolean;
  /** Whether the project is trusted, so its `.pi/settings.json` may be read. */
  projectTrusted?: boolean;
  /**
   * The bundled checkpoint extension's path (git-checkpoint plan step 24). The
   * composition root resolves it next to the host bundle; safe mode ignores it.
   */
  checkpointsExtensionPath?: string | null;
  /**
   * The bundled Workflow copy as `builtin:workflow` (plan step 27). The runtime
   * adapter turns a registered resolution into the loader's `extensionFactories`;
   * the SDK then owns enable/disable (`-builtin:workflow`, trust, safe mode) and
   * replacement by an installed copy.
   */
  workflowBuiltin?: WorkflowBuiltinResolution | null;
  /**
   * Sub-phase timings this request wants reported (2026-11-07 plan). Passed
   * through to the SDK adapter, which owns `services`/`scope`/`session`.
   */
  onPhase?: (phase: "services" | "scope" | "session", ms: number) => void;
}

/**
 * The SDK-free ports the composition root needs to build the composer-transform
 * host. Registrations and the command runner are getters because a rebind can
 * replace the live extension runner.
 */
export interface ComposerTransformFactoryOptions {
  bus?: ContributionBus | null;
  controls: ComposerTransformControlPort;
  registrations(): readonly unknown[];
  commands(): CommandRunner | null;
  binding(): { sessionId: string | null; epoch: number };
  emit(event: string, payload?: unknown, sessionId?: string): void;
  onError(error: unknown): void;
  log(line: string): void;
}

interface AttachmentSubmissionTranscriptRecord {
  readonly association: AttachmentSubmissionAssociation;
  /** Exact message object from its persisted SessionManager entry. */
  readonly message: unknown;
}

export interface SessionCoreDeps {
  cwd: string;
  agentDir: string;
  sessionDir?: string;
  npmCommand?: readonly string[] | null;
  /** Safe mode (plan step 22): the runtime is built with every loader disabled. */
  safeMode?: boolean;
  /** The bundled checkpoint extension (git-checkpoint plan step 24). Safe mode wins. */
  checkpointsExtensionPath?: string | null;
  /**
   * The bundled Workflow builtin (plan step 27), resolved once per host process.
   * Used for the runtime request *and* for `resources.list`, so the Extensions
   * hub reports the same copy/version the session registered.
   */
  workflowBuiltin?: WorkflowBuiltinResolution | null;
  /** Creates the SDK runtime (see `src/host/sdk/index.ts`). */
  createRuntime(
    request: SessionRuntimeRequest,
  ): Promise<{ runtime: RuntimeLike; session: HostSession }>;
  /** Opens an existing session JSONL file. */
  openSessionManager?(sessionFile: string, cwd: string, sessionDir?: string): SessionManagerHandle;
  /** Creates a new session manager (defaults to `openSessionManager`'s counterpart). */
  newSessionManager?(cwd: string, sessionDir?: string): SessionManagerHandle;
  trustStore?: TrustStoreLike;
  requiresTrust?(cwd: string): boolean;
  /**
   * Workspace files for `@` completion (plan step 7). The root is this host's
   * own cwd, never a renderer-supplied path, so the listing cannot escape the
   * session it belongs to.
   */
  listFiles?(cwd: string, options: { limit?: number }): Promise<FileListing>;
  /**
   * Reads one workspace file for `files.read` (plan step 23). The root is this
   * host's own cwd and the injected implementation enforces path containment
   * (lexical + symlink), so a renderer-supplied path cannot leave the session.
   */
  readWorkspaceFile?(
    cwd: string,
    path: string,
    options?: { limit?: number },
  ): Promise<WorkspaceReadResult>;
  /**
   * Writes one workspace file for `files.write` (plan step 23), with the same
   * containment rule as `readWorkspaceFile`.
   */
  writeWorkspaceFile?(
    cwd: string,
    path: string,
    text: string,
  ): Promise<{ path: string; relativePath: string; bytes: number }>;
  /**
   * Injected by the extension UI host (plan step 16). Receives the live session
   * *and* its runtime: binding an extension's UI context needs the runtime's
   * session-replacement commands (`newSession`/`fork`/`switchSession`), which do
   * not live on the session itself.
   */
  bindSession?(session: HostSession, runtime: RuntimeLike): Promise<void>;
  /**
   * The shared extension event bus (`pi.events`) for this host process. The
   * composition root supplies the same instance it hands the runtime loader, so
   * extension publications and the contribution bridge meet on one bus.
   */
  contributionBus?: ContributionBus | null;
  /**
   * Wires the generic contribution registry to the extension event bus
   * (orchestrator plan step 8). Null/absent means no native contributions: the
   * registry still answers `contributions.state` with an empty, supported
   * snapshot, so a renderer never falls back to parsing extension status text.
   */
  createContributionBridge?(host: ContributionHost): ContributionBridge | null;
  /**
   * Composer-transform operation host (prompt-refinement row 14). The
   * composition root supplies the SDK ports from `src/host/sdk/composer-transform.ts`;
   * the core stays SDK-free. Absent means this host advertises no
   * composer-transform capability and the renderer keeps the text fallback.
   */
  createComposerTransformHost?(
    options: ComposerTransformFactoryOptions,
  ): ComposerTransformHost | null;
  /**
   * Observes extension-driven model/thinking selections (workflow `/profile`,
   * role switches). Pi announces `model_select` only on the extension runner,
   * never on the session's subscriber stream, so the core needs this port to
   * refresh its state snapshot. The returned disposer restores the runner and
   * is called on rebind and dispose.
   */
  observeModelChanges?(session: HostSession, onChange: () => void): () => void;
  /**
   * Per-model supported thinking levels for `model.available` (2026-10-31 UI
   * plan). The SDK adapter lives in `src/host/sdk/model-thinking.ts`; the core
   * stays SDK-free. Missing means the renderer simply has no preview.
   */
  describeModelThinking?(models: readonly unknown[]): Record<string, string[]>;
  /**
   * Settings writes (plan step 12). The composition root supplies the SDK port
   * built over this session's own manager, so `settings.set` here is visible to
   * the session without a second manager.
   */
  createSettingsPort?(manager: SettingsLike | null, cwd: string): SettingsPort;
  /**
   * The model-scope adapter. Session creation resolves the scope in
   * `src/host/sdk/index.ts`; this port is for the live edits
   * (`model.scope.apply` / `model.scope.toggle`).
   */
  modelScope?: ModelScopePort;
  /**
   * Theme catalogue (plan step 15). Built over the session's own manager and
   * loader when a session is open, so the active theme and project themes are
   * the running truth; null answers `not_implemented`.
   */
  createThemePort?(input: { manager: unknown; loader: unknown }): ThemePort | null;
  /**
   * Profile keybindings (plan step 15). `keybindings.json` is profile-wide,
   * so one port serves the whole host process.
   */
  keybindingPort?: KeybindingPort;
  /**
   * Wraps the session's live `extensionRunner` in the SDK shortcut adapter
   * (plan step 15). Lives in `src/host/sdk/*`; the core only sees
   * `ShortcutRunner`.
   */
  wrapShortcutRunner?(runner: unknown): ShortcutRunner | null;
  /**
   * Wraps the session's live `extensionRunner` in the SDK command adapter
   * (2026-10-24 command parity plan). Lives in `src/host/sdk/*`; the core only
   * sees `CommandRunner`, so command execution and argument completion stay
   * testable with a fictitious runner.
   */
  wrapCommandRunner?(runner: unknown): CommandRunner | null;
  /**
   * Wraps the session's live `extensionRunner` in the SDK `user_bash` adapter
   * (plan step 7). Null means the runner has no hook and the host runs the
   * command itself, exactly as terminal Pi falls back when no extension
   * intercepts.
   */
  createBashPort?(session: HostSession): BashPort | null;
  /**
   * Pi's packaged changelog for `/changelog` (plan step 15). The SDK exports the
   * path, not the text, so the composition root reads it through the file port.
   */
  readChangelog?(): Promise<{ path: string; text: string | null }>;
  emit(event: string, payload?: unknown, sessionId?: string): void;
  now?: () => number;
  /** Creates the private bounded receiver with a live session/idle fence. */
  createAttachmentTransferStore?(
    current: (scope: AttachmentDeliveryScope) => boolean,
  ): AttachmentTransferStore;
  /**
   * Purpose-scoped original-image preparation receiver (plan step 6). It only
   * decodes/resizes an owner-checked original and hands prepared bytes back to
   * main; it creates no delivery representation and grants no renderer access.
   */
  createAttachmentImagePreparation?(): AttachmentImagePreparationStore;
  /** Public SDK adapter, injected from `src/host/sdk/attachments.ts`. */
  dispatchAttachmentPrompt?(input: AttachmentDispatchPortInput): Promise<AttachmentPromptResult>;
  /** SessionManager-backed attachment records, injected from `src/host/sdk/*`. */
  listAttachmentSubmissions?(session: HostSession): readonly AttachmentSubmissionAssociation[];
  /** Branch-scoped association plus its exact persisted message reference. */
  listAttachmentSubmissionHistory?(
    session: HostSession,
  ): readonly AttachmentSubmissionTranscriptRecord[];
  newAttachmentId?(): string;
}

export interface SessionCore {
  handlers(): Partial<Record<HostMethod, HostHandler>>;
  snapshot(): SessionSnapshot;
  session(): HostSession | null;
  /** Current session identity for event fencing (id + attachment epoch). */
  identity(): { sessionId: string | null; epoch: number };
  /**
   * Attachment protocol version this core actually supports, or null when a
   * required port/handler is missing (plan step 8). The greeting must reflect
   * this rather than a hard-coded value, and the release gate stays separate.
   */
  attachmentDeliverySupport(): number | null;
  /**
   * Phase breakdown of the last `session.create`/`session.resume` in this
   * process, or null before the first (2026-11-07 plan). Optional: the control
   * core has no session to open.
   */
  lastOpenTimings?(): HostOpenTimings | null;
  cwd(): string;
  dispose(): Promise<void>;
}

class SessionCoreError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.code = code;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

/** Never discard file references; only prompt has the bounded legacy image adapter. */
function rejectAttachmentFields(input: Record<string, unknown>, allowLegacyImages = false): void {
  const imageFields = allowLegacyImages ? ["image"] : ["images", "image"];
  const forbidden = [
    "attachments",
    "attachment",
    "attachmentDelivery",
    "attachmentPlan",
    ...imageFields,
  ];
  if (forbidden.some((key) => Object.prototype.hasOwnProperty.call(input, key))) {
    throw new SessionCoreError(
      "file references require the authorized attachment delivery flow",
      "bad_request",
    );
  }
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new SessionCoreError(`${field} must be a non-empty string`, "bad_request");
  }
  return value;
}

const ATTACHMENT_ORIGINAL_KINDS = [
  "text",
  "image",
  "pdf",
  "word",
  "spreadsheet",
  "presentation",
  "audio",
  "video",
  "other",
] as const;

export function createSessionCore(deps: SessionCoreDeps): SessionCore {
  const trust: ProjectTrust = createProjectTrust({
    store: deps.trustStore ?? { get: () => null, set: () => {} },
    requiresTrust: deps.requiresTrust ?? (() => false),
  });

  let cwd = deps.cwd;
  let session: HostSession | null = null;
  /** Monotonic per-host attachment counter; a reload keeps the id but bumps this. */
  let sessionEpoch = 0;
  let runtime: RuntimeLike | null = null;
  let manager: SessionManagerHandle | null = null;
  let unsubscribe: (() => void) | null = null;
  let unsubscribeErrors: (() => void) | null = null;
  let unsubscribeModelChanges: (() => void) | null = null;
  let settingsManager: SettingsLike | null = null;
  // Pairs each accepted prompt/command with the user message it produces, so
  // the renderer can name the command instead of showing its expanded body.
  const promptOrigins = createPromptOriginTracker();
  // Pairs each queued text with who queued it, from a before/after queue diff.
  const queueOrigins = createQueueOriginTracker();

  /**
   * Generic extension contributions (orchestrator plan step 8). One registry
   * per host process: it accepts validated envelopes from any extension, and
   * `contributions.run` executes an action through the live command runner so
   * the host validates provenance, availability and the command itself.
   */
  const contributionHost = createContributionHost({
    emit: (event, payload) => deps.emit(event, payload, session?.sessionId ?? undefined),
    runCommand: async (name, args) => {
      const runner = liveCommandRunner();
      if (!runner) return { ran: false, error: "no live extension command runner" };
      const result = await runCommand(runner, name, args, (report) =>
        deps.emit("extension_error", report, session?.sessionId ?? undefined),
      );
      return {
        ran: result.ran,
        ...(result.error === undefined ? {} : { error: result.error }),
      };
    },
    // Read the live transform host on every announce/probe. A host without the
    // injected SDK factory advertises nothing, so old publishers keep the
    // contribution/text-command fallback.
    capabilities: () => {
      if (!deps.createComposerTransformHost) return undefined;
      // A hello is a liveness announcement: a capability computation must never
      // throw out of it, or a publisher that only needs generic support stops
      // negotiating entirely. A failure here degrades to "no composer
      // capability" and is reported, never propagated.
      try {
        const transform = ensureComposerTransform();
        return transform ? { composerTransform: transform.capabilities() } : undefined;
      } catch (error) {
        recordRuntimeError(error);
        return undefined;
      }
    },
  });
  let contributionBridge: ContributionBridge | null = null;
  /**
   * Related-session bridge (orchestrator step 12). Ownership is derived from a
   * registered command's SDK source info, so `sourceBound` is honest: without a
   * command runner this capability is false and every request fails closed.
   */
  let relatedBridge: SessionHostBridge | null = null;

  /**
   * Host-minted capability grants for related-session requests. A grant is
   * bound to one registered command + session + epoch and expires; it is what
   * separates "this command exists" from "this extension was handed
   * authority". Delivered to the extension's companion `<command>-bridge`
   * command on bind, never persisted and never written to a prompt.
   */
  let relatedEpoch = 0;
  let grantSeq = 0;
  const issuedGrants = new Map<
    string,
    {
      ownerCommand: string;
      sessionId: string;
      epoch: number;
      expiresAt: number;
    }
  >();
  const sessionIdOf = (): string => session?.sessionId ?? "session";

  const mintGrant = (ownerCommand: string) => {
    grantSeq += 1;
    const token = `grant-${Date.now().toString(36)}-${grantSeq}-${Math.random()
      .toString(36)
      .slice(2, 10)}`;
    const at = Date.now();
    const grant = {
      version: 1 as const,
      token,
      ownerCommand,
      sessionId: sessionIdOf(),
      epoch: relatedEpoch,
      issuedAt: at,
      expiresAt: at + 5 * 60_000,
    };
    issuedGrants.set(token, {
      ownerCommand,
      sessionId: grant.sessionId,
      epoch: grant.epoch,
      expiresAt: grant.expiresAt,
    });
    return grant;
  };

  const acceptGrant = (input: {
    raw: unknown;
    ownerCommand: string;
    sessionId: string;
    epoch: number;
  }): { ok: true } | { ok: false; error: string } => {
    const raw = input.raw as
      { token?: unknown; ownerCommand?: unknown; sessionId?: unknown; epoch?: unknown } | undefined;
    const token = typeof raw?.token === "string" ? raw.token : "";
    if (!token) return { ok: false, error: "the request has no capability grant" };
    const known = issuedGrants.get(token);
    if (!known) {
      return { ok: false, error: "the capability grant was not issued by this host" };
    }
    if (Date.now() >= known.expiresAt) {
      issuedGrants.delete(token);
      return { ok: false, error: "the capability grant expired" };
    }
    // The grant's OWN claims must match the record the host minted AND the live
    // request: a token cannot be re-labelled to another owner/session/epoch.
    if (raw?.ownerCommand !== known.ownerCommand || known.ownerCommand !== input.ownerCommand) {
      return { ok: false, error: "the capability grant belongs to another extension" };
    }
    if (raw?.sessionId !== known.sessionId || known.sessionId !== input.sessionId) {
      return { ok: false, error: "the capability grant belongs to another session" };
    }
    if (raw?.epoch !== known.epoch || known.epoch !== input.epoch) {
      return { ok: false, error: "the capability grant is from a previous host epoch" };
    }
    return { ok: true };
  };

  const relatedCapabilities = (): RelatedSessionCapabilities => {
    const commands = session?.extensionRunner?.getRegisteredCommands;
    const sourceBound = typeof commands === "function";
    return {
      version: RELATED_SESSION_VERSION,
      create: true,
      open: true,
      focus: true,
      inspect: true,
      interrupt: true,
      close: true,
      separateWindow: true,
      bootstrapBeforeStart: true,
      sourceBound,
      label: "Pi Desktop",
      ...(sourceBound
        ? {}
        : { reason: "the live session exposes no registered-command source info" }),
    };
  };

  const resolveRelatedOwner = (ownerCommand: string): RelatedSessionOwner | null => {
    const list = session?.extensionRunner?.getRegisteredCommands?.() ?? [];
    for (const raw of list) {
      const command = asRecord(raw);
      if (command.name !== ownerCommand) continue;
      const info = asRecord(command.sourceInfo);
      const path = typeof info.path === "string" ? info.path : "";
      const source = typeof info.source === "string" ? info.source : "";
      const key = path.length > 0 ? path : source.length > 0 ? `package:${source}` : "";
      if (key.length === 0) return null;
      return { key, ...(source.length > 0 ? { label: source } : {}) };
    }
    return null;
  };

  const bindRelatedSessions = (): void => {
    // A rebind invalidates every grant minted for the previous binding: a
    // captured token must not authorize a request in the new epoch.
    relatedEpoch += 1;
    relatedBridge?.dispose();
    relatedBridge = null;
    if (!deps.contributionBus) return;
    relatedBridge = createSessionHostBridge({
      bus: deps.contributionBus,
      capabilities: relatedCapabilities,
      clock: {
        now: clock,
        setTimeout: (callback, ms) => setTimeout(callback, ms),
        clearTimeout: (handle) => clearTimeout(handle as Parameters<typeof clearTimeout>[0]),
      },
      resolveOwner: resolveRelatedOwner,
      grants: { accept: acceptGrant },
      sessionId: sessionIdOf,
      epoch: () => relatedEpoch,
      forward: (request, owner) => {
        deps.emit(
          "host:relatedSession.request",
          {
            ...request,
            ownerKey: owner.key,
            ...(owner.label === undefined ? {} : { ownerLabel: owner.label }),
          },
          session?.sessionId ?? undefined,
        );
      },
      onError: (error) => recordRuntimeError(error),
    });
    relatedBridge.announce();
    void deliverRelatedGrants();
  };

  /**
   * Hand each extension a grant through its registered companion command.
   *
   * Convention: an extension that wants privileged related-session operations
   * registers `<ownerCommand>-bridge`; the host invokes it with the JSON grant.
   * Only code reachable from that registration learns the token, so a payload's
   * self-declared owner can never authorize an operation. A missing companion
   * is not an error: that extension simply stays unsupported.
   */
  const deliverRelatedGrants = async (): Promise<void> => {
    const runner = liveCommandRunner();
    if (!runner) return;
    const names = new Set(
      (session?.extensionRunner?.getRegisteredCommands?.() ?? [])
        .map((entry) => (entry as { name?: unknown }).name)
        .filter((name): name is string => typeof name === "string"),
    );
    for (const ownerCommand of names) {
      if (!names.has(`${ownerCommand}-bridge`)) continue;
      const grant = mintGrant(ownerCommand);
      try {
        await runCommand(runner, `${ownerCommand}-bridge`, JSON.stringify(grant), (report) =>
          deps.emit("extension_error", report, session?.sessionId ?? undefined),
        );
      } catch (error) {
        recordRuntimeError(error);
      }
    }
  };

  const liveCommandRunner = (): CommandRunner | null => {
    const runner = session?.extensionRunner;
    if (!runner) return null;
    return deps.wrapCommandRunner?.(runner) ?? null;
  };

  /**
   * Composer-transform host (prompt-refinement row 14). Built lazily so a
   * control/status call before the first session simply reports no capability,
   * and rebuilt state is reset on every bind. The control port re-reads the
   * contribution registry, so a renderer can never invent an owner, action or
   * revision; the adapter re-resolves live command provenance.
   */
  let composerTransform: ComposerTransformHost | null | undefined;
  const composerControls: ComposerTransformControlPort = {
    resolve({ ownerId, controlId, contributionRevision }) {
      const entry = contributionHost.entry(ownerId);
      if (!entry) {
        return {
          ok: false,
          error: { code: "foreign-action", message: `no contribution owner ${ownerId}` },
        };
      }
      if (entry.revision !== contributionRevision) {
        return {
          ok: false,
          error: {
            code: "stale-revision",
            message: `the published revision is ${entry.revision}, not ${contributionRevision}`,
          },
        };
      }
      const control = entry.contributions.find(
        (contribution) =>
          contribution.kind === COMPOSER_CONTROL_CONTRIBUTION_KIND && contribution.id === controlId,
      );
      if (!control || control.kind !== COMPOSER_CONTROL_CONTRIBUTION_KIND) {
        return {
          ok: false,
          error: { code: "unresolved-action", message: `no composer control ${controlId}` },
        };
      }
      const actions = entry.contributions.flatMap((contribution) =>
        contribution.kind === "action"
          ? [
              {
                ownerId,
                id: contribution.id,
                kind: contribution.kind,
                label: contribution.label,
                command: contribution.command,
              },
            ]
          : [],
      );
      return { ok: true, control, actions };
    },
  };

  const ensureComposerTransform = (): ComposerTransformHost | null => {
    if (composerTransform !== undefined) return composerTransform;
    if (!deps.createComposerTransformHost) {
      composerTransform = null;
      return null;
    }
    composerTransform = deps.createComposerTransformHost({
      ...(deps.contributionBus ? { bus: deps.contributionBus } : {}),
      controls: composerControls,
      registrations: () => session?.extensionRunner?.getRegisteredCommands?.() ?? [],
      commands: () => liveCommandRunner(),
      binding: () => ({ sessionId: session?.sessionId ?? null, epoch: sessionEpoch }),
      emit: (event, payload, eventSessionId) =>
        deps.emit(event, payload, eventSessionId ?? session?.sessionId ?? undefined),
      onError: (error) => recordRuntimeError(error),
      log: (line) =>
        deps.emit("composer_transform.diagnostic", { line }, session?.sessionId ?? undefined),
    });
    return composerTransform;
  };

  /**
   * The four protocol methods stay reachable in every host. Without the SDK
   * adapter they answer `not_implemented` honestly instead of disappearing from
   * the allowlist.
   */
  const composerTransformHandlers = (): Partial<Record<HostMethod, HostHandler>> => {
    const host = ensureComposerTransform();
    if (host) return host.handlers();
    const unavailable = (): never => {
      throw new SessionCoreError(
        "composer transform is not available in this host",
        "not_implemented",
      );
    };
    return {
      "composer.transform": unavailable,
      "composer.status": unavailable,
      "composer.current": unavailable,
      "composer.cancel": unavailable,
      "composer.applied": unavailable,
    };
  };

  /**
   * Rebind the contribution bridge for the session that is now live. A previous
   * generation is reset first, so a reload can never leave an actionable stale
   * button; `announce()` is what makes extensions publish at all.
   */
  const bindContributions = (): void => {
    try {
      contributionBridge?.dispose();
    } catch {
      /* teardown is best-effort */
    }
    contributionBridge = null;
    try {
      contributionHost.reset();
    } catch {
      /* a gone renderer must not break a bind */
    }
    // A rebind invalidates every composer operation/grant/listener from the
    // previous session generation before the new one is announced. The host
    // keeps its bounded settled receipts so a lost apply acknowledgement can
    // still replay, but no old job or grant can deliver a cached result.
    try {
      ensureComposerTransform()?.invalidate("the session binding changed");
    } catch {
      /* best-effort teardown */
    }
    try {
      ensureComposerTransform()?.reset();
    } catch {
      /* best-effort teardown */
    }
    if (!deps.createContributionBridge) return;
    try {
      contributionBridge = deps.createContributionBridge(contributionHost);
      contributionBridge?.announce();
      ensureComposerTransform()?.announce();
    } catch (error) {
      recordRuntimeError(error);
      contributionBridge = null;
    }
  };

  /**
   * Bounded `extension_error` history for the Extensions hub (plan step 13). Pi
   * reports an error an extension threw while handling an event, which is a
   * different (and more actionable) signal than a load error.
   */
  const runtimeErrors: ExtensionRuntimeErrorSummary[] = [];
  const recordRuntimeError = (error: unknown): void => {
    const record = asRecord(error);
    const message =
      typeof record.error === "string"
        ? record.error
        : error instanceof Error
          ? error.message
          : String(error);
    const stack =
      typeof record.stack === "string"
        ? record.stack
        : error instanceof Error
          ? error.stack
          : undefined;
    runtimeErrors.unshift({
      extensionPath: typeof record.extensionPath === "string" ? record.extensionPath : "",
      event: typeof record.event === "string" ? record.event : "unknown",
      error: message,
      ...(stack ? { stack } : {}),
      at: deps.now?.() ?? Date.now(),
    });
    if (runtimeErrors.length > 50) runtimeErrors.length = 50;
  };

  /**
   * Settings writes (plan step 12) are built lazily over whichever manager is
   * current, so a session replacement (`rebind`) picks up the new one.
   */
  let settingsPort: SettingsPort | null = null;
  let settingsPortManager: SettingsLike | null = null;
  let settingsPortCwd: string | null = null;
  let scopeFingerprint: string | null = null;
  /**
   * The open currently being measured and the last one that finished
   * (2026-11-07 host-singleton plan). The host reports the result through
   * `host.metrics`, so Diagnostics can say *which* leg of an open is slow
   * instead of only logging a total once it crosses two seconds.
   */
  let activeOpen: {
    startedAt: number;
    trustMs: number;
    servicesMs: number;
    scopeMs: number;
    sessionMs: number;
    bindMs: number;
    reconcileMs: number;
  } | null = null;
  let lastOpen: HostOpenTimings | null = null;
  const clock = (): number => deps.now?.() ?? Date.now();
  let attachmentContextRevision = 0;
  const attachmentDispatch = createAttachmentDispatchCoordinator();
  const transferContextRevisions = new Map<string, number>();
  const currentAttachmentBranch = (): string | null | undefined => {
    try {
      const leaf = manager?.getLeafId?.();
      return typeof leaf === "string" && leaf.length > 0 ? leaf : null;
    } catch {
      return undefined;
    }
  };
  /**
   * A delivery scope captures the leaf at lease time as a branch *witness*, not
   * a fixed tip: preparing the prompt may append entries to that same branch
   * before the SDK reports preflight. The witness stays valid while it is an
   * ancestor of the current leaf; switching to a sibling branch still fails.
   *
   * A null witness keeps the historical permissive behaviour for an empty
   * session or an unavailable leaf reader; the session epoch and revision
   * checks still fence that case.
   */
  const attachmentBranchWitnessIsCurrent = (witness: string | null): boolean => {
    if (witness === null) return true;
    try {
      const leaf = manager?.getLeafId?.();
      if (typeof leaf !== "string" || leaf.length === 0) return false;
      const branch = manager?.getBranch?.();
      if (!Array.isArray(branch)) return false;
      return branch.some((entry) => asRecord(entry)?.id === witness);
    } catch {
      return false;
    }
  };
  const currentAttachmentRevision = (): string => `${sessionEpoch}:${attachmentContextRevision}`;
  const transferReaders = new Map<string, AttachmentTransferReader>();
  const plansByTransfer = new Map<string, AttachmentDeliveryPlan>();
  const attachmentPlanner = createAttachmentPlanner({
    newId: deps.newAttachmentId ?? randomUUID,
    now: clock,
    sha256: (value) => createHash("sha256").update(value).digest("hex"),
  });
  const attachmentTransfer =
    deps.createAttachmentTransferStore?.(
      (scope) =>
        session !== null &&
        session.sessionId === scope.sessionId &&
        sessionEpoch === scope.sessionEpoch &&
        attachmentBranchWitnessIsCurrent(scope.branchId) &&
        currentAttachmentRevision() === scope.revision &&
        transferContextRevisions.get(scope.leaseId) === attachmentContextRevision,
    ) ?? null;
  const imagePreparation = deps.createAttachmentImagePreparation?.() ?? null;
  const beginOpen = (): void => {
    activeOpen = {
      startedAt: clock(),
      trustMs: 0,
      servicesMs: 0,
      scopeMs: 0,
      sessionMs: 0,
      bindMs: 0,
      reconcileMs: 0,
    };
  };
  const recordOpenPhase = (phase: "services" | "scope" | "session", ms: number): void => {
    if (!activeOpen) return;
    if (phase === "services") activeOpen.servicesMs = ms;
    else if (phase === "scope") activeOpen.scopeMs = ms;
    else activeOpen.sessionMs = ms;
  };
  const finishOpen = (): void => {
    if (!activeOpen) return;
    const at = clock();
    lastOpen = {
      totalMs: at - activeOpen.startedAt,
      trustMs: activeOpen.trustMs,
      servicesMs: activeOpen.servicesMs,
      scopeMs: activeOpen.scopeMs,
      sessionMs: activeOpen.sessionMs,
      bindMs: activeOpen.bindMs,
      reconcileMs: activeOpen.reconcileMs,
      at,
    };
    activeOpen = null;
  };
  const resolveSettingsPort = (): SettingsPort | null => {
    if (!deps.createSettingsPort) return null;
    if (!settingsPort || settingsPortManager !== settingsManager || settingsPortCwd !== cwd) {
      settingsPortManager = settingsManager;
      settingsPortCwd = cwd;
      settingsPort = deps.createSettingsPort(settingsManager, cwd);
    }
    return settingsPort;
  };
  const settingsSetHandler = createSettingsHandlers({
    resolvePort: resolveSettingsPort,
  }).handlers()["settings.set"];

  /**
   * The effective `enabledModels` for this session. Prefer the SDK manager's
   * merged getter (project over global); the document fallback keeps the core
   * usable with a narrow/fake settings manager.
   */
  const effectiveModelScope = (): string[] =>
    normalizeScopePatterns(
      settingsManager?.getEnabledModels?.() ??
        effectiveScopePatterns(readSettingsScopes(settingsManager)),
    );

  /**
   * Reloads settings and resolves the persisted scope into the live session.
   * Called after extensions' `session_start` (they may register models), on
   * `model.available` (opening the picker), and by `model.scope.apply` (focus,
   * Settings reload, another host's write). It never throws for a resolver
   * failure: a failed resolve keeps the previous live scope.
   */
  const reconcileModelScope = async (options: {
    reload: boolean;
  }): Promise<ScopeSnapshot | null> => {
    const current = session;
    if (!current) return null;
    if (options.reload) {
      try {
        const port = resolveSettingsPort();
        if (port) await port.reload(cwd);
        else await settingsManager?.reload?.();
      } catch {
        // Keep the cached settings: a stale scope beats a dead dialog.
      }
    }

    const scopes = readSettingsScopes(settingsManager);
    const enabledModels = normalizeScopePatterns(
      settingsManager?.getEnabledModels?.() ?? effectiveScopePatterns(scopes),
    );
    const source = scopeWriteTarget(scopes);
    let scoped = current.scopedModels ?? [];
    let diagnostics: ScopeDiagnosticInfo[] = [];

    if (deps.modelScope) {
      const resolution = await deps.modelScope.resolve(enabledModels, current.modelRuntime);
      diagnostics = [...resolution.diagnostics];
      if (!diagnostics.some((diagnostic) => diagnostic.code === "resolve-failed")) {
        scoped = resolution.scopedModels;
        current.setScopedModels?.(enabledModels.length === 0 ? [] : scoped);
      }
    }

    const snapshot: ScopeSnapshot = { enabledModels, scoped, source, diagnostics };
    const fingerprint = JSON.stringify({
      enabledModels,
      source,
      scoped: scopeKeys(scoped),
      diagnostics,
    });
    if (fingerprint !== scopeFingerprint) {
      scopeFingerprint = fingerprint;
      deps.emit("model_scope_changed", snapshot, current.sessionId ?? undefined);
    }
    return snapshot;
  };

  /**
   * Writes the scope to the chosen document. A failure throws before the live
   * session is touched, so a refused write can never leave `settings.json` and
   * the session scope disagreeing. The caller owns the target/expected pair.
   */
  const persistModelScope = async (
    patterns: string[] | undefined,
    expected: unknown,
    target: SettingsScope,
  ): Promise<void> => {
    const port = resolveSettingsPort();
    if (!port) {
      throw new SessionCoreError(
        "settings are not available; the model scope was not changed",
        "unsupported",
      );
    }
    await port.compareAndWrite(cwd, "enabledModels", expected, patterns, target);
  };

  /**
   * Adds one picked model to a non-empty persisted scope, using the same CAS
   * contract as the star. Empty scope means "every model is allowed", so it is
   * left empty (Pi's `_addPersistedDefaultToNonEmptyScope` does the same).
   */
  const appendScopeRef = async (target: SettingsScope, ref: string): Promise<void> => {
    const port = resolveSettingsPort();
    if (!port) {
      throw new SessionCoreError(
        "settings are not available; the model was not added to the scope",
        "unsupported",
      );
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await port.reload(cwd);
      const patterns = effectiveModelScope();
      if (patterns.length === 0 || hasExactScopeRef(patterns, ref)) return;
      const scopes = readSettingsScopes(settingsManager);
      const expected = asRecord(scopes[target]).enabledModels;
      try {
        await port.compareAndWrite(cwd, "enabledModels", expected, [...patterns, ref], target);
        return;
      } catch (error) {
        if (error instanceof SettingsError && error.code === "conflict" && attempt === 0) {
          continue;
        }
        throw error;
      }
    }
  };

  const requireModelScope = (current: HostSession): ModelScopePort => {
    if (!deps.modelScope) {
      throw new SessionCoreError("the model scope is not supported", "unsupported");
    }
    if (!current.setScopedModels) {
      throw new SessionCoreError("changing the model scope is not supported", "unsupported");
    }
    return deps.modelScope;
  };

  const scopeConflict = (): SessionCoreError =>
    new SessionCoreError(
      "the model scope changed on disk again; reopen the picker and retry",
      "conflict",
    );

  /** Events after which the app should refresh its state snapshot. */
  const STATE_EVENTS = new Set([
    "agent_start",
    "agent_end",
    "agent_settled",
    "queue_update",
    "compaction_start",
    "compaction_end",
    "auto_retry_start",
    "auto_retry_end",
    "summarization_retry_scheduled",
    "summarization_retry_attempt_start",
    "summarization_retry_finished",
    "message_end",
    "session_info_changed",
    // `setThinkingLevel` emits this on the session's own bus. It is the only
    // signal for a same-model thinking change (an extension re-applying a role
    // level), because `model_select` fires only when the model itself differs.
    "thinking_level_changed",
  ]);

  const emitState = (): void => {
    deps.emit("state", snapshot(), session?.sessionId ?? undefined);
  };

  /**
   * A bare `custom` entry is transcript content only when an extension
   * registered an entry renderer for its type — Pi's
   * `CustomEntryComponent.hasContent()`. The host is the only side that knows
   * the registry, so the event carries the answer; the renderer must not keep a
   * second copy. A throw or a missing runner is `false` (hide), never a card.
   */
  const withEntryRenderability = (
    current: HostSession,
    event: { type: string; [key: string]: unknown },
  ): { type: string; [key: string]: unknown } => {
    if (event.type !== "entry_appended") return event;
    const entry = asRecord(event.entry);
    if (entry.type !== "custom") return event;
    const customType = typeof entry.customType === "string" ? entry.customType : "";
    let renderable = false;
    if (customType.length > 0) {
      try {
        renderable = Boolean(current.extensionRunner?.getEntryRenderer?.(customType));
      } catch {
        renderable = false;
      }
    }
    return { ...event, entryRenderable: renderable };
  };

  /**
   * Adds the raw command that produced this user message (2026-10-26
   * composer/command-prompt plan). The tracker consumes exactly one dispatch per
   * user message; a plain prompt matches its own text and is consumed without a
   * tag. Never mutates the SDK event.
   */
  const withPromptOrigin = (event: {
    type: string;
    [key: string]: unknown;
  }): { type: string; [key: string]: unknown } => {
    if (event.type !== "message_start") return event;
    const message = asRecord(event.message);
    if (message.role !== "user") return event;
    const origin = promptOrigins.consumeUserMessage(textOf(message.content));
    return origin === null ? event : { ...event, promptOrigin: origin };
  };

  /**
   * The capability gate: attribution needs *both* SDK queue getters. Without
   * them the host never annotates and never filters — a legacy host keeps the
   * renderer's `"user"` default and the SDK's cleared list unchanged.
   */
  const hasQueueGetters = (current: SessionStateLike): boolean =>
    typeof current.getSteeringMessages === "function" &&
    typeof current.getFollowUpMessages === "function";

  /** Reads both SDK queues, keeping only string entries; `null` closes the gate. */
  const readQueue = (
    current: SessionStateLike,
  ): { steering: string[]; followUp: string[] } | null => {
    if (!hasQueueGetters(current)) return null;
    try {
      const steering = current.getSteeringMessages?.() ?? [];
      const followUp = current.getFollowUpMessages?.() ?? [];
      return {
        steering: steering.filter((text): text is string => typeof text === "string"),
        followUp: followUp.filter((text): text is string => typeof text === "string"),
      };
    } catch {
      return null;
    }
  };

  /** Multiset difference: the texts in `after` not already present in `before`. */
  const addedTexts = (before: readonly string[], after: readonly string[]): string[] => {
    const remaining = new Map<string, number>();
    for (const text of before) remaining.set(text, (remaining.get(text) ?? 0) + 1);
    const added: string[] = [];
    for (const text of after) {
      const count = remaining.get(text) ?? 0;
      if (count > 0) remaining.set(text, count - 1);
      else added.push(text);
    }
    return added;
  };

  /**
   * Records the texts a renderer request newly admitted into `kind`'s queue and
   * re-emits one annotated `queue_update`.
   *
   * The SDK emits its own unannotated `queue_update` before this claim exists,
   * so this single re-emit corrects it. Main preserves frame order, so the
   * renderer's final state is annotated.
   */
  const claimQueueDelta = (
    current: HostSession,
    kind: QueueKind,
    before: { steering: string[]; followUp: string[] } | null,
  ): void => {
    if (before === null) return;
    const now = readQueue(current);
    if (now === null) return;
    const added = addedTexts(before[kind], now[kind]);
    if (added.length === 0) return;
    queueOrigins.claim(kind, added);
    deps.emit(
      "queue_update",
      {
        steering: now.steering,
        followUp: now.followUp,
        queueOrigins: queueOrigins.classify(now.steering, now.followUp),
      },
      current.sessionId ?? undefined,
    );
  };

  /**
   * Annotates an SDK `queue_update` with per-entry origins. The SDK arrays stay
   * untouched (the snapshot and `isSessionBusyState` need them complete); with
   * the gate closed the frame stays unannotated, which the renderer reads as
   * `"user"` — today's behaviour.
   */
  const withQueueOrigins = (
    current: HostSession,
    event: { type: string; [key: string]: unknown },
  ): { type: string; [key: string]: unknown } => {
    if (event.type !== "queue_update" || !hasQueueGetters(current)) return event;
    const steering = Array.isArray(event.steering) ? (event.steering as readonly string[]) : [];
    const followUp = Array.isArray(event.followUp) ? (event.followUp as readonly string[]) : [];
    return { ...event, queueOrigins: queueOrigins.classify(steering, followUp) };
  };

  const withAttachmentTurn = (event: {
    type: string;
    [key: string]: unknown;
  }): { type: string; [key: string]: unknown } => {
    const turn = attachmentDispatch.current();
    if (
      turn === null ||
      (event.type !== "message_start" && event.type !== "message_end") ||
      asRecord(event.message).role !== "user"
    )
      return event;
    // Only the initiating user entry of the fenced turn carries metadata; later
    // steering/follow-up messages are separate turns and must not inherit it.
    return {
      ...event,
      attachmentTurnId: turn.turnId,
      attachmentAttemptId: turn.attemptId,
    };
  };

  const attach = (next: HostSession): void => {
    unsubscribe?.();
    unsubscribeErrors?.();
    unsubscribeModelChanges?.();
    promptOrigins.reset();
    queueOrigins.reset();
    session = next;
    sessionEpoch += 1;
    attachmentContextRevision += 1;
    attachmentDispatch.settle();
    for (const id of transferContextRevisions.keys()) attachmentTransfer?.cancel(id);
    for (const reader of transferReaders.values()) reader.close();
    transferContextRevisions.clear();
    transferReaders.clear();
    plansByTransfer.clear();
    // The Extensions hub reads this list; errors from the outgoing runner must
    // not be attributed to the replacement session.
    runtimeErrors.length = 0;
    unsubscribeErrors = next.extensionRunner?.onError?.(recordRuntimeError) ?? null;
    // A broken observer must not prevent the session from opening; the state
    // still refreshes on the ordinary SDK events above.
    try {
      unsubscribeModelChanges = deps.observeModelChanges?.(next, emitState) ?? null;
    } catch {
      unsubscribeModelChanges = null;
    }
    const listener = (event: { type: string; [key: string]: unknown }): void => {
      if (!attachmentDispatch.blocksConcurrentWork()) attachmentContextRevision += 1;
      if (event.type === "agent_settled" && attachmentDispatch.blocksConcurrentWork()) {
        attachmentDispatch.settle();
        attachmentContextRevision += 1;
      }
      const enriched = withQueueOrigins(
        next,
        withPromptOrigin(withEntryRenderability(next, withAttachmentTurn(event))),
      );
      const frame = eventToFrame(enriched);
      deps.emit(frame.event, frame.payload, next.sessionId ?? undefined);
      if (event.type === "agent_settled") promptOrigins.settle();
      // Queue claims are deliberately not settled here: an aborted/settled run
      // leaves the SDK queues populated, so queued entries keep their owner.
      if (STATE_EVENTS.has(event.type)) emitState();
    };
    unsubscribe = next.subscribe ? next.subscribe(listener) : null;
  };

  /**
   * How many times `rebind()` actually ran.
   *
   * The SDK invokes the callback registered with `setRebindSession()` after it
   * replaces the session, and the lifecycle handlers below used to call it a
   * second time. One `session.new`/`switch`/`fork`/`clone`/`import` therefore ran
   * the whole bind twice — extension `session_start`, `resources_discover`, a
   * settings reload and a second scope resolve — which doubled the slowest part
   * of those actions (2026-11-07 plan). The counter lets a handler skip its own
   * call when the runtime already did it, and still bind exactly once on a
   * runtime that does not report back.
   */
  let rebindCount = 0;

  const rebindIfRuntimeSkipped = async (before: number): Promise<void> => {
    if (rebindCount === before) await rebind();
  };

  const rebind = async (): Promise<void> => {
    if (!runtime) return;
    rebindCount += 1;
    attach(runtime.session);
    settingsManager = runtime.services?.settingsManager ?? settingsManager;
    bindContributions();
    const bindStartedAt = clock();
    await deps.bindSession?.(runtime.session, runtime);
    if (activeOpen) activeOpen.bindMs = clock() - bindStartedAt;
    bindRelatedSessions();
    scopeFingerprint = null;
    const reconcileStartedAt = clock();
    await reconcileModelScope({ reload: true });
    if (activeOpen) activeOpen.reconcileMs = clock() - reconcileStartedAt;
    deps.emit("session_replaced", snapshot(), runtime.session.sessionId ?? undefined);
    emitState();
    contributionHost.republish();
  };

  /**
   * Session replacement is one transition at a time.
   *
   * Main coalesces opens per tab, but a host can still receive two lifecycle
   * requests from different callers (an explicit resume plus a repair path, or
   * an extension command mid-restart). Running `runtime.switchSession` twice
   * concurrently replaces the session under one caller and invalidates the
   * extension runner it is about to use. Serializing here makes the second call
   * wait for the first and observe its snapshot, instead of replacing again.
   */
  let sessionTransition: Promise<void> = Promise.resolve();
  /** A dispatch is awaiting preflight; a second send/staging must not start. */
  const requireNoPendingAttachmentDispatch = (): void => {
    if (attachmentDispatch.blocksConcurrentWork()) {
      throw new SessionCoreError("an attachment turn is being dispatched", "busy");
    }
  };
  /** Model/settings/session/context mutations wait for the attachment turn. */
  const requireNoAttachmentContextMutation = (): void => {
    if (attachmentDispatch.blocksContextMutation()) {
      throw new SessionCoreError("an attachment turn is active; wait for it to settle", "busy");
    }
  };

  const serializeSessionTransition = <T>(run: () => Promise<T>): Promise<T> => {
    const next = sessionTransition.then(run, run);
    sessionTransition = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  const snapshot = (): SessionSnapshot => {
    if (!session) {
      return {
        sessionId: null,
        sessionFile: null,
        sessionName: null,
        cwd,
        model: null,
        thinkingLevel: null,
        thinkingLevels: [],
        streaming: false,
        idle: true,
        compacting: false,
        retrying: false,
        bashRunning: false,
        messageCount: 0,
        pendingMessages: 0,
        steering: [],
        followUp: [],
        activeTools: [],
        toolCount: 0,
        autoCompaction: false,
        contextUsage: null,
        tokens: null,
        steeringMode: null,
        followUpMode: null,
        autoRetry: false,
      };
    }
    return {
      ...sessionSnapshot(session, cwd),
      ...(composerTransform?.sessionBlock()
        ? { composerTransform: composerTransform.sessionBlock()! }
        : {}),
    };
  };

  /**
   * The winning Workflow registration and whether this host can run a typed
   * refinement. `builtin` is exact identity (the SDK's `builtin:workflow` path
   * or this host's staged entry path), never a basename match, so a fixed
   * installed override is reported as `installed` and may work normally.
   */
  const workflowRefinementProvenance = (): WorkflowRefinementProvenance => {
    const registrations = session?.extensionRunner?.getRegisteredCommands?.() ?? [];
    /** One live registration, normalized without ever inventing a source. */
    const known = registrations.map((entry) => {
      const record = asRecord(entry);
      const name = typeof record.name === "string" ? record.name : "";
      const raw = asRecord(record.sourceInfo);
      return {
        name,
        invocation:
          typeof record.invocationName === "string" && record.invocationName.length > 0
            ? record.invocationName
            : name,
        rawSourceInfo: typeof record.sourceInfo === "object" ? record.sourceInfo : undefined,
        path: typeof raw.path === "string" ? raw.path : null,
        source: typeof raw.source === "string" ? raw.source : null,
        scope: typeof raw.scope === "string" ? raw.scope : null,
      };
    });
    // The typed entrance is the INVOCATION the renderer resolves. Two
    // registrations claiming the same invocation is ambiguous, never guessed.
    const typed = known.filter((entry) => entry.invocation === WORKFLOW_PUBLIC_COMMAND);
    const publicEntry = typed.length === 1 ? typed[0] : undefined;
    const bound = resolveWorkflowRefinementSource({
      sourceInfo: publicEntry?.rawSourceInfo,
      stagedEntryPath: deps.workflowBuiltin?.entryPath ?? null,
    });
    const block = composerTransform?.sessionBlock();
    const ownerEntry = contributionHost.entry(WORKFLOW_OWNER_ID);
    const control = ownerEntry?.contributions.find(
      (contribution) => contribution.kind === COMPOSER_CONTROL_CONTRIBUTION_KIND,
    );

    // A routing verdict only: `composer.transform` re-resolves every fact.
    let compatible = false;
    let incompatibleReason: string | null = null;
    if (!publicEntry) {
      incompatibleReason = "the Workflow /prompt command is not registered";
    } else if (!ownerEntry) {
      incompatibleReason = "the Workflow publisher has not published any contributions yet";
    } else if (!control || control.kind !== COMPOSER_CONTROL_CONTRIBUTION_KIND) {
      incompatibleReason = "the Workflow publisher has no composer control";
    } else if (!block) {
      incompatibleReason = "this host did not negotiate a composer binding";
    } else {
      const actions = ownerEntry.contributions.flatMap((contribution) =>
        contribution.kind === "action"
          ? [
              {
                ownerId: WORKFLOW_OWNER_ID,
                id: contribution.id,
                kind: contribution.kind,
                label: contribution.label,
                command: contribution.command,
              },
            ]
          : [],
      );
      const targets = resolveComposerControlTargets(WORKFLOW_OWNER_ID, control, actions);
      if (!targets.ok) {
        incompatibleReason = targets.error.message;
      } else {
        const commands = resolveComposerOperationCommands(
          targets.value.operation,
          known.map((entry) => ({
            name: entry.name,
            sourceInfo: {
              ...(entry.path === null ? {} : { path: entry.path }),
              ...(entry.source === null ? {} : { source: entry.source }),
              ...(entry.scope === null ? {} : { scope: entry.scope }),
            },
          })),
        );
        if (!commands.ok) {
          incompatibleReason = commands.error.message;
        } else if (commands.value.publicCommand.name !== publicEntry.name) {
          incompatibleReason = "the typed /prompt command is not the advertised transform";
        } else if (
          commands.value.publicCommand.sourceInfo?.path !== publicEntry.path ||
          commands.value.publicCommand.sourceInfo?.source !== publicEntry.source
        ) {
          incompatibleReason = "the typed /prompt command comes from another extension";
        } else {
          compatible = true;
        }
      }
    }

    return {
      ownerId: WORKFLOW_OWNER_ID,
      command: publicEntry ? WORKFLOW_PUBLIC_COMMAND : null,
      builtin: bound.builtin,
      source: publicEntry ? (bound.builtin ? "builtin" : "installed") : "absent",
      version: bound.builtin ? (deps.workflowBuiltin?.version ?? null) : null,
      identity: bound.identity,
      ready: block !== undefined,
      publicInvocation: publicEntry?.invocation ?? null,
      publicSource: publicEntry
        ? { path: publicEntry.path, source: publicEntry.source, scope: publicEntry.scope }
        : null,
      compatible,
      incompatibleReason,
    };
  };

  const ensure = (): HostSession => {
    if (!session)
      throw new SessionCoreError("no session is open; call session.create first", "no_session");
    return session;
  };

  const makeAttachmentPlanInput = (
    current: HostSession,
    reader: AttachmentTransferReader,
    text: string,
  ): AttachmentPlanInput | null => {
    const revision = transferContextRevisions.get(reader.id);
    if (revision === undefined) return null;
    const usage = current.getContextUsage?.();
    return createAttachmentPlanInput({
      scope: reader.scope,
      model: current.model,
      idle: current.isIdle === true,
      messages: Array.isArray(current.messages) ? current.messages : null,
      contextTokens: typeof usage?.tokens === "number" ? usage.tokens : null,
      contextWindow: typeof usage?.contextWindow === "number" ? usage.contextWindow : null,
      assets: reader.assets,
      text,
      // Prompt templates are disabled for this adapter; slash invocations are
      // conservatively blocked rather than guessed from renderer command state.
      registeredCommand: text.trimStart().startsWith("/"),
    });
  };

  const startSession = async (options: {
    cwd: string;
    sessionManager: SessionManagerHandle;
    trustAnswer?: TrustAnswer;
    /**
     * Why this session exists, carried to the renderer so a routine host
     * recycle (`resume`) is not announced as a new conversation (2026-11-06
     * plan, step 15).
     */
    reason?: "new" | "open" | "resume" | "reload";
    /** Per-project default applied only to a brand-new session (plan step 10). */
    model?: string;
    /** Per-project default thinking level for a brand-new session. */
    thinking?: string;
    /**
     * Bounded entries written before `session_start` (orchestrator step 12).
     * They are data only: opening the session must never run a turn.
     */
    bootstrap?: SessionBootstrapEntry[];
  }): Promise<SessionSnapshot> => {
    beginOpen();
    const trustStartedAt = clock();
    const status = trust.status(options.cwd);
    if (activeOpen) activeOpen.trustMs = clock() - trustStartedAt;
    if (status.needsPrompt && !options.trustAnswer) {
      deps.emit("project_trust", status, undefined);
      throw new SessionCoreError(
        `${options.cwd} ships project resources; answer the trust prompt before opening it`,
        "trust_required",
      );
    }
    if (options.trustAnswer) trust.answer(options.cwd, options.trustAnswer);

    cwd = options.cwd;
    manager = options.sessionManager;
    if (options.bootstrap && options.bootstrap.length > 0) {
      if (typeof options.sessionManager.appendMessage === "function") {
        for (const entry of options.bootstrap) {
          options.sessionManager.appendMessage({
            role: "custom",
            customType: entry.customType,
            content: entry.content,
            display: entry.display === true,
            timestamp: clock(),
          });
        }
      }
    }
    const created = await deps.createRuntime({
      cwd,
      agentDir: deps.agentDir,
      sessionManager: options.sessionManager,
      npmCommand: deps.npmCommand,
      projectTrusted: status.trusted,
      ...(deps.contributionBus ? { eventBus: deps.contributionBus } : {}),
      ...(deps.safeMode ? { safeMode: true } : {}),
      ...(deps.checkpointsExtensionPath
        ? { checkpointsExtensionPath: deps.checkpointsExtensionPath }
        : {}),
      ...(deps.workflowBuiltin ? { workflowBuiltin: deps.workflowBuiltin } : {}),
      onPhase: recordOpenPhase,
    });
    runtime = created.runtime;
    settingsManager = created.runtime.services?.settingsManager ?? null;
    attach(created.session);
    runtime.setRebindSession?.(rebind);
    // Per-project defaults (plan step 10) apply only to a *new* session: a
    // resumed session must keep the model and thinking level it recorded.
    if (options.model) await applyModel(created.session, options.model);
    if (options.thinking) {
      created.session.setThinkingLevel?.(options.thinking, { persist: false });
    }
    const bindStartedAt = clock();
    bindContributions();
    await deps.bindSession?.(created.session, created.runtime);
    if (activeOpen) activeOpen.bindMs = clock() - bindStartedAt;
    bindRelatedSessions();
    scopeFingerprint = null;
    const reconcileStartedAt = clock();
    // The runtime factory has just built `SettingsManager` from disk and
    // `resourceLoader.reload()` re-read it, so a third read here bought nothing
    // (2026-11-07 plan). `reload: true` stays on `rebind()`, where it is the only
    // read.
    await reconcileModelScope({ reload: false });
    if (activeOpen) activeOpen.reconcileMs = clock() - reconcileStartedAt;
    finishOpen();

    deps.emit(
      "session_started",
      {
        ...snapshot(),
        // Additive: the transcript dedupes on (sessionId) and the service drops a
        // routine `resume`, so nine recycles of one session read as one start.
        reason: options.reason ?? "new",
        sessionId: created.session.sessionId ?? null,
      },
      created.session.sessionId ?? undefined,
    );
    emitState();
    contributionHost.republish();
    return snapshot();
  };

  const handlers: Partial<Record<HostMethod, HostHandler>> = {
    "session.create": async (params) => {
      const input = asRecord(params);
      const targetCwd =
        typeof input.cwd === "string" && input.cwd.length > 0 ? input.cwd : deps.cwd;
      const trustAnswer = isTrustAnswer(input.trust) ? input.trust : undefined;
      const model =
        typeof input.model === "string" && input.model.length > 0 ? input.model : undefined;
      const thinking =
        typeof input.thinking === "string" && input.thinking.length > 0
          ? input.thinking
          : undefined;
      const bootstrap =
        input.bootstrap === undefined ? undefined : validateBootstrapEntries(input.bootstrap);
      if (bootstrap && !bootstrap.ok) {
        throw new SessionCoreError(bootstrap.error, "bad_request");
      }
      const sessionManager = deps.newSessionManager
        ? deps.newSessionManager(targetCwd, deps.sessionDir)
        : {};
      return startSession({
        cwd: targetCwd,
        sessionManager,
        reason: "new",
        ...(trustAnswer ? { trustAnswer } : {}),
        ...(model ? { model } : {}),
        ...(thinking ? { thinking } : {}),
        ...(bootstrap?.ok && bootstrap.value.length > 0 ? { bootstrap: bootstrap.value } : {}),
      });
    },

    "session.open": async (params) => {
      const input = asRecord(params);
      const sessionFile = requireString(input.sessionFile ?? input.path, "sessionFile");
      return startSession({
        cwd: typeof input.cwd === "string" && input.cwd.length > 0 ? input.cwd : deps.cwd,
        sessionManager: openManager(deps, sessionFile, cwd),
        reason: "open",
      });
    },

    "session.resume": async (params) => {
      const input = asRecord(params);
      if (runtime?.switchSession && typeof input.sessionFile === "string") {
        // The SDK rebuilds the whole runtime here (services + extensions +
        // bind), so the switch gets its own measurement window.
        beginOpen();
        await runtime.switchSession(input.sessionFile);
        finishOpen();
        return snapshot();
      }
      const sessionFile = requireString(input.sessionFile ?? input.path, "sessionFile");
      // A restarted host has a fresh in-memory trust store. The service re-sends
      // the tab's answer (a "session" grant does not survive process death on
      // its own), so resume must accept it exactly like create.
      const trustAnswer = isTrustAnswer(input.trust) ? input.trust : undefined;
      return startSession({
        cwd,
        sessionManager: openManager(deps, sessionFile, cwd),
        reason: "resume",
        ...(trustAnswer ? { trustAnswer } : {}),
      });
    },

    "session.fork": async (params) => {
      const input = asRecord(params);
      const entryId = requireString(input.entryId ?? input.id, "entryId");
      if (!runtime?.fork)
        throw new SessionCoreError("fork is not supported by this runtime", "unsupported");
      const rebuiltAt = rebindCount;
      const result = await runtime.fork(entryId, {
        position: input.position === "before" ? "before" : "at",
      });
      await rebindIfRuntimeSkipped(rebuiltAt);
      return {
        ...snapshot(),
        cancelled: result.cancelled,
        selectedText: result.selectedText ?? null,
      };
    },

    "session.reload": async () => {
      const current = ensure();
      await current.reload?.();
      await rebind();
      return snapshot();
    },

    "session.rename": (params) => {
      const name = requireString(asRecord(params).name, "name");
      if (!manager?.appendSessionInfo) {
        throw new SessionCoreError("this session cannot be renamed", "unsupported");
      }
      manager.appendSessionInfo(name);
      emitState();
      return { name, sessionFile: manager.getSessionFile?.() ?? session?.sessionFile ?? null };
    },

    // Parent-only private transport; the renderer-facing session.request route
    // rejects these methods before they reach a host.
    "attachments.context": () => {
      const current = ensure();
      const branchId = currentAttachmentBranch();
      if (current.isIdle !== true || attachmentDispatch.blocksConcurrentWork()) {
        throw new SessionCoreError("attachment context is busy", "busy");
      }
      if (branchId === undefined) {
        throw new SessionCoreError("attachment context is unavailable", "unavailable");
      }
      return {
        sessionId: current.sessionId,
        sessionEpoch,
        branchId,
        revision: currentAttachmentRevision(),
      };
    },
    "attachments.transfer.begin": (params) => {
      const current = ensure();
      const input = asRecord(params);
      if (
        !attachmentTransfer ||
        Object.keys(input).length !== 4 ||
        !Object.keys(input).every((key) => ["id", "scope", "expiresAt", "assets"].includes(key)) ||
        !input.scope ||
        typeof input.scope !== "object"
      ) {
        throw new SessionCoreError("invalid private attachment transfer", "bad_request");
      }
      const scope = input.scope as AttachmentDeliveryScope;
      const branchId = currentAttachmentBranch();
      if (
        current.isIdle !== true ||
        attachmentDispatch.blocksConcurrentWork() ||
        scope.sessionId !== current.sessionId ||
        scope.sessionEpoch !== sessionEpoch ||
        branchId === undefined ||
        scope.branchId !== branchId ||
        scope.revision !== currentAttachmentRevision()
      ) {
        throw new SessionCoreError("attachment transfer is stale", "stale_plan");
      }
      const transferId = input.id;
      if (
        typeof transferId !== "string" ||
        !isAttachmentId(transferId) ||
        scope.leaseId !== transferId
      ) {
        throw new SessionCoreError("invalid private attachment transfer", "bad_request");
      }
      for (const [id, reader] of transferReaders) {
        if (reader.isCurrent()) continue;
        reader.close();
        transferReaders.delete(id);
        plansByTransfer.delete(id);
        transferContextRevisions.delete(id);
      }
      transferContextRevisions.set(transferId, attachmentContextRevision);
      try {
        attachmentTransfer.begin({
          id: transferId,
          scope,
          expiresAt: input.expiresAt as number,
          assets: input.assets as AuthorizedAttachmentAsset[],
        });
      } catch {
        transferContextRevisions.delete(transferId);
        throw new SessionCoreError("attachment transfer is unavailable", "unavailable");
      }
      return { staged: true };
    },
    "attachments.transfer.chunk": (params) => {
      const current = ensure();
      if (current.isIdle !== true || attachmentDispatch.blocksConcurrentWork()) {
        throw new SessionCoreError("attachment transfer is unavailable", "unavailable");
      }
      const input = asRecord(params);
      if (
        !attachmentTransfer ||
        Object.keys(input).length !== 4 ||
        !Object.keys(input).every((key) =>
          ["id", "representationId", "offset", "encoded"].includes(key),
        )
      ) {
        throw new SessionCoreError("invalid private attachment chunk", "bad_request");
      }
      try {
        attachmentTransfer.chunk(
          input.id as string,
          input.representationId as string,
          input.offset as number,
          input.encoded as string,
        );
      } catch {
        throw new SessionCoreError("attachment transfer is unavailable", "unavailable");
      }
      return { accepted: true };
    },
    "attachments.transfer.seal": (params) => {
      const current = ensure();
      if (current.isIdle !== true || attachmentDispatch.blocksConcurrentWork()) {
        throw new SessionCoreError("attachment transfer is unavailable", "unavailable");
      }
      const input = asRecord(params);
      if (!attachmentTransfer || Object.keys(input).length !== 1 || typeof input.id !== "string") {
        throw new SessionCoreError("invalid private attachment transfer", "bad_request");
      }
      try {
        const reader = attachmentTransfer.seal(input.id);
        transferReaders.set(input.id, reader);
      } catch {
        throw new SessionCoreError("attachment transfer is unavailable", "unavailable");
      }
      return { sealed: true };
    },
    "attachments.transfer.cancel": (params) => {
      const input = asRecord(params);
      if (!attachmentTransfer || Object.keys(input).length !== 1 || typeof input.id !== "string") {
        throw new SessionCoreError("invalid private attachment transfer", "bad_request");
      }
      attachmentTransfer.cancel(input.id);
      transferReaders.get(input.id)?.close();
      transferReaders.delete(input.id);
      transferContextRevisions.delete(input.id);
      plansByTransfer.delete(input.id);
      return { cancelled: true };
    },
    "attachments.image.begin": (params) => {
      const current = ensure();
      const input = asRecord(params);
      if (current.isIdle !== true) {
        throw new SessionCoreError("image preparation is busy", "busy");
      }
      if (
        !imagePreparation ||
        Object.keys(input).length !== 6 ||
        !Object.keys(input).every((key) =>
          ["id", "originalId", "originalSha256", "bytes", "mime", "expiresAt"].includes(key),
        )
      ) {
        throw new SessionCoreError("invalid private image preparation", "bad_request");
      }
      try {
        imagePreparation.begin({
          id: input.id as string,
          originalId: input.originalId as string,
          originalSha256: input.originalSha256 as string,
          bytes: input.bytes as number,
          mime: input.mime as string,
          expiresAt: input.expiresAt as number,
        });
      } catch {
        throw new SessionCoreError("image preparation is unavailable", "unavailable");
      }
      return { staged: true };
    },
    "attachments.image.chunk": (params) => {
      const current = ensure();
      const input = asRecord(params);
      if (current.isIdle !== true) {
        throw new SessionCoreError("image preparation is busy", "busy");
      }
      if (
        !imagePreparation ||
        Object.keys(input).length !== 3 ||
        !Object.keys(input).every((key) => ["id", "offset", "encoded"].includes(key))
      ) {
        throw new SessionCoreError("invalid private image preparation chunk", "bad_request");
      }
      try {
        imagePreparation.chunk(input.id as string, input.offset as number, input.encoded as string);
      } catch {
        throw new SessionCoreError("image preparation is unavailable", "unavailable");
      }
      return { accepted: true };
    },
    "attachments.image.prepare": async (params) => {
      const current = ensure();
      const input = asRecord(params);
      if (current.isIdle !== true) {
        throw new SessionCoreError("image preparation is busy", "busy");
      }
      const limits = asRecord(input.limits);
      if (
        !imagePreparation ||
        Object.keys(input).length !== 2 ||
        !Object.keys(input).every((key) => ["id", "limits"].includes(key)) ||
        Object.keys(limits).length !== 3 ||
        !Object.keys(limits).every((key) =>
          ["maxWidth", "maxHeight", "maxEncodedBytes"].includes(key),
        )
      ) {
        throw new SessionCoreError("invalid private image preparation", "bad_request");
      }
      try {
        return await imagePreparation.prepare(input.id as string, {
          maxWidth: limits.maxWidth as number,
          maxHeight: limits.maxHeight as number,
          maxEncodedBytes: limits.maxEncodedBytes as number,
        });
      } catch {
        throw new SessionCoreError("image preparation is unavailable", "unavailable");
      }
    },
    "attachments.image.read": (params) => {
      const current = ensure();
      const input = asRecord(params);
      const part = input.part;
      if (current.isIdle !== true) {
        throw new SessionCoreError("image preparation is busy", "busy");
      }
      if (
        !imagePreparation ||
        Object.keys(input).length !== 4 ||
        !Object.keys(input).every((key) => ["id", "part", "offset", "length"].includes(key)) ||
        (part !== "prepared" && part !== "thumbnail")
      ) {
        throw new SessionCoreError("invalid private image preparation read", "bad_request");
      }
      try {
        return {
          encoded: imagePreparation.readChunk(
            input.id as string,
            part as PreparationPart,
            input.offset as number,
            input.length as number,
          ),
        };
      } catch {
        throw new SessionCoreError("image preparation is unavailable", "unavailable");
      }
    },
    "attachments.image.cancel": (params) => {
      const input = asRecord(params);
      if (!imagePreparation || Object.keys(input).length !== 1 || typeof input.id !== "string") {
        throw new SessionCoreError("invalid private image preparation", "bad_request");
      }
      imagePreparation.cancel(input.id);
      return { cancelled: true };
    },
    "attachments.readiness": (params) => {
      const current = ensure();
      const input = asRecord(params);
      const files = input.files;
      if (
        Object.keys(input).length !== 3 ||
        !Object.keys(input).every((key) => ["profileKey", "text", "files"].includes(key)) ||
        typeof input.profileKey !== "string" ||
        !/^[0-9a-f]{64}$/.test(input.profileKey) ||
        typeof input.text !== "string" ||
        !isWellFormedAttachmentText(input.text) ||
        !Array.isArray(files) ||
        files.length === 0 ||
        files.length > ATTACHMENT_LIMITS.filesPerDraft
      ) {
        throw new SessionCoreError("invalid attachment readiness request", "bad_request");
      }
      const branchId = currentAttachmentBranch();
      if (branchId === undefined) {
        throw new SessionCoreError("attachment readiness is unavailable", "unavailable");
      }
      const assets: AttachmentPolicyAsset[] = [];
      const seen = new Set<string>();
      for (const value of files) {
        const file = asRecord(value);
        const image = file.image === null ? null : asRecord(file.image);
        if (
          Object.keys(file).length !== 6 ||
          !Object.keys(file).every((key) =>
            [
              "id",
              "originalKind",
              "originalBytes",
              "modality",
              "representationBytes",
              "image",
            ].includes(key),
          ) ||
          !isAttachmentId(file.id) ||
          seen.has(file.id as string) ||
          !ATTACHMENT_ORIGINAL_KINDS.includes(
            file.originalKind as (typeof ATTACHMENT_ORIGINAL_KINDS)[number],
          ) ||
          (file.modality !== "text" && file.modality !== "image") ||
          !Number.isSafeInteger(file.originalBytes) ||
          Number(file.originalBytes) < 0 ||
          Number(file.originalBytes) > ATTACHMENT_LIMITS.documentOriginalBytes ||
          !Number.isSafeInteger(file.representationBytes) ||
          Number(file.representationBytes) < 0 ||
          Number(file.representationBytes) > ATTACHMENT_LIMITS.imageOriginalBytes ||
          (image !== null &&
            (Object.keys(image).length !== 2 ||
              !Object.keys(image).every((key) => ["width", "height"].includes(key)) ||
              !Number.isSafeInteger(image.width) ||
              Number(image.width) <= 0 ||
              Number(image.width) > 32_768 ||
              !Number.isSafeInteger(image.height) ||
              Number(image.height) <= 0 ||
              Number(image.height) > 32_768 ||
              Number(image.width) * Number(image.height) > ATTACHMENT_LIMITS.imagePixels))
        ) {
          throw new SessionCoreError("invalid attachment readiness request", "bad_request");
        }
        seen.add(file.id as string);
        assets.push({
          originalId: file.id as string,
          representationId: file.id as string,
          originalKind: file.originalKind as AttachmentPolicyAsset["originalKind"],
          originalBytes: Number(file.originalBytes),
          modality: file.modality as AttachmentPolicyAsset["modality"],
          representationBytes: Number(file.representationBytes),
          origin: "direct",
          approved: true,
          image: image ? { width: Number(image.width), height: Number(image.height) } : null,
        });
      }
      const usage = current.getContextUsage?.();
      const sessionId = current.sessionId;
      if (typeof sessionId !== "string" || sessionId.length === 0) {
        throw new SessionCoreError("attachment readiness is unavailable", "unavailable");
      }
      const text = input.text as string;
      const scope = {
        profileKey: input.profileKey as string,
        sessionId,
        sessionEpoch,
        branchId,
        revision: currentAttachmentRevision(),
      };
      const policy = createAttachmentReadinessPolicyContext({
        scope,
        model: current.model,
        idle: current.isIdle === true,
        messages: Array.isArray(current.messages) ? current.messages : null,
        contextTokens: typeof usage?.tokens === "number" ? usage.tokens : null,
        contextWindow: typeof usage?.contextWindow === "number" ? usage.contextWindow : null,
        images: assets.map((asset) => ({ modality: asset.modality, image: asset.image })),
        registeredCommand: text.trimStart().startsWith("/"),
      });
      const verdict = evaluateAttachmentPolicy(policy, assets, text);
      // Per-file verdicts describe the file/model/budget only; busy or command
      // state stays an aggregate reason so it is not repeated on every file.
      const fileContext = { ...policy, idle: true, registeredCommand: false };
      return {
        revision: scope.revision,
        model: verdict.model,
        files: assets.map((asset) => ({
          id: asset.originalId,
          reasons: evaluateAttachmentPolicy(fileContext, [asset], text).reasons,
        })),
        reasons: verdict.reasons,
        estimatedTokens: verdict.estimatedTokens,
      };
    },
    "attachments.plan": async (params) => {
      const current = ensure();
      const input = asRecord(params);
      if (
        Object.keys(input).length !== 2 ||
        !Object.keys(input).every((key) => ["id", "text"].includes(key)) ||
        typeof input.id !== "string" ||
        !isAttachmentId(input.id) ||
        typeof input.text !== "string" ||
        !isWellFormedAttachmentText(input.text)
      ) {
        throw new SessionCoreError("invalid attachment plan request", "bad_request");
      }
      if (attachmentDispatch.blocksConcurrentWork())
        return { outcome: "blocked", reasons: ["busy"] };
      const reader = transferReaders.get(input.id);
      if (!reader || !reader.isCurrent()) return { outcome: "blocked", reasons: ["unavailable"] };
      const planInput = makeAttachmentPlanInput(current, reader, input.text);
      if (!planInput) return { outcome: "blocked", reasons: ["unavailable"] };
      const result = attachmentPlanner.plan(planInput);
      if (result.outcome === "ready") plansByTransfer.set(input.id, result.plan);
      else plansByTransfer.delete(input.id);
      return result;
    },
    "attachments.submissions.list": (params) => {
      const current = ensure();
      const input = asRecord(params);
      if (Object.keys(input).length !== 0) {
        throw new SessionCoreError("invalid attachment submission query", "bad_request");
      }
      return {
        version: 1,
        associations: deps.listAttachmentSubmissions?.(current) ?? [],
      };
    },
    "attachments.prompt": async (params) => {
      const current = ensure();
      const input = asRecord(params);
      const transferId = input.transferId;
      if (
        Object.keys(input).length !== 6 ||
        !Object.keys(input).every((key) =>
          ["version", "transferId", "planId", "turnId", "attemptId", "text"].includes(key),
        ) ||
        typeof transferId !== "string" ||
        !isAttachmentId(transferId)
      ) {
        throw new SessionCoreError("invalid attachment prompt request", "bad_request");
      }
      const request = validateAttachmentPromptRequest({
        version: input.version,
        planId: input.planId,
        turnId: input.turnId,
        attemptId: input.attemptId,
        text: input.text,
      });
      if (!request.ok)
        throw new SessionCoreError("invalid attachment prompt request", request.reason);
      const { planId, turnId, attemptId, text } = request.value;
      if (attachmentDispatch.blocksConcurrentWork() || current.isIdle !== true) {
        return {
          outcome: "blocked",
          reasons: ["busy"],
          turnId,
          attemptId,
        } satisfies AttachmentPromptResult;
      }
      const reader = transferReaders.get(transferId);
      const plan = plansByTransfer.get(transferId);
      if (!reader || !plan || plan.id !== planId || !reader.isCurrent()) {
        return {
          outcome: "blocked",
          reasons: ["stale_plan"],
          turnId,
          attemptId,
        } satisfies AttachmentPromptResult;
      }
      const initial = makeAttachmentPlanInput(current, reader, text);
      if (!initial || !attachmentPlanner.isCurrent(planId, initial)) {
        plansByTransfer.delete(transferId);
        return {
          outcome: "blocked",
          reasons: ["stale_plan"],
          turnId,
          attemptId,
        } satisfies AttachmentPromptResult;
      }
      const materializationPort = {
        isCurrent: async (
          activePlanId: string,
          assets: readonly AuthorizedAttachmentAsset[],
          userText: string,
        ): Promise<boolean> => {
          const latest = makeAttachmentPlanInput(current, reader, userText);
          return (
            !!latest &&
            current.isIdle === true &&
            reader.isCurrent() &&
            attachmentPlanner.isCurrent(activePlanId, { ...latest, assets })
          );
        },
        readChunk: (representationId: string, offset: number, length: number) =>
          reader.readChunk(representationId, offset, length),
        sha256: async (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex"),
      };
      let materialized: MaterializedAttachmentPrompt;
      try {
        materialized = await materializeAttachmentPrompt(
          materializationPort,
          plan,
          reader.assets,
          text,
        );
      } catch {
        plansByTransfer.delete(transferId);
        return {
          outcome: "blocked",
          reasons: ["unavailable"],
          turnId,
          attemptId,
        } satisfies AttachmentPromptResult;
      }
      if (!deps.dispatchAttachmentPrompt) {
        plansByTransfer.delete(transferId);
        return {
          outcome: "blocked",
          reasons: ["sdk_pipeline_unsafe"],
          turnId,
          attemptId,
        } satisfies AttachmentPromptResult;
      }
      let consumed = false;
      const revalidate = async (): Promise<boolean> => {
        if (
          consumed ||
          attachmentDispatch.blocksConcurrentWork() ||
          current.isIdle !== true ||
          !reader.isCurrent()
        )
          return false;
        const latest = makeAttachmentPlanInput(current, reader, text);
        if (!latest || !attachmentPlanner.consume(planId, latest)) return false;
        consumed = true;
        plansByTransfer.delete(transferId);
        // The coordinator fences ordinary prompts, model/settings mutations and
        // context transitions until this attempt is accepted and settled.
        if (!attachmentDispatch.beginDispatch({ turnId, attemptId })) return false;
        return true;
      };
      try {
        const result = await deps.dispatchAttachmentPrompt({
          session: current,
          turnId,
          attemptId,
          planId,
          sourceTextSha256: createHash("sha256").update(text).digest("hex"),
          scope: reader.scope,
          assets: reader.assets,
          expectedModel: plan.model,
          text: materialized.text,
          images: materialized.images,
          revalidate,
          isCurrent: () =>
            attachmentDispatch.current()?.turnId === turnId &&
            reader.isCurrent() &&
            transferContextRevisions.get(reader.id) === attachmentContextRevision,
          onLateFailure: () =>
            deps.emit(
              "session_error",
              {
                message:
                  "Attachment delivery became uncertain. Stop or restart this session before retrying.",
              },
              current.sessionId,
            ),
        });
        if (result.outcome === "handled" || result.outcome === "blocked") {
          if (attachmentDispatch.current()?.turnId === turnId) {
            attachmentDispatch.release({ turnId, attemptId });
            attachmentContextRevision += 1;
          }
        } else if (result.outcome === "accepted" && attachmentDispatch.phase() === "dispatching") {
          attachmentDispatch.accept({ turnId, attemptId });
        }
        if (result.turnId !== turnId || result.attemptId !== attemptId) {
          return { outcome: "uncertain", turnId, attemptId };
        }
        return result;
      } catch {
        return { outcome: "uncertain", turnId, attemptId };
      }
    },

    prompt: async (params) => {
      const current = ensure();
      requireNoPendingAttachmentDispatch();
      const input = asRecord(params);
      rejectAttachmentFields(input, true);
      const rawText = typeof input.text === "string" ? input.text : "";
      let legacyImages: Awaited<ReturnType<typeof validateLegacyImages>> | null = null;
      if (Object.prototype.hasOwnProperty.call(input, "images")) {
        try {
          legacyImages = await validateLegacyImages(input.images, rawText);
        } catch {
          throw new SessionCoreError("images must be bounded valid raster blocks", "bad_request");
        }
      }
      const text =
        rawText.trim().length > 0
          ? rawText
          : legacyImages && legacyImages.length > 0
            ? "Please consider the attached images."
            : requireString(input.text, "text");
      const behavior = input.streamingBehavior;
      if (behavior !== undefined && behavior !== "steer" && behavior !== "followUp") {
        throw new SessionCoreError(
          'streamingBehavior must be "steer" or "followUp"',
          "bad_request",
        );
      }
      // Same rule as Pi's RPC mode: while streaming you must say what the message
      // is, otherwise the client cannot tell a steer from a follow-up.
      if (current.isStreaming === true && behavior === undefined) {
        throw new SessionCoreError(
          "the agent is already streaming; pass streamingBehavior to steer or follow up",
          "bad_request",
        );
      }
      // `promptOrigin` is display metadata for a command prompt; it never reaches
      // the SDK message. `ack` is the renderer's opt-in to Pi's preflight
      // disposition (`agent-session.js:1676-1693`), so the composer does not wait
      // for the whole run before it clears.
      const rawOrigin = input.promptOrigin;
      if (
        rawOrigin !== undefined &&
        (typeof rawOrigin !== "string" ||
          rawOrigin.trim().length === 0 ||
          rawOrigin.trim().length > 400)
      ) {
        throw new SessionCoreError(
          "promptOrigin must be a non-empty string of at most 400 characters",
          "bad_request",
        );
      }
      if (input.ack !== undefined && input.ack !== "preflight") {
        throw new SessionCoreError('ack must be "preflight" when provided', "bad_request");
      }
      // Ordinary Desktop prompts are subject to the same image-context rule as
      // managed sends: never strip history, refuse a route whose images the
      // active model cannot accept (plan step 9).
      const promptRouteReasons = evaluatePromptRoute({
        model: current.model,
        historyImageCount: estimateAttachmentHistory(
          Array.isArray(current.messages) ? current.messages : null,
        ).imageCount,
        addingImages: (legacyImages?.length ?? 0) > 0,
      });
      if (promptRouteReasons.length > 0) {
        throw new SessionCoreError(promptRouteReasons.join(", "), promptRouteReasons[0]!);
      }
      // Attribution window: only a streaming prompt with an explicit behavior
      // queues, so only that combination needs a pre-call snapshot.
      const queueKind: QueueKind | null =
        current.isStreaming === true && behavior !== undefined
          ? behavior === "steer"
            ? "steering"
            : "followUp"
          : null;
      const queueBefore = queueKind === null ? null : readQueue(current);
      // A new prompt while idle supersedes any dispatch that never produced a
      // user message (a notify-only command); queued follow-ups are streaming
      // and are therefore never dropped here.
      if (current.isStreaming !== true) promptOrigins.dropStale();
      const pending = promptOrigins.rememberPrompt(
        typeof rawOrigin === "string" ? rawOrigin : null,
        text,
      );
      const options: Record<string, unknown> = {
        ...(input.images ? { images: input.images } : {}),
        ...(behavior ? { streamingBehavior: behavior } : {}),
        // Pi's RPC mode labels prompts this way; the checkpoint extension uses
        // it to distinguish user input from extension-originated messages.
        source: "rpc",
      };
      if (input.ack === "preflight") {
        return await new Promise<unknown>((resolve, reject) => {
          let settled = false;
          const finish = (disposition: string): void => {
            if (settled) return;
            settled = true;
            // Nothing is claimed before the call, so a `started`/`handled`
            // disposition cannot leave a stale entry behind.
            if (disposition === "queued" && queueKind !== null) {
              claimQueueDelta(current, queueKind, queueBefore);
            }
            resolve({ ...snapshot(), disposition });
          };
          options.preflightResult = (disposition: string) => finish(disposition);
          let run: Promise<void>;
          try {
            run = current.prompt(text, options);
          } catch (error) {
            promptOrigins.forget(pending);
            reject(error);
            return;
          }
          run.then(
            () => {
              // Fake sessions and older SDKs settle here without the hook.
              if (!settled) finish("started");
            },
            (error: unknown) => {
              if (!settled) {
                promptOrigins.forget(pending);
                reject(error);
                return;
              }
              // Already acknowledged: a later run failure is a notice, not a
              // rejection of a request the renderer has resolved.
              deps.emit(
                "session_error",
                { message: error instanceof Error ? error.message : String(error) },
                current.sessionId ?? undefined,
              );
            },
          );
        });
      }
      try {
        await current.prompt(text, Object.keys(options).length > 0 ? options : undefined);
        if (queueKind !== null) claimQueueDelta(current, queueKind, queueBefore);
        return snapshot();
      } catch (error) {
        promptOrigins.forget(pending);
        throw error;
      }
    },

    steer: async (params) => {
      const current = ensure();
      requireNoPendingAttachmentDispatch();
      const input = asRecord(params);
      rejectAttachmentFields(input);
      const text = requireString(input.text, "text");
      const routeReasons = evaluatePromptRoute({
        model: current.model,
        historyImageCount: estimateAttachmentHistory(
          Array.isArray(current.messages) ? current.messages : null,
        ).imageCount,
        addingImages: false,
      });
      if (routeReasons.length > 0) {
        throw new SessionCoreError(routeReasons.join(", "), routeReasons[0]!);
      }
      if (!current.steer) throw new SessionCoreError("steering is not supported", "unsupported");
      const before = readQueue(current);
      await current.steer(text, undefined, { source: "rpc" });
      claimQueueDelta(current, "steering", before);
      return { queued: true };
    },

    followUp: async (params) => {
      const current = ensure();
      requireNoPendingAttachmentDispatch();
      const input = asRecord(params);
      rejectAttachmentFields(input);
      const text = requireString(input.text, "text");
      const routeReasons = evaluatePromptRoute({
        model: current.model,
        historyImageCount: estimateAttachmentHistory(
          Array.isArray(current.messages) ? current.messages : null,
        ).imageCount,
        addingImages: false,
      });
      if (routeReasons.length > 0) {
        throw new SessionCoreError(routeReasons.join(", "), routeReasons[0]!);
      }
      if (!current.followUp)
        throw new SessionCoreError("follow-up is not supported", "unsupported");
      const before = readQueue(current);
      await current.followUp(text, undefined, { source: "rpc" });
      claimQueueDelta(current, "followUp", before);
      return { queued: true };
    },

    abort: async () => {
      await ensure().abort?.();
      emitState();
      return { aborted: true };
    },

    clearQueue: () => {
      const current = ensure();
      // The SDK empties both arrays and emits its own empty `queue_update`
      // before returning, and the tracker prunes on absence — so classify the
      // pre-clear snapshot, then reset after clearing.
      const before = readQueue(current);
      const origins =
        before === null ? null : queueOrigins.classify(before.steering, before.followUp);
      const cleared = current.clearQueue?.() ?? null;
      queueOrigins.reset();
      emitState();
      if (cleared === null) return { cleared: null, dropped: 0 };
      // Gate closed: never filter what cannot be attributed. The SDK's cleared
      // list passes through unchanged; an absent `dropped` reads as 0.
      if (origins === null) return { cleared };
      // The SDK call still clears everything (there is no selective API), so
      // this return is a report, not a filter. The dropped extension turn is
      // why the renderer shows a hint (plan step 7).
      const steering: string[] = [];
      const followUp: string[] = [];
      let dropped = 0;
      const keepUserTexts = (
        texts: readonly string[] | undefined,
        originList: readonly string[] | undefined,
        into: string[],
      ): void => {
        if (texts === undefined) return;
        texts.forEach((text, index) => {
          // An entry beyond the snapshot (a length mismatch) reads as user.
          if (originList?.[index] === "extension") dropped += 1;
          else into.push(text);
        });
      };
      keepUserTexts(cleared.steering, origins.steering, steering);
      keepUserTexts(cleared.followUp, origins.followUp, followUp);
      return { cleared: { steering, followUp }, dropped };
    },

    "state.get": () => snapshot(),

    "messages.get": (params) => {
      const input = asRecord(params);
      const limit =
        typeof input.limit === "number" && input.limit > 0 ? Math.floor(input.limit) : undefined;
      const current = ensure();
      const persisted = deps.listAttachmentSubmissionHistory?.(current) ?? [];
      if (input.attachmentTurnId !== undefined) {
        if (Object.keys(input).length !== 1 || !isAttachmentId(input.attachmentTurnId)) {
          throw new SessionCoreError("invalid attachment transcript lookup", "bad_request");
        }
        const found = persisted.find(
          (item) => item.association.metadata.turnId === input.attachmentTurnId,
        );
        return { attachmentCard: found ? attachmentTranscriptCard(found.association) : null };
      }
      const messages = current.messages ?? [];
      const byMessage = new Map<unknown, AttachmentSubmissionTranscriptRecord[]>();
      for (const item of persisted) {
        const matches = byMessage.get(item.message) ?? [];
        matches.push(item);
        byMessage.set(item.message, matches);
      }
      // A repeated object in history is an ambiguous turn: Pi can hold two
      // entries that are value-identical, and `messages.get` must not attach one
      // card to both of them.
      const occurrences = new Map<unknown, number>();
      for (const message of messages) {
        occurrences.set(message, (occurrences.get(message) ?? 0) + 1);
      }
      const projected = messages.map((message) => {
        const matches = byMessage.get(message);
        // Associate only by the exact persisted message object, never by its
        // filename or text. Ambiguous duplicate references degrade normally.
        if (!matches || matches.length !== 1 || occurrences.get(message) !== 1) return message;
        const { association } = matches[0]!;
        const card: AttachmentTranscriptCard = attachmentTranscriptCard(association);
        return {
          ...asRecord(message),
          id: association.metadata.userEntryId,
          desktopAttachmentCard: card,
        };
      });
      return { messages: limit ? projected.slice(-limit) : projected, total: messages.length };
    },

    "stats.get": () => {
      const current = snapshot();
      return {
        messageCount: current.messageCount,
        toolCount: current.toolCount,
        model: current.model,
        thinkingLevel: current.thinkingLevel,
        streaming: current.streaming,
        pendingMessages: current.pendingMessages,
        contextUsage: current.contextUsage,
        tokens: current.tokens,
        steeringMode: current.steeringMode,
        followUpMode: current.followUpMode,
        autoCompaction: current.autoCompaction,
        autoRetry: current.autoRetry,
        // The full SDK stats object (message/tool counts, tokens, cost).
        stats: readStats(ensure()),
      };
    },

    "entries.get": (params) => {
      const input = asRecord(params);
      const entries = [...(manager?.getEntries?.() ?? [])];
      const since = input.since;
      let slice = entries;
      if (typeof since === "string" && since.length > 0) {
        const index = entries.findIndex((entry) => asRecord(entry).id === since);
        if (index === -1) {
          throw new SessionCoreError(`no session entry with id ${since}`, "bad_request");
        }
        slice = entries.slice(index + 1);
      }
      return { entries: slice, leafId: manager?.getLeafId?.() ?? null };
    },

    "tree.get": () => ({
      tree: manager?.getTree?.() ?? [],
      leafId: manager?.getLeafId?.() ?? null,
    }),

    "commands.list": () => ({
      commands: collectCommands(ensure()),
      // Renderer-safe refinement provenance: the host resolves the WINNING
      // registration from live SDK source info and the artifact it actually
      // registered, so the renderer never classifies a path suffix itself.
      refinement: workflowRefinementProvenance(),
    }),

    // Generic extension contributions (orchestrator plan step 8): a renderer
    // reads one snapshot and runs an action by (owner, contribution id).
    ...contributionHost.handlers(),
    // Source-bound composer operations (prompt-refinement row 14). The handlers
    // are the frozen allowlist above; every one re-checks the live binding.
    ...composerTransformHandlers(),
    // Main settles a host-forwarded related-session operation here. The bridge
    // is per bind; before the first bind there is nothing to settle.
    "sessionHost.result": (params) =>
      relatedBridge?.settle(params) ?? {
        accepted: false,
        reason: "no related-session bridge is bound",
      },

    // The Extensions hub (plan step 13): what this session actually loaded, with
    // provenance, contributions and errors. A session host answers from its live
    // resource loader + extension runner, so the data is the running truth.
    "resources.list": () =>
      buildResourcesSnapshot({
        cwd,
        scope: "session",
        settings: readSettingsScopes(settingsManager),
        source: {
          extensions: session?.resourceLoader?.getExtensions?.(),
          skills: session?.resourceLoader?.getSkills?.(),
          prompts: session?.resourceLoader?.getPrompts?.(),
          themes: session?.resourceLoader?.getThemes?.(),
        },
        runtimeErrors,
        ...(deps.workflowBuiltin ? { builtin: deps.workflowBuiltin } : {}),
        now: deps.now,
      }),

    // Skills, themes and keybindings (plan step 15). Themes come from the
    // session's own manager and loader when a session is open, so the active
    // theme and project themes are the running truth; keybindings are
    // profile-wide, so one port serves the whole host.
    ...createThemeHandlers({
      resolvePort: () =>
        deps.createThemePort?.({
          manager: settingsManager,
          loader: session?.resourceLoader?.getThemes?.() ?? null,
        }) ?? null,
    }).handlers(),
    ...createKeybindingHandlers({ resolvePort: () => deps.keybindingPort ?? null }).handlers(),
    // Extension shortcuts (plan step 15) only exist on a live session: the
    // handler runs with the runner's own extension context. Bindings resolve
    // through the keybinding port so a user remap is honoured.
    ...createShortcutHandlers({
      resolveRunner: () => {
        const runner = session?.extensionRunner;
        if (!runner?.getShortcuts) return null;
        return (
          deps.wrapShortcutRunner?.(runner) ?? {
            getShortcuts: () => new Map(),
            getShortcutDiagnostics: () => [],
            createContext: () => ({}),
            invokeShortcut: () => {
              throw new ShortcutError("shortcuts.invoke needs the SDK adapter");
            },
          }
        );
      },
      resolveKeybindings: async () => {
        if (!deps.keybindingPort) return {};
        const document = parseKeybindingsDocument(await deps.keybindingPort.read());
        const user: Record<string, unknown> = {};
        for (const [id, value] of Object.entries(document)) user[id] = value;
        // Parity with terminal Pi (2026-10-20 startup-tab-cycle plan): Pi
        // resolves shortcuts against the *effective* config (documented
        // defaults with the user's overrides applied), not the raw user
        // document, so a user override of a reserved chord is honoured here
        // exactly the way the terminal honours it.
        return resolveEffectiveKeybindings(user, KEYBINDING_DEFINITIONS);
      },
    }).handlers(),
    // Extension commands (2026-10-24 command parity plan): `commands.run`
    // executes the live handler (including while streaming) and
    // `commands.complete` evaluates its `getArgumentCompletions` in the host.
    ...createCommandHandlers({
      resolveRunner: () => {
        const runner = session?.extensionRunner;
        if (!runner) return null;
        return deps.wrapCommandRunner?.(runner) ?? null;
      },
      emit: deps.emit,
      onRun: (name, args) => {
        if (session?.isStreaming !== true) promptOrigins.dropStale();
        promptOrigins.rememberCommand(`/${name}${args.length > 0 ? ` ${args}` : ""}`);
      },
    }).handlers(),

    "files.list": async (params) => {
      if (!deps.listFiles) {
        throw new SessionCoreError("listing workspace files is not supported", "unsupported");
      }
      const rawLimit = asRecord(params).limit;
      const listing = await deps.listFiles(
        cwd,
        typeof rawLimit === "number" && Number.isFinite(rawLimit) ? { limit: rawLimit } : {},
      );
      return { root: cwd, files: listing.files, truncated: listing.truncated };
    },

    // Workspace file access (plan step 23). Both handlers are rooted at the
    // session's own cwd; the injected port enforces containment, so the only
    // thing this layer does is reject a malformed request before it reaches it.
    "files.read": async (params) => {
      if (!deps.readWorkspaceFile) {
        throw new SessionCoreError("reading workspace files is not supported", "unsupported");
      }
      const input = asRecord(params);
      const path = requireString(input.path ?? input.file, "path");
      const rawLimit = input.limit;
      return deps.readWorkspaceFile(
        cwd,
        path,
        typeof rawLimit === "number" && Number.isFinite(rawLimit) ? { limit: rawLimit } : undefined,
      );
    },

    "files.write": async (params) => {
      if (!deps.writeWorkspaceFile) {
        throw new SessionCoreError("writing workspace files is not supported", "unsupported");
      }
      const input = asRecord(params);
      const path = requireString(input.path ?? input.file, "path");
      const text = input.text ?? input.content;
      if (typeof text !== "string") {
        throw new SessionCoreError("files.write requires text", "bad_request");
      }
      return deps.writeWorkspaceFile(cwd, path, text);
    },

    "session.new": async (params) => {
      if (!runtime?.newSession) {
        throw new SessionCoreError("starting a new session is not supported", "unsupported");
      }
      const parent = asRecord(params).parentSession;
      const rebuiltAt = rebindCount;
      const result = await runtime.newSession(
        typeof parent === "string" && parent.length > 0 ? { parentSession: parent } : undefined,
      );
      await rebindIfRuntimeSkipped(rebuiltAt);
      return { ...snapshot(), cancelled: result.cancelled };
    },

    "session.switch": async (params) => {
      const input = asRecord(params);
      const sessionFile = requireString(input.sessionFile ?? input.path, "sessionFile");
      if (!runtime?.switchSession) {
        throw new SessionCoreError("switching sessions is not supported", "unsupported");
      }
      const rebuiltAt = rebindCount;
      const result = await runtime.switchSession(sessionFile);
      await rebindIfRuntimeSkipped(rebuiltAt);
      return { ...snapshot(), cancelled: result.cancelled };
    },

    "session.clone": async () => {
      ensure();
      // Terminal's RPC implements `/clone` as a fork at the leaf when the runtime
      // offers no `clone()` (`rpc-mode.js:490-499`), which is the case for the
      // SDK version this app runs. Same session semantics: a new file whose
      // parent is this one, positioned at the current leaf.
      if (!runtime?.clone) {
        if (!runtime?.fork) {
          throw new SessionCoreError("cloning is not supported by this runtime", "unsupported");
        }
        const leafId = manager?.getLeafId?.();
        if (!leafId) {
          throw new SessionCoreError("this session has no entry to clone from", "no_leaf");
        }
        const rebuiltAt = rebindCount;
        const forked = await runtime.fork(leafId, { position: "at" });
        await rebindIfRuntimeSkipped(rebuiltAt);
        return { ...snapshot(), cancelled: forked.cancelled };
      }
      const rebuiltAt = rebindCount;
      const result = await runtime.clone();
      await rebindIfRuntimeSkipped(rebuiltAt);
      return { ...snapshot(), cancelled: result.cancelled };
    },

    "session.exportHtml": async (params) => {
      const current = ensure();
      if (!current.exportToHtml) {
        throw new SessionCoreError("exporting this session is not supported", "unsupported");
      }
      const outputPath = asRecord(params).outputPath;
      const path = await current.exportToHtml(
        typeof outputPath === "string" && outputPath.length > 0 ? outputPath : undefined,
      );
      return { path };
    },

    "session.exportJsonl": (params) => {
      const current = ensure();
      if (!current.exportToJsonl) {
        throw new SessionCoreError("exporting JSONL is not supported", "unsupported");
      }
      const outputPath = asRecord(params).outputPath;
      const path = current.exportToJsonl(
        typeof outputPath === "string" && outputPath.length > 0 ? outputPath : undefined,
      );
      return { path };
    },

    "session.importJsonl": async (params) => {
      ensure();
      const input = asRecord(params);
      const path = requireString(input.path ?? input.file, "path");
      if (!runtime?.importFromJsonl) {
        throw new SessionCoreError("importing a session is not supported", "unsupported");
      }
      const cwdOverride =
        typeof input.cwd === "string" && input.cwd.length > 0 ? input.cwd : undefined;
      try {
        const rebuiltAt = rebindCount;
        const result = await runtime.importFromJsonl(path, cwdOverride);
        await rebindIfRuntimeSkipped(rebuiltAt);
        return { ...snapshot(), cancelled: result.cancelled };
      } catch (error) {
        // Pi's two documented import failures need actionable text: the renderer
        // shows this message verbatim in the import dialog / hint.
        const message = error instanceof Error ? error.message : String(error);
        const name = error instanceof Error ? error.name : "";
        if (name === "SessionImportFileNotFoundError" || /ENOENT|not found/i.test(message)) {
          throw new SessionCoreError(`The session file was not found: ${path}`, "not_found");
        }
        if (name === "MissingSessionCwdError" || /cwd/i.test(message)) {
          throw new SessionCoreError(
            `The imported session's working folder no longer exists. Open it or import with a cwd override.`,
            "missing_cwd",
          );
        }
        throw new SessionCoreError(`Importing ${path} failed: ${message}`, "import_failed");
      }
    },

    "session.changelog": async () => {
      ensure();
      if (!deps.readChangelog) {
        throw new SessionCoreError("the changelog is not available", "unsupported");
      }
      return deps.readChangelog();
    },

    "session.navigateTree": async (params) => {
      const current = ensure();
      const input = asRecord(params);
      const targetId = requireString(input.targetId ?? input.entryId ?? input.id, "targetId");
      if (!current.navigateTree) {
        throw new SessionCoreError("navigating the session tree is not supported", "unsupported");
      }
      const options: {
        summarize?: boolean;
        customInstructions?: string;
        replaceInstructions?: boolean;
        label?: string;
      } = {};
      if (input.summarize === true) options.summarize = true;
      if (typeof input.customInstructions === "string" && input.customInstructions.length > 0) {
        options.customInstructions = input.customInstructions;
      }
      if (input.replaceInstructions === true) options.replaceInstructions = true;
      if (typeof input.label === "string" && input.label.length > 0) options.label = input.label;
      const result = await current.navigateTree(
        targetId,
        Object.keys(options).length > 0 ? options : undefined,
      );
      await rebind();
      return {
        ...snapshot(),
        cancelled: result.cancelled,
        editorText: result.editorText ?? null,
      };
    },

    "session.setLabel": (params) => {
      const input = asRecord(params);
      const targetId = requireString(input.targetId ?? input.entryId ?? input.id, "targetId");
      if (!manager?.appendLabelChange) {
        throw new SessionCoreError("this session cannot store labels", "unsupported");
      }
      const rawLabel = input.label;
      if (rawLabel !== undefined && rawLabel !== null && typeof rawLabel !== "string") {
        throw new SessionCoreError("label must be a string or null", "bad_request");
      }
      const label =
        typeof rawLabel === "string" && rawLabel.trim().length > 0 ? rawLabel.trim() : undefined;
      manager.appendLabelChange(targetId, label);
      return { targetId, label: label ?? null };
    },

    "session.forkMessages": () => ({ messages: collectForkMessages(manager) }),

    "session.lastAssistantText": () => {
      const current = ensure();
      const text = current.getLastAssistantText?.();
      return { text: typeof text === "string" ? text : lastAssistantTextOf(current) };
    },

    "session.queueMode": (params) => {
      const input = asRecord(params);
      const mode = requireString(input.mode, "mode");
      if (mode !== "all" && mode !== "one-at-a-time") {
        throw new SessionCoreError('mode must be "all" or "one-at-a-time"', "bad_request");
      }
      const kind = input.kind === "followUp" ? "followUp" : "steering";
      const current = ensure();
      if (kind === "followUp") current.setFollowUpMode?.(mode);
      else current.setSteeringMode?.(mode);
      emitState();
      return { kind, mode, state: snapshot() };
    },

    "session.autoCompaction": (params) => {
      const enabled = asRecord(params).enabled;
      if (typeof enabled !== "boolean") {
        throw new SessionCoreError("enabled must be a boolean", "bad_request");
      }
      ensure().setAutoCompactionEnabled?.(enabled);
      emitState();
      return snapshot();
    },

    "session.autoRetry": (params) => {
      const enabled = asRecord(params).enabled;
      if (typeof enabled !== "boolean") {
        throw new SessionCoreError("enabled must be a boolean", "bad_request");
      }
      ensure().setAutoRetryEnabled?.(enabled);
      emitState();
      return snapshot();
    },

    "session.abortRetry": () => {
      ensure().abortRetry?.();
      emitState();
      return { aborted: true };
    },

    "session.abortCompaction": () => {
      ensure().abortCompaction?.();
      emitState();
      return { aborted: true };
    },

    "session.abortBranchSummary": () => {
      ensure().abortBranchSummary?.();
      emitState();
      return { aborted: true };
    },

    "model.cycle": async (params) => {
      const input = asRecord(params);
      const current = ensure();
      requireNoAttachmentContextMutation();
      if (current.isStreaming === true) {
        const historyImages = estimateAttachmentHistory(
          Array.isArray(current.messages) ? current.messages : null,
        ).imageCount;
        if ((historyImages ?? 0) > 0) {
          throw new SessionCoreError("cannot cycle models during an active image context", "busy");
        }
      }
      if (!current.cycleModel) {
        throw new SessionCoreError("cycling models is not supported", "unsupported");
      }
      await current.cycleModel(input.direction === "backward" ? "backward" : "forward", {
        persist: input.persist === true,
      });
      emitState();
      return snapshot();
    },

    "thinking.cycle": (params) => {
      ensure().cycleThinkingLevel?.({ persist: asRecord(params).persist === true });
      emitState();
      return snapshot();
    },

    "model.available": async () => {
      const current = ensure();
      const scopeState = await reconcileModelScope({ reload: true });
      // Parity with Pi's RPC `get_available_models`, which reads the runtime
      // snapshot; the scoped set is the fallback for a session without one.
      const catalog = current.modelRuntime?.getAvailableSnapshot?.() ?? [];
      const scoped = scopeState?.scoped ?? current.scopedModels ?? [];
      const models = catalog.length > 0 ? catalog : scoped;
      return {
        models,
        scoped,
        enabledModels: scopeState?.enabledModels ?? effectiveModelScope(),
        source: scopeState?.source ?? scopeWriteTarget(readSettingsScopes(settingsManager)),
        diagnostics: scopeState?.diagnostics ?? [],
        auth: providerAuthStatus(current, models),
        thinkingByModel: deps.describeModelThinking ? deps.describeModelThinking(models) : {},
        thinkingLevels: snapshot().thinkingLevels,
        current: snapshot().model,
      };
    },

    "settings.get": () => ({
      settings: readSettingsScopes(settingsManager),
      errors: settingsManager?.drainErrors?.() ?? [],
    }),

    "settings.raw": () => ({ settings: readSettingsScopes(settingsManager) }),

    "settings.flush": async () => {
      await settingsManager?.flush?.();
      return { flushed: true, errors: settingsManager?.drainErrors?.() ?? [] };
    },

    // Pi's manager exposes named setters, not a generic set(key, value); the
    // port writes through a named setter when one exists and through an atomic,
    // schema-validated document edit otherwise (plan step 12).
    "settings.set":
      settingsSetHandler ??
      (() => notImplemented("settings.set", "the settings port is not configured")),
    "bash.run": async (params) => {
      const input = asRecord(params);
      const command = requireString(input.command, "command").trim();
      if (command.length === 0) {
        throw new SessionCoreError("command must not be empty", "bad_request");
      }
      if (input.ack !== undefined && input.ack !== "started") {
        throw new SessionCoreError('ack must be "started" when provided', "bad_request");
      }
      const current = ensure();
      const executeBash = current.executeBash;
      if (!executeBash) {
        throw new SessionCoreError("running bash is not supported", "unsupported");
      }
      // `AgentSession.executeBash` is a class method that reads
      // `this._bashAbortControllers`; extracting it and calling it bare made
      // `this` undefined (the `!`/`!!` error). Keep the receiver explicitly so
      // a later "cleanup" cannot reintroduce the failure.
      const runBash: typeof executeBash = (command, onChunk, options) =>
        executeBash.call(current, command, onChunk, options);
      // Terminal Pi refuses a second command while one runs (`interactive-mode`
      // checks `session.isBashRunning`); the run is not queued, so a double
      // submit must say so instead of racing two shells.
      if (current.isBashRunning === true) {
        throw new SessionCoreError("a bash command is already running", "busy");
      }
      const excludeFromContext = input.excludeFromContext === true;
      const id = `bash-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const sessionId = current.sessionId ?? undefined;
      const runCwd = runtime?.services?.cwd ?? cwd;

      // Pi's `user_bash` hook runs *before* execution: an extension may replace
      // the executor or the result (plan step 7, D7). A thrown hook means the
      // extension already reported the error; terminal Pi does not fall back.
      let outcome: BashRunOutcome = {};
      const port = deps.createBashPort?.(current) ?? null;
      if (port) {
        try {
          outcome = await port.run(command, { excludeFromContext, cwd: runCwd });
        } catch {
          return { cancelled: true, intercepted: true };
        }
      }

      const message = {
        id,
        role: "bashExecution",
        command,
        output: "",
        cancelled: false,
        truncated: false,
        timestamp: Date.now(),
        ...(excludeFromContext ? { excludeFromContext: true } : {}),
      };
      const finish = (result: BashResultLike): { result: BashResultLike } => {
        // An intercepted result never reached the session: record it so the
        // turn's context and the resumed transcript both contain the command.
        if (outcome.result) {
          current.recordBashResult?.(command, result, { excludeFromContext });
        }
        deps.emit(
          "message_end",
          {
            message: {
              ...message,
              output: result.output,
              exitCode: result.exitCode,
              cancelled: result.cancelled === true,
              truncated: result.truncated === true,
              ...(result.fullOutputPath ? { fullOutputPath: result.fullOutputPath } : {}),
            },
          },
          sessionId,
        );
        emitState();
        return { result };
      };
      const failAfterAck = (error: unknown): void => {
        deps.emit("message_end", { message: { ...message, cancelled: true } }, sessionId);
        deps.emit(
          "session_error",
          { message: error instanceof Error ? error.message : String(error) },
          sessionId,
        );
        emitState();
      };

      deps.emit("message_start", { message }, sessionId);

      if (input.ack === "started") {
        // The renderer clears the composer on submit; a long shell command must
        // not hold the host request (and its 30 s timeout) open. The final
        // `message_end`/state still arrive as events.
        if (outcome.result) {
          finish(outcome.result);
          return { started: true, id };
        }
        let execution: Promise<BashResultLike>;
        try {
          execution = runBash(command, undefined, {
            excludeFromContext,
            id,
            ...(outcome.operations === undefined ? {} : { operations: outcome.operations }),
          });
        } catch (error) {
          failAfterAck(error);
          return { started: true, id };
        }
        void execution.then(finish, failAfterAck);
        // `executeBash` runs synchronously up to its first await, so the state
        // frame already reports `bashRunning` and Esc can target the shell.
        emitState();
        return { started: true, id };
      }

      try {
        const result: BashResultLike =
          outcome.result ??
          (await runBash(command, undefined, {
            excludeFromContext,
            id,
            ...(outcome.operations === undefined ? {} : { operations: outcome.operations }),
          }));
        return finish(result);
      } catch (error) {
        deps.emit("message_end", { message: { ...message, cancelled: true } }, sessionId);
        emitState();
        throw error;
      }
    },
    "bash.abort": () => {
      ensure().abortBash?.();
      emitState();
      return { aborted: true };
    },

    "model.list": () => {
      const current = ensure();
      return { scoped: current.scopedModels ?? [], current: snapshot().model };
    },

    // Re-reads `enabledModels` from the settings file and applies it to this
    // session. Used after another host writes the scope (the Settings view), on
    // focus, and by every other open tab after a star toggle.
    "model.scope.apply": async () => {
      const current = ensure();
      requireModelScope(current);
      const state = await reconcileModelScope({ reload: true });
      if (!state) {
        throw new SessionCoreError("no session is open; call session.create first", "no_session");
      }
      emitState();
      return {
        enabledModels: state.enabledModels,
        scoped: state.scoped,
        source: state.source,
        diagnostics: state.diagnostics,
      };
    },

    // One star toggle: reload, resolve, rewrite from the persisted base, then
    // compare-and-write the chosen document. A concurrent terminal edit makes
    // the CAS (or the pre-write re-read) retry once instead of losing a model.
    "model.scope.toggle": async (params) => {
      const current = ensure();
      requireNoAttachmentContextMutation();
      const scope = requireModelScope(current);
      const input = asRecord(params);
      const provider = requireString(input.provider, "provider").trim();
      const id = requireString(input.id, "id").trim();
      if (provider.length === 0 || id.length === 0 || provider.includes("/")) {
        throw new SessionCoreError("provider/id must name exactly one model", "bad_request");
      }
      const ref = `${provider}/${id}`;
      if (ref.length > SCOPE_PATTERN_MAX_LENGTH) {
        throw new SessionCoreError("the model reference is too long", "bad_request");
      }
      const explicit =
        input.scope === "project" || input.scope === "global" ? input.scope : undefined;
      const requested = input.enabled === true;

      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const port = resolveSettingsPort();
          if (!port) {
            throw new SessionCoreError(
              "settings are not available; the model scope was not changed",
              "unsupported",
            );
          }
          await port.reload(cwd);
          const scopes = readSettingsScopes(settingsManager);
          const patterns = effectiveModelScope();
          const target = explicit ?? scopeWriteTarget(scopes);
          const expected = asRecord(scopes[target]).enabledModels;

          const result = await scope.toggle({
            patterns,
            runtime: current.modelRuntime,
            provider,
            id,
            enabled: requested,
          });

          // The resolver can take a moment. Re-read before writing: a terminal
          // edit during that window must be merged by a retry, not overwritten.
          await port.reload(cwd);
          const fresh = readSettingsScopes(settingsManager);
          const freshTarget = explicit ?? scopeWriteTarget(fresh);
          const freshExpected = asRecord(fresh[freshTarget]).enabledModels;
          if (freshTarget !== target || !isDeepStrictEqual(freshExpected, expected)) {
            if (attempt === 0) continue;
            throw scopeConflict();
          }

          await persistModelScope(result.patterns, expected, target);
          const state = await reconcileModelScope({ reload: true });
          const snapshot = state ?? {
            enabledModels: result.patterns ?? [],
            scoped: result.patterns === undefined ? [] : result.scopedModels,
            source: target,
            diagnostics: result.diagnostics,
          };
          emitState();
          return {
            enabledModels: snapshot.enabledModels,
            scoped: snapshot.scoped,
            scope: target,
            diagnostics: snapshot.diagnostics,
          };
        } catch (error) {
          if (error instanceof SettingsError && error.code === "conflict") {
            if (attempt === 0) continue;
            throw scopeConflict();
          }
          throw error;
        }
      }
      throw scopeConflict();
    },

    "model.set": async (params) => {
      const current = ensure();
      requireNoAttachmentContextMutation();
      const input = asRecord(params);
      if (!input.model)
        throw new SessionCoreError("model.set requires a model object", "bad_request");
      if (!current.setModel)
        throw new SessionCoreError("model changes are not supported", "unsupported");
      // An active image run cannot be re-pointed at a model that would drop its
      // images. When idle the switch is allowed; the prompt-route policy blocks
      // dispatch until the context/model pair is compatible again.
      const modelChangeReasons = evaluateModelChange({
        model: input.model,
        historyImageCount: estimateAttachmentHistory(
          Array.isArray(current.messages) ? current.messages : null,
        ).imageCount,
        streaming: current.isStreaming === true,
      });
      if (modelChangeReasons.length > 0) {
        throw new SessionCoreError(modelChangeReasons.join(", "), modelChangeReasons[0]!);
      }

      const persist = input.persist === true;
      const scope = input.scope === "project" || input.scope === "global" ? input.scope : undefined;
      if (persist && scope) {
        const model = asRecord(input.model);
        const provider =
          typeof model.provider === "string"
            ? model.provider
            : typeof model.providerId === "string"
              ? model.providerId
              : "";
        const id =
          typeof model.id === "string"
            ? model.id
            : typeof model.modelId === "string"
              ? model.modelId
              : "";
        if (provider.length === 0 || id.length === 0) {
          throw new SessionCoreError(
            "model.set requires a provider and id to persist the selection",
            "bad_request",
          );
        }
        const port = resolveSettingsPort();
        if (!port) {
          throw new SessionCoreError(
            "settings are not available; the model was not persisted",
            "unsupported",
          );
        }

        // Apply first so an auth/catalog failure never changes settings. The
        // SDK's own persist path writes global; this path writes our target.
        await current.setModel(input.model, { persist: false });
        await appendScopeRef(scope, `${provider}/${id}`);
        await port.writeMany(cwd, scope, {
          defaultProvider: provider,
          defaultModel: id,
        });
        await reconcileModelScope({ reload: true });
        emitState();
        return snapshot();
      }

      await current.setModel(input.model, { persist });
      if (persist) await reconcileModelScope({ reload: true });
      emitState();
      return snapshot();
    },

    "thinking.levels": () => ({
      levels: snapshot().thinkingLevels,
      current: snapshot().thinkingLevel,
    }),

    "thinking.set": async (params) => {
      const current = ensure();
      requireNoAttachmentContextMutation();
      const input = asRecord(params);
      const level = requireString(input.level, "level");
      const persist = input.persist === true;
      const scope = input.scope === "project" || input.scope === "global" ? input.scope : undefined;
      if (persist && scope) {
        const port = resolveSettingsPort();
        if (!port) {
          throw new SessionCoreError(
            "settings are not available; the thinking level was not persisted",
            "unsupported",
          );
        }
        current.setThinkingLevel?.(level, { persist: false });
        await port.writeMany(cwd, scope, { defaultThinkingLevel: level });
      } else {
        current.setThinkingLevel?.(level, { persist });
      }
      emitState();
      return snapshot();
    },

    "tools.list": () => {
      const current = ensure();
      const tools = (current as { getAllTools?: () => readonly unknown[] }).getAllTools?.() ?? [];
      return { tools, active: snapshot().activeTools };
    },

    "tools.setActive": (params) => {
      const current = ensure();
      const names = asRecord(params).names;
      if (!Array.isArray(names) || names.some((name) => typeof name !== "string")) {
        throw new SessionCoreError("tools.setActive requires a names array", "bad_request");
      }
      current.setActiveToolsByName?.(names as string[]);
      emitState();
      return snapshot();
    },

    compact: async (params) => {
      const current = ensure();
      requireNoAttachmentContextMutation();
      const instructions = asRecord(params).instructions;
      const result = await current.compact?.(
        typeof instructions === "string" ? instructions : undefined,
      );
      emitState();
      return { result: result ?? null, state: snapshot() };
    },
  };

  // These handlers replace the runtime/session or rebuild its extension runner.
  // The wrapper is applied here rather than in every handler body so a future
  // lifecycle method is covered by adding one id to this list.
  const SESSION_TRANSITION_METHODS = [
    "session.create",
    "session.open",
    "session.resume",
    "session.new",
    "session.switch",
    "session.clone",
    "session.fork",
    "session.reload",
    "session.importJsonl",
    "session.navigateTree",
  ] as const;
  for (const method of SESSION_TRANSITION_METHODS) {
    const handler = handlers[method];
    if (!handler) continue;
    handlers[method] = (params, context) => {
      if (attachmentDispatch.blocksContextMutation()) {
        return Promise.reject(
          new SessionCoreError("an attachment turn is active; wait for it to settle", "busy"),
        );
      }
      return serializeSessionTransition(() =>
        Promise.resolve().then(() => handler(params, context)),
      );
    };
  }

  return {
    handlers: () => handlers,
    snapshot,
    session: () => session,
    identity: () => ({ sessionId: session?.sessionId ?? null, epoch: sessionEpoch }),
    attachmentDeliverySupport: () =>
      attachmentTransfer &&
      imagePreparation &&
      deps.dispatchAttachmentPrompt &&
      deps.listAttachmentSubmissions
        ? ATTACHMENT_DELIVERY_VERSION
        : null,
    lastOpenTimings: () => lastOpen,
    cwd: () => cwd,
    dispose: async () => {
      for (const id of transferContextRevisions.keys()) attachmentTransfer?.cancel(id);
      for (const reader of transferReaders.values()) reader.close();
      transferContextRevisions.clear();
      transferReaders.clear();
      plansByTransfer.clear();
      attachmentDispatch.settle();
      attachmentTransfer?.dispose();
      imagePreparation?.dispose();
      promptOrigins.reset();
      queueOrigins.reset();
      try {
        contributionBridge?.dispose();
      } catch {
        /* teardown is best-effort */
      }
      contributionBridge = null;
      relatedBridge?.dispose();
      relatedBridge = null;
      try {
        composerTransform?.dispose();
      } catch {
        /* teardown is best-effort */
      }
      composerTransform = null;
      try {
        contributionHost.reset();
      } catch {
        /* a gone renderer must not break dispose */
      }
      unsubscribe?.();
      unsubscribe = null;
      unsubscribeErrors?.();
      unsubscribeErrors = null;
      unsubscribeModelChanges?.();
      unsubscribeModelChanges = null;
      await runtime?.dispose?.();
      runtime = null;
      session = null;
    },
  };
}

/**
 * Resolves a `provider/id` (or bare `id`) default against the session's own model
 * catalog and applies it without persisting (plan step 10). Returns false when
 * the catalog does not offer it — a project default must never invent a model.
 */
async function applyModel(session: HostSession, wanted: string): Promise<boolean> {
  if (!session.setModel) return false;
  const catalog = session.modelRuntime?.getAvailableSnapshot?.() ?? session.scopedModels ?? [];
  const keyOf = (entry: unknown): { id: string | null; key: string | null } => {
    const record = asRecord(entry);
    const inner =
      record.model && typeof record.model === "object" ? asRecord(record.model) : record;
    const id = typeof inner.id === "string" ? inner.id : null;
    const provider = typeof inner.provider === "string" ? inner.provider : null;
    if (!id) return { id: null, key: null };
    return { id, key: `${provider ?? ""}/${id}` };
  };
  // Exact `provider/id` first, so a bare id can never steal another provider's model.
  const exact = catalog.find((entry) => keyOf(entry).key === wanted);
  if (exact) {
    await session.setModel(exact, { persist: false });
    return true;
  }
  // Bare ids only resolve when unambiguous in this catalog.
  const bare = catalog.filter((entry) => keyOf(entry).id === wanted);
  if (bare.length !== 1 || !bare[0]) return false;
  await session.setModel(bare[0], { persist: false });
  return true;
}

/** A handler that is deliberately not wired yet, with the step that owns it. */
function notImplemented(method: string, note: string): never {
  throw new SessionCoreError(`${method} is not implemented yet: ${note}`, "not_implemented");
}

/**
 * Per-provider credential state for the model picker's auth badges (plan step 8).
 * Reported from Pi's own runtime, so "Sign in" reflects what Pi knows instead of
 * the app guessing from an environment variable's presence.
 */
function providerAuthStatus(
  session: HostSession,
  models: readonly unknown[],
): Record<string, unknown> {
  const runtime = session.modelRuntime;
  if (!runtime?.getProviderAuthStatus) return {};
  const statuses: Record<string, unknown> = {};
  for (const model of models) {
    const provider = asRecord(model).provider;
    if (typeof provider !== "string" || provider.length === 0) continue;
    if (provider in statuses) continue;
    statuses[provider] = runtime.getProviderAuthStatus(provider) ?? null;
  }
  return statuses;
}

/**
 * Both settings scopes, never a merged object: Pi keeps global and project
 * settings apart with nested-merge semantics, and the settings UI (step 12)
 * needs to show and edit each scope.
 */
function readSettingsScopes(manager: SettingsLike | null): {
  global: Record<string, unknown>;
  project: Record<string, unknown>;
} {
  return {
    global: asRecord(manager?.getGlobalSettings?.() ?? {}),
    project: asRecord(manager?.getProjectSettings?.() ?? {}),
  };
}

/** Pi's `SessionStats` object, forwarded verbatim (its fields belong to Pi). */
type SessionStatsSummary = object;

/** The full SDK stats object, or null when the session cannot report it. */
function readStats(session: HostSession): SessionStatsSummary | null {
  const stats = (session as { getSessionStats?: () => SessionStatsSummary }).getSessionStats;
  if (typeof stats !== "function") return null;
  try {
    return stats.call(session) ?? null;
  } catch {
    return null;
  }
}

/**
 * Slash commands exactly as Pi's RPC `get_commands` builds them: extension
 * commands, then prompt templates, then skills (prefixed `skill:`).
 */
function collectCommands(session: HostSession): unknown[] {
  const commands: unknown[] = [];
  for (const command of session.extensionRunner?.getRegisteredCommands?.() ?? []) {
    const record = asRecord(command);
    commands.push({
      name: record.invocationName ?? record.name,
      description: record.description,
      source: "extension",
      sourceInfo: record.sourceInfo,
    });
  }
  for (const template of session.promptTemplates ?? []) {
    const record = asRecord(template);
    commands.push({
      name: record.name,
      description: record.description,
      argumentHint: record.argumentHint,
      source: "prompt",
      sourceInfo: record.sourceInfo,
    });
  }
  for (const skill of session.resourceLoader?.getSkills?.().skills ?? []) {
    const record = asRecord(skill);
    commands.push({
      name: `skill:${String(record.name ?? "")}`,
      description: record.description,
      source: "skill",
      sourceInfo: record.sourceInfo,
    });
  }
  return commands;
}

/** Text of a message content field (string or text blocks). */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => (asRecord(block).type === "text" ? String(asRecord(block).text ?? "") : ""))
    .join("")
    .trim();
}

/**
 * User messages available for forking (Pi's `get_fork_messages`): the entries of
 * the active branch that are user messages, with the ids the fork call needs.
 */
function collectForkMessages(
  manager: SessionManagerHandle | null,
): Array<{ entryId: string; text: string }> {
  const entries = manager?.getBranch?.() ?? manager?.getEntries?.() ?? [];
  const messages: Array<{ entryId: string; text: string }> = [];
  for (const entry of entries) {
    const record = asRecord(entry);
    const message = asRecord(record.message);
    if (record.type !== "message" || message.role !== "user") continue;
    const text = textOf(message.content);
    if (typeof record.id === "string" && text.length > 0) {
      messages.push({ entryId: record.id, text });
    }
  }
  return messages;
}

/** Fallback for `session.lastAssistantText` when the session does not provide it. */
function lastAssistantTextOf(session: HostSession): string {
  const messages = session.messages ?? [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = asRecord(messages[index]);
    if (message.role !== "assistant") continue;
    const text = textOf(message.content);
    if (text.length > 0) return text;
  }
  return "";
}

function openManager(
  deps: SessionCoreDeps,
  sessionFile: string,
  cwd: string,
): SessionManagerHandle {
  if (!deps.openSessionManager) {
    throw new SessionCoreError("resuming sessions is not configured", "unsupported");
  }
  return deps.openSessionManager(sessionFile, cwd, deps.sessionDir);
}
