/**
 * Pure view helpers for the Changes section (git-checkpoint plan step 11).
 *
 * Kept out of `ChangesSection.tsx` so the decisions that matter — what the two
 * groups are, what a destructive action says, what an unavailable repository
 * offers — are unit-testable without a DOM, and so the component reads as
 * layout.
 */

import type {
  GitDiffRequest,
  GitFileEntry,
  GitRepoOperation,
  GitSnapshot,
  GitUnavailableReason,
} from "../../../shared/git";

/** The three lists, plus the group-level actions they allow. */
export interface ChangesGroups {
  staged: GitFileEntry[];
  changed: GitFileEntry[];
  /** Unmerged paths, rendered exactly once as their own group. */
  conflicts: GitFileEntry[];
  stagedCount: number;
  changedCount: number;
  /** The pre-cap unmerged count, so a capped row still blocks a commit. */
  conflictCount: number;
  /** True when there is at least one regular file to stage (the working tree). */
  canStageAll: boolean;
  /** True when there is at least one file to unstage (the index). */
  canUnstageAll: boolean;
  /** True when the repository is available and nothing is modified or unmerged. */
  clean: boolean;
  /** True when the snapshot was capped and the lists are partial. */
  truncated: boolean;
}

/** Derives the three groups from a snapshot (or an absent one). */
export function groupsOf(snapshot: GitSnapshot | undefined): ChangesGroups {
  const staged = orderFiles(snapshot?.staged ?? []);
  const changed = orderFiles(snapshot?.changed ?? []);
  const conflicts = orderFiles(snapshot?.conflicts ?? []);
  const conflictCount = Math.max(snapshot?.conflictCount ?? 0, conflicts.length);
  return {
    staged,
    changed,
    conflicts,
    stagedCount: staged.length,
    changedCount: changed.length,
    conflictCount,
    // Conflicts are never part of the ordinary bulk action; they need the
    // deliberate, confirmed stage-conflict action instead.
    canStageAll: changed.length > 0,
    canUnstageAll: staged.length > 0,
    clean:
      (snapshot?.available ?? false) &&
      staged.length === 0 &&
      changed.length === 0 &&
      conflictCount === 0,
    truncated: snapshot?.truncated ?? false,
  };
}

/** True when the index has unresolved paths, whether or not a row survives. */
export function hasUnmergedConflicts(snapshot: GitSnapshot | undefined): boolean {
  return Math.max(snapshot?.conflictCount ?? 0, snapshot?.conflicts.length ?? 0) > 0;
}

/** True when the file is a path git does not track yet. */
export function isUntracked(file: GitFileEntry): boolean {
  return file.status === "untracked";
}

/**
 * The diff request a row's path click sends (the path is the row's one diff
 * target).
 *
 * A staged row reads the index side; an untracked file has no index side, so it
 * is a work-tree read the engine answers with a synthesised full-file diff;
 * everything else is the ordinary work-tree diff.
 */
export function diffRequestFor(file: GitFileEntry, staged: boolean): GitDiffRequest {
  if (staged) return { path: file.path, staged: true };
  if (isUntracked(file)) return { path: file.path, untracked: true };
  return { path: file.path };
}

/** True when the work-tree file exists, so an editor tab can open it. */
export function canOpenFile(file: GitFileEntry): boolean {
  // A conflict whose work-tree side is gone (`DU`/`UD`/`DD`) has nothing to
  // open; the porcelain v2 work-tree mode is the only metadata that says so.
  return file.status !== "deleted" && file.worktreeMissing !== true;
}

/**
 * Path order for the two groups (VS Code's SCM order). Numeric-aware so `f2`
 * sorts before `f10`, case-insensitive so `A.ts` and `a.ts` do not straddle the
 * list, with the raw path as a deterministic tie-break.
 */
export function orderFiles(files: readonly GitFileEntry[]): GitFileEntry[] {
  return [...files].sort((a, b) => {
    const byPath = a.path.localeCompare(b.path, "en", { numeric: true, sensitivity: "base" });
    return byPath === 0 ? a.path.localeCompare(b.path) : byPath;
  });
}

/**
 * The label for a rename/copy, so the row shows both names (`old → new`).
 * Null for every other status.
 */
export function renameLabel(file: GitFileEntry): string | null {
  if (!file.origPath) return null;
  return `${file.origPath} → ${file.path}`;
}

