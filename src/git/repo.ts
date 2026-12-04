/**
 * Repository discovery and identity (git-checkpoint plan step 3).
 *
 * Answers the one question the rail asks before anything else: *is this folder
 * a work tree, and what does git say about it?* Every failure is a named reason
 * (`git_missing`, `not_a_repo`, `bare_repo`, `no_folder`), never an exception,
 * because "not a git repository" is a normal state for an Office folder and the
 * rail has a first-class empty state for it.
 *
 * The probes are deliberately few and cheap: `rev-parse` for the layout,
 * `symbolic-ref`/`rev-parse --short HEAD` for the head, `rev-list --count` for
 * the upstream divergence, and two `config --get` calls for the identity. All
 * of them are bounded by the runner's timeouts.
 */

import type {
  GitIdentity,
  GitRepoInfo,
  GitRepoOperation,
  GitUnavailableReason,
} from "../shared/git";
import type { GitResult, GitRunner } from "./runner";
import { GIT_STATUS_TIMEOUT_MS } from "./runner";

/** One probe's outcome, so the caller can tell "no answer" from "empty answer". */
export interface RepoProbe {
  root: string;
  gitDir: string;
}

/** The kind of filesystem entry an injected metadata probe observed. */
export type GitMetadataKind = "file" | "directory" | "other";

/**
 * Injected per-work-tree metadata probe. Resolves the entry kind, or `null` when
 * the path is confirmed absent. A permission or I/O failure rejects, and the
 * operation probe turns that into `unknown` instead of dropping it or inventing
 * a marker. Main supplies the only `stat`-backed adapter; the engine stays
 * filesystem-free (AGENTS rule 2).
 */
export type GitMetadataProbe = (target: string) => Promise<GitMetadataKind | null>;

export interface RepoReadResult {
  available: boolean;
  reason?: GitUnavailableReason;
  /**
   * The repository facts discovery could verify. Operation state is deliberately
   * absent: discovery never reads markers (row 1), so the caller publishes it
   * after its own separate probe.
   */
  repo?: Omit<GitRepoInfo, "operation" | "historyRefsKey">;
  /** A raw git message for Diagnostics; the rail uses `reason` instead. */
  detail?: string;
  /** The work-tree root, even when a confirmed operation made the repo unavailable. */
  root?: string;
  /**
   * The per-work-tree Git directory when `rev-parse` resolved it, else `null`.
   * Never a guessed `<root>/.git`; callers that need markers must treat `null`
   * as unverifiable instead of probing the common directory.
   */
  gitDir?: string | null;
}

export interface ReadRepoOptions {
  /**
   * Injected folder probe. The engine never touches `node:fs` directly (AGENTS
   * rule 2); main and the host both supply a `stat`-backed implementation.
   */
  pathKind?: (target: string) => Promise<"file" | "directory" | null>;
  timeoutMs?: number;
}

/** One line of stdout, trimmed; empty becomes null. */
function line(text: string): string | null {
  const trimmed = text.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Reads the repository facts for `cwd`. Resolves to `available: false` with a
 * reason for every ordinary "no" (no git, no folder, not a repo, bare repo).
 */
export async function readRepo(
  runner: GitRunner,
  cwd: string,
  options: ReadRepoOptions = {},
): Promise<RepoReadResult> {
  const timeoutMs = options.timeoutMs ?? GIT_STATUS_TIMEOUT_MS;

  // The folder has to exist, or `rev-parse` reports a confusing not-a-repo.
  if (options.pathKind) {
    const kind = await options.pathKind(cwd);
    if (kind !== "directory") return { available: false, reason: "no_folder" };
  }

  const top = await runner.run(cwd, ["rev-parse", "--show-toplevel"], { timeoutMs });
  if (top.missing) return { available: false, reason: "git_missing" };
  if (top.timedOut) {
    return { available: false, reason: "timeout", detail: "git rev-parse timed out" };
  }
  const root = line(top.stdout);
  if (top.code !== 0 || root === null) {
    // Distinguish a bare repository: `--show-toplevel` fails there too, but
    // `--is-bare-repository` answers true, which is the more useful message.
    const bare = await runner.run(cwd, ["rev-parse", "--is-bare-repository"], { timeoutMs });
    if (!bare.missing && bare.code === 0 && line(bare.stdout) === "true") {
      return { available: false, reason: "bare_repo" };
    }
    return { available: false, reason: "not_a_repo", detail: line(top.stderr) ?? undefined };
  }

  const insideWorkTree = await runner.run(root, ["rev-parse", "--is-inside-work-tree"], {
    timeoutMs,
  });
  if (insideWorkTree.code === 0 && line(insideWorkTree.stdout) === "false") {
    return { available: false, reason: "bare_repo" };
  }

  const gitDir = await resolveGitDir(runner, root, timeoutMs);

  const [branchResult, headResult, upstreamResult, remoteResult, identity] = await Promise.all([
    runner.run(root, ["symbolic-ref", "--short", "HEAD"], { timeoutMs }),
    runner.run(root, ["rev-parse", "--short", "HEAD"], { timeoutMs }),
    runner.run(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"], {
      timeoutMs,
    }),
    runner.run(root, ["remote"], { timeoutMs }),
    readIdentity(runner, root, timeoutMs),
  ]);

  const branch = branchResult.code === 0 ? line(branchResult.stdout) : null;
  const head = headResult.code === 0 ? line(headResult.stdout) : null;
  const upstream = upstreamResult.code === 0 ? line(upstreamResult.stdout) : null;
  const remotes =
    remoteResult.code === 0
      ? remoteResult.stdout
          .split(/\r?\n/)
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0)
          .sort()
      : [];

  let ahead = 0;
  let behind = 0;
  if (upstream) {
    const counts = await runner.run(
      root,
      ["rev-list", "--left-right", "--count", `@{upstream}...HEAD`],
      { timeoutMs },
    );
    if (counts.code === 0) {
      const [left, right] = counts.stdout.trim().split(/\s+/);
      behind = Number.parseInt(left ?? "0", 10) || 0;
      ahead = Number.parseInt(right ?? "0", 10) || 0;
    }
  }

  return {
    available: true,
    repo: {
      root,
      gitDir: gitDir ?? root,
      branch,
      head,
      detached: branch === null && head !== null,
      empty: head === null,
      upstream,
      ahead,
      behind,
      remotes,
      identity,
    },
    root,
    gitDir,
  };
}

