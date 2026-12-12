import { describe, expect, it } from "vitest";
import {
  GRAPH_LANE_BUDGET,
  GRAPH_OVERFLOW_LANE,
  graphRows,
} from "../../src/renderer/src/rail/history-graph";

/**
 * Pure lane layout (commit-graph plan step 4).
 *
 * Geometry is derived only from the ordered rows, so the tests pin the shapes
 * the SVG draws: a single lane for linear history, joins at merges, separate
 * tips for disconnected histories, a bounded overflow rail, and identical
 * earlier rows after a page is appended.
 */

const commit = (sha: string, parents: string[] = []) => ({ sha, parents });
const lanes = (rows: ReturnType<typeof graphRows>) => rows.map((row) => row.lane);

describe("graphRows", () => {
  it("draws one lane for a linear history", () => {
    const rows = graphRows([commit("c", ["b"]), commit("b", ["a"]), commit("a")]);
    expect(lanes(rows)).toEqual([0, 0, 0]);
    expect(rows[2]?.continuesBelow).toBe(false);
  });

  it("joins a merge into the first lane and continues the second", () => {
    const rows = graphRows([
      commit("m", ["a", "b"]),
      commit("a", ["base"]),
      commit("b", ["base"]),
      commit("base"),
    ]);
    expect(rows[0]?.segments.map((segment) => [segment.from, segment.to])).toEqual([
      [0, 0],
      [0, 1],
    ]);
    // The two lanes converge at the shared parent row.
    expect(rows[3]?.lane).toBe(0);
  });

  it("does not move existing lanes to fit a later row", () => {
    const rows = graphRows([
      commit("m", ["a", "b"]),
      commit("a", ["base"]),
      commit("b", ["base"]),
      commit("base"),
    ]);
    // The first-parent lane stays at 0 on every row; the side lane is 1.
    expect(lanes(rows)).toEqual([0, 0, 1, 0]);
  });

  it("keeps disconnected tips on the first free lane", () => {
    const rows = graphRows([commit("a"), commit("b")]);
    expect(lanes(rows)).toEqual([0, 0]);
    expect(rows[0]?.continuesBelow).toBe(false);
    expect(rows[1]?.continuesBelow).toBe(false);
  });

  it("fans an octopus merge out to each parent", () => {
    const rows = graphRows([commit("m", ["a", "b", "c"]), commit("a"), commit("b"), commit("c")]);
    expect(rows[0]?.segments.map((segment) => segment.to)).toEqual([0, 1, 2]);
    expect(new Set(lanes(rows.slice(1)))).toEqual(new Set([0, 1, 2]));
  });

  it("collapses lanes past the budget onto one overflow rail", () => {
    const parents = Array.from({ length: GRAPH_LANE_BUDGET + 3 }, (_, index) => `p${index}`);
    const rows = graphRows([commit("m", parents), ...parents.map((sha) => commit(sha))]);
    const first = rows[0];
    expect(first?.hiddenTracks).toBeGreaterThan(0);
    expect(first?.segments.some((segment) => segment.to === GRAPH_OVERFLOW_LANE)).toBe(true);
    expect(first?.segments.every((segment) => segment.to <= GRAPH_OVERFLOW_LANE)).toBe(true);
    const last = rows.at(-1);
    expect(last?.lane).toBeGreaterThanOrEqual(GRAPH_OVERFLOW_LANE);
    expect(last?.hidden).toBe(true);
  });

  it("marks a parent outside the loaded window", () => {
    const rows = graphRows([commit("a", ["gone"])]);
    expect(rows[0]?.parentBelow).toBe(true);
    // The unresolved parent still occupies a lane below this row.
    expect(rows[0]?.continuesBelow).toBe(true);
  });

  it("reproduces earlier lanes and completed intervals after appending a page", () => {
    const all = [
      commit("m", ["a", "b"]),
      commit("a", ["base"]),
      commit("b", ["base"]),
      commit("base"),
    ];
    const prefix = graphRows(all.slice(0, 2));
    const full = graphRows(all);
    const marks = (rows: ReturnType<typeof graphRows>) =>
      rows.map((row) => ({ lane: row.lane, hidden: row.hidden }));
    // Everything above the old last row is byte-identical.
    expect(marks(prefix.slice(0, 1))).toEqual(marks(full.slice(0, 1)));
    expect(prefix[0]?.segments).toEqual(full[0]?.segments);
    // Only the old bottom tails resolve into completed intervals.
    expect(prefix[1]?.segments.every((segment) => segment.kind === "tail")).toBe(true);
    expect(full[1]?.segments.every((segment) => segment.kind === "lane")).toBe(true);
  });
});

/**
 * Full row-to-row segments (continuous-graph plan step 1).
 *
 * These are the stroked intervals the list-level SVG draws; they replaced the
 * old row-local half-edges when the per-row cell was deleted.
 */
const segmentsOf = (rows: ReturnType<typeof graphRows>) => rows.flatMap((row) => row.segments);

