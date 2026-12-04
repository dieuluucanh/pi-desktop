import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  createGitService,
  probeUnmergedPaths,
  probeUnmergedTargets,
  readLog,
  type GitService,
} from "../../src/git/service";
import { createFakeGitRunner, createNodeGitRunner, type FakeGitSpec } from "../../src/git/runner";
import type { GitResult } from "../../src/git/runner";
import type { GitMetadataKind, GitMetadataProbe } from "../../src/git/repo";
import {
  GIT_ACTION_KINDS,
  MAX_STATUS_PATHS,
  type GitAction,
  type GitRepoOperation,
} from "../../src/shared/git";
import { gitFixture, type GitFixture } from "./fixture";

/**
 * The git service (git-checkpoint plan step 6).
 *
 * The fake-runner tests pin the *contract*: the exact argv each action produces,
 * the validation that runs before it, the stdin a commit receives, and the
 * safety hook that must fire before a destructive action. The real-repository
 * tests pin the *outcome*, because argv alone proves nothing.
 */

const ROOT = "/repo";

/** A metadata probe that confirms the Git directory and no markers. */
function operationAbsent(gitDir = `${ROOT}/.git`): GitMetadataProbe {
  return async (target) => (target === gitDir ? "directory" : null);
}

/** A `stat`-backed metadata probe for the real-repository tests. */
async function metadataKind(target: string): Promise<GitMetadataKind | null> {
  try {
    const info = await stat(target);
    if (info.isFile()) return "file";
    if (info.isDirectory()) return "directory";
    return "other";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") return null;
    if (code === "ENOTDIR") return "other";
    throw error;
  }
}

/** A metadata probe with one explicit operation marker. */
function operationMarked(
  operation: Exclude<GitRepoOperation, "unknown">,
  gitDir = `${ROOT}/.git`,
): GitMetadataProbe {
  const markers: Record<string, string> = {
    merge: "MERGE_HEAD",
    rebase: "rebase-merge",
    "rebase-apply": "rebase-apply",
    "cherry-pick": "CHERRY_PICK_HEAD",
    revert: "REVERT_HEAD",
    sequencer: "sequencer/todo",
  };
  const marker = markers[operation];
  return async (target) => {
    if (target === gitDir) return "directory";
    if (target === `${gitDir}/${marker}`) {
      return operation === "rebase" || operation === "rebase-apply" ? "directory" : "file";
    }
    return null;
  };
}

/** Builds a `--porcelain=v2 -z` payload from record strings. */
function statusText(records: readonly string[]): string {
  return `${records.map((record) => `${record}\u0000`).join("")}`;
}

const CLEAN_STATUS = statusText(["# branch.oid abc123", "# branch.head main"]);

const TWO_CHANGED = statusText([
  "# branch.oid abc123",
  "# branch.head main",
  "1 .M N... 100644 100644 100644 aaa bbb src/app.ts",
  "? src/new-file.ts",
]);

/** One ordinary change plus one unmerged path. */
const CONFLICT_STATUS = statusText([
  "# branch.oid abc123",
  "# branch.head main",
  "1 .M N... 100644 100644 100644 aaa bbb src/app.ts",
  "u UU N... 100644 100644 100644 100644 aaa bbb ccc src/conflict.ts",
]);

/** A stable fake object id for `ls-files --unmerged` records. */
const FAKE_SHA = "a".repeat(40);

/** `git ls-files --unmerged -z` output for the listed paths. */
function unmergedText(paths: readonly string[]): string {
  return paths.map((path) => `100644 ${FAKE_SHA} 1\t${path}\u0000`).join("");
}

/** A NUL-terminated `ls-files -z` path list (the conflict-shape probe). */
function shapeText(paths: readonly string[]): string {
  return paths.map((path) => `${path}\u0000`).join("");
}

/** The repository-probe answers `readRepo` needs, in matching order. */
function repoSpecs(overrides: Partial<Record<string, FakeGitSpec>> = {}): FakeGitSpec[] {
  const defaults: Record<string, FakeGitSpec> = {
    "rev-parse --show-toplevel": { args: ["rev-parse", "--show-toplevel"], stdout: `${ROOT}\n` },
    "rev-parse --is-inside-work-tree": {
      args: ["rev-parse", "--is-inside-work-tree"],
      stdout: "true\n",
    },
    "rev-parse --absolute-git-dir": {
      args: ["rev-parse", "--absolute-git-dir"],
      stdout: `${ROOT}/.git\n`,
    },
    "symbolic-ref --short HEAD": { args: ["symbolic-ref", "--short", "HEAD"], stdout: "main\n" },
    "rev-parse --short HEAD": { args: ["rev-parse", "--short", "HEAD"], stdout: "abc1234\n" },
    upstream: {
      args: ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"],
      stdout: "origin/main\n",
    },
    remote: { args: ["remote"], stdout: "origin\n" },
    counts: {
      args: ["rev-list", "--left-right", "--count", "@{upstream}...HEAD"],
      stdout: "0\t0\n",
    },
    "user name": { args: ["config", "--get", "user.name"], stdout: "Ada\n" },
    "user email": { args: ["config", "--get", "user.email"], stdout: "ada@example.com\n" },
    "local name": { args: ["config", "--local", "--get", "user.name"], stdout: "Ada\n" },
    "system name": { args: ["config", "--system", "--get", "user.name"], code: 1 },
    status: { args: ["status"], stdout: CLEAN_STATUS },
    "stash list": { args: ["stash", "list"], stdout: "" },
    // A clean index answers the reusable unmerged probe with no records.
    "ls-files --unmerged": { args: ["ls-files", "--unmerged", "-z"], stdout: "" },
    // The conflict-shape probe lists tracked + untracked entries under the
    // literal target. A test that expects a successful stage overrides this.
    "ls-files shape": {
      args: ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--"],
      stdout: "",
    },
  };
  const merged = { ...defaults };
  for (const [key, spec] of Object.entries(overrides)) {
    if (spec) merged[key] = spec;
  }
  return Object.values(merged);
}

function serviceWith(
  specs: FakeGitSpec[],
  options: Partial<Parameters<typeof createGitService>[0]> = {},
) {
  const runner = createFakeGitRunner(specs);
  const service = createGitService({
    runner,
    now: () => 1_000,
    metadataProbe: operationAbsent(),
    ...options,
  });
  return { runner, service };
}

/** Counts the calls whose argv starts with `head`. */
function callsStartingWith(
  runner: ReturnType<typeof createFakeGitRunner>,
  ...head: string[]
): number {
  return runner.calls.filter((call) => head.every((part, index) => call.args[index] === part))
    .length;
}

describe("snapshot", () => {
  it("assembles the two groups, the repo facts and the stashes", async () => {
    const { service } = serviceWith(
      repoSpecs({
        status: { args: ["status"], stdout: TWO_CHANGED },
        "stash list": {
          args: ["stash", "list"],
          stdout: "stash@{0}\u0000170000001000\u0000work in progress\n",
        },
      }),
    );
    const snapshot = await service.snapshot(ROOT);
    expect(snapshot.available).toBe(true);
    expect(snapshot.repo?.branch).toBe("main");
    expect(snapshot.repo?.root).toBe(ROOT);
    expect(snapshot.staged).toEqual([]);
    expect(snapshot.changed.map((entry) => entry.path)).toEqual(["src/app.ts", "src/new-file.ts"]);
    expect(snapshot.totalChanged).toBe(2);
    expect(snapshot.stashes).toHaveLength(1);
    expect(snapshot.stashes[0]?.subject).toBe("work in progress");
    expect(snapshot.fetchedAt).toBe(new Date(1_000).toISOString());
  });

  it("prefers the counts status reports over a separate rev-list probe", async () => {
    const { service, runner } = serviceWith(
      repoSpecs({
        status: {
          args: ["status"],
          stdout: statusText(["# branch.oid abc123", "# branch.head main", "# branch.ab +3 -4"]),
        },
      }),
    );
    const snapshot = await service.snapshot(ROOT);
    expect(snapshot.repo?.ahead).toBe(3);
    expect(snapshot.repo?.behind).toBe(4);
    // `rev-list` was asked while reading the repo, but the status answer wins.
    expect(callsStartingWith(runner, "rev-list")).toBe(1);
  });

  it("reports a status timeout as timeout, not as a missing repository", async () => {
    const { service } = serviceWith(
      repoSpecs({
        status: { args: ["status"], code: 1, timedOut: true, durationMs: 10_000 },
      }),
    );

    const snapshot = await service.snapshot(ROOT);

    expect(snapshot.available).toBe(false);
    expect(snapshot.reason).toBe("timeout");
    expect(snapshot.statusError?.code).toBe("timeout");
    expect(snapshot.message).toMatch(/did not answer/i);
    expect(snapshot.message).not.toMatch(/not a git repository/i);
    expect(snapshot.message).not.toMatch(/credential/i);
  });

  it("does not accept a timed-out status with exit code 0 as a clean tree", async () => {
    const { service } = serviceWith(
      repoSpecs({
        // A killed child can still report 0 and a parseable tail. The tail must
        // never be published as an available, clean snapshot.
        status: {
          args: ["status"],
          code: 0,
          stdout: CLEAN_STATUS,
          timedOut: true,
          durationMs: 2_000,
        },
      }),
    );

    const snapshot = await service.snapshot(ROOT);

    expect(snapshot.available).toBe(false);
    expect(snapshot.reason).toBe("timeout");
    expect(snapshot.statusError?.code).toBe("timeout");
    expect(snapshot.repo).toBeUndefined();
  });

  it("reports a truncated status stream as a read failure, never a clean tree", async () => {
    const { service } = serviceWith(
      repoSpecs({
        status: {
          args: ["status"],
          code: 0,
          stdout: CLEAN_STATUS,
          stdoutTruncated: true,
        },
      }),
    );

    const snapshot = await service.snapshot(ROOT);

    expect(snapshot.available).toBe(false);
    expect(snapshot.reason).toBe("status_failed");
    expect(snapshot.reason).not.toBe("not_a_repo");
    expect(snapshot.statusError?.message).toMatch(/truncated/i);
    expect(snapshot.repo).toBeUndefined();
  });

  it("reports a plain folder as unavailable with a reason", async () => {
    const { service } = serviceWith([
      { args: ["rev-parse", "--show-toplevel"], code: 128, stderr: "fatal: not a git repository" },
      { args: ["rev-parse", "--is-bare-repository"], stdout: "false\n" },
    ]);
    const snapshot = await service.snapshot("/docs");
    expect(snapshot.available).toBe(false);
    expect(snapshot.reason).toBe("not_a_repo");
    expect(snapshot.message).toMatch(/not a git repository/i);
    expect(snapshot.staged).toEqual([]);
    expect(snapshot.changed).toEqual([]);
  });

  it("reports a missing git binary", async () => {
    const { service } = serviceWith([{ args: ["rev-parse", "--show-toplevel"], missing: true }]);
    const snapshot = await service.snapshot(ROOT);
    expect(snapshot.reason).toBe("git_missing");
    expect(snapshot.message).toMatch(/not installed/i);
  });

  it("reports an index git refuses to read as a status failure, with its own words", async () => {
    const { service } = serviceWith(
      repoSpecs({
        status: {
          args: ["status"],
          code: 128,
          stderr: "fatal: Unable to create '/repo/.git/index.lock': File exists.",
        },
      }),
    );
    const snapshot = await service.snapshot(ROOT);
    expect(snapshot.available).toBe(false);
    // A real read failure is not a plain folder: it keeps its own reason so the
    // rail offers a retry and never Initialize.
    expect(snapshot.reason).toBe("status_failed");
    expect(snapshot.statusError?.code).toBe("index_locked");
    expect(snapshot.message).toMatch(/index\.lock/);
  });

  it.each(["merge", "rebase", "rebase-apply", "cherry-pick", "revert", "sequencer"] as const)(
    "publishes a confirmed %s operation while keeping reads available",
    async (operation) => {
      const { service, runner } = serviceWith(
        repoSpecs({ status: { args: ["status"], stdout: TWO_CHANGED } }),
        { metadataProbe: operationMarked(operation) },
      );

      const snapshot = await service.snapshot(ROOT);

      expect(snapshot.available).toBe(true);
      expect(snapshot.repo?.operation).toBe(operation);
      // The ordinary reads — branch, status and stash — all ran.
      expect(snapshot.repo?.branch).toBe("main");
      expect(snapshot.changed.map((entry) => entry.path)).toEqual([
        "src/app.ts",
        "src/new-file.ts",
      ]);
      expect(callsStartingWith(runner, "status")).toBe(1);
    },
  );

  it("keeps reads usable when operation metadata is unknown", async () => {
    const { service } = serviceWith(repoSpecs(), {
      metadataProbe: async () => {
        throw new Error("EACCES: permission denied");
      },
    });

    const snapshot = await service.snapshot(ROOT);

    expect(snapshot.available).toBe(true);
    expect(snapshot.repo?.branch).toBe("main");
    // Unverifiable is not absence; only the write guard fails closed.
    expect(snapshot.repo?.operation).toBe("unknown");
  });

  it("memoises a snapshot inside the window and re-reads after it", async () => {
    let clock = 1_000;
    const { service, runner } = serviceWith(repoSpecs(), { now: () => clock });
    await service.snapshot(ROOT);
    await service.snapshot(ROOT);
    expect(callsStartingWith(runner, "status")).toBe(1);

    clock += 5_000;
    await service.snapshot(ROOT);
    expect(callsStartingWith(runner, "status")).toBe(2);
  });

  it("reads once for concurrent callers (single-flight)", async () => {
    const { service, runner } = serviceWith(repoSpecs());
    const [first, second] = await Promise.all([service.snapshot(ROOT), service.snapshot(ROOT)]);
    expect(first.fetchedAt).toBe(second.fetchedAt);
    expect(callsStartingWith(runner, "status")).toBe(1);
  });

  it("bypasses the memo when asked to be fresh", async () => {
    const { service, runner } = serviceWith(repoSpecs());
    await service.snapshot(ROOT);
    await service.snapshot(ROOT, { fresh: true });
    expect(callsStartingWith(runner, "status")).toBe(2);
  });

  it("invalidates the memo after an action", async () => {
    const { service, runner } = serviceWith(
      repoSpecs({
        status: { args: ["status"], stdout: TWO_CHANGED },
        add: { args: ["add"], stdout: "" },
      }),
    );
    await service.snapshot(ROOT);
    await service.action(ROOT, { kind: "stage", paths: ["src/app.ts"] });
    await service.snapshot(ROOT);
    // One read for the first snapshot, two inside the action (known-paths check
    // and the discard path), one after.
    expect(callsStartingWith(runner, "status")).toBeGreaterThanOrEqual(2);
  });

  it("never throws when git misbehaves", async () => {
    const runner = createFakeGitRunner([]);
    const service = createGitService({
      runner,
      now: () => 1_000,
      metadataProbe: operationAbsent(),
    });
    const snapshot = await service.snapshot(ROOT);
    expect(snapshot.available).toBe(false);
    expect(typeof snapshot.message).toBe("string");
  });
});

