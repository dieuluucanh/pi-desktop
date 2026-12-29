/**
 * The commit hover card (commit-graph plan step 5).
 *
 * VS Code's commit hover, in the rail's vocabulary: the full message (subject
 * and body) as selectable text, every namespace-typed decoration, the ordered
 * parents, the author, the absolute and relative date, the full sha, and the two
 * copy actions. The card is rendered inside `ui/hover-card`, which portals it
 * out of the History block's scroller and keeps it open while the user drags a
 * selection.
 */

import { Check, Copy, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { GitCommitEntry, GitLogTracking } from "../../../shared/git";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { copyText } from "../ui/clipboard";
import type { GraphRow } from "./history-graph";
import {
  absoluteTime,
  commitChipTone,
  commitRefs,
  fullCommitMessage,
  isUpstreamTip,
  relativeTime,
  upstreamLabel,
} from "./history-view";

export interface CommitHoverCardProps {
  entry: GitCommitEntry;
  tracking: GitLogTracking | null;
  /** The clock the section captured at mount, so the age matches the row. */
  now: number;
  graph: GraphRow;
}

type CopyStatus = "idle" | "copied" | "failed";

const KIND_LABEL = { local: "local branch", remote: "remote-tracking", tag: "tag" } as const;

/** A copy button that reports its own outcome and resets after 1.5 s. */
function CopyAction({ text, label, testId }: { text: string; label: string; testId: string }) {
  const [status, setStatus] = useState<CopyStatus>("idle");
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  const run = () => {
    void copyText(text).then((ok) => {
      setStatus(ok ? "copied" : "failed");
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setStatus("idle"), 1_500);
    });
  };

  const Icon = status === "copied" ? Check : status === "failed" ? X : Copy;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="h-6 px-1.5 text-[10px]"
      data-testid={testId}
      disabled={text.length === 0}
      onClick={run}
    >
      <Icon className="size-3" aria-hidden />
      <span aria-live="polite">
        {status === "copied" ? "Copied" : status === "failed" ? "Copy failed" : label}
      </span>
    </Button>
  );
}

export function CommitHoverCard({ entry, tracking, now, graph }: CommitHoverCardProps) {
  const refs = commitRefs(entry);
  const message = fullCommitMessage(entry);
  // The row can only ellipsise; the card is where the whole upstream name stays
  // readable, even when the decoration cap left the ref out of `entry.refs`.
  const upstream = isUpstreamTip(tracking, entry.sha) ? upstreamLabel(tracking) : null;

  return (
    <div className="flex flex-col gap-2">
      <div
        className="flex min-w-0 items-center gap-1 text-[11px]"
        data-testid={`commit-byline-${entry.shortSha}`}
      >
        <span className="min-w-0 truncate font-medium text-ink">{entry.author}</span>
        <span className="shrink-0 text-ink-faint" aria-hidden>
          ·
        </span>
        <span className="shrink-0 text-ink-muted">{absoluteTime(entry.at)}</span>
        <span className="shrink-0 text-ink-faint">({relativeTime(entry.at, now)})</span>
      </div>

      <div
        className="select-text whitespace-pre-wrap break-words text-[11px] leading-4"
        data-testid={`commit-message-${entry.shortSha}`}
      >
        {entry.subject ? <span className="font-medium text-ink">{entry.subject}</span> : null}
        {entry.body ? (
          <span className="text-ink-muted">
            {entry.subject ? "\n\n" : ""}
            {entry.body}
          </span>
        ) : null}
        {!entry.subject && !entry.body ? (
          <span className="text-ink-muted">(no message)</span>
        ) : null}
      </div>

      {entry.head ? (
        <p
          className="text-[10px] text-ink-muted"
          data-testid={`commit-hover-head-${entry.shortSha}`}
        >
          HEAD tip
          {tracking?.branchRef
            ? ` · ${tracking.branchRef.replace(/^refs\/heads\//, "")}`
            : " · detached"}
        </p>
      ) : null}

      {upstream ? (
        <p
          className="break-words text-[10px] leading-4 text-ink-muted"
          data-testid={`commit-hover-upstream-${entry.shortSha}`}
        >
          <span className="text-ink-faint">Upstream: </span>
          <span className="select-all">{upstream}</span>
        </p>
      ) : null}

      {refs.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          {refs.map((ref) => (
            <Badge
              key={ref.refname}
              tone={commitChipTone(ref, tracking ?? undefined)}
              className="max-w-full overflow-hidden"
              data-testid={`commit-hover-ref-${ref.label}`}
            >
              <span className="min-w-0 break-all">{ref.label}</span>
              <span className="sr-only">{` ${KIND_LABEL[ref.kind]}`}</span>
            </Badge>
          ))}
        </div>
      ) : null}

      {entry.parents.length > 0 ? (
        <div
          className="text-[10px] leading-4 text-ink-muted"
          data-testid={`commit-parents-${entry.shortSha}`}
        >
          <span className="text-ink-faint">
            {entry.parents.length > 1 ? "Parents" : "Parent"}:{" "}
          </span>
          <span className="select-all font-mono">
            {entry.parents.map((sha) => sha.slice(0, 7)).join(", ")}
          </span>
          {graph.parentBelow ? (
            <span className="text-warn"> · parent outside the loaded window</span>
          ) : null}
        </div>
      ) : null}

      {graph.hiddenTracks > 0 || graph.hidden ? (
        <p
          className="text-[10px] text-ink-muted"
          data-testid={`commit-hidden-lanes-${entry.shortSha}`}
        >
          {graph.hiddenTracks > 0
            ? `${graph.hiddenTracks} hidden branch lane${graph.hiddenTracks === 1 ? "" : "s"}`
            : "commit on a hidden branch lane"}
        </p>
      ) : null}

      <div className="flex flex-col gap-1 border-t border-line pt-1.5">
        <div
          className="select-all break-all font-mono text-[10px] leading-4 text-ink-muted"
          data-testid={`commit-hover-sha-${entry.shortSha}`}
        >
          {entry.sha}
        </div>
        <div className="flex items-center gap-1">
          <CopyAction
            text={entry.sha}
            label="Copy hash"
            testId={`commit-copy-hash-${entry.shortSha}`}
          />
          <CopyAction
            text={message}
            label="Copy message"
            testId={`commit-copy-message-${entry.shortSha}`}
          />
        </div>
      </div>
    </div>
  );
}
