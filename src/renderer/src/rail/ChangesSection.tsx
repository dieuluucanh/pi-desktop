/**
 * The Changes section (git-checkpoint plan step 11).
 *
 * The two lists VS Code's source-control view made familiar — **Staged
 * Changes** and **Changes** — with the letters a user already reads (`M`, `A`,
 * `D`, `R`, `C`, `U`, `!`), per-file actions, and the group actions that make a
 * multi-file change one click.
 *
 * Three deliberate differences from VS Code, all for honesty:
 *
 *  - **Discard only appears on an unstaged row.** The service's discard reverts
 *    the work tree to the index, which is exactly what that row shows; a staged
 *    row has no work-tree edit to revert, so the row says *Unstage* instead of
 *    offering an action whose meaning would be ambiguous.
 *  - **An untracked discard permanently deletes after confirmation.** It uses
 *    a narrowly scoped Git clean, names the file, and takes a pre-op checkpoint
 *    first (plan D11).
 *  - **A new file is staged whole, never by hunk.** Its diff shows every line
 *    as added, like VS Code, but an untracked file has no index side to apply a
 *    single hunk to; only the row's Stage action is offered.
 */

import { useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ConfirmDialog } from "../ui/confirm-dialog";
import { useAppStore } from "../state/app-store";
import { gitStatusLetter, gitStatusTone, type GitFileEntry } from "../../../shared/git";
import {
  canOpenFile,
  confirmationStamp,
  confirmationStillValid,
  conflictPrompt,
  diffRequestFor,
  discardPrompt,
  emptyStateFor,
  gitWriteBlockReason,
  gitWritesBlocked,
  groupsOf,
  isUntracked,
  readFailureCopy,
  renameLabel,
  type ConfirmationStamp,
} from "./changes-view";
import { useEditorStore } from "../editor/editor-store";
import { RailBlockHeader } from "./RailBlockHeader";

export interface ChangesSectionProps {
  /** The folder the rail is showing (a tab's cwd or a remembered project). */
  projectPath: string;
}

/** One status letter, using the app's own tones rather than a literal colour. */
function StatusBadge({ file }: { file: GitFileEntry }) {
  return (
    <Badge
      tone={gitStatusTone(file.status)}
      className="w-5 justify-center px-0 font-mono"
      title={file.status}
      data-testid={`status-${file.path}`}
    >
      {gitStatusLetter(file.status)}
    </Badge>
  );
}

function FileRow({
  file,
  staged,
  conflict,
  projectPath,
  blocked,
  blockReason,
  onDiscard,
  onConflict,
}: {
  file: GitFileEntry;
  /** Which list this row is in, so the diff and the actions mean the right side. */
  staged: boolean;
  /** An unmerged row: no ordinary stage/unstage/discard or diff target. */
  conflict?: boolean;
  projectPath: string;
  /** An active (or unverifiable) Git operation: reads stay, writes do not. */
  blocked: boolean;
  /** Why writes are blocked, from the same mapping the banner uses. */
  blockReason: string;
  onDiscard: (file: GitFileEntry) => void;
  /** Opens the deliberate stage-conflict confirmation. */
  onConflict?: (file: GitFileEntry) => void;
}) {
  const runGitAction = useAppStore((state) => state.runGitAction);
  const openGitDiff = useAppStore((state) => state.openGitDiff);
  const openFileTab = useEditorStore((state) => state.openFileTab);
  const untracked = isUntracked(file);
  const renamed = renameLabel(file);
  const request = diffRequestFor(file, staged);

  return (
    <li
      className="group flex items-center gap-1.5 px-3 py-0.5 text-xs hover:bg-raised/50"
      data-testid={`change-row-${file.path}`}
    >
      <StatusBadge file={file} />
      {conflict ? (
        // A conflict opens the read-only conflict notice, never a hunk editor:
        // the engine answers with notice-only metadata and no ordinary hunks.
        <button
          type="button"
          className="min-w-0 flex-1 truncate text-left"
          title={`${file.path} — unresolved conflict`}
          data-testid={`change-path-${file.path}`}
          onClick={() => void openGitDiff(projectPath, diffRequestFor(file, false))}
        >
          {file.path}
        </button>
      ) : (
        <button
          type="button"
          className="min-w-0 flex-1 truncate text-left"
          title={file.path}
          data-testid={`change-path-${file.path}`}
          onClick={() => void openGitDiff(projectPath, request)}
        >
          {renamed ? (
            <>
              <span className="text-ink-faint">{file.origPath} → </span>
              {file.path}
            </>
          ) : (
            file.path
          )}
        </button>
      )}

      {/*
       * Hover-revealed, but always in the DOM so keyboard and tests reach them.
       * The path above is the diff target — a second, icon-only diff button was
       * pure repetition — so the cluster is Open / Stage / Unstage / Discard.
       */}
      <span className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
        {canOpenFile(file) ? (
          <button
            type="button"
            className="text-ink-faint hover:text-ink"
            aria-label={`Open ${file.path}`}
            title="Open file"
            onClick={() => void openFileTab(projectPath, file.path)}
          >
            <ExternalLink className="size-3" aria-hidden />
          </button>
        ) : null}
        {conflict ? (
          <button
            type="button"
            className="text-ink-faint hover:text-ok disabled:opacity-40 disabled:hover:text-ink-faint"
            aria-label={`Stage conflict in ${file.path}`}
            title={blocked ? blockReason : conflictPrompt(file).title}
            disabled={blocked}
            onClick={() => onConflict?.(file)}
          >
            <Check className="size-3" aria-hidden />
          </button>
        ) : (
          <>
            <button
              type="button"
              className="text-ink-faint hover:text-ink disabled:opacity-40 disabled:hover:text-ink-faint"
              aria-label={staged ? `Unstage ${file.path}` : `Stage ${file.path}`}
              title={blocked ? blockReason : staged ? "Unstage" : "Stage"}
              disabled={blocked}
              onClick={() =>
                void runGitAction(projectPath, {
                  kind: staged ? "unstage" : "stage",
                  paths: [file.path],
                })
              }
            >
              {staged ? (
                <RotateCcw className="size-3" aria-hidden />
              ) : (
                <Plus className="size-3" aria-hidden />
              )}
            </button>
            {staged ? null : (
              <button
                type="button"
                className="text-ink-faint hover:text-danger disabled:opacity-40 disabled:hover:text-ink-faint"
                aria-label={`Discard changes in ${file.path}`}
                title={blocked ? blockReason : untracked ? "Delete permanently" : "Discard changes"}
                disabled={blocked}
                onClick={() => onDiscard(file)}
              >
                <Trash2 className="size-3" aria-hidden />
              </button>
            )}
          </>
        )}
      </span>
    </li>
  );
}

