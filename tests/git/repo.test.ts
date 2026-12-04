import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  initRepository,
  isRepository,
  probeOperation,
  readIdentity,
  readRepo,
  resolveGitDir,
  type GitMetadataKind,
  type GitMetadataProbe,
} from "../../src/git/repo";
import { createFakeGitRunner, createNodeGitRunner, type FakeGitSpec } from "../../src/git/runner";
import { gitFixture, type GitFixture } from "./fixture";

/**
 * Repository discovery (git-checkpoint plan step 3).
 *
 * Two layers: the fake runner proves the *questions* (which commands, in what
 * order, and how each answer is interpreted), and a real repository proves the
 * answers are shaped the way git actually prints them.
 */

const TOP = "/repo\n";

/** A `stat`-backed folder probe, the shape `readRepo` expects in production. */
async function pathKind(target: string): Promise<"file" | "directory" | null> {
  try {
    const info = await stat(target);
    return info.isDirectory() ? "directory" : "file";
  } catch {
    return null;
  }
}

/**
 * A `stat`-backed metadata probe: absence is `null`, a permission/IO failure
 * rejects (the engine turns that into `unknown`), and any other entry kind is
 * reported so the marker-kind check can reject it.
 */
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

/** A metadata probe over explicit entries; every other path is absent. */
function metadataFor(entries: Record<string, GitMetadataKind>): GitMetadataProbe {
  return async (target) => entries[target] ?? null;
}