/** What a discard of this file actually does, in the user's words. */
export interface DiscardPrompt {
  title: string;
  description: string;
  confirmLabel: string;
}

/**
 * The confirmation copy for a discard. An untracked file is **permanently
 * deleted** after explicit confirmation (the plan's D11), and the copy says so;
 * a pre-op checkpoint is still taken before the deletion.
 */
export function discardPrompt(file: GitFileEntry): DiscardPrompt {
  const untracked = isUntracked(file);
  return {
    title: untracked ? `Permanently delete ${file.path}?` : `Discard changes in ${file.path}?`,
    description: untracked
      ? "This file is not tracked by git. It will be permanently deleted from the folder and will not be moved to the OS trash. A pre-op checkpoint is taken before deletion."
      : "The changes since the last commit will be lost. The file returns to the version in the last commit.",
    confirmLabel: untracked ? "Delete permanently" : "Discard changes",
  };
}

/**
 * The confirmation copy for deliberately staging a conflict. It names the exact
 * outcome the user is choosing — the file's current contents (including any
 * markers they kept) or the recorded deletion — and never infers a resolution
 * from the file's text.
 */
export function conflictPrompt(file: GitFileEntry): DiscardPrompt {
  if (file.worktreeMissing) {
    return {
      title: `Record the deletion of ${file.path}?`,
      description:
        "The file no longer exists in the working tree. Staging it records that deletion as this conflict's resolution.",
      confirmLabel: "Record deletion",
    };
  }
  return {
    title: `Stage the conflict in ${file.path}?`,
    description:
      "This stages the file's current contents exactly as they are, including any conflict markers you left in it. It does not choose a side for you.",
    confirmLabel: "Stage conflict",
  };
}

/** An empty state a folder can be in, with the action that gets out of it. */
export interface ChangesEmptyState {
  title: string;
  body: string;
  /** The one action offered, when one is actionable here. */
  action: "init" | "install" | "refresh" | null;
}

/**
 * The copy for a repository git cannot serve (a clean tree says nothing).
 *
 * `status_failed` is a *read* failure: discovery proved this is a repository,
 * so it offers a retry and never Initialize. That distinction is why it is not
 * a `not_a_repo` with an index lock in the message.
 */
export function emptyStateFor(
  snapshot: GitSnapshot | undefined,
  reason: GitUnavailableReason | undefined,
): ChangesEmptyState | null {
  if (snapshot?.available) {
    // A clean tree needs no paragraph (2026-10-30 project-scoped rail plan): the
    // header's count is already 0, and "The working tree matches the last commit"
    // spent two rows saying what an empty list says. Unavailable states keep
    // their copy because each one carries an action.
    return null;
  }
  switch (reason) {
    case "git_missing":
      return {
        title: "Git is not installed",
        body: "Source control needs the git executable on PATH. Install Git, restart the app, and reopen this panel.",
        action: null,
      };
    case "not_a_repo":
      return {
        title: "Not a git repository",
        body: "This folder has no repository. Initialize one to track changes here — checkpoints work without it.",
        action: "init",
      };
    case "bare_repo":
      return {
        title: "Bare repository",
        body: "This folder is a bare repository, so it has no working tree to show changes for.",
        action: null,
      };
    case "no_folder":
      return {
        title: "Folder not found",
        body: "The project folder no longer exists on disk.",
        action: null,
      };
    case "status_failed":
      return {
        title: "Git could not read this repository",
        body:
          snapshot?.message ??
          "The repository is valid, but git could not read its status. Try again, or use a terminal.",
        action: "refresh",
      };
    case "timeout":
      return {
        title: "Git did not answer",
        body:
          snapshot?.message ??
          "Git timed out while reading this repository. Try again, or use a terminal.",
        action: "refresh",
      };
    default:
      return {
        title: "Source control unavailable",
        body: snapshot?.message ?? "The repository could not be read.",
        action: null,
      };
  }
}

/** The one notice shown above the branch row while a Git operation is active. */
export interface OperationNotice {
  title: string;
  body: string;
}

const OPERATION_LABELS: Record<Exclude<GitRepoOperation, "unknown">, string> = {
  merge: "Merge",
  rebase: "Rebase",
  "rebase-apply": "Rebase or patch application",
  "cherry-pick": "Cherry-pick",
  revert: "Revert",
  sequencer: "Cherry-pick or revert sequence",
};

