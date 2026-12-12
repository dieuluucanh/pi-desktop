import { describe, expect, it } from "vitest";
import { readHistoryRefs, trackingOf, upstreamState } from "../../src/git/history-refs";
import { createFakeGitRunner, createNodeGitRunner, type FakeGitSpec } from "../../src/git/runner";
import { gitFixture } from "./fixture";

/**
 * History ref observation (commit-graph plan step 1).
 *
 * The key decides when History reloads, so the tests pin: stable digests,
 * movement of refs HEAD does not follow, tracking changes without a HEAD move,
 * and inconclusive reads as `ok: false` rather than an empty inventory.
 */

const ROOT = "/work/repo";
const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);

const FORMAT = "--format=%(refname)%00%(objectname)%00%(*objectname)%00%(symref)%00%(upstream)%00";

function record(refname: string, oid: string, symref = "", upstream = "", peeled = "") {
  return [refname, oid, peeled, symref, upstream, ""].join("\u0000");
}

function specs(
  options: {
    inventory: string;
    headRef?: string | null;
    head?: string | null;
    inventorySpec?: Partial<FakeGitSpec>;
    headRefSpec?: Partial<FakeGitSpec>;
    headSpec?: Partial<FakeGitSpec>;
  } = { inventory: "" },
): FakeGitSpec[] {
  const headRef = options.headRef === undefined ? "refs/heads/main" : options.headRef;
  const head = options.head === undefined ? A : options.head;
  return [
    {
      args: ["for-each-ref", FORMAT, "refs/heads", "refs/remotes", "refs/tags"],
      exact: true,
      stdout: options.inventory,
      ...options.inventorySpec,
    },
    {
      args: ["symbolic-ref", "-q", "HEAD"],
      exact: true,
      stdout: headRef === null ? "" : `${headRef}\n`,
      code: headRef === null ? 1 : 0,
      ...options.headRefSpec,
    },
    {
      args: ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
      exact: true,
      stdout: head === null ? "" : `${head}\n`,
      code: head === null ? 1 : 0,
      ...options.headSpec,
    },
  ];
}

