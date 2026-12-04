/**
 * The git service (git-checkpoint plan step 6).
 *
 * One object that turns "what does the rail need?" into a bounded number of git
 * invocations, and turns a validated `GitAction` into an argv. It owns the three
 * rules the rest of the app relies on:
 *
 *  1. **Snapshot assembly.** `snapshot()` is cheap, single-flight and memoised,
 *     so a poll and a double-click never run three `git status` at once.
 *  2. **Action dispatch.** Every action re-validates *membership* — a path must
 *     appear in the status the rail is looking at, a branch must exist — so a
 *     stale renderer cannot stage a file git no longer knows.
 *  3. **Failure as a value.** Nothing throws across the boundary: a failed
 *     action resolves to `{ ok: false, error }` with a classified code and a
 *     fix sentence, which is what the rail renders.
 *
 * Electron-free and filesystem-free (AGENTS rules 1-2): the last point needs an
 * OS trash for an untracked discard, so that arrives as an injected port.
 */

import {
  buildGitFailure,
  classifyGitFailure,
  gitUnavailableMessage,
  isSafeRepoPath,
  MAX_STATUS_PATHS,
  sanitizeBranchName,
  type GitAction,
  type GitActionResult,
  type GitCommitContext,
  type GitCommitEntry,
  type GitDiff,
  type GitLogRequest,
  type GitOperationError,
  type GitRepoInfo,
  type GitSnapshot,
  type GitUnavailableReason,
} from "../shared/git";
import {
  applyHunkPatch,
  DiffParseError,
  readCommitContext,
  readDiff,
  type DiffRequest,
} from "./diff";
import {
  gitOperationLabel,
  initRepository,
  probeOperation,
  readRepo,
  resolveGitDir,
  type GitMetadataProbe,
  type ReadRepoOptions,
  type RepoReadResult,
} from "./repo";
import {
  GIT_NETWORK_TIMEOUT_MS,
  GIT_STATUS_READ_TIMEOUT_MS,
  GIT_STATUS_TIMEOUT_MS,
  GIT_WRITE_TIMEOUT_MS,
  type GitResult,
  type GitRunner,
} from "./runner";
import { readStashes, readStatus } from "./status";
import {
  literalPathspec,
  probeConflictShape,
  probeUnmergedPaths,
  probeUnmergedTargets,
} from "./unmerged";
import { untrackedDiff, type UntrackedRead } from "./untracked";

// Kept as the service's public surface: the write preflight and the diff reader
// share these probes, and callers/tests import them from here.
export {
  probeConflictShape,
  probeUnmergedPaths,
  probeUnmergedTargets,
  type ConflictShapeProbeResult,
  type UnmergedProbeResult,
  type UnmergedTargetProbeResult,
} from "./unmerged";

/** Moves a file to the OS trash (never a bare delete). */
export interface TrashPort {
  /** Resolves true when the file was moved somewhere recoverable. */
  trash(absolutePath: string): Promise<boolean>;
}

export interface GitServiceDeps {
  runner: GitRunner;
  /** Injected folder probe for the availability reasons. */
  pathKind?: ReadRepoOptions["pathKind"];
  /**
   * Injected per-work-tree metadata probe for operation detection. Required:
   * a missing port must not silently opt writes out of the guard.
   */
  metadataProbe: GitMetadataProbe;
  /** Moves a discarded untracked file somewhere recoverable. */
  trash?: TrashPort;
  /**
   * Reads one untracked work-tree file for the full-file diff. Injected so the
   * engine never touches the filesystem; main passes the workspace reader.
   */
  readUntrackedFile?: (root: string, path: string) => Promise<UntrackedRead>;
  /**
   * Called immediately before a destructive action (discard, branch switch),
   * so the checkpoint service can take a `pre-op` snapshot. A throw aborts the
   * action: a safety snapshot that cannot be taken must not be skipped.
   */
  preOpSnapshot?: (projectPath: string, note: string) => Promise<void>;
  /** Injected clock, for the memo TTL and `fetchedAt`. */
  now?: () => number;
  /** How long a memoised snapshot is reused. */
  memoMs?: number;
}

/** One page of the commit log. The wire shape is `GitLogRequest` in shared. */
export type GitLogOptions = GitLogRequest;

export interface GitService {
  /** The rail's whole state for a folder. Never throws. */
  snapshot(projectPath: string, options?: { fresh?: boolean }): Promise<GitSnapshot>;
  /** One diff side, for the viewer. */
  diff(projectPath: string, request: DiffRequest): Promise<GitDiff>;
  /** One page of the commit log. */
  log(projectPath: string, options?: GitLogOptions): Promise<GitCommitEntry[]>;
  /**
   * HEAD's full commit message, for the amend box. Null when there is no commit
   * yet (or the folder is not a repository).
   */
  headMessage(projectPath: string): Promise<string | null>;
  /** Runs a validated action. */
  action(projectPath: string, action: GitAction): Promise<GitActionResult>;
  /** The branches a checkout menu can offer. */
  branches(projectPath: string): Promise<{ local: string[]; current: string | null }>;
  /**
   * The bounded staged-diff input for an AI commit message. A folder that is not
   * a repository resolves to a zeroed context with `branch: null`; nothing is
   * staged resolves to a zeroed `stat`/`patch` with the recent subjects intact.
   */
  commitContext(projectPath: string): Promise<GitCommitContext>;
  /** Drops every memoised snapshot (after a config change or a resume). */
  clearCache(): void;
}

