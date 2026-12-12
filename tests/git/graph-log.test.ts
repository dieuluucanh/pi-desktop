import { describe, expect, it } from "vitest";
import { readGraphLog } from "../../src/git/graph-log";
import {
  createFakeGitRunner,
  createNodeGitRunner,
  type FakeGitSpec,
  type GitRunner,
} from "../../src/git/runner";
import { gitFixture, siblingRepo } from "./fixture";

/**
 * The graph-history reader (commit-graph plan step 2).
 *
 * Pins the properties the renderer relies on: every local/remote tip is walked
 * once, decorations are namespace-typed, paging is revision-checked, a verified
 * empty tip set never runs `git log`, and failures are retryable rather than an
 * empty page.
 */

const ROOT = "/work/repo";
const GIT_DIR = "/work/repo/.git";
const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);

const FORMAT = "--format=%(refname)%00%(objectname)%00%(*objectname)%00%(symref)%00%(upstream)%00";

function refRecord(refname: string, oid: string, symref = "", upstream = "", peeled = "") {
  return [refname, oid, peeled, symref, upstream, ""].join("\u0000");
}

function inventory(records: string[]): string {
  return records.join("\n");
}

function logRecord(
  sha: string,
  parents: string,
  subject: string,
  body = "",
  seconds = "1700000000",
): string {
  return [sha, sha.slice(0, 7), subject, "Ada", seconds, parents, body].join("\u0000") + "\u001e";
}

function refSpecs(
  inventoryText: string,
  headRef: string | null = "refs/heads/main",
  head: string | null = A,
) {
  return [
    {
      args: ["for-each-ref", FORMAT, "refs/heads", "refs/remotes", "refs/tags"],
      exact: true,
      stdout: inventoryText,
    },
    {
      args: ["symbolic-ref", "-q", "HEAD"],
      exact: true,
      stdout: headRef === null ? "" : `${headRef}\n`,
      code: headRef === null ? 1 : 0,
    },
    {
      args: ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
      exact: true,
      stdout: head === null ? "" : `${head}\n`,
      code: head === null ? 1 : 0,
    },
  ] satisfies FakeGitSpec[];
}

const TWO_TIPS = inventory([
  refRecord("refs/heads/main", A, "", "refs/remotes/origin/main"),
  refRecord("refs/heads/side", B),
  refRecord("refs/remotes/origin/main", A),
  refRecord("refs/remotes/origin/HEAD", A, "refs/remotes/origin/main"),
]);

const LOG_TWO = logRecord(A, B, "feat: tip") + "\n" + logRecord(B, "", "fix: base");

function reader(inventoryText: string, log: string, options: { head?: string | null } = {}) {
  return createFakeGitRunner([
    ...refSpecs(inventoryText, "refs/heads/main", options.head ?? A),
    { args: ["log"], stdout: log },
  ]);
}