describe("readRepo with a fake runner", () => {
  function runnerFor(
    overrides: Record<
      string,
      | string
      | {
          code?: number;
          stdout?: string;
          stderr?: string;
          missing?: boolean;
          timedOut?: boolean;
        }
    > = {},
  ) {
    const defaults: Record<
      string,
      | string
      | {
          code?: number;
          stdout?: string;
          stderr?: string;
          missing?: boolean;
          timedOut?: boolean;
        }
    > = {
      "rev-parse --show-toplevel": TOP,
      "rev-parse --is-inside-work-tree": "true\n",
      "rev-parse --absolute-git-dir": "/repo/.git\n",
      "symbolic-ref --short HEAD": "main\n",
      "rev-parse --short HEAD": "abc1234\n",
      "rev-parse --abbrev-ref --symbolic-full-name @{upstream}": "origin/main\n",
      remote: "origin\nupstream\n",
      "rev-list --left-right --count @{upstream}...HEAD": "2\t3\n",
      "config --get user.name": "Ada\n",
      "config --get user.email": "ada@example.com\n",
      "config --local --get user.name": "",
      "config --global --get user.name": "Ada\n",
      "config --system --get user.name": "",
    };
    const specs: FakeGitSpec[] = Object.entries({ ...defaults, ...overrides }).map(
      ([key, value]) => {
        const args = key.split(" ");
        return typeof value === "string" ? { args, stdout: value } : { args, ...value };
      },
    );
    return createFakeGitRunner(specs);
  }

  it("reads a healthy repository", async () => {
    const result = await readRepo(runnerFor(), "/repo");
    expect(result.available).toBe(true);
    expect(result.repo).toEqual({
      root: "/repo",
      gitDir: "/repo/.git",
      branch: "main",
      head: "abc1234",
      detached: false,
      empty: false,
      upstream: "origin/main",
      ahead: 3,
      behind: 2,
      remotes: ["origin", "upstream"],
      identity: { name: "Ada", email: "ada@example.com", source: "global" },
    });
  });

  it("reports a missing git binary", async () => {
    const runner = createFakeGitRunner([{ args: ["rev-parse", "--show-toplevel"], missing: true }]);
    const result = await readRepo(runner, "/repo");
    expect(result.available).toBe(false);
    expect(result.reason).toBe("git_missing");
  });

  it("reports a plain folder as not_a_repo", async () => {
    const runner = createFakeGitRunner([
      { args: ["rev-parse", "--show-toplevel"], code: 128, stderr: "fatal: not a git repository" },
      { args: ["rev-parse", "--is-bare-repository"], stdout: "false\n" },
    ]);
    const result = await readRepo(runner, "/docs");
    expect(result.available).toBe(false);
    expect(result.reason).toBe("not_a_repo");
    expect(result.detail).toMatch(/not a git repository/);
  });

  it("distinguishes a bare repository", async () => {
    const runner = createFakeGitRunner([
      { args: ["rev-parse", "--show-toplevel"], code: 128 },
      { args: ["rev-parse", "--is-bare-repository"], stdout: "true\n" },
    ]);
    const result = await readRepo(runner, "/srv/repo.git");
    expect(result.reason).toBe("bare_repo");
  });

  it("reports a missing folder without asking git", async () => {
    const runner = createFakeGitRunner([]);
    const result = await readRepo(runner, "/gone", {
      pathKind: async () => null,
    });
    expect(result.reason).toBe("no_folder");
    expect(runner.calls).toEqual([]);
  });

  it("keeps layout discovery marker-independent while the separate probe reports a merge", async () => {
    const runner = runnerFor();
    const metadata = metadataFor({
      "/repo/.git": "directory",
      "/repo/.git/MERGE_HEAD": "file",
    });
    const result = await readRepo(runner, "/repo");
    expect(result.available).toBe(true);
    expect(result.gitDir).toBe("/repo/.git");
    expect(await probeOperation(metadata, result.gitDir ?? null)).toBe("merge");
    // Marker probing is a metadata port, not one git subprocess per marker.
    expect(runner.calls.some((call) => call.args.includes("--git-path"))).toBe(false);
  });

  it.each([
    ["rebase-merge", "directory", "rebase"],
    ["rebase-apply", "directory", "rebase-apply"],
    ["MERGE_HEAD", "file", "merge"],
    ["CHERRY_PICK_HEAD", "file", "cherry-pick"],
    ["REVERT_HEAD", "file", "revert"],
    ["sequencer/todo", "file", "sequencer"],
  ] as const)("detects %s as %s", async (marker, kind, operation) => {
    const probe = metadataFor({
      "/repo/.git": "directory",
      [`/repo/.git/${marker}`]: kind,
    });
    expect(await probeOperation(probe, "/repo/.git")).toBe(operation);
  });

  it("prefers a rebase marker over nested merge and cherry-pick markers", async () => {
    const probe = metadataFor({
      "/repo/.git": "directory",
      "/repo/.git/rebase-merge": "directory",
      "/repo/.git/MERGE_HEAD": "file",
      "/repo/.git/CHERRY_PICK_HEAD": "file",
    });
    expect(await probeOperation(probe, "/repo/.git")).toBe("rebase");
  });

  it("ignores a bare sequencer directory and files that are not operation markers", async () => {
    const probe = metadataFor({
      "/repo/.git": "directory",
      "/repo/.git/sequencer": "directory",
      "/repo/.git/AUTO_MERGE": "file",
      "/repo/.git/REBASE_HEAD": "file",
      "/repo/.git/BISECT_LOG": "file",
      "/repo/.git/index.lock": "file",
    });
    expect(await probeOperation(probe, "/repo/.git")).toBeNull();
    // The same metadata says nothing about repository layout.
    expect((await readRepo(runnerFor(), "/repo")).available).toBe(true);
  });

  it("returns unknown when a malformed earlier check leaves no confirmed marker", async () => {
    const probe = metadataFor({
      "/repo/.git": "directory",
      "/repo/.git/rebase-merge": "file",
    });
    expect(await probeOperation(probe, "/repo/.git")).toBe("unknown");
  });

  it("still finds a later confirmed marker after a malformed earlier check", async () => {
    const probe = metadataFor({
      "/repo/.git": "directory",
      "/repo/.git/rebase-merge": "file",
      "/repo/.git/MERGE_HEAD": "file",
    });
    expect(await probeOperation(probe, "/repo/.git")).toBe("merge");
  });

  it("still finds a later confirmed marker after an unreadable earlier check", async () => {
    const probe: GitMetadataProbe = async (target) => {
      if (target === "/repo/.git") return "directory";
      if (target === "/repo/.git/MERGE_HEAD") throw new Error("EACCES: permission denied");
      if (target === "/repo/.git/REVERT_HEAD") return "file";
      return null;
    };
    expect(await probeOperation(probe, "/repo/.git")).toBe("revert");
  });

  it("treats an ENOTDIR-style sequencer path as unverified, not absent", async () => {
    // A file named `sequencer` makes `sequencer/todo` malformed. The main
    // adapter reports ENOTDIR as "other", not confirmed absence.
    const probe = metadataFor({
      "/repo/.git": "directory",
      "/repo/.git/sequencer/todo": "other",
    });
    expect(await probeOperation(probe, "/repo/.git")).toBe("unknown");
  });

  it("distinguishes verified absence from an unreadable Git directory", async () => {
    expect(
      await probeOperation(metadataFor({ "/repo/.git": "directory" }), "/repo/.git"),
    ).toBeNull();
    expect(await probeOperation(metadataFor({}), "/repo/.git")).toBe("unknown");
    expect(await probeOperation(metadataFor({}), null)).toBe("unknown");

    const throws: GitMetadataProbe = async (target) => {
      if (target === "/repo/.git") throw new Error("EACCES: permission denied");
      return null;
    };
    expect(await probeOperation(throws, "/repo/.git")).toBe("unknown");
  });

  it("resolves a relative --git-dir fallback against the work-tree root", async () => {
    const runner = runnerFor({
      "rev-parse --absolute-git-dir": {
        code: 129,
        stderr: "error: unknown option `absolute-git-dir'\n",
      },
      "rev-parse --git-dir": ".git\n",
    });
    expect(await resolveGitDir(runner, "/repo")).toBe("/repo/.git");
    const result = await readRepo(runner, "/repo");
    expect(result.repo?.gitDir).toBe("/repo/.git");
  });

  it("falls back when rev-parse echoes the unsupported absolute option on exit 0", async () => {
    const runner = runnerFor({
      "rev-parse --absolute-git-dir": "--absolute-git-dir\n",
      "rev-parse --git-dir": ".git\n",
    });
    expect(await resolveGitDir(runner, "/repo")).toBe("/repo/.git");
  });

  it("falls back when --absolute-git-dir returns a relative path", async () => {
    const runner = runnerFor({
      "rev-parse --absolute-git-dir": ".git\n",
      "rev-parse --git-dir": ".git\n",
    });
    expect(await resolveGitDir(runner, "/repo")).toBe("/repo/.git");
  });

  it("does not guess .git when absolute Git-dir resolution fails for another reason", async () => {
    const runner = runnerFor({
      "rev-parse --absolute-git-dir": {
        code: 128,
        stderr: "fatal: detected dubious ownership in repository at '/repo'\n",
      },
    });
    expect(await resolveGitDir(runner, "/repo")).toBeNull();
    expect(
      runner.calls.some((call) => call.args[0] === "rev-parse" && call.args[1] === "--git-dir"),
    ).toBe(false);
    const result = await readRepo(runner, "/repo");
    expect(result.available).toBe(true);
    expect(result.gitDir).toBeNull();
    expect(result.repo?.gitDir).toBe("/repo");
    expect(
      await probeOperation(metadataFor({ "/repo/.git": "directory" }), result.gitDir ?? null),
    ).toBe("unknown");
  });

  it("does not fall back to --git-dir after a timeout", async () => {
    const runner = runnerFor({
      "rev-parse --absolute-git-dir": {
        timedOut: true,
      },
    });
    expect(await resolveGitDir(runner, "/repo")).toBeNull();
    expect(
      runner.calls.some((call) => call.args[0] === "rev-parse" && call.args[1] === "--git-dir"),
    ).toBe(false);
  });

  it("handles an empty repository (no commits)", async () => {
    const runner = createFakeGitRunner([
      { args: ["rev-parse", "--show-toplevel"], stdout: TOP },
      { args: ["rev-parse", "--is-inside-work-tree"], stdout: "true\n" },
      { args: ["rev-parse", "--absolute-git-dir"], stdout: "/repo/.git\n" },
      { args: ["symbolic-ref", "--short", "HEAD"], stdout: "main\n" },
      { args: ["rev-parse", "--short", "HEAD"], code: 128, stderr: "fatal: ambiguous argument" },
      { args: ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"], code: 128 },
      { args: ["remote"], stdout: "" },
      { args: ["config", "--get", "user.name"], code: 1 },
      { args: ["config", "--get", "user.email"], code: 1 },
    ]);
    const result = await readRepo(runner, "/repo");
    expect(result.available).toBe(true);
    expect(result.repo?.empty).toBe(true);
    expect(result.repo?.head).toBeNull();
    expect(result.repo?.detached).toBe(false);
    expect(result.repo?.upstream).toBeNull();
    expect(result.repo?.ahead).toBe(0);
    expect(result.repo?.identity).toBeNull();
  });

  it("handles a detached head", async () => {
    const runner = createFakeGitRunner([
      { args: ["rev-parse", "--show-toplevel"], stdout: TOP },
      { args: ["rev-parse", "--is-inside-work-tree"], stdout: "true\n" },
      { args: ["rev-parse", "--absolute-git-dir"], stdout: "/repo/.git\n" },
      {
        args: ["symbolic-ref", "--short", "HEAD"],
        code: 1,
        stderr: "fatal: ref HEAD is not a symbolic ref",
      },
      { args: ["rev-parse", "--short", "HEAD"], stdout: "deadbee\n" },
      { args: ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"], code: 128 },
      { args: ["remote"], stdout: "" },
      { args: ["config", "--get", "user.name"], code: 1 },
    ]);
    const result = await readRepo(runner, "/repo");
    expect(result.repo?.branch).toBeNull();
    expect(result.repo?.detached).toBe(true);
    expect(result.repo?.head).toBe("deadbee");
  });

  it("reports a timeout as timeout with a detail", async () => {
    const runner = createFakeGitRunner([
      { args: ["rev-parse", "--show-toplevel"], timedOut: true, code: 1 },
    ]);
    const result = await readRepo(runner, "/repo");
    expect(result.reason).toBe("timeout");
    expect(result.detail).toMatch(/timed out/);
  });
});

describe("identity config level", () => {
  it("reports repo-local when the local config supplies it", async () => {
    const runner = createFakeGitRunner([
      { args: ["config", "--get", "user.name"], stdout: "Local\n" },
      { args: ["config", "--get", "user.email"], stdout: "local@example.com\n" },
      { args: ["config", "--local", "--get", "user.name"], stdout: "Local\n" },
    ]);
    const identity = await readIdentity(runner, "/repo");
    expect(identity?.source).toBe("repo");
  });

  it("reports global when only the global config supplies it", async () => {
    const runner = createFakeGitRunner([
      { args: ["config", "--get", "user.name"], stdout: "Ada\n" },
      { args: ["config", "--get", "user.email"], stdout: "ada@example.com\n" },
      { args: ["config", "--local", "--get", "user.name"], code: 1 },
      { args: ["config", "--global", "--get", "user.name"], stdout: "Ada\n" },
    ]);
    expect((await readIdentity(runner, "/repo"))?.source).toBe("global");
  });

  it("falls back to unknown when no scope claims the value", async () => {
    const runner = createFakeGitRunner([
      { args: ["config", "--get", "user.name"], stdout: "Ada\n" },
      { args: ["config", "--get", "user.email"], stdout: "ada@example.com\n" },
      { args: ["config", "--local", "--get", "user.name"], code: 1 },
      { args: ["config", "--global", "--get", "user.name"], code: 1 },
      { args: ["config", "--system", "--get", "user.name"], code: 1 },
    ]);
    expect((await readIdentity(runner, "/repo"))?.source).toBe("unknown");
  });

  it("returns null when the identity is incomplete", async () => {
    const runner = createFakeGitRunner([
      { args: ["config", "--get", "user.name"], stdout: "Ada\n" },
      { args: ["config", "--get", "user.email"], code: 1 },
    ]);
    expect(await readIdentity(runner, "/repo")).toBeNull();
  });
});

describe("initRepository", () => {
  it("reports success", async () => {
    const runner = createFakeGitRunner([{ args: ["init"], stdout: "Initialized\n" }]);
    expect(await initRepository(runner, "/repo")).toEqual({ ok: true });
  });

  it("reports a missing git binary", async () => {
    const runner = createFakeGitRunner([{ args: ["init"], missing: true }]);
    const result = await initRepository(runner, "/repo");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/not installed/);
  });

  it("surfaces git's own failure message", async () => {
    const runner = createFakeGitRunner([
      { args: ["init"], code: 128, stderr: "fatal: cannot create /repo: permission denied" },
    ]);
    const result = await initRepository(runner, "/repo");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/permission denied/);
  });
});