describe("untracked diff", () => {
  it("builds a full-file diff from the injected reader", async () => {
    const { service } = serviceWith(repoSpecs(), {
      readUntrackedFile: async (root, path) => {
        expect(root).toBe(ROOT);
        expect(path).toBe("feature/new/deep.ts");
        return { ok: true, text: "export const deep = 1;\n" };
      },
    });

    const diff = await service.diff(ROOT, {
      path: "feature/new/deep.ts",
      untracked: true,
    });

    expect(diff.scope).toBe("working");
    expect(diff.files[0]?.status).toBe("untracked");
    expect(diff.files[0]?.added).toBe(1);
    expect(diff.files[0]?.hunks[0]?.header).toBe("-0,0 +1,1");
  });

  it("refuses when no reader is wired", async () => {
    const { service } = serviceWith(repoSpecs());
    await expect(service.diff(ROOT, { path: "new.ts", untracked: true })).rejects.toThrow(
      /cannot be read here/,
    );
  });

  it("throws when the file vanished", async () => {
    const { service } = serviceWith(repoSpecs(), {
      readUntrackedFile: async () => ({ ok: false, reason: "missing" }),
    });
    await expect(service.diff(ROOT, { path: "new.ts", untracked: true })).rejects.toThrow(
      /no longer there/,
    );
  });
});