/** How long an unchanged snapshot is reused; the poll interval is the real clock. */
export const DEFAULT_GIT_MEMO_MS = 1_000;

/** The outcome of a raw git call, already classified. */
function failed(result: GitResult): GitActionResult {
  return {
    ok: false,
    error: classifyGitFailure({
      stderr: result.stderr,
      code: result.code,
      missing: result.missing,
      timedOut: result.timedOut,
      durationMs: result.durationMs,
    }),
  };
}

function ok(message?: string): GitActionResult {
  return message === undefined ? { ok: true } : { ok: true, message };
}

/**
 * Classifies a failed `git status` read. A timed-out child and an overflowed
 * stdout can both leave exit code 0, so each is checked before the stderr/text
 * classifier; neither may be reported as a successful clean tree.
 */
function classifyStatusReadFailure(status: {
  stderr: string;
  code: number;
  missing: boolean;
  timedOut: boolean;
  stdoutTruncated: boolean;
  durationMs: number;
}): GitOperationError {
  if (status.timedOut) {
    return classifyGitFailure({ timedOut: true, durationMs: status.durationMs });
  }
  if (status.stdoutTruncated) {
    return buildGitFailure(
      "unknown",
      "git status output was truncated before the working tree could be read.",
    );
  }
  return classifyGitFailure({
    stderr: status.stderr,
    code: status.code,
    missing: status.missing,
    durationMs: status.durationMs,
  });
}

/** True only when git positively said this folder is not a repository. */
function isConfirmedNotARepo(repo: RepoReadResult): boolean {
  return repo.reason === "not_a_repo" && /not a git repository/i.test(repo.detail ?? "");
}

/** The action failure for a folder git cannot serve (old outward wording). */
function unavailableActionError(reason: GitUnavailableReason | undefined): GitOperationError {
  if (reason === "git_missing") {
    return {
      code: "git_missing",
      message: gitUnavailableMessage("git_missing"),
      recoverable: false,
    };
  }
  if (reason === "timeout") {
    return buildGitFailure("timeout", gitUnavailableMessage("timeout"));
  }
  return {
    code: "not_a_repo",
    message: gitUnavailableMessage(reason ?? "not_a_repo"),
    recoverable: false,
  };
}

/**
 * A discovery failure that is not positive proof of a plain folder. Permission,
 * unsafe-ownership and other rev-parse failures must not be reported as "not a
 * repository", because that would make `init` look like the right action.
 */
function discoveryActionError(repo: RepoReadResult): GitOperationError {
  if (repo.reason === "not_a_repo" && !isConfirmedNotARepo(repo)) {
    const classified = classifyGitFailure({ stderr: repo.detail, code: 128 });
    return {
      ...classified,
      message: repo.detail ?? classified.message,
      recoverable: true,
    };
  }
  return unavailableActionError(repo.reason);
}

/* The bounded unmerged-index probes live in `./unmerged` so the diff reader can
 * share them without importing this module; they are re-exported above. */

/** The failure for an ordinary action that names an unmerged path. */
function unmergedTargetFailure(path: string): GitOperationError {
  return buildGitFailure("conflict", `${path} has unresolved conflicts.`);
}

/** The failure for an action that requires a clean (mergeable) index. */
function unmergedIndexFailure(path: string): GitOperationError {
  return buildGitFailure(
    "conflict",
    path ? `The index has unresolved conflicts (${path}).` : "The index has unresolved conflicts.",
  );
}

/** The one probe failure the preflights share, never an empty-index claim. */
function unmergedProbeFailure(probe: { error?: GitOperationError }): GitOperationError {
  return (
    probe.error ??
    buildGitFailure(
      "unknown",
      "Could not verify the index for unresolved conflicts. Writes are disabled until it can be read.",
    )
  );
}

/** The failure for an explicit conflict action whose target was resolved. */
function staleConflictFailure(path: string): GitOperationError {
  return {
    code: "pathspec",
    message: `${path} is no longer unmerged.`,
    fix: "Refresh the rail and check the file before staging it.",
    recoverable: true,
  };
}

/** The failure for a conflict target that now covers more than that one path. */
function conflictShapeFailure(path: string): GitOperationError {
  return {
    code: "pathspec",
    message: `${path} is no longer a single work-tree file.`,
    fix: "Resolve and stage it from a terminal; the app will not broaden a conflict stage to other paths.",
    recoverable: false,
  };
}

interface MemoEntry {
  snapshot: GitSnapshot;
  at: number;
}

