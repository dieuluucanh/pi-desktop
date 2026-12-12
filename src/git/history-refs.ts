/**
 * History ref observation (commit-graph plan step 1).
 *
 * The History block needs to know when any branch, remote-tracking ref, tag or
 * HEAD moved, not just the checked-out branch. One `for-each-ref` inventory plus
 * HEAD's identity is hashed into an opaque key that the snapshot carries; the
 * graph reader re-reads the same inventory when it pages, so an offset can never
 * be applied to a different ref state.
 *
 * Inconclusive reads are values, never empty inventories: a timeout, a failed
 * command or a truncated buffer means "unknown", which the rail renders as an
 * explicit verification failure rather than "no commits".
 */

import { createHash } from "node:crypto";
import type { GitLogTracking, GitUpstreamState } from "../shared/git";
import { GIT_STATUS_READ_TIMEOUT_MS, type GitRunner } from "./runner";

/** One ref the inventory observed. */
export interface HistoryRef {
  /** Full refname (`refs/heads/main`, `refs/remotes/origin/main`, `refs/tags/v1`). */
  refname: string;
  kind: "local" | "remote" | "tag";
  /** Commit id the ref resolves to; tags are peeled to their commit when possible. */
  oid: string;
  /** The ref this one points at, for a symbolic ref such as `origin/HEAD`. */
  symref: string | null;
  /** The configured upstream refname for a local branch, else null. */
  upstream: string | null;
}

export interface HistoryRefs {
  /** Opaque, stable key over HEAD, the active upstream and every observed ref. */
  key: string;
  /** Full HEAD commit id, or null on an unborn HEAD. */
  headOid: string | null;
  /** Exact `refs/heads/...` HEAD points at when attached, else null. */
  headRef: string | null;
  /** Exact configured upstream refname for the active branch, else null. */
  upstreamRef: string | null;
  refs: HistoryRef[];
  /** Deduplicated, sorted commit ids the graph walks (tags are decorations only). */
  tips: string[];
}

export type HistoryRefsResult = { ok: true; refs: HistoryRefs } | { ok: false };

const REF_FORMAT = "%(refname)%00%(objectname)%00%(*objectname)%00%(symref)%00%(upstream)%00";
const FULL_SHA = /^[0-9a-f]{40,64}$/;

function kindOf(refname: string): HistoryRef["kind"] | null {
  if (refname.startsWith("refs/heads/")) return "local";
  if (refname.startsWith("refs/remotes/")) return "remote";
  if (refname.startsWith("refs/tags/")) return "tag";
  return null;
}

/** Reads the refs the History block depends on, or reports an inconclusive read. */
export async function readHistoryRefs(
  runner: GitRunner,
  root: string,
  options: { timeoutMs?: number } = {},
): Promise<HistoryRefsResult> {
  const timeoutMs = options.timeoutMs ?? GIT_STATUS_READ_TIMEOUT_MS;
  const inventory = await runner.run(
    root,
    ["for-each-ref", `--format=${REF_FORMAT}`, "refs/heads", "refs/remotes", "refs/tags"],
    { timeoutMs },
  );
  if (inventory.missing || inventory.timedOut || inventory.stdoutTruncated) return { ok: false };
  if (inventory.code !== 0) return { ok: false };

  const refs: HistoryRef[] = [];
  for (const raw of inventory.stdout.split(/\r?\n/)) {
    if (raw.trim().length === 0) continue;
    const [refname = "", oid = "", peeled = "", symref = "", upstream = ""] = raw.split("\u0000");
    const kind = kindOf(refname);
    if (kind === null) return { ok: false };
    const commit = peeled.length > 0 ? peeled : oid;
    if (!FULL_SHA.test(commit)) return { ok: false };
    refs.push({
      refname,
      kind,
      oid: commit,
      symref: symref.length > 0 ? symref : null,
      upstream: upstream.length > 0 ? upstream : null,
    });
  }
  refs.sort((left, right) => left.refname.localeCompare(right.refname));

  // `-q` exits 1 for a detached HEAD; that is an answer, not a failure. A
  // missing, timed-out or truncated probe is inconclusive.
  const headRefResult = await runner.run(root, ["symbolic-ref", "-q", "HEAD"], { timeoutMs });
  if (headRefResult.missing || headRefResult.timedOut) return { ok: false };
  if (headRefResult.code !== 0 && headRefResult.code !== 1) return { ok: false };
  const headRef = headRefResult.code === 0 ? headRefResult.stdout.trim() || null : null;

  const headResult = await runner.run(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], {
    timeoutMs,
  });
  if (headResult.missing || headResult.timedOut || headResult.stdoutTruncated) return { ok: false };
  let headOid: string | null = null;
  if (headResult.code === 0) {
    const value = headResult.stdout.trim();
    if (!FULL_SHA.test(value)) return { ok: false };
    headOid = value;
  } else if (headResult.code !== 1) {
    return { ok: false };
  }

  const branchRef = headRef !== null ? refs.find((ref) => ref.refname === headRef) : undefined;
  const upstreamRef = branchRef?.upstream ?? null;
  const tips = new Set<string>();
  for (const ref of refs) {
    if (ref.symref !== null) continue;
    if (ref.kind === "local" || ref.kind === "remote") tips.add(ref.oid);
  }
  // A detached HEAD may not be reachable from any branch.
  if (headRef === null && headOid !== null) tips.add(headOid);

  const key = historyRefsKey({
    headOid,
    headRef,
    upstreamRef,
    refs,
  });

  return {
    ok: true,
    refs: {
      key,
      headOid,
      headRef,
      upstreamRef,
      refs,
      tips: [...tips].sort(),
    },
  };
}

/** The exact upstream state for the checked-out branch. */
export function upstreamState(refs: HistoryRefs): GitUpstreamState {
  if (refs.upstreamRef === null) return { state: "none" };
  const target = refs.refs.find((ref) => ref.refname === refs.upstreamRef);
  if (!target) return { state: "gone", refname: refs.upstreamRef };
  return { state: "resolved", refname: refs.upstreamRef, sha: target.oid };
}

/** The tracking facts the History rows and summary render. */
export function trackingOf(refs: HistoryRefs): GitLogTracking {
  return {
    headSha: refs.headOid,
    branchRef: refs.headRef,
    upstream: upstreamState(refs),
  };
}

/** A stable digest over every input that can move a commit, decoration or lane. */
function historyRefsKey(input: {
  headOid: string | null;
  headRef: string | null;
  upstreamRef: string | null;
  refs: readonly HistoryRef[];
}): string {
  const lines = input.refs
    .map((ref) => `${ref.refname}\u0000${ref.oid}\u0000${ref.symref ?? ""}`)
    .join("\n");
  return createHash("sha256")
    .update(
      ["v1", input.headOid ?? "-", input.headRef ?? "-", input.upstreamRef ?? "-", lines].join(
        "\u0000",
      ),
    )
    .digest("hex")
    .slice(0, 32);
}