/**
 * The user-facing notice for a snapshot's operation state. Pure, so every enum
 * value (and both `null` and a missing value) is testable without a DOM.
 *
 * A verified absence (`null`) says nothing. Every confirmed operation gets the
 * same one-sentence terminal instruction, and `unknown` is worded as *could not
 * check* rather than as a merge: the app must not claim an operation it did not
 * observe, only that it disabled writes.
 */
export function operationNotice(
  operation: GitRepoOperation | null | undefined,
): OperationNotice | null {
  if (operation === null || operation === undefined) return null;
  if (operation === "unknown") {
    return {
      title: "Operation state could not be checked",
      body: "Writes are disabled until the repository can be read. Check repository access, then refresh Source Control.",
    };
  }
  return {
    title: `${OPERATION_LABELS[operation]} in progress`,
    body: "Source Control is read-only until you finish or abort it in a terminal.",
  };
}

/**
 * True exactly when Git writes must be blocked for this snapshot. An operation
 * is confirmed or unverifiable (`unknown`), or the repository is unavailable —
 * which also covers an already-open dialog whose snapshot went away.
 */
export function gitWritesBlocked(snapshot: GitSnapshot | undefined): boolean {
  if (!snapshot?.available || !snapshot.repo) return true;
  return snapshot.repo.operation !== null;
}

/**
 * The truthful sentence for a blocked write, derived from the same pure notice
 * mapping the banner uses. An `unknown`/unavailable state must never claim a
 * merge: it says what was actually observed and what is disabled.
 */
export function gitWriteBlockReason(snapshot: GitSnapshot | undefined): string {
  if (!snapshot) return "Source Control is still loading its Git state.";
  if (!snapshot.available || !snapshot.repo) {
    return "Source Control is unavailable until the repository can be read. Refresh to try again.";
  }
  const notice = operationNotice(snapshot.repo.operation);
  if (notice) return `${notice.title}. ${notice.body}`;
  return "Source Control is read-only right now.";
}

/** The read-failure copy shared by Changes and History. */
export interface ReadFailureCopy {
  title: string;
  body: string;
  fix: string | null;
}

/**
 * The copy for an unavailable read. A local `git status` timeout is not a
 * network/authentication problem, so it keeps the service's own local guidance
 * and never surfaces `statusError.fix` (which is written for pushes/fetches
 * and mentions credentials). Other read failures keep their classified fix.
 */
export function readFailureCopy(
  snapshot: GitSnapshot | undefined,
  reason: GitUnavailableReason | undefined,
): ReadFailureCopy | null {
  const empty = emptyStateFor(snapshot, reason);
  if (!empty) return null;
  if (reason === "timeout") {
    return {
      title: empty.title,
      body: snapshot?.message ?? empty.body,
      fix: null,
    };
  }
  const body = snapshot?.statusError?.message ?? snapshot?.message ?? empty.body;
  const fix = reason === "status_failed" ? (snapshot?.statusError?.fix ?? null) : null;
  return { title: empty.title, body, fix };
}

/**
 * A destructive confirmation's binding: the exact project and snapshot object
 * it was opened against. A timestamp alone is not unique (two folders or two
 * updates can share one), and an operation can start and clear around it, so
 * the confirm callback revalidates this stamp against the live store instead of
 * trusting render-time state. Object identity is deliberate: any snapshot that
 * reaches the store invalidates an older confirmation, so an operation recovery
 * cannot silently re-arm one.
 */
export interface ConfirmationStamp {
  projectPath: string;
  fetchedAt: string;
  snapshot: GitSnapshot;
}

export function confirmationStamp(
  projectPath: string,
  snapshot: GitSnapshot | undefined,
): ConfirmationStamp | null {
  if (!snapshot) return null;
  return { projectPath, fetchedAt: snapshot.fetchedAt, snapshot };
}

export function confirmationStillValid(
  stamp: ConfirmationStamp | null,
  projectPath: string,
  snapshot: GitSnapshot | undefined,
): boolean {
  return (
    stamp !== null &&
    snapshot !== undefined &&
    stamp.projectPath === projectPath &&
    stamp.snapshot === snapshot &&
    stamp.fetchedAt === snapshot.fetchedAt &&
    !gitWritesBlocked(snapshot)
  );
}
