/**
 * Bounded unmerged-index probes (2026-12-04 git load plan, step 3).
 *
 * The live index — not a capped, possibly stale snapshot — is the only honest
 * answer to "is this path conflicting?" and "is anything unmerged?". These
 * probes are shared by the write preflight, the status reader and the diff
 * reader, so they live here rather than in `service.ts` (which imports the diff
 * reader; a cycle would make the dependency order undefined).
 *
 * Electron-free and filesystem-free (AGENTS rules 1-2): everything arrives
 * through the injected `GitRunner`.
 */

import {
  buildGitFailure,
  classifyGitFailure,
  isSafeRepoPath,
  MAX_STATUS_PATHS,
  type GitOperationError,
} from "../shared/git";
import { GIT_STATUS_READ_TIMEOUT_MS, type GitResult, type GitRunner } from "./runner";

/**
 * A literal pathspec for a file target. The renderer may supply a name that
 * contains `*`, `?` or `[`; without this Git would expand it and could touch
 * paths the row never named. This is command-scoped on purpose: the shared
 * runner and the checkpoint engine keep their current argv semantics.
 */
export function literalPathspec(path: string): string {
  return `:(literal)${path}`;
}

/** A display-safe unmerged path name set, bounded by the snapshot cap. */
export interface UnmergedProbeResult {
  /**
   * Display-safe names, bounded. This list is for the rail/diff view only:
   * absence from it is never evidence that a path is not unmerged. The name may
   * be unsafe to display or beyond the display cap, while the index still has
   * unmerged stages for it.
   */
  paths: Set<string>;
  /** True when at least one unmerged record was observed (any name). */
  present: boolean;
  /**
   * True when the whole bounded stream was validated (every record parsed).
   * This says nothing about whether every distinct name was retained.
   */
  complete: boolean;
  /** Present when the read was inconclusive or failed; writes fail closed. */
  error?: GitOperationError;
}

/** The recorded shape of one `git ls-files --unmerged -z` entry. */
const UNMERGED_RECORD = /^[0-9a-f]{6} [0-9a-f]{40,64} [0-9a-f]+\t/;

/** How many distinct names a probe retains; enough for any single target. */
const MAX_PROBE_NAMES = MAX_STATUS_PATHS * 2;

interface ParsedUnmergedOutput {
  /** Bounded distinct paths, including names the rail cannot display. */
  paths: string[];
  present: boolean;
  /** True when the stream ended mid-record or carried a record we cannot read. */
  malformed: boolean;
  /** True when more distinct names existed than the bounded list holds. */
  distinctOverflowed: boolean;
}

/**
 * Parses the NUL stream strictly and validates every record, even after the
 * retained-name cap is full. The retained list is bounded; the *validation* is
 * not, so a malformed record deep in a large stream is still inconclusive.
 */
function parseUnmergedOutput(stdout: string): ParsedUnmergedOutput {
  const paths: string[] = [];
  const seen = new Set<string>();
  let present = false;
  let malformed = stdout.length > 0 && !stdout.endsWith("\u0000");
  let distinctOverflowed = false;
  for (const record of stdout.split("\u0000")) {
    if (record.length === 0) continue;
    const header = UNMERGED_RECORD.exec(record);
    if (!header) {
      malformed = true;
      continue;
    }
    const path = record.slice(header[0].length);
    if (path.length === 0) {
      malformed = true;
      continue;
    }
    present = true;
    if (seen.has(path)) continue;
    if (paths.length >= MAX_PROBE_NAMES) {
      distinctOverflowed = true;
      continue;
    }
    seen.add(path);
    paths.push(path);
  }
  return { paths, present, malformed, distinctOverflowed };
}

/** The one failure an inconclusive unmerged read reports. */
function inconclusiveUnmerged(reason: string): GitOperationError {
  return buildGitFailure(
    "unknown",
    `Could not verify the index for unresolved conflicts: ${reason}`,
  );
}

/**
 * Turns a failed or inconclusive runner result into the shared probe failure.
 * A timeout is conclusive even when the child still exited 0, and truncated
 * stdout is never a complete negative read.
 */
function probeReadFailure(result: GitResult): GitOperationError | null {
  if (result.missing) {
    return classifyGitFailure({
      stderr: result.stderr,
      code: result.code,
      missing: true,
      durationMs: result.durationMs,
    });
  }
  if (result.timedOut) {
    return classifyGitFailure({ timedOut: true, durationMs: result.durationMs });
  }
  if (result.code !== 0) {
    return classifyGitFailure({
      stderr: result.stderr,
      code: result.code,
      durationMs: result.durationMs,
    });
  }
  if (result.stdoutTruncated === true) {
    return inconclusiveUnmerged("git output was truncated before the read completed.");
  }
  return null;
}

