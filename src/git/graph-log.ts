/**
 * The graph-aware commit log reader (commit-graph plan step 2).
 *
 * One bounded `git log` walks every local and remote-tracking branch tip plus a
 * detached HEAD, deduplicated, in Git's topological order. Each commit carries
 * its parent ids and namespace-typed decorations so the renderer can draw lanes
 * and name HEAD/upstream truthfully.
 *
 * Paging is revision-checked: a continuation sends the previous page's token and
 * the last loaded sha. The token is re-minted from a fresh ref inventory before
 * and after the read, so a branch moving mid-page yields `changed` instead of a
 * page stitched from two histories. An inconclusive read is a retryable error,
 * never an empty page.
 */

import { createHash } from "node:crypto";
import type { GitCommitEntry, GitCommitRef, GitLogResult, GitLogTracking } from "../shared/git";
import { readHistoryRefs, trackingOf, type HistoryRefs } from "./history-refs";
import { GIT_STATUS_READ_TIMEOUT_MS, type GitRunner } from "./runner";

/** Most decorations one commit reports (a pathological tag pile is bounded). */
const MAX_COMMIT_REFS = 24;
const FULL_SHA = /^[0-9a-f]{40,64}$/;
/** `%x00` between fields, `%x1e` between records; `%b` is last. */
const LOG_FORMAT = "%H%x00%h%x00%s%x00%an%x00%ct%x00%P%x00%b";

export interface GraphLogOptions {
  /** Work-tree root. */
  root: string;
  /** Per-work-tree Git directory, so a linked worktree cannot reuse another's token. */
  gitDir: string;
  /** Bounded page size (1..100, clamped by the caller). */
  limit: number;
  /** Commits already loaded; 0 for page one. */
  skip: number;
  /** The previous page's token; required when `skip > 0`. */
  revision?: string | undefined;
  /** The last loaded full sha; required when `skip > 0`. */
  anchor?: string | undefined;
  /** Optional validated repo-relative path filter. */
  path?: string | undefined;
}

/** The opaque token for this ref state and log scope. */
export function graphLogRevision(
  refs: HistoryRefs,
  scope: Omit<GraphLogOptions, "limit" | "skip">,
): string {
  return createHash("sha256")
    .update(["graph-v1", refs.key, scope.root, scope.gitDir, scope.path ?? ""].join("\u0000"))
    .digest("hex")
    .slice(0, 32);
}

function upstreamOrNone(refs: HistoryRefs): GitLogTracking {
  return trackingOf(refs);
}

function failure(message: string): GitLogResult {
  return { kind: "error", message, retryable: true };
}

/** Reads one bounded, revision-checked page of the graph history. */
export async function readGraphLog(
  runner: GitRunner,
  options: GraphLogOptions,
): Promise<GitLogResult> {
  const { root, gitDir, limit, skip, path } = options;
  const timeoutMs = GIT_STATUS_READ_TIMEOUT_MS;

  const before = await readHistoryRefs(runner, root, { timeoutMs });
  if (!before.ok) {
    return failure("Could not read the repository refs. Source control history is unchanged.");
  }
  const refs = before.refs;
  const revision = graphLogRevision(refs, { root, gitDir, path });
  const continuation = skip > 0;
  if (continuation && (options.revision !== revision || !options.anchor)) {
    return { kind: "changed" };
  }
  const tracking = upstreamOrNone(refs);

  // A verified empty tip set must not call `git log`: empty stdin falls back to
  // HEAD, which fails on a fresh repository.
  if (refs.tips.length === 0) {
    return { kind: "page", entries: [], hasMore: false, revision, tracking };
  }

  // A continuation re-reads the anchor row too (`skip - 1`), then drops it after
  // confirming the sha. This validates the offset against the same history the
  // client already rendered without a second git process.
  const from = continuation ? skip - 1 : 0;
  const wanted = limit + 1 + (continuation ? 1 : 0);
  const args = [
    "log",
    "--stdin",
    "--topo-order",
    "--no-color",
    "--no-show-signature",
    "--no-notes",
    "--decorate=full",
    `--max-count=${wanted}`,
    `--skip=${from}`,
    `--format=${LOG_FORMAT}%x1e`,
  ];
  if (path) args.push("--", path);
  const result = await runner.run(root, args, {
    input: `${refs.tips.join("\n")}\n`,
    timeoutMs,
  });
  if (result.missing || result.timedOut || result.stdoutTruncated || result.code !== 0) {
    return failure("Could not read the commit history. Try again.");
  }

  let entries = parseLog(result.stdout, refs);
  if (entries === null) return failure("Git returned an unreadable commit history.");
  if (continuation) {
    if (entries[0]?.sha !== options.anchor) return { kind: "changed" };
    entries = entries.slice(1);
  }
  const hasMore = entries.length > limit;
  entries = entries.slice(0, limit);

  // A branch may have moved while the log was running; never return a page that
  // mixes two ref states.
  const after = await readHistoryRefs(runner, root, { timeoutMs });
  if (!after.ok || graphLogRevision(after.refs, { root, gitDir, path }) !== revision) {
    return { kind: "changed" };
  }

  return { kind: "page", entries, hasMore, revision, tracking };
}

function parseLog(stdout: string, refs: HistoryRefs): GitCommitEntry[] | null {
  const decorations = decorationsBySha(refs);
  const entries: GitCommitEntry[] = [];
  for (const record of stdout.split("\u001e")) {
    const trimmed = record.replace(/^\r?\n/, "");
    if (trimmed.length === 0) continue;
    const [
      sha = "",
      shortSha = "",
      subject = "",
      author = "",
      seconds = "",
      parents = "",
      body = "",
    ] = trimmed.split("\u0000");
    if (!FULL_SHA.test(sha)) return null;
    const parsedParents = parents.split(" ").filter((value) => value.length > 0);
    if (parsedParents.some((value) => !FULL_SHA.test(value))) return null;
    const at = Number.parseInt(seconds, 10);
    entries.push({
      sha,
      shortSha,
      subject,
      body: body.replace(/\s+$/, ""),
      author,
      at: Number.isFinite(at) ? at * 1000 : 0,
      parents: parsedParents,
      refs: decorations.get(sha) ?? [],
      head: sha === refs.headOid,
    });
  }
  return entries;
}

function decorationsBySha(refs: HistoryRefs): Map<string, GitCommitRef[]> {
  const bySha = new Map<string, GitCommitRef[]>();
  for (const ref of refs.refs) {
    if (ref.symref !== null) continue;
    const label = labelOf(ref.refname);
    if (label === null) continue;
    const decoration: GitCommitRef = { kind: ref.kind, refname: ref.refname, label };
    const list = bySha.get(ref.oid);
    if (list) list.push(decoration);
    else bySha.set(ref.oid, [decoration]);
  }
  const order: Record<GitCommitRef["kind"], number> = { local: 0, remote: 1, tag: 2 };
  for (const list of bySha.values()) {
    list.sort(
      (left, right) =>
        order[left.kind] - order[right.kind] || left.label.localeCompare(right.label),
    );
    if (list.length > MAX_COMMIT_REFS) list.length = MAX_COMMIT_REFS;
  }
  return bySha;
}

function labelOf(refname: string): string | null {
  if (refname.startsWith("refs/heads/")) return refname.slice("refs/heads/".length);
  if (refname.startsWith("refs/remotes/")) return refname.slice("refs/remotes/".length);
  if (refname.startsWith("refs/tags/")) return refname.slice("refs/tags/".length);
  return null;
}