describe("action argv", () => {
  it("stages the exact paths after a validation read", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({
        status: { args: ["status"], stdout: TWO_CHANGED },
        add: { args: ["add"], stdout: "" },
      }),
    );
    const result = await stage(service, { kind: "stage", paths: ["src/app.ts"] });
    expect(result.ok).toBe(true);
    const add = runner.calls.find((call) => call.args[0] === "add");
    expect(add?.args).toEqual(["add", "--", ":(literal)src/app.ts"]);
  });

  it("refuses to stage a file the current status does not list", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({
        status: { args: ["status"], stdout: TWO_CHANGED },
        add: { args: ["add"], stdout: "" },
      }),
    );
    const result = await stage(service, { kind: "stage", paths: ["src/gone.ts"] });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("pathspec");
    expect(runner.calls.some((call) => call.args[0] === "add")).toBe(false);
  });

  it("propagates a failed membership read instead of calling the path stale", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({
        status: {
          args: ["status"],
          code: 128,
          stderr: "fatal: Unable to create '/repo/.git/index.lock': File exists.",
        },
      }),
    );
    const result = await stage(service, { kind: "stage", paths: ["src/app.ts"] });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("index_locked");
    expect(result.error?.message).toMatch(/index\.lock/);
    expect(runner.calls.some((call) => call.args[0] === "add")).toBe(false);
  });

  it("refuses stage membership when the status stream was truncated", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({
        status: { args: ["status"], code: 0, stdout: TWO_CHANGED, stdoutTruncated: true },
      }),
    );
    const result = await stage(service, { kind: "stage", paths: ["src/app.ts"] });
    expect(result.ok).toBe(false);
    // The failure is the truncated read, not a claim that the path vanished.
    expect(result.error?.code).not.toBe("pathspec");
    expect(result.error?.message).toMatch(/truncated/i);
    expect(runner.calls.some((call) => call.args[0] === "add")).toBe(false);
  });

  it("refuses stage membership when the status read timed out at exit code 0", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({
        status: {
          args: ["status"],
          code: 0,
          stdout: TWO_CHANGED,
          timedOut: true,
          durationMs: 2_000,
        },
      }),
    );
    const result = await stage(service, { kind: "stage", paths: ["src/app.ts"] });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("timeout");
    expect(runner.calls.some((call) => call.args[0] === "add")).toBe(false);
  });

  it("refuses an ordinary stage of an unmerged path", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({
        status: { args: ["status"], stdout: CONFLICT_STATUS },
        "ls-files --unmerged": {
          args: ["ls-files", "--unmerged", "-z"],
          stdout: unmergedText(["src/conflict.ts"]),
        },
        add: { args: ["add"], stdout: "" },
      }),
    );
    const result = await stage(service, { kind: "stage", paths: ["src/conflict.ts"] });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("conflict");
    expect(result.error?.message).toMatch(/unresolved conflicts/i);
    expect(runner.calls.some((call) => call.args[0] === "add")).toBe(false);
  });

  it("refuses a folder target that a literal pathspec would expand", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({
        status: { args: ["status"], stdout: CONFLICT_STATUS },
        "ls-files --unmerged": {
          args: ["ls-files", "--unmerged", "-z"],
          stdout: unmergedText(["src/conflict.ts"]),
        },
        restore: { args: ["restore", "--staged"], stdout: "" },
        add: { args: ["add"], stdout: "" },
      }),
    );
    // `src` is not itself a status path, so an ordinary stage refuses it as a
    // membership failure. An unstage has no membership gate and must still see
    // that the folder would touch the unmerged descendant.
    const staged = await stage(service, { kind: "stage", paths: ["src"] });
    expect(staged.ok).toBe(false);
    expect(staged.error?.code).toBe("pathspec");
    const unstaged = await stage(service, { kind: "unstage", paths: ["src"] });
    expect(unstaged.ok).toBe(false);
    expect(unstaged.error?.code).toBe("conflict");
    expect(runner.calls.some((call) => call.args[0] === "add")).toBe(false);
    expect(runner.calls.some((call) => call.args[0] === "restore")).toBe(false);
  });

  it("stages an explicit conflict target exactly", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({
        "ls-files --unmerged": {
          args: ["ls-files", "--unmerged", "-z"],
          stdout: unmergedText(["src/conflict.ts"]),
        },
        "ls-files shape": {
          args: [
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
            "--",
            ":(literal)src/conflict.ts",
          ],
          stdout: shapeText(["src/conflict.ts"]),
        },
        add: { args: ["add"], stdout: "" },
      }),
    );
    const result = await stage(service, { kind: "stage-conflict", path: "src/conflict.ts" });
    expect(result.ok).toBe(true);
    expect(runner.calls.find((call) => call.args[0] === "add")?.args).toEqual([
      "add",
      "--",
      ":(literal)src/conflict.ts",
    ]);
  });

  it("refuses an explicit conflict stage when the target became a directory", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({
        "ls-files --unmerged": {
          args: ["ls-files", "--unmerged", "-z"],
          stdout: unmergedText(["src/conflict.ts"]),
        },
        "ls-files shape": {
          args: [
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
            "--",
            ":(literal)src/conflict.ts",
          ],
          stdout: shapeText(["src/conflict.ts", "src/conflict.ts/child.txt"]),
        },
        add: { args: ["add"], stdout: "" },
      }),
    );
    const result = await stage(service, { kind: "stage-conflict", path: "src/conflict.ts" });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("pathspec");
    expect(result.error?.message).toMatch(/single work-tree file/i);
    expect(runner.calls.some((call) => call.args[0] === "add")).toBe(false);
  });

  it("refuses an explicit conflict stage once the path is no longer unmerged", async () => {
    // The narrow query is scoped to this path; a resolved index answers it with
    // no records (not with some other path).
    const { runner, service } = serviceWith(repoSpecs());
    const result = await stage(service, { kind: "stage-conflict", path: "src/conflict.ts" });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("pathspec");
    expect(result.error?.message).toMatch(/no longer unmerged/i);
    expect(runner.calls.some((call) => call.args[0] === "add")).toBe(false);
  });

  it("fails closed when the unmerged probe cannot be read", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({
        status: { args: ["status"], stdout: CONFLICT_STATUS },
        "ls-files --unmerged": {
          args: ["ls-files", "--unmerged", "-z"],
          code: 128,
          stderr: "fatal: Unable to create '/repo/.git/index.lock': File exists.",
        },
      }),
    );
    const result = await stage(service, { kind: "stage", paths: ["src/app.ts"] });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("index_locked");
    // A failed probe is never an empty index: nothing may be staged.
    expect(runner.calls.some((call) => call.args[0] === "add")).toBe(false);
  });

  it("refuses a hunk while the live index has unmerged entries", async () => {
    const patch = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\n";
    const { runner, service } = serviceWith(
      repoSpecs({
        apply: { args: ["apply"], stdout: "" },
        "ls-files --unmerged": {
          args: ["ls-files", "--unmerged", "-z"],
          stdout: unmergedText(["src/conflict.ts"]),
        },
      }),
    );
    const result = await stage(service, { kind: "stage-hunk", path: "a.ts", patch });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("conflict");
    expect(runner.calls.some((call) => call.args[0] === "apply")).toBe(false);
  });

  it("refuses a commit (and amend) while the live index has unmerged entries", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({
        "ls-files --unmerged": {
          args: ["ls-files", "--unmerged", "-z"],
          stdout: unmergedText(["src/conflict.ts"]),
        },
      }),
    );
    for (const amend of [false, true]) {
      const result = await stage(service, { kind: "commit", message: "fix: x", amend });
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe("conflict");
      expect(result.error?.message).toMatch(/unresolved conflicts/i);
    }
    expect(runner.calls.some((call) => call.args[0] === "commit")).toBe(false);
  });

  it("refuses an unstage or discard that targets an unmerged path", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({
        status: { args: ["status"], stdout: CONFLICT_STATUS },
        "ls-files --unmerged": {
          args: ["ls-files", "--unmerged", "-z"],
          stdout: unmergedText(["src/conflict.ts"]),
        },
        restore: { args: ["restore", "--staged"], stdout: "" },
        checkout: { args: ["checkout", "--"], stdout: "" },
      }),
    );
    const actions: GitAction[] = [
      { kind: "unstage", paths: ["src/conflict.ts"] },
      { kind: "discard", paths: ["src/conflict.ts"], untracked: false },
    ];
    for (const action of actions) {
      const result = await stage(service, action);
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe("conflict");
    }
    expect(runner.calls.some((call) => call.args[0] === "restore")).toBe(false);
    expect(runner.calls.some((call) => call.args[0] === "checkout")).toBe(false);
  });

  it("unstages with restore --staged, then falls back to reset", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({
        restore: {
          args: ["restore", "--staged"],
          code: 128,
          stderr: "fatal: could not resolve HEAD",
        },
        reset: { args: ["reset", "--"], stdout: "" },
      }),
    );
    const result = await stage(service, { kind: "unstage", paths: ["src/app.ts"] });
    expect(result.ok).toBe(true);
    expect(runner.calls.some((call) => call.args[0] === "restore")).toBe(true);
    expect(runner.calls.some((call) => call.args[0] === "reset")).toBe(true);
  });

  it("commits with the message on stdin, not in an argument", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({ commit: { args: ["commit"], stdout: "[main abc] done\n" } }),
    );
    const message = 'feat: add the rail\n\nA body with "quotes" and\nnewlines.';
    const result = await stage(service, { kind: "commit", message, amend: false });
    expect(result.ok).toBe(true);
    const call = runner.calls.find((entry) => entry.args[0] === "commit");
    expect(call?.args).toEqual(["commit", "-F", "-"]);
    expect(call?.input).toBe(message);
    expect(result.message).toMatch(/feat: add the rail/);
  });

  it("amends with --amend", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({ commit: { args: ["commit"], stdout: "amended\n" } }),
    );
    await stage(service, { kind: "commit", message: "fix: x", amend: true });
    expect(runner.calls.find((call) => call.args[0] === "commit")?.args).toEqual([
      "commit",
      "-F",
      "-",
      "--amend",
    ]);
  });

  it("refuses to commit without an identity and names the fix", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({
        "user name": { args: ["config", "--get", "user.name"], code: 1 },
        "user email": { args: ["config", "--get", "user.email"], code: 1 },
      }),
    );
    const result = await stage(service, { kind: "commit", message: "x", amend: false });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("no_identity");
    expect(result.error?.fix).toMatch(/git config --global/);
    expect(runner.calls.some((call) => call.args[0] === "commit")).toBe(false);
  });

  it("writes the identity repository-locally", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({ "config set": { args: ["config", "--local"], stdout: "" } }),
    );
    const result = await stage(service, {
      kind: "set-identity",
      name: "Ada Lovelace",
      email: "ada@example.com",
    });
    expect(result.ok).toBe(true);
    // `config --local --get` is the identity-source probe; the *writes* are the
    // calls without `--get`.
    const sets = runner.calls.filter(
      (call) =>
        call.args[0] === "config" && call.args[1] === "--local" && !call.args.includes("--get"),
    );
    expect(sets.map((call) => call.args)).toEqual([
      ["config", "--local", "user.name", "Ada Lovelace"],
      ["config", "--local", "user.email", "ada@example.com"],
    ]);
  });

  it("applies a single-hunk patch and reverses it for unstage", async () => {
    const patch = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\n";
    const { runner, service } = serviceWith(repoSpecs({ apply: { args: ["apply"], stdout: "" } }));
    expect((await stage(service, { kind: "stage-hunk", path: "a.ts", patch })).ok).toBe(true);
    const first = runner.calls.find((call) => call.args[0] === "apply");
    expect(first?.args).toContain("--cached");
    expect(first?.args).not.toContain("--reverse");
    expect(first?.input).toBe(patch);

    expect((await stage(service, { kind: "unstage-hunk", path: "a.ts", patch })).ok).toBe(true);
    const second = runner.calls.filter((call) => call.args[0] === "apply")[1];
    expect(second?.args).toContain("--reverse");
  });

  it("discards a tracked file with checkout --", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({
        status: { args: ["status"], stdout: TWO_CHANGED },
        checkout: { args: ["checkout", "--"], stdout: "" },
      }),
    );
    const result = await stage(service, {
      kind: "discard",
      paths: ["src/app.ts"],
      untracked: false,
    });
    expect(result.ok).toBe(true);
    expect(runner.calls.find((call) => call.args[0] === "checkout")?.args).toEqual([
      "checkout",
      "--",
      ":(literal)src/app.ts",
    ]);
  });

  it("moves an untracked file to the trash instead of deleting it", async () => {
    const trashed: string[] = [];
    const { runner, service } = serviceWith(
      repoSpecs({ status: { args: ["status"], stdout: TWO_CHANGED } }),
      {
        trash: {
          trash: async (target: string) => {
            trashed.push(target);
            return true;
          },
        },
      },
    );
    const result = await stage(service, {
      kind: "discard",
      paths: ["src/new-file.ts"],
      untracked: true,
    });
    expect(result.ok).toBe(true);
    expect(trashed).toEqual(["/repo/src/new-file.ts"]);
    // Nothing was removed through git.
    expect(runner.calls.some((call) => call.args[0] === "clean")).toBe(false);
  });

  it("refuses an untracked discard when there is no trash port", async () => {
    const { service } = serviceWith(
      repoSpecs({ status: { args: ["status"], stdout: TWO_CHANGED } }),
    );
    const result = await stage(service, {
      kind: "discard",
      paths: ["src/new-file.ts"],
      untracked: true,
    });
    expect(result.ok).toBe(false);
    expect(result.error?.message).toMatch(/trash/);
  });

  it("reports a refused trash move without pretending it worked", async () => {
    const { service } = serviceWith(
      repoSpecs({ status: { args: ["status"], stdout: TWO_CHANGED } }),
      { trash: { trash: async () => false } },
    );
    const result = await stage(service, {
      kind: "discard",
      paths: ["src/new-file.ts"],
      untracked: true,
    });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("permission");
  });

  it("stashes, pops and drops", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({
        "stash push": { args: ["stash", "push"], stdout: "Saved\n" },
        "stash pop": { args: ["stash", "pop"], stdout: "" },
        "stash drop": { args: ["stash", "drop"], stdout: "" },
      }),
    );
    expect((await stage(service, { kind: "stash-push", message: "wip" })).ok).toBe(true);
    expect(
      runner.calls.find((call) => call.args[0] === "stash" && call.args[1] === "push")?.args,
    ).toEqual(["stash", "push", "-m", "wip"]);
    expect((await stage(service, { kind: "stash-pop", index: 2 })).ok).toBe(true);
    expect(
      runner.calls.find((call) => call.args[0] === "stash" && call.args[1] === "pop")?.args,
    ).toEqual(["stash", "pop", "stash@{2}"]);
    expect((await stage(service, { kind: "stash-drop", index: 0 })).ok).toBe(true);
  });

  it("switches and creates branches with switch", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({
        switch: { args: ["switch"], stdout: "Switched\n" },
        "switch create": { args: ["switch", "-c"], stdout: "Switched\n" },
      }),
    );
    expect((await stage(service, { kind: "checkout-branch", branch: "feat/x" })).ok).toBe(true);
    expect(runner.calls.find((call) => call.args[0] === "switch")?.args).toEqual([
      "switch",
      "feat/x",
    ]);
    expect((await stage(service, { kind: "create-branch", branch: "feat/y" })).ok).toBe(true);
    expect(
      runner.calls.find((call) => call.args[0] === "switch" && call.args[1] === "-c")?.args,
    ).toEqual(["switch", "-c", "feat/y"]);
  });

  it("refuses an invalid branch name without running git", async () => {
    const { runner, service } = serviceWith(repoSpecs());
    const result = await stage(service, { kind: "checkout-branch", branch: "bad name" });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("bad_request");
    expect(runner.calls.some((call) => call.args[0] === "switch")).toBe(false);
  });

  it("fetches, pulls and pushes", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({
        fetch: { args: ["fetch"], stdout: "" },
        pull: { args: ["pull"], stdout: "" },
        push: { args: ["push"], stdout: "" },
      }),
    );
    expect((await stage(service, { kind: "fetch", remote: "origin" })).ok).toBe(true);
    expect(runner.calls.find((call) => call.args[0] === "fetch")?.args).toEqual([
      "fetch",
      "origin",
    ]);
    expect((await stage(service, { kind: "pull" })).ok).toBe(true);
    expect(runner.calls.find((call) => call.args[0] === "pull")?.args).toEqual([
      "pull",
      "--no-edit",
    ]);
    expect((await stage(service, { kind: "push" })).ok).toBe(true);
    expect(runner.calls.find((call) => call.args[0] === "push")?.args).toEqual(["push"]);
  });

  it("reports a timed-out fetch as a timeout, not an exit code", async () => {
    const { service } = serviceWith(
      repoSpecs({
        fetch: { args: ["fetch"], code: 1, timedOut: true, durationMs: 120_000, stderr: "" },
      }),
    );
    const result = await service.action(ROOT, { kind: "fetch", remote: null });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("timeout");
    expect(result.error?.message).toBe("git timed out after 120 s.");
    expect(result.error?.fix).toMatch(/did not answer in time/i);
  });

  it("reports a timed-out push as a timeout", async () => {
    const { service } = serviceWith(
      repoSpecs({
        push: { args: ["push"], code: 1, timedOut: true, durationMs: 120_000, stderr: "" },
      }),
    );
    const result = await service.action(ROOT, { kind: "push" });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("timeout");
  });

  it("sets the upstream when the first push has none", async () => {
    const { runner, service } = serviceWith([
      ...repoSpecs(),
      {
        args: ["push"],
        exact: true,
        code: 1,
        stderr: "fatal: The current branch main has no upstream branch.",
      },
      { args: ["push", "--set-upstream"], stdout: "" },
    ]);
    const result = await service.action(ROOT, { kind: "push" });
    expect(result.ok).toBe(true);
    expect(result.message).toBe("Pushed main to origin and set the upstream.");
    expect(
      runner.calls.find((call) => call.args[0] === "push" && call.args[1] === "--set-upstream")
        ?.args,
    ).toEqual(["push", "--set-upstream", "origin", "main"]);
  });

  it("reports the retry's error, not the stale no-upstream advice", async () => {
    const { service } = serviceWith([
      ...repoSpecs(),
      {
        args: ["push"],
        exact: true,
        code: 1,
        stderr: "fatal: The current branch main has no upstream branch.",
      },
      {
        args: ["push", "--set-upstream"],
        code: 128,
        stderr: "fatal: Authentication failed for 'https://example.com/r.git'",
      },
    ]);
    const result = await service.action(ROOT, { kind: "push" });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("auth_required");
  });

  it("keeps the no-upstream failure when the retry says nothing useful", async () => {
    const { service } = serviceWith([
      ...repoSpecs(),
      {
        args: ["push"],
        exact: true,
        code: 1,
        stderr: "fatal: The current branch main has no upstream branch.",
      },
      { args: ["push", "--set-upstream"], code: 1, stderr: "" },
    ]);
    const result = await service.action(ROOT, { kind: "push" });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("no_upstream");
  });

  it("surfaces an auth failure with the delegate-to-git fix", async () => {
    const { service } = serviceWith(
      repoSpecs({
        push: {
          args: ["push"],
          code: 128,
          stderr: "fatal: Authentication failed for 'https://example.com/r.git'",
        },
      }),
    );
    const result = await service.action(ROOT, { kind: "push" });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("auth_required");
    expect(result.error?.fix).toMatch(/terminal/);
  });

  it("initialises a repository for a plain folder", async () => {
    const { runner, service } = serviceWith([
      {
        args: ["rev-parse", "--show-toplevel"],
        code: 128,
        stderr: "fatal: not a git repository (or any of the parent directories): .git\n",
      },
      { args: ["rev-parse", "--is-bare-repository"], stdout: "false\n" },
      { args: ["init"], stdout: "Initialized empty Git repository\n" },
    ]);
    const result = await service.action("/docs", { kind: "init" });
    expect(result.ok).toBe(true);
    expect(runner.calls.find((call) => call.args[0] === "init")?.root).toBe("/docs");
  });

  it("refuses to init when discovery failed for something other than a plain folder", async () => {
    const { runner, service } = serviceWith([
      {
        args: ["rev-parse", "--show-toplevel"],
        code: 128,
        stderr: "fatal: detected dubious ownership in repository at '/docs'\n",
      },
      { args: ["rev-parse", "--is-bare-repository"], stdout: "false\n" },
    ]);

    const result = await service.action("/docs", { kind: "init" });

    expect(result.ok).toBe(false);
    expect(result.error?.code).not.toBe("not_a_repo");
    expect(result.error?.message).toMatch(/dubious ownership/i);
    expect(runner.calls.some((call) => call.args[0] === "init")).toBe(false);
  });

  it("rechecks positive not-a-repo evidence before executing init", async () => {
    const base = createFakeGitRunner([
      { args: ["rev-parse", "--is-bare-repository"], stdout: "false\n" },
      { args: ["init"], stdout: "Initialized empty Git repository\n" },
    ]);
    const originalRun = base.run.bind(base);
    let discovery = 0;
    base.run = async (root, args, options) => {
      if (args[0] === "rev-parse" && args[1] === "--show-toplevel") {
        discovery += 1;
        return discovery === 1
          ? {
              args: [...args],
              cwd: root,
              code: 128,
              stdout: "",
              stderr: "fatal: not a git repository (or any of the parent directories): .git\n",
              missing: false,
              timedOut: false,
              durationMs: 0,
            }
          : {
              args: [...args],
              cwd: root,
              code: 128,
              stdout: "",
              stderr: "fatal: detected dubious ownership in repository at '/docs'\n",
              missing: false,
              timedOut: false,
              durationMs: 0,
            };
      }
      return originalRun(root, args, options);
    };
    const service = createGitService({
      runner: base,
      now: () => 1_000,
      metadataProbe: operationAbsent(),
    });

    const result = await service.action("/docs", { kind: "init" });

    expect(result.ok).toBe(false);
    expect(result.error?.code).not.toBe("not_a_repo");
    expect(result.error?.message).toMatch(/dubious ownership/i);
    expect(base.calls.some((call) => call.args[0] === "init")).toBe(false);
  });

  it("refuses as stale when a repository appears while init is queued", async () => {
    const base = createFakeGitRunner([
      { args: ["rev-parse", "--is-bare-repository"], stdout: "false\n" },
      { args: ["rev-parse", "--is-inside-work-tree"], stdout: "true\n" },
      { args: ["rev-parse", "--absolute-git-dir"], stdout: "${ROOT}/.git\n" },
      { args: ["symbolic-ref", "--short", "HEAD"], stdout: "main\n" },
      { args: ["rev-parse", "--short", "HEAD"], stdout: "abc1234\n" },
      { args: ["remote"], stdout: "" },
      { args: ["config", "--get", "user.name"], code: 1 },
      { args: ["config", "--get", "user.email"], code: 1 },
      { args: ["init"], stdout: "Initialized empty Git repository\n" },
    ]);
    const originalRun = base.run.bind(base);
    let discovery = 0;
    base.run = async (root, args, options) => {
      if (args[0] === "rev-parse" && args[1] === "--show-toplevel") {
        discovery += 1;
        return discovery === 1
          ? {
              args: [...args],
              cwd: root,
              code: 128,
              stdout: "",
              stderr: "fatal: not a git repository (or any of the parent directories): .git\n",
              missing: false,
              timedOut: false,
              durationMs: 0,
            }
          : {
              args: [...args],
              cwd: root,
              code: 0,
              stdout: `${ROOT}\n`,
              stderr: "",
              missing: false,
              timedOut: false,
              durationMs: 0,
            };
      }
      return originalRun(root, args, options);
    };
    const service = createGitService({
      runner: base,
      now: () => 1_000,
      metadataProbe: operationAbsent(),
    });

    const result = await service.action("/docs", { kind: "init" });

    expect(result.ok).toBe(false);
    expect(result.error?.message).toMatch(/appeared/i);
    expect(base.calls.some((call) => call.args[0] === "init")).toBe(false);
  });

  it("refuses a non-init action on a plain folder", async () => {
    const { runner, service } = serviceWith([
      {
        args: ["rev-parse", "--show-toplevel"],
        code: 128,
        stderr: "fatal: not a git repository (or any of the parent directories): .git\n",
      },
      { args: ["rev-parse", "--is-bare-repository"], stdout: "false\n" },
    ]);
    const result = await service.action("/docs", { kind: "stage", paths: ["a.ts"] });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("not_a_repo");
    expect(runner.calls.some((call) => call.args[0] === "add")).toBe(false);
  });
});