/**
 * Reads the whole unmerged index through `git ls-files --unmerged -z`.
 *
 * Porcelain v2 tells the rail what is unmerged, but the snapshot is capped and
 * can be stale. Every write preflight and the diff/conflict readers need the
 * live index, so this is its own reusable read. `paths` is a bounded, display-
 * safe view; `present` and `complete` are the honest presence facts, so a name
 * the IPC cannot show, or one beyond the cap, can never make the index look
 * clean. A failed or inconclusive read carries an `error` and no clean claim.
 */
export async function probeUnmergedPaths(
  runner: GitRunner,
  root: string,
): Promise<UnmergedProbeResult> {
  const result = await runner.run(root, ["ls-files", "--unmerged", "-z"], {
    timeoutMs: GIT_STATUS_READ_TIMEOUT_MS,
  });
  const failure = probeReadFailure(result);
  if (failure) {
    return { paths: new Set(), present: false, complete: false, error: failure };
  }
  const parsed = parseUnmergedOutput(result.stdout);
  if (parsed.malformed) {
    return {
      paths: new Set(),
      present: parsed.present,
      complete: false,
      error: inconclusiveUnmerged("git output was incomplete or malformed."),
    };
  }
  const display = new Set<string>();
  for (const path of parsed.paths) {
    if (!isSafeRepoPath(path)) continue;
    if (display.size >= MAX_STATUS_PATHS) break;
    display.add(path);
  }
  return { paths: display, present: parsed.present, complete: true };
}

/** The paths a narrow literal-pathspec unmerged query matched. */
export interface UnmergedTargetProbeResult {
  /** Bounded distinct matched paths, including names the rail cannot display. */
  paths: string[];
  complete: boolean;
  /** True when more distinct names matched than the bounded list holds. */
  distinctOverflowed: boolean;
  error?: GitOperationError;
}

/**
 * Asks git about specific literal targets. A literal pathspec for a directory
 * still matches descendants, which is exactly what an ordinary stage/unstage
 * must refuse; a conflict stage uses the same query and requires exact equality.
 * The query is narrow, so a path beyond the display cap or unsafe to show is
 * still seen by git.
 */
export async function probeUnmergedTargets(
  runner: GitRunner,
  root: string,
  targets: readonly string[],
): Promise<UnmergedTargetProbeResult> {
  if (targets.length === 0) return { paths: [], complete: true, distinctOverflowed: false };
  const result = await runner.run(
    root,
    ["ls-files", "--unmerged", "-z", "--", ...targets.map(literalPathspec)],
    { timeoutMs: GIT_STATUS_READ_TIMEOUT_MS },
  );
  const failure = probeReadFailure(result);
  if (failure) {
    return { paths: [], complete: false, distinctOverflowed: false, error: failure };
  }
  const parsed = parseUnmergedOutput(result.stdout);
  if (parsed.malformed) {
    return {
      paths: parsed.paths,
      complete: false,
      distinctOverflowed: parsed.distinctOverflowed,
      error: inconclusiveUnmerged("git output was incomplete or malformed."),
    };
  }
  return {
    paths: parsed.paths,
    complete: true,
    distinctOverflowed: parsed.distinctOverflowed,
  };
}

/** The work-tree entries a conflict target's literal pathspec would touch. */
export interface ConflictShapeProbeResult {
  /** Bounded tracked/untracked paths under the literal target. */
  paths: string[];
  complete: boolean;
  /** True when more distinct names were listed than the bounded set holds. */
  overflowed: boolean;
  error?: GitOperationError;
}

/**
 * Proves a conflict stage would touch only the exact target, not a directory
 * that replaced it. `git add -- :(literal)path` recurses into a directory, so
 * `ls-files` (cached + untracked, excluding ignored) is asked for everything the
 * pathspec covers; the caller refuses when any name differs from `path`.
 */
export async function probeConflictShape(
  runner: GitRunner,
  root: string,
  path: string,
): Promise<ConflictShapeProbeResult> {
  const result = await runner.run(
    root,
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", literalPathspec(path)],
    { timeoutMs: GIT_STATUS_READ_TIMEOUT_MS },
  );
  const failure = probeReadFailure(result);
  if (failure) return { paths: [], complete: false, overflowed: false, error: failure };
  if (result.stdout.length > 0 && !result.stdout.endsWith("\u0000")) {
    return {
      paths: [],
      complete: false,
      overflowed: false,
      error: inconclusiveUnmerged("the work-tree listing was incomplete."),
    };
  }
  const paths: string[] = [];
  const seen = new Set<string>();
  let overflowed = false;
  for (const record of result.stdout.split("\u0000")) {
    if (record.length === 0) continue;
    if (seen.has(record)) continue;
    if (paths.length >= MAX_PROBE_NAMES) {
      overflowed = true;
      continue;
    }
    seen.add(record);
    paths.push(record);
  }
  return { paths, complete: true, overflowed };
}