describe("readRepo against a real repository", () => {
  let fixture: GitFixture;

  beforeAll(async () => {
    fixture = await gitFixture();
  });

  afterAll(async () => {
    await fixture?.cleanup();
  });

  it("reads the real work tree, branch, head and identity", async () => {
    if (fixture.skipReason) return;
    const runner = createNodeGitRunner();
    const result = await readRepo(runner, fixture.root, { pathKind });
    expect(result.available).toBe(true);
    expect(result.repo?.branch).toBe("main");
    expect(result.repo?.detached).toBe(false);
    expect(result.repo?.empty).toBe(false);
    expect(result.repo?.head).toMatch(/^[0-9a-f]{7,}$/);
    expect(result.repo?.identity?.name).toBe("Fixture Author");
    expect(result.repo?.identity?.source).toBe("repo");
    expect(result.repo?.upstream).toBeNull();
    expect(result.repo?.ahead).toBe(0);
    expect(result.repo?.behind).toBe(0);
    expect(await isRepository(runner, fixture.root)).toBe(true);
  });

  it("reads a subdirectory as the same repository", async () => {
    if (fixture.skipReason) return;
    await fixture.write("nested/deep/file.txt", "x\n");
    const runner = createNodeGitRunner();
    const result = await readRepo(runner, join(fixture.root, "nested", "deep"), {
      pathKind,
    });
    expect(result.available).toBe(true);
    // `rev-parse --show-toplevel` reports the work-tree root, not the cwd. Compare
    // real paths: macOS resolves `/var` to `/private/var` and Windows can return
    // the long form of an 8.3 temp path.
    const repoRoot = result.repo?.root ?? "";
    expect(repoRoot).not.toBe("");
    expect(await realpath(repoRoot)).toBe(await realpath(fixture.root));
  });

  it("reports a plain folder as not_a_repo", async () => {
    if (fixture.skipReason) return;
    const plain = await mkdtemp(join(tmpdir(), "pi-desktop-plain-"));
    try {
      const runner = createNodeGitRunner();
      const result = await readRepo(runner, plain);
      expect(result.available).toBe(false);
      expect(result.reason).toBe("not_a_repo");
    } finally {
      await rm(plain, { recursive: true, force: true });
    }
  });

  it("initialises a repository on request", async () => {
    if (fixture.skipReason) return;
    const target = await mkdtemp(join(tmpdir(), "pi-desktop-init-"));
    try {
      const runner = createNodeGitRunner();
      expect(await isRepository(runner, target)).toBe(false);
      expect(await initRepository(runner, target)).toEqual({ ok: true });
      expect(await isRepository(runner, target)).toBe(true);
      const result = await readRepo(runner, target);
      expect(result.repo?.empty).toBe(true);
    } finally {
      await rm(target, { recursive: true, force: true });
    }
  });

  it("reports a merge in progress", async () => {
    if (fixture.skipReason) return;
    const isolated = await gitFixture();
    if (isolated.skipReason) return;
    try {
      await isolated.write("README.md", "base\n");
      await isolated.git(["add", "README.md"]);
      await isolated.git(["commit", "-m", "base"]);
      await isolated.git(["checkout", "-b", "side"]);
      await isolated.write("README.md", "side\n");
      await isolated.git(["commit", "-am", "side"]);
      await isolated.git(["checkout", "main"]);
      await isolated.write("README.md", "main\n");
      await isolated.git(["commit", "-am", "main"]);
      // The merge conflicts, which leaves MERGE_HEAD behind.
      await isolated.tryGit(["merge", "side"]);
      expect(await isolated.exists(".git/MERGE_HEAD")).toBe(true);

      const runner = createNodeGitRunner();
      const result = await readRepo(runner, isolated.root, { pathKind });
      expect(result.available).toBe(true);
      expect(await probeOperation(metadataKind, result.gitDir ?? null)).toBe("merge");
    } finally {
      await isolated.cleanup();
    }
  });

  it("scopes markers to a linked worktree and never mutates them on read", async () => {
    if (fixture.skipReason) return;
    const runner = createNodeGitRunner();
    const linked = join(fixture.root, "..", "linked-worktree");
    const mainMarker = join(fixture.root, ".git", "MERGE_HEAD");
    try {
      await fixture.git(["worktree", "add", "-b", "linked-side", linked]);
      const linkedGitDir = await resolveGitDir(runner, linked);
      expect(linkedGitDir).not.toBeNull();
      expect(linkedGitDir).not.toBe(join(fixture.root, ".git"));
      expect(linkedGitDir).toContain("worktrees");

      // A marker in the main worktree's Git directory must not affect the
      // linked worktree, and a nested cwd must resolve to the same worktree.
      await writeFile(mainMarker, `${"a".repeat(40)}\n`, "utf8");
      const mainDuringMarker = await readRepo(runner, fixture.root);
      expect(mainDuringMarker.available).toBe(true);
      expect(await probeOperation(metadataKind, mainDuringMarker.gitDir ?? null)).toBe("merge");

      const linkedClean = await readRepo(runner, linked);
      expect(linkedClean.available).toBe(true);
      expect(await probeOperation(metadataKind, linkedClean.gitDir ?? null)).toBeNull();
      expect(linkedClean.gitDir).toBe(linkedGitDir);

      const nested = join(linked, "nested", "deep");
      await mkdir(nested, { recursive: true });
      const nestedRead = await readRepo(runner, nested);
      expect(nestedRead.available).toBe(true);
      expect(await probeOperation(metadataKind, nestedRead.gitDir ?? null)).toBeNull();
      expect(nestedRead.gitDir).toBe(linkedGitDir);

      // Now move the marker into the linked worktree's own Git directory. The
      // main worktree is unaffected; reads never edit or remove the marker.
      await rm(mainMarker);
      const linkedMarker = join(linkedGitDir as string, "MERGE_HEAD");
      await writeFile(linkedMarker, `${"b".repeat(40)}\n`, "utf8");

      const mainClean = await readRepo(runner, fixture.root);
      expect(mainClean.available).toBe(true);
      expect(await probeOperation(metadataKind, mainClean.gitDir ?? null)).toBeNull();

      const linkedBusy = await readRepo(runner, nested);
      expect(linkedBusy.available).toBe(true);
      expect(await probeOperation(metadataKind, linkedBusy.gitDir ?? null)).toBe("merge");
      expect(await stat(linkedMarker)).toBeTruthy();
      expect(await readFile(linkedMarker, "utf8")).toBe(`${"b".repeat(40)}\n`);
    } finally {
      await fixture.git(["worktree", "remove", "--force", linked]).catch(() => undefined);
    }
  });
});