/** Runs an action on the fixture root, so tests do not repeat the plumbing. */
async function stage(service: GitService, action: GitAction) {
  return service.action(ROOT, action);
}

/** A synthesized runner result, for tests that answer a call by count. */
function gitResult(
  args: readonly string[],
  stdout: string,
  overrides: Partial<GitResult> = {},
): GitResult {
  return {
    args: [...args],
    cwd: ROOT,
    code: 0,
    stdout,
    stderr: "",
    missing: false,
    timedOut: false,
    durationMs: 0,
    ...overrides,
  };
}

describe("live unmerged probe", () => {
  const MANY = Array.from({ length: MAX_STATUS_PATHS + 5 }, (_, index) => `f${index}.ts`);

  it("treats a conflict name the IPC cannot display as present, never clean", async () => {
    const { service } = serviceWith(
      repoSpecs({
        "ls-files --unmerged": {
          args: ["ls-files", "--unmerged", "-z"],
          stdout: unmergedText(["../escape.ts"]),
        },
      }),
    );
    const result = await stage(service, { kind: "commit", message: "feat: x", amend: false });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("conflict");
    expect(result.error?.message).toMatch(/unresolved conflicts/i);
  });

  it("treats conflicts beyond the display cap as present, never clean", async () => {
    const { service } = serviceWith(
      repoSpecs({
        "ls-files --unmerged": {
          args: ["ls-files", "--unmerged", "-z"],
          stdout: unmergedText(MANY),
        },
      }),
    );
    const result = await stage(service, { kind: "commit", message: "feat: x", amend: false });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("conflict");
  });

  it("finds a target through the narrow query, independent of the display cap", async () => {
    const target = "zzz-late.ts";
    const { service } = serviceWith(
      repoSpecs({
        // The narrow call carries `--` and the literal pathspec; git answers
        // for that target, so the display set never has to contain it.
        "ls-files --unmerged": {
          args: ["ls-files", "--unmerged", "-z", "--"],
          stdout: unmergedText([target]),
        },
      }),
    );
    const result = await stage(service, { kind: "unstage", paths: [target] });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("conflict");
    expect(result.error?.message).toContain(target);
  });

  it("keeps display names bounded while reporting presence past the cap", async () => {
    const runner = createFakeGitRunner([
      { args: ["ls-files", "--unmerged", "-z"], stdout: unmergedText(MANY) },
    ]);
    const probe = await probeUnmergedPaths(runner, ROOT);
    expect(probe.complete).toBe(true);
    expect(probe.present).toBe(true);
    expect(probe.paths.size).toBe(MAX_STATUS_PATHS);
    // The late name is not in the display set, but presence is still true.
    expect(probe.paths.has(MANY[MANY.length - 1] as string)).toBe(false);
  });

  it("finds a late target with the narrow literal query", async () => {
    const target = MANY[MANY.length - 1] as string;
    const runner = createFakeGitRunner([
      {
        args: ["ls-files", "--unmerged", "-z", "--", `:(literal)${target}`],
        stdout: unmergedText([target]),
      },
    ]);
    const probe = await probeUnmergedTargets(runner, ROOT, [target]);
    expect(probe.complete).toBe(true);
    expect(probe.paths).toEqual([target]);
  });

  it("fails closed when the unmerged read times out even with exit code 0", async () => {
    const { service } = serviceWith(
      repoSpecs({
        "ls-files --unmerged": {
          args: ["ls-files", "--unmerged", "-z"],
          stdout: "",
          code: 0,
          timedOut: true,
          durationMs: 1_500,
        },
      }),
    );
    const result = await stage(service, { kind: "commit", message: "feat: x", amend: false });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("timeout");
  });

  it("fails closed when stdout was truncated by the runner", async () => {
    const { service } = serviceWith(
      repoSpecs({
        "ls-files --unmerged": {
          args: ["ls-files", "--unmerged", "-z"],
          stdout: unmergedText(["src/conflict.ts"]),
          stdoutTruncated: true,
        },
      }),
    );
    const result = await stage(service, { kind: "commit", message: "feat: x", amend: false });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("unknown");
    expect(result.error?.message).toMatch(/truncated/i);
  });

  it.each([
    ["malformed record", "garbage\u0000"],
    ["partial final record", "100644 aaa 1\tsrc/conflict.ts"],
  ])("fails closed on a %s", async (_label, stdout) => {
    const { service } = serviceWith(
      repoSpecs({
        "ls-files --unmerged": { args: ["ls-files", "--unmerged", "-z"], stdout },
      }),
    );
    const result = await stage(service, { kind: "commit", message: "feat: x", amend: false });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("unknown");
    expect(result.error?.message).toMatch(/incomplete or malformed/i);
  });

  it("validates a malformed record beyond the retained-name cap", async () => {
    // The parser retains a bounded distinct set, but it must keep validating the
    // rest of the stream: the malformed record is after 2 * MAX names.
    const beyond = Array.from({ length: MAX_STATUS_PATHS * 2 + 5 }, (_, index) => `f${index}.ts`);
    const { service } = serviceWith(
      repoSpecs({
        "ls-files --unmerged": {
          args: ["ls-files", "--unmerged", "-z"],
          stdout: `${unmergedText(beyond)}garbage\u0000`,
        },
      }),
    );
    const result = await stage(service, { kind: "commit", message: "feat: x", amend: false });
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("unknown");
    expect(result.error?.message).toMatch(/incomplete or malformed/i);
  });
});

/** True for an invocation that can mutate refs, the index or the work tree. */
function isWriteCall(call: { args: readonly string[] }): boolean {
  switch (call.args[0]) {
    case "add":
    case "restore":
    case "reset":
    case "apply":
    case "checkout":
    case "commit":
    case "switch":
    case "fetch":
    case "pull":
    case "push":
    case "init":
      return true;
    case "config":
      return !call.args.includes("--get");
    case "stash":
      return call.args[1] === "push" || call.args[1] === "pop" || call.args[1] === "drop";
    default:
      return false;
  }
}

const ACTION_EXAMPLES: Record<(typeof GIT_ACTION_KINDS)[number], GitAction> = {
  stage: { kind: "stage", paths: ["src/app.ts"] },
  unstage: { kind: "unstage", paths: ["src/app.ts"] },
  "stage-hunk": {
    kind: "stage-hunk",
    path: "src/app.ts",
    patch: "diff --git a/src/app.ts b/src/app.ts\n@@ -1 +1 @@\n-a\n+b\n",
  },
  "unstage-hunk": {
    kind: "unstage-hunk",
    path: "src/app.ts",
    patch: "diff --git a/src/app.ts b/src/app.ts\n@@ -1 +1 @@\n-a\n+b\n",
  },
  discard: { kind: "discard", paths: ["src/app.ts"], untracked: false },
  commit: { kind: "commit", message: "feat: x", amend: false },
  "stage-conflict": { kind: "stage-conflict", path: "src/app.ts" },
  "set-identity": { kind: "set-identity", name: "Ada", email: "ada@example.com" },
  "stash-push": { kind: "stash-push", message: null },
  "stash-pop": { kind: "stash-pop", index: 0 },
  "stash-drop": { kind: "stash-drop", index: 1 },
  "checkout-branch": { kind: "checkout-branch", branch: "main" },
  "create-branch": { kind: "create-branch", branch: "feat/x-1" },
  fetch: { kind: "fetch", remote: "origin" },
  pull: { kind: "pull" },
  push: { kind: "push" },
  init: { kind: "init" },
};

