/**
 * One Commit History row (commit-graph plan step 5).
 *
 * The row is a single 24 px line: graph gutter, subject, then the refs it
 * carries at the right. HEAD and the configured upstream get explicit text
 * labels on their own tip rows; the author, relative time, short sha, parents
 * and full message live in the hover card, which `ui/hover-card` portals out of
 * the block's scroller.
 */

import { CloudUpload } from "lucide-react";
import { useState } from "react";
import type { GitCommitEntry, GitLogTracking } from "../../../shared/git";
import { Badge } from "../ui/badge";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "../ui/hover-card";
import { CommitHoverCard } from "./CommitHoverCard";
import { GRAPH_GUTTER_WIDTH, GRAPH_ROW_HEIGHT, GRAPH_ROW_INSET } from "./history-graph";
import type { GraphRow } from "./history-graph";
import { absoluteTime, commitRowChips, isUpstreamTip, upstreamLabel } from "./history-view";

/** Long enough not to flash while the pointer crosses the list, short enough to feel live. */
const HOVER_OPEN_MS = 400;
const HOVER_CLOSE_MS = 200;

export interface CommitRowProps {
  entry: GitCommitEntry;
  tracking: GitLogTracking | null;
  remotes: readonly string[];
  graph: GraphRow;
  /** The clock the section captured at mount, so the card's age matches. */
  now: number;
  onOpen: (sha: string) => void;
}

export function CommitRow({ entry, tracking, remotes, graph, now, onOpen }: CommitRowProps) {
  const [open, setOpen] = useState(false);
  const { chips, hidden } = commitRowChips(entry, tracking ?? undefined, remotes);
  const upstream = upstreamLabel(tracking);
  const upstreamTip = isUpstreamTip(tracking, entry.sha);
  const accessible = [
    `Commit ${entry.shortSha} by ${entry.author}, ${absoluteTime(entry.at)}`,
    entry.head ? "HEAD tip" : null,
    upstreamTip && upstream ? `upstream tip ${upstream}` : null,
    graph.hidden ? "commit on a hidden branch lane" : null,
    graph.hiddenTracks > 0 ? `${graph.hiddenTracks} hidden branch lanes` : null,
    graph.parentBelow ? "parent outside the loaded window" : null,
  ]
    .filter((value): value is string => value !== null)
    .join(". ");

  return (
    <li className="pointer-events-none">
      <HoverCard
        open={open}
        onOpenChange={setOpen}
        openDelay={HOVER_OPEN_MS}
        closeDelay={HOVER_CLOSE_MS}
      >
        <HoverCardTrigger asChild>
          <button
            type="button"
            className="pointer-events-auto flex w-full min-w-0 items-center gap-1 text-left text-[11px] hover:bg-raised/50"
            style={{
              height: GRAPH_ROW_HEIGHT,
              paddingLeft: GRAPH_ROW_INSET,
              paddingRight: GRAPH_ROW_INSET,
            }}
            data-testid={`commit-${entry.shortSha}`}
            onClick={(event) => {
              setOpen(false);
              // Radix clears its pending openDelay timer on blur; without this the
              // card can reopen over the diff dialog while the read is in flight.
              event.currentTarget.blur();
              onOpen(entry.sha);
            }}
          >
            {/* The list-level SVG draws the gutter; the row only reserves its
                width, so the graph overlay never competes with row text. */}
            <span aria-hidden="true" className="shrink-0" style={{ width: GRAPH_GUTTER_WIDTH }} />
            <span className="min-w-0 flex-1 truncate text-ink" data-testid="commit-subject">
              {entry.subject || "(no message)"}
            </span>
            {/* The refs must fit at the 200 px rail floor: `v1.0` + `main` needs
                ~100 px, so 55 % of the row left them ellipsised to `v…`/`ma…`.
                The two tip labels are rendered first so they survive truncation.
                Every shrinkable name is a `truncate` span inside a bounded badge;
                a bare text node would wrap at its spaces and grow the row. */}
            <span className="flex h-full min-w-0 max-w-[65%] shrink-0 items-center gap-1 overflow-hidden">
              {entry.head ? (
                <Badge
                  tone="accent"
                  className="shrink-0 whitespace-nowrap"
                  data-testid="commit-head-label"
                >
                  HEAD
                </Badge>
              ) : null}
              {upstreamTip && upstream ? (
                <Badge
                  tone="info"
                  className="min-w-0 max-w-[50%] shrink-0 overflow-hidden"
                  data-testid="commit-upstream-label"
                >
                  <CloudUpload className="size-3 shrink-0" aria-hidden />
                  <span className="min-w-0 truncate" data-testid="commit-upstream-text">
                    {`↑ ${upstream}`}
                  </span>
                </Badge>
              ) : null}
              {chips.map((chip) => (
                <Badge
                  key={chip.key}
                  tone={chip.tone}
                  // `relative` keeps the sr-only remote/current text inside this
                  // chip's own clip, so a narrow rail does not grow the list's
                  // horizontal scroll area.
                  className="relative min-w-0 max-w-24 shrink overflow-hidden"
                  data-testid={`commit-ref-${chip.label}`}
                  data-current={chip.current ? "true" : undefined}
                  data-upstream={chip.upstream ? "true" : undefined}
                >
                  {chip.local ? null : (
                    <CloudUpload
                      className="size-3 shrink-0 text-info"
                      aria-hidden
                      data-testid={`commit-ref-cloud-${chip.label}`}
                    />
                  )}
                  <span className="min-w-0 truncate">{chip.label}</span>
                  {chip.local && chip.remotes.length > 0 ? (
                    <CloudUpload
                      className="size-3 shrink-0 text-info"
                      aria-hidden
                      data-testid={`commit-ref-cloud-${chip.label}`}
                    />
                  ) : null}
                  {chip.remotes.length > 0 ? (
                    <span className="sr-only">{` on ${chip.remotes.join(", ")}`}</span>
                  ) : null}
                  {chip.current ? <span className="sr-only"> current branch</span> : null}
                  {chip.upstream ? <span className="sr-only"> tracked upstream</span> : null}
                </Badge>
              ))}
              {hidden > 0 ? (
                <span
                  className="shrink-0 text-[10px] text-ink-faint"
                  data-testid="commit-ref-overflow"
                >
                  {`+${hidden}`}
                </span>
              ) : null}
            </span>
            <span className="sr-only">{accessible}</span>
          </button>
        </HoverCardTrigger>
        <HoverCardContent data-testid={`commit-hover-${entry.shortSha}`}>
          <CommitHoverCard entry={entry} tracking={tracking} now={now} graph={graph} />
        </HoverCardContent>
      </HoverCard>
    </li>
  );
}