describe("readGraphLog", () => {
  it("walks local and remote tips once, with ordered parents and typed refs", async () => {
    const runner = reader(TWO_TIPS, LOG_TWO);
    const result = await readGraphLog(runner, { root: ROOT, gitDir: GIT_DIR, limit: 30, skip: 0 });
    expect(result.kind).toBe("page");
    if (result.kind !== "page") return;
    expect(result.entries.map((entry) => entry.sha)).toEqual([A, B]);
    expect(result.entries[0]?.parents).toEqual([B]);
    expect(result.entries[0]?.head).toBe(true);
    expect(result.entries[0]?.refs.map((ref) => [ref.kind, ref.label])).toEqual([
      ["local", "main"],
      ["remote", "origin/main"],
    ]);
    expect(result.hasMore).toBe(false);
    expect(result.revision).toMatch(/^[0-9a-f]{32}$/);
    expect(result.tracking).toEqual({
      headSha: A,
      branchRef: "refs/heads/main",
      upstream: { state: "resolved", refname: "refs/remotes/origin/main", sha: A },
    });

    const call = runner.calls.find((entry) => entry.args[0] === "log");
    expect(call?.args).toContain("--topo-order");
    expect(call?.args).toContain("--decorate=full");
    expect(call?.input).toBe(`${A}\n${B}\n`);
  });

  it("never invokes git log for a verified empty tip set", async () => {
    const aliasOnly = inventory([
      refRecord("refs/remotes/origin/HEAD", B, "refs/remotes/origin/main"),
    ]);
    const runner = createFakeGitRunner(refSpecs(aliasOnly, null, null));
    const result = await readGraphLog(runner, { root: ROOT, gitDir: GIT_DIR, limit: 30, skip: 0 });
    expect(result).toMatchObject({ kind: "page", entries: [], hasMore: false });
    expect(runner.calls.some((entry) => entry.args[0] === "log")).toBe(false);
  });

  it("does not walk a tag-only history", async () => {
    const tagOnly = inventory([refRecord("refs/tags/v1", C)]);
    const runner = createFakeGitRunner(refSpecs(tagOnly, null, null));
    const result = await readGraphLog(runner, { root: ROOT, gitDir: GIT_DIR, limit: 30, skip: 0 });
    expect(result).toMatchObject({ kind: "page", entries: [] });
    expect(runner.calls.some((entry) => entry.args[0] === "log")).toBe(false);
  });

  it("reports a changed ref instead of serving an offset page", async () => {
    const runner = reader(TWO_TIPS, LOG_TWO);
    const first = await readGraphLog(runner, {
      root: ROOT,
      gitDir: GIT_DIR,
      limit: 1,
      skip: 0,
    });
    if (first.kind !== "page") throw new Error("expected a page");
    expect(first.hasMore).toBe(true);
    expect(first.entries).toHaveLength(1);

    const stale = await readGraphLog(runner, {
      root: ROOT,
      gitDir: GIT_DIR,
      limit: 1,
      skip: 1,
      revision: "f".repeat(32),
      anchor: A,
    });
    expect(stale).toEqual({ kind: "changed" });
  });

  it("detects an unrelated ref moving during a continuation", async () => {
    const base = createFakeGitRunner([...refSpecs(TWO_TIPS), { args: ["log"], stdout: LOG_TWO }]);
    let refReads = 0;
    const moving: GitRunner = {
      run(root, args, options) {
        if (args[0] === "for-each-ref") {
          refReads += 1;
          if (refReads >= 3) {
            return Promise.resolve({
              args: [...args],
              cwd: root,
              code: 0,
              stdout: TWO_TIPS + "\n" + refRecord("refs/heads/feature", C),
              stderr: "",
              missing: false,
              timedOut: false,
              durationMs: 0,
            });
          }
        }
        return base.run(root, args, options);
      },
    };
    const first = await readGraphLog(moving, { root: ROOT, gitDir: GIT_DIR, limit: 1, skip: 0 });
    if (first.kind !== "page") throw new Error("expected a page");
    const continuation = await readGraphLog(moving, {
      root: ROOT,
      gitDir: GIT_DIR,
      limit: 1,
      skip: 1,
      revision: first.revision,
      anchor: A,
    });
    expect(continuation).toEqual({ kind: "changed" });
  });

  it("checks the anchor row with a one-row overlap", async () => {
    const runner = reader(TWO_TIPS, LOG_TWO);
    const first = await readGraphLog(runner, { root: ROOT, gitDir: GIT_DIR, limit: 1, skip: 0 });
    if (first.kind !== "page") throw new Error("expected a page");
    const mismatched = await readGraphLog(runner, {
      root: ROOT,
      gitDir: GIT_DIR,
      limit: 1,
      skip: 1,
      revision: first.revision,
      anchor: C,
    });
    expect(mismatched).toEqual({ kind: "changed" });
  });

  it("appends the next page after confirming the anchor", async () => {
    const runner = reader(TWO_TIPS, LOG_TWO);
    const first = await readGraphLog(runner, { root: ROOT, gitDir: GIT_DIR, limit: 1, skip: 0 });
    if (first.kind !== "page") throw new Error("expected a page");
    const second = await readGraphLog(runner, {
      root: ROOT,
      gitDir: GIT_DIR,
      limit: 1,
      skip: 1,
      revision: first.revision,
      anchor: A,
    });
    expect(second.kind).toBe("page");
    if (second.kind !== "page") return;
    expect(second.entries.map((entry) => entry.sha)).toEqual([B]);
    expect(second.hasMore).toBe(false);
  });

  it("returns a retryable error, never end-of-history, when git fails", async () => {
    for (const failure of [{ code: 128 }, { timedOut: true }, { stdoutTruncated: true }]) {
      const runner = createFakeGitRunner([...refSpecs(TWO_TIPS), { args: ["log"], ...failure }]);
      const result = await readGraphLog(runner, {
        root: ROOT,
        gitDir: GIT_DIR,
        limit: 30,
        skip: 0,
      });
      expect(result).toMatchObject({ kind: "error", retryable: true });
    }
  });

  it("treats an inconclusive ref read as a retryable error", async () => {
    const runner = createFakeGitRunner([{ args: ["for-each-ref"], exact: true, timedOut: true }]);
    const result = await readGraphLog(runner, { root: ROOT, gitDir: GIT_DIR, limit: 30, skip: 0 });
    expect(result).toMatchObject({ kind: "error", retryable: true });
  });

  it("returns a successful empty page for a fresh git init", async () => {
    const fixture = await gitFixture();
    try {
      if (fixture.skipReason) return;
      const empty = await siblingRepo(fixture, "fresh");
      const result = await readGraphLog(createNodeGitRunner(), {
        root: empty,
        gitDir: `${empty}/.git`,
        limit: 30,
        skip: 0,
      });
      expect(result).toMatchObject({ kind: "page", entries: [], hasMore: false });
    } finally {
      await fixture.cleanup();
    }
  });

  it("pages a real skewed-date DAG without gaps or duplicates", async () => {
    const fixture = await gitFixture();
    try {
      if (fixture.skipReason) return;
      const commit = async (file: string, message: string, date: string) => {
        await fixture.write(file, `${message}\n`);
        await fixture.git(["add", file]);
        await fixture.git(["commit", "-m", message], {
          cwd: fixture.root,
        });
        await fixture.git(["commit", "--amend", "-m", message, `--date=${date}`]);
      };
      await commit("a.txt", "feat: a", "2026-01-01T00:00:00+0000");
      await fixture.git(["checkout", "-b", "side"]);
      await commit("b.txt", "feat: side", "2026-01-02T00:00:00+0000");
      await fixture.git(["checkout", "main"]);
      await commit("c.txt", "feat: main", "2026-01-03T00:00:00+0000");
      await fixture.git(["merge", "--no-ff", "side", "-m", "merge: side"]);

      const whole = await readGraphLog(createNodeGitRunner(), {
        root: fixture.root,
        gitDir: `${fixture.root}/.git`,
        limit: 100,
        skip: 0,
      });
      if (whole.kind !== "page") throw new Error("expected a page");

      const seen: string[] = [];
      let skip = 0;
      let revision = "";
      for (let page = 0; page < 10; page += 1) {
        const result = await readGraphLog(createNodeGitRunner(), {
          root: fixture.root,
          gitDir: `${fixture.root}/.git`,
          limit: 2,
          skip,
          ...(skip > 0 ? { revision, anchor: seen.at(-1) } : {}),
        });
        if (result.kind !== "page") throw new Error(JSON.stringify(result));
        seen.push(...result.entries.map((entry) => entry.sha));
        revision = result.revision;
        if (!result.hasMore) break;
        skip = seen.length;
      }
      expect(seen).toEqual(whole.entries.slice(0, seen.length).map((entry) => entry.sha));
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen.length).toBeGreaterThan(3);
    } finally {
      await fixture.cleanup();
    }
  });
});
