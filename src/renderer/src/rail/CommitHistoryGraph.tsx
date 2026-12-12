/**
 * The Commit History graph, drawn once for the whole loaded list.
 *
 * A single SVG behind the rows (and above their hover backgrounds) keeps every
 * connector continuous: a straight lane runs through row boundaries, a fan-out
 * or join is one cubic with vertical tangents, and the paths and ordinary dots
 * share their lane's colour. The overlay is pointer-transparent and hidden from
 * assistive tech, so the row button stays the only focus target.
 */

import type { GitCommitEntry, GitLogTracking } from "../../../shared/git";
import type { GraphLaneColor, GraphRow, GraphSegment } from "./history-graph";
import {
  GRAPH_GUTTER_WIDTH,
  GRAPH_LANE_BUDGET,
  GRAPH_OVERFLOW_LANE,
  GRAPH_ROW_HEIGHT,
  GRAPH_ROW_INSET,
  laneX,
} from "./history-graph";
import { isUpstreamTip } from "./history-view";

/*
 * Tailwind reads class names from source text, so the palette is a literal
 * table instead of a template string. Every slot maps to one token declared in
 * `styles/tokens.css`.
 */
const LANE_STROKE = [
  "stroke-graph-lane-1",
  "stroke-graph-lane-2",
  "stroke-graph-lane-3",
  "stroke-graph-lane-4",
] as const;
const LANE_FILL = [
  "fill-graph-lane-1",
  "fill-graph-lane-2",
  "fill-graph-lane-3",
  "fill-graph-lane-4",
] as const;

function laneColorClass(color: GraphLaneColor): string {
  return color === "neutral" ? "stroke-ink-faint" : (LANE_STROKE[color] ?? "stroke-ink-faint");
}

/** The dot's fill class: a lane colour, or the HEAD accent on the tip row. */
function dotClass(color: GraphLaneColor, head: boolean): string {
  if (head) return "fill-accent";
  return color === "neutral" ? "fill-ink-faint" : (LANE_FILL[color] ?? "fill-ink-faint");
}

/** A coordinate with float noise trimmed, so the path text stays stable. */
function n(value: number): number {
  return Math.round(value * 100) / 100;
}

/** The segment's `d`: straight down a slot, or one full-interval cubic bend. */
function segmentPath(segment: GraphSegment): string {
  const start = segment.row * GRAPH_ROW_HEIGHT + GRAPH_ROW_HEIGHT / 2;
  const end =
    segment.kind === "tail" ? (segment.row + 1) * GRAPH_ROW_HEIGHT : start + GRAPH_ROW_HEIGHT;
  const from = laneX(segment.from);
  const to = laneX(segment.to);
  if (from === to) return `M ${from} ${start} L ${to} ${end}`;
  const bend = 0.8 * (end - start);
  return `M ${from} ${start} C ${from} ${n(start + bend)} ${to} ${n(end - bend)} ${to} ${end}`;
}

export interface CommitHistoryGraphProps {
  /** One layout row per entry, in the same order. */
  rows: readonly GraphRow[];
  /** The entries whose dots and tip markers the graph draws. */
  entries: readonly GitCommitEntry[];
  tracking: GitLogTracking | null;
}

export function CommitHistoryGraph({ rows, entries, tracking }: CommitHistoryGraphProps) {
  if (rows.length === 0) return null;
  const height = rows.length * GRAPH_ROW_HEIGHT;

  return (
    <svg
      className="pointer-events-none absolute top-0 overflow-visible"
      style={{ left: GRAPH_ROW_INSET }}
      width={GRAPH_GUTTER_WIDTH}
      height={height}
      viewBox={`0 0 ${GRAPH_GUTTER_WIDTH} ${height}`}
      aria-hidden="true"
      focusable="false"
      data-testid="commit-graph"
      data-lanes={GRAPH_LANE_BUDGET}
      data-overflow-lane={GRAPH_OVERFLOW_LANE}
    >
      {rows.flatMap((row) =>
        row.segments.map((segment, index) => {
          const dashed = segment.kind === "overflow" || segment.kind === "tail";
          return (
            <path
              key={`segment-${segment.row}-${segment.from}-${segment.to}-${index}`}
              d={segmentPath(segment)}
              fill="none"
              className={laneColorClass(segment.color)}
              strokeWidth={1.2}
              strokeDasharray={dashed ? "2 2" : undefined}
              data-graph-row={segment.row}
              data-graph-from={segment.from}
              data-graph-to={segment.to}
              data-graph-kind={segment.kind}
              data-graph-color={segment.color}
            />
          );
        }),
      )}

      {rows.map((row, index) => {
        const entry = entries[index];
        if (entry === undefined) return null;
        const head = entry.head;
        const upstream = isUpstreamTip(tracking, entry.sha);
        const cx = laneX(row.lane);
        const cy = index * GRAPH_ROW_HEIGHT + GRAPH_ROW_HEIGHT / 2;
        const color: GraphLaneColor = row.hidden ? "neutral" : (row.lane as GraphLaneColor);
        return (
          <g
            key={`marker-${row.sha}`}
            data-testid={`commit-graph-${entry.shortSha}`}
            data-head={head ? "true" : undefined}
            data-upstream={upstream ? "true" : undefined}
            data-lane={row.lane}
          >
            {upstream ? (
              <circle
                cx={cx}
                cy={cy}
                r={5}
                className="fill-none stroke-info"
                strokeWidth={1.2}
                data-graph-tip="upstream"
              />
            ) : null}
            {row.hidden ? (
              <rect
                x={cx - 2.6}
                y={cy - 2.6}
                width={5.2}
                height={5.2}
                rx={0.8}
                className="fill-ink-faint"
                data-graph-dot="hidden"
                data-graph-color="neutral"
              />
            ) : (
              <circle
                cx={cx}
                cy={cy}
                r={head ? 3.6 : 2.8}
                className={dotClass(color, head)}
                data-graph-dot="true"
                data-graph-color={color}
              />
            )}
          </g>
        );
      })}
    </svg>
  );
}
