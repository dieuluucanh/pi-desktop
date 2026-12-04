/**
 * Pure lane layout for the rail's commit graph (commit-graph plan step 4).
 *
 * The reader hands rows in Git's topological order. This module walks them once
 * and assigns each commit a lane, then reports the connectors that enter it from
 * the row above and leave it toward its parents. The result depends only on the
 * ordered rows, so appending the next page reproduces every earlier row exactly.
 *
 * Lanes are logical indices; a fixed visible budget keeps the commit column
 * stable at every rail width. Lanes past the budget collapse onto one overflow
 * rail instead of silently merging two different ancestries.
 */

/** Visible lane slots before the overflow rail. */
export const GRAPH_LANE_BUDGET = 4;
/** The visible slot the overflow rail is drawn in. */
export const GRAPH_OVERFLOW_LANE = GRAPH_LANE_BUDGET;

export interface GraphEdge {
  /** Visible lane the edge starts from (or the overflow slot). */
  from: number;
  /** Visible lane the edge ends at (or the overflow slot). */
  to: number;
  parentSha: string;
  /** True when either endpoint is outside the visible budget. */
  hidden: boolean;
}

export interface GraphRow {
  sha: string;
  /** Visible slot for the commit dot (overflow slot when hidden). */
  lane: number;
  /** True when the commit itself is outside the visible lane budget. */
  hidden: boolean;
  /** Edges entering the dot from above (merge joins). */
  incoming: GraphEdge[];
  /** Edges leaving the dot toward its parents. */
  outgoing: GraphEdge[];
  /** Visible lanes that pass through this row without a dot. */
  tracks: number[];
  /** Number of occupied lanes past the visible budget at this row. */
  hiddenTracks: number;
  /** True when at least one lane is still waiting for a commit below. */
  continuesBelow: boolean;
  /** True when a parent is outside the loaded rows (page boundary or shallow). */
  parentBelow: boolean;
}

interface PendingLane {
  sha: string | null;
}

/** Visible slot for a logical lane. */
function slotOf(lane: number): number {
  return lane >= GRAPH_LANE_BUDGET ? GRAPH_OVERFLOW_LANE : lane;
}

/** The lowest free logical lane, appending one when every slot is taken. */
function freeLane(lanes: PendingLane[]): number {
  for (let index = 0; index < lanes.length; index += 1) {
    if (lanes[index]?.sha == null) return index;
  }
  lanes.push({ sha: null });
  return lanes.length - 1;
}

/** The visible lane an existing pending parent already occupies, if any. */
function laneWaitingFor(lanes: PendingLane[], sha: string): number | null {
  for (let index = 0; index < lanes.length; index += 1) {
    if (lanes[index]?.sha === sha) return index;
  }
  return null;
}

/**
 * Computes one row per commit, in the order given. The same rows always produce
 * the same geometry, which is what makes appending a page safe.
 */
export function graphRows(
  entries: readonly { sha: string; parents: readonly string[] }[],
): GraphRow[] {
  const known = new Set(entries.map((entry) => entry.sha));
  const lanes: PendingLane[] = [];
  const rows: GraphRow[] = [];

  for (const entry of entries) {
    const incomingLogical: number[] = [];
    for (let index = 0; index < lanes.length; index += 1) {
      if (lanes[index]?.sha === entry.sha) incomingLogical.push(index);
    }

    const node = incomingLogical.length > 0 ? (incomingLogical[0] as number) : freeLane(lanes);
    const tracks: number[] = [];
    for (let index = 0; index < lanes.length; index += 1) {
      if (index === node) continue;
      if (lanes[index]?.sha == null) continue;
      if (incomingLogical.includes(index)) continue;
      tracks.push(slotOf(index));
    }

    // Every lane that was waiting for this commit is consumed here.
    for (const index of incomingLogical) {
      const lane = lanes[index];
      if (lane) lane.sha = null;
    }
    if (!incomingLogical.includes(node)) {
      const lane = lanes[node];
      if (lane) lane.sha = null;
    }

    const incoming: GraphEdge[] = [];
    for (const index of incomingLogical) {
      if (index === node) continue;
      incoming.push({
        from: slotOf(index),
        to: slotOf(node),
        parentSha: entry.sha,
        hidden: index >= GRAPH_LANE_BUDGET || node >= GRAPH_LANE_BUDGET,
      });
    }

    const outgoing: GraphEdge[] = [];
    const assigned = new Set<number>();
    entry.parents.forEach((parentSha, position) => {
      let target: number;
      if (position === 0) {
        target = node;
      } else {
        const existing = laneWaitingFor(lanes, parentSha);
        if (existing !== null && !assigned.has(existing) && existing !== node) {
          target = existing;
        } else {
          target = freeLane(lanes);
        }
      }
      assigned.add(target);
      const lane = lanes[target] ?? { sha: null };
      lane.sha = parentSha;
      lanes[target] = lane;
      if (target !== node) {
        outgoing.push({
          from: slotOf(node),
          to: slotOf(target),
          parentSha,
          hidden: node >= GRAPH_LANE_BUDGET || target >= GRAPH_LANE_BUDGET,
        });
      }
    });
    if (entry.parents.length === 0) {
      const lane = lanes[node];
      if (lane) lane.sha = null;
    }

    let hiddenTracks = 0;
    let continuesBelow = false;
    for (let index = 0; index < lanes.length; index += 1) {
      if (lanes[index]?.sha == null) continue;
      continuesBelow = true;
      if (index >= GRAPH_LANE_BUDGET) hiddenTracks += 1;
    }

    rows.push({
      sha: entry.sha,
      lane: slotOf(node),
      hidden: node >= GRAPH_LANE_BUDGET,
      incoming,
      outgoing,
      tracks: [...new Set(tracks)].sort((left, right) => left - right),
      hiddenTracks,
      continuesBelow,
      parentBelow: entry.parents.some((parent) => !known.has(parent)),
    });
  }

  return rows;
}
