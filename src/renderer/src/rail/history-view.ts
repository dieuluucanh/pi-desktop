/**
 * Pure helpers for the History section (commit-graph plan).
 *
 * The wire model carries namespace-typed refs and parent ids; this module turns
 * those into the chips a one-line row can afford, the tone each chip gets, and
 * the freshness key the section reloads on. Everything here is testable with a
 * fixed clock and fixed data.
 */

import type {
  GitCommitEntry,
  GitCommitRef,
  GitLogTracking,
  GitRepoInfo,
} from "../../../shared/git";

/**
 * A compact relative time: `just now`, `5m ago`, `3h ago`, `2d ago`, `3w ago`,
 * `4mo ago`, `2y ago`. Deliberately terse — the rail is 320 px wide and the
 * exact timestamp is in the row's hover card.
 */
export function relativeTime(at: number, now: number): string {
  if (!Number.isFinite(at) || at <= 0) return "unknown";
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  const weeks = Math.round(days / 7);
  if (weeks < 5) return `${weeks}w ago`;
  const months = Math.round(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.round(days / 365)}y ago`;
}

/** Every decoration the reader reported (symbolic remote aliases are already out). */
export function commitRefs(entry: GitCommitEntry): GitCommitRef[] {
  return entry.refs;
}

/** The tones a commit chip can carry, matching the Badge primitive. */
export type CommitChipTone = "accent" | "info" | "neutral";

/**
 * How a chip is coloured: the checked-out branch keeps the accent, a
 * remote-tracking ref gets the info tone, and a tag stays neutral. Identity is
 * exact (`refname`), never a name that merely looks like the branch.
 */
export function commitChipTone(
  ref: GitCommitRef,
  tracking: GitLogTracking | undefined,
): CommitChipTone {
  if (tracking?.branchRef !== null && tracking?.branchRef === ref.refname) return "accent";
  if (ref.kind === "remote") return "info";
  return "neutral";
}

/**
 * The configured upstream's display name: `refs/remotes/origin/main` →
 * `origin/main`, `refs/heads/main` → `main`. Null when no upstream is resolved.
 *
 * The row badge, the hover card and the tracking summary all show this one
 * derivation, so they can never disagree about which ref the upstream is.
 */
export function upstreamLabel(tracking: GitLogTracking | null | undefined): string | null {
  if (tracking?.upstream.state !== "resolved") return null;
  const refname = tracking.upstream.refname;
  if (refname.startsWith("refs/remotes/")) return refname.slice("refs/remotes/".length);
  if (refname.startsWith("refs/heads/")) return refname.slice("refs/heads/".length);
  return refname;
}

/**
 * True only when the configured upstream resolves to exactly this commit.
 *
 * The rule is stated once because two places need it: the row badge/accessible
 * text and the graph's tip marker. A tag or a remote branch that merely shares
 * a label is not the upstream.
 */
export function isUpstreamTip(tracking: GitLogTracking | null | undefined, sha: string): boolean {
  if (!tracking || tracking.upstream.state !== "resolved") return false;
  return tracking.upstream.sha === sha;
}

/**
 * A one-line row chip after folding a local branch and its remote-tracking refs.
 * `main` + `origin/main` is one `local:main` chip carrying the remote; a
 * remote-only ref is a `remote:main` chip. The card still shows the raw refs.
 */
export interface CommitRowChip {
  /** React key: `local:main` / `remote:main` / `tag:v1`. */
  key: string;
  /** The branch leaf or tag name shown in the chip. */
  label: string;
  /** Remote names folded into this chip (`origin`, `upstream`). */
  remotes: string[];
  /** True when a local ref with this label is decorated on the commit. */
  local: boolean;
  /** The ref namespace the chip leads with. */
  kind: GitCommitRef["kind"];
  tone: CommitChipTone;
  /** True for the checked-out branch's local ref (exact refname match). */
  current: boolean;
  /** True when this chip carries the configured upstream ref. */
  upstream: boolean;
}

/** How many chips the one-line row shows before a `+N` marker. */
export const COMMIT_ROW_CHIP_LIMIT = 2;

interface PendingChip extends CommitRowChip {
  /** Full remote refnames folded in, for the upstream match. */
  remoteRefnames: string[];
}

/** The remote and leaf a remote-tracking label names, using the repo's remotes. */
function remoteLabel(
  label: string,
  remotes: readonly string[],
): { name: string; leaf: string } | null {
  let best: { name: string; leaf: string } | null = null;
  for (const remote of remotes) {
    if (label === remote) continue;
    if (!label.startsWith(`${remote}/`)) continue;
    if (best === null || remote.length > best.name.length) {
      best = { name: remote, leaf: label.slice(remote.length + 1) };
    }
  }
  return best;
}

/**
 * Folds a commit's decorations into the chips the one-line row can afford. The
 * current branch leads; other refs keep the reader's order; `hidden` counts the
 * chips the card still carries in full.
 */
export function commitRowChips(
  entry: GitCommitEntry,
  tracking: GitLogTracking | undefined,
  remotes: readonly string[],
): { chips: CommitRowChip[]; hidden: number } {
  const refs = entry.refs;
  const upstreamRef = tracking?.upstream.state === "resolved" ? tracking.upstream.refname : null;
  const chips: PendingChip[] = [];
  const localByLabel = new Map<string, PendingChip>();
  const remoteByLeaf = new Map<string, { names: string[]; refnames: string[] }>();

  for (const ref of refs) {
    if (ref.kind !== "remote") continue;
    const parsed = remoteLabel(ref.label, remotes);
    const leaf = parsed?.leaf ?? ref.label;
    const group = remoteByLeaf.get(leaf) ?? { names: [], refnames: [] };
    if (parsed && !group.names.includes(parsed.name)) group.names.push(parsed.name);
    if (!group.refnames.includes(ref.refname)) group.refnames.push(ref.refname);
    remoteByLeaf.set(leaf, group);
  }

  for (const ref of refs) {
    if (ref.kind === "remote") continue;
    const current = tracking?.branchRef !== null && tracking?.branchRef === ref.refname;
    const upstream = upstreamRef !== null && upstreamRef === ref.refname;
    const chip: PendingChip = {
      key: `${ref.kind}:${ref.label}`,
      label: ref.label,
      remotes: [],
      remoteRefnames: [],
      local: ref.kind === "local",
      kind: ref.kind,
      tone: current ? "accent" : ref.kind === "tag" ? "neutral" : "neutral",
      current,
      upstream,
    };
    chips.push(chip);
    if (ref.kind === "local") localByLabel.set(ref.label, chip);
  }

  for (const [leaf, group] of remoteByLeaf) {
    const local = localByLabel.get(leaf);
    if (local) {
      for (const name of group.names) {
        if (!local.remotes.includes(name)) local.remotes.push(name);
      }
      for (const refname of group.refnames) {
        if (!local.remoteRefnames.includes(refname)) local.remoteRefnames.push(refname);
      }
      if (upstreamRef !== null && group.refnames.includes(upstreamRef)) local.upstream = true;
      continue;
    }
    if (chips.some((chip) => chip.key === `remote:${leaf}`)) continue;
    chips.push({
      key: `remote:${leaf}`,
      label: leaf,
      remotes: [...group.names],
      remoteRefnames: [...group.refnames],
      local: false,
      kind: "remote",
      tone: "info",
      current: false,
      upstream: upstreamRef !== null && group.refnames.includes(upstreamRef),
    });
  }

  const currentIndex = chips.findIndex((chip) => chip.current);
  if (currentIndex > 0) {
    const [chip] = chips.splice(currentIndex, 1);
    if (chip) chips.unshift(chip);
  }

  const hidden = Math.max(0, chips.length - COMMIT_ROW_CHIP_LIMIT);
  return {
    chips: chips
      .slice(0, COMMIT_ROW_CHIP_LIMIT)
      .map(({ remoteRefnames: _ignored, ...chip }) => chip),
    hidden,
  };
}

/**
 * The full message the card selects and copies: subject, a blank line, then the
 * body when there is one. Both parts are trimmed; `""` when neither exists.
 */
export function fullCommitMessage(entry: GitCommitEntry): string {
  const subject = entry.subject.trim();
  const body = entry.body.trim();
  if (subject.length === 0) return body;
  return body.length === 0 ? subject : `${subject}\n\n${body}`;
}

/**
 * The one repo fact that can move the loaded history: every local branch,
 * remote-tracking ref, tag and HEAD, digested by the engine. `null` means the
 * inventory could not be verified, which is its own page state — never "no
 * commits".
 */
export function historyKey(repo: GitRepoInfo | undefined): string | null {
  return repo?.historyRefsKey ?? null;
}

/** The exact time for the hover card, in the user's locale. */
export function absoluteTime(at: number): string {
  if (!Number.isFinite(at) || at <= 0) return "unknown";
  return new Date(at).toLocaleString();
}

/** True when the log has more pages to fetch. */
export function hasMoreCommits(
  page: { entries: unknown[]; hasMore: boolean } | undefined,
): boolean {
  return page?.hasMore === true;
}