function Group({
  id,
  title,
  files,
  staged,
  projectPath,
  blocked,
  blockReason,
  actionLabel,
  onAction,
  onDiscard,
  onConflict,
  conflict,
  collapsed,
  onToggle,
}: {
  /** `staged` / `changed` / `conflicts` — the persisted/test-id suffix. */
  id: "staged" | "changed" | "conflicts";
  title: string;
  files: GitFileEntry[];
  staged: boolean;
  /** The Conflicts group: no bulk action and no ordinary row actions. */
  conflict?: boolean;
  projectPath: string;
  blocked: boolean;
  blockReason: string;
  /** Omitted for a group with no group-wide action (Conflicts). */
  actionLabel?: string;
  onAction?: () => void;
  onDiscard: (file: GitFileEntry) => void;
  onConflict?: (file: GitFileEntry) => void;
  collapsed: boolean;
  onToggle: () => void;
}) {
  if (files.length === 0) return null;
  const listId = `changes-list-${id}`;
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  return (
    <section className="flex flex-col" data-testid={`changes-group-${id}`}>
      {/*
       * Pinned under the block header (2026-10-30 copy/composer/theme/zoom
       * plan). `top-7` is `RailBlockHeader`'s `h-7`; `z-[9]` keeps the block
       * header (`z-10`) above it. Both groups share the same offset, so the
       * next group's header covers the previous one as it scrolls past — the
       * VS Code behaviour.
       */}
      <div
        className="sticky top-7 z-[9] flex items-center gap-2 border-b border-line bg-surface px-3 py-1"
        data-testid={`changes-group-header-${id}`}
      >
        {/*
         * The header is a toggle, but the group action is a **sibling** button:
         * making the whole row one button would swallow *Stage all*, which is
         * clicked constantly. Two siblings, two jobs.
         */}
        <button
          type="button"
          className="flex min-w-0 items-center gap-2 text-left"
          aria-expanded={!collapsed}
          aria-controls={listId}
          onClick={onToggle}
          data-testid={`changes-group-toggle-${id}`}
        >
          <Chevron className="size-3 shrink-0 text-ink-faint" aria-hidden />
          <h4 className="truncate text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
            {title}
          </h4>
          <Badge tone="neutral">{files.length}</Badge>
        </button>
        {actionLabel && onAction ? (
          <button
            type="button"
            className="ml-auto shrink-0 text-[11px] text-ink-faint hover:text-ink disabled:opacity-40 disabled:hover:text-ink-faint"
            title={blocked ? blockReason : actionLabel}
            disabled={blocked}
            onClick={onAction}
          >
            {actionLabel}
          </button>
        ) : null}
      </div>
      {collapsed ? null : (
        <ul className="flex flex-col" id={listId}>
          {files.map((file) => (
            <FileRow
              key={`${conflict ? "x" : staged ? "s" : "c"}:${file.path}`}
              file={file}
              staged={staged}
              conflict={conflict}
              projectPath={projectPath}
              blocked={blocked}
              blockReason={blockReason}
              onDiscard={onDiscard}
              onConflict={onConflict}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

export function ChangesSection({ projectPath }: ChangesSectionProps) {
  const snapshot = useAppStore((state) => state.git[projectPath]);
  const gitError = useAppStore((state) => state.gitErrors[projectPath] ?? null);
  const clearGitError = useAppStore((state) => state.clearGitError);
  const runGitAction = useAppStore((state) => state.runGitAction);
  const refreshGit = useAppStore((state) => state.refreshGit);
  // Collapse is persisted (`prefs.rail.collapsed`), so a folded group stays
  // folded across a relaunch — and Staged/Changes fold independently.
  const collapsed = useAppStore((state) => state.prefs.rail.collapsed);
  const setSourceControlCollapsed = useAppStore((state) => state.setSourceControlCollapsed);
  const [discardTarget, setDiscardTarget] = useState<{
    file: GitFileEntry;
    stamp: ConfirmationStamp;
  } | null>(null);
  // Conflicts are not a persisted collapse preference: the group exists exactly
  // while the index is unmerged, so local state is enough (no new preference).
  const [conflictsCollapsed, setConflictsCollapsed] = useState(false);
  const [conflictTarget, setConflictTarget] = useState<{
    file: GitFileEntry;
    stamp: ConfirmationStamp;
  } | null>(null);

  const groups = groupsOf(snapshot);
  const empty = emptyStateFor(snapshot, snapshot?.reason);
  const failureCopy = readFailureCopy(snapshot, snapshot?.available ? undefined : snapshot?.reason);
  // Reads, opening a file and normal diffs stay available; every Git write is
  // refused here and again by the engine, which is authoritative.
  const blocked = gitWritesBlocked(snapshot);
  const blockReason = gitWriteBlockReason(snapshot);

  /** Re-reads the live snapshot so a stale confirmation cannot slip through. */
  const writesBlockedNow = (): boolean => gitWritesBlocked(useAppStore.getState().git[projectPath]);

  const stageAll = (): void => {
    if (writesBlockedNow()) return;
    void runGitAction(projectPath, {
      kind: "stage",
      paths: groups.changed.map((file) => file.path),
    });
  };

  const unstageAll = (): void => {
    if (writesBlockedNow()) return;
    void runGitAction(projectPath, {
      kind: "unstage",
      paths: groups.staged.map((file) => file.path),
    });
  };

  /** Opens the confirmation, binding it to this project and snapshot. */
  const requestDiscard = (file: GitFileEntry): void => {
    const stamp = confirmationStamp(projectPath, snapshot);
    if (!stamp) return;
    setDiscardTarget({ file, stamp });
  };

  const confirmDiscard = (): void => {
    const target = discardTarget;
    setDiscardTarget(null);
    if (!target) return;
    // Revalidate against the live store: render-time state may be stale.
    if (
      !confirmationStillValid(target.stamp, projectPath, useAppStore.getState().git[projectPath])
    ) {
      return;
    }
    void runGitAction(projectPath, {
      kind: "discard",
      paths: [target.file.path],
      untracked: isUntracked(target.file),
    });
  };

  /** The deliberate conflict stage: it must be confirmed, never inferred. */
  const requestConflictStage = (file: GitFileEntry): void => {
    const stamp = confirmationStamp(projectPath, snapshot);
    if (!stamp) return;
    setConflictTarget({ file, stamp });
  };

  const confirmConflictStage = (): void => {
    const target = conflictTarget;
    setConflictTarget(null);
    if (!target) return;
    // Same live revalidation as every destructive confirmation. The engine
    // checks the exact path is still unmerged and refuses a stale target.
    if (
      !confirmationStillValid(target.stamp, projectPath, useAppStore.getState().git[projectPath])
    ) {
      return;
    }
    void runGitAction(projectPath, { kind: "stage-conflict", path: target.file.path });
  };

  return (
    <div className="flex flex-col" data-testid="changes-section">
      {/*
        The block's own header (2026-10-30 project-scoped rail plan), pinned
        (2026-10-30 rail-headers plan). Refresh used to be a labelled row at the
        *bottom* of the block, below both groups, which meant scrolling past
        everything to reach the one control that does not depend on the list. It
        belongs with the title, and the label is redundant beside a refresh icon.
      */}
      <RailBlockHeader
        title="Changes"
        testId="changes-header"
        count={groups.stagedCount + groups.changedCount + groups.conflictCount}
        countTestId="changes-count"
        onRefresh={() => void refreshGit(projectPath)}
        refreshLabel="Refresh changes"
      />

      {/*
        Everything below the header lives in its own gap column. A `gap-1` on the
        scroll container itself would leave a 4 px transparent strip between the
        sticky header and the first row, letting rows travel under the header.
      */}
      <div className="flex flex-col gap-1 pb-2">
        {gitError ? (
          <div
            className="mx-2 flex items-start gap-2 rounded-sm border border-danger/40 bg-danger/10 px-2 py-1 text-[11px] text-danger"
            role="alert"
            data-testid="git-error"
          >
            <span className="min-w-0 flex-1">{gitError}</span>
            <button
              type="button"
              className="shrink-0 text-danger/80 hover:text-danger"
              aria-label="Dismiss git error"
              onClick={() => clearGitError(projectPath)}
            >
              <X className="size-3" aria-hidden />
            </button>
          </div>
        ) : null}

        {empty ? (
          <div className="px-3 py-3 text-xs text-ink-muted" data-testid="changes-empty">
            <p className="font-medium text-ink">{failureCopy?.title ?? empty.title}</p>
            <p className="mt-1">{failureCopy?.body ?? empty.body}</p>
            {failureCopy?.fix ? <p className="mt-1">{failureCopy.fix}</p> : null}
            {empty.action === "init" ? (
              <Button
                size="sm"
                variant="secondary"
                className="mt-2"
                onClick={() => void runGitAction(projectPath, { kind: "init" })}
              >
                Initialize repository
              </Button>
            ) : empty.action === "refresh" ? (
              <Button
                size="sm"
                variant="secondary"
                className="mt-2"
                data-testid="changes-retry"
                onClick={() => void refreshGit(projectPath)}
              >
                Try again
              </Button>
            ) : null}
          </div>
        ) : null}

        {groups.truncated ? (
          <p className="px-3 py-1 text-[11px] text-warn" data-testid="changes-truncated">
            This repository has more changed paths than the panel shows. Use a terminal for the
            rest.
          </p>
        ) : null}

        <Group
          id="staged"
          title="Staged Changes"
          files={groups.staged}
          staged
          projectPath={projectPath}
          blocked={blocked}
          blockReason={blockReason}
          actionLabel="Unstage all"
          onAction={unstageAll}
          onDiscard={requestDiscard}
          collapsed={collapsed.staged}
          onToggle={() => setSourceControlCollapsed("staged", !collapsed.staged)}
        />
        <Group
          id="changed"
          title="Changes"
          files={groups.changed}
          staged={false}
          projectPath={projectPath}
          blocked={blocked}
          blockReason={blockReason}
          actionLabel="Stage all"
          onAction={stageAll}
          onDiscard={requestDiscard}
          collapsed={collapsed.changed}
          onToggle={() => setSourceControlCollapsed("changed", !collapsed.changed)}
        />
        <Group
          id="conflicts"
          title="Conflicts"
          files={groups.conflicts}
          staged={false}
          conflict
          projectPath={projectPath}
          blocked={blocked}
          blockReason={blockReason}
          onDiscard={requestDiscard}
          onConflict={requestConflictStage}
          collapsed={conflictsCollapsed}
          onToggle={() => setConflictsCollapsed((value) => !value)}
        />
      </div>

      {discardTarget && confirmationStillValid(discardTarget.stamp, projectPath, snapshot) ? (
        <ConfirmDialog
          open
          title={discardPrompt(discardTarget.file).title}
          description={discardPrompt(discardTarget.file).description}
          confirmLabel={discardPrompt(discardTarget.file).confirmLabel}
          onConfirm={confirmDiscard}
          onCancel={() => setDiscardTarget(null)}
        />
      ) : null}

      {conflictTarget && confirmationStillValid(conflictTarget.stamp, projectPath, snapshot) ? (
        <ConfirmDialog
          open
          title={conflictPrompt(conflictTarget.file).title}
          description={conflictPrompt(conflictTarget.file).description}
          confirmLabel={conflictPrompt(conflictTarget.file).confirmLabel}
          onConfirm={confirmConflictStage}
          onCancel={() => setConflictTarget(null)}
        />
      ) : null}
    </div>
  );
}