describe("readHistoryRefs", () => {
  it("parses refs, types them by namespace and derives the walk tips", async () => {
    const runner = createFakeGitRunner(
      specs({
        inventory: [
          record("refs/heads/main", A, "", "refs/remotes/origin/main"),
          record("refs/remotes/origin/main", A),
          record("refs/remotes/origin/HEAD", A, "refs/remotes/origin/main"),
          record("refs/tags/v1", C, "", "", B),
        ].join("\n"),
      }),
    );
    const result = await readHistoryRefs(runner, ROOT);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const refs = result.refs;
    expect(refs.headRef).toBe("refs/heads/main");
    expect(refs.headOid).toBe(A);
    expect(refs.upstreamRef).toBe("refs/remotes/origin/main");
    expect(refs.refs.find((ref) => ref.kind === "tag")?.oid).toBe(B);
    // The remote HEAD alias is not a tip; the tag alone is not walked.
    expect(refs.tips).toEqual([A]);
    expect(upstreamState(refs)).toEqual({
      state: "resolved",
      refname: "refs/remotes/origin/main",
      sha: A,
    });
  });

  it("is stable for an unchanged repository and moves with any ref", async () => {
    const inventory = [
      record("refs/heads/main", A, "", "refs/remotes/origin/main"),
      record("refs/remotes/origin/main", A),
      record("refs/heads/feature", B),
    ].join("\n");
    const first = await readHistoryRefs(createFakeGitRunner(specs({ inventory })), ROOT);
    const second = await readHistoryRefs(createFakeGitRunner(specs({ inventory })), ROOT);
    expect(first.ok && second.ok && first.refs.key).toBe(second.ok ? second.refs.key : null);

    // A branch HEAD does not follow moved: this is the bug the old key missed.
    const movedInventory = inventory.replace(
      record("refs/heads/feature", B),
      record("refs/heads/feature", C),
    );
    const moved = await readHistoryRefs(
      createFakeGitRunner(specs({ inventory: movedInventory })),
      ROOT,
    );
    expect(moved.ok && first.ok && moved.refs.key).not.toBe(first.ok ? first.refs.key : null);
  });

  it("changes when the upstream changes without a HEAD move", async () => {
    const original = [
      record("refs/heads/main", A, "", "refs/remotes/origin/main"),
      record("refs/remotes/origin/main", A),
      record("refs/remotes/upstream/main", B),
    ].join("\n");
    const retargeted = [
      record("refs/heads/main", A, "", "refs/remotes/upstream/main"),
      record("refs/remotes/origin/main", A),
      record("refs/remotes/upstream/main", B),
    ].join("\n");
    const left = await readHistoryRefs(createFakeGitRunner(specs({ inventory: original })), ROOT);
    const right = await readHistoryRefs(
      createFakeGitRunner(specs({ inventory: retargeted })),
      ROOT,
    );
    expect(left.ok && left.refs.upstreamRef).toBe("refs/remotes/origin/main");
    expect(right.ok && right.refs.upstreamRef).toBe("refs/remotes/upstream/main");
    expect(left.ok && right.ok && left.refs.key).not.toBe(right.ok ? right.refs.key : null);
  });

  it("reports a gone upstream as a name with no tip", async () => {
    const runner = createFakeGitRunner(
      specs({
        inventory: record("refs/heads/main", A, "", "refs/remotes/origin/gone"),
      }),
    );
    const result = await readHistoryRefs(runner, ROOT);
    expect(result.ok && upstreamState(result.refs)).toEqual({
      state: "gone",
      refname: "refs/remotes/origin/gone",
    });
  });

  it("keeps an unborn HEAD readable and includes fetched remote tips", async () => {
    const runner = createFakeGitRunner(
      specs({
        inventory: [
          record("refs/heads/main", A, "", "refs/remotes/origin/main"),
          record("refs/remotes/origin/main", B),
        ].join("\n"),
        head: null,
      }),
    );
    const result = await readHistoryRefs(runner, ROOT);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.refs.headOid).toBeNull();
    expect(result.refs.tips).toEqual([A, B].sort());
    expect(trackingOf(result.refs).upstream).toEqual({
      state: "resolved",
      refname: "refs/remotes/origin/main",
      sha: B,
    });
  });

  it("adds a detached HEAD to the walk tips", async () => {
    const runner = createFakeGitRunner(
      specs({
        inventory: record("refs/heads/main", A),
        headRef: null,
        head: C,
      }),
    );
    const result = await readHistoryRefs(runner, ROOT);
    expect(result.ok && result.refs.tips).toEqual([A, C].sort());
    expect(result.ok && result.refs.headRef).toBeNull();
  });

  it("treats a truncated or timed-out inventory as inconclusive", async () => {
    for (const inventorySpec of [{ stdoutTruncated: true }, { timedOut: true }]) {
      const runner = createFakeGitRunner(specs({ inventory: "", inventorySpec }));
      const result = await readHistoryRefs(runner, ROOT);
      expect(result.ok).toBe(false);
    }
  });

  it("treats a malformed ref record as inconclusive", async () => {
    const runner = createFakeGitRunner(specs({ inventory: "not a ref record" }));
    expect(await readHistoryRefs(runner, ROOT)).toEqual({ ok: false });
  });

  it("reads a real repository, including a tag and a second branch", async () => {
    const fixture = await gitFixture();
    try {
      if (fixture.skipReason) return;
      await fixture.git(["branch", "feature"]);
      await fixture.git(["tag", "v1"]);
      const result = await readHistoryRefs(createNodeGitRunner(), fixture.root);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.refs.headRef).toBe("refs/heads/main");
      expect(result.refs.refs.some((ref) => ref.refname === "refs/heads/feature")).toBe(true);
      expect(result.refs.refs.some((ref) => ref.refname === "refs/tags/v1")).toBe(true);
      const again = await readHistoryRefs(createNodeGitRunner(), fixture.root);
      expect(again.ok && again.refs.key).toBe(result.refs.key);
    } finally {
      await fixture.cleanup();
    }
  });
});