describe("operation guard", () => {
  for (const kind of GIT_ACTION_KINDS) {
    it(`refuses ${kind} while a merge is confirmed, with no side effects`, async () => {
      const snapshots: string[] = [];
      const trashed: string[] = [];
      const { runner, service } = serviceWith(
        repoSpecs({
          status: { args: ["status"], stdout: TWO_CHANGED },
          add: { args: ["add"], stdout: "" },
        }),
        {
          metadataProbe: operationMarked("merge"),
          preOpSnapshot: async (_path, note) => {
            snapshots.push(note);
          },
          trash: {
            trash: async (target) => {
              trashed.push(target);
              return true;
            },
          },
        },
      );

      const result = await service.action(ROOT, ACTION_EXAMPLES[kind]);

      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe("operation_in_progress");
      expect(result.error?.message).toMatch(/merge is in progress/i);
      expect(result.error?.fix).toMatch(/terminal/i);
      expect(result.error?.recoverable).toBe(true);
      expect(runner.calls.filter(isWriteCall)).toEqual([]);
      expect(snapshots).toEqual([]);
      expect(trashed).toEqual([]);
    });
  }

  it("fails closed with operation_check_failed when metadata cannot be read", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({ status: { args: ["status"], stdout: TWO_CHANGED } }),
      {
        metadataProbe: async () => {
          throw new Error("EACCES: permission denied");
        },
      },
    );

    const result = await service.action(ROOT, { kind: "stage", paths: ["src/app.ts"] });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("operation_check_failed");
    expect(result.error?.message).toMatch(/could not verify/i);
    expect(result.error?.message).not.toMatch(/merge/i);
    expect(result.error?.fix).toMatch(/readable/i);
    expect(result.error?.recoverable).toBe(true);
    expect(runner.calls.filter(isWriteCall)).toEqual([]);
  });

  it("lets a queued action see an operation that started while it waited", async () => {
    let operation: GitRepoOperation | null = null;
    const probe: GitMetadataProbe = async (target) => {
      if (target === `${ROOT}/.git`) return "directory";
      if (operation === "merge" && target === `${ROOT}/.git/MERGE_HEAD`) return "file";
      return null;
    };
    const { runner, service } = serviceWith(
      repoSpecs({
        status: { args: ["status"], stdout: TWO_CHANGED },
        add: { args: ["add"], stdout: "" },
      }),
      { metadataProbe: probe },
    );

    const originalRun = runner.run.bind(runner);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered = false;
    runner.run = async (root, args, options) => {
      if (args[0] === "add" && args[2] === ":(literal)src/app.ts") {
        entered = true;
        await gate;
      }
      return originalRun(root, args, options);
    };

    const first = service.action(ROOT, { kind: "stage", paths: ["src/app.ts"] });
    while (!entered) await new Promise((resolve) => setTimeout(resolve, 1));
    const second = service.action(ROOT, { kind: "stage", paths: ["src/new-file.ts"] });
    operation = "merge";
    release();

    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(firstResult.ok, JSON.stringify(firstResult.error)).toBe(true);
    expect(secondResult.ok).toBe(false);
    expect(secondResult.error?.code).toBe("operation_in_progress");
    expect(
      runner.calls.some(
        (call) => call.args[0] === "add" && call.args[2] === ":(literal)src/new-file.ts",
      ),
    ).toBe(false);
  });

  it("resumes writes after the marker clears", async () => {
    let operation: GitRepoOperation | null = "merge";
    const probe: GitMetadataProbe = async (target) => {
      if (target === `${ROOT}/.git`) return "directory";
      if (operation === "merge" && target === `${ROOT}/.git/MERGE_HEAD`) return "file";
      return null;
    };
    const { runner, service } = serviceWith(
      repoSpecs({
        status: { args: ["status"], stdout: TWO_CHANGED },
        add: { args: ["add"], stdout: "" },
      }),
      { metadataProbe: probe },
    );

    const refused = await service.action(ROOT, { kind: "stage", paths: ["src/app.ts"] });
    expect(refused.ok).toBe(false);
    expect(refused.error?.code).toBe("operation_in_progress");
    expect(runner.calls.filter(isWriteCall)).toEqual([]);

    operation = null;
    const resumed = await service.action(ROOT, { kind: "stage", paths: ["src/app.ts"] });
    expect(resumed.ok, JSON.stringify(resumed.error)).toBe(true);
    expect(runner.calls.filter((call) => call.args[0] === "add")).toHaveLength(1);
  });

  it("rechecks after the safety snapshot, before a destructive discard", async () => {
    let operation: GitRepoOperation | null = null;
    const probe: GitMetadataProbe = async (target) => {
      if (target === `${ROOT}/.git`) return "directory";
      if (operation === "merge" && target === `${ROOT}/.git/MERGE_HEAD`) return "file";
      return null;
    };
    const order: string[] = [];
    const { runner, service } = serviceWith(
      repoSpecs({
        status: { args: ["status"], stdout: TWO_CHANGED },
        checkout: { args: ["checkout", "--"], stdout: "" },
      }),
      {
        metadataProbe: probe,
        preOpSnapshot: async () => {
          order.push("snapshot");
          operation = "merge";
        },
      },
    );

    const result = await service.action(ROOT, {
      kind: "discard",
      paths: ["src/app.ts"],
      untracked: false,
    });

    expect(order).toEqual(["snapshot"]);
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("operation_in_progress");
    expect(runner.calls.some((call) => call.args[0] === "checkout")).toBe(false);
  });

  it("rechecks after the stage membership preflight, before git add", async () => {
    let operation: GitRepoOperation | null = null;
    const probe: GitMetadataProbe = async (target) => {
      if (target === `${ROOT}/.git`) return "directory";
      if (operation === "merge" && target === `${ROOT}/.git/MERGE_HEAD`) return "file";
      return null;
    };
    const { runner, service } = serviceWith(
      repoSpecs({
        status: { args: ["status"], stdout: TWO_CHANGED },
        add: { args: ["add"], stdout: "" },
      }),
      { metadataProbe: probe },
    );

    const originalRun = runner.run.bind(runner);
    runner.run = async (root, args, options) => {
      const result = await originalRun(root, args, options);
      if (args[0] === "status") operation = "merge";
      return result;
    };

    const result = await service.action(ROOT, { kind: "stage", paths: ["src/app.ts"] });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("operation_in_progress");
    expect(runner.calls.some((call) => call.args[0] === "add")).toBe(false);
  });

  it("rechecks before the unstage reset fallback", async () => {
    let operation: GitRepoOperation | null = null;
    const probe: GitMetadataProbe = async (target) => {
      if (target === `${ROOT}/.git`) return "directory";
      if (operation === "merge" && target === `${ROOT}/.git/MERGE_HEAD`) return "file";
      return null;
    };
    const { runner, service } = serviceWith(
      repoSpecs({
        restore: {
          args: ["restore", "--staged"],
          code: 128,
          stderr: "fatal: could not resolve HEAD",
        },
        reset: { args: ["reset", "--"], stdout: "" },
      }),
      { metadataProbe: probe },
    );

    const originalRun = runner.run.bind(runner);
    runner.run = async (root, args, options) => {
      const result = await originalRun(root, args, options);
      if (args[0] === "restore") operation = "merge";
      return result;
    };

    const result = await service.action(ROOT, { kind: "unstage", paths: ["src/app.ts"] });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("operation_in_progress");
    expect(runner.calls.some((call) => call.args[0] === "reset")).toBe(false);
  });

  it("rechecks before the push --set-upstream retry after the branch lookup", async () => {
    let operation: GitRepoOperation | null = null;
    const probe: GitMetadataProbe = async (target) => {
      if (target === `${ROOT}/.git`) return "directory";
      if (operation === "merge" && target === `${ROOT}/.git/MERGE_HEAD`) return "file";
      return null;
    };
    const { runner, service } = serviceWith(
      [
        ...repoSpecs(),
        {
          args: ["push"],
          exact: true,
          code: 1,
          stderr: "fatal: The current branch main has no upstream branch.",
        },
        { args: ["push", "--set-upstream"], stdout: "" },
      ],
      { metadataProbe: probe },
    );

    const originalRun = runner.run.bind(runner);
    runner.run = async (root, args, options) => {
      const result = await originalRun(root, args, options);
      if (args[0] === "push" && args.length === 1) operation = "merge";
      return result;
    };

    const result = await service.action(ROOT, { kind: "push" });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("operation_in_progress");
    expect(
      runner.calls.some((call) => call.args[0] === "push" && call.args[1] === "--set-upstream"),
    ).toBe(false);
  });

  it("rechecks before each additional trash move in a discard", async () => {
    let operation: GitRepoOperation | null = null;
    const probe: GitMetadataProbe = async (target) => {
      if (target === `${ROOT}/.git`) return "directory";
      if (operation === "merge" && target === `${ROOT}/.git/MERGE_HEAD`) return "file";
      return null;
    };
    const trashed: string[] = [];
    const { service } = serviceWith(repoSpecs(), {
      metadataProbe: probe,
      trash: {
        trash: async (target) => {
          trashed.push(target);
          operation = "merge";
          return true;
        },
      },
    });

    const result = await service.action(ROOT, {
      kind: "discard",
      paths: ["src/new-a.ts", "src/new-b.ts"],
      untracked: true,
    });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("operation_in_progress");
    expect(trashed).toEqual([`${ROOT}/src/new-a.ts`]);
  });
});

