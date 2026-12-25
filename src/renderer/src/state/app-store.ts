import { create } from "zustand";
import { hasAttachmentDraft, notifyAttachmentTabClosed } from "../attachments/lifecycle";
import { toast } from "sonner";
import type { AppInfo, WebTabOpenInput } from "../../../shared/ipc";
import type { BlobRef, HostMethod } from "../../../shared/host-protocol";
import {
  validateAttachmentTranscriptCard,
  type AttachmentPromptResult,
  type AttachmentTranscriptCard,
} from "../../../shared/attachments";
import { DEFAULT_PREFS, type PackageCheckPrefs, type UiPrefs } from "../../../shared/prefs";
import { mergeTerminalPrefs, type TerminalPrefs } from "../../../shared/terminal-prefs";
import { mergeEditorPrefs, type EditorPrefs } from "../../../shared/editor-prefs";
import { contributionInputLocked } from "../../../shared/extension-contributions-view";
import {
  WORKFLOW_OWNER_ID,
  WORKFLOW_PUBLIC_COMMAND,
  isWorkflowComposerControl,
  resolveWorkflowRefinementSource,
  type WorkflowRefinementProvenance,
} from "../../../shared/workflow-bundle";
import {
  sanitizeRelatedArchive,
  type ArchivedRelatedSession,
} from "../../../shared/related-session-archive";
import {
  findProject,
  projectNameOf,
  type CloneProjectInput,
  type CreateProjectInput,
  type ProjectAction,
  type ProjectConfigPatch,
  type ProjectInspection,
  type ProjectRecord,
  type ProjectTrustStatus,
  type TrustAnswer,
} from "../../../shared/projects";
import {
  PROVIDER_LOGIN_EVENT,
  isProviderLoginPrompt,
  type ProviderAuthPrompt,
  type ProviderLoginEvent,
  type ProviderSummary,
} from "../../../shared/providers";
import {
  normalizeScopePatterns,
  scopeKeys,
  scopeStarKeys,
  type ScopeDiagnosticInfo,
} from "../../../shared/model-scope";
import { mostRecentSessionTabForFolder, sameFolder } from "../../../shared/rail-scope";
import { extensionOwnsWork } from "./extension-working";
import {
  assignGridPane,
  gridSurface,
  nextVisiblePaneTab,
  normalizeGridPanes,
  sanitizeGridPrefs,
  visibleGridTabIds,
  visiblePaneIds,
  type GridLayout,
  type GridPrefs,
} from "../../../shared/session-grid";
import type { WorkspaceEntryKind } from "../../../shared/workspace";
import { workspaceMention } from "../../../shared/workspace-drag";
import { isExcludedShellCommand, isShellCommand } from "../../../shared/shell-command";
import { MAX_BLOB_BYTES, MAX_RETAINED_BLOBS, maxRetainedTranscripts } from "./retention";
import { isTabDragActive } from "./tab-drag-session";
import type { CustomProviderInput, CustomProviderSummary } from "../../../shared/custom-providers";
import {
  appNotificationFromExtension,
  isNotificationSuppressed,
  muteRuleFor,
  normalizeNotificationText,
  offerNotifications,
  removeMuteRule,
  removeMutesForNotification,
  shouldCollapseNotification,
  withMuteRule,
  type AppNotification,
  type NotificationClass,
  type NotificationMuteScope,
} from "../../../shared/notifications";
import {
  findSettingsField,
  getSettingsValue,
  mergeSettingsScopes,
  settingsDefaultsDocument,
  type SettingsValue,
} from "../../../shared/settings-schema";
import {
  sanitizeCheckpointState,
  type CheckpointAction,
  type CheckpointActionResult,
  type CheckpointPreviewState,
  type CheckpointState,
} from "../../../shared/checkpoints";
import type {
  SettingsErrorInfo,
  SettingsFileStatus,
  SettingsScope,
  SettingsScopes,
  SettingsSnapshot,
} from "../../../shared/settings";
import {
  CONTROL_TAB_ID,
  SESSION_ASLEEP_MESSAGE,
  hostBackedTabs,
  isHostBackedTab,
  type CreateTabInput,
  type RetargetEditorTabsInput,
  type SessionEventEnvelope,
  type SessionEventEntry,
  type SessionStateEnvelope,
  type SessionTabsEnvelope,
  type TabKind,
  type TabRecord,
  isTabClosedCancellation,
} from "../../../shared/session-ipc";
import {
  EMPTY_TUI_SURFACE,
  TUI_STATE_EVENT,
  sanitizeTuiSurfaceSnapshot,
  tuiSurfaceNeedsAttention,
  type TuiSurfaceSnapshot,
} from "../../../shared/tui-surface";
import {
  firstLoopbackUrl,
  sanitizeWebUrl,
  type WebCommand,
  type WebNavigationAction,
  type WebNavigationRequest,
  type WebTabBounds,
  type WebTabState,
} from "../../../shared/web-tabs";
import {
  DEFAULT_ZOOM,
  clampZoomFactor,
  zoomIn as nextZoomLevel,
  zoomOut as previousZoomLevel,
} from "../../../shared/zoom";
import {
  sanitizeMarkdownTransformResult,
  sanitizeRenderedFrame,
  type MarkdownTransformRequest,
  type MarkdownTransformResult,
  type RenderRequest,
  type RenderedFrame,
} from "../../../shared/extension-render";
import {
  EMPTY_EXTENSION_UI,
  EXTENSION_UI_NOTIFY_EVENT,
  EXTENSION_UI_CANCEL_EVENT,
  EXTENSION_UI_REQUEST_EVENT,
  EXTENSION_UI_STATE_EVENT,
  EXTENSION_UI_THEME_EVENT,
  SESSION_SHUTDOWN_REQUEST_EVENT,
  parseExtensionDialogCancel,
  parseExtensionDialogRequest,
  parseExtensionNotification,
  sanitizeCompletionSuggestions,
  sanitizeExtensionUiSnapshot,
  type ExtensionCompletionApplyRequest,
  type ExtensionCompletionRequest,
  type ExtensionCompletionResult,
  type ExtensionCompletionSuggestions,
  type ExtensionDialogRequest,
  type ExtensionUiSnapshot,
} from "../../../shared/extension-ui";
import {
  EMPTY_CONTRIBUTION_SNAPSHOT,
  sanitizeContributionSnapshot,
  type ContributionSnapshot,
} from "../../../shared/extension-contributions-view";
import {
  normalizeSessionListQuery,
  parseSessionListPage,
  type SessionListPage,
  type SessionListQuery,
  type SessionScope,
  type SessionSort,
  type SessionSummary,
} from "../../../shared/session-browser";
import { findTabBySessionFile } from "../../../shared/session-file";
import {
  EMPTY_RESOURCES,
  applyResourceOverride,
  diffResources,
  isResourceChangeEmpty,
  sanitizeResourcesSnapshot,
  settingsScopeForResource,
  type ResourceChangeSummary,
  type ResourceSummary,
  type ResourcesSnapshot,
} from "../../../shared/resources";
import type { RecommendedPackage } from "../../../shared/recommended-packages";
import { notifyToast } from "../notifications/notify-toast";
import {
  emptyIntegrationsState,
  officeBridgePackageSource,
  sanitizeIntegrationsState,
  type IntegrationsState,
  type OfficeIntegrationRecordPatch,
} from "../../../shared/integrations";
import {
  BUILTIN_THEME_SWATCHES,
  EMPTY_THEMES,
  THEME_CHROME_VARIABLES,
  THEME_COLOR_KEYS,
  activeThemeSwatches,
  normalizeThemeColor,
  sanitizeThemesSnapshot,
  themeCssVariables,
  type ThemeColorKey,
  type ThemesSnapshot,
} from "../../../shared/themes";
import { systemThemeName } from "../themes/system-theme";
import {
  officeBridgeOwnerTab,
  officeDocumentScope,
  officeDocumentTag,
  type OfficeDocumentPane,
  type OfficeDocumentsView,
} from "../../../shared/office-documents";
import type { OfficeBridgeControlResult } from "../../../shared/office-bridge";
import { sanitizeKeybindingsSnapshot, type KeybindingsSnapshot } from "../../../shared/keybindings";
import {
  EMPTY_SHORTCUTS,
  sanitizeShortcutsSnapshot,
  type ShortcutsSnapshot,
} from "../../../shared/shortcuts";
import {
  PACKAGES_CHANGED_EVENT,
  PACKAGE_PROGRESS_EVENT,
  normalizePackageSource,
  packageUpdateIdentity,
  packageUpdateSignature,
  pinnedPackageSource,
  sanitizePackageProgress,
  sanitizePackagesSnapshot,
  sanitizePackageUpdatesSnapshot,
  unpinnedPackageSource,
  type PackageProgressEvent,
  type PackageScope,
  type PackageSummary,
  type PackageUpdateSummary,
} from "../../../shared/packages";
import {
  applyAttachmentTranscriptCard,
  applyPromptOrigins,
  createTranscriptState,
  hydrateMessages,
  reduceSessionEvents,
  textOfPartial,
  transcriptTextOf,
  type TranscriptState,
} from "../session/session-events";
import { forgetTranscriptView } from "../session/transcript-view-memory";
import { forgetEditorView } from "../editor/view-memory";
import { rememberPromptOrigin } from "../../../shared/prompt-origin";
import { appCommandNames, resolveCommandInput } from "../completion/dispatch";
import { parseCommandInput } from "../completion/command-source";
import type { HostCommandEntry } from "../completion/command-source";
import type { FileListSnapshot } from "../completion/file-source";
import { appArgumentItems } from "../completion/app-arguments";
import { collapsePastes, expandPasteMarkers, pasteMarkerText } from "../session/paste-markers";
import {
  MAX_PROMPT_HISTORY,
  mergePromptHistory,
  promptHistoryFromTranscript,
  stepPromptHistory,
  type PromptHistoryBrowse,
  type PromptHistoryStep,
} from "../session/prompt-history";
import type { CompletionItem, CompletionSource } from "../completion/types";
import {
  isUnsupportedCommandComplete,
  parseCommandCompleteResult,
  parseCommandRunResult,
  type CommandArgumentItem,
} from "../../../shared/commands";
import {
  findExactModelEntry,
  sanitizeThinkingByModel,
  thinkingLevelsOf,
  toCatalog,
  type ModelCatalogEntry,
} from "../session/model-catalog";
import { composerHasFocus, shouldFocusDialog } from "../session/dialog-focus";
import {
  addDraftAttachments,
  clearDraftAttachments,
  createComposerDraft,
  createDraftSnapshot,
  draftMatchesSnapshot,
  removeDraftAttachment,
  withDraftAttachments,
  withDraftSelection,
  withDraftText,
  withPasteExpansionChanged,
  type ComposerDraftSnapshot,
  type ComposerDraftState,
  type ComposerSelection,
} from "../session/composer-draft";
import {
  commitDraftForOwner,
  updateCommitDraftIfCurrent,
  withCommitDraftSelection as withCommitDraftSelectionMap,
  withCommitDraftText as withCommitDraftTextMap,
  type CommitDraftOwner,
} from "./commit-draft";
import { gitWriteBlockReason, gitWritesBlocked } from "../rail/changes-view";
import {
  applyDraftCandidate as evaluateDraftCandidate,
  captureDraftOperation,
  recordDraftApplyReceipt,
  restoreDraftAfterOperation,
  type ComposerCaretRequest,
  type DraftApplyBase,
  type DraftApplyOutcome,
  type DraftCandidateText,
  type DraftRestoreOutcome,
} from "../session/composer-draft-operation";
import type { ComposerAppliedReceipt } from "../../../shared/composer-operation";
import {
  COMPOSER_OPERATION_HOST_EVENTS,
  EMPTY_COMPOSER_TAB_OPERATION_STATE,
  composerOperationEventFromHost,
  composerOperationReconcilable,
  deriveComposerOperation,
  projectComposerControls,
  reduceComposerOperation,
  type ComposerControlDescriptor,
  type ComposerOperationConflictKind,
  type ComposerOperationDerived,
  type ComposerOperationRecord,
  type ComposerTabOperationState,
} from "../../../shared/composer-operation";
import {
  COMPOSER_TRANSFORM_CONTRACT,
  COMPOSER_TRANSFORM_EVENTS,
  parseComposerTransformCurrentStatus,
  parseComposerTransformSessionBlock,
  type ComposerTransformBinding,
} from "../../../shared/composer-transform";
import {
  buildComposerTransformStart,
  composerTransformRequestId,
  planComposerSend,
  type ComposerSendDisposition,
  type ComposerSendRoute,
} from "../session/composer-send";
import {
  matchComposerTransformCommand,
  planComposerCommandTransform,
  type ComposerCommandTransformRoute,
} from "../session/composer-command-route";
import type { ImageAttachment } from "../session/image-attachment";
import {
  defaultModelProblem as defaultModelProblemOf,
  type DefaultModelProblem,
} from "../../../shared/model-default";
import { orderThinkingLevels } from "../../../shared/thinking";
import { classifyFailure, isOfflineError } from "../../../shared/diagnostics";
import type { DiagnosticsSnapshot } from "../../../shared/diagnostics";
import {
  describeUpdate,
  sanitizeUpdateState,
  type UpdatePrefs,
  type UpdateState,
} from "../../../shared/updates";
import {
  clampRailSplit,
  clampRailWidth,
  sanitizeRailMenuOrder,
  type RailCollapsedGroup,
  type RailMenuId,
  type RailSplitPrefs,
} from "../../../shared/rail";
import {
  isNetworkGitAction,
  sanitizeGitSnapshot,
  syncVerbLabel,
  type GitAction,
  type GitActionResult,
  type GitCommitContext,
  type GitCommitEntry,
  type GitDiff,
  type GitDiffRequest,
  type GitLogTracking,
  type GitSnapshot,
} from "../../../shared/git";
import {
  MAX_MODEL_ID_LENGTH,
  type ModelChoice,
  type TextGenerationModelCatalog,
} from "../../../shared/text-generation";
import { buildCommitMessagePrompt, cleanCommitMessage } from "../../../shared/commit-message";
import type { CommitMessageModelRef } from "../../../shared/commit-prefs";
import {
  firstOnboardingStep,
  nextOnboardingStep,
  previousOnboardingStep,
  type OnboardingStep,
} from "../../../shared/onboarding";
import type { ProfileMode } from "../../../shared/profile";
import { domKeyToTerminalData, type TerminalKeyInput } from "../../../shared/terminal-keys";
import { readBlobText, wrapBridgeWithBlobResolution } from "./host-response";

/**
 * The renderer's view state (plan step 1).
 *
 * Two rules keep this predictable:
 *  - the store never talks to a Pi host (that is the session service, step 3);
 *  - preferences and the project list are persisted through main (`prefs.*` and
 *    `projects.*`), so the main process stays the single writer of
 *    `app-state.json`.
 *
 * Session tabs live in the session service (step 3); the project list is real as
 * of step 10.
 */

export type AppView =
  | "welcome"
  | "session"
  | "settings"
  | "extensions"
  | "connections"
  | "skills"
  | "diagnostics"
  | "updates";

/** How a message sent while the agent is streaming is delivered (plan step 6). */
export type SendMode = "steer" | "followUp";

/** One image attachment ready for `prompt`'s `images` parameter. */
export interface PromptImage {
  type: "image";
  data: string;
  mimeType: string;
}

/**
 * A draft apply result from the store (plan step 19): the pure outcome, plus the
 * one refusal only the store knows — the tab is no longer open. A closed tab
 * yields no draft because its record was already pruned.
 */
export type DraftApplyStoreResult =
  | DraftApplyOutcome
  | { status: "refused"; reason: "closed-tab"; draft: null }
  /**
   * The operation is no longer authorized to write the draft (cancelled,
   * expired, revoked, applied, retargeted or blocked by managed files). The
   * result stays available to view and copy.
   */
  | { status: "refused"; reason: "not-authorized"; draft: null };

/**
 * The composer's draft/persist debounce. Writing app state on every keystroke
 * would hammer the disk; the draft is safe in memory immediately and lands in
 * `app-state.json` shortly after the user stops typing.
 */
let draftPersistTimer: ReturnType<typeof setTimeout> | null = null;
export const DRAFT_PERSIST_DELAY_MS = 500;

/**
 * The last editor command applied per tab, fenced by the host/UI binding that
 * minted its sequence (plan step 17). A host mints a new binding on every
 * rebind and restarts `seq` at 1, so comparing raw numbers across bindings
 * would drop a fresh host's low sequence after an old host's high one.
 */
const appliedEditorCommand = new Map<string, { binding: string | null; seq: number }>();

/**
 * Bindings this tab has already moved past (rebind, `/reload`, session
 * replacement, restart, close). A late frame from one of them must not replay
 * its old text over the replacement session's composer. Bounded per tab: the
 * set only needs to cover events still in flight.
 */
const retiredEditorBindings = new Map<string, Set<string>>();
const MAX_RETIRED_EDITOR_BINDINGS = 8;

/** Forgets a tab's editor fencing on close; retired ids do not outlive it. */
function dropEditorFencing(tabId: string): void {
  appliedEditorCommand.delete(tabId);
  retiredEditorBindings.delete(tabId);
}

/** Remembers a superseded binding so an out-of-order frame cannot revive it. */
function retireEditorBinding(tabId: string, binding: string | null): void {
  if (!binding) return;
  const retired = retiredEditorBindings.get(tabId) ?? new Set<string>();
  retired.add(binding);
  while (retired.size > MAX_RETIRED_EDITOR_BINDINGS) {
    const oldest = retired.values().next();
    if (oldest.done) break;
    retired.delete(oldest.value);
  }
  retiredEditorBindings.set(tabId, retired);
}

/**
 * Applies one host-issued composer edit exactly once per binding, or reports
 * that it was stale. `binding === null` is an older host: the sequence compare
 * still holds, and the caller resets it on every lifecycle event.
 */
function nextEditorDraft(
  tabId: string,
  command: { seq: number; text: string; binding?: string },
): string | null {
  const binding = command.binding ?? null;
  if (binding !== null && retiredEditorBindings.get(tabId)?.has(binding)) return null;
  const applied = appliedEditorCommand.get(tabId);
  if (applied) {
    if (applied.binding !== null && binding !== null && applied.binding !== binding) {
      // A new host/binding: adopt it and fence the old one permanently.
      retireEditorBinding(tabId, applied.binding);
    } else if (command.seq <= applied.seq) {
      // Same binding and an already-seen sequence: a repeated state frame must
      // never clobber what the user typed after it.
      return null;
    }
  }
  appliedEditorCommand.set(tabId, { binding, seq: command.seq });
  return command.text;
}

/** Tells the host that one command is spent, so it is never replayed. */
function acknowledgeEditorCommand(tabId: string, command: { seq: number; binding?: string }): void {
  const request = bridge()?.sessions?.request({
    tabId,
    method: "oi.editorConsumed",
    params: { seq: command.seq, ...(command.binding ? { binding: command.binding } : {}) },
  });
  // An older host rejects the method; a consumed command is not worth a retry.
  if (request) void request.then(undefined, () => undefined);
}

/** Per-tab debounce for the `oi.editorText` mirror, so typing is not one frame per key. */
const editorTextTimers = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Extension dialog timeouts. The extension's `opts.timeout` must fire even when
 * its tab is in the background (the inline dock unmounts then), so the store
 * owns the timer instead of the component's countdown.
 */
const extensionDialogTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearExtensionDialogTimer(id: string): void {
  const timer = extensionDialogTimers.get(id);
  if (timer !== undefined) clearTimeout(timer);
  extensionDialogTimers.delete(id);
}

/**
 * Structural equality for tab records.
 *
 * `applyTabs` receives a deep copy of the whole table on every publish; reusing
 * a record whose fields are unchanged is what keeps an open editor from
 * re-reading its file when a background session produces a message. Compare the
 * union of own keys so a new `TabRecord` field is always considered.
 */
function sameTabRecord(left: TabRecord, right: TabRecord): boolean {
  // SAFETY: a TabRecord is a plain data record; reading it through an index
  // signature only widens access, it cannot fabricate a field.
  const leftRecord = left as unknown as Record<string, unknown>;
  // SAFETY: same widening for the comparison side; no field is created here.
  const rightRecord = right as unknown as Record<string, unknown>;
  const keys = new Set([...Object.keys(leftRecord), ...Object.keys(rightRecord)]);
  for (const key of keys) {
    if (!Object.is(leftRecord[key], rightRecord[key])) return false;
  }
  return true;
}

/** Drop every queued dialog whose tab is no longer open. */
function purgeClosedTabDialogs(openTabs: ReadonlySet<string>): void {
  for (const dialog of useAppStore.getState().extensionDialogs) {
    if (!openTabs.has(dialog.tabId)) clearExtensionDialogTimer(dialog.id);
  }
  useAppStore.setState((state) => ({
    extensionDialogs: state.extensionDialogs.filter((dialog) => openTabs.has(dialog.tabId)),
    // A closed tab's repeat window is meaningless; a future tab id must not
    // inherit it. Keys start with `<tabId>\u0000`.
    notificationCooldowns: Object.fromEntries(
      Object.entries(state.notificationCooldowns).filter(([key]) =>
        openTabs.has(key.slice(0, key.indexOf("\u0000"))),
      ),
    ),
  }));
}

/** Every tab id the store still holds a per-tab record for but no longer lists. */
function orphanTabIds(open: ReadonlySet<string>): string[] {
  const state = useAppStore.getState();
  const ids = new Set<string>();
  for (const key of TAB_SCOPED_RECORDS) {
    for (const id of Object.keys(state[key])) {
      if (!open.has(id)) ids.add(id);
    }
  }
  for (const dialog of state.extensionDialogs) {
    if (!open.has(dialog.tabId)) ids.add(dialog.tabId);
  }
  return [...ids];
}

interface PendingAttachmentCard {
  readonly tabId: string;
  readonly card: AttachmentTranscriptCard;
  readonly sessionEpoch: number;
}

/** Cards accepted before their live message was folded; oldest entry first. */
const pendingAttachmentCards = new Map<string, PendingAttachmentCard>();
const MAX_PENDING_ATTACHMENT_CARDS = 32;

function pendingAttachmentCardKey(tabId: string, turnId: string): string {
  return `${tabId}:${turnId}`;
}

/** Remembers one card, re-inserting it so the cap evicts the oldest entry. */
export function rememberPendingAttachmentCard(entry: PendingAttachmentCard): void {
  const key = pendingAttachmentCardKey(entry.tabId, entry.card.turnId);
  pendingAttachmentCards.delete(key);
  pendingAttachmentCards.set(key, entry);
  while (pendingAttachmentCards.size > MAX_PENDING_ATTACHMENT_CARDS) {
    const oldest = pendingAttachmentCards.keys().next().value;
    if (oldest === undefined) break;
    pendingAttachmentCards.delete(oldest);
  }
}

/** Applies every remembered card whose message is now in the transcript. */
export function flushPendingAttachmentCards(
  tabId: string,
  transcript: TranscriptState,
): TranscriptState {
  let next = transcript;
  for (const [key, entry] of pendingAttachmentCards) {
    if (entry.tabId !== tabId) continue;
    const applied = applyAttachmentTranscriptCard(next, entry.card);
    if (applied === next) continue;
    next = applied;
    pendingAttachmentCards.delete(key);
  }
  return next;
}

/**
 * Drops a tab's cards. With `sessionEpoch`, entries remembered for that epoch
 * survive and the ones a replaced session can no longer match are dropped.
 */
export function clearPendingAttachmentCards(tabId: string, sessionEpoch?: number): void {
  for (const [key, entry] of pendingAttachmentCards) {
    if (entry.tabId !== tabId) continue;
    if (sessionEpoch !== undefined && entry.sessionEpoch === sessionEpoch) continue;
    pendingAttachmentCards.delete(key);
  }
}

/** Read-only size for diagnostics and tests. */
export function pendingAttachmentCardCount(): number {
  return pendingAttachmentCards.size;
}

/**
 * Drops a closed tab's live operation, applied receipts and in-memory draft
 * record (plan step 23). The persisted draft text in `prefs.drafts` survives,
 * but the owner is gone, so attachments and pending decisions must not be
 * inherited by a tab that reuses the id later.
 */
function dropClosedTabComposerState(tabId: string): void {
  // Held frames belong to the closed tab's request and must not survive it.
  discardComposerEarlyFrames(tabId);
  useAppStore.setState((state) => {
    if (
      !state.composerOperations[tabId] &&
      !state.composerDrafts[tabId] &&
      !state.commitDrafts[tabId] &&
      !state.commitGeneration[tabId]
    ) {
      return state;
    }
    const composerOperations = { ...state.composerOperations };
    const composerApplyReceipts = { ...state.composerApplyReceipts };
    const composerDrafts = { ...state.composerDrafts };
    // Every destination of a retired tab dies with it; the project fallback is
    // a different owner and is deliberately left alone.
    const commitDrafts = { ...state.commitDrafts };
    // A closed tab's generation is dead too: its settlement fails the lifetime
    // fence, and the record must not be inherited by a reused id.
    const commitGeneration = { ...state.commitGeneration };
    delete composerOperations[tabId];
    delete composerApplyReceipts[tabId];
    delete composerDrafts[tabId];
    delete commitDrafts[tabId];
    delete commitGeneration[tabId];
    return {
      composerOperations,
      composerApplyReceipts,
      composerDrafts,
      commitDrafts,
      commitGeneration,
    };
  });
}

/** Every per-tab record that is keyed by a tab id and must die with the tab. */
const TAB_SCOPED_RECORDS = [
  "transcripts",
  "transcriptResetVersions",
  "sessionStates",
  "sessionEpochs",
  "extensionUi",
  "contributions",
  "contributionActions",
  "shortcutStates",
  "tuiSurfaces",
  "toolsExpanded",
  "staleHosts",
  "thinkingLevels",
  "completionCommands",
  "completionFiles",
  "modelCatalog",
  "providerAuth",
  "modelScope",
  "modelScopePatterns",
  "modelScopeTarget",
  "modelScopeBusy",
  "draftHistory",
  "historySeed",
  "historyBrowse",
  "pasteBodies",
  "composerDrafts",
  "commitDrafts",
  "commitGeneration",
  "composerApplyReceipts",
  "composerCaretRequests",
  "composerOperations",
] as const;

/** Drops every per-tab cache entry for a tab that is no longer open. */
function pruneClosedTabRecords(
  state: AppStateShape,
  ids: ReadonlySet<string>,
): Partial<AppStateShape> | null {
  const patch: Record<string, unknown> = {};
  let changed = false;
  for (const key of TAB_SCOPED_RECORDS) {
    // SAFETY: every entry in TAB_SCOPED_RECORDS is a `Record<tabId, …>`; the
    // list is the single place that declares which state keys have that shape.
    const current = state[key] as unknown as Record<string, unknown>;
    const next = Object.fromEntries(Object.entries(current).filter(([tabId]) => ids.has(tabId)));
    if (Object.keys(next).length !== Object.keys(current).length) {
      patch[key] = next;
      changed = true;
    }
  }
  const blobs = Object.fromEntries(
    Object.entries(state.blobs).filter(
      ([, blob]) => blob.tabId === undefined || ids.has(blob.tabId),
    ),
  );
  if (Object.keys(blobs).length !== Object.keys(state.blobs).length) {
    patch.blobs = blobs;
    changed = true;
  }
  return changed ? (patch as Partial<AppStateShape>) : null;
}

/**
 * Keeps the active transcript and a few recent ones. Pinned tabs are evicted
 * only after every unpinned candidate, and a running/starting tab is never
 * touched. An evicted transcript is reset, not deleted, so `hydrated:false`
 * tells the activation path to fetch history again.
 */
function boundTranscripts(
  currentTranscripts: AppStateShape["transcripts"],
  tabs: readonly TabRecord[],
  activeTabId: string | null,
  visibleTabIds: readonly string[] = activeTabId === null ? [] : [activeTabId],
): Partial<AppStateShape> | null {
  // Every mounted pane keeps its transcript (2026-11-03 grid plan); the cap
  // widens with the layout so a visible pane is never the eviction victim.
  const keep = new Set<string>(visibleTabIds);
  if (activeTabId) keep.add(activeTabId);
  const limit = maxRetainedTranscripts(keep.size > 0 ? keep.size : activeTabId === null ? 0 : 1);
  const candidates = tabs
    .filter((tab) => !keep.has(tab.id))
    .filter((tab) => tab.status !== "running" && tab.status !== "starting")
    .filter((tab) => {
      const transcript = currentTranscripts[tab.id];
      return transcript !== undefined && (transcript.hydrated || transcript.items.length > 0);
    })
    .sort((left, right) => {
      const leftPinned = left.pinned === true ? 1 : 0;
      const rightPinned = right.pinned === true ? 1 : 0;
      if (leftPinned !== rightPinned) return leftPinned - rightPinned;
      return left.lastActiveAt - right.lastActiveAt;
    });
  let retained = keep.size + candidates.length;
  if (retained <= limit) return null;

  const transcripts = { ...currentTranscripts };
  let changed = false;
  for (const tab of candidates) {
    if (retained <= limit) break;
    transcripts[tab.id] = createTranscriptState();
    transcriptHydrating.delete(tab.id);
    transcriptHydrateNoted.delete(tab.id);
    sessionEnsuring.delete(tab.id);
    retained -= 1;
    changed = true;
  }
  return changed ? { transcripts } : null;
}

/** Caps the lazy tool-result cache by entry count and approximate size. */
function boundBlobs(blobs: Record<string, BlobState>): Record<string, BlobState> {
  let total = Object.values(blobs).reduce((sum, blob) => sum + (blob.bytes ?? 0), 0);
  if (Object.keys(blobs).length <= MAX_RETAINED_BLOBS && total <= MAX_BLOB_BYTES) {
    return blobs;
  }
  const next = { ...blobs };
  for (const [path, blob] of Object.entries(blobs)) {
    if (Object.keys(next).length <= MAX_RETAINED_BLOBS && total <= MAX_BLOB_BYTES) break;
    // Keep the last entry even when it alone exceeds the byte budget: dropping
    // it would make the card refetch on every render. The entry cap still
    // bounds the number of such outliers.
    if (Object.keys(next).length <= 1) break;
    // Never drop an in-flight read; the next completion will trim again.
    if (blob.status === "loading") continue;
    delete next[path];
    total -= blob.bytes ?? 0;
  }
  return next;
}

/** In-flight ensures, so focus + click + first keystroke share one activation. */
const sessionEnsuring = new Map<string, Promise<boolean>>();
/**
 * Tab ids observed closed this run. A late event batch can arrive after the tab
 * table push; without this set it would recreate the transcript/cache that
 * `applyTabs` just pruned. Bounded so churn cannot grow it. The set is cleared
 * for an id as soon as it appears in a tab table again (ids are unique, but the
 * guard keeps tests and a future re-import honest).
 */
const closedTabIds = new Set<string>();
const closingTabIds = new Set<string>();
const closingTabPromises = new Map<string, Promise<void>>();
let tabLifetimeSeq = 0;
const tabLifetimeTokens = new Map<string, number>();
const MAX_CLOSED_TAB_IDS = 100;
/**
 * The current expanded-editor interaction (in-app dialog or OS editor).
 * `expandedEditorTabId` says which tab owns the visible/pending state; this
 * counter says whether a deferred OS reply still belongs to that interaction.
 * Cancel, Save, a fallback dialog and a newer Ctrl+G advance it, so an older
 * promise can neither settle a newer interaction nor reopen a cancelled one.
 */
let expandedEditorRequestSeq = 0;

function captureTabLifetime(tabId: string): number {
  let token = tabLifetimeTokens.get(tabId);
  if (token === undefined) {
    token = ++tabLifetimeSeq;
    tabLifetimeTokens.set(tabId, token);
  }
  return token;
}

function invalidateTabLifetime(tabId: string): void {
  tabLifetimeTokens.set(tabId, ++tabLifetimeSeq);
}

function tabLifetimeIsCurrent(tabId: string, token: number): boolean {
  return tabLifetimeTokens.get(tabId) === token && tabLifetimeIsLive(tabId);
}

/**
 * A deferred write still belongs to the owner it starts under: the same
 * lifetime token and no close in progress. Tab presence is deliberately not
 * required, so a lazily mounted surface (or a unit-test composer with no tab
 * table) still works; a closed tab loses its token and a reused id gets a new
 * one, so both fail the comparison.
 */
function tabLifetimeStillOwns(tabId: string, token: number): boolean {
  return !closingTabIds.has(tabId) && tabLifetimeTokens.get(tabId) === token;
}

function tabLifetimeIsLive(tabId: string): boolean {
  if (closingTabIds.has(tabId)) return false;
  const present = useAppStore.getState().tabs.some((tab) => tab.id === tabId);
  // A real table re-publication is authoritative even in tests/re-import paths
  // that update the store directly rather than passing through applyTabs.
  if (present) closedTabIds.delete(tabId);
  return present && !closedTabIds.has(tabId);
}
/**
 * In-flight transcript hydrations. A restored tab mounts and then receives its
 * first state frame; without this guard both effects call `messages.get` and
 * `hydrateMessages` appends the same JSONL twice (the duplicate-message bug the
 * 2026-10-31 header removal exposed: there is no Start button to serialize the
 * two reads any more).
 */
const transcriptHydrating = new Map<string, Promise<void>>();
const sessionEnsureIdentities = new Map<string, object>();
/**
 * Tabs whose hydration failure was already reported. The view retries on every
 * status change; without this a broken read would toast on each retry.
 */
const transcriptHydrateNoted = new Set<string>();

/**
 * The newest tab-table revision and selection sequence this window has applied
 * (2026-11-06 tab-switch plan).
 *
 * Main is authoritative about facts (tabs, status, session files); the user's
 * gesture is authoritative about focus. Comparing both counters is what stops a
 * slow `activate` response, a reordered push, or a background wake from moving
 * the window to another project's session.
 */
let appliedTabsRevision = 0;
let localSelectionSeq = 0;
/** `tabId\u0000code\u0000pattern` keys already reported this run (step 11). */
const reportedScopeDiagnostics = new Set<string>();
/** The default-model problem already recorded this run (step 12). */
let reportedDefaultModelProblem: string | null = null;
/** Last successful interaction-driven activation per tab (throttles keystrokes). */
const sessionEnsuredAt = new Map<string, number>();
/** Minimum gap between non-forced ensures; a send/tab switch always forces. */
export const SESSION_ENSURE_THROTTLE_MS = 2_000;
/** Minimum gap between window-focus/visibility reconciliations. */
const SESSION_RESYNC_THROTTLE_MS = 1_000;
let lastSessionResyncAt = 0;
/**
 * In-flight loader reads (2026-11-07 host-singleton plan).
 *
 * Every control-addressed loader was guarded only by a `*Loaded` flag, which is
 * false until the first response lands. React StrictMode mounts an effect twice
 * in dev and two surfaces can ask for the same thing at boot, so both callers
 * passed the check and both issued a host request. Seven of those in one tick
 * were the concurrent `controlHost()` callers that raced the supervisor into
 * spawning a host each. Joining the in-flight run keeps it to one request per
 * resource; a `{ refresh: true }` call joins too (the next call re-reads).
 */
const loaderRuns = new Map<string, Promise<unknown>>();

function singleFlight<T>(key: string, run: () => Promise<T>): Promise<T> {
  const running = loaderRuns.get(key);
  if (running) return running as Promise<T>;
  const started = run();
  loaderRuns.set(key, started);
  const clear = (): void => {
    if (loaderRuns.get(key) === started) loaderRuns.delete(key);
  };
  void started.then(clear, clear);
  return started;
}
/**
 * The last visible-tab set pushed to main, joined.
 *
 * `syncVisibleTabs` runs from an effect on every layout/pane/focus change, and
 * most of those changes do not alter the set; this key is what keeps the push to
 * one call per actual change.
 */
let lastVisibleTabsKey = "";
/**
 * Guards the session browser against out-of-order search responses: typing
 * "alp" then "alpha" must never let the older page win.
 */
let sessionBrowserRequestId = 0;
/**
 * Session files with a `sessions.create` in flight. The browser dismisses the
 * instant a row is picked, but the tab table is only pushed once main has
 * registered it, so a second click can still arrive while the host is opening
 * (resume takes 24-28 s on a large profile). One host per file is enough; a
 * duplicate doubles the multi-hundred-MB RSS of the session host.
 */
const resumingSessionFiles = new Set<string>();
/**
 * Project folders with a `continueMostRecent` lookup in flight. The lookup keeps
 * the browser on screen (8-13 s measured on a large profile), which is exactly
 * when the Continue button can be clicked again; two lookups would then race to
 * resume the same newest row.
 */
const continuingCwds = new Set<string>();
let lastScopeSyncAt = 0;
export const EDITOR_TEXT_DELAY_MS = 250;

export const APP_VIEWS: readonly AppView[] = [
  "welcome",
  "session",
  "settings",
  "extensions",
  "connections",
  "skills",
  "diagnostics",
  "updates",
];

export interface ProjectRef {
  path: string;
  name: string;
}

/** The trust question the project needs answered (plan step 10). */
export interface TrustPrompt {
  cwd: string;
  /** The tab whose `session.create` was refused, when one exists. */
  tabId: string | null;
  status: ProjectTrustStatus;
}

/** One folder's commit-log page (commit-graph plan). */
export interface GitLogPage {
  entries: GitCommitEntry[];
  loading: boolean;
  /** True when the last page filled the window, so "Load more" is useful. */
  hasMore: boolean;
  /**
   * The repo state (`historyKey`) this page was read for. A different live key
   * invalidates the page and starts page one again at the same depth.
   */
  key: string | null;
  /** Request sequence, so a superseded read cannot overwrite a newer one. */
  seq: number;
  /** The server's opaque token for this ref state and log scope. */
  revision: string | null;
  /** The last loaded full sha, checked by the reader's one-row overlap. */
  anchor: string | null;
  /** HEAD and its configured upstream for the loaded page. */
  tracking: GitLogTracking | null;
  /** True when a failed read left the previous rows on screen. */
  stale: boolean;
  /** True when an automatic reset discarded older pages. */
  restarted: boolean;
  /** A read failure, cleared by a successful page-one read. */
  error: string | null;
}

/** The phase of the last network action in one folder. */
export type GitSyncPhase = "running" | "ok" | "error";

/** The rail's view of one network action, per folder. */
export interface GitSyncState {
  /** The exact action, so Retry can replay it (including a fetch's remote). */
  action: GitAction;
  phase: GitSyncPhase;
  /** The engine's success text, or `message + " " + fix` for a failure. */
  message: string;
  /** When the state was written; unique per action, so effects can key on it. */
  at: number;
}

/** Most project folders whose snapshot the store keeps. */
export const MAX_GIT_SNAPSHOTS = 5;

/**
 * One commit-message generation (2026-11-25 plan step 17, per-draft in step 6).
 *
 * `requestId` is the live `text.generate` id, kept so the sparkle can become a
 * Cancel button; `error` is the last failure, cleared when a new run starts.
 *
 * `dispatched` says whether `text.generate` was already posted for that id. The
 * id is reserved before the staged-context read, so a cancel that happens while
 * the read is still in flight must invalidate the run without posting a
 * `text.cancel` for a request the host never saw.
 */
export interface CommitGenerationState {
  phase: "idle" | "running";
  requestId: string | null;
  dispatched: boolean;
  error: string | null;
}

const IDLE_COMMIT_GENERATION: CommitGenerationState = {
  phase: "idle",
  requestId: null,
  dispatched: false,
  error: null,
};

/**
 * A generation attempt's outcome. `canceled` is deliberate: the user's cancel
 * or a superseded run is not a failure and must raise no notification.
 */
export type CommitGenerationResult =
  | { ok: true; message: string; model: ModelChoice }
  | { ok: false; canceled: true }
  | { ok: false; error: string; canceled?: false; blocked?: true };

/**
 * Validates a `text.models` reply into a catalogue, or null when it is not one.
 * The wire is untrusted even though the control host produced it: a stale host
 * can answer without `models` at all, and the picker must then say so instead of
 * rendering `undefined.map`.
 */
function parseCommitModelCatalog(input: unknown): TextGenerationModelCatalog | null {
  const source =
    input && typeof input === "object" && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : null;
  if (!source) return null;
  if (!Array.isArray(source.models)) return null;
  const models: ModelChoice[] = [];
  for (const entry of source.models) {
    if (!entry || typeof entry !== "object") return null;
    const row = entry as Record<string, unknown>;
    const provider = boundedModelPart(row.provider);
    const id = boundedModelPart(row.id);
    const name = boundedModelPart(row.name);
    if (!provider || !id || !name) return null;
    models.push({ provider, id, name });
  }
  const defaultModel = source.defaultModel === null ? null : parseModelChoice(source.defaultModel);
  if (source.defaultModel !== null && !defaultModel) return null;
  if (typeof source.defaultAvailable !== "boolean") return null;
  return { models, defaultModel, defaultAvailable: source.defaultAvailable };
}

/** One `{ provider, id, name }` row, or null when it is not one. */
function parseModelChoice(input: unknown): ModelChoice | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const row = input as Record<string, unknown>;
  const provider = boundedModelPart(row.provider);
  const id = boundedModelPart(row.id);
  const name = boundedModelPart(row.name);
  if (!provider || !id || !name) return null;
  return { provider, id, name };
}

/** A `text.generate` reply: the raw text plus the model that produced it. */
function parseGenerationResult(input: unknown): { text: string; model: ModelChoice } | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const row = input as Record<string, unknown>;
  if (typeof row.text !== "string") return null;
  const model = parseModelChoice(row.model);
  if (!model) return null;
  return { text: row.text, model };
}

/** Trim, then require a bounded non-empty string (the shared wire bound). */
function boundedModelPart(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_MODEL_ID_LENGTH) return null;
  return trimmed;
}

/**
 * The request id for one generation. `crypto.randomUUID` is the normal source;
 * a runtime without it refuses the generation rather than minting a guessable id
 * that a stale `text.cancel` could abort.
 */
function commitRequestId(): string | null {
  const mint = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto?.randomUUID?.bind(
    globalThis.crypto,
  );
  if (typeof mint !== "function") return null;
  try {
    return mint();
  } catch {
    return null;
  }
}
/** One commit-log page (mirrors the main-process default). */
export const GIT_LOG_PAGE_SIZE = 30;
const EMPTY_GIT_LOG_PAGE: GitLogPage = {
  entries: [],
  loading: false,
  hasMore: false,
  key: null,
  seq: 0,
  revision: null,
  anchor: null,
  tracking: null,
  stale: false,
  restarted: false,
  error: null,
};

/**
 * Trims a per-folder map to the same bound as the snapshot map. Insertion order
 * is the recency order here: writing a folder re-inserts its key, so the first
 * key is the one that has not been touched for longest.
 */
function boundByRecent<T>(map: Record<string, T>): Record<string, T> {
  const keys = Object.keys(map);
  if (keys.length <= MAX_GIT_SNAPSHOTS) return map;
  const next = { ...map };
  for (const stale of keys.slice(0, keys.length - MAX_GIT_SNAPSHOTS)) delete next[stale];
  return next;
}

/**
 * Trims one owner's generation map to the snapshot bound, but never evicts a
 * run that is still live: losing that record would strand the sparkle as a
 * spinner with no cancel target. Only settled (idle) entries are candidates.
 */
function boundCommitGenerations(
  map: Record<string, CommitGenerationState>,
): Record<string, CommitGenerationState> {
  const keys = Object.keys(map);
  let excess = keys.length - MAX_GIT_SNAPSHOTS;
  if (excess <= 0) return map;
  const next = { ...map };
  for (const key of keys) {
    if (excess <= 0) break;
    if (next[key]?.phase === "running") continue;
    delete next[key];
    excess -= 1;
  }
  return next;
}

/** One rail line: git's own message plus the fix, when there is one. */
function gitErrorMessage(error: { message: string; fix?: string }): string {
  return error.fix ? `${error.message} ${error.fix}` : error.message;
}

/** Sets (or clears, with null) one folder's rail error, keeping the map bounded. */
function withGitError(
  current: Record<string, string>,
  projectPath: string,
  message: string | null,
): Record<string, string> {
  const next = { ...current };
  if (message === null) delete next[projectPath];
  else next[projectPath] = message;
  return boundByRecent(next);
}

/**
 * Network actions in flight, per folder. A second click while one is running
 * returns the same promise: the engine already serialises, but two clicks would
 * otherwise mean two pushes.
 */
const gitActionInFlight = new Map<string, Promise<GitActionResult>>();

/** Writes one folder's sync state, moving it to the recent end of the map. */
function withGitSync(
  current: Record<string, GitSyncState>,
  projectPath: string,
  state: GitSyncState,
): Record<string, GitSyncState> {
  const next = { ...current };
  delete next[projectPath];
  next[projectPath] = state;
  return boundByRecent(next);
}

export interface BlobState {
  status: "loading" | "ready" | "error";
  /** The raw spilled JSON, present once `ready`. */
  contents?: string;
  error?: string;
  /** The tab that requested it, so a closed tab's cache entries can be pruned. */
  tabId?: string;
  /** UTF-16 length of `contents`, for the cache byte guard. */
  bytes?: number;
}

export interface AppStateShape {
  view: AppView;
  /** The project a new session would use; null until one is opened. */
  project: ProjectRef | null;
  /** Remembered projects, most recent first (plan step 10). */
  projects: ProjectRecord[];
  projectsLoaded: boolean;
  /**
   * Whether a tab table has been applied (a read or a push). Loaders that
   * resolve a control-vs-session target wait for this, so "no active tab yet"
   * is not mistaken for "there is no session" (2026-11-07 plan).
   */
  tabsLoaded: boolean;
  /**
   * Bounded archive of related sessions whose tab is closed (orchestrator step
   * 13). It keeps the parent link; the transcript stays in the session JSONL.
   */
  relatedArchive: ArchivedRelatedSession[];
  /** Host inspection per project path (git branch, `.pi/`, trust, session dir). */
  projectInspections: Record<string, ProjectInspection>;
  projectInspectionErrors: Record<string, string>;
  /** Projects whose settings toggle is being written. */
  projectSettingsBusy: Record<string, boolean>;
  /** The trust prompt currently on screen, if any. */
  trustPrompt: TrustPrompt | null;
  trustBusy: boolean;
  /** Projects trusted for this app run only (`Trust once`). */
  sessionTrust: string[];
  prefs: UiPrefs;
  /** True once preferences have been read from the main process. */
  prefsLoaded: boolean;
  /**
   * The first-run onboarding step on screen (plan step 26), or null when the
   * wizard is closed. Completion lives in `prefs.onboardingCompletedAt`.
   */
  onboardingStep: OnboardingStep | null;
  paletteOpen: boolean;
  info: AppInfo | null;
  /**
   * Persistent explanation for a renderer that is newer than the running main
   * process (2026-10-25 model-scope plan). Restarting the app loads the current
   * main build; a raw `session: unsupported host method …` error is not shown.
   */
  mainOutdated: string | null;
  /** Transient, user-visible explanation for an action that is not wired yet. */
  hint: string | null;
  /**
   * A tab-local composer notice (prompt-refinement follow-up): a blocked
   * refinement explains itself next to the composer instead of only in the
   * app-wide status bar. Keyed by tab; cleared when it is dismissed, the draft
   * is sent, or a refinement actually starts.
   */
  composerNotices: Record<string, string>;
  composerNoticeTones: Record<string, "info" | "warn">;
  /** A connectivity failure the user should see until it is dismissed or a call works. */
  offlineNotice: string | null;
  /**
   * Per-tab stale-host explanation (2026-10-24 stale-host plan). Persistent
   * until the tab is restarted, a completion succeeds, or `session.recovered`.
   */
  staleHosts: Record<string, string>;
  /** Open session tabs (plan step 3); the main process owns their hosts. */
  tabs: TabRecord[];
  activeTabId: string | null;
  /** The pane “Browse saved sessions…” will fill, cleared once it does. */
  panePickerTarget: number | null;
  /** Per-tab event counter/last event: proof the host pipe is live (step 5 renders it). */
  transcripts: Record<string, TranscriptState>;
  /** Renderer-only reset generation used to remount a replaced transcript. */
  transcriptResetVersions: Record<string, number>;
  /** Latest `state.get` snapshot per tab (opaque to the renderer). */
  sessionStates: Record<string, unknown>;
  /** Monotonic host attachment epoch per tab, used to fence stale event batches. */
  sessionEpochs: Record<string, number>;

  /** Session browser and tree (plan step 11). */
  sessionBrowserOpen: boolean;
  sessionBrowserQuery: string;
  /** The scope/sort/toggles the dialog shows; the load uses the same values. */
  sessionBrowserScope: SessionScope;
  sessionBrowserSort: SessionSort;
  sessionBrowserNamedOnly: boolean;
  /** The normalized query that produced `projectSessions`; null until loaded. */
  projectSessionsQuery: SessionListQuery | null;
  /** Every session of the profile, from the control host's `session.list`. */
  projectSessions: SessionSummary[];
  projectSessionsLoaded: boolean;
  projectSessionsError: string | null;
  /** A query/regex error is separate from a transport failure. */
  projectSessionsErrorKind: "host" | "query" | null;
  projectSessionsSearching: boolean;
  /** Sessions in the profile and sessions matching the current filters. */
  projectSessionsTotal: number;
  projectSessionsMatched: number;
  /** The host dropped rows to keep the page under its wire budget. */
  projectSessionsTruncated: boolean;
  /** The session tree of the tab the tree dialog is showing. */
  sessionTreeOpen: boolean;
  sessionTreeTabId: string | null;
  sessionTree: unknown;
  sessionTreeLeafId: string | null;
  sessionTreeError: string | null;
  /**
   * Pasted bodies behind the composer's `[paste #N …]` markers (plan step 20).
   * Renderer memory only: never persisted, so a 2 MB paste cannot reach
   * `app-state.json` (D15).
   */
  pasteBodies: Record<string, Record<number, string>>;
  pasteCounter: number;
  /** Registers a large paste and returns the marker to insert. */
  registerPaste: (tabId: string, text: string) => string;
  /** Replaces every known marker with its body (used before sending). */
  expandPastes: (tabId: string, text: string) => string;

  /** Expanded editor (plan step 21): a large in-app textarea for the draft. */
  expandedEditorOpen: boolean;
  /**
   * The tab the open dialog was opened for (per-tab draft plan step 3). Save,
   * Ctrl+Enter and the OS editor all target this captured origin instead of the
   * live `activeTabId`, so switching tabs cannot write A's text into B.
   */
  expandedEditorTabId: string | null;
  expandedEditorError: string | null;
  expandedEditorBusy: boolean;
  openExpandedEditor: (tabId: string) => void;
  closeExpandedEditor: () => void;
  /** Writes the edited text back into the composer draft. */
  saveExpandedEditor: (tabId: string, text: string) => void;
  /** Opens the configured OS editor and waits for it (best effort). */
  openExternalEditor: (tabId: string) => Promise<void>;

  /** `/share` and `/bug` (plan step 18). */
  shareOpen: boolean;
  shareMode: "share" | "bug";
  shareStatus: "idle" | "running" | "done" | "error";
  shareResult: {
    gistUrl?: string;
    viewerUrl?: string;
    file?: string;
    path?: string;
    bytes?: number;
  } | null;
  shareError: string | null;
  shareErrorCode: string | null;
  shareIncludeTranscript: boolean;
  /** Native export awaiting the truthful-content confirmation (plan step 15). */
  pendingExport: { tabId: string; format: "html" | "jsonl" } | null;
  shareHint: string | null;
  openShare: (tabId: string) => Promise<void>;
  openBugReport: (tabId: string, hint?: string) => Promise<void>;
  setShareIncludeTranscript: (include: boolean) => void;
  runBugReport: () => Promise<void>;
  closeShare: () => void;

  /** `/changelog` (plan step 15): Pi's packaged changelog text. */
  changelogOpen: boolean;
  changelogPath: string | null;
  changelogText: string | null;
  changelogError: string | null;
  openChangelog: () => Promise<void>;
  closeChangelog: () => void;

  /** The fork dialog's candidates (Pi's `get_fork_messages`). */
  forkOpen: boolean;
  forkCandidates: Array<{ entryId: string; text: string }>;

  /** `/session` (plan step 12): the live `stats.get` payload for one tab. */
  sessionInfoOpen: boolean;
  sessionInfoTabId: string | null;
  sessionInfoData: SessionInfoView | null;
  sessionInfoError: string | null;
  openSessionInfo: (tabId: string) => Promise<void>;
  closeSessionInfo: () => void;
  /** `/copy` and `Ctrl+X`: the last assistant answer, without touching the composer. */
  copyLastAssistant: (tabId: string) => Promise<boolean>;

  setView: (view: AppView) => void;
  /**
   * Which section of the Extensions hub to reveal after navigation (plan step
   * 19). The Integrations menu item routes here, since Pi for Office has no
   * primary-navigation surface of its own; an extension-update notification
   * routes to the Packages card (plan step 6).
   */
  extensionsFocus: "integrations" | "packages" | null;
  /** Opens the Extensions hub on the Integrations card. */
  focusIntegrations: () => void;
  /** Opens the Extensions hub on the Packages card (the update notification). */
  openExtensionsView: () => void;
  clearExtensionsFocus: () => void;
  /** The Settings section to reveal after navigation. */
  settingsFocus: "terminal" | "notifications" | null;
  /** Opens the About & updates view, optionally starting a check. */
  openUpdatesView: (options?: { check?: boolean }) => void;
  /** Opens Settings on the Terminal card. */
  openTerminalSettings: () => void;
  clearSettingsFocus: () => void;
  openPalette: () => void;
  closePalette: () => void;
  togglePalette: () => void;
  setPrefs: (patch: Partial<UiPrefs>) => void;
  /** Merges and persists terminal prefs, resolving after main has applied them. */
  setTerminalPrefs: (patch: Partial<TerminalPrefs>) => Promise<TerminalPrefs>;
  /** Merges and persists editor prefs, resolving with the server echo. */
  setEditorPrefs: (patch: Partial<EditorPrefs>) => Promise<UiPrefs>;
  /** Persists a display-zoom level (clamped by the shared helper). */
  setZoomFactor: (factor: number) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  zoomReset: () => void;
  /** Opens the onboarding wizard at the first step that still matters. */
  startOnboarding: () => void;
  setOnboardingStep: (step: OnboardingStep) => void;
  nextOnboarding: () => void;
  previousOnboarding: () => void;
  /** Hides the wizard without marking it done, so it returns next launch. */
  dismissOnboarding: () => void;
  /** Marks the flow done (or explicitly skipped) in preferences. */
  completeOnboarding: () => Promise<void>;
  /**
   * Persists the profile choice. Returns true when the running app still uses
   * the old mode, so the wizard can offer a restart.
   */
  chooseProfileMode: (mode: ProfileMode) => Promise<boolean>;
  /** Relaunches the app (a profile change is applied on the next launch). */
  relaunchApp: () => Promise<void>;
  toggleSidebar: () => void;
  setInfo: (info: AppInfo) => void;
  openProject: (path: string) => Promise<void>;
  closeProject: () => void;
  /** Loads the remembered project list and restores the active project. */
  loadProjects: () => Promise<void>;
  /** Applies a project-list snapshot returned by any `projects.*` call. */
  applyProjects: (snapshot: { projects: ProjectRecord[]; activeProject: string | null }) => void;
  activateProject: (path: string | null, options?: { focusSession?: boolean }) => Promise<void>;
  /**
   * Points the rail and the sidebar at `cwd` after a session was chosen (2026-10-30
   * project-scoped rail plan). A remembered project is activated through main so
   * the choice persists; a cwd that was never saved stays renderer-local.
   */
  selectProjectForCwd: (cwd: string) => Promise<void>;
  /**
   * Jumps into a project's most recently active **open** tab, or clears the
   * selection when the folder has none (the rail keeps the project's scope).
   */
  focusProjectSession: (path: string) => Promise<void>;
  /** Clears the active tab without closing one (`session:deactivate`). */
  clearActiveTab: () => Promise<void>;
  removeProject: (path: string) => Promise<boolean>;
  reorderProject: (path: string, toIndex: number) => Promise<void>;
  updateProjectConfig: (path: string, patch: ProjectConfigPatch) => Promise<void>;
  /** Inspects a project folder through the control host (plan step 10). */
  inspectProject: (path: string) => Promise<ProjectInspection | null>;
  /** Enables/disables project-scoped settings and reloads the affected hosts. */
  setProjectSettingsEnabled: (path: string, enabled: boolean) => Promise<boolean>;
  createBlankProject: (input: CreateProjectInput) => Promise<boolean>;
  /** One-click dated project in Documents/Pi-Desktop; false on failure. */
  createDefaultProject: () => Promise<boolean>;
  cloneProject: (input: CloneProjectInput) => Promise<boolean>;
  /** Opens the user's home folder as a project and starts a session there. */
  quickSessionInHome: () => Promise<void>;
  projectAction: (path: string, action: ProjectAction) => Promise<boolean>;
  /** Answers the `project_trust` prompt and retries the refused session. */
  answerTrust: (answer: TrustAnswer) => Promise<void>;
  /** Raises the trust prompt when the project requires a decision; reports whether it did. */
  openTrustPrompt: (cwd: string) => Promise<boolean>;
  /** Hides the trust prompt, leaving the project untrusted. */
  dismissTrust: () => void;
  setHint: (hint: string | null) => void;
  /** Sets or clears one tab's composer-local notice. */
  setComposerNotice: (tabId: string, message: string | null, tone?: "info" | "warn") => void;
  /**
   * Records a failed operation: sets the transient hint and, when the message
   * looks like a network failure, raises the persistent offline banner
   * (plan step 22). Every user-visible catch path funnels through here.
   */
  noteFailure: (error: unknown) => void;
  /** Marks a tab's host as too old for command completion, once per tab. */
  noteStaleHost: (tabId: string) => void;
  /** Clears the stale-host banner for a tab (restart, recovery, success). */
  clearStaleHost: (tabId: string) => void;
  /** Clears the offline banner (a retry worked, or the user dismissed it). */
  clearOffline: () => void;
  loadPrefs: () => Promise<void>;
  /** Sessions (plan step 3). */
  loadTabs: () => Promise<void>;
  /**
   * Applies a tab table. `adoptSelection: false` is the push path: facts are
   * applied, focus is not (2026-11-06 tab-switch plan). Default is the answer to
   * an explicit call, which may move the selection.
   */
  applyTabs: (envelope: SessionTabsEnvelope, options?: { adoptSelection?: boolean }) => void;
  applySessionEvents: (envelope: SessionEventEnvelope) => void;
  applySessionState: (envelope: SessionStateEnvelope) => void;
  /** Loads history from `messages.get` once per tab (plan step 5). */
  hydrateTranscript: (tabId: string) => Promise<void>;
  /** Reconciles a persisted attachment association after an accepted/uncertain send. */
  reconcileAttachmentSubmission: (tabId: string, result: AttachmentPromptResult) => Promise<void>;
  /** Aborts the run of a tab (the transcript's error banner action). */
  abortTab: (tabId: string) => Promise<void>;
  /** Stops and re-spawns a tab's host, resuming its session (plan step 22). */
  restartTab: (tabId: string) => Promise<void>;
  /**
   * Cancels an in-flight start: stops the host and leaves the tab `stopped`.
   * The session file is untouched, so activating the tab resumes it.
   */
  cancelSession: (tabId: string) => Promise<void>;
  /** Drops a tab's transcript so the next hydrate rebuilds it (branch navigation). */
  resetTranscript: (tabId: string) => void;

  /** Composer (plan step 6). */
  draftHistory: Record<string, string[]>;
  /**
   * Prompts rebuilt from the hydrated transcript, newest first (2026-11-07
   * restart plan). `historyStep` walks this merged below `draftHistory`, so a
   * resumed session recalls its old prompts exactly like terminal Pi.
   * Renderer only; never persisted.
   */
  historySeed: Record<string, string[]>;
  /**
   * Where the user is browsing a tab's sent prompts (2026-11-07 prompt-history
   * plan). Absence means the composer shows the live draft; the record also
   * stashes that draft and its caret so walking back restores them. Renderer
   * only; never persisted.
   */
  historyBrowse: Record<string, PromptHistoryBrowse>;
  /**
   * The revisioned composer draft per tab (2026-11-22 prompt-refinement plan
   * step 18): the text revision, image attachments and the selection. It is
   * renderer memory only — image bytes never reach `app-state.json` — and it
   * survives dialog replacement, composer remounts and ordinary state pushes.
   */
  composerDrafts: Record<string, ComposerDraftState>;
  /**
   * Renderer-only commit-message drafts per tab, keyed by tab id and then by
   * the exact rail destination string (per-tab composer drafts plan step 4).
   * Every tab kind owns its own bucket, so two tabs in the same repo never
   * share a message. Never persisted; the project fallback is separate.
   */
  commitDrafts: Record<string, Record<string, ComposerDraftState>>;
  /**
   * Project-only commit drafts for a genuine no-tab selection, keyed verbatim
   * by rail destination. Nothing is ever copied between this record and a tab
   * bucket, and closing a tab never touches it.
   */
  commitDraftFallback: Record<string, ComposerDraftState>;
  /**
   * Applied operation receipts per tab, newest last (plan step 19). They make a
   * duplicate completion/application idempotent and let a reconciled host learn
   * that this candidate already landed. Renderer memory only; bounded per tab.
   */
  composerApplyReceipts: Record<string, ComposerAppliedReceipt[]>;
  /**
   * A caret/focus request minted by a successful draft apply (plan step 19).
   * The composer places the caret once the DOM carries `text`; the token makes
   * a remounted composer honour a request it did not render yet.
   */
  composerCaretRequests: Record<string, ComposerCaretRequest>;
  /**
   * Per-tab composer-transform operation state (2026-11-22 prompt-refinement
   * plan step 20). The projection is refreshed from the live contribution
   * snapshot on every read; only explicit arm decisions and the live operation
   * record are stored here. Renderer memory only.
   */
  composerOperations: Record<string, ComposerTabOperationState>;
  /** Reduces one typed operation event (arm, start, started, progress, …). */
  applyComposerOperationEvent: (tabId: string, event: unknown) => void;
  /**
   * Reconciles one tab against the live host operation instead of starting it
   * again (parity plan step 23). Works with or without a local record: a
   * reloaded renderer adopts the operation bound to its tab, a lost operation
   * is settled as expired, and an already-applied receipt is replayed without
   * touching the draft a second time. Returns true when live work is present
   * afterwards.
   */
  /**
   * Reconciles this tab with the live host operation.
   *
   * The read is a *refresh*, not a wake: with `wake !== true` it is skipped for
   * a tab whose host is stopped/crashed, so a renderer reload or a status
   * effect can never spawn a host that was just recycled (plan step 29). An
   * explicit activation/start wakes the tab through `ensureSession` first.
   */
  reconcileComposerOperation: (tabId: string, options?: { wake?: boolean }) => Promise<boolean>;
  /**
   * Applies one host/session/publisher/policy invalidation to a tab: live work
   * becomes cancelled (never an applicable cached result) while the draft text
   * and in-memory attachments stay exactly as they are.
   */
  invalidateComposerOperation: (
    tabId: string,
    kind: ComposerOperationConflictKind,
    message: string,
  ) => void;
  /** Replays applied receipts whose acknowledgement may have been lost. */
  recoverComposerAppliedReceipts: (tabId: string) => Promise<void>;
  /** Local one-shot arming for one published control. */
  setComposerControlArmed: (
    tabId: string,
    ownerId: string,
    controlId: string,
    armed: boolean,
  ) => void;
  /** The live, derived transform state for one tab (never a status string). */
  composerOperationView: (tabId: string) => ComposerOperationDerived;
  /**
   * Cancels the live composer operation for one tab (`composer.cancel`).
   * Returns true when the key/click was consumed by a refinement — including a
   * repeated Esc while the first cancel is in flight, which is never sent
   * twice — so the caller does not fall through to pausing or aborting an
   * unrelated Review/run. The toggle stays armed: only an applied receipt or an
   * explicit toggle-off disarms it.
   */
  cancelComposerOperation: (tabId: string) => Promise<boolean>;
  /** Cancels only an awaiting-input refinement (questionnaire Esc). */
  cancelComposerOperationForQuestionnaire: (tabId: string) => Promise<boolean>;
  /** True while the live refinement owns Esc/Stop for this tab. */
  composerOperationOwnsStop: (tabId: string) => boolean;
  /** Appends image attachments, preserving every existing one and its identity. */
  addDraftImages: (
    tabId: string,
    images: readonly ImageAttachment[],
    /** The lifetime captured before an await; a stale owner drops the write. */
    lifetime?: number,
  ) => void;
  /** Removes one attachment by its instance id (not by name). */
  removeDraftImage: (tabId: string, id: string) => void;
  /**
   * Removes only the given attachment ids (a successful send consumes exactly
   * the images it submitted, never one added while it was in flight). A
   * lifetime captured before the send drops the cleanup when its tab closed or
   * its id was reused.
   */
  removeDraftImages: (tabId: string, ids: readonly string[], lifetime?: number) => void;
  /** Drops every attachment of a tab (an explicit reset). */
  clearDraftImages: (tabId: string) => void;
  /**
   * The tab's lifetime token, captured before deferred work (image conversion)
   * so a late write cannot land in a closed or reused tab.
   */
  captureDraftLifetime: (tabId: string) => number;
  /**
   * Marks the tab's caret request as placed when its token still matches. A
   * remount then cannot replay it, and a newer request is never cleared.
   */
  acknowledgeComposerCaretRequest: (tabId: string, token: number) => void;
  /** Records the caret/selection; never a content revision. */
  setDraftSelection: (tabId: string, selection: ComposerSelection) => void;
  /** The live draft capture a composer operation starts from (plan step 19). */
  draftSnapshot: (tabId: string) => ComposerDraftSnapshot;
  /** The live commit draft an owner shows (stable empty record when untouched). */
  commitDraftFor: (owner: CommitDraftOwner) => ComposerDraftState;
  /**
   * Writes the exact commit message. A tab owner must still be live; a closed
   * tab, a close in progress or a reused id silently drops the write.
   */
  writeCommitDraft: (owner: CommitDraftOwner, text: string) => void;
  /** Records the commit textarea selection; never a content revision. */
  setCommitDraftSelection: (owner: CommitDraftOwner, selection: ComposerSelection) => void;
  /** The capture a deferred commit/AI generation starts from. */
  commitDraftSnapshot: (owner: CommitDraftOwner) => ComposerDraftSnapshot;
  /**
   * CAS write for a deferred result: applies `text` only while `base` still
   * describes the owner's draft. Async tab work passes the lifetime token it
   * captured before awaiting; a closed or reused tab drops the write instead of
   * resurrecting its old bucket. Returns false for a stale base or owner.
   */
  applyCommitDraftText: (
    owner: CommitDraftOwner,
    base: Pick<ComposerDraftSnapshot, "revision" | "attachmentRevision">,
    text: string,
    lifetime?: number,
  ) => boolean;
  /**
   * Applies one returned candidate to its exact still-current base (plan step
   * 19). `base` is the capture the candidate was computed from; when the draft
   * moved on (typing, a host write, an attachment change, an ABA edit) nothing
   * is written and `stale-base` is refused. A successful apply commits the text
   * and keeps the live attachments in one transition, flushes the ordinary
   * preferences path and requests the caret.
   */
  applyDraftCandidate: (
    tabId: string,
    request: { base: DraftApplyBase; candidate: DraftCandidateText },
  ) => DraftApplyStoreResult;
  /**
   * Explicit replace after a conflict (plan step 19). The caller shows the text
   * it will replace and passes the revision the user confirmed; that revision is
   * rechecked against the live draft immediately before the same atomic apply.
   */
  replaceDraftWithCandidate: (
    tabId: string,
    request: { confirmed: DraftApplyBase; candidate: DraftCandidateText },
  ) => DraftApplyStoreResult;
  /** Compatibility surface for the removed result dialog; not rendered. */
  replaceComposerCandidate: (tabId: string) => Promise<DraftApplyStoreResult | null>;
  /** Compatibility surface for the removed result dialog; not rendered. */
  discardComposerCandidate: (tabId: string) => Promise<boolean>;
  setDraft: (tabId: string, text: string) => void;
  /**
   * The one Send entry point. With an armed, eligible transform control a
   * normal agent-message submission becomes a draft transformation instead of
   * a prompt (plan step 20): nothing is cleared and `prompt` is never called.
   */
  sendPrompt: (
    tabId: string,
    text: string,
    options?: {
      mode?: SendMode;
      images?: PromptImage[];
      preferredSource?: CompletionSource;
      promptOrigin?: string;
    },
  ) => Promise<ComposerSendDisposition>;
  /**
   * The transform routing decision for the current draft, exposed for every
   * send entry point and for tests. Pure: it never clears or starts anything.
   */
  composerSendRoute: (tabId: string, text: string) => ComposerSendRoute;
  /**
   * True when this buffer would start the canonical Workflow refinement through
   * the typed `/prompt` entrance. Pure and read-only; used by the composer seam
   * to resolve refinement intent BEFORE the managed-file/attachment guards.
   */
  composerCommandRefineIntent: (tabId: string, text: string) => boolean;
  /**
   * The composer's single Refine button. One click starts refinement of the
   * current draft; a blank/command/attachment draft is refused with a
   * composer-local notice and nothing is started.
   */
  refinePromptFromButton: (tabId: string) => Promise<ComposerSendDisposition>;
  /** True while a Workflow refinement is live for this tab. */
  workflowRefinementLive: (tabId: string) => boolean;
  /** Sends without command routing (used by the dispatch table itself). */
  sendPromptNow: (
    tabId: string,
    text: string,
    options?: { mode?: SendMode; images?: PromptImage[]; promptOrigin?: string },
  ) => Promise<boolean>;
  /** Managed attachment turns bypass command routing and never enter streaming queues. */
  sendAttachmentPrompt: (
    tabId: string,
    text: string,
    dispatch: () => Promise<boolean | AttachmentPromptResult | null>,
  ) => Promise<boolean>;
  /** `clearQueue` then `abort`, restoring the queued text into the draft. */
  stopRun: (tabId: string) => Promise<void>;
  clearQueue: (tabId: string) => Promise<void>;
  abortRetry: (tabId: string) => Promise<void>;
  abortCompaction: (tabId: string) => Promise<void>;
  /**
   * Steps a tab's prompt history. The store writes the returned text (the
   * preview or the restored draft); the composer only places the caret.
   */
  historyStep: (tabId: string, direction: 1 | -1, caret?: number) => PromptHistoryStep;

  /** Completion engine (plan step 7). */
  completionCommands: Record<string, HostCommandEntry[]>;
  /**
   * Host-resolved refinement provenance per tab (prompt-refinement follow-up).
   * The host names the winning registration; the renderer never classifies a
   * command path itself, so an installed override is treated like any other
   * fixed Workflow copy.
   */
  refinementProvenance: Record<string, WorkflowRefinementProvenance>;
  completionFiles: Record<string, FileCacheEntry>;
  loadCommands: (tabId: string, options?: { refresh?: boolean }) => Promise<HostCommandEntry[]>;
  /** Drops a tab's cached command list so the next lookup refetches it. */
  invalidateCommands: (tabId: string) => void;
  /** Runs `commands.complete` for one extension command's argument prefix. */
  completeCommandArguments: (
    tabId: string,
    name: string,
    prefix: string,
  ) => Promise<CommandArgumentItem[] | null>;
  /** Runs the app-owned completers for `/model`, `/thinking` and `/login`. */
  completeAppCommandArguments: (
    tabId: string,
    name: string,
    prefix: string,
  ) => Promise<CompletionItem[] | null>;
  loadFiles: (tabId: string, options?: { refresh?: boolean }) => Promise<FileListSnapshot | null>;
  /**
   * Runs a submitted `/command`. `handled: false` means the text is not a
   * command and the caller should treat it as a prompt; `sent: false` with
   * `handled: true` means the app consumed it (view switch, hint).
   */
  runCommandInput: (
    tabId: string,
    text: string,
    options?: { preferredSource?: CompletionSource; mode?: SendMode; images?: PromptImage[] },
  ) => Promise<CommandOutcome>;
  /**
   * Runs one published contribution action through the host registry. The host
   * re-validates ownership, availability and the command; a button press never
   * clears or injects a draft.
   */
  runContributionAction: (tabId: string, ownerId: string, id: string) => Promise<boolean>;
  /**
   * Runs one extension command directly in the host. `missing` means the host
   * answered but has no such command; `unavailable` means the request itself
   * failed (an older host).
   */
  runExtensionCommand: (
    tabId: string,
    name: string,
    args: string,
  ) => Promise<ExtensionCommandOutcome>;

  /** Model, thinking and usage UX (plan step 8). */
  modelCatalog: Record<string, ModelCatalogEntry[]>;
  providerAuth: Record<string, Record<string, unknown>>;
  thinkingLevels: Record<string, string[]>;
  /** `provider/id` keys of the live session scope (Pi's `enabledModels`). */
  modelScope: Record<string, string[]>;
  /** Persisted patterns behind each tab's stars. */
  modelScopePatterns: Record<string, string[]>;
  /**
   * Warnings Pi's resolver produced for those patterns (invalid thinking level,
   * unrepresentable id, no match). Shown in the picker instead of being dropped
   * (2026-11-06 plan, step 11).
   */
  modelScopeDiagnostics: Record<string, ScopeDiagnosticInfo[]>;
  /**
   * The saved default names a model the catalogue does not contain, so a new
   * session will start on another one. Visible in the picker, recorded once
   * (2026-11-06 plan, step 12).
   */
  defaultModelProblem: DefaultModelProblem | null;
  noteDefaultModelProblem: (problem: DefaultModelProblem | null) => void;
  /** The project toggle's write target for each tab. */
  modelScopeTarget: Record<string, "global" | "project">;
  /** The model key a star toggle is currently writing, per tab. */
  modelScopeBusy: Record<string, string | null>;
  picker: PickerKind | null;
  /**
   * The tab whose picker is open (2026-11-03 grid plan). The grid can mount
   * several session views, and `/model` in a background pane must not open the
   * focused pane's picker.
   */
  pickerTabId: string | null;
  pickerError: string | null;
  /** Initial search text for the model picker (`/model <query>`). */
  pickerSearch: string;
  loadModels: (tabId: string) => Promise<void>;
  /** Applies a host/model-scope snapshot to one tab. */
  setModelScopeSnapshot: (
    tabId: string,
    payload: { enabledModels?: unknown; scoped?: unknown; diagnostics?: unknown },
  ) => void;
  setModel: (
    tabId: string,
    entry: ModelCatalogEntry,
    options?: { persist?: boolean },
  ) => Promise<void>;
  setThinking: (tabId: string, level: string, options?: { persist?: boolean }) => Promise<void>;
  cycleModel: (tabId: string, direction: 1 | -1) => Promise<void>;
  cycleThinking: (tabId: string) => Promise<void>;
  renameSession: (tabId: string, name: string) => Promise<void>;
  /**
   * Adds/removes one model in Pi's scope (`enabledModels`). Persists the
   * rewrite, applies it to this tab, then refreshes every other open tab.
   */
  toggleModelScope: (tabId: string, provider: string, id: string) => Promise<void>;
  /** Re-reads `enabledModels` into each open session (no write). */
  applyModelScopeToTabs: (exceptTabId?: string) => Promise<void>;
  /** Pushes the persisted queue modes into every open Pi tab (plan step 9). */
  applyQueueModeToTabs: (exceptTabId?: string) => Promise<void>;
  /** `clearQueue` and put every queued message back in the draft (Alt+Up). */
  restoreQueue: (tabId: string) => Promise<void>;
  /** Pulls enabledModels from disk into every live tab (focus/reload). */
  syncModelScopesFromDisk: () => Promise<void>;
  openPicker: (picker: PickerKind, options?: { search?: string; tabId?: string }) => void;
  closePicker: () => void;
  /** What `/login <provider>` asked Connections to show, consumed by the view. */
  connectionsFocus: { providerId?: string; query?: string } | null;
  openConnections: (focus?: { providerId?: string; query?: string }) => void;
  clearConnectionsFocus: () => void;

  /** Connections — providers, credentials and sign-in (plan step 9). */
  providers: ProviderSummary[];
  providersLoaded: boolean;
  providersError: string | null;
  providerLogin: ProviderLoginState | null;
  loadProviders: () => Promise<void>;
  /** Writes a key through Pi; throws so the write-only form can show the error. */
  setProviderKey: (providerId: string, apiKey: string) => Promise<void>;
  logoutProvider: (providerId: string) => Promise<void>;
  startProviderLogin: (providerId: string) => Promise<void>;
  cancelProviderLogin: () => Promise<void>;
  /** Aborts a running sign-in, then hides the dialog. */
  dismissProviderLogin: () => void;
  answerProviderLogin: (value: string | undefined) => Promise<void>;
  /** Routes a control-host event (provider login) rather than a transcript. */
  applyControlEvent: (entry: SessionEventEntry) => void;
  /** Custom model gateways in `models.json` (plan step 9, slice 5). */
  customProviders: CustomProviderSummary[];
  customProvidersLoaded: boolean;
  customProvidersError: string | null;
  loadCustomProviders: () => Promise<void>;
  saveCustomProvider: (input: CustomProviderInput) => Promise<void>;
  deleteCustomProvider: (providerId: string) => Promise<void>;

  /** Pi settings (plan step 12): both scopes, edited through the control host. */
  settingsCwd: string | null;
  settings: SettingsScopes | null;
  settingsLoaded: boolean;
  settingsBusy: boolean;
  settingsError: string | null;
  settingsErrors: SettingsErrorInfo[];
  settingsFiles: { global: SettingsFileStatus; project: SettingsFileStatus } | null;
  settingsProjectTrusted: boolean;
  /** File mtimes captured with the snapshot, to detect a terminal-Pi edit. */
  settingsMtimes: { global: number | null; project: number | null };
  settingsExternalEdit: boolean;
  loadSettings: (options?: { refresh?: boolean }) => Promise<void>;
  /**
   * Writes one key in one scope. Returns false (and records `settingsError`)
   * when the value is invalid or the project is not trusted.
   */
  setSetting: (key: string, value: unknown, scope: SettingsScope) => Promise<boolean>;
  writeRawSettings: (
    scope: SettingsScope,
    document: string | Record<string, unknown>,
  ) => Promise<boolean>;
  flushSettings: () => Promise<void>;
  /** Re-reads both scopes from disk and clears the external-edit flag. */
  reloadSettings: () => Promise<void>; /** Compares the files' mtimes with the loaded snapshot; true when they differ. */
  checkExternalSettingsEdit: () => Promise<boolean>;
  /** Writes the documented default (or deletes the key when it has none). */
  resetSetting: (key: string, scope: SettingsScope) => Promise<void>;
  /** Resets a scope: global to the documented defaults, project to no overrides. */
  resetScope: (scope: SettingsScope) => Promise<void>;
  /** The effective value of a key, with the project override winning. */
  effectiveSetting: (key: string) => SettingsValue | undefined;

  /** Extensions hub (plan step 13): what Pi loaded, with provenance and errors. */
  resources: ResourcesSnapshot;
  resourcesLoaded: boolean;
  resourcesBusy: boolean;
  resourcesError: string | null;
  /** The tab whose host answered (the control host when no session is active). */
  resourcesTabId: string | null;
  resourcesCwd: string | null;
  /** What the last runtime reload changed, for the hub's “what changed” note. */
  resourcesChange: ResourceChangeSummary | null;
  loadResources: (options?: { refresh?: boolean }) => Promise<void>;
  /** Enable/disable one resource through the settings arrays, then reload Pi. */
  toggleResource: (resource: ResourceSummary, enabled: boolean) => Promise<boolean>;
  /** `session.reload` on a live host (or a fresh loader) and report the delta. */
  reloadResources: () => Promise<void>;
  /**
   * One-click install of a recommended package: opens the consent dialog. The
   * actual install happens in `confirmPackageConsent` once the user has seen
   * the exact source (plan step 14).
   */
  installRecommendedPackage: (entry: RecommendedPackage) => void;

  /**
   * Install the Office bridge through the package manager (plan step 19): opens
   * the same consent dialog a manual install uses and records the consented
   * install in app state.
   */
  installOfficeBridge: () => void;

  /** Integrations (plan step 19): the app's record of consented installs. */
  integrations: IntegrationsState;
  integrationsLoaded: boolean;
  loadIntegrations: () => Promise<void>;
  /** Records a consented install / completed setup (validated in main). */
  recordOfficeIntegration: (patch: OfficeIntegrationRecordPatch) => Promise<void>;
  /** Opens (or focuses) a session and connects the on-demand bridge. */
  openOfficeSession: () => Promise<void>;
  /**
   * Makes `tabId` the single Office host (plan step 20, legacy bridges only):
   * demotes any other `office` tab and restarts this host on port 38617.
   */
  promoteToOfficeHost: (tabId: string) => Promise<boolean>;
  /** Starts the bridge in `tabId`; closes another app tab's bridge first. */
  connectOfficeBridge: (tabId: string, options?: { takeover?: boolean }) => Promise<boolean>;
  /** Stops the bridge, but only when `tabId` is its live owner. */
  closeOfficeBridge: (tabId: string) => Promise<boolean>;
  /** Stops (if owned) and starts again in `tabId`. */
  restartOfficeBridge: (tabId: string, options?: { takeover?: boolean }) => Promise<boolean>;

  /** The live Office pane registry (plan step 20), pushed from main's poll. */
  officeDocuments: OfficeDocumentsView | null;
  /** True while a Connect/Disconnect/Restart action is in flight. */
  officeBridgeBusy: boolean;
  /**
   * True while a legacy bridge promotion is in flight. The takeover restarts
   * two hosts and re-binds a port, so a second click must not start it again.
   */
  promotingOfficeHost: boolean;
  officeDocumentsLoaded: boolean;
  /** The app-wide diagnostics snapshot (plan step 22), null until first loaded. */
  diagnostics: DiagnosticsSnapshot | null;
  diagnosticsError: string | null;
  /**
   * The updater's state (plan step 26), null until first read. Unsigned builds
   * report `supported: false`, so the banner can say so instead of pretending a
   * check ran.
   */
  update: UpdateState | null;
  loadUpdateState: () => Promise<void>;
  /** Applies a pushed updater state from main. */
  applyUpdateState: (state: unknown) => void;
  /** Starts a check; a no-op in a build with no feed. */
  checkForUpdates: () => Promise<void>;
  downloadUpdate: () => Promise<void>;
  installUpdate: () => Promise<void>;
  /** Clears a no-feed/error notice without discarding an offer or download. */
  clearUpdateProblem: () => Promise<void>;
  /** Merges a partial updater preference without dropping the other fields. */
  setUpdatePrefs: (patch: Partial<UpdatePrefs>) => void;
  /**
   * Toasts each derived offer once per profile. The rows themselves are state
   * (`currentOffers`), never stored, so this is the only side effect of a new
   * offer arriving.
   */
  announceNotificationOffers: () => void;
  /** Clears both markers and announces the current app-update offer again. */
  restoreUpdateNotification: () => void;
  /** Clears both markers for the extension-update set (Packages “Notify me again”). */
  restorePackageUpdateOffer: () => void;
  /**
   * Bodies of spilled large payloads, fetched on demand and cached by blob path
   * (plan step 24). A 50 MB tool result never crosses the event frame; it is
   * read only when its card is rendered open.
   */
  blobs: Record<string, BlobState>;
  /** Fetches a spilled payload's body once and caches it. */
  loadBlob: (tabId: string, ref: BlobRef) => Promise<void>;
  loadDiagnostics: () => Promise<void>;
  /**
   * The docked panel rail. Its open/active-menu/width/order state lives in
   * `prefs.rail`, so the layout survives a relaunch: the strip is always
   * mounted, and `open` means "the panel body is expanded".
   */
  /** Toggles the panel body, leaving `activeMenu` alone (the menu command). */
  toggleRail: () => void;
  setRailOpen: (open: boolean) => void;
  /**
   * Expands the panel on one menu without toggling it. Used by Go → Source
   * Control / Checkpoints / Documents and by the palette.
   */
  openRailMenu: (id: RailMenuId) => void;
  /**
   * The strip's click: switches to that menu and expands, or collapses it when
   * it is already the active, open menu.
   */
  toggleRailMenu: (id: RailMenuId) => void;
  /** Persists an adjusted strip order (drag-drop or the per-entry menu). */
  setRailMenuOrder: (order: readonly RailMenuId[]) => void;
  /** Persists a clamped rail width (the resize handle commits on release). */
  setRailWidth: (width: number) => void;
  /**
   * Persists the Source Control menu's block split (plan step 2). The splitters
   * call this **once per gesture** — a drag commits on release, a keyboard nudge
   * commits per key — so the persisted layout never churns mid-drag.
   */
  setRailSplit: (split: RailSplitPrefs) => void;
  /**
   * Folds one collapsible Source Control group away (or unfolds it). `group` is
   * the stable key, not an index, so a new group cannot shift the others.
   */
  setSourceControlCollapsed: (group: RailCollapsedGroup, collapsed: boolean) => void;
  loadOfficeDocuments: () => Promise<void>;
  applyOfficeDocuments: (view: OfficeDocumentsView) => void;
  refreshOfficeDocuments: () => Promise<void>;
  /**
   * Starts or appends a `[office:<host> "<name>" id=…]`-tagged prompt in the
   * active session's composer draft (plan step 20). Returns the tab it targeted,
   * or null when no session is open.
   */
  chatAboutDocument: (pane: OfficeDocumentPane) => string | null;

  /**
   * Source control (git-checkpoint plan step 9).
   *
   * Keyed by project folder rather than by tab, because two tabs can share one
   * folder and a project with no tab open still has a rail. The map is bounded
   * (`MAX_GIT_SNAPSHOTS`) so a long app session cannot grow it without limit.
   */
  git: Record<string, GitSnapshot>;
  /**
   * The last failed git operation per folder, ready to render (cleared by a
   * success, a dismiss, or opening that folder's diff). Keyed by folder so the
   * rail never shows one project's failure while another is selected.
   */
  gitErrors: Record<string, string>;
  /** The last network action per folder: running, succeeded, or failed. */
  gitSync: Record<string, GitSyncState>;
  /** The folder whose snapshot main is polling, or null when none is. */
  gitWatched: string | null;
  /** The diff open in the viewer, with the request that produced it. */
  /** The diff open in the viewer, with the folder and request behind it. */
  gitDiff: { projectPath: string; request: GitDiffRequest; diff: GitDiff } | null;
  gitDiffLoading: boolean;
  /** The commit log per folder, with its paging state. */
  gitLog: Record<string, GitLogPage>;
  /** Reads a folder's snapshot (main memoises it). */
  loadGit: (projectPath: string) => Promise<void>;
  /** Applies a snapshot pushed from main, or returned by a request. */
  applyGitSnapshot: (snapshot: unknown) => void;
  /** Re-reads now, bypassing main's memo. */
  refreshGit: (projectPath: string) => Promise<void>;
  /**
   * Watches one folder and stops watching the previous one, so a tab switch or a
   * closed rail costs nothing. `null` stops watching.
   */
  watchGit: (projectPath: string | null) => Promise<void>;
  /** Runs an action, then refreshes the snapshot and reports a failure inline. */
  runGitAction: (projectPath: string, action: GitAction) => Promise<GitActionResult>;
  /** Opens the diff viewer for one side, loading it into the store. */
  openGitDiff: (projectPath: string, request: GitDiffRequest) => Promise<void>;
  closeGitDiff: () => void;
  /** Loads (or appends to) a folder's commit log. */
  loadGitLog: (
    projectPath: string,
    options?: { more?: boolean; key?: string | null; auto?: boolean },
  ) => Promise<void>;
  /**
   * HEAD's complete commit message, for the amend box. Resolves null when there
   * is no commit yet; the box then leaves the message empty rather than
   * inventing one.
   */
  loadHeadCommitMessage: (projectPath: string) => Promise<string | null>;
  /**
   * The bounded staged-diff context for the AI commit-message button. Returns
   * null when the bridge is missing or the read fails; nothing is stored, because
   * the generation flow (not the store) owns the request.
   */
  loadCommitContext: (projectPath: string) => Promise<GitCommitContext | null>;

  /**
   * The commit-message model catalogue per folder (2026-11-25 plan step 17).
   * Cached so opening the picker twice does not re-ask the control host, and so
   * the list survives a menu close.
   */
  commitModels: Record<string, TextGenerationModelCatalog>;
  /**
   * One generation per open tab and destination, plus a separate project
   * fallback map. The buckets are the commit-draft buckets: two tabs sharing a
   * repo never share a run, and a closed tab's records are pruned with it.
   */
  commitGeneration: Record<string, Record<string, CommitGenerationState>>;
  commitGenerationFallback: Record<string, CommitGenerationState>;
  /**
   * Reads the model catalogue for one folder (`text.models`). Returns null and
   * records the failure when the host refuses, so the picker can explain it.
   */
  loadCommitModels: (projectPath: string) => Promise<TextGenerationModelCatalog | null>;
  /**
   * Saves the commit-message model. `null` restores Default (the project's then
   * the global saved default).
   */
  setCommitMessageModel: (model: CommitMessageModelRef | null) => void;
  /** The generation state for one owner, or undefined when it never ran. */
  commitGenerationFor: (owner: CommitDraftOwner) => CommitGenerationState | undefined;
  /**
   * Generates a commit message from the staged diff. Staged-only: nothing staged
   * is a refusal, never an implicit stage. Resolves with the clean message and
   * the model that wrote it, the failure to show, or `canceled` when the run was
   * cancelled or superseded (a silent drop, never a toast).
   */
  generateCommitMessage: (owner: CommitDraftOwner) => Promise<CommitGenerationResult>;
  /** Aborts the live generation for one owner, if any. */
  cancelCommitMessage: (owner: CommitDraftOwner) => Promise<void>;
  /** Dismisses one folder's rail error line. */
  clearGitError: (projectPath: string) => void;
  /** Dismisses one folder's sync status line. */
  clearGitSync: (projectPath: string) => void;

  /** Local branch names per folder, for the checkout menu. */
  gitBranches: Record<string, string[]>;
  loadGitBranches: (projectPath: string) => Promise<void>;

  /**
   * Folder checkpoints (git-checkpoint plan step 21).
   *
   * Keyed by project folder, like `git`, and bounded the same way: only the
   * recent few folders are ever on screen. The `undoRestore` ref is kept
   * separately because it belongs to a *toast*, not to a timeline row — the
   * pre-restore snapshot is real, but offering to restore it from the list
   * would be confusing.
   */
  checkpoints: Record<string, CheckpointState>;
  /** A failed checkpoint action worth showing in the section. */
  checkpointsError: string | null;
  /** Hydrates the section on mount (and after a relaunch, before any push). */
  loadCheckpoints: (projectPath: string) => Promise<void>;
  /** Applies a pushed state, or one returned by a request. */
  applyCheckpointState: (state: unknown) => void;
  /** Re-reads the timeline now. */
  refreshCheckpoints: (projectPath: string) => Promise<void>;
  /** Takes a manual snapshot. */
  createCheckpoint: (projectPath: string, label?: string) => Promise<CheckpointActionResult>;
  /** What a restore would change, for the confirm dialog. */
  previewCheckpoint: (projectPath: string, ref: string) => Promise<CheckpointPreviewState | null>;
  /**
   * Restores one checkpoint. Main always snapshots `pre-restore` first, and the
   * returned ref becomes {@link checkpointsUndoRef} so the toast can offer Undo.
   */
  restoreCheckpoint: (
    projectPath: string,
    ref: string,
    options?: { removeAdded?: boolean },
  ) => Promise<CheckpointActionResult>;
  /** Restores the pre-restore snapshot from the last restore (the Undo action). */
  undoRestoreCheckpoint: (projectPath: string) => Promise<CheckpointActionResult>;
  /** Drops checkpoints past the configured limits. */
  pruneCheckpoints: (projectPath: string) => Promise<CheckpointActionResult>;
  /**
   * The pre-restore ref the last successful restore produced, per folder. Kept
   * outside the timeline so "Undo restore" survives a refresh.
   */
  checkpointsUndoRef: Record<string, string>;
  /** Dismisses the section's error line. */
  clearCheckpointsError: () => void;
  /**
   * The one path every checkpoint action takes: sends it, refreshes the
   * timeline, and surfaces a failure without throwing (the section renders the
   * message). Public because the rail calls it for actions with no dedicated
   * wrapper, and because a test can assert the single dispatch point.
   */
  runCheckpointAction: (
    projectPath: string,
    action: CheckpointAction,
  ) => Promise<CheckpointActionResult>;

  /** Web tabs (plan step 21): the live state of each isolated page view. */
  webTabStates: Record<string, WebTabState>;
  /** A navigation main refused because it leaves the review, awaiting an answer. */
  webNavigationPrompt: WebNavigationRequest | null;
  /** Whether the manual "Open URL in a tab…" dialog is open. */
  webUrlDialogOpen: boolean;
  /** Applies one pushed web-tab state. */
  applyWebTabState: (state: WebTabState) => void;
  /** Opens a page in a web tab, reusing an existing tab for the same URL. */
  openWebTab: (input: WebTabOpenInput) => Promise<boolean>;
  /**
   * Opens a loopback URL a notification or tool result mentioned (plan step 21).
   * Notification URLs focus (a review is the common case); tool-result URLs
   * stay in the background. An existing same-URL tab is reloaded for a focus
   * request, never duplicated.
   */
  openLoopbackUrl: (
    url: string,
    sessionTabId: string | null,
    options?: { focus?: boolean },
  ) => void;
  /** Runs a chrome command against a web tab. */
  webCommand: (tabId: string, command: WebCommand) => void;
  /** Records the rectangle the native view occupies; fire-and-forget. */
  setWebTabBounds: (tabId: string, bounds: WebTabBounds) => void;
  /** Answers a pending navigation request (in-tab, new tab, browser, dismiss). */
  answerWebNavigation: (action: WebNavigationAction) => Promise<void>;
  /** Drops the pending navigation request without acting. */
  dismissWebNavigation: () => void;
  openWebUrlDialog: () => void;
  closeWebUrlDialog: () => void;

  /** Packages (plan step 14): what Pi is configured to load, and its state. */
  packages: PackageSummary[];
  packagesLoaded: boolean;
  packagesBusy: boolean;
  packagesError: string | null;
  /** The project context the list was read for. */
  packagesCwd: string | null;
  /** The progress frame of the operation currently running, if any. */
  packageProgress: PackageProgressEvent | null;
  /** The pending consent dialog, or null when nothing is waiting. */
  packageConsent: PackageConsentRequest | null;
  loadPackages: (options?: { refresh?: boolean }) => Promise<void>;
  /** Opens the consent dialog for an install; nothing is installed yet. */
  requestPackageInstall: (
    source: string,
    scope: PackageScope,
    cwd?: string | null,
    options?: { integration?: "office" },
  ) => void;
  /** Opens the consent dialog for an update (one package, or all with null). */
  requestPackageUpdate: (source: string | null, scope: PackageScope, cwd?: string | null) => void;
  /** Sends the consent the dialog displayed and runs the operation. */
  confirmPackageConsent: () => Promise<boolean>;
  cancelPackageConsent: () => void;
  removePackage: (summary: PackageSummary, cwd?: string | null) => Promise<boolean>;
  /** Reinstall at the installed version (npm only); opens the consent dialog. */
  pinPackage: (summary: PackageSummary, cwd?: string | null) => void;
  /** Reinstall floating on latest (npm only); opens the consent dialog. */
  unpinPackage: (summary: PackageSummary, cwd?: string | null) => void;

  /** The last available-update sweep (plan step 5). */
  packageUpdates: PackageUpdateSummary[];
  packageUpdatesCheckedAt: number | null;
  packageUpdatesBusy: boolean;
  /** Why the last sweep failed; the previous list is deliberately kept. */
  packageUpdatesError: string | null;
  packageUpdatesOffline: boolean;
  /** True when this host has no package manager, so checks cannot run at all. */
  packageUpdatesUnavailable: boolean;
  packageUpdatesCwd: string | null;
  /** When a package mutation last succeeded, so the UI can offer a reload. */
  packagesMutatedAt: number | null;
  /** Sweeps the configured packages; `force` skips the host's 60 s cache. */
  checkPackageUpdates: (options?: { force?: boolean; automatic?: boolean }) => Promise<void>;
  setPackageCheckPrefs: (patch: Partial<PackageCheckPrefs>) => void;
  dismissPackageReloadHint: () => void;

  /** Themes (plan step 15): the catalogue with the active theme marked. */
  themes: ThemesSnapshot;
  themesLoaded: boolean;
  themesBusy: boolean;
  themesError: string | null;
  loadThemes: (options?: { refresh?: boolean }) => Promise<void>;
  /** Activates a theme through the `theme` setting, then recolours the chrome. */
  setActiveTheme: (name: string, options?: { keepFollowSystem?: boolean }) => Promise<boolean>;
  /** Persists follow-system and, when enabled, applies the matching built-in theme. */
  setFollowSystemTheme: (enabled: boolean) => void;
  /** Re-applies the built-in theme that matches the OS, when following. */
  applySystemTheme: () => Promise<void>;
  /** Imports a `.json` theme file into the profile and selects it. */
  importTheme: (filename: string, content: string) => Promise<boolean>;
  /** Stores one chrome colour override for a theme and repaints. */
  setThemeColor: (themeName: string, key: ThemeColorKey, value: string) => void;
  /** Removes every colour override for a theme and repaints. */
  resetThemeColors: (themeName: string) => void;

  /** Keybindings (plan step 15): the profile's overrides with validation. */
  keybindings: KeybindingsSnapshot | null;
  keybindingsLoaded: boolean;
  keybindingsBusy: boolean;
  keybindingsError: string | null;
  loadKeybindings: (options?: { refresh?: boolean }) => Promise<void>;
  saveKeybindings: (bindings: Record<string, string[]>) => Promise<boolean>;
  resetKeybindings: () => Promise<void>;

  /** Extension shortcuts (plan step 15): listed from the live session. */
  shortcuts: ShortcutsSnapshot;
  shortcutsLoaded: boolean;
  shortcutsBusy: boolean;
  shortcutsError: string | null;
  /**
   * Per-tab shortcut registrations. A pane's composer must use *its own* tab's
   * list, not whatever the focused tab happened to load: two panes can register
   * different keys, and a delayed response must never populate another pane.
   * The scalar `shortcuts*` fields above are the focused tab's projection, kept
   * for app-wide consumers (shortcut help, skills view, the global dispatcher).
   */
  shortcutStates: Record<string, ShortcutTabState>;
  /**
   * The tab the current `shortcuts` were listed from. `loadShortcuts` reuses
   * them for that tab and only refetches for another tab or a `refresh`, so a
   * tab activation costs one request at most (mirrors `resourcesTabId`).
   */
  shortcutsTabId: string | null;
  loadShortcuts: (options?: { refresh?: boolean; tabId?: string }) => Promise<void>;
  invokeShortcut: (key: string, tabId?: string) => Promise<boolean>;
  /** The shortcuts help dialog (Ctrl+/). */
  shortcutsHelpOpen: boolean;
  setShortcutsHelpOpen: (open: boolean) => void;
  /** Inserts `/skill:<name>` into the active session's composer. */
  runSkill: (name: string) => void;
  /** Recolours the chrome from the active Pi theme (data-theme + tokens). */
  applyChromeTheme: () => void;

  /** Extension UI (plan step 16): per-tab state pushed by each session host. */
  extensionUi: Record<string, ExtensionUiSnapshot>;
  /** Generic extension contributions per tab (orchestrator plan step 9). */
  contributions: Record<string, ContributionSnapshot>;
  /**
   * Contribution actions currently in flight, per tab. Inner keys are
   * `ownerId\u0000actionId`; a duplicate activation of the same action is
   * ignored without disabling unrelated actions.
   */
  contributionActions: Record<string, Record<string, true>>;
  /** Dialogs waiting for an answer, oldest first. */
  extensionDialogs: ExtensionDialogRequest[];
  /**
   * Tabs whose extension asked for input while the user was elsewhere. The tab
   * chip shows a dot until the tab is activated (2026-11-06 tab-switch plan).
   */
  dialogAttention: Record<string, boolean>;
  markDialogAttention: (tabId: string) => void;
  clearDialogAttention: (tabId: string) => void;
  /**
   * The unified notification archive: extension `oi.notify` arrivals plus the
   * app's own update offer. Suppressed classes/rules stay here so `Show hidden`
   * can recover them.
   */
  notifications: AppNotification[];
  /** The notification the Mute dialog is configuring, or null. */
  muteTarget: AppNotification | null;
  /**
   * Last time an identical notification was seen per tab, keyed by
   * `tabId\u0000type\u0000normalizedMessage`. Ephemeral: it only decides whether a
   * repeated toast is suppressed; the history keeps every arrival.
   */
  notificationCooldowns: Record<string, number>;
  /** Fetches `oi.state` for a tab (called on activation). */
  loadExtensionUi: (tabId: string) => Promise<void>;
  /**
   * Re-reads only the contribution registry after a settled action. Fenced like
   * the initial load, so a delayed response cannot overwrite a newer push.
   */
  refreshContributions: (tabId: string) => Promise<void>;
  /** Applies one `oi.*` host event (dialog, notification, state, theme, shutdown). */
  handleExtensionUiEvent: (tabId: string, entry: SessionEventEntry) => void;
  /** Answers a dialog through `oi.respond`; `cancelled` closes it unanswered. */
  answerExtensionDialog: (
    dialog: ExtensionDialogRequest,
    answer: { value?: string; confirmed?: boolean; cancelled?: boolean },
  ) => Promise<void>;
  /**
   * Empties the archive and the repeat cooldowns, and persists a dismissal for
   * every live offer (the popover's Clear).
   */
  clearNotifications: () => void;
  /**
   * Removes one row (the popover's per-row ×). An offer id writes its dismissal
   * marker; an archived extension row is filtered out of the archive.
   */
  dismissNotification: (id: string) => void;
  /** Turns one notification class on or off. */
  setNotificationClass: (klass: NotificationClass, enabled: boolean) => void;
  /** Opens Settings focused on the Notifications card. */
  openNotificationSettings: () => void;
  /** Opens/closes the Mute dialog for one notification. */
  openMuteDialog: (notification: AppNotification) => void;
  closeMuteDialog: () => void;
  /** Saves an exact/template/type mute rule and closes the dialog. */
  muteNotification: (notification: AppNotification, scope: NotificationMuteScope) => void;
  /** Removes every rule that silences this notification (history Unmute). */
  unmuteNotification: (notification: AppNotification) => void;
  /** Removes one persisted rule by id (Settings card). */
  unmuteNotificationRule: (ruleId: string) => void;
  /** Removes every muted notification rule (Settings card). */
  unmuteAllNotifications: () => void;
  /** Mirrors the composer text back to the host for `ctx.ui.getEditorText()`. */
  reportEditorText: (tabId: string, text: string) => void;
  /** Runs extension autocomplete providers in the host (plan step 16). */
  extensionCompletion: (
    tabId: string,
    request: ExtensionCompletionRequest,
  ) => Promise<ExtensionCompletionSuggestions | null>;
  /** Applies the extension chain's own completion to the buffer. */
  extensionApplyCompletion: (
    tabId: string,
    request: ExtensionCompletionApplyRequest,
  ) => Promise<ExtensionCompletionResult | null>;

  /**
   * Extension TUI surface (plan step 17): per-tab ANSI frames rendered by
   * `ctx.ui.custom()` and the footer/editor slots. `EMPTY_TUI_SURFACE` means no
   * extension component is mounted, so the composer behaves as before.
   */
  tuiSurfaces: Record<string, TuiSurfaceSnapshot>;
  /** Fetches `tui.state` for a tab (called on activation). */
  loadTuiSurface: (tabId: string) => Promise<void>;
  /** Reports the renderer's measured grid so overlays re-resolve. */
  resizeTuiSurface: (tabId: string, rows: number, cols: number) => void;
  /**
   * Sends raw terminal bytes to the tab's focused component and resolves with
   * whether the host reports them **consumed** (plan step 22). Escape's fallback
   * depends on this: a consumed key must not also stop the run.
   */
  sendTuiInput: (tabId: string, data: string) => Promise<boolean>;
  /**
   * The Escape/interrupt path (plan steps 22-24): forwards the key to the host's
   * extension input handlers first and stops the run only when nothing consumed
   * it. Non-session, non-running tabs are untouched; a repeated press within the
   * dedupe window is ignored. `key` lets a remapped `app.interrupt` chord be
   * forwarded; a chord with no terminal encoding is not forwarded at all (it
   * falls straight through to `stopRun` — Escape is the parity case).
   */
  interruptRun: (tabId: string, key?: TerminalKeyInput) => Promise<void>;

  /**
   * Extension-owned renderers (plan step 18). `extensionRender` runs a
   * registered `renderCall`/`renderResult`/message/entry renderer in the host
   * and returns its ANSI frame; `null`/`rendered:false` means the item has no
   * renderer and the native card stays. `extensionMarkdown` applies the
   * registered markdown transformers before the renderer parses assistant text.
   */
  extensionRender: (tabId: string, request: RenderRequest) => Promise<RenderedFrame | null>;
  extensionMarkdown: (
    tabId: string,
    request: MarkdownTransformRequest,
  ) => Promise<MarkdownTransformResult | null>;
  /**
   * The app's expand-all state per tab (plan step 18). `null`/absent means each
   * card keeps its own default (an error card starts open); a boolean forces
   * every tool card. `app.tools.expand` drives it.
   */
  toolsExpanded: Record<string, boolean | null>;
  /** Flips expand-all for a tab and mirrors it to `ctx.ui.getToolsExpanded()`. */
  toggleToolsExpanded: (tabId: string) => void;

  createSessionTab: (kind?: TabKind, options?: { profileId?: string }) => Promise<void>;
  activateTab: (tabId: string) => Promise<void>;

  /** The session view grid (2026-11-03 plan): preset, panes, focus and solo. */
  setGridLayout: (layout: GridLayout) => void;
  /** Assigns (or clears, with null) one pane, swapping when the tab is shown elsewhere. */
  assignPaneTab: (
    paneIndex: number,
    tabId: string | null,
    options?: { layout?: GridLayout },
  ) => Promise<void>;
  /**
   * Clears one pane without closing its tab. If it held the active tab, focus
   * moves to the next occupied visible pane (or no tab), so the grid stays up.
   */
  clearPane: (paneIndex: number) => Promise<void>;
  /** Focuses whatever a pane holds, making it the app-wide active tab. */
  focusPane: (paneIndex: number) => Promise<void>;
  /** Opens the session browser to fill one pane with a saved session. */
  browseSessionsForPane: (paneIndex: number) => Promise<void>;
  /** Pushes the mounted pane tabs to main so their hosts stay warm. */
  syncVisibleTabs: () => void;
  /**
   * Ensures a tab has a live host and an open session. Interaction calls it
   * without a status gate; `force` bypasses the throttle (send/tab switch).
   */
  ensureSession: (tabId: string, options?: { force?: boolean }) => Promise<boolean>;
  /** Reconciles the tab table after sleep/resume/window focus, then ensures the active tab. */
  resyncSessions: () => Promise<void>;
  closeTab: (tabId: string) => Promise<void>;
  closeActiveTab: () => Promise<void>;
  cycleTab: (direction: 1 | -1) => Promise<void>;
  /** Close every other non-pinned tab of the same kind, keeping `tabId`. */
  closeOtherTabs: (tabId: string) => Promise<void>;
  /** Close every non-pinned tab of one kind. */
  closeAllTabs: (kind: TabKind) => Promise<void>;
  /** Pin/unpin a tab; main keeps the pinned group first. */
  setTabPinned: (tabId: string, pinned: boolean) => Promise<void>;
  /** Retarget open editor tabs after a rename/move; returns the new table. */
  retargetEditorTabs: (input: RetargetEditorTabsInput) => Promise<SessionTabsEnvelope | null>;
  /** Append a workspace mention to a session in the same project, if any. */
  addWorkspaceMention: (
    projectPath: string,
    path: string,
    kind: WorkspaceEntryKind,
  ) => Promise<boolean>;
  /** Move a tab within the strip; persisted by the session service. */
  moveTab: (tabId: string, toIndex: number) => Promise<void>;
  /** Open a fresh session in the same project as `tabId`. */
  duplicateTab: (tabId: string) => Promise<void>;
  /** Clone the live session into a new file and keep working in the clone. */
  cloneSession: (tabId: string) => Promise<void>;
  /** Reveal the tab's session JSONL in the OS file manager. */
  revealSessionFile: (tabId: string) => Promise<void>;

  /** Session browser (plan step 11): list, search, resume, delete. */
  openSessionBrowser: () => Promise<void>;
  closeSessionBrowser: () => void;
  setSessionBrowserQuery: (query: string) => void;
  setSessionBrowserScope: (scope: SessionScope) => void;
  setSessionBrowserSort: (sort: SessionSort) => void;
  setSessionBrowserNamedOnly: (namedOnly: boolean) => void;
  loadProjectSessions: (options?: SessionListQuery) => Promise<SessionSummary[]>;
  /** Resume a listed session in a new tab and focus it. */
  resumeSession: (session: SessionSummary) => Promise<void>;
  /**
   * Reopen an archived related session (orchestrator step 13). A live tab for
   * the same JSONL is focused instead, so a second writer is never created.
   */
  openArchivedRelatedSession: (entry: ArchivedRelatedSession) => Promise<void>;
  /** Continue the newest session of a project. */
  continueMostRecent: (cwd: string) => Promise<void>;
  /** Trash a session file (validated by the host, trashed by main). */
  deleteSession: (session: SessionSummary) => Promise<boolean>;
  /** Rename a stored session: through its open tab, or the control host. */
  renameStoredSession: (session: SessionSummary, name: string) => Promise<void>;

  /** Session tree and branches (plan step 11). */
  openSessionTree: (tabId: string) => Promise<void>;
  closeSessionTree: () => void;
  loadSessionTree: (tabId: string) => Promise<void>;
  navigateTree: (
    tabId: string,
    targetId: string,
    options?: {
      summarize?: boolean;
      label?: string;
      customInstructions?: string;
      replaceInstructions?: boolean;
    },
  ) => Promise<void>;
  /** Cancels an in-flight branch summary (plan step 17). */
  abortBranchSummary: (tabId: string) => Promise<void>;
  /** True while `navigateTree` is summarizing; the row offers Cancel. */
  sessionTreeBusy: boolean;
  setEntryLabel: (tabId: string, targetId: string, label: string | null) => Promise<void>;
  /** The fork dialog: Pi's user messages, then fork at the chosen entry. */
  openFork: (tabId: string) => Promise<void>;
  closeFork: () => void;
  forkFrom: (tabId: string, entryId: string) => Promise<void>;
  /** Export the session to HTML and reveal the written file. */
  exportSessionHtml: (tabId: string) => Promise<void>;
  /** JSONL export (`/export jsonl`, plan step 14). */
  exportSessionJsonl: (tabId: string) => Promise<void>;
  /** Ask for the native-export content confirmation before writing. */
  requestExport: (tabId: string, format: "html" | "jsonl") => void;
  confirmExport: () => Promise<void>;
  cancelExport: () => void;
  /** A pending `/import`: the path is confirmed before the session is replaced. */
  importPrompt: { tabId: string; path: string } | null;
  /** Picks a JSONL file (or uses `path`) and asks for confirmation. */
  requestImport: (tabId: string, path?: string) => Promise<void>;
  confirmImport: () => Promise<void>;
  cancelImport: () => void;
}

/** Why a tab's `/session` dialog is empty or failed. */
export interface SessionInfoView {
  tabId: string;
  sessionId: string | null;
  sessionFile: string | null;
  sessionName: string | null;
  cwd: string;
  model: { id?: string; provider?: string; name?: string } | null;
  thinkingLevel: string | null;
  messageCount: number;
  toolCount: number;
  streaming: boolean;
  pendingMessages: number;
  contextUsage: { tokens: number | null; contextWindow: number; percent: number | null } | null;
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
    cost: number;
  } | null;
  steeringMode: string | null;
  followUpMode: string | null;
  autoCompaction: boolean;
  autoRetry: boolean;
}

/** How long a `files.list` result is reused before it is fetched again. */
export const FILE_CACHE_TTL_MS = 30_000;

/**
 * Persistent, per-tab explanation for a host that predates
 * `commands.complete` (2026-10-24 stale-host plan). A banner, not a hint: the
 * silent empty menu is what made the original failure look like a routing bug.
 */
export const HOST_STALE_MESSAGE =
  "This session's host is a stale build, so command suggestions or model scope may be unavailable. Restart the session to load the current host build.";

/**
 * A renderer that hot-reloaded after a main-process build once showed the
 * model-scope stars while main still rejected `model.scope.toggle` (2026-10-25).
 * The banner names the real fix: restart the app, not the session.
 */
export const MAIN_OUTDATED_MESSAGE =
  "This window is newer than the app's main process, so model scope is unavailable. Restart the app (in development, restart `npm run dev`) to load the current build.";

/** The host methods model scope needs from the main process's allowlist. */
export const REQUIRED_MAIN_METHODS: readonly HostMethod[] = [
  "model.scope.apply",
  "model.scope.toggle",
];

/**
 * Whether the loaded `AppInfo` says main accepts `method`. Before `AppInfo`
 * arrives (`null`) the answer is "unknown, let the call through": a real old
 * main is then classified from the error by `toggleModelScope`, so a slow
 * `getAppInfo` cannot disable the star with a false banner.
 */
export function mainSupports(info: AppInfo | null, method: HostMethod): boolean {
  if (!info) return true;
  return Array.isArray(info.hostMethods) && info.hostMethods.includes(method);
}

/** The main-process side of the old-main failure (thrown by `src/main/ipc.ts`). */
function isMainUnsupportedScopeError(message: string): boolean {
  return /unsupported host method model\.scope\.(?:apply|toggle)/i.test(message);
}

/** The banner message for a loaded `AppInfo` that predates model scope. */
export function mainOutdatedMessage(info: AppInfo | null): string | null {
  if (!info) return null;
  return REQUIRED_MAIN_METHODS.some((method) => !mainSupports(info, method))
    ? MAIN_OUTDATED_MESSAGE
    : null;
}

/** True when a request failed because the live host predates the method. */
function isStaleHostError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return (
    /(?:not implemented yet|unknown method): (?:commands\.complete|model\.scope\.(?:apply|toggle))/i.test(
      message,
    ) || /(?:the |changing the )?model scope is not supported/i.test(message)
  );
}

export interface FileCacheEntry {
  files: string[];
  root: string;
  truncated: boolean;
  fetchedAt: number;
}

/** What running a `/command` did (plan step 7). */
export interface CommandOutcome {
  /** False when the text was not a command at all. */
  handled: boolean;
  /** True when something was actually sent to the agent (or a host method ran). */
  sent: boolean;
  /**
   * Set when the command was a composer transformation instead of a normal
   * command dispatch (plan step 24). The caller returns it as the Send
   * disposition, so the generic command/template clear rules never run for a
   * refinement.
   */
  disposition?: ComposerSendDisposition;
}

/** One direct `commands.run` attempt. */
export type ExtensionCommandOutcome = "ran" | "missing" | "unavailable";

/** Which model/thinking dialog is open (plan step 8). */
export type PickerKind = "model" | "thinking";

/**
 * The visible state of an in-flight provider sign-in (plan step 9).
 *
 * `url`/`deviceCode` mirror what Pi reported; the URL has already been opened
 * in the system browser, and `prompt` is the `oi.request` the flow is blocked on
 * until `answerProviderLogin` responds.
 */
export interface ProviderLoginState {
  loginId: string;
  providerId: string;
  status: "running" | "done" | "error" | "cancelled";
  message: string | null;
  url: string | null;
  deviceCode: { userCode: string; verificationUri: string } | null;
  prompt: { id: string; prompt: ProviderAuthPrompt } | null;
}

/**
 * A package operation waiting for the user to acknowledge what it will run
 * (plan step 14). The dialog shows `source` verbatim; confirming echoes it back,
 * so the host refuses anything the user did not actually see.
 */
export interface PackageConsentRequest {
  kind: "install" | "update";
  /** The normalised source, exactly as the dialog shows it. */
  source: string;
  /** The package name for the heading (`*` for update-all). */
  name: string;
  scope: PackageScope;
  cwd: string | null;
  /**
   * Set when this install is an integration's package (plan step 19), so a
   * successful run can be recorded in app state. The dialog is unchanged.
   */
  integration?: "office";
}

function bridge(): Window["pi"] | undefined {
  if (typeof window === "undefined" || !window.pi) return undefined;
  // One wrapper per preload bridge: every host response resolves its BlobRef.
  return wrapBridgeWithBlobResolution(window.pi);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The host's typed error code, when it carried one. */
function errorCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code.length > 0 ? code : null;
}

/**
 * Drops the update entries a successful mutation just made obsolete.
 *
 * `null` means "every package" (update-all, or a removal whose source we no
 * longer have); otherwise the entry whose identity matches — the identity
 * ignores the version, so pinning `npm:foo` also clears `npm:foo@1.2.3`.
 */
function dropPackageUpdates(
  updates: PackageUpdateSummary[],
  source: string | null,
): PackageUpdateSummary[] {
  if (source === null) return [];
  const identity = packageUpdateIdentity({ source });
  return updates.filter((entry) => packageUpdateIdentity(entry) !== identity);
}

/**
 * The app-owned offers that describe the current state. There is deliberately no
 * stored copy: every surface renders this derivation, so an offer row cannot
 * outlive the condition it reports (see `offerNotifications`).
 */
function currentOffers(state: {
  prefsLoaded: boolean;
  prefs: UiPrefs;
  update: UpdateState | null;
  packageUpdates: PackageUpdateSummary[];
  packageUpdatesCheckedAt: number | null;
}): AppNotification[] {
  return offerNotifications({
    prefsLoaded: state.prefsLoaded,
    prefs: state.prefs.notifications,
    update: state.update,
    packageUpdates: state.packageUpdates,
    packageUpdatesCheckedAt: state.packageUpdatesCheckedAt,
    dismissedVersion: state.prefs.updates.dismissedVersion,
    dismissedSignature: state.prefs.packages.dismissedSignature,
  });
}

/** True for the main process's "this tab is asleep" refusal. */
function isSessionAsleepError(error: unknown): boolean {
  return errorMessage(error).includes(SESSION_ASLEEP_MESSAGE);
}

/**
 * One wording for every path that clears the queue: the user only gets their
 * own texts back, so report how many extension-owned turns were discarded
 * (never the prompt itself).
 */
function discardedQueueHint(dropped: number): string {
  return `Discarded ${dropped} queued extension ${dropped === 1 ? "turn" : "turns"}.`;
}

const STALE_EXTENSION_CONTEXT = "This extension ctx is stale after session replacement or reload.";

/** Repeat presses inside this window are one interrupt, not two (plan step 22). */
export const INTERRUPT_DEDUPE_MS = 400;
/** How long the renderer waits for `tui.input` before treating it as unconsumed. */
export const INTERRUPT_TIMEOUT_MS = 400;
/** Last accepted interrupt per tab, for the dedupe window. */
const lastInterruptAt = new Map<string, number>();

/**
 * Resolves with `promise`, or with `fallback` once `ms` elapses. The Escape
 * path must never hang: an unanswered host falls through to the normal stop.
 */
function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(fallback);
    }, ms);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

/** The SDK's expected invalidation error, not a new extension bug. */
function isStaleExtensionContextError(entry: SessionEventEntry): boolean {
  if (entry.event !== "extension_error") return false;
  const payload = entry.payload as { error?: unknown } | undefined;
  return typeof payload?.error === "string" && payload.error.includes(STALE_EXTENSION_CONTEXT);
}

/** Drops every extension-owned fact for a tab before its replacement attaches. */
function clearTabSessionUi(state: AppStateShape, tabId: string): Partial<AppStateShape> {
  // The composer fencing belongs to the outgoing host/UI binding: retire it so
  // a delayed frame from that binding cannot replay its text, and reset the
  // applied mark so the replacement host's sequence starts from its own 1.
  retireEditorBinding(tabId, appliedEditorCommand.get(tabId)?.binding ?? null);
  retireEditorBinding(tabId, state.extensionUi[tabId]?.editor?.binding ?? null);
  appliedEditorCommand.delete(tabId);
  const drop = <T>(record: Record<string, T>): Record<string, T> => {
    const next = { ...record };
    delete next[tabId];
    return next;
  };
  return {
    extensionUi: drop(state.extensionUi),
    contributions: drop(state.contributions),
    contributionActions: drop(state.contributionActions),
    tuiSurfaces: drop(state.tuiSurfaces),
    toolsExpanded: drop(state.toolsExpanded),
    staleHosts: drop(state.staleHosts),
    dialogAttention: drop(state.dialogAttention),
    extensionDialogs: state.extensionDialogs.filter((dialog) => dialog.tabId !== tabId),
  };
}

/**
 * Fencing for extension-UI/contribution reads.
 *
 * Every load, every pushed state frame and every lifecycle reset advances the
 * tab's token. A response may only be applied when its captured token is still
 * current, so a delayed `oi.state`/`contributions.state` (or its catch) can
 * never overwrite a newer push, a newer load, or resurrect a closed/rebound tab.
 * Wall-clock timestamps and owner revisions are not used here: a full snapshot
 * can legitimately remove owners, and a restarted host resets its counters.
 */
let contributionReadSeq = 0;
const contributionReadTokens = new Map<string, number>();
let tuiReadSeq = 0;
const tuiReadTokens = new Map<string, number>();

function beginContributionRead(tabId: string): number {
  contributionReadSeq += 1;
  contributionReadTokens.set(tabId, contributionReadSeq);
  return contributionReadSeq;
}

function contributionReadIsCurrent(tabId: string, token: number): boolean {
  return (contributionReadTokens.get(tabId) ?? 0) === token;
}

/** Invalidates in-flight reads for a tab (push, rebind, restart, close). */
function invalidateContributionReads(tabId: string): void {
  beginContributionRead(tabId);
}

/** Clears a tab's extension UI while invalidating any read still in flight. */
function resetTabExtensionUi(tabId: string): Partial<AppStateShape> {
  invalidateContributionReads(tabId);
  return clearTabSessionUi(useAppStore.getState(), tabId);
}

/** One tab's registered extension shortcuts. */
export interface ShortcutTabState {
  shortcuts: ShortcutsSnapshot;
  loaded: boolean;
  busy: boolean;
  error: string | null;
}

/**
 * Fencing for `shortcuts.list` reads, per tab. A response may only be written
 * when its tab token is still current, so a slow list for a background pane
 * cannot overwrite a newer load (or a closed tab's cleared state).
 */
let shortcutReadSeq = 0;
const shortcutReadTokens = new Map<string, number>();

function beginShortcutRead(tabId: string): number {
  shortcutReadSeq += 1;
  shortcutReadTokens.set(tabId, shortcutReadSeq);
  return shortcutReadSeq;
}

function shortcutReadIsCurrent(tabId: string, token: number): boolean {
  return (shortcutReadTokens.get(tabId) ?? 0) === token;
}

/** Drops a tab's shortcut registration and invalidates reads in flight. */
function dropTabShortcuts(tabId: string): void {
  beginShortcutRead(tabId);
}

/** Writes one tab's list and, when it is the focused tab, its projection. */
function writeShortcutState(
  state: AppStateShape,
  tabId: string,
  next: ShortcutTabState,
): Partial<AppStateShape> {
  const shortcutStates = { ...state.shortcutStates, [tabId]: next };
  if (state.activeTabId !== tabId) return { shortcutStates };
  return {
    shortcutStates,
    shortcuts: next.shortcuts,
    shortcutsLoaded: next.loaded,
    shortcutsBusy: next.busy,
    shortcutsError: next.error,
    shortcutsTabId: tabId,
  };
}

/** Electron wraps a rejected `ipcRenderer.invoke` in this prefix. */
const REMOTE_ERROR_PREFIX = /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/;

/** The message a user should read, without Electron's IPC wrapper. */
function userFacingError(error: unknown): string {
  return errorMessage(error).replace(REMOTE_ERROR_PREFIX, "");
}

/**
 * One `contributions.run` verdict.
 *
 * `ran:true` is an *acknowledged invocation*, not a mode change: a handler can
 * throw (`error` present) or refuse internally. Only an acknowledgement with no
 * reported error counts as a successful request; everything else is reported
 * and never replayed.
 */
function parseContributionRunResult(value: unknown): { ok: boolean; reason: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, reason: "The host did not confirm the action." };
  }
  const record = value as Record<string, unknown>;
  const error =
    typeof record.error === "string" && record.error.trim().length > 0
      ? record.error.trim().slice(0, 400)
      : undefined;
  if (record.ran === true && error === undefined) {
    return { ok: true, reason: "" };
  }
  if (error !== undefined) return { ok: false, reason: error };
  if (record.ran === false) return { ok: false, reason: "The host refused the action." };
  return { ok: false, reason: "The host returned an unexpected action result." };
}

/** One sentence for the toast and the transient hint. */
function officeControlMessage(
  result: OfficeBridgeControlResult,
  action: "connect" | "close" | "restart",
): string {
  if (!result.ok) return result.message ?? `Office bridge action failed (${result.reason}).`;
  if (action === "close" || result.reason === "closed" || result.reason === "not-connected") {
    return "Office bridge is off.";
  }
  if (action === "restart") return "Office bridge restarted.";
  if (result.reason === "already-connected") {
    return "Office bridge is already connected in this session.";
  }
  return "Office bridge connected.";
}

/** Element-wise comparison for the small string lists the host reports. */
function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

/**
 * Turns a `settings.*` snapshot into the store slice it updates, so every
 * settings action records the file mtimes for external-edit detection the same
 * way (plan step 12).
 */
function settingsStateFrom(snapshot: SettingsSnapshot, cwd: string | null): Partial<AppStateShape> {
  return {
    settingsCwd: cwd,
    settings: snapshot.settings,
    settingsErrors: snapshot.errors ?? [],
    settingsFiles: snapshot.files,
    settingsProjectTrusted: snapshot.projectTrusted,
    settingsMtimes: {
      global: snapshot.files.global.mtimeMs,
      project: snapshot.files.project.mtimeMs,
    },
    settingsLoaded: true,
    settingsBusy: false,
    settingsError: null,
    settingsExternalEdit: false,
  };
}

/** Returns a copy of a record without one key (used to clear an inspection error). */
function omitKey<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record };
  delete next[key];
  return next;
}

/**
 * Host events that belong to the extension UI rather than the transcript (plan
 * step 16). `extension_error` is deliberately absent: it renders as a notice.
 */
const EXTENSION_UI_EVENTS = new Set<string>([
  EXTENSION_UI_REQUEST_EVENT,
  EXTENSION_UI_CANCEL_EVENT,
  EXTENSION_UI_STATE_EVENT,
  // `oi.notify` is deliberately absent: command output is transcript content
  // (2026-10-24 command parity plan). `handleExtensionUiEvent` still archives it
  // and toasts warnings/errors.
  EXTENSION_UI_THEME_EVENT,
  SESSION_SHUTDOWN_REQUEST_EVENT,
  // The extension TUI surface (plan step 17) is rendered by its own component,
  // never by the transcript reducer.
  TUI_STATE_EVENT,
]);

/** The per-tab identity used to suppress a repeated toast. */
function notificationCooldownKey(notification: AppNotification): string {
  return `${notification.tabId ?? "app"}\u0000${notification.type}\u0000${normalizeNotificationText(
    notification.message,
  )}`;
}

/**
 * The draft that belongs to the user for a tab. While a history preview is on
 * screen the stashed draft wins: a recall is a view, never the user's unfinished
 * prompt (2026-11-07 prompt-history plan, D7).
 */
function liveDraftOf(state: AppStateShape, tabId: string): string {
  return state.historyBrowse[tabId]?.draftText ?? state.prefs.drafts[tabId] ?? "";
}

/** The whole draft map with every browsing tab's stashed draft substituted. */
function draftsForPersist(state: AppStateShape): Record<string, string> {
  const drafts = { ...state.prefs.drafts };
  for (const [tabId, browse] of Object.entries(state.historyBrowse)) {
    drafts[tabId] = browse.draftText;
  }
  return drafts;
}

/**
 * A tab's live composer draft record. A tab that never wrote one starts from
 * its persisted text, so a restored draft still has a revision to bump from.
 */
export function composerDraftFor(state: AppStateShape, tabId: string): ComposerDraftState {
  return state.composerDrafts[tabId] ?? createComposerDraft(state.prefs.drafts[tabId] ?? "");
}

/**
 * The destination map a commit-draft owner writes into. A tab and the project
 * fallback are different owners, so their records are never merged.
 */
function commitDraftDestinationMap(
  state: AppStateShape,
  owner: CommitDraftOwner,
): Record<string, ComposerDraftState> | undefined {
  return owner.kind === "tab" ? state.commitDrafts[owner.tabId] : state.commitDraftFallback;
}

/**
 * The destination map a commit-generation owner writes into. It is the same
 * bucket shape as the drafts: a tab and the project fallback are different
 * owners, and so are two tabs sharing a repo.
 */
function commitGenerationDestinationMap(
  state: AppStateShape,
  owner: CommitDraftOwner,
): Record<string, CommitGenerationState> | undefined {
  return owner.kind === "tab"
    ? state.commitGeneration[owner.tabId]
    : state.commitGenerationFallback;
}

/** The generation state one owner currently holds, if any. */
function commitGenerationForOwner(
  state: AppStateShape,
  owner: CommitDraftOwner,
): CommitGenerationState | undefined {
  return commitGenerationDestinationMap(state, owner)?.[owner.destination];
}

/** Writes one owner's generation state into its own bucket. */
function storeCommitGeneration(owner: CommitDraftOwner, next: CommitGenerationState): void {
  const state = useAppStore.getState();
  const current = commitGenerationDestinationMap(state, owner);
  const map = boundCommitGenerations({ ...(current ?? {}), [owner.destination]: next });
  if (owner.kind === "tab") {
    useAppStore.setState({ commitGeneration: { ...state.commitGeneration, [owner.tabId]: map } });
    return;
  }
  useAppStore.setState({ commitGenerationFallback: map });
}

/**
 * Reserves or stores one owner's run, guarded by the tab lifetime. A retired or
 * closing tab can neither start a new run nor have one written into it.
 */
function writeCommitGeneration(owner: CommitDraftOwner, next: CommitGenerationState): void {
  if (owner.kind === "tab" && !tabLifetimeIsLive(owner.tabId)) return;
  storeCommitGeneration(owner, next);
}

/**
 * Settles one reserved request. A cancellation, a newer run, or a closed /
 * reused tab is not this attempt's to update: the returned `false` tells the
 * caller to drop the result silently instead of reporting it.
 *
 * The lifetime check runs first because a failed close invalidates the token
 * but leaves the tab and its record in place. In that window the reply still
 * belongs to this exact request, so a matching record is released to idle
 * rather than left "running" with no reply left to settle it. A pruned record
 * is never recreated, and a reused owner's newer request id is left alone.
 */
function settleCommitGeneration(
  owner: CommitDraftOwner,
  requestId: string,
  lifetime: number | undefined,
  next: CommitGenerationState,
): boolean {
  if (owner.kind === "tab") {
    if (lifetime === undefined || !tabLifetimeIsCurrent(owner.tabId, lifetime)) {
      releaseCommitGenerationRequest(owner, requestId);
      return false;
    }
  }
  const current = commitGenerationForOwner(useAppStore.getState(), owner);
  if (current?.phase !== "running" || current.requestId !== requestId) return false;
  storeCommitGeneration(owner, next);
  return true;
}

/**
 * Clears one owner's record when it still describes exactly this request. It
 * reads the existing bucket first, so a closed tab's pruned map is not
 * resurrected and a reused tab id's newer run is untouched.
 */
function releaseCommitGenerationRequest(owner: CommitDraftOwner, requestId: string): void {
  const current = commitGenerationForOwner(useAppStore.getState(), owner);
  if (current?.phase !== "running" || current.requestId !== requestId) return;
  storeCommitGeneration(owner, { ...IDLE_COMMIT_GENERATION });
}

/**
 * Clears a request the user cancelled. It deliberately does not require the tab
 * to still be live: a failed close invalidates the lifetime but leaves the tab
 * (and its Cancel affordance) in place, so the run must still leave "running".
 * The request-id CAS keeps a newer run's state intact.
 */
function invalidateCommitGeneration(owner: CommitDraftOwner, requestId: string): void {
  const current = commitGenerationForOwner(useAppStore.getState(), owner);
  if (current?.phase !== "running" || current.requestId !== requestId) return;
  storeCommitGeneration(owner, { ...IDLE_COMMIT_GENERATION });
}

/**
 * The session binding a composer operation belongs to (plan step 20). The
 * renderer knows the live session id and attachment epoch; the binding id and
 * host generation are local identity, because the host fences on session and
 * epoch and the reducer only compares bindings for equality.
 */
/**
 * Whether a tab currently has a host a *passive* read may address (plan step
 * 29).
 *
 * A contribution refresh or an operation-status reconciliation is not a user
 * wake: main deliberately refuses those reads for a stopped tab
 * (`SESSION_ASLEEP_MESSAGE`) so a status effect cannot undo an idle/RSS
 * recycle. Checking here first keeps the renderer from spending a round trip on
 * a request that must fail, and keeps the last valid snapshot instead of an
 * error. `starting` is allowed: an open already in flight may become readable
 * and main waits for that open rather than starting another one.
 */
function tabHostReadable(state: AppStateShape, tabId: string): boolean {
  const tab = state.tabs.find((entry) => entry.id === tabId);
  if (!tab || !isHostBackedTab(tab.kind)) return false;
  return tab.status === "idle" || tab.status === "running" || tab.status === "starting";
}

/**
 * The one host-owned binding for a tab (prompt-refinement follow-up).
 *
 * The renderer must never synthesize identity: the host mints the canonical
 * binding (session id, epoch, unpredictable binding id, host generation) and
 * publishes it on `SessionSnapshot.composerTransform`, which the extension
 * receives on the same capability hello. An unbound/old host has no block here,
 * so the caller refuses with an actionable message instead of inventing a
 * `tab:<id>` value the extension could never accept.
 */
/** The publishers whose published `checked` flag Desktop does not honour. */
const COMPOSER_PROJECTION_OPTIONS = { nonArmingOwnerIds: [WORKFLOW_OWNER_ID] } as const;

function composerBindingFor(state: AppStateShape, tabId: string): ComposerTransformBinding | null {
  const identity = state.sessionStates[tabId] as
    { sessionId?: string | null; composerTransform?: unknown } | undefined;
  const sessionId = typeof identity?.sessionId === "string" ? identity.sessionId : null;
  if (!sessionId) return null;
  const parsed = parseComposerTransformSessionBlock(identity?.composerTransform);
  if (!parsed.ok) return null;
  // A block for another session (a stale frame that lost its tab fence) never
  // authorizes an operation in this tab.
  if (parsed.value.binding.sessionId !== sessionId) return null;
  return parsed.value.binding;
}

/**
 * The live operation state for one tab: stored arm/operation decisions overlaid
 * with the projection of the current contribution snapshot. The projection is
 * never stored, so a withdrawn or republished control is seen immediately and
 * a stale descriptor cannot look applicable.
 */
export function composerOperationStateFor(
  state: AppStateShape,
  tabId: string,
): ComposerTabOperationState {
  const record = state.composerOperations[tabId] ?? EMPTY_COMPOSER_TAB_OPERATION_STATE;
  const binding = composerBindingFor(state, tabId) ?? record.binding;
  return {
    ...record,
    projection: projectComposerControls(state.contributions[tabId], COMPOSER_PROJECTION_OPTIONS),
    binding,
  };
}

/** What the composer may show/route right now for one tab. */
export function composerOperationDerivedFor(
  state: AppStateShape,
  tabId: string,
): ComposerOperationDerived {
  return deriveComposerOperation(composerOperationStateFor(state, tabId));
}

/**
 * The operation that currently owns Esc/Stop for a tab (parity plan row 22).
 *
 * `starting`, `running` and `awaiting-input` are live work: Esc/Stop must reach
 * them first. `candidate`, `applied` and every failure/terminal state do not —
 * a ready result waits for the user's apply decision instead of being cancelled
 * by a stray key.
 */
export function liveComposerOperationFor(
  state: AppStateShape,
  tabId: string,
): ComposerOperationRecord | undefined {
  const operation = state.composerOperations[tabId]?.operation;
  if (!operation) return undefined;
  // A candidate no longer has a user-facing result surface, so it must remain
  // cancellable by Esc/Stop like any live work. Settlement normally resolves it
  // in the same turn; this covers the frame/render race.
  return operation.status === "starting" ||
    operation.status === "running" ||
    operation.status === "awaiting-input" ||
    operation.status === "candidate"
    ? operation
    : undefined;
}

/**
 * True while the canonical Workflow refinement owns this tab's composer.
 *
 * Derived from the reduced operation (not from a visible progress row), so it
 * survives the questionnaire dock replacing the composer and it releases as
 * soon as the operation settles. Used by the narrow second-Send rule: Desktop
 * has no delayed-send queue, so an ordinary prompt/file Send while refinement
 * is live is refused instead of consuming the draft the result must replace.
 */
export function workflowRefinementLive(state: AppStateShape, tabId: string): boolean {
  const operation = liveComposerOperationFor(state, tabId);
  return operation !== undefined && operation.ownerId === WORKFLOW_OWNER_ID;
}

/** The exact notice the second-Send rule shows next to the composer. */
export const WORKFLOW_REFINEMENT_BUSY_NOTICE =
  "Refinement is in progress. Wait for it to finish or cancel it before sending.";

/** The notice for a refinement requested while managed files are selected. */
export const WORKFLOW_REFINEMENT_FILES_NOTICE =
  "Remove the selected files before refining — refinement only rewrites the prompt text.";

/** Exact cancellation wording required by the terminal-parity contract. */
export const REFINEMENT_CANCELLED_RESTORED_NOTICE =
  "the prompt refinement was cancelled. Your original prompt was restored in the composer; nothing was sent or run.";
export const REFINEMENT_CANCELLED_UNTOUCHED_NOTICE =
  "the prompt refinement was cancelled. Your current draft was left untouched; nothing was sent or run.";
export const REFINEMENT_CONFLICT_NOTICE =
  "The draft changed while it was being refined. The refined prompt was not inserted; your newer draft was left untouched.";
export const REFINEMENT_FILES_DURING_NOTICE =
  "Files were selected while this prompt was being refined. The refined prompt was not inserted; remove the files and refine again.";

/**
 * One cancel request in flight per tab/request. A repeated Esc or a second
 * click while the first cancel is pending is consumed without sending a second
 * `composer.cancel`, so exactly one cleanup runs.
 */
const composerCancelInFlight = new Set<string>();

/**
 * Requests the user cancelled BEFORE the started receipt named the host
 * operation. The local record is already terminal, so the late receipt must not
 * revive it: the fence remembers the request until the receipt (or a reconcile
 * read) is observed, then the host job is cancelled by its now-known id.
 * Bounded so a pathological stream cannot grow it.
 */
const composerCancelledBeforeReceipt = new Set<string>();
const COMPOSER_CANCELLED_FENCE_LIMIT = 64;

function composerRequestKey(tabId: string, requestId: string): string {
  return `${tabId}\u0000${requestId}`;
}

function fenceComposerRequestCancelled(tabId: string, requestId: string): void {
  const key = composerRequestKey(tabId, requestId);
  composerCancelledBeforeReceipt.delete(key);
  composerCancelledBeforeReceipt.add(key);
  while (composerCancelledBeforeReceipt.size > COMPOSER_CANCELLED_FENCE_LIMIT) {
    const oldest = composerCancelledBeforeReceipt.values().next().value;
    if (typeof oldest !== "string") break;
    composerCancelledBeforeReceipt.delete(oldest);
  }
}

/** True while the fence holds this request (a cancelled-before-receipt start). */
function composerRequestCancelled(tabId: string, requestId: string): boolean {
  return composerCancelledBeforeReceipt.has(composerRequestKey(tabId, requestId));
}

function releaseComposerCancelledFence(tabId: string, requestId: string): boolean {
  return composerCancelledBeforeReceipt.delete(composerRequestKey(tabId, requestId));
}

/**
 * How many queued rows belong to the user — the composer guard's count.
 *
 * Only the rows the pending-queue panel can show and clear count here: an
 * `"extension"` row was injected by an extension for its own turn, so refusing
 * a refinement over it would name a message the user cannot see or clear.
 * Everything else counts as the user's: a missing origin, a legacy bare-string
 * payload and an unannotated host frame all fail open to `"user"` (the shared
 * reader's default), which keeps a legacy host's behaviour unchanged.
 *
 * Both guard consumers read this count: `composerSendRoute` → `planComposerSend`
 * ("Clear the queued messages before refining this draft.") and
 * `composerCommandTransformRouteFor` → `planComposerCommandTransform`
 * ("Clear the queued messages before refining.").
 */
function queuedComposerMessages(state: AppStateShape, tabId: string): number {
  const queue = state.transcripts[tabId]?.queue;
  if (!queue) return 0;
  return [...queue.steering, ...queue.followUp].filter((row) => row.origin !== "extension").length;
}

/** Narrow a host `sourceInfo` to the identity fields Desktop compares. */
function sourceIdentityOf(value: unknown): { path: string; source: string } | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const path = typeof record.path === "string" ? record.path : "";
  const source = typeof record.source === "string" ? record.source : "";
  if (path.length === 0 || source.length === 0) return null;
  return { path, source };
}

/**
 * Provenance flags for the built-in refinement command.
 *
 * The only proof that a typed `/prompt` is the canonical Workflow entrance is
 * exact live source identity: the host resolves the winning registration and
 * verifies the publisher's control, its same-owner actions and both commands.
 * The renderer consumes that verdict; it never classifies by label, basename or
 * command name alone.
 *
 * A compatible installed publisher therefore routes exactly like the builtin.
 * A typed `/prompt` from another extension (or a collision suffix) keeps its
 * own handler, and the builtin with no usable target is refused instead of being
 * dispatched through the legacy editor path.
 */
function workflowRefineCommandFlags(
  state: AppStateShape,
  tabId: string,
  resolution: { name: string; source?: string; sourceInfo?: unknown },
  controls: readonly ComposerControlDescriptor[],
): { unsupported: boolean; foreign: boolean } {
  if (resolution.source !== "extension" || resolution.name !== WORKFLOW_PUBLIC_COMMAND) {
    return { unsupported: false, foreign: false };
  }
  if (!state.contributions[tabId]?.owners.some((owner) => owner.ownerId === WORKFLOW_OWNER_ID)) {
    return { unsupported: false, foreign: false };
  }

  const provenance = state.refinementProvenance[tabId];
  const control = controls.find((entry) => entry.ownerId === WORKFLOW_OWNER_ID);
  const typed = sourceIdentityOf(resolution.sourceInfo);
  const canonical = provenance?.publicSource
    ? { path: provenance.publicSource.path, source: provenance.publicSource.source }
    : null;
  const sameSource =
    canonical !== null &&
    canonical.path !== null &&
    canonical.source !== null &&
    typed !== null &&
    typed.path === canonical.path &&
    typed.source === canonical.source;

  if (provenance?.compatible === true && sameSource) {
    return { unsupported: false, foreign: false };
  }

  if (!control) {
    // No live control to borrow: only the built-in identity is refused here.
    // Any other `/prompt` keeps its own handler.
    const builtin = provenance
      ? provenance.builtin
      : resolveWorkflowRefinementSource({ sourceInfo: resolution.sourceInfo }).builtin;
    return { unsupported: builtin, foreign: !builtin };
  }

  if (canonical !== null) {
    // The publisher has a control but this exact command is (or is not) its
    // declared transform entrance.
    return sameSource
      ? { unsupported: true, foreign: false }
      : { unsupported: false, foreign: true };
  }

  // An older host sends no extended provenance: keep the pre-existing rule so
  // its behaviour does not change.
  const negotiated = matchComposerTransformCommand(controls, WORKFLOW_PUBLIC_COMMAND).some(
    (entry) => entry.ownerId === WORKFLOW_OWNER_ID,
  );
  const builtin = resolveWorkflowRefinementSource({ sourceInfo: resolution.sourceInfo }).builtin;
  return { unsupported: builtin && !negotiated, foreign: !builtin };
}

/**
 * The typed-command transform decision for one resolved `/command`
 * (plan step 24). A read of the live store only: it never clears the draft,
 * remembers history or starts work, so a refusal leaves everything editable.
 */
function composerCommandTransformRouteFor(
  state: AppStateShape,
  tabId: string,
  resolution: { name: string; argument: string; source?: string; sourceInfo?: unknown },
): ComposerCommandTransformRoute {
  const tab = state.tabs.find((entry) => entry.id === tabId);
  const bashRunning =
    (state.sessionStates[tabId] as { bashRunning?: boolean } | undefined)?.bashRunning === true;
  const controls = composerOperationStateFor(state, tabId).projection.controls;
  const refineFlags = workflowRefineCommandFlags(state, tabId, resolution, controls);
  return planComposerCommandTransform({
    name: resolution.name,
    argument: resolution.argument,
    source: resolution.source,
    unsupportedRefineCommand: refineFlags.unsupported,
    foreignRefineCommand: refineFlags.foreign,
    controls,
    operation: composerOperationDerivedFor(state, tabId),
    running: tab?.status === "running",
    bashRunning,
    inputLocked: contributionInputLocked(state.contributions[tabId]),
    queued: queuedComposerMessages(state, tabId) > 0,
  });
}

/**
 * Adopts a whole `prefs.drafts` map that arrived out of band (startup hydration,
 * a `prefs.set` echo). The visible text is the persisted one; an existing
 * record whose text differs takes the new text as a content revision, so a
 * snapshot taken before the replacement cannot apply over it.
 */
function syncDraftRecords(
  state: AppStateShape,
  drafts: Record<string, string>,
): Record<string, ComposerDraftState> | null {
  let next: Record<string, ComposerDraftState> | null = null;
  for (const [tabId, record] of Object.entries(state.composerDrafts)) {
    const text = drafts[tabId] ?? "";
    if (record.text === text) continue;
    next = next ?? { ...state.composerDrafts };
    next[tabId] = withDraftText(record, text);
  }
  return next;
}

/**
 * Writes the composer's visible text: state, the debounced prefs persist and
 * the host mirror. It never touches prompt-history state. The public `setDraft`
 * exits a history browse first (pi-tui's `setText`), while `historyStep` writes
 * a preview through here (pi-tui's `setTextInternal`).
 */
function writeComposerDraft(tabId: string, text: string): void {
  const current = useAppStore.getState();
  const drafts = { ...current.prefs.drafts, [tabId]: text };
  // One state transition: the visible text and the revisioned draft record can
  // never disagree, and a content change (typing, mentions, a host edit, a
  // history preview) mints the next monotonic revision.
  // Compare against the stored record, not the lazy `composerDraftFor`
  // fallback: the first explicit write (an empty clear included) must
  // materialize a record so it takes precedence over later saved text, while a
  // repeated identical write to an existing record stays a no-op.
  const stored = current.composerDrafts[tabId];
  const nextDraft = withDraftText(stored ?? createComposerDraft(), text);
  const composerDrafts =
    nextDraft === stored
      ? current.composerDrafts
      : { ...current.composerDrafts, [tabId]: nextDraft };
  useAppStore.setState({ prefs: { ...current.prefs, drafts }, composerDrafts });
  if (draftPersistTimer) clearTimeout(draftPersistTimer);
  draftPersistTimer = setTimeout(() => {
    draftPersistTimer = null;
    // A preview is on screen during a history walk; persist the stashed draft,
    // not the recalled prompt the user is only looking at.
    void bridge()?.prefs.set({ drafts: draftsForPersist(useAppStore.getState()) });
  }, DRAFT_PERSIST_DELAY_MS);
  // Mirror the composer back to the host so `ctx.ui.getEditorText()` is
  // truthful (plan step 16). Debounced per tab, never per keystroke.
  const pending = editorTextTimers.get(tabId);
  if (pending) clearTimeout(pending);
  editorTextTimers.set(
    tabId,
    setTimeout(() => {
      editorTextTimers.delete(tabId);
      // The host's `getEditorText()` must see the body, not the marker
      // (plan step 20, D15: the textarea is the display) and, while browsing, it
      // must see the stashed draft rather than the preview.
      const state = useAppStore.getState();
      state.reportEditorText(tabId, state.expandPastes(tabId, liveDraftOf(state, tabId)));
    }, EDITOR_TEXT_DELAY_MS),
  );
}

/**
 * Flushes a draft write through the ordinary preferences path (plan step 19).
 * A successful operation must not sit behind the typing debounce: the text is
 * persisted now, the pending timer is coalesced, and the host mirror is told
 * immediately so a following `getEditorText()` cannot return the old draft.
 */
function flushDraftPersistence(state: AppStateShape, tabId: string, text: string): void {
  if (draftPersistTimer) {
    clearTimeout(draftPersistTimer);
    draftPersistTimer = null;
  }
  void bridge()?.prefs.set({ drafts: draftsForPersist(state) });
  const pending = editorTextTimers.get(tabId);
  if (pending) {
    clearTimeout(pending);
    editorTextTimers.delete(tabId);
  }
  state.reportEditorText(tabId, state.expandPastes(tabId, text));
}

/**
 * The one CAS apply path (plan step 19): automatic apply passes the capture it
 * started from, an explicit replacement passes the revision the user confirmed.
 * Both re-read the live record immediately before comparing, and a successful
 * apply commits the text, the kept attachments, the receipt and the caret
 * request in one state transition before flushing preferences.
 */
function applyDraftCandidateToTab(
  tabId: string,
  base: DraftApplyBase,
  candidate: DraftCandidateText,
): DraftApplyStoreResult {
  const state = useAppStore.getState();
  if (!state.tabs.some((tab) => tab.id === tabId)) {
    return { status: "refused", reason: "closed-tab", draft: null };
  }
  const outcome = evaluateDraftCandidate({
    draft: composerDraftFor(state, tabId),
    base,
    candidate,
    receipts: state.composerApplyReceipts[tabId] ?? [],
    appliedAt: Date.now(),
  });
  if (outcome.status !== "applied") return outcome;

  const receipts = recordDraftApplyReceipt(
    state.composerApplyReceipts[tabId] ?? [],
    outcome.receipt,
  );
  const token = (state.composerCaretRequests[tabId]?.token ?? 0) + 1;
  // A replacement is a real write: leave a history preview first, so the
  // persisted/visible draft is the candidate and not the recalled prompt.
  const historyBrowse = state.historyBrowse[tabId]
    ? omitKey(state.historyBrowse, tabId)
    : state.historyBrowse;
  const next: Pick<
    AppStateShape,
    "prefs" | "composerDrafts" | "composerApplyReceipts" | "composerCaretRequests" | "historyBrowse"
  > = {
    prefs: { ...state.prefs, drafts: { ...state.prefs.drafts, [tabId]: outcome.draft.text } },
    composerDrafts: { ...state.composerDrafts, [tabId]: outcome.draft },
    composerApplyReceipts: { ...state.composerApplyReceipts, [tabId]: receipts },
    composerCaretRequests: {
      ...state.composerCaretRequests,
      [tabId]: { token, text: outcome.draft.text, caret: outcome.caret },
    },
    historyBrowse,
  };
  useAppStore.setState(next);
  flushDraftPersistence(useAppStore.getState(), tabId, outcome.draft.text);
  return outcome;
}

/** The captured base, or undefined when the operation has no trustworthy base. */
function operationBaseFor(
  operation: ComposerOperationRecord | null | undefined,
): DraftApplyBase | undefined {
  if (!operation) return undefined;
  if (!Number.isInteger(operation.baseRevision) || operation.baseRevision <= 0) return undefined;
  if (operation.baseAttachmentRevision === undefined) return undefined;
  return {
    revision: operation.baseRevision,
    attachmentRevision: operation.baseAttachmentRevision,
  };
}

function operationIsLive(operation: ComposerOperationRecord | null | undefined): boolean {
  return (
    operation !== undefined &&
    operation !== null &&
    (operation.status === "starting" ||
      operation.status === "running" ||
      operation.status === "awaiting-input")
  );
}

/**
 * Restores the original prompt through the same one-transition draft path a
 * candidate apply uses, but without an apply receipt. The pure helper refuses
 * to write over newer typing or attachments.
 */
function restoreDraftTextToTab(
  tabId: string,
  base: DraftApplyBase | undefined,
  originalText: string | undefined,
): DraftRestoreOutcome {
  const state = useAppStore.getState();
  const draft = composerDraftFor(state, tabId);
  if (!state.tabs.some((tab) => tab.id === tabId)) {
    return { status: "untouched", draft, reason: "stale-base" };
  }
  let outcome = restoreDraftAfterOperation(draft, base, originalText);
  // A typed `/prompt` deliberately clears the composer. If the operation ends
  // before anything new is typed, that empty draft is still ours to restore
  // even when a host echo advanced the revision.
  if (
    outcome.status !== "restored" &&
    draft.text.length === 0 &&
    typeof originalText === "string"
  ) {
    outcome = {
      status: "restored",
      draft: withDraftText(draft, originalText),
      restoredText: originalText,
    };
  }
  if (outcome.status !== "restored") return outcome;

  const token = (state.composerCaretRequests[tabId]?.token ?? 0) + 1;
  const historyBrowse = state.historyBrowse[tabId]
    ? omitKey(state.historyBrowse, tabId)
    : state.historyBrowse;
  useAppStore.setState({
    prefs: {
      ...state.prefs,
      drafts: { ...state.prefs.drafts, [tabId]: outcome.draft.text },
    },
    composerDrafts: { ...state.composerDrafts, [tabId]: outcome.draft },
    composerCaretRequests: {
      ...state.composerCaretRequests,
      [tabId]: { token, text: outcome.draft.text, caret: outcome.draft.text.length },
    },
    historyBrowse,
  });
  flushDraftPersistence(useAppStore.getState(), tabId, outcome.draft.text);
  return outcome;
}

/**
 * Settles one cancellation against the record captured before the frame was
 * reduced. The capture is the liveness gate: a host `cancelled` echo arrives
 * after the local record is already terminal and must not re-run the restore
 * (which would overwrite the required `restored` notice with `untouched`).
 */
function settleComposerCancellation(
  tabId: string,
  operation: ComposerOperationRecord | null | undefined,
  options: { sendHostCancel: boolean; keepNotice?: boolean } = { sendHostCancel: false },
): void {
  if (!operation) return;
  // A candidate is already settled by the normal path, but a host-initiated
  // cancel can race the candidate frame; it is still cancellable here.
  if (!operationIsLive(operation) && operation.status !== "candidate") return;
  const outcome = restoreDraftTextToTab(tabId, operationBaseFor(operation), operation.baseText);
  // Direct fallback for the typed `/prompt` clear: if the operation ended while
  // the composer is still empty, put the captured literal prompt back even when
  // a host echo advanced the revision.
  if (
    outcome.status !== "restored" &&
    typeof operation.baseText === "string" &&
    (useAppStore.getState().prefs.drafts[tabId] ?? "").length === 0
  ) {
    useAppStore.getState().setDraft(tabId, operation.baseText);
  }
  if (options.keepNotice !== true && operation?.conflict === undefined) {
    useAppStore
      .getState()
      .setComposerNotice(
        tabId,
        outcome.status === "restored"
          ? REFINEMENT_CANCELLED_RESTORED_NOTICE
          : REFINEMENT_CANCELLED_UNTOUCHED_NOTICE,
        "info",
      );
  }
  useAppStore.getState().applyComposerOperationEvent(tabId, { type: "cancel" });
  if (options.sendHostCancel && operation?.operationId !== undefined) {
    cancelHostComposerJob(tabId, operation, "cancelled by the user");
  }
}

/** Drops an unappliable candidate and settles the operation terminally. */
function dropComposerCandidate(
  tabId: string,
  operation: ComposerOperationRecord | null | undefined,
  message: string,
): void {
  if (!operation) return;
  cancelHostComposerJob(tabId, operation, message);
  useAppStore.getState().applyComposerOperationEvent(tabId, { type: "drop" });
  useAppStore.getState().setComposerNotice(tabId, message, "warn");
}

function appliedReceiptFor(
  tabId: string,
  operation: ComposerOperationRecord,
): ComposerAppliedReceipt | undefined {
  const receipts = useAppStore.getState().composerApplyReceipts[tabId] ?? [];
  return (
    receipts.find((receipt) => receipt.operationId === operation.operationId) ?? operation.applied
  );
}

/**
 * Applies one candidate directly against the captured base, before any
 * `candidate` state is dispatched. A candidate that cannot be applied is dropped
 * with a one-line notice; there is deliberately no result surface.
 */
function settleComposerCandidateFromHost(
  tabId: string,
  operation: ComposerOperationRecord | null | undefined,
  raw: Record<string, unknown>,
): void {
  const operationId = typeof raw.operationId === "string" ? raw.operationId : "";
  const candidateRevision = typeof raw.candidateRevision === "number" ? raw.candidateRevision : 0;
  const text = typeof raw.text === "string" ? raw.text : "";
  const acceptableStatus = operationIsLive(operation) || operation?.status === "candidate";
  if (
    !operation ||
    operation.operationId !== operationId ||
    !acceptableStatus ||
    candidateRevision <= 0 ||
    text.length === 0
  ) {
    return;
  }
  if (hasAttachmentDraft(tabId)) {
    dropComposerCandidate(tabId, operation, REFINEMENT_FILES_DURING_NOTICE);
    return;
  }
  const base = operationBaseFor(operation);
  if (!base) {
    dropComposerCandidate(tabId, operation, REFINEMENT_CONFLICT_NOTICE);
    return;
  }
  const outcome = applyDraftCandidateToTab(tabId, base, {
    operationId,
    candidateRevision,
    text,
  });
  if (outcome.status === "applied") {
    useAppStore.getState().applyComposerOperationEvent(tabId, {
      type: "applied",
      operationId,
      appliedRevision: candidateRevision,
      disposition: outcome.receipt.disposition,
      appliedAt: outcome.receipt.appliedAt,
    });
    void sendComposerAppliedReceipt(tabId, outcome.receipt);
    return;
  }
  if (outcome.status === "refused" && outcome.reason === "closed-tab") return;
  if (
    outcome.status === "refused" &&
    (outcome.reason === "duplicate" || outcome.reason === "already-applied")
  ) {
    const receipt = appliedReceiptFor(tabId, operation);
    if (receipt) {
      useAppStore.getState().applyComposerOperationEvent(tabId, {
        type: "applied",
        operationId: receipt.operationId,
        appliedRevision: receipt.appliedRevision,
        disposition: receipt.disposition,
        appliedAt: receipt.appliedAt,
      });
      return;
    }
  }
  const message =
    outcome.status === "refused" && outcome.reason === "stale-base"
      ? REFINEMENT_CONFLICT_NOTICE
      : "The refined prompt could not be inserted; your draft was left untouched.";
  dropComposerCandidate(tabId, operation, message);
}

/**
 * Sends the idempotent applied receipt for one settled operation (plan step
 * 19/22). The local applied transition happens first, so a lost acknowledgement
 * can never undo the text the user now has; reconciliation re-reads it through
 * `composer.status` in a later step.
 */
async function sendComposerAppliedReceipt(
  tabId: string,
  receipt: ComposerAppliedReceipt,
): Promise<void> {
  const state = useAppStore.getState();
  const operation = state.composerOperations[tabId]?.operation;
  if (!operation || operation.operationId !== receipt.operationId) return;
  const api = bridge();
  if (!api?.sessions) return;
  try {
    await api.sessions.request({
      tabId,
      method: "composer.applied",
      params: {
        contract: COMPOSER_TRANSFORM_CONTRACT,
        requestId: operation.requestId,
        operationId: receipt.operationId,
        appliedRevision: receipt.appliedRevision,
        disposition: receipt.disposition,
        appliedAt: receipt.appliedAt,
      },
    });
  } catch (error) {
    // The text is already applied; a lost receipt is reconciled later and is
    // never retried through a second provider call.
    useAppStore.setState({
      hint: `The refined prompt was inserted, but its receipt was lost — ${errorMessage(error)}`,
    });
  }
}

/**
 * Reconciles one tab with the live host operation (parity plan step 23). This
 * is the reload/reattach path:
 *  - a renderer that lost its record adopts the operation bound to its tab
 *    instead of starting a second provider call;
 *  - a host that restarted/crashed settles the local job as expired without
 *    touching the draft;
 *  - an operation the host already recorded as applied is reconciled from its
 *    idempotent receipt, never by re-inserting the candidate text.
 *
 * The response is fenced by tab identity and by the exact binding generation,
 * and the local record is re-read after the await: a slow read can never
 * overwrite a newer operation or a closed tab.
 */
const composerReconcileInFlight = new Set<string>();
/**
 * A reconciliation request that arrived while one was in flight.
 *
 * The dedupe must not *drop* the later request: after a renderer reload the
 * first read starts before the tab knows its session epoch, and the epoch frame
 * arrives while that read is still awaiting the host. Dropping the second call
 * left the live operation orphaned (its panel never appeared) even though the
 * host had it. Re-running once the in-flight read settles adopts it.
 */
const composerReconcileQueued = new Set<string>();
/** Bounded replay memory: one apply receipt is resent at most once per session. */
const composerReceiptReplayed = new Set<string>();
const COMPOSER_RECEIPT_REPLAY_LIMIT = 64;

function sameComposerBinding(a: ComposerTransformBinding, b: ComposerTransformBinding): boolean {
  return (
    a.sessionId === b.sessionId &&
    a.epoch === b.epoch &&
    a.bindingId === b.bindingId &&
    a.hostGeneration === b.hostGeneration
  );
}

async function recoverComposerAppliedReceiptsForTab(tabId: string): Promise<void> {
  const state = useAppStore.getState();
  const operation = state.composerOperations[tabId]?.operation;
  if (!operation || operation.operationId === undefined) return;
  const receipts = state.composerApplyReceipts[tabId] ?? [];
  for (const receipt of receipts) {
    if (receipt.operationId !== operation.operationId) continue;
    const key = `${tabId}:${receipt.operationId}:${receipt.appliedRevision}`;
    if (composerReceiptReplayed.has(key)) continue;
    composerReceiptReplayed.add(key);
    while (composerReceiptReplayed.size > COMPOSER_RECEIPT_REPLAY_LIMIT) {
      const oldest = composerReceiptReplayed.values().next().value;
      if (oldest === undefined) break;
      composerReceiptReplayed.delete(oldest);
    }
    await sendComposerAppliedReceipt(tabId, receipt);
  }
}

async function reconcileComposerOperationTab(
  tabId: string,
  options: { wake?: boolean } = {},
): Promise<boolean> {
  if (composerReconcileInFlight.has(tabId)) {
    // Queue exactly one re-run instead of silently dropping this request.
    composerReconcileQueued.add(tabId);
    return liveComposerOperationFor(useAppStore.getState(), tabId) !== undefined;
  }
  const api = bridge();
  if (!api?.sessions) return false;
  const state = useAppStore.getState();
  // Reconciliation is a refresh, never a wake (plan step 29): only a caller
  // that already ensured the host may read while it is asleep. Otherwise the
  // local record is left exactly as it was -- no start, no cancellation.
  if (options.wake !== true && !tabHostReadable(state, tabId)) return false;
  const binding = composerBindingFor(state, tabId);
  if (!binding) return false;
  composerReconcileInFlight.add(tabId);
  try {
    let response: unknown;
    try {
      response = await api.sessions.request({
        tabId,
        method: "composer.current",
        params: { contract: COMPOSER_TRANSFORM_CONTRACT, binding },
      });
    } catch {
      // An older host has no reconciliation read. Never guess and never start a
      // second operation from here: the local record stays as it was.
      return false;
    }
    const parsed = parseComposerTransformCurrentStatus(response);
    if (!parsed.ok) return false;
    const after = useAppStore.getState();
    // Fence: the tab must still exist, its binding must be the one we asked
    // about, and the host must answer for that same binding generation.
    if (!after.tabs.some((tab) => tab.id === tabId)) return false;
    const liveBinding = composerBindingFor(after, tabId);
    if (!liveBinding || !sameComposerBinding(liveBinding, binding)) return false;
    if (!sameComposerBinding(parsed.value.binding, binding)) return false;
    const record = after.composerOperations[tabId]?.operation;
    const host = parsed.value.operation;
    if (host === null) {
      if (!record) return false;
      if (record.operationId === undefined) {
        // The start receipt was lost and the host has nothing live: settle the
        // local record, keep the draft, and never resend the start.
        after.applyComposerOperationEvent(tabId, { type: "cancel" });
        return false;
      }
      if (!composerOperationReconcilable(record)) {
        await recoverComposerAppliedReceiptsForTab(tabId);
        return false;
      }
      after.applyComposerOperationEvent(tabId, {
        type: "reconcile",
        status: {
          contract: COMPOSER_TRANSFORM_CONTRACT,
          requestId: record.requestId,
          operationId: record.operationId,
          state: "expired",
          revision: record.revision + 1,
          updatedAt: Date.now(),
          terminal: true,
        },
      });
      await recoverComposerAppliedReceiptsForTab(tabId);
      return false;
    }
    if (record && record.requestId !== host.requestId) {
      // Another client owns the live operation for this composer. Never start a
      // second one and never adopt a foreign request into this tab.
      after.applyComposerOperationEvent(tabId, {
        type: "invalidate",
        kind: "stale-binding",
        message:
          "Another operation is already live in this composer; this tab's lost operation was dropped.",
      });
      return true;
    }
    const candidate =
      host.candidate === undefined
        ? undefined
        : {
            contract: COMPOSER_TRANSFORM_CONTRACT,
            requestId: host.requestId,
            operationId: host.operationId,
            candidateRevision: host.candidate.candidateRevision,
            text: host.candidate.text,
            ...(host.candidate.summary === undefined ? {} : { summary: host.candidate.summary }),
            at: host.candidate.at,
          };
    if (!record || record.operationId === undefined) {
      if (record && composerRequestCancelled(tabId, record.requestId)) {
        // A start cancelled before its receipt: never adopt it back. Settle the
        // host job when this read names it, and keep the local terminal state.
        releaseComposerCancelledFence(tabId, record.requestId);
        cancelHostComposerJob(tabId, host, "cancelled before the started receipt arrived");
        return false;
      }
      after.applyComposerOperationEvent(tabId, {
        type: "adopt",
        binding,
        requestId: host.requestId,
        operationId: host.operationId,
        ownerId: host.ownerId,
        controlId: host.controlId,
        state: host.state,
        revision: host.revision,
        updatedAt: host.updatedAt,
        ...(candidate === undefined ? {} : { candidate }),
      });
      const adopted = useAppStore.getState().composerOperations[tabId]?.operation;
      if (candidate !== undefined && adopted !== undefined) {
        // A reloaded renderer has no captured base (`adopt` writes 0), so this
        // settles terminally with the conflict notice instead of leaving an
        // invisible candidate that blocks Esc/Stop and the next refinement.
        settleComposerCandidateFromHost(tabId, adopted, candidate);
        return false;
      }
      return composerOperationReconcilable(adopted);
    }
    after.applyComposerOperationEvent(tabId, {
      type: "reconcile",
      binding,
      status: {
        contract: COMPOSER_TRANSFORM_CONTRACT,
        requestId: host.requestId,
        operationId: host.operationId,
        state: host.state,
        revision: host.revision,
        updatedAt: host.updatedAt,
        terminal: false,
      },
      ...(candidate === undefined ? {} : { candidate }),
    });
    const reconciled = useAppStore.getState().composerOperations[tabId]?.operation;
    if (candidate !== undefined && reconciled !== undefined) {
      settleComposerCandidateFromHost(tabId, reconciled, candidate);
      await recoverComposerAppliedReceiptsForTab(tabId);
      return false;
    }
    await recoverComposerAppliedReceiptsForTab(tabId);
    return composerOperationReconcilable(reconciled);
  } finally {
    composerReconcileInFlight.delete(tabId);
    if (composerReconcileQueued.delete(tabId)) {
      // The queued read observed a newer binding than the one that just
      // finished; run it now that the fence is free.
      void reconcileComposerOperationTab(tabId, options);
    }
  }
}

/**
 * Host/session/publisher/policy invalidation for one tab. The local operation
 * is cancelled first (so a late frame cannot apply), then the host is asked to
 * cancel the job/grant. Draft text and attachments are never touched.
 */
function resetComposerOperationTab(tabId: string): void {
  discardComposerEarlyFrames(tabId);
  const state = useAppStore.getState();
  state.applyComposerOperationEvent(tabId, { type: "reset" });
  const notices = { ...useAppStore.getState().composerNotices };
  delete notices[tabId];
  useAppStore.setState({ composerNotices: notices });
}

function invalidateComposerOperationTab(
  tabId: string,
  kind: ComposerOperationConflictKind,
  message: string,
): void {
  const state = useAppStore.getState();
  const operation = state.composerOperations[tabId]?.operation;
  if (!operation) return;
  discardComposerEarlyFrames(tabId);
  state.applyComposerOperationEvent(tabId, { type: "invalidate", kind, message });
  if (operation.operationId === undefined || operation.applied) return;
  const api = bridge();
  if (!api?.sessions) return;
  void Promise.resolve()
    .then(() =>
      api.sessions.request({
        tabId,
        method: "composer.cancel",
        params: {
          contract: COMPOSER_TRANSFORM_CONTRACT,
          requestId: operation.requestId,
          operationId: operation.operationId,
          reason: message,
          at: Date.now(),
        },
      }),
    )
    .catch(() => {
      // The local record is already cancelled; a host that already dropped the
      // job answers not-found, which is the same outcome.
    });
}

/**
 * Publishes one sanitized contribution snapshot for a tab and reduces the
 * resulting descriptor generation into the operation lifecycle (plan step 23).
 * A withdrawn/disabled control or a republished generation cancels live work
 * instead of leaving a cached candidate applicable.
 */
/**
 * Sends `composer.cancel` for exactly one known operation. Best-effort: the
 * local record is already settled, and a host that already dropped the job
 * answers not-found, which is the same outcome.
 */
function cancelHostComposerJob(
  tabId: string,
  operation: { requestId: string; operationId?: string | undefined },
  reason: string,
): void {
  if (operation.operationId === undefined) return;
  const api = bridge();
  if (!api?.sessions) return;
  void Promise.resolve()
    .then(() =>
      api.sessions.request({
        tabId,
        method: "composer.cancel",
        params: {
          contract: COMPOSER_TRANSFORM_CONTRACT,
          requestId: operation.requestId,
          operationId: operation.operationId,
          reason,
          at: Date.now(),
        },
      }),
    )
    .catch(() => {
      /* already-terminal is the intended outcome */
    });
}

function publishContributions(
  tabId: string,
  snapshot: ReturnType<typeof sanitizeContributionSnapshot>,
): void {
  const before = useAppStore.getState().composerOperations[tabId]?.operation;
  useAppStore.setState((state) => ({
    contributions: { ...state.contributions, [tabId]: snapshot },
  }));
  useAppStore.getState().applyComposerOperationEvent(tabId, { type: "descriptor", snapshot });
  // A descriptor push that genuinely invalidates live work must also stop the
  // host job; otherwise the refinement keeps running with no applicable target.
  const after = useAppStore.getState().composerOperations[tabId]?.operation;
  if (!before || !after || before.requestId !== after.requestId) return;
  const wasLive =
    before.status === "starting" ||
    before.status === "running" ||
    before.status === "awaiting-input";
  const stillLive =
    after.status === "starting" || after.status === "running" || after.status === "awaiting-input";
  if (wasLive && !stillLive && !after.applied) {
    cancelHostComposerJob(
      tabId,
      after,
      after.conflict?.message ?? "the composer control was withdrawn",
    );
  }
}

/**
 * Routes one host composer-transform frame into the tab's operation state.
 * These frames never touch the transcript reducer, so a refinement cannot
 * append synthetic user/assistant turns or mark the conversation as running.
 */
/**
 * Frames that arrive between the local `start` and the host's started receipt.
 *
 * The host deliberately starts companion work asynchronously *after* it builds
 * the receipt, but the receipt and the progress/result frames travel over two
 * different IPC paths, so a fast publisher can deliver its candidate first. The
 * reducer has no `operationId` yet at that point, so an unqueued early frame
 * would be dropped and the draft would silently stay unrefined. Frames for the
 * same request are therefore held (bounded) and replayed once the receipt names
 * the operation.
 */
const composerEarlyFrames = new Map<string, Array<{ eventName: string; payload: unknown }>>();
const COMPOSER_EARLY_FRAME_LIMIT = 32;

function composerEarlyFrameKey(tabId: string, requestId: string): string {
  return `${tabId}\u0000${requestId}`;
}

function bufferComposerEarlyFrame(
  tabId: string,
  requestId: string,
  eventName: string,
  payload: unknown,
): void {
  const key = composerEarlyFrameKey(tabId, requestId);
  const frames = composerEarlyFrames.get(key) ?? [];
  if (frames.length >= COMPOSER_EARLY_FRAME_LIMIT) return;
  frames.push({ eventName, payload });
  composerEarlyFrames.set(key, frames);
}

/** Replays the frames that raced the started receipt, in arrival order. */
function flushComposerEarlyFrames(tabId: string, requestId: string): void {
  const key = composerEarlyFrameKey(tabId, requestId);
  const frames = composerEarlyFrames.get(key);
  if (!frames) return;
  composerEarlyFrames.delete(key);
  for (const frame of frames) applyComposerHostEvent(tabId, frame.eventName, frame.payload);
}

/** Drops held frames for a tab (a refused/failed start or a tab teardown). */
function discardComposerEarlyFrames(tabId: string): void {
  const prefix = `${tabId}\u0000`;
  for (const key of [...composerEarlyFrames.keys()]) {
    if (key.startsWith(prefix)) composerEarlyFrames.delete(key);
  }
}

function applyComposerHostEvent(tabId: string, eventName: string, payload: unknown): void {
  // Binding fence (plan step 23): a frame minted for an older host/session/UI
  // generation must not mutate this tab's record. The IPC already routes by
  // tab; this catches a rebind/reload between send and delivery, where the
  // host generation changed but the tab id did not.
  const state = useAppStore.getState();
  const operation = state.composerOperations[tabId]?.operation;
  if (operation) {
    const liveBinding = composerBindingFor(state, tabId);
    if (liveBinding && !sameComposerBinding(liveBinding, operation.binding)) {
      discardComposerEarlyFrames(tabId);
      state.invalidateComposerOperation(
        tabId,
        "stale-binding",
        "The composer binding changed, so a late refinement frame was dropped. Your draft is unchanged.",
      );
      return;
    }
    if (operation.status === "starting") {
      const frameRequestId =
        typeof (payload as { requestId?: unknown } | null)?.requestId === "string"
          ? ((payload as { requestId: string }).requestId ?? "")
          : "";
      if (frameRequestId.length > 0 && frameRequestId === operation.requestId) {
        bufferComposerEarlyFrame(tabId, operation.requestId, eventName, payload);
        return;
      }
    }
  }
  const mapped = composerOperationEventFromHost(eventName, payload);
  if (mapped === undefined) return;
  // Capture liveness BEFORE reducing this frame. The reducer may turn a
  // `cancelled` failure into a terminal record; the settlement must still see
  // the live pre-dispatch record so a host-initiated cancellation restores the
  // draft and shows the exact notice.
  const before = useAppStore.getState().composerOperations[tabId]?.operation;
  if (eventName === COMPOSER_TRANSFORM_EVENTS.result) {
    const record = (payload ?? {}) as Record<string, unknown>;
    if (typeof record.text === "string") {
      settleComposerCandidateFromHost(tabId, before, record);
      return;
    }
    state.applyComposerOperationEvent(tabId, mapped);
    const rawFailure = (record.failure ?? record) as Record<string, unknown> | undefined;
    const code = typeof rawFailure?.code === "string" ? rawFailure.code : "";
    const message = typeof rawFailure?.message === "string" ? rawFailure.message.trim() : "";
    if (code === "cancelled") {
      settleComposerCancellation(tabId, before, { sendHostCancel: false });
      return;
    }
    if (message.length > 0) {
      useAppStore.getState().setComposerNotice(tabId, message, "warn");
    }
    return;
  }
  state.applyComposerOperationEvent(tabId, mapped);
}

/**
 * Routes one normal agent-message submission through an armed transform
 * (plan step 20). Everything here happens *before* the ordinary send path can
 * clear the text, remember send history or consume attachments:
 *  - the live draft is captured, never the debounced `getEditorText()` mirror;
 *  - a typed start request is sent through `composer.transform`;
 *  - the operation state is reduced from the started receipt, so a second Send
 *    refuses instead of starting a second provider call.
 *
 * A failed start keeps the draft and the toggle armed and never falls back to
 * `prompt`: fail closed at routing.
 */
async function startComposerTransformSend(
  tabId: string,
  text: string,
  control: ComposerControlDescriptor,
  options: {
    /**
     * The literal refinement input when it differs from the submitted buffer
     * (a typed `/command <prompt>`: plan step 24). The live draft still is
     * `text`, so the CAS base stays the composer's real revision while the
     * model receives only the command's literal arguments.
     */
    literalText?: string;
    /** Arm the control for this explicit typed request before starting. */
    arm?: boolean;
    /**
     * An explicit one-click/typed start of the canonical Workflow control.
     * It bypasses only the legacy arm requirement (Desktop has no arming step);
     * every binding, descriptor, draft and ownership fence still applies.
     */
    direct?: boolean;
  } = {},
): Promise<ComposerSendDisposition> {
  const state = useAppStore.getState();
  // The submitted text and the live capture must agree. A completion-accept
  // writes the draft synchronously, so a mismatch means something else moved
  // the draft in between; applying a candidate over it would lose that edit.
  const capture = state.draftSnapshot(tabId);
  if (capture.text !== text) {
    useAppStore.setState({ hint: "The draft changed while sending — press Send again." });
    return "refused";
  }

  const tab = state.tabs.find((entry) => entry.id === tabId);
  if (!tab) return "refused";
  if (tab.status !== "running") {
    // Waking a stopped/idle host is the same readiness step a normal send uses;
    // it never clears the draft and never sends a prompt.
    const ready = await state.ensureSession(tabId, { force: true });
    if (!ready) {
      useAppStore.setState({
        hint: "The session is not ready — try Refine again once it is idle.",
      });
      return "refused";
    }
  }

  const live = await reconcileComposerOperationTab(tabId).then(() => useAppStore.getState());
  // Re-read the live draft AFTER the awaits. The initial capture is only a
  // preflight; the clear below must be a CAS or typing during ensureSession/
  // reconcile would be erased.
  const currentDraft = useAppStore.getState().draftSnapshot(tabId);
  if (currentDraft.text !== text) {
    useAppStore.setState({ hint: "The draft changed while sending — press Send again." });
    return "refused";
  }
  // A live operation for this composer (for example after a renderer reload
  // that lost the record) is adopted instead of starting a second provider
  // call. A ready candidate is settled by reconciliation before this point.
  const liveRecord = live.composerOperations[tabId]?.operation;
  if (liveRecord && composerOperationReconcilable(liveRecord)) {
    useAppStore.setState({ hint: "A refinement is already running in this tab." });
    return "refining";
  }
  const binding = composerBindingFor(live, tabId);
  if (!binding) {
    useAppStore.setState({ hint: "The session has no live identity yet — try again." });
    return "refused";
  }
  const requestId = composerTransformRequestId();
  if (!requestId) {
    useAppStore.setState({
      hint: "This build cannot mint a refinement request id — turn Refine off to send normally.",
    });
    return "refused";
  }
  // A typed `/command <prompt>` is an explicit refinement request, even while
  // the one-shot toggle is off: arm exactly this control for the operation. The
  // applied receipt disarms it again, so the next Send is an ordinary send.
  // A typed `/prompt` is already an explicit request. For the canonical
  // Workflow control Desktop has no arming step, so it starts directly instead
  // of recording a one-shot arm that could redirect a later Send. Generic
  // publishers keep their old arm-then-start behaviour.
  const directStart =
    options.direct === true || (options.arm === true && isWorkflowComposerControl(control));
  if (options.arm === true && !directStart) {
    useAppStore.getState().setComposerControlArmed(tabId, control.ownerId, control.id, true);
  }
  // The operation input is the literal prompt (typed command arguments) or the
  // whole live draft (an armed Send). Desktop has no arming step for the
  // canonical Workflow control.
  const literal = options.literalText;
  // Typed `/prompt` clears the command line before the operation starts. The
  // clear is a CAS against the post-await draft read above.
  let baseCapture = currentDraft;
  if (literal !== undefined) {
    useAppStore.getState().setDraft(tabId, "");
    baseCapture = useAppStore.getState().draftSnapshot(tabId);
  }
  const operationDraft =
    literal === undefined
      ? baseCapture
      : {
          ...baseCapture,
          text: literal,
          expandedText: useAppStore.getState().expandPastes(tabId, literal),
          selection: {
            start: Math.min(baseCapture.selection.start, literal.length),
            end: Math.min(baseCapture.selection.end, literal.length),
          },
        };
  const restoreTypedStart = (): void => {
    if (literal === undefined) return;
    restoreDraftTextToTab(
      tabId,
      {
        revision: baseCapture.revision,
        attachmentRevision: baseCapture.attachmentRevision,
      },
      literal,
    );
  };
  const built = buildComposerTransformStart({
    requestId,
    binding,
    control,
    draft: operationDraft,
    attachments: composerDraftFor(useAppStore.getState(), tabId).attachments,
  });
  if (!built.ok) {
    restoreTypedStart();
    useAppStore.setState({ hint: built.message });
    return "refused";
  }

  state.setComposerNotice(tabId, null);
  live.applyComposerOperationEvent(tabId, {
    type: "start",
    requestId,
    ownerId: control.ownerId,
    controlId: control.id,
    baseRevision: baseCapture.revision,
    baseAttachmentRevision: baseCapture.attachmentRevision,
    baseText: operationDraft.text,
    binding,
    descriptorGeneration: control.descriptorGeneration,
    ...(directStart ? { direct: true } : {}),
  });
  const started = composerOperationStateFor(useAppStore.getState(), tabId);
  if (started.operation?.status !== "starting") {
    restoreTypedStart();
    const derived = composerOperationDerivedFor(useAppStore.getState(), tabId);
    useAppStore.setState({
      hint: derived.conflict?.message ?? "A refinement is already active in this tab.",
    });
    return "refused";
  }

  const api = bridge();
  if (!api?.sessions) {
    restoreTypedStart();
    useAppStore.getState().applyComposerOperationEvent(tabId, { type: "cancel" });
    useAppStore.setState({ hint: "This host cannot refine a draft — turn Refine off to send." });
    return "refused";
  }
  try {
    const receipt = await api.sessions.request({
      tabId,
      method: "composer.transform",
      params: built.request,
    });
    useAppStore.getState().applyComposerOperationEvent(tabId, { type: "started", receipt });
    if (composerRequestCancelled(tabId, requestId)) {
      // The user cancelled while the receipt was in flight. The local record is
      // already terminal, so stop the host job by its now-known id instead of
      // replaying early frames or reviving it through `composer.current`.
      discardComposerEarlyFrames(tabId);
      releaseComposerCancelledFence(tabId, requestId);
      cancelHostComposerJob(
        tabId,
        { requestId, operationId: (receipt as { operationId?: string } | null)?.operationId },
        "cancelled before the started receipt arrived",
      );
      return "refused";
    }
    // A candidate/progress frame can win the race against this receipt (the
    // host starts companion work before the response crosses IPC); replay the
    // held frames now that the record has an operationId.
    flushComposerEarlyFrames(tabId, requestId);
    return "refining";
  } catch (error) {
    discardComposerEarlyFrames(tabId);
    const message = errorMessage(error);
    restoreTypedStart();
    useAppStore.getState().applyComposerOperationEvent(tabId, {
      type: "failure",
      failure: {
        requestId,
        code: "rendezvous-invalid",
        message,
        retryable: false,
        at: Date.now(),
      },
    });
    useAppStore.setState({ hint: `Refinement could not start — ${message}` });
    return "refused";
  }
}

/**
 * Leaves history mode without writing the draft (pi-tui's
 * `exitHistoryBrowsing`). A real write calls this first; a history step must
 * not, or it would drop the browse record it just set.
 */
function exitHistoryBrowsing(tabId: string): void {
  const browse = useAppStore.getState().historyBrowse;
  if (!browse[tabId]) return;
  useAppStore.setState({ historyBrowse: omitKey(browse, tabId) });
}

/**
 * Records one executed send in the tab's prompt history, matching pi-tui's
 * `addToHistory` (`editor.js:308-319`): empty text is ignored, a prompt
 * identical to the newest entry is not duplicated, and the list is capped.
 * Submitting always ends a history browse (pi-tui's `submitValue` calls
 * `exitHistoryBrowsing` before clearing the editor).
 */
function rememberDraft(tabId: string, text: string): void {
  const trimmed = text.trim();
  const state = useAppStore.getState();
  const historyBrowse = state.historyBrowse[tabId]
    ? omitKey(state.historyBrowse, tabId)
    : state.historyBrowse;
  if (trimmed.length === 0) {
    if (historyBrowse !== state.historyBrowse) useAppStore.setState({ historyBrowse });
    return;
  }
  const history = state.draftHistory[tabId] ?? [];
  const next =
    history[0] === trimmed ? history : [trimmed, ...history].slice(0, MAX_PROMPT_HISTORY);
  useAppStore.setState({
    draftHistory: { ...state.draftHistory, [tabId]: next },
    historyBrowse,
  });
}

/**
 * The session-derived prompt history for a tab, newest first. Terminal Pi
 * rebuilds its editor history from the rendered user messages on every resume
 * (`interactive-mode.js:3264-3266`); this is the same read over the desktop's
 * hydrated transcript. `historyStep` merges it below the live prompts.
 */
function promptHistorySeed(transcript: TranscriptState | undefined): string[] {
  if (!transcript?.hydrated) return [];
  return promptHistoryFromTranscript(
    transcript.items.flatMap((item) => (item.kind === "message" ? [item.message] : [])),
  );
}

/**
 * Every send that clears the composer bumps its tab's sequence. A late refusal
 * restores the text only when no newer send has started, so an old rejection
 * can never clobber a draft the user typed afterwards (2026-10-26 composer plan).
 */
const draftSendSequences = new Map<string, number>();

function beginDraftSend(tabId: string): number {
  const sequence = (draftSendSequences.get(tabId) ?? 0) + 1;
  draftSendSequences.set(tabId, sequence);
  return sequence;
}

/** Puts a refused send back above anything typed since it was cleared. */
function restoreDraftAfterRefusal(tabId: string, previous: string, sequence: number): void {
  if (previous.length === 0 || draftSendSequences.get(tabId) !== sequence) return;
  const store = useAppStore.getState();
  const current = store.prefs.drafts[tabId] ?? "";
  if (current === previous) return;
  store.setDraft(tabId, current.length > 0 ? `${previous}\n\n${current}` : previous);
}

/**
 * Which host answers the Extensions hub (plan step 13): the active session tab
 * when one exists (live, with `extension_error` history), otherwise the app-wide
 * control host, which loads resources on demand.
 */
function resourcesTarget(state: AppStateShape): string {
  const active = state.tabs.find((tab) => tab.id === state.activeTabId);
  return active && active.kind === "session" ? active.id : CONTROL_TAB_ID;
}

/** The project whose resources the hub should describe. */
function resourcesCwd(state: AppStateShape, target: string): string | null {
  const tab = state.tabs.find((entry) => entry.id === target);
  return tab?.cwd ?? state.project?.path ?? null;
}

/** The write target for a tab's model/scope/thinking settings. */
export function settingsTargetForTab(
  state: Pick<AppStateShape, "tabs" | "projects">,
  tabId: string,
): SettingsScope {
  const tab = state.tabs.find((entry) => entry.id === tabId);
  return settingsTargetForProject(state, tab?.cwd ?? null);
}

/** The write target for a project path. Default is the shared global file. */
export function settingsTargetForProject(
  state: Pick<AppStateShape, "projects">,
  path: string | null | undefined,
): SettingsScope {
  const project = findProject(state.projects, path ?? null);
  return project?.useProjectSettings === true ? "project" : "global";
}

/**
 * The project context packages are listed/installed for: the active project, or
 * the active session tab's folder when the project list is not loaded.
 */
function packageCwd(state: AppStateShape): string | null {
  const active = state.tabs.find((tab) => tab.id === state.activeTabId);
  return state.project?.path ?? active?.cwd ?? null;
}

/** One `session.list` round trip; callers decide whether it updates the dialog. */
async function requestSessionPage(
  api: NonNullable<Window["pi"]>,
  query: SessionListQuery,
  options: { refresh?: boolean } = {},
): Promise<SessionListPage> {
  const normalized = normalizeSessionListQuery(query);
  const params: Record<string, unknown> = {
    query: normalized.query,
    scope: normalized.scope,
    sort: normalized.sort,
    namedOnly: normalized.namedOnly,
  };
  if (normalized.cwd !== null) params.cwd = normalized.cwd;
  if (normalized.limit !== undefined) params.limit = normalized.limit;
  if (options.refresh === true) params.refresh = true;
  const response = await api.sessions.request({
    tabId: CONTROL_TAB_ID,
    method: "session.list",
    params,
  });
  return parseSessionListPage(response);
}

/** True while an extension owns a visible working surface for the tab. */
function extensionWorkingForTab(tabId: string): boolean {
  return extensionOwnsWork(useAppStore.getState().extensionUi[tabId]?.working);
}

export const useAppStore = create<AppStateShape>()((set, get) => ({
  view: "welcome",
  project: null,
  projects: [],
  projectsLoaded: false,
  projectInspections: {},
  projectInspectionErrors: {},
  projectSettingsBusy: {},
  trustPrompt: null,
  trustBusy: false,
  sessionTrust: [],
  prefs: { ...DEFAULT_PREFS },
  prefsLoaded: false,
  onboardingStep: null,
  paletteOpen: false,
  extensionsFocus: null,
  settingsFocus: null,
  info: null,
  mainOutdated: null,
  hint: null,
  composerNotices: {},
  composerNoticeTones: {},
  offlineNotice: null,
  staleHosts: {},
  tabs: [],
  tabsLoaded: false,
  activeTabId: null,
  relatedArchive: [],
  panePickerTarget: null,
  transcripts: {},
  transcriptResetVersions: {},
  sessionStates: {},
  sessionEpochs: {},
  sessionBrowserOpen: false,
  sessionBrowserQuery: "",
  sessionBrowserScope: "all",
  sessionBrowserSort: "recent",
  sessionBrowserNamedOnly: false,
  projectSessionsQuery: null,
  projectSessions: [],
  projectSessionsLoaded: false,
  projectSessionsError: null,
  projectSessionsErrorKind: null,
  projectSessionsSearching: false,
  projectSessionsTotal: 0,
  projectSessionsMatched: 0,
  projectSessionsTruncated: false,
  sessionTreeOpen: false,
  sessionTreeTabId: null,
  sessionTree: null,
  sessionTreeLeafId: null,
  sessionTreeError: null,
  sessionTreeBusy: false,
  forkOpen: false,
  forkCandidates: [],
  importPrompt: null,
  pasteBodies: {},
  composerDrafts: {},
  commitDrafts: {},
  commitDraftFallback: {},
  composerApplyReceipts: {},
  composerOperations: {},
  composerCaretRequests: {},
  pasteCounter: 1,
  expandedEditorOpen: false,
  expandedEditorTabId: null,
  expandedEditorError: null,
  expandedEditorBusy: false,
  shareOpen: false,
  shareMode: "share",
  shareStatus: "idle",
  shareResult: null,
  shareError: null,
  shareErrorCode: null,
  shareIncludeTranscript: false,
  pendingExport: null,
  shareHint: null,
  changelogOpen: false,
  changelogPath: null,
  changelogText: null,
  changelogError: null,
  sessionInfoOpen: false,
  sessionInfoTabId: null,
  sessionInfoData: null,
  sessionInfoError: null,
  draftHistory: {},
  historySeed: {},
  historyBrowse: {},
  completionCommands: {},
  refinementProvenance: {},
  completionFiles: {},
  modelCatalog: {},
  providerAuth: {},
  thinkingLevels: {},
  modelScope: {},
  modelScopePatterns: {},
  modelScopeDiagnostics: {},
  defaultModelProblem: null,
  modelScopeTarget: {},
  modelScopeBusy: {},
  picker: null,
  pickerTabId: null,
  pickerError: null,
  pickerSearch: "",
  connectionsFocus: null,
  providers: [],
  providersLoaded: false,
  providersError: null,
  settingsCwd: null,
  settings: null,
  settingsLoaded: false,
  settingsBusy: false,
  settingsError: null,
  settingsErrors: [],
  settingsFiles: null,
  settingsProjectTrusted: true,
  settingsMtimes: { global: null, project: null },
  settingsExternalEdit: false,
  resources: EMPTY_RESOURCES,
  resourcesLoaded: false,
  resourcesBusy: false,
  resourcesError: null,
  resourcesTabId: null,
  resourcesCwd: null,
  resourcesChange: null,
  providerLogin: null,
  customProviders: [],
  customProvidersLoaded: false,
  customProvidersError: null,
  packages: [],
  packagesLoaded: false,
  packagesBusy: false,
  packagesError: null,
  packagesCwd: null,
  packageProgress: null,
  packageConsent: null,
  packageUpdates: [],
  packageUpdatesCheckedAt: null,
  packageUpdatesBusy: false,
  packageUpdatesError: null,
  packageUpdatesOffline: false,
  packageUpdatesUnavailable: false,
  packageUpdatesCwd: null,
  packagesMutatedAt: null,
  integrations: emptyIntegrationsState(),
  integrationsLoaded: false,
  officeDocuments: null,
  officeDocumentsLoaded: false,
  officeBridgeBusy: false,
  promotingOfficeHost: false,
  diagnostics: null,
  diagnosticsError: null,
  update: null,
  blobs: {},
  git: {},
  gitErrors: {},
  gitSync: {},
  gitWatched: null,
  gitDiff: null,
  gitDiffLoading: false,
  gitLog: {},
  gitBranches: {},
  commitModels: {},
  commitGeneration: {},
  commitGenerationFallback: {},
  checkpoints: {},
  checkpointsError: null,
  checkpointsUndoRef: {},
  webTabStates: {},
  webNavigationPrompt: null,
  webUrlDialogOpen: false,
  themes: EMPTY_THEMES,
  themesLoaded: false,
  themesBusy: false,
  themesError: null,
  keybindings: null,
  keybindingsLoaded: false,
  keybindingsBusy: false,
  keybindingsError: null,
  shortcuts: EMPTY_SHORTCUTS,
  shortcutsLoaded: false,
  shortcutsBusy: false,
  shortcutsError: null,
  shortcutsTabId: null,
  shortcutStates: {},
  shortcutsHelpOpen: false,
  extensionUi: {},
  contributions: {},
  contributionActions: {},
  extensionDialogs: [],
  dialogAttention: {},
  notifications: [],
  muteTarget: null,
  notificationCooldowns: {},
  tuiSurfaces: {},
  toolsExpanded: {},

  setView: (view) =>
    set({
      view,
      hint: null,
      // A `/login` focus belongs to the Connections visit that created it.
      ...(view === "connections" ? {} : { connectionsFocus: null }),
      // A menu-targeted Settings section is consumed by SettingsView.
      ...(view === "settings" ? {} : { settingsFocus: null }),
    }),
  focusIntegrations: () => set({ view: "extensions", extensionsFocus: "integrations", hint: null }),
  openExtensionsView: () => set({ view: "extensions", extensionsFocus: "packages", hint: null }),
  clearExtensionsFocus: () => set({ extensionsFocus: null }),
  openUpdatesView: (options) => {
    set({ view: "updates", hint: null });
    if (options?.check) void get().checkForUpdates();
  },
  openTerminalSettings: () => set({ view: "settings", settingsFocus: "terminal", hint: null }),
  clearSettingsFocus: () => set({ settingsFocus: null }),
  openPalette: () => set({ paletteOpen: true }),
  closePalette: () => set({ paletteOpen: false }),
  togglePalette: () => set({ paletteOpen: !get().paletteOpen }),

  setPrefs: (patch) => {
    const prefs = { ...get().prefs, ...patch };
    // A patch that carries the whole draft map is a replacement, not typing:
    // reconcile any live record so its revision reflects the new visible text.
    const composerDrafts = patch.drafts ? syncDraftRecords(get(), prefs.drafts) : null;
    set(composerDrafts ? { prefs, composerDrafts } : { prefs });
    void bridge()?.prefs.set(patch);
  },

  setTerminalPrefs: async (patch) => {
    const terminal = mergeTerminalPrefs(get().prefs.terminal, patch);
    set({ prefs: { ...get().prefs, terminal } });
    const api = bridge();
    if (!api?.prefs) return terminal;
    try {
      const saved = await api.prefs.set({ terminal });
      // An echo of this write, not a hydration: merge only the owned field so a
      // debounced draft save that landed meanwhile is never rolled back.
      set({ prefs: { ...get().prefs, terminal: saved.terminal } });
      return saved.terminal;
    } catch (error) {
      get().noteFailure(error);
      return get().prefs.terminal;
    }
  },

  setEditorPrefs: async (patch) => {
    const editor = mergeEditorPrefs(get().prefs.editor, patch);
    set({ prefs: { ...get().prefs, editor } });
    const api = bridge();
    if (!api?.prefs) return get().prefs;
    try {
      const saved = await api.prefs.set({ editor });
      // As with terminal: adopt the normalized editor field only; the reply
      // carries stale drafts that must not overwrite live composer text.
      set({ prefs: { ...get().prefs, editor: saved.editor } });
      return get().prefs;
    } catch (error) {
      get().noteFailure(error);
      throw error;
    }
  },

  setZoomFactor: (factor) => get().setPrefs({ zoomFactor: clampZoomFactor(factor) }),
  zoomIn: () => get().setZoomFactor(nextZoomLevel(get().prefs.zoomFactor)),
  zoomOut: () => get().setZoomFactor(previousZoomLevel(get().prefs.zoomFactor)),
  zoomReset: () => get().setZoomFactor(DEFAULT_ZOOM),

  toggleSidebar: () => get().setPrefs({ sidebarCollapsed: !get().prefs.sidebarCollapsed }),

  setInfo: (info) => set({ info, mainOutdated: mainOutdatedMessage(info) }),

  openProject: async (path) => {
    const api = bridge();
    if (!api?.projects) {
      // Without the bridge the app still works in-memory for this run.
      set({ project: { path, name: projectNameOf(path) }, view: "session", hint: null });
      return;
    }
    try {
      get().applyProjects(await api.projects.mutate({ action: "add", path }));
      set({ view: "session", hint: null });
      void bridge()?.setTitle(`Pi Desktop — ${projectNameOf(path)}`);
      void get().inspectProject(path);
    } catch (error) {
      get().noteFailure(error);
    }
  },

  closeProject: () => set({ project: null, view: "welcome" }),

  loadProjects: async () => {
    const api = bridge();
    if (!api?.projects) {
      set({ projectsLoaded: true });
      return;
    }
    try {
      get().applyProjects(await api.projects.get());
    } catch {
      // Reading the project table must never break the shell.
    } finally {
      set({ projectsLoaded: true });
    }
  },

  applyProjects: (snapshot) => {
    const projects = snapshot.projects;
    const active = findProject(projects, snapshot.activeProject);
    set({
      projects,
      project: active ? { path: active.path, name: active.name } : null,
      ...(active && get().view === "welcome" ? { view: "session" as AppView } : {}),
    });
  },

  activateProject: async (path, options = {}) => {
    const api = bridge();
    if (!api?.projects) return;
    try {
      get().applyProjects(await api.projects.mutate({ action: "activate", path }));
      if (!path) return;
      set({ view: "session", hint: null });
      void get().inspectProject(path);
      // The rail is project-scoped (2026-10-30 plan), so selecting a project also
      // selects a session in it. `focusSession: false` is for callers that are
      // about to create a session themselves ("New session here"): clearing the
      // selection first would flash Welcome.
      if (options.focusSession !== false) await get().focusProjectSession(path);
    } catch (error) {
      get().noteFailure(error);
    }
  },

  selectProjectForCwd: async (cwd) => {
    if (cwd.length === 0) return;
    const current = get().project;
    if (current && sameFolder(current.path, cwd)) return;
    const known = findProject(get().projects, cwd);
    if (!known) {
      // A session can run in a folder that was never saved as a project; the rail
      // still needs a scope, so the ref is set locally and never persisted.
      set({ project: { path: cwd, name: projectNameOf(cwd) } });
      return;
    }
    const api = bridge();
    if (!api?.projects) {
      set({ project: { path: known.path, name: known.name } });
      return;
    }
    try {
      get().applyProjects(await api.projects.mutate({ action: "activate", path: known.path }));
    } catch (error) {
      // A session click must still move the rail even if the project write fails.
      set({ project: { path: known.path, name: known.name } });
      get().noteFailure(error);
    }
  },

  focusProjectSession: async (path) => {
    const tab = mostRecentSessionTabForFolder(get().tabs, path);
    if (tab) {
      await get().activateTab(tab.id);
      return;
    }
    await get().clearActiveTab();
  },

  clearActiveTab: async () => {
    const api = bridge();
    const activeId = get().activeTabId;
    set({ activeTabId: null });
    if (!api?.sessions || activeId === null) return;
    try {
      get().applyTabs(await api.sessions.deactivate(), { adoptSelection: true });
    } catch (error) {
      // Losing a cleared selection is harmless; the tabs themselves are intact.
      get().noteFailure(error);
    }
  },

  removeProject: async (path) => {
    const api = bridge();
    if (!api?.sessions || !api.projects) return false;
    try {
      // Close first so the tab table and the project list never disagree. Main
      // also closes on removal as defense in depth, so this second close is a
      // no-op for a caller that already did it.
      get().applyTabs(await api.sessions.closeProject(path), { adoptSelection: true });
    } catch (error) {
      get().noteFailure(error);
      return false;
    }
    try {
      get().applyProjects(await api.projects.mutate({ action: "remove", path }));
    } catch (error) {
      get().noteFailure(error);
      return false;
    }
    set((state) => ({
      projectInspections: Object.fromEntries(
        Object.entries(state.projectInspections).filter(([key]) => !sameFolder(key, path)),
      ),
      projectInspectionErrors: Object.fromEntries(
        Object.entries(state.projectInspectionErrors).filter(([key]) => !sameFolder(key, path)),
      ),
      sessionTrust: state.sessionTrust.filter((entry) => !sameFolder(entry, path)),
    }));
    return true;
  },

  addWorkspaceMention: async (projectPath, path, kind) => {
    const active = get().tabs.find((tab) => tab.id === get().activeTabId);
    const target =
      active && isHostBackedTab(active.kind) && sameFolder(active.cwd, projectPath)
        ? active
        : mostRecentSessionTabForFolder(get().tabs, projectPath);
    if (!target) {
      get().setHint("Open a session in this project before adding a file to chat.");
      return false;
    }
    if (get().activeTabId !== target.id) await get().activateTab(target.id);
    const mention = workspaceMention(path, kind);
    const draft = get().prefs.drafts[target.id] ?? "";
    if (!draft.includes(mention)) {
      const separator = draft.length === 0 || /\s$/.test(draft) ? "" : " ";
      get().setDraft(target.id, `${draft}${separator}${mention} `);
    }
    get().setHint("Added to chat.");
    return true;
  },

  reorderProject: async (path, toIndex) => {
    const api = bridge();
    if (!api?.projects) return;
    try {
      get().applyProjects(await api.projects.mutate({ action: "reorder", path, toIndex }));
    } catch (error) {
      get().noteFailure(error);
    }
  },

  updateProjectConfig: async (path, patch) => {
    const api = bridge();
    if (!api?.projects) return;
    try {
      get().applyProjects(await api.projects.mutate({ action: "update", path, patch }));
    } catch (error) {
      get().noteFailure(error);
    }
  },

  setProjectSettingsEnabled: async (path, enabled) => {
    const api = bridge();
    if (!api?.projects || !api.sessions) {
      set({ hint: "The preload bridge is unavailable." });
      return false;
    }
    if (get().projectSettingsBusy[path]) return false;
    set({ projectSettingsBusy: { ...get().projectSettingsBusy, [path]: true } });
    try {
      const result = await api.projects.setSettings({ path, enabled });
      get().applyProjects(result);
      await get().inspectProject(path);
      await get().loadSettings({ refresh: true });
      await get().applyModelScopeToTabs();
      if (get().resourcesLoaded) await get().loadResources({ refresh: true });
      if (get().packagesLoaded) await get().loadPackages({ refresh: true });

      // The whole project document changed: reload any live host tab rooted
      // there so non-scope settings (theme, extensions, tools) also take effect.
      // An editor tab is a file view, not a session, so it must never receive
      // `session.reload`.
      const targets = hostBackedTabs(get().tabs).filter(
        (tab) => tab.cwd === path && (tab.status === "idle" || tab.status === "running"),
      );
      await Promise.all(
        targets.map(async (tab) => {
          try {
            await api.sessions.request({ tabId: tab.id, method: "session.reload" });
          } catch {
            return undefined;
          }
          await Promise.all([get().loadExtensionUi(tab.id), get().loadTuiSurface(tab.id)]);
          get().invalidateCommands(tab.id);
          return undefined;
        }),
      );
      if (targets.length > 0) await get().loadShortcuts({ refresh: true });

      const message = !enabled
        ? result.saved
          ? "Project settings saved and disabled; using global settings."
          : "Using global settings for this project."
        : result.restored
          ? "Project settings restored."
          : result.keptCurrent
            ? "Project settings enabled; the current project file was kept."
            : "Project settings enabled.";
      toast.success(message);
      return true;
    } catch (error) {
      get().noteFailure(error);
      return false;
    } finally {
      const busy = { ...get().projectSettingsBusy };
      delete busy[path];
      set({ projectSettingsBusy: busy });
    }
  },

  inspectProject: async (path) => {
    const api = bridge();
    if (!api?.sessions) return null;
    try {
      const inspection = (await api.sessions.request({
        tabId: CONTROL_TAB_ID,
        method: "project.inspect",
        params: { cwd: path },
      })) as ProjectInspection;
      set({
        projectInspections: { ...get().projectInspections, [path]: inspection },
        projectInspectionErrors: omitKey(get().projectInspectionErrors, path),
      });
      return inspection;
    } catch (error) {
      set({
        projectInspectionErrors: {
          ...get().projectInspectionErrors,
          [path]: error instanceof Error ? error.message : String(error),
        },
      });
      return null;
    }
  },

  createBlankProject: async (input) => {
    const api = bridge();
    if (!api?.projects) {
      set({ hint: "The preload bridge is unavailable." });
      return false;
    }
    try {
      const result = await api.projects.create(input);
      get().applyProjects(result);
      if (!result.ok) {
        set({ hint: result.error ?? "the project could not be created" });
        return false;
      }
      set({ view: "session", hint: null });
      if (result.path) void get().inspectProject(result.path);
      return true;
    } catch (error) {
      get().noteFailure(error);
      return false;
    }
  },

  createDefaultProject: async () => {
    const api = bridge();
    if (!api?.projects) {
      set({ hint: "The preload bridge is unavailable." });
      return false;
    }
    try {
      const result = await api.projects.createDefault();
      get().applyProjects(result);
      if (!result.ok) {
        set({ hint: result.error ?? "the default project could not be created" });
        return false;
      }
      set({ view: "session", hint: null });
      if (result.path) void get().inspectProject(result.path);
      return true;
    } catch (error) {
      get().noteFailure(error);
      return false;
    }
  },

  cloneProject: async (input) => {
    const api = bridge();
    if (!api?.projects) {
      set({ hint: "The preload bridge is unavailable." });
      return false;
    }
    try {
      const result = await api.projects.clone(input);
      get().applyProjects(result);
      if (!result.ok) {
        set({ hint: result.error ?? "the repository could not be cloned" });
        return false;
      }
      set({ view: "session", hint: null });
      if (result.path) void get().inspectProject(result.path);
      return true;
    } catch (error) {
      get().noteFailure(error);
      return false;
    }
  },

  quickSessionInHome: async () => {
    const home = get().info?.homeDir;
    if (!home) {
      set({ hint: "The home folder is unknown; open a project folder instead." });
      return;
    }
    await get().openProject(home);
    await get().createSessionTab();
  },

  projectAction: async (path, action) => {
    const api = bridge();
    if (!api?.projects) return false;
    try {
      return await api.projects.action({ path, action });
    } catch (error) {
      get().noteFailure(error);
      return false;
    }
  },

  answerTrust: async (answer) => {
    const prompt = get().trustPrompt;
    const api = bridge();
    if (!prompt || !api?.sessions) return;
    // A trust decision changes the authority a refinement runs under. Cancel any
    // live operation for that project's tab; it is never an applicable cached
    // result (plan step 23). The draft and attachments are preserved.
    if (prompt.tabId) {
      get().invalidateComposerOperation(
        prompt.tabId,
        "invalidated",
        "The project trust decision changed, so this refinement was cancelled. Your draft is unchanged.",
      );
    }
    set({ trustBusy: true });
    try {
      if (answer === "session") {
        set({ sessionTrust: [...new Set([...get().sessionTrust, prompt.cwd])] });
      }
      if (prompt.tabId) {
        // Retry the refused `session.create` with the answer; the host then
        // loads (or keeps disabled) the project's resources and emits state.
        await api.sessions.request({
          tabId: prompt.tabId,
          method: "session.create",
          params: { cwd: prompt.cwd, trust: answer },
        });
        await get().loadTabs();
        set({ trustPrompt: null, view: "session", hint: null });
      } else {
        await api.sessions.request({
          tabId: CONTROL_TAB_ID,
          method: "project.trust",
          params: { cwd: prompt.cwd, answer },
        });
        set({ trustPrompt: null, hint: null });
      }
      void get().inspectProject(prompt.cwd);
    } catch (error) {
      get().noteFailure(error);
    } finally {
      set({ trustBusy: false });
    }
  },

  dismissTrust: () => set({ trustPrompt: null }),

  setHint: (hint) => set({ hint }),

  setComposerNotice: (tabId, message, tone = "warn") => {
    const current = get().composerNotices;
    const tones = get().composerNoticeTones;
    if (message === null) {
      if (!(tabId in current) && !(tabId in tones)) return;
      const { [tabId]: _removed, ...rest } = current;
      const { [tabId]: _removedTone, ...restTones } = tones;
      set({ composerNotices: rest, composerNoticeTones: restTones });
      return;
    }
    if (current[tabId] === message && tones[tabId] === tone) return;
    set({
      composerNotices: { ...current, [tabId]: message },
      composerNoticeTones: { ...tones, [tabId]: tone },
    });
  },

  noteFailure: (error) => {
    const message = errorMessage(error);
    set({
      hint: userFacingError(error),
      ...(isOfflineError(message) ? { offlineNotice: message } : {}),
    });
    // Report to main so the failure shows up in Diagnostics (plan step 22).
    // Fire-and-forget: reporting a failure must never itself surface an error.
    void bridge()
      ?.diagnostics?.record({
        kind: classifyFailure(message),
        message,
        ...(error instanceof Error && error.stack ? { detail: error.stack } : {}),
      })
      .catch(() => undefined);
  },

  clearOffline: () => set({ offlineNotice: null }),

  noteDefaultModelProblem: (problem) => {
    set({ defaultModelProblem: problem });
    if (!problem) return;
    const key = `${problem.provider}\u0000${problem.id}`;
    if (reportedDefaultModelProblem === key) return;
    reportedDefaultModelProblem = key;
    // One line in Diagnostics: the next session is going to start somewhere the
    // user did not choose, and the fix is a pick, not a log hunt.
    void bridge()
      ?.diagnostics?.record({
        kind: "bad_request",
        message: problem.message,
        detail: `defaultModel: ${problem.provider}/${problem.id}`,
      })
      .catch(() => undefined);
  },

  noteStaleHost: (tabId) => {
    if (get().staleHosts[tabId]) return;
    set({ staleHosts: { ...get().staleHosts, [tabId]: HOST_STALE_MESSAGE } });
    // Record once, directly with the tab id. `noteFailure` would add a
    // transient hint on top of the banner and lose the tab association.
    void bridge()
      ?.diagnostics?.record({
        kind: "host_stale",
        message: HOST_STALE_MESSAGE,
        tabId,
      })
      .catch(() => undefined);
  },

  clearStaleHost: (tabId) => {
    if (!(tabId in get().staleHosts)) return;
    const { [tabId]: _removed, ...rest } = get().staleHosts;
    set({ staleHosts: rest });
  },

  loadPrefs: async () => {
    const api = bridge();
    if (!api) {
      set({ prefsLoaded: true });
      get().announceNotificationOffers();
      return;
    }
    try {
      const prefs = await api.prefs.get();
      // Hydration can land after the user typed (or started a history walk):
      // those tabs own a record/browse the saved map must not overwrite.
      const localDraftIds = new Set([
        ...Object.keys(get().composerDrafts),
        ...Object.keys(get().historyBrowse),
      ]);
      if (localDraftIds.size === 0) {
        // No local draft state to lose: the saved map is the truth.
        const composerDrafts = syncDraftRecords(get(), prefs.drafts);
        set(
          composerDrafts
            ? { prefs, prefsLoaded: true, composerDrafts }
            : { prefs, prefsLoaded: true },
        );
      } else {
        // Adopt saved entries only for untouched tabs; every touched tab keeps
        // its visible text, history stash and revision.
        const drafts = { ...get().prefs.drafts };
        for (const [tabId, text] of Object.entries(prefs.drafts)) {
          if (!localDraftIds.has(tabId)) drafts[tabId] = text;
        }
        set({ prefs: { ...prefs, drafts }, prefsLoaded: true });
      }
      // Preferences can arrive after a transcript was already hydrated (tabs and
      // history load independently). Re-annotate it, so a reopened command
      // prompt is collapsed without fetching history again.
      if (Object.keys(prefs.promptOrigins).length > 0) {
        set((state) => {
          const transcripts = Object.fromEntries(
            Object.entries(state.transcripts).map(([tabId, transcript]) => [
              tabId,
              applyPromptOrigins(transcript, prefs.promptOrigins),
            ]),
          );
          // A command prompt seeded before prefs arrived holds its expanded
          // body; rebuild from the annotated transcript so Up shows the command.
          const historySeed = { ...state.historySeed };
          for (const [tabId, transcript] of Object.entries(transcripts)) {
            if (transcript.hydrated) historySeed[tabId] = promptHistorySeed(transcript);
          }
          return { transcripts, historySeed };
        });
      }
    } catch {
      set({ prefsLoaded: true });
    }
    // The updater state can arrive before the stored prefs (and the class
    // defaults); now that the loaded prefs are in place, announce the offers once.
    get().announceNotificationOffers();
  },

  loadTabs: () =>
    singleFlight("tabs", async () => {
      const api = bridge();
      if (!api?.sessions) return;
      try {
        get().applyTabs(await api.sessions.list(), { adoptSelection: true });
      } catch {
        // Reading the tab table must never break the shell.
      } finally {
        // The read happened even when the table was unchanged (the early return
        // in `applyTabs`) or failed; the loaders gate on this, so it must settle
        // after one attempt rather than making every loader re-issue `list`.
        if (!get().tabsLoaded) set({ tabsLoaded: true });
      }
    }),

  applyTabs: (envelope, options) => {
    const state = get();
    // Ignore a push that predates the newest table we have already applied.
    const revision = typeof envelope.revision === "number" ? envelope.revision : null;
    if (revision !== null && revision < appliedTabsRevision) return;
    if (revision !== null) appliedTabsRevision = revision;
    // Only the answer to an explicit selection call may move the window. A
    // background push (a state frame, a resync, a wake) updates facts and never
    // focus, which is what makes "the app jumped by itself" structurally
    // impossible rather than a race to get right (2026-11-06 tab-switch plan).
    const selectionSeq = typeof envelope.selectionSeq === "number" ? envelope.selectionSeq : null;
    const adoptSelection =
      options?.adoptSelection !== false &&
      (selectionSeq === null || selectionSeq >= localSelectionSeq);
    // Main sends a deep copy of the whole table on every publish (including
    // every session state frame). Reusing a record whose fields did not change
    // keeps the editor's mount effect from re-reading the file just because a
    // background session produced a message (2026-11-03 plan step 5). Compare
    // the union of own keys so a future TabRecord field cannot be forgotten.
    const previous = new Map(state.tabs.map((tab) => [tab.id, tab]));
    const tabs = envelope.tabs.map((next) => {
      const before = previous.get(next.id);
      return before && sameTabRecord(before, next) ? before : next;
    });
    const ids = new Set(tabs.map((tab) => tab.id));
    // A background push must not move the window, but it must not leave the
    // renderer on a tab that no longer exists either: staying on the dead id
    // renders Welcome even though main has already chosen the next tab. Adopt
    // main's id only in that case; a still-present user selection and a
    // deliberately cleared one (null) stay untouched.
    const currentGone = state.activeTabId !== null && !ids.has(state.activeTabId);
    const effectiveActiveTabId =
      adoptSelection || currentGone ? envelope.activeTabId : state.activeTabId;
    const closedIds: string[] = [];
    for (const tab of state.tabs) {
      if (ids.has(tab.id)) continue;
      closedTabIds.add(tab.id);
      tabLifetimeTokens.delete(tab.id);
      clearPendingAttachmentCards(tab.id);
      closedIds.push(tab.id);
      forgetTranscriptView(tab.id);
      forgetEditorView(tab.id);
      // A response for a closed tab must never land in its (soon pruned) slot.
      invalidateContributionReads(tab.id);
      dropTabShortcuts(tab.id);
      dropEditorFencing(tab.id);
      sessionEnsuredAt.delete(tab.id);
      sessionEnsuring.delete(tab.id);
      transcriptHydrating.delete(tab.id);
      tuiReadTokens.delete(tab.id);
      transcriptHydrateNoted.delete(tab.id);
    }
    for (const id of ids) closedTabIds.delete(id);
    while (closedTabIds.size > MAX_CLOSED_TAB_IDS) {
      const oldest = closedTabIds.values().next().value;
      if (oldest === undefined) break;
      closedTabIds.delete(oldest);
    }
    const removed = closedIds.length > 0;
    if (removed) notifyAttachmentTabClosed(closedIds);
    // A closed tab must not leave a stale pane assignment: clear its slot (never
    // re-flow the layout), so every reader sees `null` rather than a ghost id.
    // Only a real change writes prefs, so a normal publish touches nothing.
    const gridBefore = state.prefs.grid;
    const currentPanes = normalizeGridPanes(gridBefore.panes);
    const prunedPanes = currentPanes.map((id) => (id !== null && !ids.has(id) ? null : id));
    const gridChanged = prunedPanes.some((id, index) => id !== currentPanes[index]);
    const nextGrid: GridPrefs = { ...gridBefore, panes: prunedPanes };
    const gridPatch: Partial<AppStateShape> = gridChanged
      ? { prefs: { ...state.prefs, grid: nextGrid } }
      : {};
    if (gridChanged) {
      // Main owns the durable copy of `prefs`; a prune must survive a relaunch.
      void bridge()?.prefs.set({ grid: nextGrid });
    }
    // Unlimited tabs must not mean unbounded per-tab caches. Prune every record
    // for a closed tab and keep the transcript cache bounded by recency, always
    // keeping every visible pane hydrated.
    const visibleIds = visibleGridTabIds({
      layout: nextGrid.layout,
      panes: nextGrid.panes,
      activeTabId: effectiveActiveTabId,
    });
    const pruned = pruneClosedTabRecords(state, ids);
    const bounded = boundTranscripts(
      pruned?.transcripts ?? state.transcripts,
      tabs,
      effectiveActiveTabId,
      visibleIds,
    );
    const hasCachePatch = pruned !== null || bounded !== null || gridChanged;
    const cachePatch: Partial<AppStateShape> = {
      ...(pruned ?? {}),
      ...(bounded ?? {}),
      ...gridPatch,
    };
    if (removed) purgeClosedTabDialogs(ids);
    const prompt = state.webNavigationPrompt;
    const unchanged =
      effectiveActiveTabId === state.activeTabId &&
      tabs.length === state.tabs.length &&
      tabs.every((tab, index) => tab === state.tabs[index]) &&
      // A prompt for a tab that no longer exists must still be cleared even when
      // the table itself did not move.
      (prompt === null || ids.has(prompt.tabId));
    // A tab that went to sleep or errored must re-check on the next interaction;
    // a `ready` state change does not clear an in-flight ensure's timestamp.
    const previousStatus = new Map(state.tabs.map((tab) => [tab.id, tab.status]));
    for (const tab of envelope.tabs) {
      if (previousStatus.get(tab.id) === tab.status) continue;
      if (tab.status === "stopped" || tab.status === "crashed" || tab.status === "failed") {
        sessionEnsuredAt.delete(tab.id);
      }
    }
    const nextArchive =
      envelope.relatedArchive === undefined
        ? state.relatedArchive
        : sanitizeRelatedArchive(envelope.relatedArchive);
    const archiveChanged =
      nextArchive !== state.relatedArchive &&
      (nextArchive.length !== state.relatedArchive.length ||
        nextArchive.some((entry, index) => {
          const before = state.relatedArchive[index];
          return (
            !before ||
            before.parentTabId !== entry.parentTabId ||
            before.sessionRef !== entry.sessionRef ||
            before.sessionFile !== entry.sessionFile ||
            before.cwd !== entry.cwd ||
            before.title !== entry.title ||
            before.relation !== entry.relation ||
            before.closedAt !== entry.closedAt
          );
        }));
    if (unchanged && !hasCachePatch && !archiveChanged) return;
    // Web-tab state and any pending navigation belong to a tab that still
    // exists; a closed tab must not leave a stale native view or dialog behind.
    const webTabStates = Object.fromEntries(
      Object.entries(state.webTabStates).filter(([id]) => ids.has(id)),
    );
    set({
      tabs,
      tabsLoaded: true,
      activeTabId: effectiveActiveTabId,
      webTabStates,
      ...(archiveChanged ? { relatedArchive: nextArchive } : {}),
      ...cachePatch,
      ...(prompt && !ids.has(prompt.tabId) ? { webNavigationPrompt: null } : {}),
    });
  },

  markDialogAttention: (tabId) => {
    if (get().dialogAttention[tabId] === true) return;
    set({ dialogAttention: { ...get().dialogAttention, [tabId]: true } });
  },

  clearDialogAttention: (tabId) => {
    if (get().dialogAttention[tabId] !== true) return;
    const next = { ...get().dialogAttention };
    delete next[tabId];
    set({ dialogAttention: next });
  },

  applySessionEvents: (envelope) => {
    // The control host is addressed like a tab but has no transcript: its events
    // are provider-login progress and prompts (plan step 9).
    if (envelope.tabId === CONTROL_TAB_ID) {
      for (const entry of envelope.events) get().applyControlEvent(entry);
      return;
    }
    if (closingTabIds.has(envelope.tabId)) return;
    if (closedTabIds.has(envelope.tabId) && !get().tabs.some((tab) => tab.id === envelope.tabId))
      return;
    // A batch from an older attachment (the runner a replacement invalidated)
    // must not append to the new session, even when the session id is unchanged
    // after a reload. Use the highest identity in the batch so a replacement
    // frame and its new rows still apply.
    const batchEpoch = Math.max(
      typeof envelope.sessionEpoch === "number" ? envelope.sessionEpoch : 0,
      ...envelope.events.map((entry) =>
        typeof entry.sessionEpoch === "number" ? entry.sessionEpoch : 0,
      ),
    );
    const currentEpoch = get().sessionEpochs[envelope.tabId] ?? 0;
    if (batchEpoch > 0 && batchEpoch < currentEpoch) return;
    const identityChanged = batchEpoch > currentEpoch;
    if (identityChanged) {
      set({ sessionEpochs: { ...get().sessionEpochs, [envelope.tabId]: batchEpoch } });
    }
    // Never let startup state/events mutate caches once close intent is synchronous,
    // even while the close IPC is still settling.
    if (closingTabIds.has(envelope.tabId)) return;
    // A late batch for a just-closed tab must not recreate its caches. If the id
    // is open again (a test or a future re-import uses setState directly), the
    // current table wins over the closed-tab marker.
    if (closedTabIds.has(envelope.tabId) && !get().tabs.some((tab) => tab.id === envelope.tabId)) {
      return;
    }
    if (envelope.events.some((entry) => entry.event === "session.recovered")) {
      // A recovered/restarted host owns no previous job or grant: cancel the
      // local operation (keeping the draft) before any late frame is reduced.
      resetComposerOperationTab(envelope.tabId);
      set(resetTabExtensionUi(envelope.tabId));
      get().clearStaleHost(envelope.tabId);
      get().invalidateCommands(envelope.tabId);
    }
    // An extension (or `/clone`, `/new`, `/import`) can replace the session
    // behind this tab. When the session id actually changed, the old transcript
    // belongs to a different conversation: reset it and hydrate the new one
    // (plan step 13). A same-id rebind keeps its rows and just says so.
    const replaced = envelope.events.filter((entry) => entry.event === "session_replaced").at(-1);
    let replacedReset = false;
    if (replaced) {
      const next = (replaced.payload ?? {}) as { sessionId?: string | null };
      const nextId = typeof next.sessionId === "string" ? next.sessionId : null;
      const previous = (
        get().sessionStates[envelope.tabId] as { sessionId?: string | null } | undefined
      )?.sessionId;
      const previousId = typeof previous === "string" ? previous : null;
      if (nextId !== null && nextId !== previousId) {
        resetComposerOperationTab(envelope.tabId);
        get().resetTranscript(envelope.tabId);
        set(resetTabExtensionUi(envelope.tabId));
        get().invalidateCommands(envelope.tabId);
        void get().hydrateTranscript(envelope.tabId);
        replacedReset = true;
      }
    }
    // A reload keeps the session id but replaces the extension runner. Its
    // statuses/widgets/dialogs belong to the outgoing runner too, and any live
    // operation/grant from that generation is invalidated (plan step 23).
    if (identityChanged && !replacedReset) {
      resetComposerOperationTab(envelope.tabId);
      set(resetTabExtensionUi(envelope.tabId));
      void get().loadExtensionUi(envelope.tabId);
    }
    const suppressStaleExtensionError = replacedReset || identityChanged;
    // A trust refusal is a project-level question, not transcript content: raise
    // the prompt and keep it out of the message list (plan step 10).
    const trustEntry = envelope.events.find((entry) => entry.event === "project_trust");
    if (trustEntry) {
      const status = trustEntry.payload as ProjectTrustStatus | undefined;
      const tab = get().tabs.find((entry) => entry.id === envelope.tabId);
      const cwd = status?.cwd ?? tab?.cwd ?? "";
      if (cwd) {
        // A trust revocation/refusal changes the authority a refinement runs
        // under: cancel live work instead of leaving a cached result applicable
        // (plan step 23). A prompt that is merely re-announced for an already
        // trusted project does not cancel anything.
        const stillAuthorized = status?.trusted === true && status.needsPrompt !== true;
        if (!stillAuthorized) {
          get().invalidateComposerOperation(
            envelope.tabId,
            "invalidated",
            "The project trust decision changed, so this refinement was cancelled. Your draft is unchanged.",
          );
        }
        set({
          trustPrompt: {
            cwd,
            tabId: envelope.tabId,
            status: status ?? {
              cwd,
              requiresTrust: true,
              decision: null,
              trusted: false,
              needsPrompt: true,
            },
          },
        });
        void get().inspectProject(cwd);
      }
    }
    // Extension UI events are not transcript content: dialogs, notifications,
    // status/widget snapshots and theme switches are applied here (plan step 16).
    for (const entry of envelope.events) get().handleExtensionUiEvent(envelope.tabId, entry);
    // Composer-transform frames belong to the per-tab operation reducer, never
    // to the transcript reducer: a refinement must not append synthetic
    // user/assistant turns or mark the conversation as running (plan row 22).
    for (const entry of envelope.events) {
      if (!COMPOSER_OPERATION_HOST_EVENTS.includes(entry.event)) continue;
      applyComposerHostEvent(envelope.tabId, entry.event, entry.payload);
    }
    const modelScopeChange = envelope.events
      .filter((entry) => entry.event === "model_scope_changed")
      .at(-1);
    if (modelScopeChange) {
      get().setModelScopeSnapshot(
        envelope.tabId,
        (modelScopeChange.payload ?? {}) as { enabledModels?: unknown; scoped?: unknown },
      );
    }
    const rest = envelope.events.filter(
      (entry) =>
        entry.event !== "project_trust" &&
        entry.event !== "model_scope_changed" &&
        // A replaced session's notice would land on the fresh transcript before
        // hydration and read as if something went wrong; the rows themselves
        // are the announcement (plan step 13).
        !(replacedReset && entry.event === "session_replaced") &&
        !(suppressStaleExtensionError && isStaleExtensionContextError(entry)) &&
        !EXTENSION_UI_EVENTS.has(entry.event) &&
        !COMPOSER_OPERATION_HOST_EVENTS.includes(entry.event),
    );
    if (rest.length === 0) return;
    // Extension output can carry a review URL too (a tool result, not only a
    // notification); open loopback URLs the same way (plan step 21).
    for (const entry of rest) {
      if (entry.event !== "tool_execution_end") continue;
      const payload = entry.payload as { result?: unknown } | undefined;
      const loopback = firstLoopbackUrl(textOfPartial(payload?.result));
      if (loopback) get().openLoopbackUrl(loopback, envelope.tabId);
    }
    const current = get().transcripts[envelope.tabId] ?? createTranscriptState();
    // Persist command-prompt origins so reopening the session keeps the
    // collapsed row. The live transcript already carries the host tag; the map
    // is only for hydration after an app restart (2026-10-26 composer plan).
    let promptOrigins = get().prefs.promptOrigins;
    let originsChanged = false;
    for (const entry of rest) {
      if (entry.event !== "message_start") continue;
      const payload = (entry.payload ?? {}) as { promptOrigin?: unknown; message?: unknown };
      if (typeof payload.promptOrigin !== "string" || payload.promptOrigin.length === 0) continue;
      if ((payload.message as { role?: unknown } | undefined)?.role !== "user") continue;
      promptOrigins = rememberPromptOrigin(
        promptOrigins,
        transcriptTextOf(payload.message),
        payload.promptOrigin,
      );
      originsChanged = true;
    }
    if (originsChanged) get().setPrefs({ promptOrigins });
    const reduced = reduceSessionEvents(current, rest, envelope.seq);
    set({
      transcripts: {
        ...get().transcripts,
        [envelope.tabId]: flushPendingAttachmentCards(envelope.tabId, reduced),
      },
    });
  },

  applySessionState: (envelope) => {
    if (closingTabIds.has(envelope.tabId)) return;
    if (closedTabIds.has(envelope.tabId) && !get().tabs.some((tab) => tab.id === envelope.tabId))
      return;
    if (
      typeof envelope.sessionEpoch === "number" &&
      envelope.sessionEpoch < (get().sessionEpochs[envelope.tabId] ?? 0)
    ) {
      return;
    }
    const previousEpoch = get().sessionEpochs[envelope.tabId] ?? 0;
    if (typeof envelope.sessionEpoch === "number") {
      if (envelope.sessionEpoch !== previousEpoch) {
        // A replaced session can never match a card accepted by the old one.
        clearPendingAttachmentCards(envelope.tabId, envelope.sessionEpoch);
      }
      set({
        sessionEpochs: { ...get().sessionEpochs, [envelope.tabId]: envelope.sessionEpoch },
      });
    }
    // A renderer that reloaded lost its in-memory operation record and only
    // learns the tab's session epoch from this frame. Reconcile once when the
    // epoch actually changes, so a live refinement is adopted (and its result
    // delivered at most once) instead of disappearing with the reloaded
    // renderer. Only a tab with no local record asks; a host that is not live
    // answers null and the draft is untouched (plan step 23).
    if (
      typeof envelope.sessionEpoch === "number" &&
      envelope.sessionEpoch !== previousEpoch &&
      !get().composerOperations[envelope.tabId]
    ) {
      void get().reconcileComposerOperation(envelope.tabId);
    }
    // A model switch can change the thinking levels a session accepts. The host
    // sends them in every snapshot, but `ThinkingPicker` prefers this cache, so
    // refresh it here — and only when the list actually changed, because this
    // runs on every state frame (including `message_end` while streaming).
    const state = envelope.state as { thinkingLevels?: unknown } | null | undefined;
    const levels = Array.isArray(state?.thinkingLevels) ? thinkingLevelsOf(state) : null;
    const cached = get().thinkingLevels[envelope.tabId];
    const thinkingLevels =
      levels && (!cached || levels.length !== cached.length || !sameStrings(levels, cached))
        ? { ...get().thinkingLevels, [envelope.tabId]: levels }
        : get().thinkingLevels;
    set({
      sessionStates: { ...get().sessionStates, [envelope.tabId]: envelope.state },
      thinkingLevels,
    });
  },

  hydrateTranscript: async (tabId) => {
    const api = bridge();
    if (!api?.sessions || !tabLifetimeIsLive(tabId)) return;
    const lifetime = captureTabLifetime(tabId);
    const current = get().transcripts[tabId];
    if (current?.hydrated) return;
    const inFlight = transcriptHydrating.get(tabId);
    if (inFlight) return inFlight;
    const run = (async () => {
      try {
        const result = (await api.sessions.request({ tabId, method: "messages.get" })) as {
          messages?: unknown[];
        };
        // The tab may have been closed while the read was in flight.
        if (!tabLifetimeIsCurrent(tabId, lifetime)) return;
        if (isTabClosedCancellation(result)) return;
        transcriptHydrateNoted.delete(tabId);
        const base = get().transcripts[tabId] ?? createTranscriptState();
        const hydrated = flushPendingAttachmentCards(
          tabId,
          hydrateMessages(base, result.messages ?? [], get().prefs.promptOrigins),
        );
        set({
          transcripts: { ...get().transcripts, [tabId]: hydrated },
          // A resumed session rebuilds history from its user messages, exactly
          // like terminal Pi's `renderInitialMessages` + `populateHistory`.
          historySeed: { ...get().historySeed, [tabId]: promptHistorySeed(hydrated) },
        });
      } catch (error) {
        // A failed read must not be cached as "no history": after a relaunch the
        // host may still be starting, and the view retries hydration when the tab
        // status changes (plan step 25). It must also not look like an empty
        // session: report the first failure for this tab, then stay quiet.
        if (!tabLifetimeIsCurrent(tabId, lifetime)) return;
        // A sleeping tab is normal after a recycle. Do not report it and do not
        // latch an error: the explicit activation/ensure passes this again.
        if (!isSessionAsleepError(error) && !transcriptHydrateNoted.has(tabId)) {
          transcriptHydrateNoted.add(tabId);
          get().noteFailure(error);
        }
        const base = get().transcripts[tabId] ?? createTranscriptState();
        set({
          transcripts: { ...get().transcripts, [tabId]: { ...base, hydrated: false } },
        });
      }
    })();
    transcriptHydrating.set(tabId, run);
    try {
      await run;
    } finally {
      if (transcriptHydrating.get(tabId) === run) transcriptHydrating.delete(tabId);
    }
  },

  reconcileAttachmentSubmission: async (tabId, result) => {
    if (result.outcome !== "accepted" && result.outcome !== "uncertain") return;
    const api = bridge();
    if (!api?.sessions) return;
    try {
      // The association is persisted as part of the send, but the response can
      // beat that write; a bounded backoff retry is cheaper than losing the card.
      let card: AttachmentTranscriptCard | null = null;
      for (const delay of [0, 25, 50, 100, 200, 400, 800] as const) {
        if (delay > 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, delay));
        }
        const response = (await api.sessions.request({
          tabId,
          method: "messages.get",
          params: { attachmentTurnId: result.turnId },
        })) as { attachmentCard?: unknown };
        card = validateAttachmentTranscriptCard(response.attachmentCard);
        if (card) break;
      }
      if (closedTabIds.has(tabId) || !get().tabs.some((tab) => tab.id === tabId)) return;
      if (
        !card ||
        card.turnId !== result.turnId ||
        (result.outcome === "accepted" && card.userEntryId !== result.userEntryId)
      )
        return;
      const transcript = get().transcripts[tabId];
      if (transcript) {
        const reconciled = applyAttachmentTranscriptCard(transcript, card);
        if (reconciled !== transcript) {
          set({ transcripts: { ...get().transcripts, [tabId]: reconciled } });
          return;
        }
      }
      // The live message (or the transcript itself) has not been folded yet:
      // keep the card until it is.
      rememberPendingAttachmentCard({
        tabId,
        card,
        sessionEpoch: get().sessionEpochs[tabId] ?? 0,
      });
    } catch {
      // History hydration remains authoritative; reconciliation is best-effort.
    }
  },

  abortTab: async (tabId) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      await api.sessions.request({ tabId, method: "abort" });
    } catch (error) {
      get().noteFailure(error);
    }
  },

  cancelSession: async (tabId) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      get().applyTabs(await api.sessions.stop(tabId), { adoptSelection: false });
      // The next interaction must re-check readiness rather than trusting a
      // timestamp from the attempt that was just cancelled.
      sessionEnsuredAt.delete(tabId);
    } catch (error) {
      get().noteFailure(error);
    }
  },

  restartTab: async (tabId) => {
    const api = bridge();
    if (!api?.sessions) return;
    // The banner's action is an explicit fix; drop it before the IPC so it disappears
    // immediately and a failed restart surfaces through `noteFailure` instead.
    get().clearStaleHost(tabId);
    try {
      await api.sessions.restart(tabId);
      // The host is new, so the transcript has to be rebuilt from `messages.get`
      // on the next view (history lives in the JSONL, not in this window).
      const base = get().transcripts[tabId];
      if (base) {
        set({
          transcripts: { ...get().transcripts, [tabId]: { ...base, hydrated: false } },
        });
      }
      // A restarted host rebinds its extensions, so any shortcut registered by
      // the fresh session must be re-listed (the previous list may be stale).
      dropTabShortcuts(tabId);
      if (get().activeTabId === tabId) void get().loadShortcuts({ refresh: true, tabId });
      set(resetTabExtensionUi(tabId));
      void get().loadExtensionUi(tabId);
      get().invalidateCommands(tabId);
      // A restart is also the documented fix for a bridge that never bound the
      // port (2026-10-30 rail-headers plan), so read the registry now instead of
      // leaving the Documents panel on the old probe until the next 5 s poll.
      void get().refreshOfficeDocuments();
    } catch (error) {
      get().noteFailure(error);
    }
  },

  loadExtensionUi: async (tabId) => {
    const api = bridge();
    if (!api?.sessions || tabId === CONTROL_TAB_ID || !tabLifetimeIsLive(tabId)) return;
    // One token covers both reads: a push (or a newer load) that arrives while
    // either await is pending wins, including over the catch path below.
    const lifetime = captureTabLifetime(tabId);
    const token = beginContributionRead(tabId);
    const sessionEpoch = get().sessionEpochs[tabId] ?? 0;
    const stillCurrent = (): boolean =>
      contributionReadIsCurrent(tabId, token) &&
      tabLifetimeIsCurrent(tabId, lifetime) &&
      (get().sessionEpochs[tabId] ?? 0) === sessionEpoch &&
      // A tab closed while either read was pending must not have its extension
      // UI resurrected by a late response (plan step 29).
      get().tabs.some((tab) => tab.id === tabId);
    try {
      const result = await api.sessions.request({ tabId, method: "oi.state" });
      if (isTabClosedCancellation(result) || !stillCurrent()) return;
      const snapshot = sanitizeExtensionUiSnapshot(result);
      set({ extensionUi: { ...get().extensionUi, [tabId]: snapshot } });
      if (snapshot.title && get().activeTabId === tabId) void api.setTitle(snapshot.title);
      // A read is not an edit event (plan step 17). After a renderer reconnect or
      // reload the snapshot may still carry the last pending command, and
      // applying it here would overwrite the restored draft. Only give it the
      // draft when there is nothing to protect -- a command that was never
      // delivered at all, e.g. an extension prefill before the renderer
      // attached -- then acknowledge it so no later push can replay it.
      if (snapshot.editor) {
        if ((get().prefs.drafts[tabId] ?? "").length === 0) {
          const text = nextEditorDraft(tabId, snapshot.editor);
          if (text !== null) get().setDraft(tabId, text);
        }
        acknowledgeEditorCommand(tabId, snapshot.editor);
      }
    } catch {
      // A host without the extension UI port still streams; keep the empty state.
      if (!stillCurrent()) return;
      set({ extensionUi: { ...get().extensionUi, [tabId]: { ...EMPTY_EXTENSION_UI } } });
    }
    // The generic contribution registry is a separate method; an older host
    // rejects it and the bar simply never appears. A failed read keeps the last
    // valid snapshot rather than wiping a mode that was just published.
    try {
      const result = await api.sessions.request({ tabId, method: "contributions.state" });
      if (isTabClosedCancellation(result) || !stillCurrent()) return;
      publishContributions(tabId, sanitizeContributionSnapshot(result));
    } catch {
      if (!stillCurrent()) return;
      if (get().contributions[tabId] === undefined) {
        set({
          contributions: { ...get().contributions, [tabId]: { ...EMPTY_CONTRIBUTION_SNAPSHOT } },
        });
      }
    }
  },

  refreshContributions: async (tabId) => {
    const api = bridge();
    if (!api?.sessions || tabId === CONTROL_TAB_ID || !tabLifetimeIsLive(tabId)) return;
    // A convergence refresh is passive (plan step 29): it must not wake a
    // stopped/recycled host, and it must not touch a tab that is already gone.
    // The last valid snapshot is kept instead of being replaced by an error.
    if (!tabHostReadable(get(), tabId)) return;
    const token = beginContributionRead(tabId);
    const sessionEpoch = get().sessionEpochs[tabId] ?? 0;
    try {
      const result = await api.sessions.request({ tabId, method: "contributions.state" });
      if (isTabClosedCancellation(result) || !contributionReadIsCurrent(tabId, token)) return;
      if (!tabLifetimeIsLive(tabId) || (get().sessionEpochs[tabId] ?? 0) !== sessionEpoch) return;
      // A closed/recycled tab must not have its snapshot resurrected by a slow
      // read that resolved after the token bump raced the tab removal.
      if (!get().tabs.some((tab) => tab.id === tabId)) return;
      publishContributions(tabId, sanitizeContributionSnapshot(result));
    } catch {
      // Keep the last valid state: a refresh is a convergence attempt, not an
      // authority to erase a mode the host still owns.
    }
  },

  handleExtensionUiEvent: (tabId, entry) => {
    if (tabId !== CONTROL_TAB_ID && !tabLifetimeIsLive(tabId)) return;
    if (entry.event === TUI_STATE_EVENT) {
      // A push for a tab that is already gone is a late frame from the closed
      // host; storing it would resurrect a stale surface (row 28).
      const tab = get().tabs.find((candidate) => candidate.id === tabId);
      if (!tab || closingTabIds.has(tabId) || closedTabIds.has(tabId)) return;
      const previous = get().tuiSurfaces[tabId];
      const next = sanitizeTuiSurfaceSnapshot(entry.payload);
      // The whole surface is pushed after every change, so no reconciliation.
      set({ tuiSurfaces: { ...get().tuiSurfaces, [tabId]: next } });
      // A background tab's newly mounted surface owns the keyboard and may be
      // blocked on an answer. Badge the tab, never yank the user into another
      // pane (focus is the app's routing decision, not a repaint's).
      if (tabId !== get().activeTabId && tuiSurfaceNeedsAttention(previous, next)) {
        get().markDialogAttention(tabId);
      }
      return;
    }
    if (entry.event === "contributions.state") {
      // A push is newer than any load in flight for this tab.
      invalidateContributionReads(tabId);
      publishContributions(tabId, sanitizeContributionSnapshot(entry.payload));
      return;
    }
    if (entry.event === EXTENSION_UI_STATE_EVENT) {
      // Same rule for the extension-UI slice: a pushed state frame wins over a
      // delayed `oi.state` response.
      invalidateContributionReads(tabId);
      const snapshot = sanitizeExtensionUiSnapshot(entry.payload);
      const previousTitle = get().extensionUi[tabId]?.title ?? null;
      set({ extensionUi: { ...get().extensionUi, [tabId]: snapshot } });
      // An extension can force the expand state (`ctx.ui.setToolsExpanded`), so
      // the app's Ctrl+O state follows a non-null snapshot value (plan step 18).
      if (snapshot.toolsExpanded !== null) {
        set({ toolsExpanded: { ...get().toolsExpanded, [tabId]: snapshot.toolsExpanded } });
      }
      // `ctx.ui.setTitle` sets the window title while its tab is focused.
      if (snapshot.title && snapshot.title !== previousTitle && get().activeTabId === tabId) {
        void bridge()?.setTitle(snapshot.title);
      }
      const command = snapshot.editor;
      if (command) {
        // A state push may repeat the last edit; apply it at most once per
        // binding and never when the binding is already retired (plan step 17).
        const text = nextEditorDraft(tabId, command);
        if (text !== null) get().setDraft(tabId, text);
        acknowledgeEditorCommand(tabId, command);
      }
      return;
    }
    if (entry.event === EXTENSION_UI_CANCEL_EVENT) {
      // The host retracted a dialog it no longer waits for (an aborted
      // `opts.signal`, or a replaced session). Drop the visible dock and its
      // timer; an unknown/duplicate id is a no-op (2026-11-22 parity row 28).
      const cancel = parseExtensionDialogCancel(entry.payload);
      if (!cancel) return;
      clearExtensionDialogTimer(cancel.id);
      if (!get().extensionDialogs.some((dialog) => dialog.id === cancel.id)) return;
      set({
        extensionDialogs: get().extensionDialogs.filter((dialog) => dialog.id !== cancel.id),
      });
      return;
    }
    if (entry.event === EXTENSION_UI_REQUEST_EVENT) {
      const dialog = parseExtensionDialogRequest(entry.payload, tabId);
      if (!dialog) return;
      set({ extensionDialogs: [...get().extensionDialogs, dialog] });
      // The extension's own timeout is enforced here, not in the dock: a
      // background tab's dock is not mounted, but the extension must still be
      // unblocked when the countdown expires.
      clearExtensionDialogTimer(dialog.id);
      if (dialog.timeout !== null && dialog.timeout > 0) {
        const timer = setTimeout(() => {
          extensionDialogTimers.delete(dialog.id);
          void get().answerExtensionDialog(dialog, { cancelled: true });
        }, dialog.timeout);
        extensionDialogTimers.set(dialog.id, timer);
      }
      // A dialog belongs to its tab, but taking the window is a *decision*: a
      // background question must not yank the user out of another project's
      // session while they type or watch a run (2026-11-06 tab-switch plan).
      if (get().activeTabId !== tabId) {
        const active = get().activeTabId;
        const activeState = active ? get().sessionStates[active] : undefined;
        const focus = shouldFocusDialog({
          policy: get().prefs.dialogs.autoFocus,
          blocking: dialog.timeout === null,
          // `hasFocus()` is unreliable across jsdom/OS states, but visibility is
          // the fact that matters: a hidden window must only badge.
          windowFocused: typeof document === "undefined" || document.visibilityState !== "hidden",
          composerFocused: composerHasFocus(),
          streaming: (activeState as { streaming?: unknown } | undefined)?.streaming === true,
        });
        if (focus) void get().activateTab(tabId);
        else get().markDialogAttention(tabId);
      }
      return;
    }
    if (entry.event === EXTENSION_UI_NOTIFY_EVENT) {
      const parsed = parseExtensionNotification(entry.payload, tabId);
      if (!parsed) return;
      const notification = appNotificationFromExtension(parsed);
      const key = notificationCooldownKey(notification);
      const now = Date.now();
      const suppressed = isNotificationSuppressed(notification, get().prefs.notifications);
      const collapsed = shouldCollapseNotification(get().notificationCooldowns[key], now);
      set({
        notifications: [notification, ...get().notifications].slice(0, 100),
        notificationCooldowns: { ...get().notificationCooldowns, [key]: now },
      });
      if (!suppressed && !collapsed) {
        notifyToast(notification, { onMute: () => get().openMuteDialog(notification) });
      }
      // Plannotator notifies its review URL, so the URL arriving in a
      // notification is the signal to open it in an in-app tab (plan step 21)
      // instead of handing it to the system browser.
      const loopback = firstLoopbackUrl(notification.message);
      if (loopback) get().openLoopbackUrl(loopback, tabId, { focus: true });
      return;
    }
    if (entry.event === EXTENSION_UI_THEME_EVENT) {
      const payload = entry.payload as { name?: unknown } | undefined;
      if (typeof payload?.name === "string") void get().setActiveTheme(payload.name);
      return;
    }
    if (entry.event === SESSION_SHUTDOWN_REQUEST_EVENT) {
      // An extension asked to quit; the session host is the app's unit of work,
      // so closing its tab is the desktop equivalent of Pi's shutdown.
      void get().closeTab(tabId);
    }
  },

  answerExtensionDialog: async (dialog, answer) => {
    clearExtensionDialogTimer(dialog.id);
    const api = bridge();
    set({ extensionDialogs: get().extensionDialogs.filter((entry) => entry.id !== dialog.id) });
    if (!api?.sessions) return;
    try {
      await api.sessions.request({
        tabId: dialog.tabId,
        method: "oi.respond",
        params: { id: dialog.id, ...answer },
      });
    } catch (error) {
      get().noteFailure(error);
    }
  },

  clearNotifications: () => {
    const state = get();
    const offers = currentOffers(state);
    const updateVersion = state.update?.version ?? null;
    const signature = packageUpdateSignature(state.packageUpdates);
    const dismissUpdate = offers.some((entry) => entry.action?.kind === "open-updates");
    const dismissExtensions = offers.some((entry) => entry.action?.kind === "open-extensions");
    set({ notifications: [], notificationCooldowns: {} });
    if (!dismissUpdate && !dismissExtensions) return;
    // Clear means "not now" for the live offers too: without these markers the
    // derived rows would return on the next render.
    get().setPrefs({
      updates:
        dismissUpdate && updateVersion
          ? { ...state.prefs.updates, dismissedVersion: updateVersion }
          : state.prefs.updates,
      packages:
        dismissExtensions && signature.length > 0
          ? { ...state.prefs.packages, dismissedSignature: signature }
          : state.prefs.packages,
    });
  },

  dismissNotification: (id) => {
    const state = get();
    const offer = currentOffers(state).find((entry) => entry.id === id);
    if (offer?.action?.kind === "open-updates") {
      const version = state.update?.version;
      if (version) get().setUpdatePrefs({ dismissedVersion: version });
      return;
    }
    if (offer?.action?.kind === "open-extensions") {
      const signature = packageUpdateSignature(state.packageUpdates);
      if (signature.length > 0) get().setPackageCheckPrefs({ dismissedSignature: signature });
      return;
    }
    set({ notifications: state.notifications.filter((entry) => entry.id !== id) });
  },

  setNotificationClass: (klass, enabled) => {
    const prefs = get().prefs.notifications;
    get().setPrefs({
      notifications: { ...prefs, classes: { ...prefs.classes, [klass]: enabled } },
    });
    // Enabling an offer class makes its derived row visible; announce it (once) so
    // the user who just turned the class on also sees why the bell lit up. Other
    // classes are archive filters and need no announcement.
    if (enabled && (klass === "update" || klass === "extension")) {
      get().announceNotificationOffers();
    }
  },

  openNotificationSettings: () =>
    set({ view: "settings", settingsFocus: "notifications", hint: null }),

  openMuteDialog: (notification) => set({ muteTarget: notification }),
  closeMuteDialog: () => set({ muteTarget: null }),

  muteNotification: (notification, scope) => {
    const prefs = get().prefs.notifications;
    const next = withMuteRule(prefs, muteRuleFor(notification, scope));
    get().setPrefs({ notifications: next });
    set({ muteTarget: null });
  },

  unmuteNotification: (notification) => {
    const prefs = get().prefs.notifications;
    const next = removeMutesForNotification(prefs, notification);
    if (next.muted.length === prefs.muted.length) return;
    get().setPrefs({ notifications: next });
  },

  unmuteNotificationRule: (ruleId) => {
    const prefs = get().prefs.notifications;
    const next = removeMuteRule(prefs, ruleId);
    if (next.muted.length === prefs.muted.length) return;
    get().setPrefs({ notifications: next });
  },

  unmuteAllNotifications: () => {
    if (get().prefs.notifications.muted.length === 0) return;
    get().setPrefs({
      notifications: { ...get().prefs.notifications, muted: [] },
    });
  },

  reportEditorText: (tabId, text) => {
    const request = bridge()?.sessions?.request({
      tabId,
      method: "oi.editorText",
      params: { text },
    });
    if (request) void request.then(undefined, () => undefined);
  },

  extensionCompletion: async (tabId, request) => {
    const api = bridge();
    if (!api?.sessions) return null;
    try {
      const result = await api.sessions.request({
        tabId,
        method: "completion.suggest",
        params: request,
      });
      return sanitizeCompletionSuggestions(result);
    } catch {
      return null;
    }
  },

  extensionApplyCompletion: async (tabId, request) => {
    const api = bridge();
    if (!api?.sessions) return null;
    try {
      const result = (await api.sessions.request({
        tabId,
        method: "completion.apply",
        params: request,
      })) as Partial<ExtensionCompletionResult> | null;
      if (
        !result ||
        !Array.isArray(result.lines) ||
        typeof result.cursorLine !== "number" ||
        typeof result.cursorCol !== "number"
      ) {
        return null;
      }
      return {
        lines: result.lines.filter((line): line is string => typeof line === "string"),
        cursorLine: result.cursorLine,
        cursorCol: result.cursorCol,
      };
    } catch {
      return null;
    }
  },

  loadTuiSurface: async (tabId) => {
    const api = bridge();
    if (!api?.sessions || tabId === CONTROL_TAB_ID || !tabLifetimeIsLive(tabId)) return;
    const lifetime = captureTabLifetime(tabId);
    const epoch = get().sessionEpochs[tabId] ?? 0;
    const token = ++tuiReadSeq;
    tuiReadTokens.set(tabId, token);
    const stillCurrent = (): boolean =>
      tabLifetimeIsCurrent(tabId, lifetime) &&
      tuiReadTokens.get(tabId) === token &&
      (get().sessionEpochs[tabId] ?? 0) === epoch;
    try {
      const result = await api.sessions.request({ tabId, method: "tui.state" });
      if (isTabClosedCancellation(result) || !stillCurrent()) return;
      set({
        tuiSurfaces: { ...get().tuiSurfaces, [tabId]: sanitizeTuiSurfaceSnapshot(result) },
      });
    } catch {
      // A ready live host without a TUI surface keeps the historical empty fallback.
      if (!stillCurrent()) return;
      set({ tuiSurfaces: { ...get().tuiSurfaces, [tabId]: { ...EMPTY_TUI_SURFACE } } });
    } finally {
      if (tuiReadTokens.get(tabId) === token) tuiReadTokens.delete(tabId);
    }
  },

  resizeTuiSurface: (tabId, rows, cols) => {
    // A status change re-runs the viewport effect. A stopped/crashed tab must
    // not turn that into a spawn request; activation/ensure owns waking it.
    const status = get().tabs.find((tab) => tab.id === tabId)?.status;
    if (!status || status === "stopped" || status === "crashed" || status === "failed") return;
    // Fire-and-forget: a resize must never block a keystroke.
    const request = bridge()?.sessions?.request({
      tabId,
      method: "tui.resize",
      params: { rows, cols },
    });
    if (request) void request.then(undefined, () => undefined);
  },

  sendTuiInput: async (tabId, data) => {
    if (data.length === 0) return false;
    const request = bridge()?.sessions?.request({
      tabId,
      method: "tui.input",
      params: { data },
    });
    if (!request) return false;
    try {
      const result = (await request) as { consumed?: unknown } | undefined;
      return result?.consumed === true;
    } catch {
      // A host that cannot answer (asleep, crashed mid-call) consumed nothing.
      return false;
    }
  },

  interruptRun: async (tabId, key = { key: "Escape" }) => {
    // A live composer refinement owns Esc first (parity plan row 22): cancelling
    // it must not pause/abort an unrelated Review or stop a parent turn, and a
    // repeated Esc while the cancel is pending is consumed instead of resent.
    if (get().composerOperationOwnsStop(tabId)) {
      await get().cancelComposerOperation(tabId);
      return;
    }
    const tab = get().tabs.find((entry) => entry.id === tabId);
    if (
      !tab ||
      tab.kind !== "session" ||
      (tab.status !== "running" && !extensionWorkingForTab(tabId))
    )
      return;
    const now = Date.now();
    if (now - (lastInterruptAt.get(tabId) ?? 0) < INTERRUPT_DEDUPE_MS) return;
    lastInterruptAt.set(tabId, now);
    const data = domKeyToTerminalData(key);
    if (!data) {
      // A remapped chord with no terminal bytes cannot reach the extension's
      // `onTerminalInput`; it is not forwarded, and a running turn stops as
      // before (the documented limitation — Escape is the case that matters
      // and always encodes to ``).
      if (tab.status === "running") await get().stopRun(tabId);
      return;
    }
    const consumed = await withTimeout(
      get().sendTuiInput(tabId, data),
      INTERRUPT_TIMEOUT_MS,
      false,
    );
    // A cancelled/settled run may have changed the tab while the host answered.
    const live = get().tabs.find((entry) => entry.id === tabId);
    if (!live) return;
    const liveRunning = live.status === "running";
    if (!liveRunning && !extensionWorkingForTab(tabId)) return;
    // An idle extension-owned round is paused by its handler; an unconsumed
    // key must not stop a run that does not exist.
    if (liveRunning && !consumed) await get().stopRun(tabId);
  },

  extensionRender: async (tabId, request) => {
    const api = bridge();
    if (!api?.sessions || tabId === CONTROL_TAB_ID) return null;
    try {
      const result = await api.sessions.request({
        tabId,
        method: "render.request",
        params: request,
      });
      return sanitizeRenderedFrame(result);
    } catch {
      // A host without the renderer registry (or a renderer that threw before
      // answering) leaves the native card in place, exactly as Pi falls back.
      return null;
    }
  },

  extensionMarkdown: async (tabId, request) => {
    const api = bridge();
    if (!api?.sessions || tabId === CONTROL_TAB_ID) return null;
    try {
      const result = await api.sessions.request({
        tabId,
        method: "render.markdown",
        params: request,
      });
      return sanitizeMarkdownTransformResult(result);
    } catch {
      return null;
    }
  },

  toggleToolsExpanded: (tabId) => {
    const next = !(get().toolsExpanded[tabId] ?? false);
    set({ toolsExpanded: { ...get().toolsExpanded, [tabId]: next } });
    // Mirror it to the host so `ctx.ui.getToolsExpanded()` is truthful; the
    // host pushes the same value back through `oi.state`, which is idempotent.
    const request = bridge()?.sessions?.request({
      tabId,
      method: "oi.setToolsExpanded",
      params: { expanded: next },
    });
    if (request) void request.then(undefined, () => undefined);
  },

  /**
   * The public draft writer (typing, mentions, queue restore, sends). Any real
   * write ends history mode first, exactly like pi-tui's `setText` calling
   * `exitHistoryBrowsing`: the stashed draft is dropped and this text becomes
   * the draft (2026-11-07 prompt-history plan, D6).
   */
  setDraft: (tabId, text) => {
    exitHistoryBrowsing(tabId);
    writeComposerDraft(tabId, text);
  },

  openPicker: (picker, options = {}) =>
    set({
      picker,
      pickerTabId: options.tabId ?? get().activeTabId,
      pickerError: null,
      pickerSearch: options.search ?? "",
    }),
  closePicker: () => set({ picker: null, pickerTabId: null, pickerError: null, pickerSearch: "" }),

  openConnections: (focus) =>
    set({ view: "connections", hint: null, connectionsFocus: focus ?? null }),
  clearConnectionsFocus: () => set({ connectionsFocus: null }),

  setModelScopeSnapshot: (tabId, payload) => {
    const scoped = Array.isArray(payload.scoped) ? payload.scoped : [];
    const patterns = Array.isArray(payload.enabledModels)
      ? normalizeScopePatterns(payload.enabledModels)
      : scopeKeys(scoped);
    const diagnostics = Array.isArray(payload.diagnostics)
      ? (payload.diagnostics as ScopeDiagnosticInfo[])
      : [];
    set({
      modelScope: { ...get().modelScope, [tabId]: scopeStarKeys(patterns, scoped) },
      modelScopePatterns: { ...get().modelScopePatterns, [tabId]: patterns },
      modelScopeDiagnostics: { ...get().modelScopeDiagnostics, [tabId]: diagnostics },
      modelScopeTarget: {
        ...get().modelScopeTarget,
        [tabId]: settingsTargetForTab(get(), tabId),
      },
    });
    // One Diagnostics incident per distinct pattern per run: the same broken
    // entry is re-reported on every reconcile, and a log full of duplicates is
    // not more actionable than one line.
    for (const diagnostic of diagnostics) {
      const key = `${tabId}\u0000${diagnostic.code ?? ""}\u0000${
        diagnostic.pattern ?? diagnostic.message
      }`;
      if (reportedScopeDiagnostics.has(key)) continue;
      reportedScopeDiagnostics.add(key);
      void bridge()
        ?.diagnostics?.record({
          kind: "bad_request",
          message: diagnostic.message,
          ...(diagnostic.pattern ? { detail: `pattern: ${diagnostic.pattern}` } : {}),
          tabId,
        })
        .catch(() => undefined);
    }
  },

  loadModels: async (tabId) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      const response = (await api.sessions.request({ tabId, method: "model.available" })) as
        | {
            models?: unknown[];
            scoped?: unknown[];
            enabledModels?: unknown;
            auth?: Record<string, unknown>;
            thinkingLevels?: unknown[];
            thinkingByModel?: Record<string, unknown>;
          }
        | undefined;
      set({
        modelCatalog: {
          ...get().modelCatalog,
          [tabId]: toCatalog(
            Array.isArray(response?.models) ? response.models : [],
            sanitizeThinkingByModel(response?.thinkingByModel),
          ),
        },
        providerAuth: { ...get().providerAuth, [tabId]: response?.auth ?? {} },
        thinkingLevels: {
          ...get().thinkingLevels,
          [tabId]: thinkingLevelsOf({ thinkingLevels: response?.thinkingLevels }),
        },
      });
      get().setModelScopeSnapshot(tabId, response ?? {});
      // Pi silently falls back to another model when the saved default is not in
      // the catalogue; say so instead of letting the next session surprise the
      // user (2026-11-06 plan, step 12).
      get().noteDefaultModelProblem(
        defaultModelProblemOf(get().settings, get().modelCatalog[tabId] ?? []),
      );
    } catch (error) {
      get().noteFailure(error);
    }
  },

  setModel: async (tabId, entry, options = {}) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      const response = await api.sessions.request({
        tabId,
        method: "model.set",
        params: {
          model: entry.raw,
          persist: options.persist === true,
          scope: settingsTargetForTab(get(), tabId),
        },
      });
      // Defence in depth (plan step 4): the host also emits a `state` event,
      // but the response alone must move the UI — otherwise a missed or
      // coalesced event leaves the header on the old model.
      get().applySessionState({ tabId, state: response });
      // A persisted pick rewrites Pi's default; refresh settings so the
      // Settings view shows the new `defaultModel` (plan step 7).
      if (options.persist === true) void get().loadSettings({ refresh: true });
      // A different model can mean a different set of thinking levels, so the
      // clamp is re-read from the state the host returns instead of cached.
      set({
        picker: null,
        thinkingLevels: { ...get().thinkingLevels, [tabId]: thinkingLevelsOf(response) },
      });
    } catch (error) {
      set({ pickerError: errorMessage(error) });
      get().noteFailure(error);
    }
  },

  setThinking: async (tabId, level, options = {}) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      await api.sessions.request({
        tabId,
        method: "thinking.set",
        params: {
          level,
          persist: options.persist === true,
          scope: settingsTargetForTab(get(), tabId),
        },
      });
      set({ picker: null });
    } catch (error) {
      get().noteFailure(error);
    }
  },

  cycleModel: async (tabId, direction) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      await api.sessions.request({
        tabId,
        method: "model.cycle",
        params: { direction: direction === -1 ? "backward" : "forward", persist: false },
      });
    } catch (error) {
      get().noteFailure(error);
    }
  },

  cycleThinking: async (tabId) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      await api.sessions.request({ tabId, method: "thinking.cycle", params: { persist: false } });
    } catch (error) {
      get().noteFailure(error);
    }
  },

  renameSession: async (tabId, name) => {
    const api = bridge();
    const trimmed = name.trim();
    if (!api?.sessions || trimmed.length === 0) return;
    try {
      await api.sessions.request({ tabId, method: "session.rename", params: { name: trimmed } });
    } catch (error) {
      get().noteFailure(error);
    }
  },

  toggleModelScope: async (tabId, provider, id) => {
    const api = bridge();
    if (!api?.sessions) return;
    // A hot-reloaded renderer can outlive the main process that was started
    // before `model.scope.toggle` existed. Block before IPC and name the fix.
    if (!mainSupports(get().info, "model.scope.toggle")) {
      set({ pickerError: MAIN_OUTDATED_MESSAGE, hint: MAIN_OUTDATED_MESSAGE });
      return;
    }
    // One settings rewrite per tab at a time: a second click could interleave
    // two writes and lose one of them.
    if (get().modelScopeBusy[tabId]) return;
    const key = `${provider}/${id}`;
    const before = get().modelScope[tabId] ?? [];
    const enabled = !before.includes(key);
    const optimistic = enabled ? [...before, key] : before.filter((entry) => entry !== key);
    set({
      modelScope: { ...get().modelScope, [tabId]: optimistic },
      modelScopeBusy: { ...get().modelScopeBusy, [tabId]: key },
      pickerError: null,
    });
    try {
      const response = (await api.sessions.request({
        tabId,
        method: "model.scope.toggle",
        params: { provider, id, enabled, scope: settingsTargetForTab(get(), tabId) },
      })) as { scoped?: unknown[]; enabledModels?: unknown } | undefined;
      get().setModelScopeSnapshot(tabId, response ?? {});
      await get().loadSettings({ refresh: true });
      await get().applyModelScopeToTabs(tabId);
    } catch (error) {
      const message = errorMessage(error);
      set({
        modelScope: { ...get().modelScope, [tabId]: before },
        pickerError: message,
        ...(isMainUnsupportedScopeError(message) ? { mainOutdated: MAIN_OUTDATED_MESSAGE } : {}),
      });
      if (!isMainUnsupportedScopeError(message) && isStaleHostError(message)) {
        get().noteStaleHost(tabId);
      }
      get().noteFailure(error);
    } finally {
      const busy = { ...get().modelScopeBusy };
      delete busy[tabId];
      set({ modelScopeBusy: busy });
    }
  },

  applyModelScopeToTabs: async (exceptTabId) => {
    const api = bridge();
    if (!api?.sessions) return;
    if (!mainSupports(get().info, "model.scope.apply")) return;
    // Office tabs are host-backed sessions too; editor and web tabs have no Pi
    // host, so a fan-out must never address them.
    const targets = hostBackedTabs(get().tabs, exceptTabId);
    await Promise.all(
      targets.map(async (tab) => {
        try {
          const response = (await api.sessions.request({
            tabId: tab.id,
            method: "model.scope.apply",
          })) as { scoped?: unknown[]; enabledModels?: unknown } | undefined;
          get().setModelScopeSnapshot(tab.id, response ?? {});
        } catch (error) {
          // A starting/crashed tab has no live session; it converges on its
          // next session or /reload, so one dead tab must not fail the star.
          // A host that predates `model.scope.apply` still deserves the banner.
          if (isStaleHostError(error)) get().noteStaleHost(tab.id);
        }
        return undefined;
      }),
    );
  },

  /**
   * Pushes `steeringMode` / `followUpMode` into the live agents (plan step 9).
   *
   * A Settings write goes through the control host, so the open sessions keep
   * the modes they were constructed with until reload. Terminal Pi applies both
   * live (`setSteeringMode`/`setFollowUpMode`); the fan-out mirrors
   * `applyModelScopeToTabs`, targeting host-backed tabs only and tolerating a
   * dead one.
   */
  applyQueueModeToTabs: async (exceptTabId) => {
    const api = bridge();
    if (!api?.sessions) return;
    const settings = get().settings;
    const read = (key: "steeringMode" | "followUpMode"): string | null => {
      const value = settings?.project?.[key] ?? settings?.global?.[key];
      return typeof value === "string" ? value : null;
    };
    const steering = read("steeringMode");
    const followUp = read("followUpMode");
    if (!steering && !followUp) return;
    const targets = hostBackedTabs(get().tabs, exceptTabId);
    await Promise.all(
      targets.map(async (tab) => {
        try {
          if (steering) {
            await api.sessions.request({
              tabId: tab.id,
              method: "session.queueMode",
              params: { kind: "steering", mode: steering },
            });
          }
          if (followUp) {
            await api.sessions.request({
              tabId: tab.id,
              method: "session.queueMode",
              params: { kind: "followUp", mode: followUp },
            });
          }
        } catch {
          // A starting/crashed tab converges on its next session or /reload.
        }
        return undefined;
      }),
    );
  },

  restoreQueue: async (tabId) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      const result = (await api.sessions.request({ tabId, method: "clearQueue" })) as {
        cleared?: { steering?: string[]; followUp?: string[] };
        dropped?: number;
      };
      // The host cannot always attribute a cleared text (an older host omits
      // the key); treat that as "nothing discarded". Report it before the
      // empty-text early return so an all-extension clear still says so.
      const dropped = result?.dropped ?? 0;
      if (dropped > 0) get().setHint(discardedQueueHint(dropped));
      // Terminal Pi restores steering first, then follow-ups, each on its own
      // line, so the order the user queued them survives.
      const restored = [
        ...(result?.cleared?.steering ?? []),
        ...(result?.cleared?.followUp ?? []),
      ].join("\n\n");
      if (restored.length === 0) return;
      const current = get().prefs.drafts[tabId] ?? "";
      get().setDraft(tabId, current.length > 0 ? `${restored}\n\n${current}` : restored);
    } catch (error) {
      get().noteFailure(error);
    }
  },

  syncModelScopesFromDisk: async () => {
    const now = Date.now();
    if (now - lastScopeSyncAt < 2_000) return;
    lastScopeSyncAt = now;
    await get().applyModelScopeToTabs();
  },

  sendPromptNow: async (tabId, text, options = {}) => {
    const api = bridge();
    const trimmed = text.trim();
    const tab = get().tabs.find((entry) => entry.id === tabId);
    if (!api?.sessions || !tab || trimmed.length === 0) return false;
    // Second-Send rule (Desktop has no SDK-style input queue): while the
    // canonical refinement is live, an ordinary prompt must not consume the
    // draft it is going to replace. The draft stays editable and nothing is
    // queued; shell and unrelated slash commands take their own paths first.
    if (workflowRefinementLive(get(), tabId)) {
      get().setComposerNotice(tabId, WORKFLOW_REFINEMENT_BUSY_NOTICE);
      set({ hint: WORKFLOW_REFINEMENT_BUSY_NOTICE });
      return false;
    }
    // A published input contribution owns the turn: prose and ! shell commands
    // are refused. Slash commands stay available (the extension decides which
    // ones it allows). No status text is parsed: the extension says it directly.
    if (contributionInputLocked(get().contributions[tabId]) && !trimmed.startsWith("/")) {
      set({
        hint: "An extension owns this turn — use its controls to pause, resume or stop it.",
      });
      return false;
    }
    // Terminal Pi's editor clears in `submitValue` before dispatching. Do the
    // same before any await: a slow wake or a long run must never leave the text
    // in the composer. A refusal restores it above anything typed since.
    const previous = get().prefs.drafts[tabId] ?? "";
    const sequence = beginDraftSend(tabId);
    get().setDraft(tabId, "");
    rememberDraft(tabId, trimmed);
    // A stale idle/stopped tab is verified and repaired before the prompt; the
    // main-side request path is a second safety net, not the first interaction.
    if (tab.status !== "running") {
      const ready = await get().ensureSession(tabId, { force: true });
      if (!ready) {
        restoreDraftAfterRefusal(tabId, previous, sequence);
        return false;
      }
    }
    // Re-read after the ensure: the host may already be streaming while the
    // renderer still showed idle, and a streamed send needs a delivery mode.
    const running = get().tabs.find((entry) => entry.id === tabId)?.status === "running";
    const mode = running ? (options.mode ?? "steer") : undefined;
    // A `[paste #N …]` marker is display sugar: the model must receive the body
    // (plan step 20).
    const params: Record<string, unknown> = {
      text: get().expandPastes(tabId, trimmed),
      // The host resolves this request at the SDK preflight, so the composer is
      // free again immediately (2026-10-26 composer plan).
      ack: "preflight",
    };
    if (options.images && options.images.length > 0) params.images = options.images;
    if (mode) params.streamingBehavior = mode;
    const origin = options.promptOrigin?.trim();
    if (origin) params.promptOrigin = origin;
    try {
      await api.sessions.request({ tabId, method: "prompt", params });
      return true;
    } catch (error) {
      restoreDraftAfterRefusal(tabId, previous, sequence);
      get().noteFailure(error);
      return false;
    }
  },

  /**
   * The send path (plan step 7): a leading `/` is resolved before anything is
   * sent, so an unknown command becomes a hint instead of a literal prompt.
   */
  sendAttachmentPrompt: async (tabId, text, dispatch) => {
    const trimmed = text.trim();
    const tab = get().tabs.find((entry) => entry.id === tabId);
    if (!tab || !bridge()?.attachments) return false;
    // Same narrow rule as an ordinary prompt: a live refinement owns the draft
    // it will replace, so a managed-file send is refused (never queued).
    if (workflowRefinementLive(get(), tabId)) {
      get().setComposerNotice(tabId, WORKFLOW_REFINEMENT_BUSY_NOTICE);
      set({ hint: WORKFLOW_REFINEMENT_BUSY_NOTICE });
      return false;
    }
    const sessionState = get().sessionStates[tabId] as
      { streaming?: unknown; compacting?: unknown; retrying?: unknown } | undefined;
    if (
      tab.status === "running" ||
      sessionState?.streaming === true ||
      sessionState?.compacting === true ||
      sessionState?.retrying === true
    ) {
      set({ hint: "Files can only be sent while the session is idle; they are not queued." });
      return false;
    }
    if (contributionInputLocked(get().contributions[tabId])) {
      set({ hint: "An extension owns this turn — file attachments cannot be sent." });
      return false;
    }
    if (trimmed.startsWith("/") || isShellCommand(trimmed)) {
      set({
        hint: "Commands cannot consume selected files. Send a normal prompt or remove the files.",
      });
      return false;
    }
    const previous = get().prefs.drafts[tabId] ?? "";
    const sequence = beginDraftSend(tabId);
    get().setDraft(tabId, "");
    rememberDraft(tabId, trimmed);
    const ready = await get().ensureSession(tabId, { force: true });
    if (!ready) {
      restoreDraftAfterRefusal(tabId, previous, sequence);
      return false;
    }
    try {
      const result = await dispatch();
      const accepted =
        result === true || (typeof result === "object" && result?.outcome === "accepted");
      if (typeof result === "object" && result !== null) {
        await get().reconcileAttachmentSubmission(tabId, result);
      }
      if (accepted) return true;
      restoreDraftAfterRefusal(tabId, previous, sequence);
      set({ hint: "Files were not sent. Review the attachment tray for the blocking reason." });
      return false;
    } catch (error) {
      restoreDraftAfterRefusal(tabId, previous, sequence);
      get().noteFailure(error);
      return false;
    }
  },

  sendPrompt: async (tabId, text, options = {}) => {
    const trimmedInput = text.trim();
    // Typed refinement intent is resolved BEFORE the managed-file guard so the
    // user gets the refinement notice (and so refinement never silently becomes
    // an attachment turn). The draft and files stay untouched either way.
    if (
      trimmedInput.startsWith("/") &&
      hasAttachmentDraft(tabId) &&
      get().composerCommandRefineIntent(tabId, text)
    ) {
      get().setComposerNotice(tabId, WORKFLOW_REFINEMENT_FILES_NOTICE);
      set({ hint: WORKFLOW_REFINEMENT_FILES_NOTICE });
      return "refused";
    }
    // A selected managed draft owns the send: a menu, palette or direct store
    // caller must never silently send text-only while files are retained.
    if (hasAttachmentDraft(tabId)) {
      set({ hint: "Files are selected — use Send to include them, or remove them first." });
      return "refused";
    }
    // Immediate UI refusal; `sendPromptNow` repeats it as the final backstop.
    if (contributionInputLocked(get().contributions[tabId]) && !trimmedInput.startsWith("/")) {
      set({
        hint: "An extension owns this turn — use its controls to pause, resume or stop it.",
      });
      return "refused";
    }
    if (isShellCommand(trimmedInput)) {
      const excludeFromContext = isExcludedShellCommand(trimmedInput);
      const command = trimmedInput.slice(excludeFromContext ? 2 : 1).trim();
      if (command.length === 0) return "refused";
      const api = bridge();
      if (!api?.sessions) return "refused";
      const tab = get().tabs.find((entry) => entry.id === tabId);
      if (!tab) return "refused";
      // Terminal Pi refuses a second command while one runs. Refusing here too
      // keeps the text in the composer instead of bouncing it off the host.
      const state = get().sessionStates[tabId] as { bashRunning?: boolean } | undefined;
      if (state?.bashRunning === true) {
        set({ hint: "A shell command is already running — press Esc to cancel it first." });
        return "refused";
      }
      // Clear before any await (terminal's editor clears in submitValue): a
      // long command must not hold the text (or the composer's send lock)
      // until the shell exits.
      const previous = get().prefs.drafts[tabId] ?? "";
      const sequence = beginDraftSend(tabId);
      get().setDraft(tabId, "");
      rememberDraft(tabId, trimmedInput);
      if (tab.status !== "running") {
        const ready = await get().ensureSession(tabId, { force: true });
        if (!ready) {
          restoreDraftAfterRefusal(tabId, previous, sequence);
          return "refused";
        }
      }
      try {
        await api.sessions.request({
          tabId,
          method: "bash.run",
          params: { command, excludeFromContext, ack: "started" },
        });
        return "sent";
      } catch (error) {
        restoreDraftAfterRefusal(tabId, previous, sequence);
        get().noteFailure(error);
        return "refused";
      }
    }
    if (trimmedInput.startsWith("/")) {
      const outcome = await get().runCommandInput(tabId, text, options);
      // `handled` covers an executed command, a view switch and an unknown name:
      // in every one of those cases the text was consumed, not sent as prose.
      // The toggle stays armed and no transform is started for a command.
      // A typed transform (plan step 24) reports its own disposition instead;
      // its draft and attachments are never consumed by the clear rules.
      if (outcome.disposition) return outcome.disposition;
      if (outcome.handled) return "handled-command";
    }
    // Plan step 20: an armed transform turns an ordinary agent-message
    // submission into a draft transformation. The decision runs before the
    // normal send path can clear text, remember history or consume attachments;
    // a transformation never calls `prompt`.
    const route = get().composerSendRoute(tabId, text);
    if (route.kind === "refuse") {
      set({ hint: route.hint });
      return "refused";
    }
    if (route.kind === "transform") {
      return startComposerTransformSend(tabId, text, route.control);
    }
    return (await get().sendPromptNow(tabId, text, options)) ? "sent" : "refused";
  },

  composerSendRoute: (tabId, text) => {
    const state = get();
    const tab = state.tabs.find((entry) => entry.id === tabId);
    const bashRunning =
      (state.sessionStates[tabId] as { bashRunning?: boolean } | undefined)?.bashRunning === true;
    return planComposerSend({
      text,
      imageCount: composerDraftFor(state, tabId).attachments.length,
      running: tab?.status === "running",
      bashRunning,
      inputLocked: contributionInputLocked(state.contributions[tabId]),
      queued: queuedComposerMessages(state, tabId) > 0,
      operation: composerOperationDerivedFor(state, tabId),
    });
  },

  composerOperationView: (tabId) => composerOperationDerivedFor(get(), tabId),

  composerOperationOwnsStop: (tabId) => liveComposerOperationFor(get(), tabId) !== undefined,

  workflowRefinementLive: (tabId) => workflowRefinementLive(get(), tabId),

  composerCommandRefineIntent: (tabId, text) => {
    const trimmed = text.trim();
    if (!trimmed.startsWith("/")) return false;
    const parsed = parseCommandInput(trimmed);
    if (!parsed) return false;
    const state = get();
    const known = state.completionCommands[tabId];
    // A cold command cache cannot classify: only a resolved entry may claim
    // refinement intent, so nothing is started from a guess.
    const entry = known?.find((command) => command.name === parsed.name);
    if (!entry) return false;
    const route = composerCommandTransformRouteFor(state, tabId, {
      name: parsed.name,
      argument: parsed.argument,
      ...(entry.source === undefined ? {} : { source: entry.source }),
      ...(entry.sourceInfo === undefined ? {} : { sourceInfo: entry.sourceInfo }),
    });
    return route.kind === "transform";
  },

  refinePromptFromButton: async (tabId) => {
    const state = get();
    const tab = state.tabs.find((entry) => entry.id === tabId);
    if (!tab) return "refused";
    const control = composerOperationStateFor(state, tabId).projection.controls.find(
      isWorkflowComposerControl,
    );
    if (!control) {
      state.setComposerNotice(tabId, "Prompt refinement is not available in this session.");
      return "refused";
    }
    const derived = composerOperationDerivedFor(state, tabId);
    if (derived.isConflict) {
      state.setComposerNotice(
        tabId,
        derived.conflict?.message ?? "The composer is conflicting; resolve it before refining.",
      );
      return "refused";
    }
    if (derived.isRunning || derived.isAwaitingInput) {
      state.setComposerNotice(tabId, WORKFLOW_REFINEMENT_BUSY_NOTICE);
      return "refused";
    }
    if (!control.enabled) {
      state.setComposerNotice(
        tabId,
        control.disabledReason ?? "Prompt refinement is not available right now.",
      );
      return "refused";
    }
    const draft = state.draftSnapshot(tabId);
    const text = draft.text;
    if (text.trim().length === 0) {
      state.setComposerNotice(
        tabId,
        draft.attachments.length > 0
          ? WORKFLOW_REFINEMENT_FILES_NOTICE
          : "Enter a prompt first — the Refine button only rewrites draft text.",
      );
      return "refused";
    }
    const trimmed = text.trim();
    if (trimmed.startsWith("/") || isShellCommand(trimmed)) {
      state.setComposerNotice(
        tabId,
        trimmed === ""
          ? "Enter a prompt first."
          : trimmed.startsWith("/prompt")
            ? "That draft is already a /prompt command — press Enter or Send to refine it."
            : "Refine only rewrites plain draft text — send or clear the command first.",
      );
      return "refused";
    }
    if (hasAttachmentDraft(tabId)) {
      state.setComposerNotice(tabId, WORKFLOW_REFINEMENT_FILES_NOTICE);
      return "refused";
    }
    if (contributionInputLocked(state.contributions[tabId])) {
      state.setComposerNotice(
        tabId,
        "An extension owns this turn — use its controls before refining.",
      );
      return "refused";
    }
    if (tab.status === "running") {
      state.setComposerNotice(tabId, "Refine needs an idle session — wait for the run to finish.");
      return "refused";
    }
    if (
      (state.sessionStates[tabId] as { bashRunning?: boolean } | undefined)?.bashRunning === true
    ) {
      state.setComposerNotice(tabId, "A shell command is running — wait for it or cancel it.");
      return "refused";
    }
    if (queuedComposerMessages(state, tabId) > 0) {
      state.setComposerNotice(tabId, "Clear the queued messages before refining.");
      return "refused";
    }
    return startComposerTransformSend(tabId, text, control, { direct: true });
  },

  cancelComposerOperation: async (tabId) => {
    const operation = liveComposerOperationFor(get(), tabId);
    // Nothing live owns the key: let the caller fall through to its own stop
    // path (Review pause, bash abort, ordinary turn abort).
    if (!operation) return false;
    const key = `${tabId}:${operation.requestId}`;
    if (composerCancelInFlight.has(key)) return true;
    composerCancelInFlight.add(key);
    try {
      // Settle locally FIRST. The host echoes a `cancelled` result frame for
      // every composer.cancel; because this record is already terminal by the
      // time that frame arrives, the frame's pre-dispatch capture is terminal
      // and cannot re-restore over the draft or replace the exact notice.
      if (operation.operationId === undefined) {
        // The receipt has not named the host job yet. Remember that this exact
        // request is cancelled so the late receipt can dispose the host job.
        fenceComposerRequestCancelled(tabId, operation.requestId);
        settleComposerCancellation(tabId, operation, { sendHostCancel: false });
        return true;
      }
      settleComposerCancellation(tabId, operation, { sendHostCancel: false });
      const api = bridge();
      if (!api?.sessions) return true;
      try {
        await api.sessions.request({
          tabId,
          method: "composer.cancel",
          params: {
            contract: COMPOSER_TRANSFORM_CONTRACT,
            requestId: operation.requestId,
            operationId: operation.operationId,
            reason: "cancelled by the user",
            at: Date.now(),
          },
        });
      } catch (error) {
        // The local draft/notice are already settled; the host may still finish
        // a model call, but its late result is ignored.
        set({ hint: `The refinement could not be cancelled — ${errorMessage(error)}` });
      }
      return true;
    } finally {
      composerCancelInFlight.delete(key);
    }
  },

  cancelComposerOperationForQuestionnaire: async (tabId) => {
    if (!composerOperationDerivedFor(get(), tabId).isAwaitingInput) return false;
    return get().cancelComposerOperation(tabId);
  },

  applyComposerOperationEvent: (tabId, event) => {
    const state = get();
    const base = composerOperationStateFor(state, tabId);
    const next = reduceComposerOperation(base, event, Date.now());
    // The reducer returns its input object for an unknown/no-op frame, so a
    // replayed or malformed event never churns the store.
    if (next === base) return;
    set({ composerOperations: { ...state.composerOperations, [tabId]: next } });
  },

  setComposerControlArmed: (tabId, ownerId, controlId, armed) => {
    // Desktop has no arming step for the canonical Workflow refinement: the
    // typed `/prompt` entrance and the composer button are both explicit, so a
    // legacy checked/arm value must never redirect a later ordinary Send.
    if (ownerId === WORKFLOW_OWNER_ID) return;
    get().applyComposerOperationEvent(tabId, { type: "arm", ownerId, controlId, armed });
  },

  reconcileComposerOperation: (tabId, options) => reconcileComposerOperationTab(tabId, options),

  invalidateComposerOperation: (tabId, kind, message) =>
    invalidateComposerOperationTab(tabId, kind, message),

  recoverComposerAppliedReceipts: (tabId) => recoverComposerAppliedReceiptsForTab(tabId),

  loadCommands: async (tabId, options = {}) => {
    const cached = get().completionCommands[tabId];
    if (cached && !options.refresh) return cached;
    const api = bridge();
    if (!api?.sessions) return cached ?? [];
    try {
      const response = (await api.sessions.request({ tabId, method: "commands.list" })) as
        | {
            commands?: HostCommandEntry[];
            refinement?: WorkflowRefinementProvenance;
          }
        | undefined;
      const commands = Array.isArray(response?.commands) ? response.commands : [];
      const refinement = response?.refinement;
      set({
        completionCommands: { ...get().completionCommands, [tabId]: commands },
        ...(refinement && typeof refinement === "object"
          ? { refinementProvenance: { ...get().refinementProvenance, [tabId]: refinement } }
          : {}),
      });
      return commands;
    } catch (error) {
      get().noteFailure(error);
      return cached ?? [];
    }
  },

  invalidateCommands: (tabId) => {
    const { [tabId]: _removed, ...rest } = get().completionCommands;
    const { [tabId]: _stale, ...provenance } = get().refinementProvenance;
    set({ completionCommands: rest, refinementProvenance: provenance });
  },

  completeCommandArguments: async (tabId, name, prefix) => {
    const api = bridge();
    if (!api?.sessions) return null;
    try {
      const response = await api.sessions.request({
        tabId,
        method: "commands.complete",
        params: { name, prefix },
      });
      if (isUnsupportedCommandComplete(response)) {
        get().noteStaleHost(tabId);
        return null;
      }
      get().clearStaleHost(tabId);
      return parseCommandCompleteResult(response);
    } catch (error) {
      if (isStaleHostError(error)) get().noteStaleHost(tabId);
      return null;
    }
  },

  completeAppCommandArguments: async (tabId, name, prefix) => {
    // The catalog is fetched lazily: a command line should not issue a host
    // request per keystroke, only the first `/model` completion of a tab.
    if (name === "model" && get().modelCatalog[tabId] === undefined) {
      await get().loadModels(tabId);
    }
    if (name === "login" && !get().providersLoaded) {
      await get().loadProviders();
    }
    const state = get();
    const levels = state.thinkingLevels[tabId] ?? thinkingLevelsOf(state.sessionStates[tabId]);
    return appArgumentItems(name, prefix, {
      models: state.modelCatalog[tabId] ?? [],
      thinkingLevels: levels,
      providers: state.providers,
    });
  },

  loadFiles: async (tabId, options = {}) => {
    const cached = get().completionFiles[tabId];
    const fresh = cached !== undefined && Date.now() - cached.fetchedAt < FILE_CACHE_TTL_MS;
    if (cached && fresh && !options.refresh) return cached;
    const api = bridge();
    if (!api?.sessions) return cached ?? null;
    try {
      const response = (await api.sessions.request({ tabId, method: "files.list" })) as
        { files?: unknown; root?: unknown; truncated?: unknown } | undefined;
      const entry: FileCacheEntry = {
        files: Array.isArray(response?.files) ? response.files.map((file) => String(file)) : [],
        root: typeof response?.root === "string" ? response.root : "",
        truncated: response?.truncated === true,
        fetchedAt: Date.now(),
      };
      set({ completionFiles: { ...get().completionFiles, [tabId]: entry } });
      return entry;
    } catch (error) {
      get().noteFailure(error);
      return cached ?? null;
    }
  },

  runCommandInput: async (tabId, text, options = {}) => {
    if (hasAttachmentDraft(tabId)) {
      // A typed refinement with files selected explains itself as a refinement,
      // not as a generic "commands cannot consume files" refusal.
      if (text.trim().startsWith("/") && get().composerCommandRefineIntent(tabId, text)) {
        get().setComposerNotice(tabId, WORKFLOW_REFINEMENT_FILES_NOTICE);
        set({ hint: WORKFLOW_REFINEMENT_FILES_NOTICE });
        return { handled: true, sent: false, disposition: "refused" as const };
      }
      set({ hint: "Commands cannot consume selected files. Send a normal prompt or remove them." });
      return { handled: true, sent: false };
    }
    const preferredSource = options.preferredSource;
    const context = (hostCommands: HostCommandEntry[]) =>
      resolveCommandInput(text, {
        hostCommands,
        ...(preferredSource ? { preferredSource } : {}),
      });
    const hostCommands = await get().loadCommands(tabId);
    const resolution = context(hostCommands);

    if (resolution.kind === "not-a-command") return { handled: false, sent: false };

    if (resolution.kind === "unknown") {
      // The cache can be stale after `/reload` or a resumed session. Refresh
      // once; a valid command must never be swallowed as a typo.
      const fresh = await get().loadCommands(tabId, { refresh: true });
      const retry = context(fresh);
      if (retry.kind !== "unknown") return get().runCommandInput(tabId, text, options);
      set({ hint: `Unknown command /${resolution.name} — press / to list commands.` });
      return { handled: true, sent: false };
    }

    // Extension commands run directly in the host, exactly like terminal Pi:
    // this works while the agent is streaming and needs no send mode. Prompt
    // templates and /skill:* keep the `prompt` path so the SDK expands them.
    if (resolution.kind === "host") {
      const { name, argument, command } = resolution;
      if (command.source !== "extension") {
        const sent = await get().sendPromptNow(tabId, text, {
          ...options,
          promptOrigin: text.trim(),
        });
        return { handled: true, sent };
      }

      // Plan step 24: when this extension command is a composer publisher's
      // advertised transform entrance, the literal arguments run through the
      // same structured operation as an armed Send. That happens before any
      // clear/history/attachment consumption, and it never falls through to the
      // generic handler, which would drop the attachments and report a
      // text-only refinement as a success.
      //
      // Desktop has no refinement ARMING step. The legacy `/prompt-refine`
      // toggle is gone; only the typed transform route below can start work.
      const typed = composerCommandTransformRouteFor(get(), tabId, {
        name,
        argument,
        source: command.source,
        sourceInfo: command.sourceInfo,
      });
      if (typed.kind === "refuse") {
        // A refused refinement explains itself AT the composer (the status-bar
        // hint alone is easy to miss and reads like nothing happened), while
        // the draft, attachments and history stay byte-for-byte untouched.
        get().setComposerNotice(tabId, typed.hint);
        set({ hint: typed.hint });
        return { handled: true, sent: false, disposition: "refused" };
      }
      if (typed.kind === "transform") {
        const disposition = await startComposerTransformSend(tabId, text, typed.control, {
          literalText: typed.text,
          arm: true,
        });
        return { handled: true, sent: false, disposition };
      }

      const outcome = await get().runExtensionCommand(tabId, name, argument);
      if (outcome === "ran") {
        get().setDraft(tabId, "");
        rememberDraft(tabId, text);
        return { handled: true, sent: true };
      }

      if (outcome === "missing") {
        const fresh = await get().loadCommands(tabId, { refresh: true });
        const retry = context(fresh);
        if (retry.kind === "host" && retry.command.source === "extension") {
          const retried = await get().runExtensionCommand(tabId, retry.name, retry.argument);
          if (retried === "ran") {
            get().setDraft(tabId, "");
            rememberDraft(tabId, text);
            return { handled: true, sent: true };
          }
          if (retried === "missing") {
            set({ hint: `/${name} is no longer available — run /reload and try again.` });
            return { handled: true, sent: false };
          }
        } else if (retry.kind === "unknown") {
          set({ hint: `/${name} is no longer available — run /reload and try again.` });
          return { handled: true, sent: false };
        } else {
          // The command changed kind (e.g. became a prompt template): dispatch
          // again against the freshly cached list.
          return get().runCommandInput(tabId, text, options);
        }
      }

      // Direct execution is unavailable (an older host): keep the legacy prompt
      // path, with the caller's mode/images forwarded so it still works while
      // streaming.
      const sent = await get().sendPromptNow(tabId, text, {
        ...options,
        promptOrigin: text.trim(),
      });
      return { handled: true, sent };
    }

    const { name, argument, command } = resolution;
    const action = command.action;
    get().setDraft(tabId, "");

    if (action.kind === "pending") {
      set({ hint: `/${name}: ${action.message}` });
      return { handled: true, sent: false };
    }
    if (action.kind === "help") {
      set({ hint: `Commands: ${appCommandNames().join("  ·  ")}` });
      return { handled: true, sent: false };
    }
    if (action.kind === "view") {
      // `/login <provider>` opens the provider's sheet; an unknown or ambiguous
      // ref seeds the Connections search instead (the desktop equivalent of
      // Pi's provider selector). Bare `/login` keeps today's view.
      if (
        action.view === "connections" &&
        command.argumentKind === "provider" &&
        argument.length > 0
      ) {
        if (!get().providersLoaded) await get().loadProviders();
        const reference = argument.trim().toLowerCase();
        const matches = get().providers.filter(
          (provider) =>
            provider.id.toLowerCase() === reference || provider.label.toLowerCase() === reference,
        );
        if (matches.length === 1 && matches[0]) {
          get().openConnections({ providerId: matches[0].id });
        } else {
          get().openConnections({ query: argument });
        }
        return { handled: true, sent: false };
      }
      set({ view: action.view, hint: null });
      return { handled: true, sent: false };
    }
    // The unified scope editor is the model picker: scoped models first, the
    // star toggles them. It must never take `/model`'s exact-match shortcut, or
    // `/scoped-models provider/id` would switch the model instead of filtering.
    if (action.kind === "scope") {
      if (argument.length > 0) {
        get().openPicker("model", { search: argument });
      } else {
        get().openPicker("model");
      }
      void get().loadModels(tabId);
      return { handled: true, sent: false };
    }
    if (action.kind === "picker") {
      if (action.picker === "model") {
        // `/model provider/id` sets an exact match directly; anything else
        // opens the picker with the search prefilled (Pi's handleModelCommand).
        if (argument.length > 0) {
          if (get().modelCatalog[tabId] === undefined) await get().loadModels(tabId);
          const exact = findExactModelEntry(get().modelCatalog[tabId] ?? [], argument);
          if (exact) {
            set({ pickerError: null });
            await get().setModel(tabId, exact, { persist: false });
            const failure = get().pickerError;
            if (failure) {
              get().openPicker("model", { search: argument });
              set({ pickerError: failure });
              return { handled: true, sent: false };
            }
            return { handled: true, sent: true };
          }
          get().openPicker("model", { search: argument });
          void get().loadModels(tabId);
          return { handled: true, sent: false };
        }
        get().openPicker("model");
        void get().loadModels(tabId);
        return { handled: true, sent: false };
      }

      // `/thinking <level>` sets an exact level; an unknown level is an error
      // with the available list (Pi's handleThinkingCommand).
      if (argument.length > 0) {
        const levels = orderThinkingLevels(
          get().thinkingLevels[tabId] ?? thinkingLevelsOf(get().sessionStates[tabId]),
        );
        const wanted = argument.trim().toLowerCase();
        const level = levels.find((candidate) => candidate.toLowerCase() === wanted);
        if (level) {
          await get().setThinking(tabId, level, { persist: false });
          return { handled: true, sent: true };
        }
        set({
          hint:
            levels.length > 0
              ? `Unknown thinking level "${argument}". Available: ${levels.join(", ")}.`
              : `Unknown thinking level "${argument}". This model reports no thinking levels.`,
        });
        return { handled: true, sent: false };
      }
      get().openPicker("thinking");
      return { handled: true, sent: false };
    }
    if (action.kind === "trust") {
      const cwd = get().tabs.find((tab) => tab.id === tabId)?.cwd ?? get().project?.path;
      if (!cwd) {
        set({ hint: "Open a project first — trust applies to a project folder." });
        return { handled: true, sent: false };
      }
      const raised = await get().openTrustPrompt(cwd);
      if (!raised)
        set({ hint: "This project is already trusted or ships nothing that needs a decision." });
      return { handled: true, sent: false };
    }
    if (action.kind === "browser") {
      await get().openSessionBrowser();
      return { handled: true, sent: false };
    }
    if (action.kind === "tree") {
      await get().openSessionTree(tabId);
      return { handled: true, sent: false };
    }
    if (action.kind === "fork") {
      await get().openFork(tabId);
      return { handled: true, sent: false };
    }
    if (action.kind === "export") {
      const format = argument.trim().toLowerCase();
      if (format.length === 0 || format === "html") {
        get().requestExport(tabId, "html");
      } else if (format === "jsonl") {
        get().requestExport(tabId, "jsonl");
      } else {
        set({ hint: `Unknown export format "${format}". Use /export html or /export jsonl.` });
      }
      return { handled: true, sent: false };
    }
    if (action.kind === "import") {
      await get().requestImport(tabId, argument.length > 0 ? argument : undefined);
      return { handled: true, sent: false };
    }
    if (action.kind === "changelog") {
      await get().openChangelog();
      return { handled: true, sent: false };
    }
    if (action.kind === "hotkeys") {
      set({ shortcutsHelpOpen: true });
      return { handled: true, sent: false };
    }
    if (action.kind === "quit") {
      await get().closeTab(tabId);
      return { handled: true, sent: false };
    }
    if (action.kind === "share") {
      await get().openShare(tabId);
      return { handled: true, sent: false };
    }
    if (action.kind === "bug") {
      await get().openBugReport(tabId, argument);
      return { handled: true, sent: false };
    }
    if (action.kind === "copyLast") {
      await get().copyLastAssistant(tabId);
      return { handled: true, sent: false };
    }
    if (action.kind === "sessionInfo") {
      await get().openSessionInfo(tabId);
      return { handled: true, sent: false };
    }
    if (action.requiresArgument && argument.length === 0) {
      set({ hint: `/${name} needs ${command.argumentHint ?? "an argument"}.` });
      return { handled: true, sent: false };
    }

    const api = bridge();
    if (!api?.sessions) {
      set({ hint: "The preload bridge is unavailable." });
      return { handled: true, sent: false };
    }
    try {
      await api.sessions.request({
        tabId,
        method: action.method,
        params: action.params ? action.params(argument) : {},
      });
      // A new/cloned/reloaded session has a fresh extension runner.
      if (
        action.method === "session.new" ||
        action.method === "session.clone" ||
        action.method === "session.reload"
      ) {
        get().invalidateCommands(tabId);
      }
      return { handled: true, sent: true };
    } catch (error) {
      get().noteFailure(error);
      return { handled: true, sent: false };
    }
  },

  runContributionAction: async (tabId, ownerId, id) => {
    const api = bridge();
    if (!api?.sessions) return false;
    // A gesture for a tab that no longer exists is a stale click on virtual DOM:
    // never send it to a host that has already been torn down.
    if (!get().tabs.some((tab) => tab.id === tabId)) return false;
    const actionKey = `${ownerId}\u0000${id}`;
    const inFlight = get().contributionActions[tabId] ?? {};
    // One gesture, one request: a second click while the first is pending is
    // ignored, while unrelated actions on the same bar stay usable.
    if (inFlight[actionKey]) return false;
    const token = beginContributionRead(tabId);
    const sessionEpoch = get().sessionEpochs[tabId] ?? 0;
    set({
      contributionActions: {
        ...get().contributionActions,
        [tabId]: { ...inFlight, [actionKey]: true },
      },
    });
    const stillCurrent = (): boolean =>
      contributionReadIsCurrent(tabId, token) && (get().sessionEpochs[tabId] ?? 0) === sessionEpoch;
    try {
      const response = await api.sessions.request({
        tabId,
        method: "contributions.run",
        params: { ownerId, id },
      });
      if (!stillCurrent()) return false;
      // The host answers `{ran, error?}`. `ran:true` can accompany a throwing
      // handler, and an error-free acknowledgement still does not prove a mode
      // transition: the next published snapshot is the only authority.
      const result = parseContributionRunResult(response);
      if (!result.ok) get().noteFailure(new Error(result.reason));
      // Converge through the guarded read path; no optimistic label change and
      // no automatic replay of a refused/uncertain request.
      void get().refreshContributions(tabId);
      return result.ok;
    } catch (error) {
      if (stillCurrent()) {
        get().noteFailure(error);
        void get().refreshContributions(tabId);
      }
      return false;
    } finally {
      const pending = { ...(get().contributionActions[tabId] ?? {}) };
      if (pending[actionKey]) {
        delete pending[actionKey];
        set({
          contributionActions: {
            ...get().contributionActions,
            [tabId]: pending,
          },
        });
      }
    }
  },

  runExtensionCommand: async (tabId, name, args) => {
    const api = bridge();
    if (!api?.sessions) return "unavailable";
    try {
      const response = await api.sessions.request({
        tabId,
        method: "commands.run",
        params: { name, args, ack: "started" },
      });
      return parseCommandRunResult(response).ran ? "ran" : "missing";
    } catch {
      // An older host answers `not_implemented`; callers decide whether to fall
      // back to a prompt (the composer) or explain the requirement (the bars).
      return "unavailable";
    }
  },

  stopRun: async (tabId) => {
    // Stop is the same user stop as Esc: the current refinement is cancelled
    // first, and only then does an ordinary bash/retry/compaction/turn stop run.
    if (get().composerOperationOwnsStop(tabId)) {
      await get().cancelComposerOperation(tabId);
      return;
    }
    const api = bridge();
    if (!api?.sessions) return;
    try {
      // Esc while a `!` command runs cancels the command, not the agent turn.
      const state = get().sessionStates[tabId] as
        { bashRunning?: boolean; retrying?: boolean; compacting?: boolean } | undefined;
      if (state?.bashRunning === true) {
        await api.sessions.request({ tabId, method: "bash.abort" });
        return;
      }
      // A retry/compaction is a run of its own: cancel it rather than aborting a
      // turn that has not started yet (terminal Pi's Esc does the same).
      if (state?.retrying === true) {
        await api.sessions.request({ tabId, method: "session.abortRetry" });
        return;
      }
      if (state?.compacting === true) {
        await api.sessions.request({ tabId, method: "session.abortCompaction" });
        return;
      }
      // The RPC recipe: take the queue back first, abort, then hand the queued
      // text to the editor so a cancelled run never loses what the user typed.
      const result = (await api.sessions.request({ tabId, method: "clearQueue" })) as {
        cleared?: { steering?: string[]; followUp?: string[] };
        dropped?: number;
      };
      // Report the discarded extension turns before the conditional draft
      // restore: a clear that restored nothing still discarded a turn.
      const dropped = result?.dropped ?? 0;
      if (dropped > 0) get().setHint(discardedQueueHint(dropped));
      await api.sessions.request({ tabId, method: "abort" });
      const restored = [
        ...(result?.cleared?.steering ?? []),
        ...(result?.cleared?.followUp ?? []),
      ].join("\n\n");
      if (restored.length > 0) get().setDraft(tabId, restored);
    } catch (error) {
      get().noteFailure(error);
    }
  },

  clearQueue: async (tabId) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      const result = (await api.sessions.request({ tabId, method: "clearQueue" })) as {
        dropped?: number;
      };
      const dropped = result?.dropped ?? 0;
      if (dropped > 0) get().setHint(discardedQueueHint(dropped));
    } catch (error) {
      get().noteFailure(error);
    }
  },

  abortRetry: async (tabId) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      await api.sessions.request({ tabId, method: "session.abortRetry" });
    } catch (error) {
      get().noteFailure(error);
    }
  },

  abortCompaction: async (tabId) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      await api.sessions.request({ tabId, method: "session.abortCompaction" });
    } catch (error) {
      get().noteFailure(error);
    }
  },

  historyStep: (tabId, direction, caret = 0) => {
    const state = get();
    const step = stepPromptHistory({
      direction,
      entries: mergePromptHistory(state.draftHistory[tabId] ?? [], state.historySeed[tabId] ?? []),
      browse: state.historyBrowse[tabId],
      draft: state.prefs.drafts[tabId] ?? "",
      caret,
    });
    if (step.kind === "none") return step;
    set({
      historyBrowse: step.browse
        ? { ...state.historyBrowse, [tabId]: step.browse }
        : omitKey(state.historyBrowse, tabId),
    });
    // pi-tui's `navigateHistory` writes through `setTextInternal`, which must not
    // exit the browsing state it just set; do not route this through `setDraft`.
    writeComposerDraft(tabId, step.text);
    return step;
  },

  // ---- Connections: providers, credentials and sign-in (plan step 9) ----

  loadProviders: () =>
    singleFlight("providers", async () => {
      const api = bridge();
      if (!api?.sessions) return;
      try {
        const result = (await api.sessions.request({
          tabId: CONTROL_TAB_ID,
          method: "providers.list",
        })) as { providers?: ProviderSummary[] };
        set({ providers: result.providers ?? [], providersLoaded: true, providersError: null });
      } catch (error) {
        set({
          providersLoaded: true,
          providersError: error instanceof Error ? error.message : String(error),
        });
      }
    }),

  setProviderKey: async (providerId, apiKey) => {
    const api = bridge();
    if (!api?.sessions) throw new Error("The preload bridge is unavailable.");
    // The key travels one way: it is sent and never read back.
    await api.sessions.request({
      tabId: CONTROL_TAB_ID,
      method: "providers.setKey",
      params: { providerId, apiKey },
    });
    await get().loadProviders();
  },

  logoutProvider: async (providerId) => {
    const api = bridge();
    if (!api?.sessions) return;
    await api.sessions.request({
      tabId: CONTROL_TAB_ID,
      method: "providers.logout",
      params: { providerId },
    });
    await get().loadProviders();
  },

  startProviderLogin: async (providerId) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      const result = (await api.sessions.request({
        tabId: CONTROL_TAB_ID,
        method: "providers.login",
        params: { providerId },
      })) as { loginId?: string };
      if (result?.loginId) {
        set({
          providerLogin: {
            loginId: result.loginId,
            providerId,
            status: "running",
            message: null,
            url: null,
            deviceCode: null,
            prompt: null,
          },
        });
      }
    } catch (error) {
      get().noteFailure(error);
    }
  },

  cancelProviderLogin: async () => {
    const login = get().providerLogin;
    const api = bridge();
    if (!login || !api?.sessions) return;
    if (login.status === "running") {
      // Abort first so the flow stops even if the dialog is gone next tick.
      try {
        await api.sessions.request({
          tabId: CONTROL_TAB_ID,
          method: "providers.cancel",
          params: { loginId: login.loginId },
        });
      } catch {
        // The flow may already have finished; the terminal event is authoritative.
      }
    }
    set({ providerLogin: null });
  },

  dismissProviderLogin: () => {
    void get().cancelProviderLogin();
  },

  answerProviderLogin: async (value) => {
    const login = get().providerLogin;
    const api = bridge();
    if (!login?.prompt || !api?.sessions) return;
    try {
      await api.sessions.request({
        tabId: CONTROL_TAB_ID,
        method: "oi.respond",
        params: { id: login.prompt.id, value },
      });
      set({ providerLogin: { ...login, prompt: null } });
    } catch (error) {
      get().noteFailure(error);
    }
  },

  applyControlEvent: (entry) => {
    if (entry.event === PACKAGE_PROGRESS_EVENT) {
      const progress = sanitizePackageProgress(entry.payload);
      if (!progress) return;
      // A finished operation clears the indicator; the request's own resolution
      // also clears it, so a dropped event can never wedge the UI.
      set({
        packageProgress:
          progress.phase === "complete" || progress.phase === "error" ? null : progress,
      });
      return;
    }

    if (entry.event === PACKAGES_CHANGED_EVENT) {
      // Another window (or the host itself) changed the package list. The payload
      // names the mutation's source, so the update entries it invalidated vanish
      // immediately instead of waiting for the next sweep.
      const payload = entry.payload as { source?: unknown } | undefined;
      const source = typeof payload?.source === "string" ? payload.source : null;
      if (source !== null) {
        set({
          packageUpdates: dropPackageUpdates(get().packageUpdates, source === "*" ? null : source),
        });
      }
      void get().loadPackages({ refresh: true });
      return;
    }

    if (entry.event === PROVIDER_LOGIN_EVENT) {
      const event = entry.payload as ProviderLoginEvent | undefined;
      if (!event) return;

      if (event.phase === "started") {
        set({
          providerLogin: {
            loginId: event.loginId,
            providerId: event.providerId,
            status: "running",
            message: null,
            url: null,
            deviceCode: null,
            prompt: null,
          },
        });
        return;
      }

      const current = get().providerLogin;
      // A late event from a previous attempt must not reopen a closed dialog.
      if (current && current.loginId !== event.loginId) return;
      const base: ProviderLoginState = current ?? {
        loginId: event.loginId,
        providerId: event.providerId,
        status: "running",
        message: null,
        url: null,
        deviceCode: null,
        prompt: null,
      };

      if (event.phase === "progress") {
        const next: ProviderLoginState = { ...base };
        if (event.event.type === "progress" || event.event.type === "info") {
          next.message = event.event.message;
        } else if (event.event.type === "auth_url") {
          next.url = event.event.url;
          next.message = event.event.instructions ?? "Finish signing in in your browser.";
          // System browser by default (plan step 9); an in-app tab is step 21.
          void bridge()?.openExternal(event.event.url);
        } else if (event.event.type === "device_code") {
          next.deviceCode = {
            userCode: event.event.userCode,
            verificationUri: event.event.verificationUri,
          };
          next.message = `Enter code ${event.event.userCode}`;
          void bridge()?.openExternal(event.event.verificationUri);
        }
        set({ providerLogin: next });
        return;
      }

      const status =
        event.phase === "done" ? "done" : event.phase === "error" ? "error" : "cancelled";
      const message =
        event.phase === "error"
          ? event.message
          : event.phase === "done"
            ? "Signed in."
            : "Cancelled.";
      set({ providerLogin: { ...base, status, message, prompt: null } });
      if (event.phase === "done") void get().loadProviders();
      return;
    }

    if (entry.event === "oi.request") {
      const payload = entry.payload as { id?: unknown; params?: unknown } | undefined;
      if (!payload || typeof payload.id !== "string" || !isProviderLoginPrompt(payload.params)) {
        return;
      }
      const login = get().providerLogin;
      if (!login || login.loginId !== payload.params.loginId) return;
      set({
        providerLogin: { ...login, prompt: { id: payload.id, prompt: payload.params.prompt } },
      });
    }
  },

  loadCustomProviders: async () => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      const result = (await api.sessions.request({
        tabId: CONTROL_TAB_ID,
        method: "providers.custom",
        params: { action: "list" },
      })) as { providers?: CustomProviderSummary[] };
      set({
        customProviders: result.providers ?? [],
        customProvidersLoaded: true,
        customProvidersError: null,
      });
    } catch (error) {
      set({
        customProvidersLoaded: true,
        customProvidersError: error instanceof Error ? error.message : String(error),
      });
    }
  },

  saveCustomProvider: async (input) => {
    const api = bridge();
    if (!api?.sessions) throw new Error("The preload bridge is unavailable.");
    await api.sessions.request({
      tabId: CONTROL_TAB_ID,
      method: "providers.custom",
      params: { action: "set", provider: input },
    });
    await get().loadCustomProviders();
  },

  deleteCustomProvider: async (providerId) => {
    const api = bridge();
    if (!api?.sessions) return;
    await api.sessions.request({
      tabId: CONTROL_TAB_ID,
      method: "providers.custom",
      params: { action: "remove", providerId },
    });
    await get().loadCustomProviders();
  },

  // ---- Pi settings (plan step 12) ----

  loadSettings: (options) => {
    const cwd = get().project?.path ?? null;
    return singleFlight(`settings:${cwd ?? ""}`, async () => {
      const api = bridge();
      if (!api?.sessions) return;
      const current = get();
      if (!options?.refresh && current.settingsLoaded && current.settingsCwd === cwd) return;
      set({ settingsBusy: true, settingsError: null });
      try {
        const snapshot = (await api.sessions.request({
          tabId: CONTROL_TAB_ID,
          method: "settings.get",
          params: { cwd },
        })) as SettingsSnapshot;
        set(settingsStateFrom(snapshot, cwd));
        const active = get().activeTabId;
        get().noteDefaultModelProblem(
          defaultModelProblemOf(get().settings, active ? (get().modelCatalog[active] ?? []) : []),
        );
      } catch (error) {
        set({ settingsBusy: false, settingsLoaded: true, settingsError: errorMessage(error) });
      }
    });
  },

  setSetting: async (key, value, scope) => {
    const api = bridge();
    if (!api?.sessions) {
      set({ settingsError: "The preload bridge is unavailable." });
      return false;
    }
    const cwd = get().project?.path ?? null;
    set({ settingsBusy: true, settingsError: null });
    try {
      const snapshot = (await api.sessions.request({
        tabId: CONTROL_TAB_ID,
        method: "settings.set",
        params: { cwd, key, value, scope },
      })) as SettingsSnapshot;
      set(settingsStateFrom(snapshot, cwd));
      // The scope lives on the live session too. A Settings edit must reach the
      // open tabs without waiting for a reload, or the dialog's stars and the
      // extension pickers would disagree with the file.
      if (key === "enabledModels") {
        await get().applyModelScopeToTabs();
      }
      // Queue delivery modes are copied into the agent at construction; a
      // settings edit must reach the live sessions without a reload.
      if (key === "steeringMode" || key === "followUpMode") {
        await get().applyQueueModeToTabs();
      }
      return true;
    } catch (error) {
      set({ settingsBusy: false, settingsError: errorMessage(error) });
      return false;
    }
  },

  writeRawSettings: async (scope, document) => {
    const api = bridge();
    if (!api?.sessions) {
      set({ settingsError: "The preload bridge is unavailable." });
      return false;
    }
    const cwd = get().project?.path ?? null;
    set({ settingsBusy: true, settingsError: null });
    try {
      const snapshot = (await api.sessions.request({
        tabId: CONTROL_TAB_ID,
        method: "settings.raw",
        params: { cwd, scope, document },
      })) as SettingsSnapshot;
      set(settingsStateFrom(snapshot, cwd));
      return true;
    } catch (error) {
      set({ settingsBusy: false, settingsError: errorMessage(error) });
      return false;
    }
  },

  flushSettings: async () => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      const result = (await api.sessions.request({
        tabId: CONTROL_TAB_ID,
        method: "settings.flush",
        params: { cwd: get().project?.path ?? null },
      })) as { errors?: SettingsErrorInfo[] };
      set({ settingsErrors: result.errors ?? [] });
    } catch (error) {
      set({ settingsError: errorMessage(error) });
    }
  },

  reloadSettings: async () => {
    set({ settingsExternalEdit: false });
    await get().loadSettings({ refresh: true });
    await get().applyModelScopeToTabs();
  },

  checkExternalSettingsEdit: async () => {
    const api = bridge();
    const before = get().settingsMtimes;
    if (!api?.sessions || !get().settingsFiles) return false;
    try {
      const snapshot = (await api.sessions.request({
        tabId: CONTROL_TAB_ID,
        method: "settings.get",
        params: { cwd: get().project?.path ?? null },
      })) as SettingsSnapshot;
      const external = snapshot.files.global.mtimeMs !== before.global;
      if (external) {
        set({ settingsExternalEdit: true });
        void get().applyModelScopeToTabs();
      }
      return external;
    } catch {
      return false;
    }
  },

  resetSetting: async (key, scope) => {
    const field = findSettingsField(key);
    if (!field) return;
    await get().setSetting(key, field.default === undefined ? undefined : field.default, scope);
  },

  resetScope: async (scope) => {
    // Global resets to Pi's documented defaults; project resets to “no overrides”.
    const document = scope === "global" ? settingsDefaultsDocument() : {};
    await get().writeRawSettings(scope, document);
  },

  effectiveSetting: (key) => {
    const settings = get().settings;
    if (!settings) return undefined;
    return getSettingsValue(mergeSettingsScopes(settings.global, settings.project), key);
  },

  // ---- Extensions hub (plan step 13) ----

  loadResources: (options) =>
    singleFlight("resources", async () => {
      const api = bridge();
      if (!api?.sessions) return;
      // The target is the active session tab when one is restored; before the
      // tab table lands `resourcesTarget` can only answer CONTROL, and the
      // catalogue then lands against the wrong host (2026-11-07 plan).
      // An empty table may still be *arriving*; a table that already has rows
      // (a push landed first) is authoritative and must not be re-read.
      if (!get().tabsLoaded && get().tabs.length === 0) {
        await get()
          .loadTabs()
          .catch(() => undefined);
      }
      const target = resourcesTarget(get());
      const cwd = resourcesCwd(get(), target);
      const current = get();
      if (
        options?.refresh !== true &&
        current.resourcesLoaded &&
        current.resourcesTabId === target &&
        current.resourcesCwd === cwd
      ) {
        return;
      }
      set({ resourcesBusy: true, resourcesError: null });
      try {
        const raw = await api.sessions.request({
          tabId: target,
          method: "resources.list",
          params: { cwd, refresh: options?.refresh === true },
        });
        set({
          resources: sanitizeResourcesSnapshot(raw),
          resourcesLoaded: true,
          resourcesBusy: false,
          resourcesError: null,
          resourcesTabId: target,
          resourcesCwd: cwd,
        });
      } catch (error) {
        set({
          resourcesBusy: false,
          resourcesLoaded: true,
          resourcesError: errorMessage(error),
        });
      }
    }),

  toggleResource: async (resource, enabled) => {
    const api = bridge();
    if (!api?.sessions) {
      set({ resourcesError: "The preload bridge is unavailable." });
      return false;
    }
    if (!get().settings) await get().loadSettings();
    const settings = get().settings;
    if (!settings) {
      set({ resourcesError: "Pi settings could not be read, so the toggle was not written." });
      return false;
    }
    const key = resource.settingsKey;
    const scope = settingsScopeForResource(resource.scope);
    if (
      scope === "project" &&
      settingsTargetForProject(get(), get().project?.path ?? null) !== "project"
    ) {
      set({
        resourcesError:
          "Enable project settings for this project before toggling a project resource.",
      });
      return false;
    }
    const document = scope === "project" ? settings.project : settings.global;
    const currentValue = getSettingsValue(document, key);
    const entries = Array.isArray(currentValue)
      ? currentValue.filter((entry): entry is string => typeof entry === "string")
      : [];
    const next = applyResourceOverride(entries, resource.overridePath, enabled);
    const ok = await get().setSetting(key, next, scope);
    if (ok) await get().loadResources({ refresh: true });
    return ok;
  },

  reloadResources: async () => {
    const api = bridge();
    if (!api?.sessions) return;
    const target = resourcesTarget(get());
    const before = get().resources.resources;
    // A live session host reloads its whole runtime; the control host has no
    // runtime to reload, so its fresh loader *is* the reload (plan step 13).
    if (target !== CONTROL_TAB_ID) {
      try {
        await api.sessions.request({ tabId: target, method: "session.reload" });
      } catch {
        // A failed runtime reload still re-lists: the list is the source of truth.
      }
      // Extensions may have appeared or disappeared; the next `/` or argument
      // completion must rebuild `commands.list` instead of serving a stale one.
      get().invalidateCommands(target);
    }
    await get().loadResources({ refresh: true });
    const change = diffResources(before, get().resources.resources);
    set({ resourcesChange: isResourceChangeEmpty(change) ? null : change });
  },

  // ---- Skills, themes and keybindings (plan step 15) ----

  loadThemes: () =>
    singleFlight("themes", async () => {
      const api = bridge();
      if (!api?.sessions) return;
      const current = get();
      if (current.themesLoaded && !current.themesError) return;
      // `loadShortcuts` already waits for the tab table for exactly this reason;
      // a theme read that races it asks the control host instead of the restored
      // session (2026-11-07 plan). A failed table read still applies a theme.
      // An empty table may still be *arriving*; a table that already has rows
      // (a push landed first) is authoritative and must not be re-read.
      if (!get().tabsLoaded && get().tabs.length === 0) {
        await get()
          .loadTabs()
          .catch(() => undefined);
      }
      set({ themesBusy: true, themesError: null });
      try {
        const target = resourcesTarget(get());
        const cwd = resourcesCwd(get(), target);
        const raw = await api.sessions.request({
          tabId: target,
          method: "themes.list",
          params: { cwd },
        });
        const themes = sanitizeThemesSnapshot(raw);
        set({ themes, themesLoaded: true, themesBusy: false, themesError: null });
        // Follow-system wins over the stored theme: switch the built-in theme to
        // match the OS, then let the normal path cache and paint it.
        if (get().prefs.followSystemTheme) {
          const desired = systemThemeName();
          if (themes.active !== desired) {
            const ok = await get().setActiveTheme(desired, { keepFollowSystem: true });
            if (!ok) get().applyChromeTheme();
            return;
          }
        }
        // Keep the first-paint cache in step with the theme Pi actually loaded.
        // Only write when it differs: this runs on every launch and on retry.
        const active = activeThemeSwatches(themes);
        if (active && get().prefs.theme !== active.variant) {
          get().setPrefs({ theme: active.variant });
        }
        get().applyChromeTheme();
      } catch (error) {
        set({ themesBusy: false, themesLoaded: true, themesError: errorMessage(error) });
      }
    }),

  setActiveTheme: async (name, options) => {
    const scope = settingsTargetForProject(get(), get().project?.path ?? null);
    const ok = await get().setSetting("theme", name, scope as SettingsScope);
    if (ok) {
      const themes = {
        ...get().themes,
        active: name,
        themes: get().themes.themes.map((entry) => ({ ...entry, active: entry.name === name })),
      };
      set({ themes });
      const active = themes.themes.find((entry) => entry.name === name);
      const variant = active?.variant ?? (name === "light" ? "light" : null);
      if (variant && get().prefs.theme !== variant) get().setPrefs({ theme: variant });
      // Choosing a theme is an explicit choice; follow-system yields. The
      // follow-system reconciler passes `keepFollowSystem` so it does not turn
      // itself off.
      if (!options?.keepFollowSystem && get().prefs.followSystemTheme) {
        get().setPrefs({ followSystemTheme: false });
      }
      get().applyChromeTheme();
    }
    return ok;
  },

  setThemeColor: (themeName, key, value) => {
    if (!THEME_COLOR_KEYS.includes(key)) return;
    const color = normalizeThemeColor(value);
    if (!color) return;
    const current = get().prefs.themeColors[themeName] ?? {};
    const themeColors = {
      ...get().prefs.themeColors,
      [themeName]: { ...current, [key]: color },
    };
    get().setPrefs({ themeColors });
    get().applyChromeTheme();
  },

  resetThemeColors: (themeName) => {
    const themeColors = { ...get().prefs.themeColors };
    delete themeColors[themeName];
    get().setPrefs({ themeColors });
    get().applyChromeTheme();
  },

  setFollowSystemTheme: (enabled) => {
    get().setPrefs({ followSystemTheme: enabled });
    if (enabled) void get().applySystemTheme();
  },

  applySystemTheme: async () => {
    if (!get().prefs.followSystemTheme) return;
    const desired = systemThemeName();
    if (get().themes.active === desired) {
      get().applyChromeTheme();
      return;
    }
    await get().setActiveTheme(desired, { keepFollowSystem: true });
  },

  importTheme: async (filename, content) => {
    const api = bridge();
    if (!api?.sessions) {
      set({ themesError: "The preload bridge is unavailable." });
      return false;
    }
    set({ themesBusy: true, themesError: null });
    try {
      const result = (await api.sessions.request({
        tabId: CONTROL_TAB_ID,
        method: "themes.import",
        params: { filename, content },
      })) as { name: string };
      set({ themesBusy: false, themesLoaded: false });
      await get().loadThemes();
      return await get().setActiveTheme(result.name);
    } catch (error) {
      set({ themesBusy: false, themesError: errorMessage(error) });
      return false;
    }
  },

  loadKeybindings: async (options) => {
    const api = bridge();
    if (!api?.sessions) return;
    const current = get();
    if (options?.refresh !== true && current.keybindingsLoaded) return;
    set({ keybindingsBusy: true, keybindingsError: null });
    try {
      const raw = await api.sessions.request({
        tabId: CONTROL_TAB_ID,
        method: "keybindings.get",
      });
      set({
        keybindings: sanitizeKeybindingsSnapshot(raw),
        keybindingsLoaded: true,
        keybindingsBusy: false,
        keybindingsError: null,
      });
    } catch (error) {
      set({
        keybindingsBusy: false,
        keybindingsLoaded: true,
        keybindingsError: errorMessage(error),
      });
    }
  },

  saveKeybindings: async (bindings) => {
    const api = bridge();
    if (!api?.sessions) {
      set({ keybindingsError: "The preload bridge is unavailable." });
      return false;
    }
    set({ keybindingsBusy: true, keybindingsError: null });
    try {
      const raw = await api.sessions.request({
        tabId: CONTROL_TAB_ID,
        method: "keybindings.set",
        params: { bindings },
      });
      set({
        keybindings: sanitizeKeybindingsSnapshot(raw),
        keybindingsBusy: false,
        keybindingsError: null,
      });
      return true;
    } catch (error) {
      set({ keybindingsBusy: false, keybindingsError: errorMessage(error) });
      return false;
    }
  },

  resetKeybindings: async () => {
    const api = bridge();
    if (!api?.sessions) return;
    set({ keybindingsBusy: true, keybindingsError: null });
    try {
      const raw = await api.sessions.request({
        tabId: CONTROL_TAB_ID,
        method: "keybindings.reset",
      });
      set({
        keybindings: sanitizeKeybindingsSnapshot(raw),
        keybindingsBusy: false,
        keybindingsError: null,
      });
    } catch (error) {
      set({ keybindingsBusy: false, keybindingsError: errorMessage(error) });
    }
  },

  loadShortcuts: async (options) => {
    const api = bridge();
    if (!api?.sessions) return;
    // Explicit target: a pane loads its own tab. Only app-wide callers (startup,
    // help, skills) fall back to the focused tab.
    const target = options?.tabId ?? resourcesTarget(get());
    // A stale pane can still ask for a closed tab. `shortcuts.list` is passive
    // (plan step 29), so there is nothing to converge: drop the request instead
    // of letting a late response resurrect a list for a tab that is gone.
    if (!get().tabs.some((tab) => tab.id === target)) {
      dropTabShortcuts(target);
      return;
    }
    const perTab = get().shortcutStates[target];
    // A control host has no extension runner, so `shortcuts.list` would fail
    // with `not_implemented`; leave the (empty) list alone rather than flapping
    // into an error state on every activation without a session.
    if (target === CONTROL_TAB_ID && !options?.refresh) {
      set(
        writeShortcutState(get(), target, {
          shortcuts: perTab?.shortcuts ?? EMPTY_SHORTCUTS,
          loaded: true,
          busy: false,
          error: null,
        }),
      );
      return;
    }
    // The list belongs to a tab: reuse *that* tab's snapshot and only refetch on
    // a refresh. A failed attempt is never latched: when the last attempt for
    // this tab errored, the next call retries instead of returning the empty
    // list forever (2026-10-20 startup-tab-cycle plan).
    if (
      options?.refresh !== true &&
      perTab !== undefined &&
      perTab.loaded &&
      !perTab.error &&
      // An empty successful response is not a reason to stop asking: a session
      // that resumed before its extension runner bound can answer `{shortcuts: []}`
      // once, and the composer's Tab fallback needs the retry (2026-10-24 plan).
      perTab.shortcuts.shortcuts.length > 0
    ) {
      return;
    }
    if (perTab?.busy) return;
    const token = beginShortcutRead(target);
    set(
      writeShortcutState(get(), target, {
        shortcuts: perTab?.shortcuts ?? EMPTY_SHORTCUTS,
        loaded: perTab?.loaded ?? false,
        busy: true,
        error: null,
      }),
    );
    try {
      const raw = await api.sessions.request({ tabId: target, method: "shortcuts.list" });
      // A newer load (or a closed/rebound tab) wins: never write an old list.
      if (
        isTabClosedCancellation(raw) ||
        !shortcutReadIsCurrent(target, token) ||
        !tabLifetimeIsLive(target)
      )
        return;
      set(
        writeShortcutState(get(), target, {
          shortcuts: sanitizeShortcutsSnapshot(raw),
          loaded: true,
          busy: false,
          error: null,
        }),
      );
    } catch (error) {
      if (!shortcutReadIsCurrent(target, token) || !tabLifetimeIsLive(target)) return;
      if (isSessionAsleepError(error)) {
        // This was a passive status-change retry against a recycled host. Leave
        // the list unlatched so activation/ensure retries it once the host is
        // awake; do not show an error or wipe a list the previous session had.
        // Read the *current* snapshot: an earlier successful load may have
        // completed while this one was pending.
        const current = get().shortcutStates[target];
        set(
          writeShortcutState(get(), target, {
            shortcuts: current?.shortcuts ?? perTab?.shortcuts ?? EMPTY_SHORTCUTS,
            loaded: false,
            busy: false,
            error: null,
          }),
        );
        return;
      }
      set(
        writeShortcutState(get(), target, {
          shortcuts: EMPTY_SHORTCUTS,
          loaded: true,
          busy: false,
          error: errorMessage(error),
        }),
      );
    }
  },

  invokeShortcut: async (key, tabId) => {
    const api = bridge();
    if (!api?.sessions) return false;
    // The pane's own composer passes its tab; the global dispatcher uses the
    // focused tab. A background pane's Tab must never run on the focused host.
    const target = tabId ?? resourcesTarget(get());
    if (target === CONTROL_TAB_ID) return false;
    try {
      await api.sessions.request({ tabId: target, method: "shortcuts.invoke", params: { key } });
      return true;
    } catch {
      return false;
    }
  },

  setShortcutsHelpOpen: (open) => set({ shortcutsHelpOpen: open }),

  runSkill: (name) => {
    const state = get();
    const active = state.tabs.find((tab) => tab.id === state.activeTabId);
    if (!active || active.kind !== "session") {
      set({ view: "skills", hint: `Open a session first, then run /skill:${name}.` });
      return;
    }
    // Insert, don't send: the skill may take arguments the user must supply.
    state.setDraft(active.id, `/skill:${name} `);
    set({ view: "session", hint: null });
  },

  applyChromeTheme: () => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    // Clear every variable first: a custom theme may have set keys the next
    // theme omits, and leaving them behind means the colours are a blend of two
    // themes (2026-10-30 theme pass).
    for (const key of THEME_CHROME_VARIABLES) root.style.removeProperty(key);
    const followName = get().prefs.followSystemTheme ? systemThemeName() : null;
    const active = followName
      ? (get().themes.themes.find((theme) => theme.name === followName) ?? {
          name: followName,
          scope: "builtin" as const,
          active: true,
          variant: followName,
          swatches: { ...BUILTIN_THEME_SWATCHES[followName] },
        })
      : activeThemeSwatches(get().themes);
    if (!active) {
      root.removeAttribute("data-theme");
      return;
    }
    const variables: Record<string, string> = themeCssVariables(
      active,
      get().prefs.themeColors[active.name],
    );
    root.setAttribute("data-theme", active.variant);
    for (const key of THEME_CHROME_VARIABLES) {
      const value = variables[key];
      if (value) root.style.setProperty(key, value);
    }
  },

  // ---- Packages (plan step 14) ----

  installRecommendedPackage: (entry) => {
    get().requestPackageInstall(entry.source, "user");
  },

  // ---- Integrations (plan step 19) ----

  installOfficeBridge: () => {
    get().requestPackageInstall(officeBridgePackageSource(), "user", null, {
      integration: "office",
    });
  },

  loadIntegrations: async () => {
    const api = bridge();
    if (!api?.integrations) return;
    if (get().integrationsLoaded) return;
    try {
      const state = await api.integrations.get();
      set({ integrations: sanitizeIntegrationsState(state), integrationsLoaded: true });
    } catch {
      // An unreadable record must never block the card: Pi's settings still say
      // whether the bridge is installed, so the app keeps its defaults.
      set({ integrationsLoaded: true });
    }
  },

  recordOfficeIntegration: async (patch) => {
    const api = bridge();
    if (!api?.integrations) return;
    try {
      const state = await api.integrations.recordOffice(patch);
      set({ integrations: sanitizeIntegrationsState(state), integrationsLoaded: true });
    } catch (error) {
      set({ packagesError: errorMessage(error) });
    }
  },

  openOfficeSession: async () => {
    const state = get();
    const owner = officeBridgeOwnerTab(state.officeDocuments, state.tabs);
    const existingOffice = state.tabs.find((tab) => tab.kind === "office") ?? null;
    const target = owner ?? existingOffice;
    if (target) {
      await get().activateTab(target.id);
      set({ view: "session" });
      await get().connectOfficeBridge(target.id);
      return;
    }
    await get().createSessionTab("office");
    set({ view: "session" });
    const tabId = get().activeTabId;
    if (tabId) await get().connectOfficeBridge(tabId);
  },

  connectOfficeBridge: async (tabId, options) => {
    const api = bridge();
    if (!api?.office) return false;
    if (get().officeBridgeBusy) return false;
    set({ officeBridgeBusy: true });
    try {
      const result = await api.office.connectBridge(tabId, options);
      const message = officeControlMessage(result, "connect");
      set({ hint: message });
      if (result.ok) toast.success(message);
      else toast.error(message);
      await get().refreshOfficeDocuments();
      return result.ok;
    } catch (error) {
      const message = errorMessage(error);
      set({ hint: message });
      toast.error(message);
      return false;
    } finally {
      set({ officeBridgeBusy: false });
    }
  },

  closeOfficeBridge: async (tabId) => {
    const api = bridge();
    if (!api?.office) return false;
    if (get().officeBridgeBusy) return false;
    set({ officeBridgeBusy: true });
    try {
      const result = await api.office.closeBridge(tabId);
      const message = officeControlMessage(result, "close");
      set({ hint: message });
      if (result.ok) toast.success(message);
      else toast.error(message);
      await get().refreshOfficeDocuments();
      return result.ok;
    } catch (error) {
      const message = errorMessage(error);
      set({ hint: message });
      toast.error(message);
      return false;
    } finally {
      set({ officeBridgeBusy: false });
    }
  },

  restartOfficeBridge: async (tabId, options) => {
    const api = bridge();
    if (!api?.office) return false;
    if (get().officeBridgeBusy) return false;
    set({ officeBridgeBusy: true });
    try {
      const result = await api.office.restartBridge(tabId, options);
      const message = officeControlMessage(result, "restart");
      set({ hint: message });
      if (result.ok) toast.success(message);
      else toast.error(message);
      await get().refreshOfficeDocuments();
      return result.ok;
    } catch (error) {
      const message = errorMessage(error);
      set({ hint: message });
      toast.error(message);
      return false;
    } finally {
      set({ officeBridgeBusy: false });
    }
  },

  promoteToOfficeHost: async (tabId) => {
    const api = bridge();
    if (!api?.sessions) return false;
    // Promotion restarts two hosts and re-binds a port, so a second click while
    // one is in flight would demote and re-spawn the same tabs twice.
    if (get().promotingOfficeHost) return false;
    set({ promotingOfficeHost: true });
    try {
      const envelope = await api.sessions.promoteOfficeHost(tabId);
      get().applyTabs(envelope, { adoptSelection: true });
      // The IPC returns when the host is spawned, not when `/health` answers: the
      // bridge still has to load and bind 38617. Saying the bridge *is* ready was
      // the promise behind "the Documents menu disappeared" (2026-10-30
      // rail-headers plan), so the copy states the delay and the panel — not the
      // toast — is the live truth.
      const message =
        "This session is now the Office host. The bridge re-binds port 38617 in a few seconds.";
      set({ hint: message });
      toast.success(message);
      // The pane registry is served by the new host, so the old pane list is
      // stale until the next probe. Ask for one now rather than waiting 5 s.
      void get().refreshOfficeDocuments();
      return true;
    } catch (error) {
      const message = errorMessage(error);
      // The takeover really terminates the port's owner, so a failure has to be
      // loud: the hint is transient, the toast is what a user notices.
      set({ hint: message });
      toast.error(message);
      // A failed takeover rolls back to the previous host, so re-probe to show
      // whatever bridge is actually answering now.
      void get().refreshOfficeDocuments();
      return false;
    } finally {
      set({ promotingOfficeHost: false });
    }
  },

  // ---- Live Office pane registry (plan step 20) ----

  loadDiagnostics: async () => {
    const api = bridge();
    if (!api?.diagnostics) return;
    try {
      set({ diagnostics: await api.diagnostics.get(), diagnosticsError: null });
    } catch (error) {
      set({ diagnosticsError: errorMessage(error) });
    }
  },

  // ---- Updates (plan step 26) ----

  loadUpdateState: async () => {
    const api = bridge();
    if (!api?.updates) return;
    try {
      get().applyUpdateState(await api.updates.get());
    } catch {
      // An updater that cannot be reached is not a user-visible failure: the
      // bell simply stays quiet and Settings explains the state.
    }
  },

  applyUpdateState: (state) => {
    set({ update: sanitizeUpdateState(state) });
    // Progress pushes arrive often; the persisted toast marker makes the repeat a
    // no-op, while a phase/version change is announced exactly once.
    get().announceNotificationOffers();
  },

  checkForUpdates: async () => {
    const api = bridge();
    if (!api?.updates) return;
    try {
      const next = sanitizeUpdateState(await api.updates.check());
      get().applyUpdateState(next);
      // A finished check is feedback even when there is nothing to install. The
      // bell carries available/downloaded; everything else is a short
      // dismissible status-bar hint.
      if (next.phase === "up-to-date") {
        set({ hint: "Pi Desktop is up to date." });
      } else if (
        next.phase === "unsupported" ||
        next.phase === "no-feed" ||
        next.phase === "error"
      ) {
        set({ hint: describeUpdate(next) });
      } else {
        set({ hint: null });
      }
    } catch (error) {
      get().noteFailure(error);
    }
  },

  downloadUpdate: async () => {
    const api = bridge();
    if (!api?.updates) return;
    try {
      get().applyUpdateState(await api.updates.download());
    } catch (error) {
      get().noteFailure(error);
    }
  },

  installUpdate: async () => {
    const api = bridge();
    if (!api?.updates) return;
    try {
      // A successful install quits the app; a false answer means nothing was
      // ready, so the state did not move and nothing needs saying.
      await api.updates.install();
    } catch (error) {
      get().noteFailure(error);
    }
  },

  clearUpdateProblem: async () => {
    const api = bridge();
    if (!api?.updates) return;
    try {
      get().applyUpdateState(await api.updates.clearProblem());
      set({ hint: null });
    } catch (error) {
      get().noteFailure(error);
    }
  },

  setUpdatePrefs: (patch) => get().setPrefs({ updates: { ...get().prefs.updates, ...patch } }),

  /**
   * Toasts each derived offer once per profile and writes the notified marker.
   * Offers are state, so this never adds a row; `currentOffers` supplies them.
   */
  announceNotificationOffers: () => {
    const state = get();
    if (!state.prefsLoaded) return;
    const offers = currentOffers(state);
    if (offers.length === 0) return;
    let updates = state.prefs.updates;
    let packages = state.prefs.packages;
    for (const offer of offers) {
      if (offer.action?.kind === "open-updates") {
        const version = state.update?.version;
        if (!version || updates.notifiedVersion === version) continue;
        updates = { ...updates, notifiedVersion: version };
        notifyToast(offer, { onOpen: () => get().openUpdatesView() });
        continue;
      }
      if (offer.action?.kind === "open-extensions") {
        const signature = packageUpdateSignature(state.packageUpdates);
        if (signature.length === 0 || packages.notifiedSignature === signature) continue;
        packages = { ...packages, notifiedSignature: signature };
        notifyToast(offer, { onOpen: () => get().setView("extensions") });
      }
    }
    if (updates === state.prefs.updates && packages === state.prefs.packages) return;
    // One write for both markers: a partial write cannot announce a toast whose
    // marker never landed.
    get().setPrefs({ updates, packages });
  },

  restoreUpdateNotification: () => {
    const { update } = get();
    if (!update?.version) return;
    get().setUpdatePrefs({ notifiedVersion: null, dismissedVersion: null });
    get().announceNotificationOffers();
  },

  restorePackageUpdateOffer: () => {
    if (get().packageUpdates.length === 0) return;
    get().setPackageCheckPrefs({ notifiedSignature: null, dismissedSignature: null });
    get().announceNotificationOffers();
  },

  // ---- Onboarding (plan step 26) ----

  startOnboarding: () => {
    const { prefs, providers, projects } = get();
    set({
      onboardingStep: firstOnboardingStep({
        providersConfigured: providers.some((provider) => provider.configured),
        hasProjects: projects.length > 0,
        completedAt: prefs.onboardingCompletedAt,
      }),
    });
  },

  setOnboardingStep: (step) => set({ onboardingStep: step }),

  nextOnboarding: () => {
    const step = get().onboardingStep;
    if (!step) return;
    const next = nextOnboardingStep(step);
    // The last step has no next; finishing is the explicit button's job.
    if (next) set({ onboardingStep: next });
  },

  previousOnboarding: () => {
    const step = get().onboardingStep;
    if (!step) return;
    const previous = previousOnboardingStep(step);
    // The first step has no previous; stay put rather than closing.
    if (previous) set({ onboardingStep: previous });
  },

  dismissOnboarding: () => set({ onboardingStep: null }),

  completeOnboarding: async () => {
    const completedAt = Date.now();
    set({
      onboardingStep: null,
      prefs: { ...get().prefs, onboardingCompletedAt: completedAt },
    });
    const api = bridge();
    if (!api?.prefs) return;
    try {
      set({ prefs: await api.prefs.set({ onboardingCompletedAt: completedAt }) });
    } catch (error) {
      get().noteFailure(error);
    }
  },

  chooseProfileMode: async (mode) => {
    const previous = get().prefs.profileMode;
    set({ prefs: { ...get().prefs, profileMode: mode } });
    const api = bridge();
    if (api?.prefs) {
      try {
        set({ prefs: await api.prefs.set({ profileMode: mode }) });
      } catch (error) {
        // Put the old value back so the UI never lies about what is stored.
        set({ prefs: { ...get().prefs, profileMode: previous } });
        get().noteFailure(error);
      }
    }
    // The running app resolved its profile at launch; a difference needs a restart.
    return mode !== get().info?.profileMode;
  },

  relaunchApp: async () => {
    await bridge()?.relaunch();
  },

  loadBlob: async (tabId, ref) => {
    const path = ref.$blob;
    if (get().blobs[path]) return;
    set((state) => ({ blobs: { ...state.blobs, [path]: { status: "loading", tabId } } }));
    const api = bridge();
    if (!api?.sessions) {
      set((state) => ({
        blobs: boundBlobs({
          ...state.blobs,
          [path]: { status: "error", error: "Sessions are unavailable.", tabId },
        }),
      }));
      return;
    }
    try {
      // Chunked, so even a result larger than one frame can be read back.
      const contents = await readBlobText(api, tabId, ref);
      // A closed tab's loading entry was already pruned; do not resurrect it.
      if (closedTabIds.has(tabId) || !get().tabs.some((tab) => tab.id === tabId)) return;
      set((state) => ({
        blobs: boundBlobs({
          ...state.blobs,
          [path]: { status: "ready", contents, tabId, bytes: contents.length },
        }),
      }));
    } catch (error) {
      if (closedTabIds.has(tabId) || !get().tabs.some((tab) => tab.id === tabId)) return;
      set((state) => ({
        blobs: boundBlobs({
          ...state.blobs,
          [path]: { status: "error", error: errorMessage(error), tabId },
        }),
      }));
    }
  },

  loadOfficeDocuments: async () => {
    const api = bridge();
    if (!api?.office) return;
    if (get().officeDocumentsLoaded) return;
    try {
      const view = await api.office.documents();
      set({ officeDocuments: view, officeDocumentsLoaded: true });
      // A bridge that already has panes attached opens the rail on Documents.
      if (view.panes.length > 0) get().openRailMenu("documents");
    } catch {
      // The panel is an enhancement: an unreadable registry must never block
      // the session, so the store keeps its empty view.
      set({ officeDocumentsLoaded: true });
    }
  },

  applyOfficeDocuments: (view) => {
    set({ officeDocuments: view, officeDocumentsLoaded: true });
    // A bridge that already has panes attached opens the rail on Documents.
    if (view.panes.length > 0) get().openRailMenu("documents");
  },

  refreshOfficeDocuments: async () => {
    const api = bridge();
    if (!api?.office) return;
    try {
      const view = await api.office.refreshDocuments();
      get().applyOfficeDocuments(view);
    } catch {
      // Same as above: a failed probe leaves the last known registry in place.
    }
  },

  // ---- Docked panel rail ----

  toggleRail: () => get().setRailOpen(!get().prefs.rail.open),

  setRailOpen: (open) => {
    if (get().prefs.rail.open === open) return;
    get().setPrefs({ rail: { ...get().prefs.rail, open } });
  },

  openRailMenu: (id) => {
    const rail = get().prefs.rail;
    if (rail.open && rail.activeMenu === id) return;
    get().setPrefs({ rail: { ...rail, open: true, activeMenu: id } });
  },

  toggleRailMenu: (id) => {
    const rail = get().prefs.rail;
    // The active entry collapses the body (the strip stays); any other entry
    // switches to it and expands.
    if (rail.open && rail.activeMenu === id) {
      get().setPrefs({ rail: { ...rail, open: false } });
      return;
    }
    get().setPrefs({ rail: { ...rail, open: true, activeMenu: id } });
  },

  setRailMenuOrder: (order) => {
    const rail = get().prefs.rail;
    const next = sanitizeRailMenuOrder(order);
    if (next.length === rail.order.length && next.every((id, i) => id === rail.order[i])) return;
    get().setPrefs({ rail: { ...rail, order: next } });
  },

  setRailWidth: (width) => {
    const rail = get().prefs.rail;
    const clamped = clampRailWidth(width);
    if (clamped === rail.width) return;
    get().setPrefs({ rail: { ...rail, width: clamped } });
  },

  setRailSplit: (split) => {
    const rail = get().prefs.rail;
    const clamped = clampRailSplit(split);
    if (clamped.top === rail.split.top && clamped.middle === rail.split.middle) return;
    get().setPrefs({ rail: { ...rail, split: clamped } });
  },

  setSourceControlCollapsed: (group, collapsed) => {
    const rail = get().prefs.rail;
    if (rail.collapsed[group] === collapsed) return;
    get().setPrefs({ rail: { ...rail, collapsed: { ...rail.collapsed, [group]: collapsed } } });
  },

  // ---- Source control (git-checkpoint plan step 9) ----

  loadGit: async (projectPath) => {
    const api = bridge()?.git;
    if (!api) return;
    try {
      get().applyGitSnapshot(await api.snapshot(projectPath));
    } catch (error) {
      // The rail is an enhancement: an unreadable registry must never block the
      // session, so the failure is classified and shown, not thrown.
      get().noteFailure(error);
    }
  },

  applyGitSnapshot: (snapshot) => {
    const parsed = sanitizeGitSnapshot(snapshot);
    if (parsed.projectPath.length === 0) return;
    const next: Record<string, GitSnapshot> = { ...get().git, [parsed.projectPath]: parsed };
    // Bound the map: a long app session visits many folders, and only the recent
    // few are ever on screen.
    for (const stale of Object.keys(next).slice(
      0,
      Math.max(0, Object.keys(next).length - MAX_GIT_SNAPSHOTS),
    )) {
      delete next[stale];
    }
    set({
      git: next,
      gitErrors: parsed.error
        ? withGitError(get().gitErrors, parsed.projectPath, gitErrorMessage(parsed.error))
        : get().gitErrors,
    });
  },

  refreshGit: async (projectPath) => {
    const api = bridge()?.git;
    if (!api) return;
    try {
      get().applyGitSnapshot(await api.refresh(projectPath));
    } catch (error) {
      get().noteFailure(error);
    }
  },

  watchGit: async (projectPath) => {
    const api = bridge()?.git;
    if (!api) return;
    const previous = get().gitWatched;
    if (previous === projectPath) return;
    // Record the new target first: a failure while stopping the old one must not
    // leave the store believing it is still watching the previous folder.
    set({ gitWatched: projectPath });
    try {
      if (previous) await api.watch(previous, false);
      if (projectPath) await api.watch(projectPath, true);
    } catch (error) {
      get().noteFailure(error);
    }
  },

  runGitAction: async (projectPath, action) => {
    const network = isNetworkGitAction(action.kind);
    // One network action per folder: a second click joins the one in flight
    // instead of queueing a second push behind it.
    if (network) {
      const running = gitActionInFlight.get(projectPath);
      if (running) return running;
    }

    const writeSync = (phase: GitSyncPhase, message: string): void => {
      set({
        gitSync: withGitSync(get().gitSync, projectPath, {
          action,
          phase,
          message,
          at: Date.now(),
        }),
      });
    };

    // The terminal outcome in one place: the folder's error line, the sync
    // status for network verbs, and the toast that survives a scrolled panel.
    const finish = (result: GitActionResult): void => {
      if (result.ok) {
        const message = result.message ?? `${syncVerbLabel(action.kind)} finished.`;
        set({ gitErrors: withGitError(get().gitErrors, projectPath, null) });
        if (network) {
          writeSync("ok", message);
          toast.success(message);
        }
        return;
      }
      const message = result.error
        ? gitErrorMessage(result.error)
        : `${syncVerbLabel(action.kind)} failed.`;
      set({ gitErrors: withGitError(get().gitErrors, projectPath, message) });
      if (network) {
        writeSync("error", message);
        toast.error(`${syncVerbLabel(action.kind)} failed: ${message}`);
      }
    };

    const api = bridge()?.git;
    if (!api) {
      const result: GitActionResult = {
        ok: false,
        error: {
          code: "not_a_repo",
          message: "The preload bridge is unavailable in this window.",
          recoverable: false,
        },
      };
      finish(result);
      return result;
    }

    // Clear the previous failure and announce the new attempt before the call:
    // a stale red line (or a dead button) while a fresh action runs is the same
    // lie as no line at all.
    set({ gitErrors: withGitError(get().gitErrors, projectPath, null) });
    if (network) writeSync("running", "");

    const work = (async (): Promise<GitActionResult> => {
      try {
        const result = await api.action(projectPath, action);
        finish(result);
        if (result.ok) {
          // main pushes a refreshed snapshot for a *watched* folder; an explicit
          // read keeps an unwatched one (a background project) honest too. The
          // History page keys on the repo state, so it reloads itself when this
          // snapshot moves HEAD, the upstream or the divergence.
          await get().refreshGit(projectPath);
        }
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        get().noteFailure(error);
        const result: GitActionResult = {
          ok: false,
          error: { code: "unknown", message, recoverable: true },
        };
        finish(result);
        return result;
      } finally {
        if (network) gitActionInFlight.delete(projectPath);
      }
    })();

    if (network) gitActionInFlight.set(projectPath, work);
    return work;
  },

  openGitDiff: async (projectPath, request) => {
    const api = bridge()?.git;
    if (!api) return;
    set({ gitDiffLoading: true, gitErrors: withGitError(get().gitErrors, projectPath, null) });
    try {
      const diff = await api.diff(projectPath, request);
      set({ gitDiff: { projectPath, request, diff }, gitDiffLoading: false });
    } catch (error) {
      // Clearing the diff also closes the dialog: leaving the previous file's
      // diff up would show content the click did not ask for. The failure is
      // visible in the rail's error line instead.
      set({ gitDiff: null, gitDiffLoading: false });
      get().noteFailure(error);
    }
  },

  closeGitDiff: () => set({ gitDiff: null, gitDiffLoading: false }),

  loadGitLog: async (projectPath, options = {}) => {
    const api = bridge()?.git;
    if (!api) return;
    const page = get().gitLog[projectPath] ?? EMPTY_GIT_LOG_PAGE;
    const more = options.more === true && page.entries.length > 0;
    // The key is written when the request *starts*: the History effect compares
    // it to the live repo state, and writing it only on success would let a
    // re-render start a second read for the same state.
    const key = options.key !== undefined ? options.key : page.key;
    const seq = page.seq + 1;
    set({
      gitLog: {
        ...get().gitLog,
        [projectPath]: { ...page, loading: true, key, seq, error: null },
      },
    });

    const read = (request: Parameters<typeof api.log>[1]) => api.log(projectPath, request);

    try {
      let result = await read(
        more
          ? {
              limit: GIT_LOG_PAGE_SIZE,
              skip: page.entries.length,
              ...(page.revision === null ? {} : { revision: page.revision }),
              ...(page.anchor === null ? {} : { anchor: page.anchor }),
            }
          : { limit: GIT_LOG_PAGE_SIZE },
      );

      // A ref moved while the client held the older pages. Re-read page one
      // once rather than stitching a page from two histories; a second change
      // is surfaced as a retry instead of looping.
      let restarted = false;
      let appended = more;
      if (result.kind === "changed") {
        restarted = more && page.entries.length > GIT_LOG_PAGE_SIZE;
        appended = false;
        result = await read({ limit: GIT_LOG_PAGE_SIZE });
        if (result.kind === "changed") {
          const current = get().gitLog[projectPath];
          if (!current || current.seq !== seq) return;
          set({
            gitLog: {
              ...get().gitLog,
              [projectPath]: {
                ...page,
                loading: false,
                key,
                seq,
                stale: page.entries.length > 0,
                restarted,
                error: "History kept changing while it was read. Refresh to continue.",
              },
            },
          });
          return;
        }
      }

      const current = get().gitLog[projectPath];
      if (!current || current.seq !== seq) return;

      if (result.kind === "error") {
        set({
          gitLog: {
            ...get().gitLog,
            [projectPath]: {
              ...page,
              loading: false,
              key,
              seq,
              stale: page.entries.length > 0,
              error: result.message,
            },
          },
        });
        return;
      }
      if (result.kind !== "page") return;

      const entries = appended ? [...page.entries, ...result.entries] : result.entries;
      const lostOlderPages =
        !appended && options.auto === true && page.entries.length > GIT_LOG_PAGE_SIZE;
      const restartedNotice = appended
        ? false
        : options.auto === true
          ? restarted || lostOlderPages || page.restarted
          : false;
      set({
        gitLog: {
          ...get().gitLog,
          [projectPath]: {
            entries,
            loading: false,
            hasMore: result.hasMore,
            key,
            seq,
            revision: result.revision,
            anchor: entries.at(-1)?.sha ?? null,
            tracking: result.tracking,
            stale: false,
            restarted: restartedNotice,
            error: null,
          },
        },
      });
    } catch (error) {
      const current = get().gitLog[projectPath];
      if (current?.seq === seq) {
        set({
          gitLog: {
            ...get().gitLog,
            [projectPath]: {
              ...page,
              loading: false,
              key,
              seq,
              stale: page.entries.length > 0,
              error: error instanceof Error ? error.message : String(error),
            },
          },
        });
      }
      get().noteFailure(error);
    }
  },

  clearGitError: (projectPath) => {
    set({ gitErrors: withGitError(get().gitErrors, projectPath, null) });
  },

  clearGitSync: (projectPath) => {
    const next = { ...get().gitSync };
    delete next[projectPath];
    set({ gitSync: next });
  },

  loadGitBranches: async (projectPath) => {
    const api = bridge()?.git;
    if (!api) return;
    try {
      const branches = await api.branches(projectPath);
      set({ gitBranches: { ...get().gitBranches, [projectPath]: branches } });
    } catch (error) {
      get().noteFailure(error);
    }
  },

  loadHeadCommitMessage: async (projectPath) => {
    const api = bridge()?.git;
    if (!api) return null;
    try {
      return await api.headMessage(projectPath);
    } catch (error) {
      get().noteFailure(error);
      return null;
    }
  },

  loadCommitContext: async (projectPath) => {
    const api = bridge()?.git;
    if (!api) return null;
    try {
      return await api.commitContext(projectPath);
    } catch (error) {
      get().noteFailure(error);
      return null;
    }
  },

  // ---- AI commit message (2026-11-25 plan step 17) ----

  loadCommitModels: async (projectPath) => {
    // A folder's catalogue is cached: opening the picker twice must not re-ask
    // the host, and a failed read stores nothing so a retry still works.
    const cached = get().commitModels[projectPath];
    if (cached) return cached;
    const api = bridge()?.sessions;
    if (!api) return null;
    try {
      const result = await api.request({
        tabId: CONTROL_TAB_ID,
        method: "text.models",
        params: { cwd: projectPath },
      });
      const catalogue = parseCommitModelCatalog(result);
      if (!catalogue) throw new Error("The host returned an unexpected model catalogue.");
      set({ commitModels: boundByRecent({ ...get().commitModels, [projectPath]: catalogue }) });
      return catalogue;
    } catch (error) {
      get().noteFailure(error);
      return null;
    }
  },

  setCommitMessageModel: (model) => {
    // One writer: `prefs.commitMessage` is the source, and main persists it.
    get().setPrefs({ commitMessage: { model } });
  },

  commitGenerationFor: (owner) => commitGenerationForOwner(get(), owner),

  generateCommitMessage: async (owner) => {
    if (commitGenerationForOwner(get(), owner)?.phase === "running") {
      return { ok: false, error: "already running" };
    }
    // The live Git snapshot is the same gate every write uses: an operation
    // that is already in progress (or an unreadable repository) must refuse a
    // generation even when the caller raced an open confirmation dialog.
    const startGit = get().git[owner.destination];
    if (gitWritesBlocked(startGit)) {
      return { ok: false, blocked: true, error: gitWriteBlockReason(startGit) };
    }
    // A retired tab cannot reserve a run: its own writes are fenced below, and
    // this avoids leaving a spinner behind in a table that no longer holds it.
    if (owner.kind === "tab" && !tabLifetimeIsLive(owner.tabId)) {
      return { ok: false, canceled: true };
    }
    const requestId = commitRequestId();
    if (!requestId) return { ok: false, error: "This build cannot start a generation." };
    const lifetime = owner.kind === "tab" ? captureTabLifetime(owner.tabId) : undefined;

    // Reserve synchronously, before the staged-context read: a second start is
    // rejected while the read is deferred, and Cancel has a live record to
    // invalidate even though the host has not seen a request yet.
    writeCommitGeneration(owner, {
      phase: "running",
      requestId,
      dispatched: false,
      error: null,
    });

    const context = await get().loadCommitContext(owner.destination);
    // Staged-only (plan decision D10): an empty index is an explanation, never an
    // implicit `git add -u`.
    if (!context || context.files === 0) {
      const settled = settleCommitGeneration(owner, requestId, lifetime, {
        ...IDLE_COMMIT_GENERATION,
      });
      return settled
        ? { ok: false, error: "Stage the changes you want to commit first." }
        : { ok: false, canceled: true };
    }
    const api = bridge()?.sessions;
    if (!api) {
      const settled = settleCommitGeneration(owner, requestId, lifetime, {
        ...IDLE_COMMIT_GENERATION,
      });
      return settled
        ? { ok: false, error: "The preload bridge is unavailable." }
        : { ok: false, canceled: true };
    }
    // Revalidate at the dispatch boundary: an operation can start while the
    // staged-context read is deferred. The reservation is still live here (so
    // the sparkle remained cancellable), and it is settled back to idle.
    const dispatchGit = get().git[owner.destination];
    if (gitWritesBlocked(dispatchGit)) {
      const settled = settleCommitGeneration(owner, requestId, lifetime, {
        ...IDLE_COMMIT_GENERATION,
      });
      return settled
        ? { ok: false, blocked: true, error: gitWriteBlockReason(dispatchGit) }
        : { ok: false, canceled: true };
    }

    const { system, prompt } = buildCommitMessagePrompt(context);
    const model = get().prefs.commitMessage.model;
    // Mark the dispatch. A cancel that landed during the context read already
    // cleared the reservation, so nothing is posted for a cancelled run.
    if (
      !settleCommitGeneration(owner, requestId, lifetime, {
        phase: "running",
        requestId,
        dispatched: true,
        error: null,
      })
    ) {
      return { ok: false, canceled: true };
    }

    try {
      const result = await api.request({
        tabId: CONTROL_TAB_ID,
        method: "text.generate",
        params: { requestId, cwd: owner.destination, model, system, prompt },
      });
      const parsed = parseGenerationResult(result);
      if (!parsed) throw new Error("The host returned an unexpected generation result.");
      const message = cleanCommitMessage(parsed.text);
      if (!message) throw new Error("The model returned no usable commit message.");
      // The finalizer is fenced like the reply: a cancelled run, a newer run or a
      // closed/reused tab keeps its own state and drops this one silently.
      if (!settleCommitGeneration(owner, requestId, lifetime, { ...IDLE_COMMIT_GENERATION })) {
        return { ok: false, canceled: true };
      }
      return { ok: true, message, model: parsed.model };
    } catch (error) {
      const message = errorMessage(error);
      if (
        !settleCommitGeneration(owner, requestId, lifetime, {
          ...IDLE_COMMIT_GENERATION,
          error: message,
        })
      ) {
        return { ok: false, canceled: true };
      }
      return { ok: false, error: message };
    }
  },

  cancelCommitMessage: async (owner) => {
    const generation = commitGenerationForOwner(get(), owner);
    if (!generation || generation.phase !== "running" || !generation.requestId) return;
    const requestId = generation.requestId;
    // Invalidate before awaiting: a deferred context read sees the reservation
    // gone and never dispatches, and a reply already on the wire fails its CAS.
    invalidateCommitGeneration(owner, requestId);
    // A run still reading staged context has no host request to abort.
    if (!generation.dispatched) return;
    const api = bridge()?.sessions;
    try {
      await api?.request({
        tabId: CONTROL_TAB_ID,
        method: "text.cancel",
        params: { requestId },
      });
    } catch (error) {
      // `text.cancel` is idempotent on the host; a refused abort must still leave
      // the button clickable.
      get().noteFailure(error);
    }
  },

  // ---- Folder checkpoints (git-checkpoint plan step 21) ----

  loadCheckpoints: async (projectPath) => {
    const api = bridge()?.checkpoints;
    if (!api) return;
    // Idempotent: the panel mounts this on expand and the strip seeds it for its
    // count badge, so a second call for a folder already read must not refetch.
    // `refreshCheckpoints` is the forced read.
    if (get().checkpoints[projectPath]) return;
    try {
      get().applyCheckpointState(await api.get(projectPath));
    } catch (error) {
      // The section is an enhancement: an unreadable store must not block the
      // session, so the failure is classified and shown, never thrown.
      get().noteFailure(error);
    }
  },

  applyCheckpointState: (state) => {
    const parsed = sanitizeCheckpointState(state);
    if (parsed.projectPath.length === 0) return;
    const next = {
      ...get().checkpoints,
      [parsed.projectPath]: parsed,
    } satisfies Record<string, CheckpointState>;
    for (const stale of Object.keys(next).slice(
      0,
      Math.max(0, Object.keys(next).length - MAX_GIT_SNAPSHOTS),
    )) {
      delete next[stale];
    }
    set({ checkpoints: next });
  },

  refreshCheckpoints: async (projectPath) => {
    const api = bridge()?.checkpoints;
    if (!api) return;
    try {
      get().applyCheckpointState(await api.refresh(projectPath));
    } catch (error) {
      get().noteFailure(error);
    }
  },

  createCheckpoint: async (projectPath, label) => {
    return get().runCheckpointAction(
      projectPath,
      label && label.trim().length > 0
        ? { kind: "create", label: label.trim() }
        : { kind: "create" },
    );
  },

  previewCheckpoint: async (projectPath, ref) => {
    const api = bridge()?.checkpoints;
    if (!api) return null;
    try {
      const result = await api.action(projectPath, {
        kind: "preview",
        ref,
      });
      if (!result.ok || !result.preview) {
        set({ checkpointsError: result.error ?? "The preview could not be read." });
        return null;
      }
      set({ checkpointsError: null });
      return result.preview;
    } catch (error) {
      get().noteFailure(error);
      return null;
    }
  },

  restoreCheckpoint: async (projectPath, ref, options = {}) => {
    const result = await get().runCheckpointAction(projectPath, {
      kind: "restore",
      ref,
      ...(options.removeAdded === true ? { removeAdded: true } : {}),
    });
    if (result.ok && result.undoRef) {
      set({
        checkpointsUndoRef: { ...get().checkpointsUndoRef, [projectPath]: result.undoRef },
      });
    }
    return result;
  },

  undoRestoreCheckpoint: async (projectPath) => {
    const ref = get().checkpointsUndoRef[projectPath];
    if (!ref) return { ok: false, error: "There is no restore to undo." };
    const result = await get().runCheckpointAction(projectPath, {
      kind: "restore",
      ref,
    });
    if (result.ok) {
      const next = { ...get().checkpointsUndoRef };
      // The undo is itself one level only: a second Undo would restore the
      // snapshot the undo just took, which is not what the label promises.
      delete next[projectPath];
      set({ checkpointsUndoRef: next });
    }
    return result;
  },

  pruneCheckpoints: async (projectPath) => {
    return get().runCheckpointAction(projectPath, { kind: "prune" });
  },

  clearCheckpointsError: () => set({ checkpointsError: null }),

  runCheckpointAction: async (projectPath, action) => {
    const api = bridge()?.checkpoints;
    if (!api) {
      return { ok: false, error: "The preload bridge is unavailable in this window." };
    }
    try {
      const result = await api.action(projectPath, action);
      // Every action can change the timeline (a snapshot adds a row, a restore
      // rewrites the tree), so one refresh after it keeps the section honest
      // even when main's push is coalesced.
      await get().refreshCheckpoints(projectPath);
      set({ checkpointsError: result.ok ? null : (result.error ?? "The action failed.") });
      return result;
    } catch (error) {
      get().noteFailure(error);
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  },

  // ---- Web tabs (plan step 21) ----

  applyWebTabState: (state) =>
    set({ webTabStates: { ...get().webTabStates, [state.tabId]: state } }),

  openWebTab: async (input) => {
    const api = bridge();
    if (!api?.web) {
      set({ hint: "The preload bridge is unavailable." });
      return false;
    }
    // Main owns same-URL dedupe, activation and reload: a local short-circuit
    // here would bypass the parked-view reload fix (round 2+).
    try {
      get().applyTabs(await api.web.open(input), { adoptSelection: true });
      set({ view: "session", hint: null });
      return true;
    } catch (error) {
      set({ hint: userFacingError(error) });
      return false;
    }
  },

  openLoopbackUrl: (url, sessionTabId, options = {}) => {
    const parsed = sanitizeWebUrl(url);
    if (!parsed) return;
    const focus = options.focus === true;
    void get().openWebTab({
      url: parsed,
      activate: focus,
      // A focused notification is a review handoff: the fixed-port server may
      // reuse the URL, so main reloads the existing view before focusing it.
      ...(focus ? { reload: true } : {}),
      ...(sessionTabId ? { sessionTabId } : {}),
    });
  },

  webCommand: (tabId, command) => {
    const request = bridge()?.web?.command(tabId, command);
    if (request) void request.catch(() => undefined);
  },

  setWebTabBounds: (tabId, bounds) => {
    const request = bridge()?.web?.setBounds(tabId, bounds);
    if (request) void request.catch(() => undefined);
  },

  answerWebNavigation: async (action) => {
    const prompt = get().webNavigationPrompt;
    const api = bridge();
    set({ webNavigationPrompt: null });
    if (!prompt || !api?.web) return;
    const sessionTabId =
      action === "new-tab" ? (get().webTabStates[prompt.tabId]?.sessionTabId ?? null) : null;
    try {
      await api.web.decideNavigation({
        tabId: prompt.tabId,
        url: prompt.url,
        action,
        ...(sessionTabId ? { sessionTabId } : {}),
      });
    } catch (error) {
      set({ hint: errorMessage(error) });
    }
  },

  dismissWebNavigation: () => set({ webNavigationPrompt: null }),
  openWebUrlDialog: () => set({ webUrlDialogOpen: true }),
  closeWebUrlDialog: () => set({ webUrlDialogOpen: false }),

  chatAboutDocument: (pane) => {
    const tabId = get().activeTabId;
    if (!tabId) {
      set({ hint: "Open a session before chatting about a document." });
      return null;
    }
    // Only the session that owns bridge port 38617 can serve the `office_*` call
    // the tag implies. Anywhere else the draft would carry a prompt that cannot
    // be answered, so point at the Documents scope row instead of writing it.
    const state = get();
    const { host, isHost } = officeDocumentScope(state.officeDocuments ?? [], state.tabs, tabId);
    if (!isHost) {
      set({
        hint: host
          ? `Only the Office host session (“${host.title}”) can use this document. Use “Move bridge here” in the Documents menu to move the bridge here.`
          : "No session is running the Office bridge. Connect a session from the Documents menu first.",
      });
      return null;
    }
    const tag = officeDocumentTag(pane);
    if (!tag) {
      set({ hint: "That document has no host app, so it cannot be targeted." });
      return null;
    }
    const draft = get().prefs.drafts[tabId] ?? "";
    if (draft.includes(tag)) return tabId;
    const next = draft.trim().length > 0 ? `${tag} ${draft}` : `${tag} `;
    get().setDraft(tabId, next);
    set({ view: "session", hint: null });
    return tabId;
  },

  loadPackages: (options) =>
    singleFlight("packages", async () => {
      const api = bridge();
      if (!api?.sessions) return;
      const cwd = packageCwd(get());
      const current = get();
      if (options?.refresh !== true && current.packagesLoaded && current.packagesCwd === cwd)
        return;
      set({ packagesBusy: true, packagesError: null });
      try {
        const raw = await api.sessions.request({
          tabId: CONTROL_TAB_ID,
          method: "packages.list",
          params: { cwd },
        });
        const snapshot = sanitizePackagesSnapshot(raw);
        set({
          packages: snapshot.packages,
          packagesLoaded: true,
          packagesBusy: false,
          packagesError: null,
          packagesCwd: cwd,
        });
      } catch (error) {
        set({ packagesBusy: false, packagesLoaded: true, packagesError: errorMessage(error) });
      }
    }),

  requestPackageInstall: (source, scope, cwd, options) => {
    if (
      scope === "project" &&
      settingsTargetForProject(get(), cwd ?? packageCwd(get())) !== "project"
    ) {
      set({
        packagesError:
          "Enable project settings in the project panel before installing a project package.",
      });
      return;
    }
    let normalized: string;
    try {
      normalized = normalizePackageSource(source);
    } catch (error) {
      set({ packagesError: errorMessage(error) });
      return;
    }
    set({
      packagesError: null,
      packageConsent: {
        kind: "install",
        source: normalized,
        name: normalized,
        scope,
        cwd: cwd ?? packageCwd(get()),
        ...(options?.integration ? { integration: options.integration } : {}),
      },
    });
  },

  requestPackageUpdate: (source, scope, cwd) => {
    let normalized: string | null = null;
    if (source !== null) {
      try {
        normalized = normalizePackageSource(source);
      } catch (error) {
        set({ packagesError: errorMessage(error) });
        return;
      }
    }
    set({
      packagesError: null,
      packageConsent: {
        kind: "update",
        source: normalized ?? "*",
        name: normalized ?? "all configured packages",
        scope,
        cwd: cwd ?? packageCwd(get()),
      },
    });
  },

  confirmPackageConsent: async () => {
    const consent = get().packageConsent;
    const api = bridge();
    if (!consent || !api?.sessions) return false;
    set({ packageConsent: null, packagesBusy: true, packagesError: null, packageProgress: null });
    // The echo is the whole point: the host refuses an install whose consent does
    // not name the exact source this dialog displayed (plan step 14).
    const echoed = { source: consent.source, systemAccess: true };
    const params =
      consent.kind === "update"
        ? {
            ...(consent.source === "*" ? {} : { source: consent.source }),
            scope: consent.scope,
            cwd: consent.cwd,
            consent: echoed,
          }
        : { source: consent.source, scope: consent.scope, cwd: consent.cwd, consent: echoed };
    try {
      await api.sessions.request({
        tabId: CONTROL_TAB_ID,
        method: consent.kind === "update" ? "packages.update" : "packages.install",
        params,
      });
      await get().loadPackages({ refresh: true });
      await get().loadSettings();
      await get().loadResources({ refresh: true });
      // An integration's bridge install is recorded in app state as soon as the
      // consented run succeeds (plan step 19); Pi's settings remain the source
      // of truth for whether the package is installed.
      if (consent.kind === "install" && consent.integration === "office") {
        await get().recordOfficeIntegration({ bridgeInstalledAt: new Date().toISOString() });
      }
      set({
        packagesBusy: false,
        packageProgress: null,
        packageUpdates: dropPackageUpdates(
          get().packageUpdates,
          consent.source === "*" ? null : consent.source,
        ),
        packagesMutatedAt: Date.now(),
      });
      return true;
    } catch (error) {
      set({ packagesBusy: false, packageProgress: null, packagesError: errorMessage(error) });
      return false;
    }
  },

  cancelPackageConsent: () => set({ packageConsent: null }),

  removePackage: async (summary, cwd) => {
    const api = bridge();
    if (!api?.sessions) {
      set({ packagesError: "The preload bridge is unavailable." });
      return false;
    }
    set({ packagesBusy: true, packagesError: null, packageProgress: null });
    try {
      await api.sessions.request({
        tabId: CONTROL_TAB_ID,
        method: "packages.remove",
        params: { source: summary.source, scope: summary.scope, cwd: cwd ?? packageCwd(get()) },
      });
      await get().loadPackages({ refresh: true });
      await get().loadResources({ refresh: true });
      set({
        packagesBusy: false,
        packageProgress: null,
        packageUpdates: dropPackageUpdates(get().packageUpdates, summary.source),
        packagesMutatedAt: Date.now(),
      });
      return true;
    } catch (error) {
      set({ packagesBusy: false, packageProgress: null, packagesError: errorMessage(error) });
      return false;
    }
  },

  pinPackage: (summary, cwd) => {
    const source = pinnedPackageSource(summary);
    if (source) get().requestPackageInstall(source, summary.scope, cwd);
  },

  unpinPackage: (summary, cwd) => {
    const source = unpinnedPackageSource(summary);
    if (source) get().requestPackageInstall(source, summary.scope, cwd);
  },

  checkPackageUpdates: (options) =>
    singleFlight("package-checks", async () => {
      const api = bridge();
      if (!api?.sessions) return;
      const cwd = packageCwd(get());
      set({ packageUpdatesBusy: true, packageUpdatesError: null });
      try {
        const raw = await api.sessions.request({
          tabId: CONTROL_TAB_ID,
          method: "packages.checkUpdates",
          params: options?.force === true ? { cwd, force: true } : { cwd },
        });
        const snapshot = sanitizePackageUpdatesSnapshot(raw);
        set({
          packageUpdates: snapshot.updates,
          packageUpdatesCheckedAt: snapshot.checkedAt,
          packageUpdatesOffline: snapshot.offline,
          packageUpdatesBusy: false,
          packageUpdatesError: null,
          packageUpdatesUnavailable: false,
          packageUpdatesCwd: cwd,
        });
        get().announceNotificationOffers();
      } catch (error) {
        // A failed sweep is not proof that nothing is outdated, so the previous
        // list stays. The page shows the reason inline (D8); a manual check also
        // gets a status hint, a background one stays silent.
        set({
          packageUpdatesBusy: false,
          packageUpdatesError: errorMessage(error),
          packageUpdatesUnavailable: errorCode(error) === "not_implemented",
        });
        if (options?.automatic !== true) {
          get().setHint(`Could not check for extension updates: ${errorMessage(error)}`);
        }
      }
    }),

  setPackageCheckPrefs: (patch) =>
    get().setPrefs({ packages: { ...get().prefs.packages, ...patch } }),

  dismissPackageReloadHint: () => set({ packagesMutatedAt: null }),

  createSessionTab: async (kind, options) => {
    const { project, setHint } = get();
    const api = bridge();
    if (!project) {
      setHint("Choose a project first — open a folder with “Open project…”, then start a session.");
      return;
    }
    if (!api?.sessions) {
      setHint("The preload bridge is unavailable.");
      return;
    }
    const input: CreateTabInput = { cwd: project.path };
    if (kind && kind !== "session") input.kind = kind;
    if (kind === "terminal" && options?.profileId) input.profileId = options.profileId;
    // Project defaults now live in the project's `.pi/settings.json` when its
    // settings toggle is on; the session manager reads them at creation.
    // A project answered “Trust once” this run is passed the session-only grant so
    // a second tab never re-prompts.
    if (get().sessionTrust.includes(project.path)) input.trust = "session";
    try {
      const result = await api.sessions.create(input);
      if (isTabClosedCancellation(result)) {
        get().applyTabs(result, { adoptSelection: false });
        return;
      }
      // A concurrent close can win while creation is resolving. The table may
      // still be useful, but this old create gesture cannot reclaim selection.
      const staleActive =
        result.activeTabId !== null &&
        closedTabIds.has(result.activeTabId) &&
        !get().tabs.some((tab) => tab.id === result.activeTabId);
      get().applyTabs(result, { adoptSelection: !staleActive });
      if (staleActive) return;
      set({ view: "session", hint: null });
    } catch (error) {
      if (isTabClosedCancellation(error)) return;
      const message = userFacingError(error);
      setHint(message);
      // The host emits `project_trust` before it refuses, so the prompt is usually
      // already up; this is the fallback for a trust failure without the event.
      // A spawn or emergency-ceiling failure must not ask the user to trust the
      // project, which would be a misleading and irreversible-looking action.
      if (/trust/i.test(message) && !get().trustPrompt) {
        await get().openTrustPrompt(project.path);
      }
    }
  },

  openTrustPrompt: async (cwd) => {
    const inspection = await get().inspectProject(cwd);
    if (!inspection?.trust.needsPrompt) return false;
    const tab = [...get().tabs]
      .filter((entry) => entry.cwd === cwd)
      .sort((left, right) => right.createdAt - left.createdAt)[0];
    set({
      trustPrompt: { cwd, tabId: tab?.id ?? null, status: inspection.trust },
    });
    return true;
  },

  setGridLayout: (layout) => {
    const { prefs, activeTabId } = get();
    let grid: GridPrefs = {
      layout,
      lastMultiLayout: layout === "single" ? prefs.grid.lastMultiLayout : layout,
      panes: normalizeGridPanes(prefs.grid.panes),
    };
    // Switching to a multi-pane layout keeps the tab the user is on: an empty
    // visible slot gets it, and a shrink that would hide it moves it into the
    // first visible slot. `assignGridPane` swaps, so a hidden assignment cannot
    // become a duplicate.
    if (
      layout !== "single" &&
      activeTabId !== null &&
      !visiblePaneIds(layout, grid.panes).includes(activeTabId)
    ) {
      const visible = visiblePaneIds(layout, grid.panes);
      const empty = visible.indexOf(null);
      grid = assignGridPane(grid, empty >= 0 ? empty : 0, activeTabId);
    }
    get().setPrefs({ grid: sanitizeGridPrefs(grid) });
  },

  assignPaneTab: async (paneIndex, tabId, options) => {
    if (tabId === null) {
      await get().clearPane(paneIndex);
      return;
    }
    const { prefs } = get();
    const layout = options?.layout ?? prefs.grid.layout;
    const currentPanes = normalizeGridPanes(prefs.grid.panes);
    const base: GridPrefs = {
      layout,
      lastMultiLayout: layout === "single" ? prefs.grid.lastMultiLayout : layout,
      panes: currentPanes,
    };
    const grid = assignGridPane(base, paneIndex, tabId);
    const changed =
      grid.layout !== prefs.grid.layout ||
      grid.lastMultiLayout !== prefs.grid.lastMultiLayout ||
      currentPanes.some((id, index) => id !== grid.panes[index]);
    if (!changed) {
      // A redundant drop is still a focus gesture on that pane.
      const current = grid.panes[paneIndex] ?? null;
      if (current !== null && current !== get().activeTabId) await get().activateTab(current);
      return;
    }
    get().setPrefs({ grid });
    // Assigning a pane focuses the tab the user asked to see.
    if (tabId !== get().activeTabId) await get().activateTab(tabId);
  },

  clearPane: async (paneIndex) => {
    const { prefs, activeTabId } = get();
    const currentPanes = normalizeGridPanes(prefs.grid.panes);
    const cleared = currentPanes[paneIndex] ?? null;
    if (cleared === null) return;

    const panes = [...currentPanes];
    panes[paneIndex] = null;
    const grid: GridPrefs = { ...prefs.grid, panes };
    const survivor =
      activeTabId === cleared ? nextVisiblePaneTab(grid.layout, grid.panes, paneIndex) : null;
    get().setPrefs({ grid });
    if (activeTabId !== cleared) return;
    // Hand the selection to a pane that is still on screen. If none is left,
    // clearing the selection keeps a split layout on the empty grid.
    if (survivor !== null) await get().activateTab(survivor);
    else await get().clearActiveTab();
  },

  focusPane: async (paneIndex) => {
    const tabId = get().prefs.grid.panes[paneIndex] ?? null;
    if (tabId !== null && tabId !== get().activeTabId) await get().activateTab(tabId);
  },

  browseSessionsForPane: async (paneIndex) => {
    set({ panePickerTarget: paneIndex });
    await get().openSessionBrowser();
  },

  syncVisibleTabs: () => {
    const state = get();
    const surface = gridSurface({
      layout: state.prefs.grid.layout,
      lastMultiLayout: state.prefs.grid.lastMultiLayout,
      panes: state.prefs.grid.panes,
      activeTabId: state.activeTabId,
      dragging: isTabDragActive(),
    });
    const ids = visibleGridTabIds(
      {
        layout: surface.layout,
        panes: state.prefs.grid.panes,
        activeTabId: state.activeTabId,
      },
      surface.mode,
    );
    const key = ids.join("\u0000");
    if (key === lastVisibleTabsKey) return;
    lastVisibleTabsKey = key;
    // Fire-and-forget: pinning a host is a hint, never something to wait on.
    void bridge()?.sessions.setVisibleTabs(ids);
  },

  activateTab: async (tabId) => {
    const api = bridge();
    if (!api?.sessions || !tabLifetimeIsLive(tabId)) return;
    const lifetime = captureTabLifetime(tabId);
    // This is the gesture: it owns the selection, and every later push with an
    // older sequence is ignored (see `applyTabs`).
    localSelectionSeq += 1;
    set({ activeTabId: tabId, view: "session" });
    // The scalar shortcut fields are the focused tab's projection. Switching
    // tabs must switch them *now*, or the global dispatcher/help would keep the
    // previous session's registrations until the next load settles.
    const shortcutState = get().shortcutStates[tabId];
    set(
      shortcutState
        ? {
            shortcuts: shortcutState.shortcuts,
            shortcutsLoaded: shortcutState.loaded,
            shortcutsBusy: shortcutState.busy,
            shortcutsError: shortcutState.error,
            shortcutsTabId: tabId,
          }
        : {
            shortcuts: EMPTY_SHORTCUTS,
            shortcutsLoaded: false,
            shortcutsBusy: false,
            shortcutsError: null,
            shortcutsTabId: null,
          },
    );
    get().clearDialogAttention(tabId);
    const tab = get().tabs.find((entry) => entry.id === tabId);
    if (!tab) return;
    // The rail and the sidebar follow the session that is on screen (2026-10-30
    // project-scoped rail plan): clicking a session in another project also
    // selects that project. Fire-and-forget so waking the host is not delayed.
    void get().selectProjectForCwd(tab.cwd);
    // An editor or web tab has no host. It still tells main which tab is active,
    // so the durable selection cannot disagree with this window and a later push
    // cannot snap the view back to the previous tab (2026-11-06 tab-switch plan).
    if (!isHostBackedTab(tab.kind)) {
      try {
        const result = await api.sessions.activate(tabId);
        if (isTabClosedCancellation(result) || !tabLifetimeIsCurrent(tabId, lifetime)) return;
        get().applyTabs(result, { adoptSelection: true });
      } catch (error) {
        if (!isTabClosedCancellation(error) && tabLifetimeIsCurrent(tabId, lifetime))
          get().noteFailure(error);
      }
      return;
    }
    // The gesture owns the selection: `activate` is the only call that moves
    // the app. Waking the host is a separate `ensure`, so a background pane or
    // a resync can never reassign the active tab (2026-11-06 tab-switch plan).
    // Activation also reconciles a live refinement instead of starting one
    // again after a renderer reload/reattach (plan step 23).
    void get().reconcileComposerOperation(tabId);
    try {
      const result = await api.sessions.activate(tabId);
      if (isTabClosedCancellation(result) || !tabLifetimeIsCurrent(tabId, lifetime)) return;
      get().applyTabs(result, { adoptSelection: true });
    } catch {
      // `ensureSession` below is the retry path and reports a genuine live failure.
      if (!tabLifetimeIsCurrent(tabId, lifetime)) return;
    }
    if (!tabLifetimeIsCurrent(tabId, lifetime)) return;
    // Switching tabs always re-checks; the ensure refreshes extension UI, the
    // TUI surface, shortcuts and the command cache after the host is awake.
    const ensured = await get().ensureSession(tabId, { force: true });
    if (!ensured || !tabLifetimeIsCurrent(tabId, lifetime)) return;
    // The read above is a head start, not the guarantee: after a renderer reload
    // the tab has no session identity yet, so `composerBindingFor` answered null
    // and the reconciliation was a no-op. `ensureSession` is what delivers the
    // identity, so a tab with no local operation record asks again here —
    // otherwise a live refinement becomes invisible after a reload and its
    // candidate can never be offered (plan step 23).
    if (!get().composerOperations[tabId]) void get().reconcileComposerOperation(tabId);
    // An evicted transcript is reset to `hydrated:false`; fetch it again now
    // rather than waiting for a status change that may never happen.
    const transcript = get().transcripts[tabId];
    if (!transcript || !transcript.hydrated) void get().hydrateTranscript(tabId);
  },

  ensureSession: async (tabId, options = {}) => {
    const api = bridge();
    if (!tabLifetimeIsLive(tabId)) return false;
    const tab = get().tabs.find((entry) => entry.id === tabId);
    if (!api?.sessions || !tab || !isHostBackedTab(tab.kind)) return false;
    const lifetime = captureTabLifetime(tabId);
    // A crashed/failed tab needs the explicit Restart action (or the banner),
    // not an accidental spawn from a keystroke.
    if (tab.status === "crashed" || tab.status === "failed") return false;
    const inFlight = sessionEnsuring.get(tabId);
    if (inFlight) return inFlight;
    if (!options.force && (tab.status === "idle" || tab.status === "running")) {
      const last = sessionEnsuredAt.get(tabId) ?? 0;
      if (Date.now() - last < SESSION_ENSURE_THROTTLE_MS) return true;
    }
    const operation = {};
    sessionEnsureIdentities.set(tabId, operation);
    const run = (async () => {
      try {
        const result = await api.sessions.ensure(tabId);
        if (isTabClosedCancellation(result)) {
          get().applyTabs(result, { adoptSelection: false });
          return false;
        }
        if (
          !tabLifetimeIsCurrent(tabId, lifetime) ||
          sessionEnsureIdentities.get(tabId) !== operation
        )
          return false;
        get().applyTabs(result, { adoptSelection: false });
        await Promise.all([
          get().loadShortcuts({ refresh: true, tabId }),
          get().loadExtensionUi(tabId),
          get().loadTuiSurface(tabId),
        ]);
        if (
          !tabLifetimeIsCurrent(tabId, lifetime) ||
          sessionEnsureIdentities.get(tabId) !== operation
        )
          return false;
        get().invalidateCommands(tabId);
        // An ensure may spawn a host from the current bundle, so any stale-host
        // banner for the previous process is obsolete.
        get().clearStaleHost(tabId);
        sessionEnsuredAt.set(tabId, Date.now());
        const current = get().tabs.find((entry) => entry.id === tabId);
        return current?.status !== "failed";
      } catch (error) {
        if (!isTabClosedCancellation(error) && tabLifetimeIsCurrent(tabId, lifetime))
          get().noteFailure(error);
        return false;
      } finally {
        if (sessionEnsureIdentities.get(tabId) === operation) {
          sessionEnsureIdentities.delete(tabId);
          sessionEnsuring.delete(tabId);
        }
      }
    })();
    sessionEnsuring.set(tabId, run);
    return run;
  },

  resyncSessions: async () => {
    const api = bridge();
    if (!api?.sessions) return;
    const now = Date.now();
    if (now - lastSessionResyncAt < SESSION_RESYNC_THROTTLE_MS) return;
    lastSessionResyncAt = now;
    try {
      get().applyTabs(await api.sessions.reconcile(), { adoptSelection: false });
    } catch {
      // A failed reconcile must not break the shell; fall back to the plain list.
      await get().loadTabs();
    }
    const activeId = get().activeTabId;
    const active = activeId ? get().tabs.find((tab) => tab.id === activeId) : undefined;
    if (activeId && active && isHostBackedTab(active.kind)) {
      await get().ensureSession(activeId, { force: true });
    }
  },

  closeTab: async (tabId) => {
    const existing = closingTabPromises.get(tabId);
    if (existing) return existing;
    const api = bridge();
    if (!api?.sessions) return;
    if (!get().tabs.some((tab) => tab.id === tabId)) {
      forgetTranscriptView(tabId);
      forgetEditorView(tabId);
      // A table push can retire the record before the close gesture's local
      // cleanup runs. Retire remaining owner-scoped composer state idempotently;
      // persisted draft text intentionally remains in prefs.
      dropClosedTabComposerState(tabId);
      return;
    }
    // Close intent is synchronous: no continuation or push may start more work
    // for this tab while IPC is waiting on host cleanup.
    closingTabIds.add(tabId);
    invalidateTabLifetime(tabId);
    invalidateContributionReads(tabId);
    beginShortcutRead(tabId);
    transcriptHydrating.delete(tabId);
    sessionEnsuring.delete(tabId);
    sessionEnsureIdentities.delete(tabId);
    sessionEnsuredAt.delete(tabId);
    const run = (async () => {
      try {
        get().applyTabs(await api.sessions.close(tabId), { adoptSelection: true });
      } catch (error) {
        if (get().tabs.some((tab) => tab.id === tabId)) {
          closingTabIds.delete(tabId);
          get().noteFailure(error);
        }
      } finally {
        if (!get().tabs.some((tab) => tab.id === tabId)) {
          purgeClosedTabDialogs(new Set(get().tabs.map((tab) => tab.id)));
          dropClosedTabComposerState(tabId);
          // A closed pane's surface, footer/header factories, statuses and attention
          // badge die with it; a reused tab id must not inherit them (row 28).
          set(resetTabExtensionUi(tabId));
          dropTabShortcuts(tabId);
        }
        closingTabIds.delete(tabId);
        closingTabPromises.delete(tabId);
      }
    })();
    closingTabPromises.set(tabId, run);
    return run;
  },

  closeActiveTab: async () => {
    const { activeTabId } = get();
    if (!activeTabId) return;
    await get().closeTab(activeTabId);
  },

  cycleTab: async (direction) => {
    const { tabs, activeTabId } = get();
    if (tabs.length < 2) return;
    const index = tabs.findIndex((tab) => tab.id === activeTabId);
    const next = tabs[(index + direction + tabs.length) % tabs.length];
    if (next) await get().activateTab(next.id);
  },

  closeOtherTabs: async (tabId) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      get().applyTabs(await api.sessions.closeOthers(tabId), { adoptSelection: true });
    } catch (error) {
      get().noteFailure(error);
    }
    const open = new Set(get().tabs.map((tab) => tab.id));
    purgeClosedTabDialogs(open);
    for (const id of Object.keys(get().composerOperations)) {
      if (!open.has(id)) dropClosedTabComposerState(id);
    }
    for (const id of orphanTabIds(open)) {
      set(resetTabExtensionUi(id));
      dropTabShortcuts(id);
    }
  },

  closeAllTabs: async (kind) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      get().applyTabs(await api.sessions.closeAll(kind), { adoptSelection: true });
    } catch (error) {
      get().noteFailure(error);
    }
    const open = new Set(get().tabs.map((tab) => tab.id));
    purgeClosedTabDialogs(open);
    for (const id of Object.keys(get().composerOperations)) {
      if (!open.has(id)) dropClosedTabComposerState(id);
    }
    for (const id of orphanTabIds(open)) {
      set(resetTabExtensionUi(id));
      dropTabShortcuts(id);
    }
  },

  setTabPinned: async (tabId, pinned) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      get().applyTabs(await api.sessions.setPinned(tabId, pinned));
    } catch (error) {
      get().noteFailure(error);
    }
  },

  retargetEditorTabs: async (input) => {
    const api = bridge();
    if (!api?.sessions) return null;
    try {
      const envelope = await api.sessions.retargetEditorTabs(input);
      get().applyTabs(envelope, { adoptSelection: false });
      return envelope;
    } catch (error) {
      get().noteFailure(error);
      return null;
    }
  },

  moveTab: async (tabId, toIndex) => {
    const api = bridge();
    if (!api?.sessions) return;
    // Optimistic: the strip reorders immediately, the service confirms.
    const order = [...get().tabs];
    const from = order.findIndex((tab) => tab.id === tabId);
    if (from === -1) return;
    const target = Math.max(0, Math.min(order.length - 1, Math.floor(toIndex)));
    if (target !== from) {
      const [moved] = order.splice(from, 1);
      if (moved) order.splice(target, 0, moved);
      set({ tabs: order });
    }
    try {
      get().applyTabs(await api.sessions.reorder(tabId, target));
    } catch (error) {
      get().noteFailure(error);
      void get().loadTabs();
    }
  },

  duplicateTab: async (tabId) => {
    const tab = get().tabs.find((entry) => entry.id === tabId);
    const api = bridge();
    if (!tab || !api?.sessions) return;
    const input: CreateTabInput = { cwd: tab.cwd };
    if (get().sessionTrust.includes(tab.cwd)) input.trust = "session";
    try {
      get().applyTabs(await api.sessions.create(input), { adoptSelection: true });
      set({ view: "session", hint: null });
    } catch (error) {
      get().noteFailure(error);
    }
  },

  revealSessionFile: async (tabId) => {
    const tab = get().tabs.find((entry) => entry.id === tabId);
    const api = bridge();
    if (!tab?.sessionFile || !api) {
      set({ hint: "This session has no file yet — send a message first." });
      return;
    }
    const revealed = await api.revealPath(tab.sessionFile);
    if (!revealed) set({ hint: "That session file could not be revealed." });
  },

  cloneSession: async (tabId) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      await api.sessions.request({ tabId, method: "session.clone" });
      // The clone is a new session file with a copied context: rebuild the view.
      get().resetTranscript(tabId);
      await get().hydrateTranscript(tabId);
      set({ hint: null });
    } catch (error) {
      get().noteFailure(error);
    }
  },

  // ---- Session browser (plan step 11) ----

  openSessionBrowser: async () => {
    const project = get().project;
    const scope: SessionScope = project ? "current" : "all";
    set({
      sessionBrowserOpen: true,
      view: "session",
      hint: null,
      sessionBrowserScope: scope,
    });
    await get().loadProjectSessions({
      query: get().sessionBrowserQuery,
      scope,
      cwd: project?.path ?? null,
      sort: get().sessionBrowserSort,
      namedOnly: get().sessionBrowserNamedOnly,
    });
  },

  closeSessionBrowser: () => set({ sessionBrowserOpen: false, panePickerTarget: null }),

  setSessionBrowserQuery: (query) => set({ sessionBrowserQuery: query }),

  setSessionBrowserScope: (scope) => set({ sessionBrowserScope: scope }),

  setSessionBrowserSort: (sort) => set({ sessionBrowserSort: sort }),

  setSessionBrowserNamedOnly: (namedOnly) => set({ sessionBrowserNamedOnly: namedOnly }),

  loadProjectSessions: async (options = {}) => {
    const api = bridge();
    if (!api?.sessions) return get().projectSessions;

    const query = normalizeSessionListQuery(options);
    const requestId = ++sessionBrowserRequestId;
    // Record the query at request start: the dialog compares against it, so it
    // must not fire a duplicate load while this one is in flight.
    set({ projectSessionsSearching: true, projectSessionsQuery: query });
    try {
      const page = await requestSessionPage(api, query, { refresh: options.refresh === true });
      // A newer keystroke already asked for a different page.
      if (requestId !== sessionBrowserRequestId) return get().projectSessions;

      if (page.error) {
        set({
          projectSessions: [],
          projectSessionsLoaded: true,
          projectSessionsError: page.error,
          projectSessionsErrorKind: "query",
          projectSessionsSearching: false,
          projectSessionsTotal: page.total,
          projectSessionsMatched: page.matched,
          projectSessionsTruncated: page.truncated,
        });
        return [];
      }

      set({
        projectSessions: page.sessions,
        projectSessionsLoaded: true,
        projectSessionsError: null,
        projectSessionsErrorKind: null,
        projectSessionsSearching: false,
        projectSessionsTotal: page.total,
        projectSessionsMatched: page.matched,
        projectSessionsTruncated: page.truncated,
      });
      return page.sessions;
    } catch (error) {
      if (requestId !== sessionBrowserRequestId) return get().projectSessions;
      const message = error instanceof Error ? error.message : String(error);
      // Keep any rows already on screen: a transient host failure should not
      // pretend the profile is empty (the original bug's most confusing part).
      set({
        projectSessionsLoaded: true,
        projectSessionsError: message,
        projectSessionsErrorKind: "host",
        projectSessionsSearching: false,
      });
      if (options.refresh) set({ hint: message });
      return get().projectSessions;
    }
  },

  openArchivedRelatedSession: async (entry) => {
    const api = bridge();
    if (!api?.sessions || !entry.sessionFile) return;
    // One JSONL, one live manager: focus the tab that already owns the file.
    const open = get().tabs.find((tab) => tab.sessionFile === entry.sessionFile);
    if (open) {
      await get().activateTab(open.id);
      return;
    }
    try {
      const envelope = await api.sessions.create({
        cwd: entry.cwd,
        sessionFile: entry.sessionFile,
      });
      if (envelope.reusedTabId) {
        get().applyTabs(envelope, { adoptSelection: false });
        await get().activateTab(envelope.reusedTabId);
        return;
      }
      get().applyTabs(envelope, { adoptSelection: true });
    } catch (error) {
      get().noteFailure(error);
    }
  },

  resumeSession: async (session) => {
    const api = bridge();
    if (!api?.sessions) return;
    const cwd = session.cwd.length > 0 ? session.cwd : (get().project?.path ?? null);
    if (!cwd) {
      set({
        hint: "That session does not record a project folder — open the folder first, then resume.",
      });
      return;
    }
    if (resumingSessionFiles.has(session.path)) return;
    resumingSessionFiles.add(session.path);
    // Dismiss on the gesture, not on host readiness: `sessions.create` only
    // resolves once the host has spawned, loaded the extension stack and read
    // the JSONL (24-28 s measured), and a resume that times out at 30 s must
    // not leave the browser on screen. Main publishes the tab table before it
    // awaits the host, so the strip shows the new tab immediately.
    // “Browse saved sessions…” from a pane: the resumed tab belongs there, not
    // in a new tab the user then has to place by hand.
    const targetPane = get().panePickerTarget;
    set({ sessionBrowserOpen: false, panePickerTarget: null, view: "session", hint: null });
    /** Return to a tab the user picked (the pane they asked for, or the window). */
    const returnTo = async (tabId: string): Promise<void> => {
      if (targetPane !== null) await get().assignPaneTab(targetPane, tabId);
      else await get().activateTab(tabId);
    };
    try {
      // One JSONL is one conversation and one live manager: the SDK takes no
      // lock and every host appends from its own in-memory leaf, so opening an
      // already-open file would branch the transcript. Return to its tab.
      const open = findTabBySessionFile(get().tabs, session.path);
      if (open) {
        await returnTo(open.id);
        return;
      }
      const envelope = await api.sessions.create({ cwd, sessionFile: session.path });
      // Main found the file already open between our check and the request (a
      // stale table or another caller): return to that tab, never a second one.
      if (envelope.reusedTabId) {
        get().applyTabs(envelope, { adoptSelection: false });
        await returnTo(envelope.reusedTabId);
        return;
      }
      get().applyTabs(envelope, { adoptSelection: true });
      if (targetPane !== null && envelope.activeTabId) {
        await get().assignPaneTab(targetPane, envelope.activeTabId);
      }
    } catch (error) {
      // The browser stays closed: the status-bar hint and the failed tab are
      // the feedback, and reopening would make the dialog appear by itself.
      get().noteFailure(error);
    } finally {
      resumingSessionFiles.delete(session.path);
    }
  },

  continueMostRecent: async (cwd) => {
    const api = bridge();
    if (!api?.sessions) return;
    // Continue is the one browser action whose dialog stays up while main works
    // (the newest-row lookup), so a second click must not start a second race.
    if (continuingCwds.has(cwd)) return;
    continuingCwds.add(cwd);
    try {
      // Ask for exactly one row instead of scanning a possibly truncated page.
      // This is a read-only lookup: it must not overwrite the dialog's rows.
      const page = await requestSessionPage(api, {
        scope: "current",
        cwd,
        sort: "recent",
        limit: 1,
      });
      // The host rejected the query: saying "no saved session" would send the
      // user looking for a session that may well exist.
      if (page.error) {
        set({ hint: page.error });
        return;
      }
      const latest = page.sessions[0] ?? null;
      if (!latest) {
        set({ hint: "No saved session in this project yet — start a new one (Ctrl+N)." });
        return;
      }
      // `resumeSession` dismisses the browser before it awaits the host open,
      // so Continue closes as soon as the newest row is known.
      await get().resumeSession(latest);
    } catch (error) {
      get().noteFailure(error);
    } finally {
      continuingCwds.delete(cwd);
    }
  },

  deleteSession: async (session) => {
    const api = bridge();
    if (!api?.sessions) return false;
    try {
      const result = await api.sessions.deleteSession(session.path);
      if (!result.ok) {
        set({ hint: result.error ?? "The session could not be deleted." });
        // A stale row is the usual cause: refresh so the list tells the truth.
        await get().loadProjectSessions({ ...(get().projectSessionsQuery ?? {}), refresh: true });
        return false;
      }
      // No tab should keep pointing at a file that is now in the trash.
      const open = get().tabs.filter((tab) => tab.sessionFile === session.path);
      for (const tab of open) await get().closeTab(tab.id);
      await get().loadProjectSessions({ ...(get().projectSessionsQuery ?? {}), refresh: true });
      set({ hint: "Session moved to the trash." });
      return true;
    } catch (error) {
      get().noteFailure(error);
      return false;
    }
  },

  renameStoredSession: async (session, name) => {
    const api = bridge();
    const trimmed = name.trim();
    if (!api?.sessions || trimmed.length === 0) return;
    // An open tab owns a live `SessionManager` for this file, so renaming through
    // it updates the tab title too; a closed session goes through the control
    // host's stored-session writer.
    const openTab = get().tabs.find((tab) => tab.sessionFile === session.path);
    try {
      if (openTab) {
        await api.sessions.request({
          tabId: openTab.id,
          method: "session.rename",
          params: { name: trimmed },
        });
      } else {
        await api.sessions.request({
          tabId: CONTROL_TAB_ID,
          method: "session.rename",
          params: { sessionFile: session.path, name: trimmed },
        });
      }
      await get().loadProjectSessions({ ...(get().projectSessionsQuery ?? {}), refresh: true });
      set({ hint: null });
    } catch (error) {
      get().noteFailure(error);
    }
  },

  // ---- Session tree, branches and forks (plan step 11) ----
  openSessionTree: async (tabId) => {
    set({
      sessionTreeOpen: true,
      sessionTreeTabId: tabId,
      sessionTree: null,
      sessionTreeError: null,
    });
    await get().loadSessionTree(tabId);
  },

  closeSessionTree: () => set({ sessionTreeOpen: false, sessionTreeTabId: null }),

  loadSessionTree: async (tabId) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      const response = (await api.sessions.request({ tabId, method: "tree.get" })) as
        { tree?: unknown; leafId?: unknown } | undefined;
      set({
        sessionTree: response?.tree ?? [],
        sessionTreeLeafId: typeof response?.leafId === "string" ? response.leafId : null,
        sessionTreeError: null,
      });
    } catch (error) {
      set({ sessionTreeError: error instanceof Error ? error.message : String(error) });
    }
  },

  navigateTree: async (tabId, targetId, options = {}) => {
    const api = bridge();
    if (!api?.sessions) return;
    // Terminal Pi treats navigating to the current leaf as a no-op (plan step 17).
    if (get().sessionTreeLeafId === targetId) {
      set({ hint: "Already at this point." });
      return;
    }
    set({ sessionTreeBusy: true });
    try {
      const params: Record<string, unknown> = { targetId };
      if (options.summarize) params.summarize = true;
      if (options.label) params.label = options.label;
      if (options.customInstructions) params.customInstructions = options.customInstructions;
      if (options.replaceInstructions) params.replaceInstructions = true;
      const result = (await api.sessions.request({
        tabId,
        method: "session.navigateTree",
        params,
      })) as { editorText?: unknown } | undefined;
      // Branch navigation replaces the live context, so the transcript must be
      // rebuilt from `messages.get` rather than appended to.
      get().resetTranscript(tabId);
      if (typeof result?.editorText === "string" && result.editorText.length > 0) {
        get().setDraft(tabId, result.editorText);
      }
      await get().hydrateTranscript(tabId);
      await get().loadSessionTree(tabId);
      set({ sessionTreeOpen: false, hint: null });
    } catch (error) {
      get().noteFailure(error);
    } finally {
      set({ sessionTreeBusy: false });
    }
  },

  abortBranchSummary: async (tabId) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      await api.sessions.request({ tabId, method: "session.abortBranchSummary" });
      set({ hint: "Branch summary cancelled." });
    } catch (error) {
      get().noteFailure(error);
    }
  },

  setEntryLabel: async (tabId, targetId, label) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      await api.sessions.request({
        tabId,
        method: "session.setLabel",
        params: { targetId, label },
      });
      await get().loadSessionTree(tabId);
    } catch (error) {
      get().noteFailure(error);
    }
  },

  openFork: async (tabId) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      const response = (await api.sessions.request({
        tabId,
        method: "session.forkMessages",
      })) as { messages?: Array<{ entryId?: unknown; text?: unknown }> } | undefined;
      const messages = (response?.messages ?? []).flatMap((entry) =>
        typeof entry.entryId === "string" && typeof entry.text === "string"
          ? [{ entryId: entry.entryId, text: entry.text }]
          : [],
      );
      set({ forkOpen: true, forkCandidates: messages });
      if (messages.length === 0) set({ hint: "Nothing to fork from yet." });
    } catch (error) {
      get().noteFailure(error);
    }
  },

  closeFork: () => set({ forkOpen: false, forkCandidates: [] }),

  openSessionInfo: async (tabId) => {
    const api = bridge();
    set({
      sessionInfoOpen: true,
      sessionInfoTabId: tabId,
      sessionInfoData: null,
      sessionInfoError: null,
    });
    if (!api?.sessions) {
      set({ sessionInfoError: "The preload bridge is unavailable." });
      return;
    }
    try {
      const stats = (await api.sessions.request({ tabId, method: "stats.get" })) as Record<
        string,
        unknown
      >;
      const tab = get().tabs.find((entry) => entry.id === tabId);
      const state = get().sessionStates[tabId] as
        | { sessionId?: string | null; sessionFile?: string | null; sessionName?: string | null }
        | undefined;
      const tokens = (stats.tokens ?? null) as SessionInfoView["tokens"];
      set({
        sessionInfoData: {
          tabId,
          sessionId: state?.sessionId ?? null,
          sessionFile: state?.sessionFile ?? null,
          sessionName: state?.sessionName ?? null,
          cwd: tab?.cwd ?? "",
          model: (stats.model ?? null) as SessionInfoView["model"],
          thinkingLevel: typeof stats.thinkingLevel === "string" ? stats.thinkingLevel : null,
          messageCount: typeof stats.messageCount === "number" ? stats.messageCount : 0,
          toolCount: typeof stats.toolCount === "number" ? stats.toolCount : 0,
          streaming: stats.streaming === true,
          pendingMessages: typeof stats.pendingMessages === "number" ? stats.pendingMessages : 0,
          contextUsage: (stats.contextUsage ?? null) as SessionInfoView["contextUsage"],
          tokens,
          steeringMode: typeof stats.steeringMode === "string" ? stats.steeringMode : null,
          followUpMode: typeof stats.followUpMode === "string" ? stats.followUpMode : null,
          autoCompaction: stats.autoCompaction === true,
          autoRetry: stats.autoRetry === true,
        },
        sessionInfoError: null,
      });
    } catch (error) {
      set({ sessionInfoError: errorMessage(error) });
    }
  },

  closeSessionInfo: () =>
    set({ sessionInfoOpen: false, sessionInfoTabId: null, sessionInfoData: null }),

  copyLastAssistant: async (tabId) => {
    const api = bridge();
    if (!api?.sessions) return false;
    try {
      const result = (await api.sessions.request({
        tabId,
        method: "session.lastAssistantText",
      })) as { text?: string | null } | undefined;
      const text = typeof result?.text === "string" ? result.text : "";
      if (text.trim().length === 0) {
        set({ hint: "There is no assistant message to copy yet." });
        return false;
      }
      await navigator.clipboard.writeText(text);
      set({ hint: "Copied the last answer." });
      return true;
    } catch (error) {
      get().noteFailure(error);
      return false;
    }
  },

  forkFrom: async (tabId, entryId) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      await api.sessions.request({ tabId, method: "session.fork", params: { entryId } });
      get().resetTranscript(tabId);
      await get().hydrateTranscript(tabId);
      set({ forkOpen: false, forkCandidates: [], hint: null });
    } catch (error) {
      get().noteFailure(error);
    }
  },

  exportSessionHtml: async (tabId) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      const result = (await api.sessions.request({
        tabId,
        method: "session.exportHtml",
      })) as { path?: unknown } | undefined;
      const path = typeof result?.path === "string" ? result.path : null;
      if (!path) {
        set({ hint: "The session was exported but the file path was not reported." });
        return;
      }
      await api.revealPath(path);
      set({ hint: `Exported to ${path}` });
    } catch (error) {
      get().noteFailure(error);
    }
  },

  exportSessionJsonl: async (tabId) => {
    const api = bridge();
    if (!api?.sessions) return;
    try {
      const result = (await api.sessions.request({
        tabId,
        method: "session.exportJsonl",
      })) as { path?: unknown } | undefined;
      const path = typeof result?.path === "string" ? result.path : null;
      if (!path) {
        set({ hint: "The session was exported but the file path was not reported." });
        return;
      }
      await api.revealPath(path);
      set({ hint: `Exported to ${path}` });
    } catch (error) {
      get().noteFailure(error);
    }
  },

  requestImport: async (tabId, path) => {
    let target = path?.trim() ?? "";
    if (target.length === 0) {
      const picked = await bridge()?.pickFile({
        title: "Import a session",
        extensions: ["jsonl"],
      });
      if (!picked) return;
      target = picked;
    }
    // Replacing the open conversation is destructive; ask first (plan step 14).
    set({ importPrompt: { tabId, path: target } });
  },

  cancelImport: () => set({ importPrompt: null }),

  confirmImport: async () => {
    const prompt = get().importPrompt;
    if (!prompt) return;
    const api = bridge();
    set({ importPrompt: null });
    if (!api?.sessions) return;
    try {
      await api.sessions.request({
        tabId: prompt.tabId,
        method: "session.importJsonl",
        params: { path: prompt.path },
      });
      get().resetTranscript(prompt.tabId);
      get().invalidateCommands(prompt.tabId);
      await get().hydrateTranscript(prompt.tabId);
      set({ hint: `Imported ${prompt.path}` });
    } catch (error) {
      get().noteFailure(error);
    }
  },

  openExpandedEditor: (tabId) => {
    // A visible dialog supersedes any pending OS-editor reply.
    expandedEditorRequestSeq += 1;
    set({
      expandedEditorOpen: true,
      expandedEditorTabId: tabId,
      expandedEditorError: null,
      expandedEditorBusy: false,
    });
  },

  closeExpandedEditor: () => {
    // Cancel/Save end the interaction: a late OS reply must not reopen it.
    expandedEditorRequestSeq += 1;
    set({
      expandedEditorOpen: false,
      expandedEditorTabId: null,
      expandedEditorError: null,
      expandedEditorBusy: false,
    });
  },

  saveExpandedEditor: (tabId, text) => {
    // A synchronous save belongs to the tab the dialog was opened for. If that
    // tab closed while the dialog stayed open there is nothing left to write, so
    // the dialog is dismissed instead of registering a paste or drafting into a
    // retired (possibly reused) owner.
    expandedEditorRequestSeq += 1;
    if (!tabLifetimeIsLive(tabId)) {
      get().closeExpandedEditor();
      return;
    }
    // A pasted document edited in the dialog is collapsed again on the way back,
    // so the composer never holds a multi-MB buffer (plan step 20's rule).
    const collapsed = collapsePastes(text, (body) => get().registerPaste(tabId, body));
    get().setDraft(tabId, collapsed);
    set({
      expandedEditorOpen: false,
      expandedEditorTabId: null,
      expandedEditorError: null,
      expandedEditorBusy: false,
    });
  },

  openExternalEditor: async (tabId) => {
    const starting = get();
    // A dialog already open for another tab owns this interaction, including its
    // busy flag and any pending OS request. Do not invalidate its sequence, touch
    // its state, or launch a second editor from this shortcut.
    if (starting.expandedEditorOpen && starting.expandedEditorTabId !== tabId) return;
    // A closed or reused tab has no live draft to edit.
    if (!tabLifetimeIsLive(tabId)) return;
    const api = bridge();
    const setting = get().effectiveSetting("externalEditor");
    if (!api?.share) {
      get().openExpandedEditor(tabId);
      return;
    }
    // Capture the origin before the first await: a tab switch, a close or new
    // typing while the OS editor is open must leave this invocation behind.
    const request = (expandedEditorRequestSeq += 1);
    const lifetime = captureTabLifetime(tabId);
    // Claim the pending interaction even when no dialog is open (a shortcut
    // invocation): a stale reply still has to free its own busy state.
    set({ expandedEditorTabId: tabId, expandedEditorBusy: true, expandedEditorError: null });
    // A lazily hydrated draft is materialized once, so the snapshot taken here
    // and the live record compared after the await share one set of revisions.
    // `composerDraftFor` mints a fresh record per read, which would otherwise
    // never match its own capture.
    const before = get();
    if (!before.composerDrafts[tabId]) {
      set({
        composerDrafts: { ...before.composerDrafts, [tabId]: composerDraftFor(before, tabId) },
      });
    }
    const capture = get().draftSnapshot(tabId);
    // This invocation still owns the pending state: same interaction, same
    // origin. A Cancel/Save/superseding interaction or another tab's dialog
    // fails here and is left completely untouched.
    const pendingOriginsOwn = (): boolean =>
      expandedEditorRequestSeq === request && get().expandedEditorTabId === tabId;
    const originOwnsResult = (): boolean => {
      const state = get();
      return (
        pendingOriginsOwn() &&
        tabLifetimeIsCurrent(tabId, lifetime) &&
        draftMatchesSnapshot(composerDraftFor(state, tabId), capture)
      );
    };
    const settleStaleResult = (): void => {
      if (!pendingOriginsOwn()) return;
      // No dialog to repair, or the origin tab is gone: release the claim
      // entirely (this is what clears a stale shortcut invocation's busy flag).
      if (!get().expandedEditorOpen || !tabLifetimeIsLive(tabId)) {
        get().closeExpandedEditor();
        return;
      }
      // The origin's dialog stays (it may hold newer text); only the busy state
      // from this invocation is released.
      set({ expandedEditorBusy: false });
    };
    try {
      const result = await api.share.editor(
        capture.expandedText,
        typeof setting === "string" ? setting : null,
      );
      if (!originOwnsResult()) {
        settleStaleResult();
        return;
      }
      if (result.ok && typeof result.text === "string") {
        get().saveExpandedEditor(tabId, result.text);
        return;
      }
      // No OS editor configured (or it failed): keep the in-app editor as the
      // guaranteed path and say what happened. `openExpandedEditor` resets the
      // error slot, so it must run before the error is written.
      get().openExpandedEditor(tabId);
      set({ expandedEditorBusy: false, expandedEditorError: result.error ?? "The editor failed." });
    } catch (error) {
      if (!originOwnsResult()) {
        settleStaleResult();
        return;
      }
      get().openExpandedEditor(tabId);
      set({ expandedEditorBusy: false, expandedEditorError: errorMessage(error) });
    }
  },

  registerPaste: (tabId, text) => {
    const id = get().pasteCounter;
    const marker = pasteMarkerText(id, text);
    const state = get();
    // The marker text does not change, but the canonical expanded text does:
    // mint a content revision so a snapshot taken against the old body cannot
    // apply over the new one (plan step 18).
    const draft = withPasteExpansionChanged(composerDraftFor(state, tabId));
    set({
      pasteCounter: id + 1,
      pasteBodies: {
        ...state.pasteBodies,
        [tabId]: { ...(state.pasteBodies[tabId] ?? {}), [id]: text },
      },
      composerDrafts: { ...state.composerDrafts, [tabId]: draft },
    });
    return marker;
  },

  expandPastes: (tabId, text) => {
    const bodies = get().pasteBodies[tabId] ?? {};
    const map = new Map(Object.entries(bodies).map(([key, value]) => [Number(key), value]));
    return map.size === 0 ? text : expandPasteMarkers(text, map);
  },

  addDraftImages: (tabId, images, lifetime) => {
    if (images.length === 0) return;
    // A conversion awaited before this call may finish after its tab closed or
    // was replaced by a new owner reusing the id: the late result is dropped.
    if (lifetime !== undefined && !tabLifetimeStillOwns(tabId, lifetime)) return;
    const state = get();
    const draft = addDraftAttachments(composerDraftFor(state, tabId), images);
    if (draft === state.composerDrafts[tabId]) return;
    set({ composerDrafts: { ...state.composerDrafts, [tabId]: draft } });
  },

  removeDraftImage: (tabId, id) => {
    const state = get();
    const record = state.composerDrafts[tabId];
    if (!record) return;
    const draft = removeDraftAttachment(record, id);
    if (draft === record) return;
    set({ composerDrafts: { ...state.composerDrafts, [tabId]: draft } });
  },

  removeDraftImages: (tabId, ids, lifetime) => {
    if (lifetime !== undefined && !tabLifetimeStillOwns(tabId, lifetime)) return;
    const state = get();
    const record = state.composerDrafts[tabId];
    if (!record || ids.length === 0) return;
    const consumed = new Set(ids);
    const draft = withDraftAttachments(
      record,
      record.attachments.filter((attachment) => !consumed.has(attachment.id)),
    );
    if (draft === record) return;
    set({ composerDrafts: { ...state.composerDrafts, [tabId]: draft } });
  },

  clearDraftImages: (tabId) => {
    const state = get();
    const record = state.composerDrafts[tabId];
    if (!record) return;
    const draft = clearDraftAttachments(record);
    if (draft === record) return;
    set({ composerDrafts: { ...state.composerDrafts, [tabId]: draft } });
  },

  captureDraftLifetime: (tabId) => captureTabLifetime(tabId),

  acknowledgeComposerCaretRequest: (tabId, token) => {
    const state = get();
    const request = state.composerCaretRequests[tabId];
    // Only the token that was actually placed is acknowledged; a newer request
    // (or another tab's) stays untouched.
    if (!request || request.token !== token || request.applied === true) return;
    set({
      composerCaretRequests: {
        ...state.composerCaretRequests,
        [tabId]: { ...request, applied: true },
      },
    });
  },

  setDraftSelection: (tabId, selection) => {
    const state = get();
    const record = composerDraftFor(state, tabId);
    const text = state.prefs.drafts[tabId] ?? record.text;
    const draft = withDraftSelection(record, selection, text);
    if (draft === record) return;
    set({ composerDrafts: { ...state.composerDrafts, [tabId]: draft } });
  },

  draftSnapshot: (tabId) => {
    const state = get();
    const record = composerDraftFor(state, tabId);
    // `expandPastes` reads the tab's paste table, so the snapshot carries the
    // canonical text a send would use, not just the visible markers.
    return captureDraftOperation(record, state.expandPastes(tabId, record.text));
  },

  commitDraftFor: (owner) => commitDraftForOwner(get(), owner),

  writeCommitDraft: (owner, text) => {
    // A tab owner must still own the id: closing/closed/reused ids never
    // receive a late write. The project fallback has no tab lifetime.
    if (owner.kind === "tab" && !tabLifetimeIsLive(owner.tabId)) return;
    const state = get();
    const current = commitDraftDestinationMap(state, owner);
    const next = withCommitDraftTextMap(current, owner.destination, text);
    if (next === current) return;
    if (owner.kind === "tab") {
      set({ commitDrafts: { ...state.commitDrafts, [owner.tabId]: next ?? {} } });
      return;
    }
    set({ commitDraftFallback: next ?? {} });
  },

  setCommitDraftSelection: (owner, selection) => {
    if (owner.kind === "tab" && !tabLifetimeIsLive(owner.tabId)) return;
    const state = get();
    const current = commitDraftDestinationMap(state, owner);
    const next = withCommitDraftSelectionMap(current, owner.destination, selection);
    if (next === current) return;
    if (owner.kind === "tab") {
      set({ commitDrafts: { ...state.commitDrafts, [owner.tabId]: next ?? {} } });
      return;
    }
    set({ commitDraftFallback: next ?? {} });
  },

  commitDraftSnapshot: (owner) => {
    // Commit messages have no paste markers, so the visible text is also the
    // canonical text a send/commit would use.
    const draft = get().commitDraftFor(owner);
    return createDraftSnapshot(draft, draft.text);
  },

  applyCommitDraftText: (owner, base, text, lifetime) => {
    if (owner.kind === "tab") {
      const owns =
        lifetime === undefined
          ? tabLifetimeIsLive(owner.tabId)
          : tabLifetimeIsCurrent(owner.tabId, lifetime);
      if (!owns) return false;
    }
    const state = get();
    const current = commitDraftDestinationMap(state, owner);
    const next = updateCommitDraftIfCurrent(current, owner.destination, base, (draft) =>
      withDraftText(draft, text),
    );
    // A null result is a stale base: the draft moved on (typing, ABA, a newer
    // write), so a deferred result must not replace it.
    if (next === null) return false;
    if (next === current) return true;
    if (owner.kind === "tab") {
      set({ commitDrafts: { ...state.commitDrafts, [owner.tabId]: next ?? {} } });
      return true;
    }
    set({ commitDraftFallback: next ?? {} });
    return true;
  },

  applyDraftCandidate: (tabId, request) =>
    applyDraftCandidateToTab(tabId, request.base, request.candidate),

  replaceDraftWithCandidate: (tabId, request) =>
    applyDraftCandidateToTab(tabId, request.confirmed, request.candidate),

  replaceComposerCandidate: async (tabId) => {
    const state = get();
    const operation = state.composerOperations[tabId]?.operation;
    const candidate = operation?.candidate;
    if (!operation || !operation.operationId || !candidate) return null;
    if (operation.status !== "candidate" || operation.applied !== undefined) {
      return { status: "refused", reason: "not-authorized", draft: null } as const;
    }
    if (hasAttachmentDraft(tabId)) {
      return { status: "refused", reason: "not-authorized", draft: null } as const;
    }
    const live = state.draftSnapshot(tabId);
    const outcome = applyDraftCandidateToTab(
      tabId,
      { revision: live.revision, attachmentRevision: live.attachmentRevision },
      {
        operationId: operation.operationId,
        candidateRevision: candidate.candidateRevision,
        text: candidate.text,
      },
    );
    if (outcome.status !== "applied") return outcome;
    get().applyComposerOperationEvent(tabId, {
      type: "applied",
      operationId: operation.operationId,
      appliedRevision: candidate.candidateRevision,
      disposition: outcome.receipt.disposition,
      appliedAt: outcome.receipt.appliedAt,
    });
    await sendComposerAppliedReceipt(tabId, outcome.receipt);
    return outcome;
  },

  discardComposerCandidate: async (tabId) => {
    const state = get();
    const operation = state.composerOperations[tabId]?.operation;
    if (!operation) return false;
    if (operation.operationId !== undefined && operation.applied === undefined) {
      cancelHostComposerJob(tabId, operation, "the user discarded the refinement result");
    }
    get().applyComposerOperationEvent(tabId, { type: "cancel" });
    state.setComposerNotice(tabId, null);
    return true;
  },

  openShare: async (tabId) => {
    const api = bridge();
    const sessionFile = get().tabs.find((tab) => tab.id === tabId)?.sessionFile ?? null;
    set({
      shareOpen: true,
      shareMode: "share",
      shareStatus: "running",
      shareResult: null,
      shareError: null,
      shareErrorCode: null,
      shareHint: null,
    });
    if (!api?.share || !sessionFile) {
      set({
        shareStatus: "error",
        shareError: sessionFile
          ? "The preload bridge is unavailable."
          : "This session has no file on disk yet — send a prompt first.",
      });
      return;
    }
    try {
      const result = await api.share.session(sessionFile);
      if (result.ok) {
        set({ shareStatus: "done", shareResult: result });
      } else {
        set({
          shareStatus: "error",
          shareError: result.detail ?? result.error ?? "Sharing failed.",
          shareErrorCode: result.error ?? null,
        });
      }
    } catch (error) {
      set({ shareStatus: "error", shareError: errorMessage(error) });
    }
  },

  openBugReport: async (tabId, hint) => {
    set({
      shareOpen: true,
      shareMode: "bug",
      shareStatus: "idle",
      shareResult: null,
      shareError: null,
      shareErrorCode: null,
      shareHint: hint?.trim() ? hint.trim() : null,
    });
    void tabId;
  },

  setShareIncludeTranscript: (include) => set({ shareIncludeTranscript: include }),
  requestExport: (tabId: string, format: "html" | "jsonl") =>
    set({ pendingExport: { tabId, format } }),
  cancelExport: () => set({ pendingExport: null }),
  confirmExport: async () => {
    const pending = get().pendingExport;
    if (!pending) return;
    set({ pendingExport: null });
    if (pending.format === "html") await get().exportSessionHtml(pending.tabId);
    else await get().exportSessionJsonl(pending.tabId);
  },

  runBugReport: async () => {
    const api = bridge();
    const state = get();
    const tabId = state.activeTabId;
    const sessionFile = tabId
      ? (state.tabs.find((tab) => tab.id === tabId)?.sessionFile ?? null)
      : null;
    set({ shareStatus: "running", shareError: null, shareErrorCode: null });
    if (!api?.share) {
      set({ shareStatus: "error", shareError: "The preload bridge is unavailable." });
      return;
    }
    try {
      const result = await api.share.bugReport({
        sessionFile,
        includeTranscript: state.shareIncludeTranscript,
        hint: state.shareHint,
        versions: {
          app: state.info?.version ?? null,
          electron: state.info?.electron ?? null,
          node: state.info?.node ?? null,
          chrome: state.info?.chrome ?? null,
          platform: state.info?.platform ?? null,
        },
        diagnostics: state.info ?? null,
      });
      if (result.ok && result.path) {
        set({ shareStatus: "done", shareResult: { path: result.path, bytes: result.bytes } });
        await api.revealPath(result.path);
      } else {
        set({
          shareStatus: "error",
          shareError: result.error ?? "The bug report could not be created.",
        });
      }
    } catch (error) {
      set({ shareStatus: "error", shareError: errorMessage(error) });
    }
  },

  closeShare: () => set({ shareOpen: false }),

  openChangelog: async () => {
    const api = bridge();
    set({ changelogOpen: true, changelogError: null, changelogText: null });
    if (!api?.sessions) {
      set({ changelogError: "The preload bridge is unavailable." });
      return;
    }
    // Any open session host can answer; the changelog is package-level, not
    // session content. Fall back to the control host when no session is open.
    const tabId = get().activeTabId ?? CONTROL_TAB_ID;
    try {
      const result = (await api.sessions.request({
        tabId,
        method: "session.changelog",
      })) as { path?: unknown; text?: unknown } | undefined;
      set({
        changelogPath: typeof result?.path === "string" ? result.path : null,
        changelogText: typeof result?.text === "string" ? result.text : null,
      });
    } catch (error) {
      set({ changelogError: errorMessage(error) });
    }
  },

  closeChangelog: () => set({ changelogOpen: false }),

  resetTranscript: (tabId) => {
    forgetTranscriptView(tabId);
    transcriptHydrateNoted.delete(tabId);
    // An in-flight `messages.get` for the outgoing session must not resolve into
    // the fresh transcript; the next hydration owns the new session.
    transcriptHydrating.delete(tabId);
    set((state) => ({
      transcriptResetVersions: {
        ...state.transcriptResetVersions,
        [tabId]: (state.transcriptResetVersions[tabId] ?? 0) + 1,
      },
      transcripts: { ...state.transcripts, [tabId]: createTranscriptState() },
      // The outgoing branch's seed must not leak into the next hydrate; live
      // prompts (`draftHistory`) and the stashed draft survive, as in Pi.
      historySeed: omitKey(state.historySeed, tabId),
    }));
  },
}));

/** Imperative access for non-React callers (menu commands, keyboard shortcuts). */
export const appStore = useAppStore;