export function createGitService(deps: GitServiceDeps): GitService {
  const now = deps.now ?? ((): number => Date.now());
  const memoMs = deps.memoMs ?? DEFAULT_GIT_MEMO_MS;

  /** Finished snapshots, keyed by project path. */
  const memo = new Map<string, MemoEntry>();
  /** In-flight snapshots, so concurrent callers share one read. */
  const inFlight = new Map<string, Promise<GitSnapshot>>();
  /** One mutating action at a time per repository, so two clicks cannot interleave. */
  const actionQueue = new Map<string, Promise<unknown>>();

  /** The injected folder probe is the only discovery option that needs wiring. */
  const repoOptions = (): ReadRepoOptions => (deps.pathKind ? { pathKind: deps.pathKind } : {});

  const readSnapshot = async (projectPath: string): Promise<GitSnapshot> => {
    const fetchedAt = new Date(now()).toISOString();
    const repo = await readRepo(deps.runner, projectPath, repoOptions());
    if (!repo.available || !repo.repo) {
      return {
        projectPath,
        available: false,
        reason: repo.reason ?? "not_a_repo",
        message: gitUnavailableMessage(repo.reason ?? "not_a_repo"),
        staged: [],
        changed: [],
        conflicts: [],
        conflictCount: 0,
        truncated: false,
        totalChanged: 0,
        stashes: [],
        fetchedAt,
      };
    }

    const root = repo.repo.root;
    // Reads stay available during a merge/rebase/cherry-pick/revert: the marker
    // only labels the snapshot. The engine's action guard is what refuses writes.
    const operation = await probeOperation(deps.metadataProbe, repo.gitDir ?? null);
    const repoWithOperation: GitRepoInfo = { ...repo.repo, operation };

    // `status` is the only read that must succeed; stashes are a nicety.
    const status = await readStatus(deps.runner, root, {
      timeoutMs: GIT_STATUS_READ_TIMEOUT_MS,
    });
    if (!status.ok) {
      // A repository that `rev-parse` accepted but `status` refused (a lock, a
      // half-written index, a timeout or a truncated stream) is reported as
      // unavailable with an honest classified failure.
      const error = classifyStatusReadFailure(status);
      // A timeout is not "not a repository": the folder was accepted by
      // `rev-parse`. Reporting it as one would also offer the rail's Initialize
      // button, which is the wrong action for a repository that merely ran slow.
      // Every other real read failure keeps its own reason so the rail can offer
      // a refresh and never Initialize.
      const reason: GitUnavailableReason =
        error.code === "git_missing"
          ? "git_missing"
          : error.code === "timeout"
            ? "timeout"
            : "status_failed";
      const budgetSeconds = Math.max(1, Math.round(GIT_STATUS_READ_TIMEOUT_MS / 1000));
      const message =
        error.code === "timeout"
          ? `git did not answer within ${budgetSeconds} s. The folder may be very large, or another git process may be holding the index. Try again, or use a terminal for this repository.`
          : error.fix
            ? `${error.message} ${error.fix}`
            : error.message;
      return {
        projectPath,
        available: false,
        reason,
        message,
        statusError: error,
        staged: [],
        changed: [],
        conflicts: [],
        conflictCount: 0,
        truncated: false,
        totalChanged: 0,
        stashes: [],
        fetchedAt,
      };
    }

    const stashes = await readStashes(deps.runner, root, { timeoutMs: GIT_STATUS_TIMEOUT_MS });

    // `branch.ab` is only present when the branch has an upstream; prefer it
    // over the `rev-list` probe because it is the same answer for free.
    const repoWithCounts =
      status.branch && status.branch.head === repo.repo.branch
        ? { ...repoWithOperation, ahead: status.branch.ahead, behind: status.branch.behind }
        : repoWithOperation;

    return {
      projectPath,
      available: true,
      repo: repoWithCounts,
      staged: status.staged.slice(0, MAX_STATUS_PATHS),
      changed: status.changed.slice(0, MAX_STATUS_PATHS),
      conflicts: status.conflicts.slice(0, MAX_STATUS_PATHS),
      conflictCount: status.conflictCount,
      truncated: status.truncated,
      totalChanged: status.total,
      stashes,
      fetchedAt,
    };
  };

  const snapshot = async (
    projectPath: string,
    options: { fresh?: boolean } = {},
  ): Promise<GitSnapshot> => {
    const cached = memo.get(projectPath);
    if (!options.fresh && cached && now() - cached.at < memoMs) return cached.snapshot;

    const running = inFlight.get(projectPath);
    if (running) return running;

    const promise = readSnapshot(projectPath)
      .catch((error: unknown): GitSnapshot => {
        // An unexpected throw is a read failure, not proof of a plain folder:
        // offering Initialize here would be the wrong action.
        const message = error instanceof Error ? error.message : String(error);
        return {
          projectPath,
          available: false,
          reason: "status_failed",
          message,
          statusError: {
            code: "unknown",
            message,
            fix: "Refresh Source Control and try again.",
            recoverable: true,
          },
          staged: [],
          changed: [],
          conflicts: [],
          conflictCount: 0,
          truncated: false,
          totalChanged: 0,
          stashes: [],
          fetchedAt: new Date(now()).toISOString(),
        };
      })
      .then((result) => {
        memo.set(projectPath, { snapshot: result, at: now() });
        inFlight.delete(projectPath);
        return result;
      });
    inFlight.set(projectPath, promise);
    return promise;
  };

  /** Runs one action under a per-project lock and invalidates the memo. */
  const runExclusive = async <T>(projectPath: string, work: () => Promise<T>): Promise<T> => {
    const previous = actionQueue.get(projectPath) ?? Promise.resolve();
    const next = previous.then(work, work);
    // The queue only needs ordering, not the value; swallow a rejection so the
    // next action is not blocked by a failed one.
    actionQueue.set(
      projectPath,
      next.catch(() => undefined),
    );
    try {
      return await next;
    } finally {
      memo.delete(projectPath);
    }
  };

  /**
   * The paths an action may touch: exactly what the last status reported,
   * including unmerged paths so a conflict target is distinguished from a
   * vanished one. A failed read is reported as itself, never as "unchanged".
   */
  const knownPaths = async (
    root: string,
  ): Promise<{ paths: Set<string>; error: GitOperationError | null }> => {
    const status = await readStatus(deps.runner, root, {
      timeoutMs: GIT_STATUS_READ_TIMEOUT_MS,
    });
    if (!status.ok) {
      return {
        paths: new Set(),
        error: classifyStatusReadFailure(status),
      };
    }
    const paths = new Set<string>();
    for (const entry of [...status.staged, ...status.changed, ...status.conflicts]) {
      paths.add(entry.path);
    }
    return { paths, error: null };
  };

  const requireKnownPaths = async (
    root: string,
    paths: readonly string[],
  ): Promise<GitOperationError | null> => {
    const known = await knownPaths(root);
    if (known.error) return known.error;
    const unknown = paths.filter((path) => !known.paths.has(path));
    if (unknown.length === 0) return null;
    return {
      code: "pathspec",
      message: `${unknown[0]} is not a changed file any more.`,
      fix: "Refresh the rail and try again.",
      recoverable: true,
    };
  };

  /**
   * Refuses a file target that is (or contains) an unmerged path. The query is
   * narrow and literal: git answers for exactly these targets (plus any
   * descendants, which a literal directory pathspec still matches), so a name
   * beyond the display cap or unsafe to show cannot hide a conflict.
   */
  const requireNoConflictTargets = async (
    root: string,
    paths: readonly string[],
  ): Promise<GitOperationError | null> => {
    const probe = await probeUnmergedTargets(deps.runner, root, paths);
    if (probe.error) return unmergedProbeFailure(probe);
    if (probe.paths.length === 0) return null;
    const display = probe.paths.find((path) => isSafeRepoPath(path));
    return display ? unmergedTargetFailure(display) : unmergedIndexFailure("");
  };

  /**
   * Refuses any write that needs a mergeable index. Presence comes from the
   * whole-index read, so a conflict path the IPC cannot display still blocks a
   * commit or a hunk.
   */
  const requireNoUnmerged = async (root: string): Promise<GitOperationError | null> => {
    const probe = await probeUnmergedPaths(deps.runner, root);
    if (probe.error) return unmergedProbeFailure(probe);
    if (!probe.present) return null;
    const display = probe.paths.values().next().value as string | undefined;
    return unmergedIndexFailure(display ?? "");
  };

  /**
   * An explicit conflict stage needs the live index to still name this exact
   * path, and only this path. Anything else is a stale/resolved target or a
   * pathspec that widened to a directory, never an ordinary stage.
   */
  const requireUnmergedExact = async (
    root: string,
    path: string,
  ): Promise<GitOperationError | null> => {
    const probe = await probeUnmergedTargets(deps.runner, root, [path]);
    if (probe.error) return unmergedProbeFailure(probe);
    if (probe.distinctOverflowed) return conflictShapeFailure(path);
    if (probe.paths.length === 0) return staleConflictFailure(path);
    return probe.paths.every((matched) => matched === path) ? null : conflictShapeFailure(path);
  };

  /**
   * Proves the work-tree path is still just the target, not a directory that
   * replaced it. `git add` recurses into a directory, so a widened stage must
   * be refused before any write.
   */
  const requireConflictShape = async (
    root: string,
    path: string,
  ): Promise<GitOperationError | null> => {
    const probe = await probeConflictShape(deps.runner, root, path);
    if (probe.error) return unmergedProbeFailure(probe);
    if (probe.overflowed) return conflictShapeFailure(path);
    if (probe.paths.length === 0) return staleConflictFailure(path);
    return probe.paths.every((matched) => matched === path) ? null : conflictShapeFailure(path);
  };

  /**
   * The one write policy: look for a per-worktree operation marker right now.
   * A confirmed marker blocks with `operation_in_progress`; an unreadable Git
   * directory or marker metadata blocks with `operation_check_failed`. Only the
   * write path fails closed on `unknown` — reads stay usable.
   */
  const guardOperation = async (gitDir: string | null): Promise<GitOperationError | null> => {
    const operation = await probeOperation(deps.metadataProbe, gitDir);
    if (operation === null) return null;
    if (operation === "unknown") {
      return buildGitFailure(
        "operation_check_failed",
        "Could not verify whether a Git operation is in progress. Writes are disabled until the repository can be checked.",
      );
    }
    return buildGitFailure(
      "operation_in_progress",
      `${gitOperationLabel(operation)} is in progress.`,
    );
  };

  const dispatch = async (
    root: string,
    gitDir: string | null,
    action: GitAction,
  ): Promise<GitActionResult> => {
    switch (action.kind) {
      case "stage": {
        const stale = await requireKnownPaths(root, action.paths);
        if (stale) return { ok: false, error: stale };
        // Ordinary bulk/row staging never stages an unmerged path (or a folder
        // that contains one); that is the explicit conflict action's job.
        const conflict = await requireNoConflictTargets(root, action.paths);
        if (conflict) return { ok: false, error: conflict };
        // The live unmerged read above is the final Git preflight. Check the
        // operation immediately before the write, not before that read: an
        // operation can begin while the read is in flight.
        const blocked = await guardOperation(gitDir);
        if (blocked) return { ok: false, error: blocked };
        const result = await deps.runner.run(
          root,
          ["add", "--", ...action.paths.map(literalPathspec)],
          { timeoutMs: GIT_WRITE_TIMEOUT_MS },
        );
        if (result.code !== 0 || result.missing) {
          return failed(result);
        }
        return ok(
          action.paths.length === 1
            ? `Staged ${action.paths[0]}.`
            : `Staged ${action.paths.length} files.`,
        );
      }

      case "unstage": {
        // Unstaging a conflict would rewrite the index stages the user has to
        // resolve, so a path-targeted unstage refuses one before any write.
        const conflict = await requireNoConflictTargets(root, action.paths);
        if (conflict) return { ok: false, error: conflict };
        // The conflict read is the final preflight before the first write.
        const blocked = await guardOperation(gitDir);
        if (blocked) return { ok: false, error: blocked };
        // `restore --staged` keeps the work tree; `reset` would too, but its
        // form depends on whether HEAD exists.
        const result = await deps.runner.run(
          root,
          ["restore", "--staged", "--", ...action.paths.map(literalPathspec)],
          { timeoutMs: GIT_WRITE_TIMEOUT_MS },
        );
        if (result.code === 0 && !result.missing) {
          return ok(
            action.paths.length === 1
              ? `Unstaged ${action.paths[0]}.`
              : `Unstaged ${action.paths.length} files.`,
          );
        }
        // An empty repository has no HEAD to restore from; fall back to reset.
        // Both the operation and a stash conflict can appear while the restore
        // was awaited. Revalidate the unmerged targets first, then check the
        // operation immediately before the fallback write.
        const fallbackConflict = await requireNoConflictTargets(root, action.paths);
        if (fallbackConflict) return { ok: false, error: fallbackConflict };
        const blockedFallback = await guardOperation(gitDir);
        if (blockedFallback) return { ok: false, error: blockedFallback };
        const fallback = await deps.runner.run(
          root,
          ["reset", "--", ...action.paths.map(literalPathspec)],
          { timeoutMs: GIT_WRITE_TIMEOUT_MS },
        );
        if (fallback.code !== 0 || fallback.missing) {
          return failed({
            ...result,
            stderr: result.stderr || fallback.stderr,
            code: result.code || fallback.code,
            missing: result.missing || fallback.missing,
            timedOut: result.timedOut || fallback.timedOut,
          });
        }
        return ok();
      }

      case "stage-hunk":
      case "unstage-hunk": {
        // A hunk patch cannot carry a three-way conflict resolution. Refuse the
        // live unmerged index rather than advertising an action git would fail.
        const unmerged = await requireNoUnmerged(root);
        if (unmerged) return { ok: false, error: unmerged };
        // The unmerged read is the final Git preflight; check the operation
        // immediately before the apply.
        const blocked = await guardOperation(gitDir);
        if (blocked) return { ok: false, error: blocked };
        const applied = await applyHunkPatch(deps.runner, root, action.patch, {
          reverse: action.kind === "unstage-hunk",
        });
        if (!applied.ok) {
          return {
            ok: false,
            error: classifyGitFailure({ stderr: applied.stderr, code: 1 }),
          };
        }
        return ok(action.kind === "stage-hunk" ? "Staged one hunk." : "Unstaged one hunk.");
      }

      case "discard": {
        // Check the path target before the safety snapshot and before anything
        // touches the index, the work tree or the OS trash.
        const conflict = await requireNoConflictTargets(root, action.paths);
        if (conflict) return { ok: false, error: conflict };
        if (deps.preOpSnapshot) {
          await deps.preOpSnapshot(root, `discard ${action.paths.length} file(s)`);
        }
        // A safety snapshot can take a while. Recheck the unmerged targets, then
        // the operation, immediately before the destructive checkout/trash: a
        // stash conflict can appear without any operation marker.
        const afterSnapshot = await requireNoConflictTargets(root, action.paths);
        if (afterSnapshot) return { ok: false, error: afterSnapshot };
        const blocked = await guardOperation(gitDir);
        if (blocked) return { ok: false, error: blocked };
        const tracked = action.untracked ? [] : action.paths;
        const untracked = action.untracked ? action.paths : [];
        if (tracked.length > 0) {
          const result = await deps.runner.run(
            root,
            ["checkout", "--", ...tracked.map(literalPathspec)],
            { timeoutMs: GIT_WRITE_TIMEOUT_MS },
          );
          if (result.code !== 0 || result.missing) {
            return failed(result);
          }
        }
        if (untracked.length > 0) {
          if (!deps.trash) {
            return {
              ok: false,
              error: {
                code: "unknown",
                message:
                  "Discarding an untracked file needs the OS trash, which is unavailable here.",
                recoverable: false,
              },
            };
          }
          const refused: string[] = [];
          for (const path of untracked) {
            // Each earlier trash move was awaited; revalidate the target, then
            // check the operation immediately before the next destructive write.
            const conflictNow = await requireNoConflictTargets(root, [path]);
            if (conflictNow) return { ok: false, error: conflictNow };
            const blocked = await guardOperation(gitDir);
            if (blocked) return { ok: false, error: blocked };
            const moved = await deps.trash.trash(joinPath(root, path));
            if (!moved) refused.push(path);
          }
          if (refused.length > 0) {
            return {
              ok: false,
              error: {
                code: "permission",
                message: `Could not move ${refused[0]} to the trash.`,
                fix: "Delete it yourself, or check the folder's permissions.",
                recoverable: false,
              },
            };
          }
        }
        return ok(
          action.untracked
            ? `Moved ${action.paths.length} untracked file(s) to the trash.`
            : `Discarded changes in ${action.paths.length} file(s).`,
        );
      }

      case "commit": {
        const identity = await ensureIdentity(deps.runner, root);
        if (identity) return { ok: false, error: identity };
        // An unmerged index cannot be committed (not even amended), regardless
        // of what the capped snapshot still shows. This is the live check.
        const unmerged = await requireNoUnmerged(root);
        if (unmerged) return { ok: false, error: unmerged };
        // The live unmerged read is the final Git preflight; check the operation
        // immediately before committing.
        const blocked = await guardOperation(gitDir);
        if (blocked) return { ok: false, error: blocked };
        // `-F -` keeps the message byte-exact (no shell quoting, no `-m`
        // concatenation), and `--no-verify` is deliberately *not* passed: the
        // user's hooks are their own.
        const args = ["commit", "-F", "-", ...(action.amend ? ["--amend"] : [])];
        const result = await deps.runner.run(root, args, {
          input: action.message,
          timeoutMs: GIT_WRITE_TIMEOUT_MS,
        });
        if (result.code !== 0 || result.missing) {
          return failed({ ...result, stderr: result.stderr || result.stdout });
        }
        const firstLine = action.message.split("\n")[0] ?? "";
        return ok(action.amend ? "Amended the last commit." : `Committed: ${firstLine}`);
      }

      case "stage-conflict": {
        // Only a deliberate action can reach here. Prove the pathspec cannot
        // widen, then confirm the exact path is still unmerged, and only then
        // check the operation: one of these reads is the final Git preflight.
        const shape = await requireConflictShape(root, action.path);
        if (shape) return { ok: false, error: shape };
        const stale = await requireUnmergedExact(root, action.path);
        if (stale) return { ok: false, error: stale };
        const blocked = await guardOperation(gitDir);
        if (blocked) return { ok: false, error: blocked };
        const result = await deps.runner.run(root, ["add", "--", literalPathspec(action.path)], {
          timeoutMs: GIT_WRITE_TIMEOUT_MS,
        });
        if (result.code !== 0 || result.missing) return failed(result);
        return ok(`Staged the resolution of ${action.path}.`);
      }

      case "set-identity": {
        // Repository-local only: the user's global config is theirs.
        for (const [key, value] of [
          ["user.name", action.name],
          ["user.email", action.email],
        ] as const) {
          const result = await deps.runner.run(root, ["config", "--local", key, value], {
            timeoutMs: GIT_WRITE_TIMEOUT_MS,
          });
          if (result.code !== 0 || result.missing) {
            return failed(result);
          }
        }
        return ok(`This repository now commits as ${action.name} <${action.email}>.`);
      }

      case "stash-push": {
        const args = ["stash", "push"];
        if (action.message) args.push("-m", action.message);
        const result = await deps.runner.run(root, args, { timeoutMs: GIT_WRITE_TIMEOUT_MS });
        if (result.code !== 0 || result.missing) {
          // "No local changes to save" exits 0 in modern git; a real failure is
          // anything else.
          return failed(result);
        }
        return ok("Stashed the working tree.");
      }

      case "stash-pop":
      case "stash-drop": {
        const result = await deps.runner.run(
          root,
          ["stash", action.kind === "stash-pop" ? "pop" : "drop", `stash@{${action.index}}`],
          { timeoutMs: GIT_WRITE_TIMEOUT_MS },
        );
        if (result.code !== 0 || result.missing) {
          return failed(result);
        }
        return ok(action.kind === "stash-pop" ? "Restored the stash." : "Dropped the stash.");
      }

      case "checkout-branch": {
        const branch = sanitizeBranchName(action.branch);
        if (!branch) {
          return {
            ok: false,
            error: {
              code: "bad_request",
              message: "That is not a valid branch name.",
              recoverable: false,
            },
          };
        }
        if (deps.preOpSnapshot) await deps.preOpSnapshot(root, `switch to ${branch}`);
        // The snapshot is an awaited preflight; do not switch after a marker
        // appeared while it was being taken.
        const blocked = await guardOperation(gitDir);
        if (blocked) return { ok: false, error: blocked };
        const result = await deps.runner.run(root, ["switch", branch], {
          timeoutMs: GIT_WRITE_TIMEOUT_MS,
        });
        if (result.code !== 0 || result.missing) {
          return failed(result);
        }
        return ok(`Switched to ${branch}.`);
      }

      case "create-branch": {
        const branch = sanitizeBranchName(action.branch);
        if (!branch) {
          return {
            ok: false,
            error: {
              code: "bad_request",
              message: "That is not a valid branch name.",
              recoverable: false,
            },
          };
        }
        const result = await deps.runner.run(root, ["switch", "-c", branch], {
          timeoutMs: GIT_WRITE_TIMEOUT_MS,
        });
        if (result.code !== 0 || result.missing) {
          return failed(result);
        }
        return ok(`Created and switched to ${branch}.`);
      }

      case "fetch": {
        const args = ["fetch", ...(action.remote ? [action.remote] : [])];
        const result = await deps.runner.run(root, args, { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
        if (result.code !== 0 || result.missing) {
          return failed(result);
        }
        return ok("Fetched.");
      }

      case "pull": {
        const result = await deps.runner.run(root, ["pull", "--no-edit"], {
          timeoutMs: GIT_NETWORK_TIMEOUT_MS,
          env: { GIT_EDITOR: ":" },
        });
        if (result.code !== 0 || result.missing) {
          return failed(result);
        }
        return ok("Pulled.");
      }

      case "push": {
        const result = await deps.runner.run(root, ["push"], { timeoutMs: GIT_NETWORK_TIMEOUT_MS });
        if (result.code === 0 && !result.missing) return ok("Pushed.");
        const failure = classifyGitFailure({
          stderr: result.stderr,
          code: result.code,
          timedOut: result.timedOut,
          durationMs: result.durationMs,
        });
        // The very first push of a new branch has no upstream; git says so and
        // the fix is a single well-known flag, so offer it rather than making the
        // user read a wall of hint text.
        if (failure.code === "no_upstream") {
          const repo = await readRepo(deps.runner, root);
          const branch = repo.repo?.branch;
          const remote = repo.repo?.remotes[0] ?? "origin";
          if (branch) {
            // The first push and the branch lookup were awaited; check right
            // before issuing the second write.
            const blocked = await guardOperation(gitDir);
            if (blocked) return { ok: false, error: blocked };
            const pushed = await deps.runner.run(root, ["push", "--set-upstream", remote, branch], {
              timeoutMs: GIT_NETWORK_TIMEOUT_MS,
            });
            if (pushed.code === 0 && !pushed.missing) {
              return ok(`Pushed ${branch} to ${remote} and set the upstream.`);
            }
            // The retry is the actionable failure now: reporting the original
            // `no_upstream` again would tell the user to do what just failed.
            const retry = classifyGitFailure({
              stderr: pushed.stderr,
              code: pushed.code,
              missing: pushed.missing,
              timedOut: pushed.timedOut,
              durationMs: pushed.durationMs,
            });
            if (retry.code !== "unknown") return { ok: false, error: retry };
          }
        }
        return { ok: false, error: failure };
      }

      case "init": {
        const created = await initRepository(deps.runner, root);
        if (!created.ok) {
          return {
            ok: false,
            error: { code: "unknown", message: created.message, recoverable: false },
          };
        }
        return ok("Initialised a repository here.");
      }

      default: {
        // Exhaustiveness: adding a `GitAction` variant fails this assignment.
        const exhaustive: never = action;
        return {
          ok: false,
          error: {
            code: "bad_request",
            message: `Unsupported git action: ${JSON.stringify(exhaustive)}`,
            recoverable: false,
          },
        };
      }
    }
  };

  return {
    snapshot,

    async diff(projectPath, request) {
      const repo = await readRepo(deps.runner, projectPath, repoOptions());
      if (!repo.available || !repo.repo) {
        return { scope: "working" as const, files: [], tooLarge: false, truncated: false };
      }
      if (request.untracked) {
        if (!request.path) throw new DiffParseError("git: an untracked diff needs a path");
        if (!deps.readUntrackedFile) {
          throw new DiffParseError("Untracked files cannot be read here.");
        }
        return untrackedDiff(
          request.path,
          await deps.readUntrackedFile(repo.repo.root, request.path),
        );
      }
      return readDiff(deps.runner, repo.repo.root, request);
    },

    async log(projectPath, options = {}) {
      const repo = await readRepo(deps.runner, projectPath, repoOptions());
      if (!repo.available || !repo.repo) return [];
      const limit = Math.max(1, Math.min(100, Math.floor(options.limit ?? 30)));
      const skip = Math.max(0, Math.floor(options.skip ?? 0));
      return readLog(deps.runner, repo.repo.root, { limit, skip, path: options.path });
    },

    async headMessage(projectPath) {
      const repo = await readRepo(deps.runner, projectPath, repoOptions());
      if (!repo.available || !repo.repo) return null;
      return readHeadMessage(deps.runner, repo.repo.root);
    },

    async action(projectPath, action) {
      const repo = await readRepo(deps.runner, projectPath, repoOptions());
      const root = repo.repo?.root ?? repo.root;
      if (!root) {
        // `init` needs positive proof of a plain folder both before and inside
        // the queue. A permission/ownership failure is not evidence to init.
        if (action.kind === "init" && isConfirmedNotARepo(repo)) {
          return runExclusive(projectPath, async () => {
            const rechecked = await readRepo(deps.runner, projectPath, repoOptions());
            const recheckedRoot = rechecked.repo?.root ?? rechecked.root;
            if (recheckedRoot) {
              // Do not act on a stale plain-folder decision under the wrong
              // queue; the repository may live at an ancestor root.
              return {
                ok: false,
                error: {
                  code: "unknown",
                  message:
                    "A Git repository appeared here while initializing. Refresh Source Control and try again.",
                  fix: "Refresh Source Control and retry.",
                  recoverable: true,
                },
              };
            }
            if (isConfirmedNotARepo(rechecked)) {
              return dispatch(projectPath, null, action);
            }
            return { ok: false, error: discoveryActionError(rechecked) };
          });
        }
        return { ok: false, error: discoveryActionError(repo) };
      }
      return runExclusive(root, async () => {
        // Resolve the per-worktree Git directory fresh inside the queue. The
        // discovery result's display `gitDir` may be a root fallback and must
        // never be used as a metadata directory.
        const gitDir = await resolveGitDir(deps.runner, root);
        // The guard lives inside the canonical-root queue and runs before
        // dispatch or any checkpoint/trash hook.
        const blocked = await guardOperation(gitDir);
        if (blocked) return { ok: false, error: blocked };
        return dispatch(root, gitDir, action);
      });
    },

    async commitContext(projectPath) {
      const repo = await readRepo(deps.runner, projectPath, repoOptions());
      if (!repo.available || !repo.repo) {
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
      const context = await readCommitContext(deps.runner, repo.repo.root);
      return { projectPath, branch: repo.repo.branch ?? null, ...context };
    },

    async branches(projectPath) {
      const repo = await readRepo(deps.runner, projectPath, repoOptions());
      if (!repo.available || !repo.repo) return { local: [], current: null };
      const result = await deps.runner.run(
        repo.repo.root,
        ["for-each-ref", "--format=%(refname:short)", "refs/heads"],
        { timeoutMs: GIT_STATUS_TIMEOUT_MS },
      );
      const local =
        result.code === 0
          ? result.stdout
              .split(/\r?\n/)
              .map((entry) => entry.trim())
              .filter((entry) => entry.length > 0)
              .sort((left, right) => left.localeCompare(right))
          : [];
      return { local, current: repo.repo.branch };
    },

    clearCache() {
      memo.clear();
      inFlight.clear();
    },
  };
}

/** Joins a repo-relative path onto the work-tree root, POSIX-style. */
function joinPath(root: string, relative: string): string {
  const separator = root.includes("\\") && !root.includes("/") ? "\\" : "/";
  const base = root.replace(/[\\/]+$/, "");
  return `${base}${separator}${relative.split("/").join(separator)}`;
}

/**
 * The commit identity check. Returns a failure when the repository has none, so
 * `commit` can say "set your name and email" instead of letting git print a
 * seven-line hint.
 */
async function ensureIdentity(runner: GitRunner, root: string): Promise<GitOperationError | null> {
  const [name, email] = await Promise.all([
    runner.run(root, ["config", "--get", "user.name"], { timeoutMs: GIT_STATUS_TIMEOUT_MS }),
    runner.run(root, ["config", "--get", "user.email"], { timeoutMs: GIT_STATUS_TIMEOUT_MS }),
  ]);
  if (name.code === 0 && email.code === 0 && name.stdout.trim() && email.stdout.trim()) {
    return null;
  }
  return {
    code: "no_identity",
    message: "This repository has no commit identity (user.name / user.email).",
    fix: "Set your name and email in the commit box, or run git config --global user.name/user.email.",
    recoverable: true,
  };
}

/**
 * HEAD's complete commit message (subject and body), or null when there is no
 * commit yet. `%B` is the raw message, which is exactly what `--amend -F -`
 * needs: prefilling from the log's subject would silently drop a body.
 */
export async function readHeadMessage(runner: GitRunner, root: string): Promise<string | null> {
  const result = await runner.run(root, ["show", "-s", "--format=%B", "HEAD"], {
    timeoutMs: GIT_STATUS_TIMEOUT_MS,
  });
  if (result.code !== 0 || result.missing) return null;
  const text = result.stdout.replace(/\s+$/, "");
  return text.length > 0 ? text : null;
}

/** `git log` in a format the parser can trust, bounded and path-aware. */
export async function readLog(
  runner: GitRunner,
  root: string,
  options: { limit: number; skip: number; path?: string },
): Promise<GitCommitEntry[]> {
  // `%x00` between fields, `%x1e` between records: neither can occur in a
  // subject or a body, and both survive a subject that contains a pipe or a tab.
  // `%b` is last so an unexpected NUL in a body can only truncate that body, not
  // shift the fields before it.
  const format = "%H%x00%h%x00%s%x00%an%x00%ct%x00%D%x00%b";
  const args = [
    "log",
    `--max-count=${options.limit}`,
    `--skip=${options.skip}`,
    "--no-color",
    `--format=${format}%x1e`,
  ];
  if (options.path) args.push("--", options.path);
  const result = await runner.run(root, args, { timeoutMs: GIT_STATUS_TIMEOUT_MS });
  if (result.code !== 0 || result.missing) return [];

  const entries: GitCommitEntry[] = [];
  for (const record of result.stdout.split("\u001e")) {
    const trimmed = record.replace(/^\r?\n/, "");
    if (trimmed.length === 0) continue;
    const [sha = "", shortSha = "", subject = "", author = "", seconds = "", refs = "", body = ""] =
      trimmed.split("\u0000");
    if (!/^[0-9a-f]{40}$/.test(sha)) continue;
    const at = Number.parseInt(seconds, 10);
    entries.push({
      sha,
      shortSha,
      subject,
      body: body.replace(/\s+$/, ""),
      author,
      at: Number.isFinite(at) ? at * 1000 : 0,
      refs: parseRefs(refs),
      head: isHeadDecoration(refs),
    });
  }
  return entries;
}

/**
 * `%D` gives `HEAD -> main, origin/main, tag: v1.0`. The rail only needs the
 * branch/tag names, and `HEAD ->` is noise it reconstructs from `head`.
 */
function parseRefs(value: string): string[] {
  if (value.trim().length === 0) return [];
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && entry !== "HEAD")
    .map((entry) => entry.replace(/^HEAD -> /, ""))
    .map((entry) => entry.replace(/^tag: /, ""))
    .slice(0, 12);
}

/**
 * True when `%D` marks this commit as HEAD. Both forms occur: `HEAD` alone on an
 * unborn branch's tip-less log, and `HEAD -> main` when the branch is emitted.
 */
function isHeadDecoration(value: string): boolean {
  return /(?:^|,\s*)HEAD(?:\s*->|,|$)/.test(value);
}