describe("write-boundary unmerged rechecks", () => {
  /**
   * Answers each unmerged probe from a script, and counts them. This is how a
   * test injects the race a real repository can produce: a stash conflict that
   * appears between an awaited preflight and the write it was validating.
   */
  function probeSequence(
    runner: ReturnType<typeof createFakeGitRunner>,
    answers: readonly string[],
  ): void {
    let count = 0;
    const original = runner.run.bind(runner);
    runner.run = async (root, args, options) => {
      if (args[0] === "ls-files" && args[1] === "--unmerged") {
        const answer = answers[count] ?? "";
        count += 1;
        return gitResult(args, answer, { cwd: root });
      }
      return original(root, args, options);
    };
  }

  /** A metadata probe whose merge marker appears when the test flips state. */
  function mergeProbe(state: { current: GitRepoOperation | null }): GitMetadataProbe {
    return async (target) => {
      if (target === `${ROOT}/.git`) return "directory";
      if (state.current === "merge" && target === `${ROOT}/.git/MERGE_HEAD`) return "file";
      return null;
    };
  }

  /** Starts a merge *during* the runner call that matches `isFinalPreflight`. */
  function startMergeDuring(
    runner: ReturnType<typeof createFakeGitRunner>,
    state: { current: GitRepoOperation | null },
    isFinalPreflight: (args: readonly string[]) => boolean,
  ): void {
    const original = runner.run.bind(runner);
    runner.run = async (root, args, options) => {
      const result = await original(root, args, options);
      if (isFinalPreflight(args)) state.current = "merge";
      return result;
    };
  }

  const isNarrowUnmerged = (args: readonly string[]): boolean =>
    args[0] === "ls-files" && args[1] === "--unmerged" && args[3] === "--";
  const isWholeUnmerged = (args: readonly string[]): boolean =>
    args[0] === "ls-files" && args[1] === "--unmerged" && args.length === 3;

  it("checks the operation after the final conflict preflight, before git add", async () => {
    const state: { current: GitRepoOperation | null } = { current: null };
    const { runner, service } = serviceWith(
      repoSpecs({
        status: { args: ["status"], stdout: TWO_CHANGED },
        add: { args: ["add"], stdout: "" },
      }),
      { metadataProbe: mergeProbe(state) },
    );
    // The merge begins while the narrow conflict probe is in flight; the guard
    // after it must see the marker and refuse the add.
    startMergeDuring(runner, state, isNarrowUnmerged);

    const result = await stage(service, { kind: "stage", paths: ["src/app.ts"] });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("operation_in_progress");
    expect(runner.calls.some((call) => call.args[0] === "add")).toBe(false);
  });

  it("rechecks unmerged targets before the unstage reset fallback", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({
        restore: {
          args: ["restore", "--staged"],
          code: 128,
          stderr: "fatal: could not resolve HEAD",
        },
        reset: { args: ["reset", "--"], stdout: "" },
      }),
    );
    // precheck and the fallback recheck that sees the conflict.
    probeSequence(runner, ["", unmergedText(["src/app.ts"])]);

    const result = await stage(service, { kind: "unstage", paths: ["src/app.ts"] });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("conflict");
    expect(runner.calls.some((call) => call.args[0] === "restore")).toBe(true);
    expect(runner.calls.some((call) => call.args[0] === "reset")).toBe(false);
  });

  it("checks the operation after the whole-index preflight, before a hunk apply", async () => {
    const patch = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\n";
    const state: { current: GitRepoOperation | null } = { current: null };
    const { runner, service } = serviceWith(repoSpecs({ apply: { args: ["apply"], stdout: "" } }), {
      metadataProbe: mergeProbe(state),
    });
    startMergeDuring(runner, state, isWholeUnmerged);

    const result = await stage(service, { kind: "stage-hunk", path: "a.ts", patch });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("operation_in_progress");
    expect(runner.calls.some((call) => call.args[0] === "apply")).toBe(false);
  });

  it("rechecks unmerged targets after the safety snapshot, before a discard", async () => {
    let snapshotTaken = false;
    const { runner, service } = serviceWith(
      repoSpecs({
        status: { args: ["status"], stdout: TWO_CHANGED },
        checkout: { args: ["checkout", "--"], stdout: "" },
      }),
      {
        preOpSnapshot: async () => {
          snapshotTaken = true;
        },
      },
    );
    probeSequence(runner, ["", unmergedText(["src/app.ts"])]);

    const result = await stage(service, {
      kind: "discard",
      paths: ["src/app.ts"],
      untracked: false,
    });

    expect(snapshotTaken).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("conflict");
    expect(runner.calls.some((call) => call.args[0] === "checkout")).toBe(false);
  });

  it("rechecks each untracked target before its own trash move", async () => {
    const trashed: string[] = [];
    const { runner, service } = serviceWith(
      repoSpecs({ status: { args: ["status"], stdout: TWO_CHANGED } }),
      {
        trash: {
          trash: async (target) => {
            trashed.push(target);
            return true;
          },
        },
      },
    );
    // precheck, post-snapshot check, first path, then the second path's conflict.
    probeSequence(runner, ["", "", "", unmergedText(["src/new-file.ts"])]);

    const result = await stage(service, {
      kind: "discard",
      paths: ["src/app.ts", "src/new-file.ts"],
      untracked: true,
    });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("conflict");
    expect(trashed).toEqual(["/repo/src/app.ts"]);
  });

  it("checks the operation after the whole-index preflight, before a commit", async () => {
    const state: { current: GitRepoOperation | null } = { current: null };
    const { runner, service } = serviceWith(repoSpecs(), { metadataProbe: mergeProbe(state) });
    startMergeDuring(runner, state, isWholeUnmerged);

    const result = await stage(service, {
      kind: "commit",
      message: "feat: too early",
      amend: false,
    });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("operation_in_progress");
    expect(runner.calls.some((call) => call.args[0] === "commit")).toBe(false);
  });

  it("checks the operation after the final conflict preflight, before restore", async () => {
    const state: { current: GitRepoOperation | null } = { current: null };
    const { runner, service } = serviceWith(
      repoSpecs({ restore: { args: ["restore", "--staged"], stdout: "" } }),
      { metadataProbe: mergeProbe(state) },
    );
    startMergeDuring(runner, state, isNarrowUnmerged);

    const result = await stage(service, { kind: "unstage", paths: ["src/app.ts"] });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("operation_in_progress");
    expect(runner.calls.some((call) => call.args[0] === "restore")).toBe(false);
  });

  it("checks the operation after the fallback conflict preflight, before reset", async () => {
    const state: { current: GitRepoOperation | null } = { current: null };
    let narrowCalls = 0;
    const { runner, service } = serviceWith(
      repoSpecs({
        restore: {
          args: ["restore", "--staged"],
          code: 128,
          stderr: "fatal: could not resolve HEAD",
        },
        reset: { args: ["reset", "--"], stdout: "" },
      }),
      { metadataProbe: mergeProbe(state) },
    );
    startMergeDuring(runner, state, (args) => {
      if (!isNarrowUnmerged(args)) return false;
      narrowCalls += 1;
      return narrowCalls === 2;
    });

    const result = await stage(service, { kind: "unstage", paths: ["src/app.ts"] });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("operation_in_progress");
    expect(runner.calls.some((call) => call.args[0] === "restore")).toBe(true);
    expect(runner.calls.some((call) => call.args[0] === "reset")).toBe(false);
  });

  it("checks the operation after the post-snapshot conflict preflight, before checkout", async () => {
    const state: { current: GitRepoOperation | null } = { current: null };
    let narrowCalls = 0;
    const { runner, service } = serviceWith(
      repoSpecs({
        status: { args: ["status"], stdout: TWO_CHANGED },
        checkout: { args: ["checkout", "--"], stdout: "" },
      }),
      { metadataProbe: mergeProbe(state) },
    );
    startMergeDuring(runner, state, (args) => {
      if (!isNarrowUnmerged(args)) return false;
      narrowCalls += 1;
      return narrowCalls === 2;
    });

    const result = await stage(service, {
      kind: "discard",
      paths: ["src/app.ts"],
      untracked: false,
    });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("operation_in_progress");
    expect(runner.calls.some((call) => call.args[0] === "checkout")).toBe(false);
  });

  it("checks the operation after each path's conflict preflight, before its trash move", async () => {
    const state: { current: GitRepoOperation | null } = { current: null };
    const trashed: string[] = [];
    let narrowCalls = 0;
    const { runner, service } = serviceWith(
      repoSpecs({ status: { args: ["status"], stdout: TWO_CHANGED } }),
      {
        metadataProbe: mergeProbe(state),
        trash: {
          trash: async (target) => {
            trashed.push(target);
            return true;
          },
        },
      },
    );
    startMergeDuring(runner, state, (args) => {
      if (!isNarrowUnmerged(args)) return false;
      narrowCalls += 1;
      return narrowCalls === 4;
    });

    const result = await stage(service, {
      kind: "discard",
      paths: ["src/app.ts", "src/new-file.ts"],
      untracked: true,
    });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("operation_in_progress");
    expect(trashed).toEqual(["/repo/src/app.ts"]);
  });

  it("checks the operation after the exact conflict preflight, before git add", async () => {
    const state: { current: GitRepoOperation | null } = { current: null };
    const { runner, service } = serviceWith(
      repoSpecs({
        "ls-files --unmerged": {
          args: ["ls-files", "--unmerged", "-z"],
          stdout: unmergedText(["src/conflict.ts"]),
        },
        "ls-files shape": {
          args: [
            "ls-files",
            "-z",
            "--cached",
            "--others",
            "--exclude-standard",
            "--",
            ":(literal)src/conflict.ts",
          ],
          stdout: shapeText(["src/conflict.ts"]),
        },
        add: { args: ["add"], stdout: "" },
      }),
      { metadataProbe: mergeProbe(state) },
    );
    // Shape runs first, then the exact narrow probe begins the merge.
    startMergeDuring(runner, state, isNarrowUnmerged);

    const result = await stage(service, {
      kind: "stage-conflict",
      path: "src/conflict.ts",
    });

    expect(result.ok).toBe(false);
    expect(result.error?.code).toBe("operation_in_progress");
    expect(runner.calls.some((call) => call.args[0] === "add")).toBe(false);
  });
});