/** The absolute path shape git can print on either platform. */
function isAbsolutePath(value: string): boolean {
  return value.startsWith("/") || value.startsWith("\\\\") || /^[a-zA-Z]:[\\/]/.test(value);
}

/** Joins a git-relative marker onto an absolute Git directory. */
function joinGitPath(base: string, relative: string): string {
  const separator = base.includes("\\") && !base.includes("/") ? "\\" : "/";
  const root = base.replace(/[\\/]+$/, "");
  return `${root}${separator}${relative.split("/").join(separator)}`;
}

/**
 * True only for the old-git error shape that means `--absolute-git-dir` is not
 * supported. Any other failure (a timeout, a bad repository) must not fall back
 * to `--git-dir`, because that would guess a layout we could not verify.
 */
function absoluteGitDirUnsupported(result: GitResult): boolean {
  return (
    /absolute-git-dir/i.test(result.stderr) &&
    /unknown option|unrecognized option|invalid option|not a git command/i.test(result.stderr)
  );
}

/**
 * Resolves the actual per-work-tree Git directory. `--absolute-git-dir` is the
 * modern form; a checked `--git-dir` fallback covers an old binary and is
 * resolved against the invocation directory (`root`, the work-tree top level).
 * Returns `null` instead of guessing `<root>/.git`, because a linked worktree's
 * markers live somewhere else entirely.
 */
export async function resolveGitDir(
  runner: GitRunner,
  root: string,
  timeoutMs: number = GIT_STATUS_TIMEOUT_MS,
): Promise<string | null> {
  const absolute = await runner.run(root, ["rev-parse", "--absolute-git-dir"], { timeoutMs });
  if (absolute.missing || absolute.timedOut) return null;
  if (absolute.code === 0) {
    const value = line(absolute.stdout);
    // An old git can echo the unknown option back on exit 0 (`rev-parse` treats
    // it as a path). Treat that, an empty answer and a relative answer as an
    // unsupported absolute option, not as a usable Git directory.
    if (value && value !== "--absolute-git-dir" && isAbsolutePath(value)) return value;
  } else if (!absoluteGitDirUnsupported(absolute)) {
    // A real permission/layout failure cannot be repaired by guessing a
    // `--git-dir` answer, so it stays unverified.
    return null;
  }

  const relative = await runner.run(root, ["rev-parse", "--git-dir"], { timeoutMs });
  if (relative.code !== 0) return null;
  const value = line(relative.stdout);
  if (!value || value === "--git-dir") return null;
  return isAbsolutePath(value) ? value : joinGitPath(root, value);
}

/** The fixed per-work-tree markers, in precedence order. */
const OPERATION_MARKERS: ReadonlyArray<{
  name: string;
  kind: GitMetadataKind;
  operation: Exclude<GitRepoOperation, "unknown">;
}> = [
  // A rebase leaves one of these directories and may also leave a nested
  // MERGE_HEAD/CHERRY_PICK_HEAD, so it must win before those files are read.
  { name: "rebase-merge", kind: "directory", operation: "rebase" },
  { name: "rebase-apply", kind: "directory", operation: "rebase-apply" },
  { name: "MERGE_HEAD", kind: "file", operation: "merge" },
  { name: "CHERRY_PICK_HEAD", kind: "file", operation: "cherry-pick" },
  { name: "REVERT_HEAD", kind: "file", operation: "revert" },
  // A multi-commit cherry-pick/revert has a todo list even between individual
  // commits, when neither HEAD marker is present. A bare `sequencer/` directory
  // is not an operation; the todo file is.
  { name: "sequencer/todo", kind: "file", operation: "sequencer" },
];

