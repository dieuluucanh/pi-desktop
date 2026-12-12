/**
 * Pure lane layout for the rail's commit graph (commit-graph plan).
 *
 * The reader hands rows in Git's topological order. This module walks them once
 * and assigns each commit a lane, then reports the drawable segments that leave
 * the source row's centre toward the next row's centre. The result depends only
 * on the ordered rows, so appending the next page reproduces every earlier row
 * exactly.
 *
 * Lanes are logical indices; a fixed visible budget keeps the commit column
 * stable at every rail width. Lanes past the budget collapse onto one overflow
 * rail instead of silently merging two different ancestries.
 */

/** Visible lane slots before the overflow rail. */
export const GRAPH_LANE_BUDGET = 4;
/** The visible slot the overflow rail is drawn in. */
export const GRAPH_OVERFLOW_LANE = GRAPH_LANE_BUDGET;

/**
 * The row pitch: the height of one row button and the SVG's vertical unit.
 * Shared by the row, the list-level SVG and the lane model so a connector can
 * never land between two rows.
 */
export const GRAPH_ROW_HEIGHT = 24;
/** The gutter's width: the row's leading spacer and the SVG's width. */
export const GRAPH_GUTTER_WIDTH = 35;
/** The row's horizontal padding, where the gutter and the SVG are pinned. */
export const GRAPH_ROW_INSET = 12;
/** Distance between lane centres inside the gutter. */
export const GRAPH_LANE_PITCH = 7;
/** Centre of lane 0 inside the gutter. */
export const GRAPH_LANE_LEFT = 4;

/** The centre x of a display slot (a lane index or the overflow rail). */
export function laneX(lane: number): number {
  return GRAPH_LANE_LEFT + lane * GRAPH_LANE_PITCH;
}

/**
 * How a segment leaves its row:
 * - `lane` continues straight down the same slot,
 * - `fanout` departs the dot into another slot (including a feeder joining a
 *   lane that already waits for the same parent),
 * - `join` arrives at the next row's dot from another slot,
 * - `overflow` involves the collapsed overflow rail,
 * - `tail` is the open end below the last loaded row.
 */
export type GraphSegmentKind = "lane" | "fanout" | "join" | "overflow" | "tail";

/** Palette index of a visible lane, or the neutral overflow colour. */
export type GraphLaneColor = 0 | 1 | 2 | 3 | "neutral";

/** One stroked segment from a row's centre toward the next row's centre. */
export interface GraphSegment {
  /** Zero-based row the segment leaves. */
  row: number;
  /** Display slot the segment starts at. */
  from: number;
  /** Display slot the segment ends at. */
  to: number;
  kind: GraphSegmentKind;
  color: GraphLaneColor;
  /** The pending parent sha this segment carries. */
  parentSha: string;
  /** True when an endpoint collapses onto the overflow rail. */
  hidden: boolean;
}

export interface GraphRow {
  sha: string;
  /** Visible slot for the commit dot (overflow slot when hidden). */
  lane: number;
  /** True when the commit itself is outside the visible lane budget. */
  hidden: boolean;
  /** Segments leaving this row's centre toward the next centre. */
  segments: GraphSegment[];
  /** Number of occupied lanes past the visible budget at this row. */
  hiddenTracks: number;
  /** True when at least one lane is still waiting for a commit below. */
  continuesBelow: boolean;
  /** True when a parent is outside the loaded rows (page boundary or shallow). */
  parentBelow: boolean;
}

interface PendingLane {
  sha: string | null;
  /** Row where this lane was (re)assigned its current sha; -1 when free. */
  startRow: number;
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
  lanes.push({ sha: null, startRow: -1 });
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

  for (const [rowIndex, entry] of entries.entries()) {
    const incomingLogical: number[] = [];
    for (let index = 0; index < lanes.length; index += 1) {
      if (lanes[index]?.sha === entry.sha) incomingLogical.push(index);
    }

    const node = incomingLogical.length > 0 ? (incomingLogical[0] as number) : freeLane(lanes);

    // Every lane that was waiting for this commit is consumed here.
    for (const index of incomingLogical) {
      const lane = lanes[index];
      if (lane) {
        lane.sha = null;
        lane.startRow = -1;
      }
    }
    if (!incomingLogical.includes(node)) {
      const lane = lanes[node];
      if (lane) {
        lane.sha = null;
        lane.startRow = -1;
      }
    }

    const assigned = new Set<number>();
    const started: number[] = [];
    const feeders: number[] = [];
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
      const lane = lanes[target] ?? { sha: null, startRow: -1 };
      // A parent that finds a lane already waiting for it does not start a new
      // occupancy: it only adds a feeder connector from the dot into that lane.
      const feeder = lane.sha === parentSha && target !== node;
      lane.sha = parentSha;
      lane.startRow = feeder ? lane.startRow : rowIndex;
      lanes[target] = lane;
      if (feeder) feeders.push(target);
      else started.push(target);
    });
    if (entry.parents.length === 0) {
      const lane = lanes[node];
      if (lane) {
        lane.sha = null;
        lane.startRow = -1;
      }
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
      segments: laneSegments(entries, rowIndex, node, lanes, feeders),
      hiddenTracks,
      continuesBelow,
      parentBelow: entry.parents.some((parent) => !known.has(parent)),
    });
  }

  return rows;
}