describe("safety and ordering", () => {
  it("takes a pre-op snapshot before a discard", async () => {
    const order: string[] = [];
    const { runner, service } = serviceWith(
      repoSpecs({
        status: { args: ["status"], stdout: TWO_CHANGED },
        checkout: { args: ["checkout", "--"], stdout: "" },
      }),
      {
        preOpSnapshot: async () => {
          order.push("snapshot");
        },
      },
    );
    // Record when `checkout` actually runs.
    const originalRun = runner.run.bind(runner);
    runner.run = async (root, args, options) => {
      if (args[0] === "checkout") order.push("checkout");
      return originalRun(root, args, options);
    };
    await service.action(ROOT, { kind: "discard", paths: ["src/app.ts"], untracked: false });
    expect(order).toEqual(["snapshot", "checkout"]);
  });

  it("aborts a discard when the safety snapshot fails", async () => {
    const { runner, service } = serviceWith(
      repoSpecs({
        status: { args: ["status"], stdout: TWO_CHANGED },
        checkout: { args: ["checkout", "--"], stdout: "" },
      }),
      {
        preOpSnapshot: async () => {
          throw new Error("checkpoint store is unavailable");
        },
      },
    );
    await expect(
      service.action(ROOT, { kind: "discard", paths: ["src/app.ts"], untracked: false }),
    ).rejects.toThrow(/checkpoint store/);
    expect(runner.calls.some((call) => call.args[0] === "checkout")).toBe(false);
  });

  it("takes a pre-op snapshot before a branch switch", async () => {
    const order: string[] = [];
    const { service } = serviceWith(repoSpecs({ switch: { args: ["switch"], stdout: "" } }), {
      preOpSnapshot: async () => {
        order.push("snapshot");
      },
    });
    await service.action(ROOT, { kind: "checkout-branch", branch: "feat/x" });
    expect(order).toEqual(["snapshot"]);
  });

  it("serialises two actions on the same repository", async () => {
    const seen: string[] = [];
    const { runner, service } = serviceWith(
      repoSpecs({
        status: { args: ["status"], stdout: TWO_CHANGED },
        add: { args: ["add"], stdout: "" },
      }),
    );
    const originalRun = runner.run.bind(runner);
    runner.run = async (root, args, options) => {
      if (args[0] === "add") {
        seen.push(`start:${args[2]}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
        seen.push(`end:${args[2]}`);
      }
      return originalRun(root, args, options);
    };
    await Promise.all([
      service.action(ROOT, { kind: "stage", paths: ["src/app.ts"] }),
      service.action(ROOT, { kind: "stage", paths: ["src/new-file.ts"] }),
    ]);
    expect(seen).toEqual([
      "start::(literal)src/app.ts",
      "end::(literal)src/app.ts",
      "start::(literal)src/new-file.ts",
      "end::(literal)src/new-file.ts",
    ]);
  });
});

describe("readLog", () => {
  it("parses records, decorations, the body and HEAD", async () => {
    const record = (sha: string, subject: string, body: string, refs: string, seconds: string) =>
      `${sha}\u0000${sha.slice(0, 7)}\u0000${subject}\u0000Ada\u0000${seconds}\u0000${refs}\u0000${body}\u001e`;
    const stdout = [
      record(
        "a".repeat(40),
        "feat: newest",
        "Body line one\nBody line two\n",
        "HEAD -> main, origin/main, tag: v1",
        "1700000000",
      ),
      record("b".repeat(40), "fix: older", "", "", "1600000000"),
    ].join("\n");
    const runner = createFakeGitRunner([{ args: ["log"], stdout }]);
    const entries = await readLog(runner, ROOT, { limit: 30, skip: 0 });
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual({
      sha: "a".repeat(40),
      shortSha: "aaaaaaa",
      subject: "feat: newest",
      body: "Body line one\nBody line two",
      author: "Ada",
      at: 1_700_000_000_000,
      refs: ["main", "origin/main", "v1"],
      head: true,
    });
    expect(entries[1]?.head).toBe(false);
    expect(entries[1]?.refs).toEqual([]);
    expect(entries[1]?.body).toBe("");
  });

  it("passes the page window and the path to git", async () => {
    const runner = createFakeGitRunner([{ args: ["log"], stdout: "" }]);
    await readLog(runner, ROOT, { limit: 30, skip: 60, path: "src/a.ts" });
    const args = runner.calls[0]?.args ?? [];
    expect(args).toContain("--max-count=30");
    expect(args).toContain("--skip=60");
    expect(args).toContain("--");
    expect(args).toContain("src/a.ts");
  });

  it("skips a malformed record instead of failing the page", async () => {
    const runner = createFakeGitRunner([
      { args: ["log"], stdout: "not-a-sha\u0000\u0000\u0000\u0000\u0000\u001e" },
    ]);
    expect(await readLog(runner, ROOT, { limit: 30, skip: 0 })).toEqual([]);
  });

  it("returns nothing when git fails", async () => {
    const runner = createFakeGitRunner([
      { args: ["log"], code: 128, stderr: "fatal: bad revision" },
    ]);
    expect(await readLog(runner, ROOT, { limit: 30, skip: 0 })).toEqual([]);
  });
});

describe("branches", () => {
  it("lists local branches sorted, with the current one", async () => {
    const { service } = serviceWith(
      repoSpecs({
        refs: {
          args: ["for-each-ref"],
          stdout: "zeta\nmain\nalpha\n",
        },
      }),
    );
    expect(await service.branches(ROOT)).toEqual({
      local: ["alpha", "main", "zeta"],
      current: "main",
    });
  });

  it("returns an empty list outside a repository", async () => {
    const { service } = serviceWith([
      { args: ["rev-parse", "--show-toplevel"], code: 128 },
      { args: ["rev-parse", "--is-bare-repository"], stdout: "false\n" },
    ]);
    expect(await service.branches("/docs")).toEqual({ local: [], current: null });
  });
});

describe("against a real repository", () => {
  let fixture: GitFixture;

  beforeAll(async () => {
    fixture = await gitFixture();
  });

  afterAll(async () => {
    await fixture?.cleanup();
  });

  it("runs stage → commit → unstage → discard end to end", async () => {
    if (fixture.skipReason) return;
    const runner = createNodeGitRunner();
    const service = createGitService({
      runner,
      now: () => Date.now(),
      metadataProbe: metadataKind,
    });

    await fixture.write("README.md", "# fixture\nedited\n");
    await fixture.write("notes.txt", "untracked\n");

    const before = await service.snapshot(fixture.root, { fresh: true });
    expect(before.available).toBe(true);
    expect(before.changed.map((entry) => entry.path).sort()).toEqual(["README.md", "notes.txt"]);

    // Stage, then commit.
    expect((await service.action(fixture.root, { kind: "stage", paths: ["README.md"] })).ok).toBe(
      true,
    );
    const staged = await service.snapshot(fixture.root, { fresh: true });
    expect(staged.staged.map((entry) => entry.path)).toEqual(["README.md"]);

    const committed = await service.action(fixture.root, {
      kind: "commit",
      message: "docs: edit the readme",
      amend: false,
    });
    expect(committed.ok, JSON.stringify(committed.error)).toBe(true);

    const afterCommit = await service.snapshot(fixture.root, { fresh: true });
    expect(afterCommit.staged).toEqual([]);
    expect(afterCommit.changed.map((entry) => entry.path)).toEqual(["notes.txt"]);

    const log = await service.log(fixture.root, { limit: 5 });
    expect(log[0]?.subject).toBe("docs: edit the readme");

    // Stage the untracked file, then unstage it again.
    await service.action(fixture.root, { kind: "stage", paths: ["notes.txt"] });
    expect(
      (await service.snapshot(fixture.root, { fresh: true })).staged.map((e) => e.path),
    ).toEqual(["notes.txt"]);
    expect((await service.action(fixture.root, { kind: "unstage", paths: ["notes.txt"] })).ok).toBe(
      true,
    );
    expect(await fixture.git(["diff", "--cached", "--name-only"])).toBe("");

    // Discard the work-tree edit; the file returns to HEAD's content.
    await fixture.write("README.md", "# fixture\ndirty again\n");
    const discarded = await service.action(fixture.root, {
      kind: "discard",
      paths: ["README.md"],
      untracked: false,
    });
    expect(discarded.ok, JSON.stringify(discarded.error)).toBe(true);
    expect(await fixture.read("README.md")).toBe("# fixture\nedited\n");
  });

  it("stages and unstages a single hunk through the service", async () => {
    if (fixture.skipReason) return;
    const runner = createNodeGitRunner();
    const service = createGitService({
      runner,
      now: () => Date.now(),
      metadataProbe: metadataKind,
    });

    const lines = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join("\n");
    await fixture.write("hunks.txt", `${lines}\n`);
    await fixture.git(["add", "hunks.txt"]);
    await fixture.git(["commit", "-m", "test: seed hunks"]);

    const edited = `${lines}\n`
      .replace("line 2\n", "line TWO\n")
      .replace("line 38\n", "line THIRTY-EIGHT\n");
    await fixture.write("hunks.txt", edited);

    const diff = await service.diff(fixture.root, { path: "hunks.txt" });
    const file = diff.files[0];
    if (!file?.hunks[0]) throw new Error("expected two hunks");
    expect(file.hunks).toHaveLength(2);

    const { buildHunkPatch } = await import("../../src/git/diff");
    const result = await service.action(fixture.root, {
      kind: "stage-hunk",
      path: "hunks.txt",
      patch: buildHunkPatch(file, file.hunks[0]),
    });
    expect(result.ok, JSON.stringify(result.error)).toBe(true);

    const staged = await fixture.git(["diff", "--cached", "--", "hunks.txt"]);
    expect(staged).toContain("+line TWO");
    expect(staged).not.toContain("+line THIRTY-EIGHT");
  });

  it("lists and stages a file inside a brand-new folder", async () => {
    if (fixture.skipReason) return;
    const runner = createNodeGitRunner();
    const service = createGitService({
      runner,
      now: () => Date.now(),
      metadataProbe: metadataKind,
    });

    await fixture.write("feature/new/deep.ts", "export const deep = 1;\n");

    const snapshot = await service.snapshot(fixture.root, { fresh: true });
    expect(snapshot.changed).toContainEqual(
      expect.objectContaining({ path: "feature/new/deep.ts", status: "untracked" }),
    );

    // `knownPaths` re-reads status with the same argv; a folder record would
    // have made this a `pathspec` refusal.
    const staged = await service.action(fixture.root, {
      kind: "stage",
      paths: ["feature/new/deep.ts"],
    });
    expect(staged.ok, JSON.stringify(staged.error)).toBe(true);
    expect(
      (await service.snapshot(fixture.root, { fresh: true })).staged.map((entry) => entry.path),
    ).toContain("feature/new/deep.ts");
  });

  it("reads status with a held index lock and reports a corrupt index honestly", async () => {
    if (fixture.skipReason) return;
    const local = await gitFixture();
    try {
      if (local.skipReason) return;
      const service = createGitService({
        runner: createNodeGitRunner(),
        now: () => Date.now(),
        metadataProbe: metadataKind,
      });
      await local.write("notes.txt", "untracked\n");

      // Runner flags disable optional locks, so a held `index.lock` does not
      // stop a read. The app must not remove the lock either.
      const lock = join(local.root, ".git", "index.lock");
      await writeFile(lock, "");
      const withLock = await service.snapshot(local.root, { fresh: true });
      expect(withLock.available).toBe(true);
      expect(withLock.changed.map((entry) => entry.path)).toContain("notes.txt");
      expect(await local.exists(".git/index.lock")).toBe(true);
      await rm(lock);

      // A genuinely unreadable index is a read failure, never a plain folder:
      // the rail must offer a refresh, not Initialize.
      await writeFile(join(local.root, ".git", "index"), "not an index");
      const broken = await service.snapshot(local.root, { fresh: true });
      expect(broken.available).toBe(false);
      expect(broken.reason).toBe("status_failed");
      expect(broken.statusError).toBeDefined();
      expect(broken.reason).not.toBe("not_a_repo");
    } finally {
      await local.cleanup();
    }
  });

  it("stages a stash-pop conflict only on an explicit conflict action", async () => {
    const local = await gitFixture();
    try {
      if (local.skipReason) return;
      const service = createGitService({
        runner: createNodeGitRunner(),
        now: () => Date.now(),
        metadataProbe: metadataKind,
      });

      // A stash conflict has no operation marker. Ordinary lists must not own it.
      await local.write("README.md", "stashed\n");
      await local.git(["stash", "push"]);
      await local.write("README.md", "current\n");
      await local.git(["commit", "-am", "current"]);
      expect((await local.tryGit(["stash", "pop"])).code).not.toBe(0);
      await local.write("README.md", "resolved\n");
      await local.write("notes.txt", "unrelated\n");

      const conflicted = await service.snapshot(local.root, { fresh: true });
      expect(conflicted.conflicts.map((entry) => entry.path)).toEqual(["README.md"]);
      expect(conflicted.conflictCount).toBe(1);
      expect(conflicted.staged).toEqual([]);
      expect(conflicted.changed.map((entry) => entry.path)).toEqual(["notes.txt"]);

      // The commit and any ordinary stage are refused while the index is unmerged.
      const refusedCommit = await service.action(local.root, {
        kind: "commit",
        message: "fix: too early",
        amend: false,
      });
      expect(refusedCommit.ok).toBe(false);
      expect(refusedCommit.error?.code).toBe("conflict");
      const refusedStage = await service.action(local.root, {
        kind: "stage",
        paths: ["README.md"],
      });
      expect(refusedStage.ok).toBe(false);
      expect(refusedStage.error?.code).toBe("conflict");

      // Bulk/regular staging still handles the unrelated file and leaves the
      // conflict exactly where it was.
      const stagedOther = await service.action(local.root, {
        kind: "stage",
        paths: ["notes.txt"],
      });
      expect(stagedOther.ok, JSON.stringify(stagedOther.error)).toBe(true);
      const afterOther = await service.snapshot(local.root, { fresh: true });
      expect(afterOther.conflicts.map((entry) => entry.path)).toEqual(["README.md"]);
      expect(afterOther.staged.map((entry) => entry.path)).toEqual(["notes.txt"]);

      const staged = await service.action(local.root, {
        kind: "stage-conflict",
        path: "README.md",
      });
      expect(staged.ok, JSON.stringify(staged.error)).toBe(true);
      expect(await local.git(["show", ":README.md"])).toBe("resolved\n");
      const resolved = await service.snapshot(local.root, { fresh: true });
      expect(resolved.conflictCount).toBe(0);
      expect(resolved.conflicts).toEqual([]);

      // The explicit action refuses a stale/resolved target instead of staging
      // whatever the ordinary path now means.
      const stale = await service.action(local.root, {
        kind: "stage-conflict",
        path: "README.md",
      });
      expect(stale.ok).toBe(false);
      expect(stale.error?.code).toBe("pathspec");

      // With the last path resolved, the ordinary commit works again.
      const commit = await service.action(local.root, {
        kind: "commit",
        message: "fix: resolve the conflict",
        amend: false,
      });
      expect(commit.ok, JSON.stringify(commit.error)).toBe(true);
    } finally {
      await local.cleanup();
    }
  });

  it("records a deleted conflict worktree file and stages its deletion", async () => {
    const local = await gitFixture();
    try {
      if (local.skipReason) return;
      const service = createGitService({
        runner: createNodeGitRunner(),
        now: () => Date.now(),
        metadataProbe: metadataKind,
      });
      await local.write("README.md", "stashed\n");
      await local.git(["stash", "push"]);
      await local.write("README.md", "current\n");
      await local.git(["commit", "-am", "current"]);
      expect((await local.tryGit(["stash", "pop"])).code).not.toBe(0);
      await rm(join(local.root, "README.md"));

      const conflicted = await service.snapshot(local.root, { fresh: true });
      const row = conflicted.conflicts.find((entry) => entry.path === "README.md");
      expect(row?.worktreeMissing).toBe(true);

      const staged = await service.action(local.root, {
        kind: "stage-conflict",
        path: "README.md",
      });
      expect(staged.ok, JSON.stringify(staged.error)).toBe(true);
      const resolved = await service.snapshot(local.root, { fresh: true });
      expect(resolved.conflictCount).toBe(0);
      expect(resolved.staged.find((entry) => entry.path === "README.md")?.status).toBe("deleted");
    } finally {
      await local.cleanup();
    }
  });

  it("stages a bracket-named conflict literally, never a similarly named file", async () => {
    const local = await gitFixture();
    try {
      if (local.skipReason) return;
      const service = createGitService({
        runner: createNodeGitRunner(),
        now: () => Date.now(),
        metadataProbe: metadataKind,
      });
      // `docs/[draft].ts` is a real filename, but as a glob it also matches
      // `docs/d.ts`. The write must be literal, not a pathspec expansion.
      await local.write("docs/[draft].ts", "base\n");
      await local.write("docs/d.ts", "base\n");
      await local.git(["add", "docs"]);
      await local.git(["commit", "-m", "docs: seed"]);
      await local.write("docs/[draft].ts", "stashed\n");
      await local.git(["stash", "push"]);
      await local.write("docs/[draft].ts", "current\n");
      await local.git(["commit", "-am", "docs: current"]);
      await local.write("docs/d.ts", "ordinary\n");
      expect((await local.tryGit(["stash", "pop"])).code).not.toBe(0);

      const conflicted = await service.snapshot(local.root, { fresh: true });
      expect(conflicted.conflicts.map((entry) => entry.path)).toEqual(["docs/[draft].ts"]);

      const staged = await service.action(local.root, {
        kind: "stage-conflict",
        path: "docs/[draft].ts",
      });
      expect(staged.ok, JSON.stringify(staged.error)).toBe(true);
      expect(await local.git(["diff", "--cached", "--name-only"])).toBe("docs/[draft].ts\n");
      // The similarly named ordinary file is still an unstaged change.
      const after = await service.snapshot(local.root, { fresh: true });
      expect(after.changed.map((entry) => entry.path)).toEqual(["docs/d.ts"]);
    } finally {
      await local.cleanup();
    }
  });

  it("refuses a conflict stage when the work-tree path became a directory", async () => {
    const local = await gitFixture();
    try {
      if (local.skipReason) return;
      const service = createGitService({
        runner: createNodeGitRunner(),
        now: () => Date.now(),
        metadataProbe: metadataKind,
      });
      await local.write("README.md", "stashed\n");
      await local.git(["stash", "push"]);
      await local.write("README.md", "current\n");
      await local.git(["commit", "-am", "current"]);
      expect((await local.tryGit(["stash", "pop"])).code).not.toBe(0);

      // Replace the conflicted file with a directory holding an unrelated file:
      // a literal pathspec would now widen the stage to that descendant.
      await rm(join(local.root, "README.md"));
      await mkdir(join(local.root, "README.md"), { recursive: true });
      await local.write("README.md/child.txt", "unrelated\n");

      const result = await service.action(local.root, {
        kind: "stage-conflict",
        path: "README.md",
      });
      expect(result.ok).toBe(false);
      expect(result.error?.code).toBe("pathspec");
      expect(result.error?.message).toMatch(/single work-tree file/i);
      // Nothing was staged, including the unrelated descendant, and the index
      // still holds the unmerged path.
      expect(await local.git(["ls-files", "--cached", "--", "README.md/child.txt"])).toBe("");
      expect(await local.git(["ls-files", "--unmerged"])).toContain("README.md");
      expect(await local.exists("README.md/child.txt")).toBe(true);
    } finally {
      await local.cleanup();
    }
  });
});

describe("conflict diff through the service", () => {
  it("reads a conflicted merge as a notice while ordinary diffs stay readable", async () => {
    const fixture = await gitFixture();
    if (fixture.skipReason) return;
    try {
      const runner = createNodeGitRunner();
      const service = createGitService({
        runner,
        now: () => Date.now(),
        metadataProbe: metadataKind,
      });

      await fixture.write("README.md", "base\n");
      await fixture.write("notes.txt", "one\n");
      await fixture.git(["add", "-A"]);
      await fixture.git(["commit", "-m", "seed"]);
      await fixture.git(["checkout", "-b", "side"]);
      await fixture.write("README.md", "side\n");
      await fixture.git(["commit", "-am", "side"]);
      await fixture.git(["checkout", "main"]);
      await fixture.write("README.md", "main\n");
      await fixture.git(["commit", "-am", "main"]);
      const mainSha = (await fixture.git(["rev-parse", "HEAD"])).trim();
      expect((await fixture.tryGit(["merge", "side"])).code).not.toBe(0);
      await fixture.write("notes.txt", "two\n");

      // The repository is readable during the operation (row 1/2 policy).
      const snapshot = await service.snapshot(fixture.root, { fresh: true });
      expect(snapshot.available).toBe(true);
      expect(snapshot.conflicts.map((entry) => entry.path)).toEqual(["README.md"]);

      const targeted = await service.diff(fixture.root, { path: "README.md" });
      expect(targeted.conflicted).toBe(true);
      expect(targeted.files).toEqual([]);
      expect(targeted.conflictedPaths).toEqual(["README.md"]);

      const aggregate = await service.diff(fixture.root, {});
      expect(aggregate.conflicted).toBe(true);
      expect(aggregate.files.map((file) => file.path)).toEqual(["notes.txt"]);

      const regular = await service.diff(fixture.root, { path: "notes.txt" });
      expect(regular.conflicted).toBeUndefined();
      expect(regular.files.map((file) => file.path)).toEqual(["notes.txt"]);

      // History is immutable: the same path read from the commit is ordinary.
      const historical = await service.diff(fixture.root, {
        commit: mainSha,
        path: "README.md",
      });
      expect(historical.conflicted).toBeUndefined();
      expect(historical.files[0]?.path).toBe("README.md");
      expect(historical.files[0]?.hunks.length).toBeGreaterThan(0);
    } finally {
      await fixture.cleanup();
    }
  }, 120_000);
});

describe("active operations against a real repository", () => {
  /** True when this git understands `GIT_OPTIONAL_LOCKS` (2.15+). */
  async function supportsOptionalLocks(local: GitFixture): Promise<boolean> {
    const match = /(\d+)\.(\d+)/.exec(await local.git(["--version"]));
    if (!match) return false;
    const major = Number(match[1]);
    const minor = Number(match[2]);
    return major > 2 || (major === 2 && minor >= 15);
  }

  it("keeps a clean paused --no-commit merge readable and refuses writes until it finishes", async () => {
    const local = await gitFixture();
    try {
      if (local.skipReason) return;
      const service = createGitService({
        runner: createNodeGitRunner(),
        now: () => Date.now(),
        metadataProbe: metadataKind,
      });

      // A real non-fast-forward merge: both sides move, then pause before the
      // commit. There is no conflict here — a paused operation is enough.
      await local.git(["checkout", "-b", "side"]);
      await local.write("side.txt", "side\n");
      await local.git(["add", "side.txt"]);
      await local.git(["commit", "-m", "feat: side"]);
      await local.git(["checkout", "main"]);
      await local.write("main.txt", "main\n");
      await local.git(["add", "main.txt"]);
      await local.git(["commit", "-m", "feat: main"]);
      const headBefore = (await local.git(["rev-parse", "HEAD"])).trim();
      await local.git(["merge", "--no-ff", "--no-commit", "side"]);
      expect(await local.exists(".git/MERGE_HEAD")).toBe(true);

      const paused = await service.snapshot(local.root, { fresh: true });
      expect(paused.available).toBe(true);
      expect(paused.repo?.operation).toBe("merge");
      expect(paused.conflicts).toEqual([]);
      expect(paused.conflictCount).toBe(0);
      expect(paused.staged.map((entry) => entry.path)).toContain("side.txt");

      // Every read stays honest and none of them touches HEAD, the index or
      // the marker: the app is not resolving anything behind the user's back.
      const indexBefore = await local.git(["ls-files", "-s"]);
      expect((await service.log(local.root, { limit: 5 })).length).toBeGreaterThan(0);
      const stagedDiff = await service.diff(local.root, { path: "side.txt", staged: true });
      expect(stagedDiff.files.map((file) => file.path)).toEqual(["side.txt"]);
      await service.snapshot(local.root, { fresh: true });
      expect((await local.git(["rev-parse", "HEAD"])).trim()).toBe(headBefore);
      expect(await local.git(["ls-files", "-s"])).toBe(indexBefore);
      expect(await local.exists(".git/MERGE_HEAD")).toBe(true);

      // The engine guard refuses writes while the operation is active.
      const refusedStage = await service.action(local.root, {
        kind: "stage",
        paths: ["side.txt"],
      });
      expect(refusedStage.ok).toBe(false);
      expect(refusedStage.error?.code).toBe("operation_in_progress");
      const refusedCommit = await service.action(local.root, {
        kind: "commit",
        message: "feat: too early",
        amend: false,
      });
      expect(refusedCommit.ok).toBe(false);
      expect(refusedCommit.error?.code).toBe("operation_in_progress");
      expect((await service.snapshot(local.root, { fresh: true })).repo?.operation).toBe("merge");

      // Finishing it in a terminal clears the marker and writes work again.
      await local.git(["commit", "--no-edit"]);
      const finished = await service.snapshot(local.root, { fresh: true });
      expect(finished.available).toBe(true);
      expect(finished.repo?.operation).toBeNull();
      expect(await local.exists(".git/MERGE_HEAD")).toBe(false);
      await local.write("notes.txt", "after the merge\n");
      const staged = await service.action(local.root, { kind: "stage", paths: ["notes.txt"] });
      expect(staged.ok, JSON.stringify(staged.error)).toBe(true);
    } finally {
      await local.cleanup();
    }
  }, 120_000);

  it("reads a real conflicted rebase and recovers after it is aborted", async () => {
    const local = await gitFixture();
    try {
      if (local.skipReason) return;
      const service = createGitService({
        runner: createNodeGitRunner(),
        now: () => Date.now(),
        metadataProbe: metadataKind,
      });

      await local.write("README.md", "base\n");
      await local.git(["commit", "-am", "test: base"]);
      await local.git(["checkout", "-b", "topic"]);
      await local.write("README.md", "topic\n");
      await local.git(["commit", "-am", "test: topic"]);
      await local.git(["checkout", "main"]);
      await local.write("README.md", "main\n");
      await local.git(["commit", "-am", "test: main"]);
      await local.git(["checkout", "topic"]);
      const topicHead = (await local.git(["rev-parse", "HEAD"])).trim();
      expect((await local.tryGit(["rebase", "main"])).code).not.toBe(0);
      expect(await local.exists(".git/rebase-merge")).toBe(true);
      expect((await readdir(join(local.root, ".git", "rebase-merge"))).length).toBeGreaterThan(0);
      // A rebase detaches HEAD onto the upstream commit; whatever it points at
      // now, the app's reads must not move it.
      const headDuringRebase = (await local.git(["rev-parse", "HEAD"])).trim();

      const rebasing = await service.snapshot(local.root, { fresh: true });
      expect(rebasing.available).toBe(true);
      expect(rebasing.repo?.operation).toBe("rebase");
      expect(rebasing.conflicts.map((entry) => entry.path)).toEqual(["README.md"]);
      expect(rebasing.conflictCount).toBe(1);
      expect(rebasing.staged).toEqual([]);

      // Reads work during the rebase and mutate nothing — no index entry, no
      // marker, no HEAD move. The targeted conflict is a typed notice; the
      // same path read from a commit is still an ordinary diff.
      const indexBefore = await local.git(["ls-files", "-s"]);
      expect((await service.log(local.root, { limit: 5 })).length).toBeGreaterThan(0);
      const conflictDiff = await service.diff(local.root, { path: "README.md" });
      expect(conflictDiff.conflicted).toBe(true);
      expect(conflictDiff.files).toEqual([]);
      const historical = await service.diff(local.root, {
        commit: topicHead,
        path: "README.md",
      });
      expect(historical.conflicted).toBeUndefined();
      expect(historical.files[0]?.path).toBe("README.md");
      expect(await local.git(["ls-files", "-s"])).toBe(indexBefore);
      expect((await local.git(["rev-parse", "HEAD"])).trim()).toBe(headDuringRebase);

      const refused = await service.action(local.root, {
        kind: "stage-conflict",
        path: "README.md",
      });
      expect(refused.ok).toBe(false);
      expect(refused.error?.code).toBe("operation_in_progress");
      expect(await local.exists(".git/rebase-merge")).toBe(true);

      // Aborting in a terminal clears the markers; the same service object
      // observes the recovery on the next fresh read, with writes restored.
      await local.git(["rebase", "--abort"]);
      const recovered = await service.snapshot(local.root, { fresh: true });
      expect(recovered.available).toBe(true);
      expect(recovered.repo?.operation).toBeNull();
      expect(recovered.conflicts).toEqual([]);
      expect(recovered.conflictCount).toBe(0);
      expect(await local.exists(".git/rebase-merge")).toBe(false);
      expect((await local.git(["rev-parse", "HEAD"])).trim()).toBe(topicHead);
      expect((await local.git(["status", "--porcelain"])).trim()).toBe("");

      await local.write("notes.txt", "recovered\n");
      const staged = await service.action(local.root, { kind: "stage", paths: ["notes.txt"] });
      expect(staged.ok, JSON.stringify(staged.error)).toBe(true);
    } finally {
      await local.cleanup();
    }
  }, 120_000);

  it("reads with a real held index lock and leaves the lock untouched when a write is refused", async () => {
    const local = await gitFixture();
    try {
      if (local.skipReason) return;
      const service = createGitService({
        runner: createNodeGitRunner(),
        now: () => Date.now(),
        metadataProbe: metadataKind,
      });
      await local.write("notes.txt", "locked\n");
      const lock = join(local.root, ".git", "index.lock");
      await writeFile(lock, "held by another process\n");
      const lockBytes = await readFile(lock, "utf8");

      if (await supportsOptionalLocks(local)) {
        // The runner passes GIT_OPTIONAL_LOCKS=0, so status does not need the
        // index lock: the repository stays readable while someone else holds it.
        const readable = await service.snapshot(local.root, { fresh: true });
        expect(readable.available).toBe(true);
        expect(readable.statusError).toBeUndefined();
        expect(readable.changed.map((entry) => entry.path)).toContain("notes.txt");
      } else {
        // Older git cannot skip optional locks; the read itself must fail
        // honestly instead of pretending the tree is clean.
        const unreadable = await service.snapshot(local.root, { fresh: true });
        expect(unreadable.available).toBe(false);
        expect(unreadable.statusError?.code).toBe("index_locked");
      }
      expect(await readFile(lock, "utf8")).toBe(lockBytes);

      // A mutation needs the lock git will not give it: classified, no write.
      const refused = await service.action(local.root, { kind: "stage", paths: ["notes.txt"] });
      expect(refused.ok).toBe(false);
      expect(refused.error?.code).toBe("index_locked");
      expect(await local.git(["diff", "--cached", "--name-only"])).toBe("");
      // Pi Desktop never removes a lock it did not create.
      expect(await readFile(lock, "utf8")).toBe(lockBytes);
      expect(await local.exists(".git/index.lock")).toBe(true);

      // Reads stay usable after the refusal, and the lock survives them too.
      const stillReadable = await service.snapshot(local.root, { fresh: true });
      if (await supportsOptionalLocks(local)) {
        expect(stillReadable.available).toBe(true);
        expect(stillReadable.changed.map((entry) => entry.path)).toContain("notes.txt");
      }
      expect(await readFile(lock, "utf8")).toBe(lockBytes);

      // Releasing the lock is all that was missing.
      await rm(lock);
      const staged = await service.action(local.root, { kind: "stage", paths: ["notes.txt"] });
      expect(staged.ok, JSON.stringify(staged.error)).toBe(true);
    } finally {
      await local.cleanup();
    }
  }, 120_000);
});