describe("graph segments", () => {
  it("runs a straight lane between every pair of linear commits", () => {
    const rows = graphRows([commit("c", ["b"]), commit("b", ["a"]), commit("a")]);
    expect(rows[0]?.segments).toEqual([
      { row: 0, from: 0, to: 0, kind: "lane", color: 0, parentSha: "b", hidden: false },
    ]);
    expect(rows[1]?.segments).toEqual([
      { row: 1, from: 0, to: 0, kind: "lane", color: 0, parentSha: "a", hidden: false },
    ]);
    // The root has no parent, so nothing leaves its centre.
    expect(rows[2]?.segments).toEqual([]);
  });

  it("leaves no segment from an isolated commit", () => {
    expect(graphRows([commit("a")])[0]?.segments).toEqual([]);
  });

  it("does not link lane reuse across a gap", () => {
    const rows = graphRows([commit("a", ["p"]), commit("p"), commit("b", ["q"]), commit("q")]);
    expect(rows[0]?.segments).toEqual([
      { row: 0, from: 0, to: 0, kind: "lane", color: 0, parentSha: "p", hidden: false },
    ]);
    // Between the two roots nothing is pending, so no stroke crosses the gap.
    expect(rows[1]?.segments).toEqual([]);
    expect(rows[2]?.segments).toEqual([
      { row: 2, from: 0, to: 0, kind: "lane", color: 0, parentSha: "q", hidden: false },
    ]);
    expect(rows[3]?.segments).toEqual([]);
  });

  it("carries a side lane and converges it into the shared parent dot", () => {
    const rows = graphRows([
      commit("m", ["a", "b"]),
      commit("a", ["base"]),
      commit("b", ["base"]),
      commit("base"),
    ]);
    // Row 0 fans out from the dot to lane 1 in lane 1's colour.
    expect(rows[0]?.segments).toEqual([
      { row: 0, from: 0, to: 0, kind: "lane", color: 0, parentSha: "a", hidden: false },
      { row: 0, from: 0, to: 1, kind: "fanout", color: 1, parentSha: "b", hidden: false },
    ]);
    // Row 1 carries both lanes in their own colours.
    expect(rows[1]?.segments).toEqual([
      { row: 1, from: 0, to: 0, kind: "lane", color: 0, parentSha: "base", hidden: false },
      { row: 1, from: 1, to: 1, kind: "lane", color: 1, parentSha: "b", hidden: false },
    ]);
    // Row 2: the side lane bends from `b` into `base` on lane 0.
    expect(rows[2]?.segments).toEqual([
      { row: 2, from: 0, to: 0, kind: "lane", color: 0, parentSha: "base", hidden: false },
      { row: 2, from: 1, to: 0, kind: "join", color: 1, parentSha: "base", hidden: false },
    ]);
    expect(rows[3]?.segments).toEqual([]);
  });

  it("never ends a segment on an unrelated dot", () => {
    const rows = graphRows([
      commit("m", ["a", "b"]),
      commit("a", ["base"]),
      commit("b", ["base"]),
      commit("base"),
    ]);
    for (const row of rows) {
      for (const segment of row.segments) {
        if (segment.kind === "join") {
          expect(rows[segment.row + 1]?.sha).toBe(segment.parentSha);
        }
      }
    }
  });

  it("feeds an extra parent into the lane already waiting for it", () => {
    const rows = graphRows([
      commit("x", ["a"]),
      commit("a", ["p"]),
      commit("y", ["z", "p"]),
      commit("z"),
      commit("p"),
    ]);
    // `y` starts at lane 1 and sends a feeder into lane 0, which already waits
    // for `p`; the lane itself keeps its own straight segment.
    expect(rows[2]?.segments).toEqual([
      { row: 2, from: 0, to: 0, kind: "lane", color: 0, parentSha: "p", hidden: false },
      { row: 2, from: 1, to: 1, kind: "lane", color: 1, parentSha: "z", hidden: false },
      { row: 2, from: 1, to: 0, kind: "fanout", color: 0, parentSha: "p", hidden: false },
    ]);
    // Only one occupancy remains for `p`, so `p` is reached once.
    expect(rows[4]?.sha).toBe("p");
    expect(rows.filter((row) => row.sha === "p")).toHaveLength(1);
  });

  it("collapses hidden lanes into one neutral overflow stroke", () => {
    const parents = Array.from({ length: GRAPH_LANE_BUDGET + 3 }, (_, index) => `p${index}`);
    const rows = graphRows([commit("m", parents), ...parents.map((sha) => commit(sha))]);
    const overflow = rows[0]?.segments.filter((segment) => segment.kind === "overflow") ?? [];
    // Three hidden parents leave the dot but share one drawn rail.
    expect(overflow).toHaveLength(1);
    expect(overflow[0]).toMatchObject({ from: 0, to: GRAPH_OVERFLOW_LANE, color: "neutral" });
    expect(rows[0]?.segments.filter((segment) => segment.kind === "fanout")).toHaveLength(3);
  });

  it("draws a dashed open tail for a parent outside the loaded window", () => {
    const rows = graphRows([commit("a", ["gone"])]);
    expect(rows[0]?.segments).toEqual([
      { row: 0, from: 0, to: 0, kind: "tail", color: 0, parentSha: "gone", hidden: false },
    ]);
  });

  it("keeps completed intervals identical after appending a page", () => {
    const prefix = graphRows([commit("m", ["a", "b"]), commit("a", ["base"])]);
    const full = graphRows([
      commit("m", ["a", "b"]),
      commit("a", ["base"]),
      commit("b", ["base"]),
      commit("base"),
    ]);
    expect(prefix[0]?.segments).toEqual(full[0]?.segments);
    // The formerly open tails become completed intervals below the old last row.
    expect(prefix[1]?.segments.map((segment) => segment.kind)).toEqual(["tail", "tail"]);
    expect(full[1]?.segments.map((segment) => segment.kind)).toEqual(["lane", "lane"]);
    expect(segmentsOf(full).slice(0, 2)).toEqual(segmentsOf(prefix).slice(0, 2));
  });
});