/**
 * The segments leaving `rowIndex`'s centre. Every occupied lane is live after
 * the source row; a lane that started at this row leaves the dot, a carried
 * lane leaves its own slot, and the next row's dot is the destination only
 * when that dot consumes the lane's pending parent.
 */
function laneSegments(
  entries: readonly { sha: string }[],
  rowIndex: number,
  node: number,
  lanes: readonly PendingLane[],
  feeders: readonly number[],
): GraphSegment[] {
  const next = entries[rowIndex + 1];
  const nextSha = next?.sha;
  // The next row's dot sits on the lowest lane waiting for its commit.
  const nextDot = nextSha === undefined ? null : laneWaitingFor([...lanes], nextSha);
  const dotSlot = nextDot === null ? null : slotOf(nextDot);
  const segments: GraphSegment[] = [];
  const seen = new Set<string>();

  const push = (segment: GraphSegment) => {
    const key = `${segment.from}:${segment.to}:${segment.kind}`;
    if (seen.has(key)) return;
    seen.add(key);
    segments.push(segment);
  };

  for (let laneIndex = 0; laneIndex < lanes.length; laneIndex += 1) {
    const lane = lanes[laneIndex];
    if (lane?.sha == null) continue;
    const hidden = laneIndex >= GRAPH_LANE_BUDGET;
    const startedHere = lane.startRow === rowIndex;
    const from = startedHere ? slotOf(node) : slotOf(laneIndex);
    const to =
      nextSha !== undefined && lane.sha === nextSha && dotSlot !== null
        ? dotSlot
        : slotOf(laneIndex);

    if (nextSha === undefined) {
      // The last loaded row: an open tail toward the list's bottom edge.
      push({
        row: rowIndex,
        from,
        to: slotOf(laneIndex),
        kind: "tail",
        color: hidden ? "neutral" : toColor(slotOf(laneIndex)),
        parentSha: lane.sha,
        hidden,
      });
      continue;
    }

    // A lane that departs the dot and keeps going is a fan-out; arriving at the
    // very next dot (whether the lane just started or was carried) is a join, so
    // the connector keeps the colour of the lane it came from.
    const landedOnNextDot = dotSlot !== null && to === dotSlot;
    const kind: GraphSegmentKind = hidden
      ? "overflow"
      : from === to
        ? "lane"
        : startedHere && !landedOnNextDot
          ? "fanout"
          : "join";
    const color: GraphLaneColor = hidden
      ? "neutral"
      : kind === "fanout"
        ? toColor(to)
        : toColor(from);
    push({ row: rowIndex, from, to, kind, color, parentSha: lane.sha, hidden });
  }

  // Feeders leave the dot and join a lane that already waits for the same
  // parent; they are drawn on top of that lane's continuation.
  for (const laneIndex of feeders) {
    const lane = lanes[laneIndex];
    if (lane?.sha == null) continue;
    const hidden = laneIndex >= GRAPH_LANE_BUDGET;
    const from = slotOf(node);
    const to =
      nextSha !== undefined && lane.sha === nextSha && dotSlot !== null
        ? dotSlot
        : slotOf(laneIndex);
    push({
      row: rowIndex,
      from,
      to,
      kind: hidden ? "overflow" : "fanout",
      color: hidden ? "neutral" : toColor(to),
      parentSha: lane.sha,
      hidden: hidden || node >= GRAPH_LANE_BUDGET,
    });
  }

  return segments;
}

/** A visible slot's palette index; `slotOf` already constrained it to 0..4. */
function toColor(slot: number): GraphLaneColor {
  if (slot === 0) return 0;
  if (slot === 1) return 1;
  if (slot === 2) return 2;
  if (slot === 3) return 3;
  return "neutral";
}
