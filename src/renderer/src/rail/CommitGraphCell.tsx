/**
 * One commit row's graph gutter (commit-graph plan step 5).
 *
 * A fixed-width cell the same height as the 24 px row, so connectors line up row
 * to row. The SVG is decorative: the row button carries the accessible text.
 */

import type { GraphEdge, GraphRow } from "./history-graph";
import { GRAPH_LANE_BUDGET, GRAPH_OVERFLOW_LANE } from "./history-graph";

const LANE_PX = 7;
const LEFT = 4;
const HEIGHT = 24;
/** Visible lanes plus the overflow rail. */
export const GRAPH_CELL_WIDTH = LEFT + GRAPH_LANE_BUDGET * LANE_PX + 3;

function x(lane: number): number {
  return LEFT + lane * LANE_PX;
}

function edgePath(edge: GraphEdge, from: number, to: number): string {
  const start = x(edge.from);
  const end = x(edge.to);
  return `M ${start} ${from} Q ${start} ${(from + to) / 2} ${end} ${to}`;
}

export interface CommitGraphCellProps {
  row: GraphRow;
  /** True for the commit HEAD points at. */
  head: boolean;
  /** True for the configured upstream's tip. */
  upstream: boolean;
  shortSha: string;
}

export function CommitGraphCell({ row, head, upstream, shortSha }: CommitGraphCellProps) {
  const node = x(row.lane);
  const overflow = x(GRAPH_OVERFLOW_LANE);
  return (
    <svg
      width={GRAPH_CELL_WIDTH}
      height={HEIGHT}
      viewBox={`0 0 ${GRAPH_CELL_WIDTH} ${HEIGHT}`}
      className="shrink-0 overflow-visible"
      aria-hidden="true"
      focusable="false"
      data-testid={`commit-graph-${shortSha}`}
      data-head={head ? "true" : undefined}
      data-upstream={upstream ? "true" : undefined}
    >
      {row.hiddenTracks > 0 ? (
        <line
          x1={overflow}
          y1={0}
          x2={overflow}
          y2={HEIGHT}
          className="stroke-ink-faint"
          strokeWidth={1}
          strokeDasharray="1 2"
          opacity={0.7}
        />
      ) : null}
      {row.tracks.map((lane) => (
        <line
          key={`track-${lane}`}
          x1={x(lane)}
          y1={0}
          x2={x(lane)}
          y2={HEIGHT}
          className="stroke-line"
          strokeWidth={1.2}
        />
      ))}
      {row.incoming.map((edge) => (
        <path
          key={`in-${edge.parentSha}-${edge.from}-${edge.to}`}
          d={edgePath(edge, 0, HEIGHT / 2)}
          fill="none"
          className={edge.hidden ? "stroke-ink-faint" : "stroke-line"}
          strokeWidth={1.2}
          strokeDasharray={edge.hidden ? "1 2" : undefined}
        />
      ))}
      {row.outgoing.map((edge) => (
        <path
          key={`out-${edge.parentSha}-${edge.from}-${edge.to}`}
          d={edgePath(edge, HEIGHT / 2, HEIGHT)}
          fill="none"
          className={edge.hidden ? "stroke-ink-faint" : "stroke-line"}
          strokeWidth={1.2}
          strokeDasharray={edge.hidden ? "1 2" : undefined}
        />
      ))}
      {upstream ? (
        <circle
          cx={node}
          cy={HEIGHT / 2}
          r={5}
          className="fill-none stroke-info"
          strokeWidth={1.2}
        />
      ) : null}
      {row.hidden ? (
        <rect
          x={node - 2.6}
          y={HEIGHT / 2 - 2.6}
          width={5.2}
          height={5.2}
          className="fill-ink-faint"
          rx={0.8}
        />
      ) : (
        <circle
          cx={node}
          cy={HEIGHT / 2}
          r={head ? 3.6 : 2.8}
          className={head ? "fill-accent" : "fill-ink-faint"}
        />
      )}
    </svg>
  );
}
