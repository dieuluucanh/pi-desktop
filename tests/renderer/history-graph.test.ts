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
    expect(rows.every((row) => row.incoming.length === 0)).toBe(true);
    expect(rows.every((row) => row.outgoing.length === 0)).toBe(true);
    expect(rows[2]?.continuesBelow).toBe(false);
  });

  it("joins a merge into the first lane and continues the second", () => {
    const rows = graphRows([
      commit("m", ["a", "b"]),
      commit("a", ["base"]),
      commit("b", ["base"]),
      commit("base"),
    ]);
    expect(rows[0]?.outgoing).toEqual([{ from: 0, to: 1, parentSha: "b", hidden: false }]);
    expect(rows[1]?.tracks).toEqual([1]);
    expect(rows[2]?.outgoing).toEqual([]);
    // The two lanes converge at the shared parent row.
    expect(rows[3]?.incoming).toEqual([{ from: 1, to: 0, parentSha: "base", hidden: false }]);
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
    expect(rows[0]?.outgoing.map((edge) => edge.to)).toEqual([1, 2]);
    expect(new Set(lanes(rows.slice(1)))).toEqual(new Set([0, 1, 2]));
  });

  it("collapses lanes past the budget onto one overflow rail", () => {
    const parents = Array.from({ length: GRAPH_LANE_BUDGET + 3 }, (_, index) => `p${index}`);
    const rows = graphRows([commit("m", parents), ...parents.map((sha) => commit(sha))]);
    const first = rows[0];
    expect(first?.hiddenTracks).toBeGreaterThan(0);
    expect(first?.outgoing.some((edge) => edge.to === GRAPH_OVERFLOW_LANE)).toBe(true);
    expect(first?.outgoing.every((edge) => edge.to <= GRAPH_OVERFLOW_LANE)).toBe(true);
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

  it("reproduces earlier lanes and edges exactly after appending a page", () => {
    const all = [
      commit("m", ["a", "b"]),
      commit("a", ["base"]),
      commit("b", ["base"]),
      commit("base"),
    ];
    const stable = (rows: ReturnType<typeof graphRows>) =>
      rows.map((row) => ({
        lane: row.lane,
        incoming: row.incoming,
        outgoing: row.outgoing,
        tracks: row.tracks,
        hidden: row.hidden,
      }));
    expect(stable(graphRows(all).slice(0, 2))).toEqual(stable(graphRows(all.slice(0, 2))));
  });
});