/** A user-facing label for a confirmed operation (never used for `unknown`). */
export function gitOperationLabel(operation: GitRepoOperation): string {
  switch (operation) {
    case "merge":
      return "a merge";
    case "rebase":
      return "a rebase";
    case "rebase-apply":
      return "a rebase or patch application";
    case "cherry-pick":
      return "a cherry-pick";
    case "revert":
      return "a revert";
    case "sequencer":
      return "a cherry-pick or revert sequence";
    case "unknown":
      return "an unverifiable operation";
  }
}

/**
 * Probes the fixed markers directly through the injected metadata probe (one
 * `stat` per path, no git subprocesses). `null` is verified absence; `unknown`
 * is failed verification, which the write guard treats as fail-closed and the
 * read path treats as usable. Markers are never edited or removed.
 */
export async function probeOperation(
  probe: GitMetadataProbe,
  gitDir: string | null,
): Promise<GitRepoOperation | null> {
  if (!gitDir) return "unknown";
  try {
    // The Git directory itself has to be readable before any marker answer is
    // trustworthy, and it is never a regular file.
    if ((await probe(gitDir)) !== "directory") return "unknown";
  } catch {
    return "unknown";
  }

  let unverified = false;
  for (const marker of OPERATION_MARKERS) {
    try {
      const kind = await probe(joinGitPath(gitDir, marker.name));
      if (kind === null) continue;
      if (kind !== marker.kind) {
        // A malformed entry is a negative check we cannot trust; keep looking
        // so a later confirmed marker (for example MERGE_HEAD after a malformed
        // rebase directory) still wins.
        unverified = true;
        continue;
      }
      return marker.operation;
    } catch {
      unverified = true;
    }
  }
  // `null` states that every marker was verifiably absent. One malformed or
  // unreadable check is enough to make that statement false.
  return unverified ? "unknown" : null;
}

/**
 * The commit identity, with the config level it came from. `repo` means the
 * commit box may write `.git/config`; `global`/`system` mean the value is the
 * user's own and the box only reports it.
 */
export async function readIdentity(
  runner: GitRunner,
  root: string,
  timeoutMs = GIT_STATUS_TIMEOUT_MS,
): Promise<GitIdentity | null> {
  const [name, email] = await Promise.all([
    runner.run(root, ["config", "--get", "user.name"], { timeoutMs }),
    runner.run(root, ["config", "--get", "user.email"], { timeoutMs }),
  ]);
  if (name.code !== 0 || email.code !== 0) return null;
  const nameValue = line(name.stdout);
  const emailValue = line(email.stdout);
  if (!nameValue || !emailValue) return null;
  return {
    name: nameValue,
    email: emailValue,
    source: await identitySource(runner, root, "user.name", nameValue, timeoutMs),
  };
}

/**
 * Which config file supplied `user.name`. `--show-origin` would be one call, but
 * its output is a `file:/path\tscope` pair whose formatting varies by platform;
 * three cheap `--local`/`--global` probes are easier to reason about and to fake.
 */
async function identitySource(
  runner: GitRunner,
  root: string,
  key: string,
  expected: string,
  timeoutMs: number,
): Promise<GitIdentity["source"]> {
  const scopes: ReadonlyArray<{ flag: string; source: GitIdentity["source"] }> = [
    { flag: "--local", source: "repo" },
    { flag: "--global", source: "global" },
    { flag: "--system", source: "system" },
  ];
  for (const scope of scopes) {
    const result = await runner.run(root, ["config", scope.flag, "--get", key], { timeoutMs });
    if (result.code === 0 && line(result.stdout) === expected) return scope.source;
  }
  return "unknown";
}

/** True when the folder is a repository we can drive (a cheap re-check). */
export async function isRepository(runner: GitRunner, cwd: string): Promise<boolean> {
  const result = await runner.run(cwd, ["rev-parse", "--is-inside-work-tree"]);
  return result.code === 0 && line(result.stdout) === "true";
}

/**
 * Initialises a repository in `cwd`. Only ever called for an explicit user
 * action (the rail's *Initialize repository* button) — never as a side effect.
 */
export async function initRepository(
  runner: GitRunner,
  cwd: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const result = await runner.run(cwd, ["init"], { timeoutMs: 20_000 });
  if (result.missing) return { ok: false, message: "Git is not installed." };
  if (result.code !== 0) {
    return {
      ok: false,
      message: line(result.stderr) ?? `git init exited with code ${result.code}`,
    };
  }
  return { ok: true };
}
