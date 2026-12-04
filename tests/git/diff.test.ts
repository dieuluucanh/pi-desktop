import { describe, expect, it } from "vitest";
import {
  applyHunkPatch,
  buildHunkPatch,
  diffTotals,
  DiffParseError,
  hasDiffContent,
  MAX_COMMIT_PATCH_LINES,
  parseDiffText,
  readCommitContext,
  readDiff,
  splitUnmergedPresentations,
} from "../../src/git/diff";
import { createFakeGitRunner, createNodeGitRunner } from "../../src/git/runner";
import {
  MAX_COMMIT_CONTEXT_BYTES,
  MAX_COMMIT_CONTEXT_FILES,
  MAX_DIFF_BYTES,
  MAX_DIFF_FILES,
  MAX_RECENT_COMMIT_SUBJECTS,
} from "../../src/shared/git";
import { gitFixture, type GitFixture } from "./fixture";

/**
 * Structured diffs and single-hunk patches (git-checkpoint plan step 5).
 *
 * The parser is pinned against hand-written git patches (every extended header
 * shape), and hunk staging is pinned against a real repository: a rebuilt patch
 * is only correct if `git apply --cached` accepts it and the index ends up with
 * exactly one hunk applied.
 */

const MODIFIED = `diff --git a/src/app.ts b/src/app.ts
index 1111111..2222222 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,4 +1,5 @@
 const a = 1;
-const b = 2;
+const b = 3;
+const c = 4;
 const d = 5;
 const e = 6;
`;

const ADDED = `diff --git a/src/new.ts b/src/new.ts
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/new.ts
@@ -0,0 +1,2 @@
+export const x = 1;
+export const y = 2;
`;

const DELETED = `diff --git a/src/gone.ts b/src/gone.ts
deleted file mode 100644
index 4444444..0000000
--- a/src/gone.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-export const z = 1;
-export const w = 2;
`;

const RENAMED = `diff --git a/src/old name.ts b/src/new name.ts
similarity index 100%
rename from src/old name.ts
rename to src/new name.ts
`;

const BINARY = `diff --git a/docs/report.docx b/docs/report.docx
index 5555555..6666666 100644
Binary files a/docs/report.docx and b/docs/report.docx differ
`;

const TWO_HUNKS = `diff --git a/src/spread.ts b/src/spread.ts
index 7777777..8888888 100644
--- a/src/spread.ts
+++ b/src/spread.ts
@@ -1,3 +1,3 @@
 line one
-line two
+line TWO
 line three
@@ -20,3 +20,3 @@
 line twenty
-line twenty-one
+line TWENTY-ONE
 line twenty-two
`;

describe("parseDiffText", () => {
  it("parses a modified file with numbered lines and counts", () => {
    const diff = parseDiffText(MODIFIED, "working");
    expect(diff.scope).toBe("working");
    expect(diff.tooLarge).toBe(false);
    expect(diff.files).toHaveLength(1);

    const file = diff.files[0];
    expect(file?.path).toBe("src/app.ts");
    expect(file?.status).toBe("modified");
    expect(file?.binary).toBe(false);
    expect(file?.added).toBe(2);
    expect(file?.removed).toBe(1);
    expect(file?.hunks).toHaveLength(1);

    const lines = file?.hunks[0]?.lines ?? [];
    expect(lines[0]).toEqual({ kind: "context", oldLine: 1, newLine: 1, text: "const a = 1;" });
    expect(lines[1]).toEqual({ kind: "remove", oldLine: 2, newLine: null, text: "const b = 2;" });
    expect(lines[2]).toEqual({ kind: "add", oldLine: null, newLine: 2, text: "const b = 3;" });
    expect(lines[3]).toEqual({ kind: "add", oldLine: null, newLine: 3, text: "const c = 4;" });
    expect(lines[4]).toEqual({ kind: "context", oldLine: 3, newLine: 4, text: "const d = 5;" });
  });

  it("keeps the exact patch header names for a rebuild", () => {
    const file = parseDiffText(MODIFIED, "working").files[0];
    expect(file?.patchOldPath).toBe("a/src/app.ts");
    expect(file?.patchNewPath).toBe("b/src/app.ts");
  });

  it("parses an added file against /dev/null", () => {
    const file = parseDiffText(ADDED, "staged").files[0];
    expect(file?.path).toBe("src/new.ts");
    expect(file?.status).toBe("added");
    expect(file?.added).toBe(2);
    expect(file?.removed).toBe(0);
    expect(file?.patchOldPath).toBe("/dev/null");
    expect(file?.patchNewPath).toBe("b/src/new.ts");
  });

  it("parses a deleted file and names it from the old side", () => {
    const file = parseDiffText(DELETED, "staged").files[0];
    expect(file?.path).toBe("src/gone.ts");
    expect(file?.status).toBe("deleted");
    expect(file?.added).toBe(0);
    expect(file?.removed).toBe(2);
    expect(file?.patchNewPath).toBe("/dev/null");
  });

  it("parses a pure rename with no hunks", () => {
    const file = parseDiffText(RENAMED, "staged").files[0];
    expect(file?.path).toBe("src/new name.ts");
    expect(file?.origPath).toBe("src/old name.ts");
    expect(file?.status).toBe("renamed");
    expect(file?.hunks).toEqual([]);
    expect(hasDiffContent(parseDiffText(RENAMED, "staged"))).toBe(false);
  });

  it("marks a binary file and gives it no hunks", () => {
    const diff = parseDiffText(BINARY, "working");
    const file = diff.files[0];
    expect(file?.binary).toBe(true);
    expect(file?.hunks).toEqual([]);
    expect(file?.added).toBe(0);
    expect(file?.removed).toBe(0);
    expect(hasDiffContent(diff)).toBe(true);
  });

  it("parses several hunks in one file", () => {
    const file = parseDiffText(TWO_HUNKS, "working").files[0];
    expect(file?.hunks).toHaveLength(2);
    expect(file?.hunks[0]?.oldStart).toBe(1);
    expect(file?.hunks[1]?.oldStart).toBe(20);
    expect(file?.added).toBe(2);
    expect(file?.removed).toBe(2);
    expect(file?.hunks[0]?.header).toBe("-1,3 +1,3");
  });

  it("parses a multi-file diff", () => {
    const diff = parseDiffText([MODIFIED, ADDED, DELETED].join(""), "working");
    expect(diff.files.map((file) => file.path)).toEqual([
      "src/app.ts",
      "src/new.ts",
      "src/gone.ts",
    ]);
    expect(diffTotals(diff)).toEqual({ added: 4, removed: 3 });
  });

  it("returns an empty diff for empty text", () => {
    expect(parseDiffText("", "working")).toEqual({
      scope: "working",
      files: [],
      tooLarge: false,
      truncated: false,
    });
    expect(parseDiffText("   \n\n", "staged").files).toEqual([]);
  });

  it("reports too_large without parsing", () => {
    const diff = parseDiffText("x".repeat(MAX_DIFF_BYTES + 1), "working");
    expect(diff.tooLarge).toBe(true);
    expect(diff.files).toEqual([]);
    expect(hasDiffContent(diff)).toBe(false);
  });

  it("truncates past the file cap", () => {
    const many = Array.from({ length: MAX_DIFF_FILES + 3 }, (_, index) =>
      ADDED.replaceAll("src/new.ts", `src/new-${index}.ts`),
    ).join("");
    const diff = parseDiffText(many, "working");
    expect(diff.files).toHaveLength(MAX_DIFF_FILES);
    expect(diff.truncated).toBe(true);
  });

  it("throws when non-empty text yields no file sections", () => {
    expect(() => parseDiffText("this is not a patch\n", "working")).toThrow(DiffParseError);
  });

  it("carries the requested scope through", () => {
    expect(parseDiffText(MODIFIED, "staged").scope).toBe("staged");
    expect(parseDiffText(MODIFIED, "commit").scope).toBe("commit");
  });
});

describe("buildHunkPatch", () => {
  it("rebuilds one hunk verbatim with the original header", () => {
    const file = parseDiffText(TWO_HUNKS, "working").files[0];
    const hunk = file?.hunks[0];
    expect(file && hunk).toBeTruthy();
    if (!file || !hunk) return;

    const patch = buildHunkPatch(file, hunk);
    expect(patch).toContain("diff --git a/src/spread.ts b/src/spread.ts");
    expect(patch).toContain("--- a/src/spread.ts");
    expect(patch).toContain("+++ b/src/spread.ts");
    expect(patch).toContain("@@ -1,3 +1,3 @@");
    expect(patch).toContain("-line two");
    expect(patch).toContain("+line TWO");
    // The second hunk must not be in the patch.
    expect(patch).not.toContain("line TWENTY-ONE");
    expect(patch).not.toContain("@@ -20,3 +20,3 @@");
  });

  it("uses /dev/null for the missing side of a created or deleted file", () => {
    const added = parseDiffText(ADDED, "staged").files[0];
    if (!added?.hunks[0]) throw new Error("fixture is broken");
    const addPatch = buildHunkPatch(added, added.hunks[0]);
    expect(addPatch).toContain("--- /dev/null");
    expect(addPatch).toContain("+++ b/src/new.ts");

    const deleted = parseDiffText(DELETED, "staged").files[0];
    if (!deleted?.hunks[0]) throw new Error("fixture is broken");
    const deletePatch = buildHunkPatch(deleted, deleted.hunks[0]);
    expect(deletePatch).toContain("--- a/src/gone.ts");
    expect(deletePatch).toContain("+++ /dev/null");
  });

  it("re-emits a 'no newline at end of file' marker", () => {
    const noNewline = `diff --git a/a.txt b/a.txt
index 1111111..2222222 100644
--- a/a.txt
+++ b/a.txt
@@ -1 +1 @@
-old
\\ No newline at end of file
+new
\\ No newline at end of file
`;
    const file = parseDiffText(noNewline, "working").files[0];
    if (!file?.hunks[0]) throw new Error("fixture is broken");
    const patch = buildHunkPatch(file, file.hunks[0]);
    expect(patch).toContain("\\ No newline at end of file");
  });
});

describe("readDiff command shape", () => {
  it("asks for the working-tree diff by default", async () => {
    // The conflict probe runs first for a staged/working read: an empty index
    // answer is the ordinary case.
    const runner = createFakeGitRunner([
      { args: ["ls-files", "--unmerged", "-z"], stdout: "" },
      { args: ["diff", "--no-color"], stdout: MODIFIED },
    ]);
    const diff = await readDiff(runner, "/repo");
    expect(diff.scope).toBe("working");
    expect(diff.files[0]?.path).toBe("src/app.ts");
    expect(runner.calls[0]?.args).toEqual(["ls-files", "--unmerged", "-z"]);
    expect(runner.calls[1]?.args).toEqual(
      expect.arrayContaining(["--no-ext-diff", "-U3", "--src-prefix=a/", "--dst-prefix=b/"]),
    );
  });

  it("asks for the staged diff with --cached", async () => {
    const runner = createFakeGitRunner([
      { args: ["ls-files", "--unmerged", "-z"], stdout: "" },
      { args: ["diff", "--cached"], stdout: ADDED },
    ]);
    const diff = await readDiff(runner, "/repo", { staged: true });
    expect(diff.scope).toBe("staged");
    expect(runner.calls[0]?.args).toEqual(["ls-files", "--unmerged", "-z"]);
    expect(runner.calls[1]?.args).toContain("--cached");
  });

  it("reads a commit with show and no message in the patch", async () => {
    const runner = createFakeGitRunner([{ args: ["show", "--format="], stdout: MODIFIED }]);
    const diff = await readDiff(runner, "/repo", { commit: "a".repeat(40) });
    expect(diff.scope).toBe("commit");
    expect(runner.calls[0]?.args).toContain("--format=");
    // An explicit first-parent patch, so a merge commit is history rather than
    // a combined diff that the conflict splitter would have to interpret.
    expect(runner.calls[0]?.args).toContain("--diff-merges=first-parent");
    expect(runner.calls[0]?.args).toContain("a".repeat(40));
  });

  it("scopes a path after the -- separator", async () => {
    const runner = createFakeGitRunner([
      { args: ["ls-files", "--unmerged", "-z"], stdout: "" },
      { args: ["diff", "--no-color"], stdout: MODIFIED },
    ]);
    await readDiff(runner, "/repo", { path: "src/app.ts" });
    // The targeted probe is literal, so a glob-like name cannot match another path.
    expect(runner.calls[0]?.args).toEqual([
      "ls-files",
      "--unmerged",
      "-z",
      "--",
      ":(literal)src/app.ts",
    ]);
    // The patch read uses the same literal pathspec: a glob-like name must not
    // pull in a similarly named path (which could be the conflicted one).
    const args = runner.calls[1]?.args ?? [];
    expect(args[args.length - 2]).toBe("--");
    expect(args[args.length - 1]).toBe(":(literal)src/app.ts");
  });

  it("refuses an untracked request instead of running git diff", async () => {
    const runner = createFakeGitRunner([]);
    await expect(readDiff(runner, "/repo", { path: "new.ts", untracked: true })).rejects.toThrow(
      /read from the work tree/,
    );
    expect(runner.calls).toEqual([]);
  });

  it("returns an empty diff when git is missing", async () => {
    const runner = createFakeGitRunner([{ args: ["diff"], missing: true }]);
    const diff = await readDiff(runner, "/repo");
    expect(diff.files).toEqual([]);
    expect(diff.tooLarge).toBe(false);
  });

  it("throws a classified parse error when git fails", async () => {
    const runner = createFakeGitRunner([
      { args: ["ls-files", "--unmerged", "-z"], stdout: "" },
      { args: ["diff"], code: 128, stderr: "fatal: not a git repository" },
    ]);
    await expect(readDiff(runner, "/repo")).rejects.toThrow(/git diff failed/);
  });
});

describe("splitUnmergedPresentations", () => {
  it("keeps ordinary patches untouched", () => {
    const split = splitUnmergedPresentations(MODIFIED);
    expect(split.ordinary).toBe(MODIFIED);
    expect(split.names).toEqual([]);
    expect(split.combined).toBe(false);
    expect(split.notice).toBe(false);
  });

  it("removes a combined section and the ordinary patch after it", () => {
    const combined = `diff --cc src/my file.ts
index 1111111,2222222..0000000
--- a/src/my file.ts
+++ b/src/my file.ts
@@@ -1,1 -1,1 +1,5 @@@
++<<<<<<< HEAD
 +main
++=======
+ side
++>>>>>>> side
`;
    const split = splitUnmergedPresentations(`${combined}${MODIFIED}`);
    expect(split.combined).toBe(true);
    expect(split.names).toEqual(["src/my file.ts"]);
    expect(split.ordinary).toBe(MODIFIED);
  });

  it("removes notice lines, including one between two patches", () => {
    const text = `* Unmerged path a.ts\n${MODIFIED}* Unmerged path b.ts\n`;
    const split = splitUnmergedPresentations(text);
    expect(split.notice).toBe(true);
    expect(split.names).toEqual(["a.ts", "b.ts"]);
    expect(split.ordinary).toBe(MODIFIED);
  });

  it("keeps a notice that follows a combined section", () => {
    // A race can emit both shapes; the prose marker names a path the combined
    // header does not, so it must not be swallowed while skipping the section.
    const text = `diff --cc a.ts
index 1111111,2222222..0000000
--- a/a.ts
+++ b/a.ts
@@@ -1,1 -1,1 +1,2 @@@
 +body
* Unmerged path b.ts
`;
    const split = splitUnmergedPresentations(text);
    expect(split.combined).toBe(true);
    expect(split.notice).toBe(true);
    expect(split.names).toEqual(["a.ts", "b.ts"]);
    expect(split.ordinary).toBe("");
  });

  it("does not mistake patch content for a presentation", () => {
    // A context/removal line is prefixed by ' ', '-' or '+', so only a header at
    // column 0 is a section.
    const text = `diff --git a/x b/x
--- a/x
+++ b/x
@@ -1,1 +1,1 @@
-* Unmerged path fake.ts
+diff --cc fake.ts
`;
    const split = splitUnmergedPresentations(text);
    expect(split.ordinary).toBe(text);
    expect(split.combined).toBe(false);
    expect(split.notice).toBe(false);
  });
});

describe("hunk staging against a real repository", () => {
  /**
   * Each case gets its own repository: these tests commit, reset and clean, and
   * a shared fixture makes a second seed fail with "nothing to commit".
   */
  async function withFixture(run: (fixture: GitFixture) => Promise<void>): Promise<void> {
    const fixture = await gitFixture();
    if (fixture.skipReason) return;
    try {
      await run(fixture);
    } finally {
      await fixture.cleanup();
    }
  }

  /** A committed file with two well-separated spots to edit. */
  async function seedSpread(fixture: GitFixture): Promise<string> {
    const lines = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join("\n");
    await fixture.write("spread.txt", `${lines}\n`);
    await fixture.git(["add", "spread.txt"]);
    await fixture.git(["commit", "-m", "test: seed spread"]);
    return "spread.txt";
  }

  it("stages exactly one hunk of a two-hunk edit", async () => {
    await withFixture(async (fixture) => {
      const path = await seedSpread(fixture);
      const original = await fixture.read(path);
      const edited = original
        .replace("line 2\n", "line TWO\n")
        .replace("line 28\n", "line TWENTY-EIGHT\n");
      await fixture.write(path, edited);

      const runner = createNodeGitRunner();
      const diff = await readDiff(runner, fixture.root, { path });
      expect(diff.files).toHaveLength(1);
      expect(diff.files[0]?.hunks).toHaveLength(2);

      const file = diff.files[0];
      const hunk = file?.hunks[0];
      if (!file || !hunk) throw new Error("expected one file with two hunks");

      const result = await applyHunkPatch(runner, fixture.root, buildHunkPatch(file, hunk));
      expect(result.ok, result.stderr).toBe(true);

      // The index now holds the first edit only.
      const staged = await fixture.git(["diff", "--cached", "--", path]);
      expect(staged).toContain("+line TWO");
      expect(staged).not.toContain("+line TWENTY-EIGHT");

      // The work tree still holds both edits.
      const working = await fixture.git(["diff", "--", path]);
      expect(working).toContain("+line TWENTY-EIGHT");
      expect(working).not.toContain("+line TWO");
    });
  });

  it("unstages a hunk in reverse without touching the work tree", async () => {
    await withFixture(async (fixture) => {
      const path = await seedSpread(fixture);
      const original = await fixture.read(path);
      const edited = original.replace("line 2\n", "line TWO\n");
      await fixture.write(path, edited);
      // Stage the whole edit, then unstage its single hunk.
      await fixture.git(["add", path]);

      const runner = createNodeGitRunner();
      const stagedDiff = await readDiff(runner, fixture.root, { path, staged: true });
      const file = stagedDiff.files[0];
      const hunk = file?.hunks[0];
      if (!file || !hunk) throw new Error("expected a staged hunk");

      const result = await applyHunkPatch(runner, fixture.root, buildHunkPatch(file, hunk), {
        reverse: true,
      });
      expect(result.ok, result.stderr).toBe(true);

      // Nothing is staged any more, and the work-tree edit is untouched.
      expect(await fixture.git(["diff", "--cached", "--", path])).toBe("");
      expect(await fixture.git(["diff", "--", path])).toContain("+line TWO");
    });
  });

  it("reads a commit diff and includes the whole change", async () => {
    await withFixture(async (fixture) => {
      const path = await seedSpread(fixture);
      await fixture.write(path, `${await fixture.read(path)}line 31\n`);
      await fixture.git(["commit", "-am", "test: append a line"]);

      const sha = (await fixture.git(["rev-parse", "HEAD"])).trim();
      const diff = await readDiff(createNodeGitRunner(), fixture.root, { commit: sha });
      expect(diff.scope).toBe("commit");
      expect(diff.files.map((entry) => entry.path)).toContain(path);
      const file = diff.files.find((entry) => entry.path === path);
      expect(file?.added).toBeGreaterThanOrEqual(1);
    });
  });

  it("reports a binary file without hunks", async () => {
    await withFixture(async (fixture) => {
      const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01, 0x02, 0x03]);
      await fixture.writeBytes("book.xlsx", bytes);
      await fixture.git(["add", "book.xlsx"]);
      await fixture.git(["commit", "-m", "test: binary"]);
      await fixture.writeBytes("book.xlsx", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff, 0xfe]));

      const diff = await readDiff(createNodeGitRunner(), fixture.root, { path: "book.xlsx" });
      const file = diff.files[0];
      expect(file?.binary).toBe(true);
      expect(file?.hunks).toEqual([]);
    });
  });
});

/** One plausible `git diff --stat` block for tests that do not parse it. */
const STAGED_STAT = " src/app.ts | 3 ++-\n 1 file changed, 2 insertions(+), 1 deletion(-)\n";

/** One complete file section, padded to a predictable size. */
function fileSection(name: string, lines: number): string {
  const body = Array.from({ length: lines }, (_, index) => `+line ${index} of ${name}`).join("\n");
  return `diff --git a/${name} b/${name}
new file mode 100644
--- /dev/null
+++ b/${name}
@@ -0,0 +1,${lines} @@
${body}
`;
}

describe("readCommitContext", () => {
  it("pins the argv and reads the stat, numstat, log and patch", async () => {
    const runner = createFakeGitRunner([
      { args: ["diff", "--cached", "--stat"], stdout: STAGED_STAT },
      { args: ["diff", "--cached", "--numstat", "-z"], stdout: "2\t1\tsrc/app.ts\u0000" },
      { args: ["diff", "--cached", "-U3"], stdout: MODIFIED },
      { args: ["log", "-n", "8", "--format=%s"], stdout: "feat: one\nfix: two\n\n" },
    ]);

    const context = await readCommitContext(runner, "/repo");

    expect(runner.calls.map((call) => call.args)).toEqual([
      ["diff", "--cached", "--stat"],
      ["diff", "--cached", "--numstat", "-z"],
      ["log", "-n", String(MAX_RECENT_COMMIT_SUBJECTS), "--format=%s"],
      ["diff", "--cached", "-U3", "--no-color", "--no-ext-diff", "--no-textconv"],
    ]);
    expect(context.stat).toBe(STAGED_STAT);
    expect(context.patch).toContain("@@ -1,4 +1,5 @@");
    expect(context.truncated).toBe(false);
    expect(context.files).toBe(1);
    expect(context.insertions).toBe(2);
    expect(context.deletions).toBe(1);
    expect(context.recentSubjects).toEqual(["feat: one", "fix: two"]);
  });

  it("returns a zeroed context for an empty index but still reads the log", async () => {
    const runner = createFakeGitRunner([
      { args: ["diff", "--cached", "--stat"], stdout: "" },
      { args: ["diff", "--cached", "--numstat", "-z"], stdout: "" },
      { args: ["log", "-n", "8", "--format=%s"], stdout: "chore: seed\n" },
    ]);

    const context = await readCommitContext(runner, "/repo");

    expect(context).toEqual({
      stat: "",
      patch: "",
      truncated: false,
      files: 0,
      insertions: 0,
      deletions: 0,
      recentSubjects: ["chore: seed"],
    });
    // No patch read for an empty index.
    expect(runner.calls).toHaveLength(3);
  });

  it("truncates at the last complete diff --git boundary before the cap", async () => {
    const first = fileSection("first.ts", 20);
    const second = fileSection("second.ts", 20);
    const third = fileSection("third.ts", 20);
    const patch = first + second + third;
    // The cap lands inside the third section, after its header.
    const cap = first.length + second.length + 20;
    const runner = createFakeGitRunner([
      { args: ["diff", "--cached", "--stat"], stdout: STAGED_STAT },
      {
        args: ["diff", "--cached", "--numstat", "-z"],
        stdout: "20\t0\tfirst.ts\u0000" + "20\t0\tsecond.ts\u0000" + "20\t0\tthird.ts\u0000",
      },
      { args: ["diff", "--cached", "-U3"], stdout: patch },
      { args: ["log", "-n", "8", "--format=%s"], stdout: "" },
    ]);

    const context = await readCommitContext(runner, "/repo", { maxBytes: cap });

    expect(context.truncated).toBe(true);
    expect(context.patch).toBe(first + second.replace(/\n+$/, ""));
    expect(context.patch).not.toContain("third.ts");
    expect(context.patch.length).toBeLessThanOrEqual(cap);
  });

  it("cuts a single section larger than the cap at a line boundary", async () => {
    const section = fileSection("huge.ts", 80);
    const cap = 200;
    const runner = createFakeGitRunner([
      { args: ["diff", "--cached", "--stat"], stdout: STAGED_STAT },
      { args: ["diff", "--cached", "--numstat", "-z"], stdout: "80\t0\thuge.ts\u0000" },
      { args: ["diff", "--cached", "-U3"], stdout: section },
      { args: ["log", "-n", "8", "--format=%s"], stdout: "" },
    ]);

    const context = await readCommitContext(runner, "/repo", { maxBytes: cap });

    expect(context.truncated).toBe(true);
    expect(context.patch.length).toBeLessThanOrEqual(cap);
    expect(context.patch.startsWith("diff --git a/huge.ts")).toBe(true);
    expect(section.startsWith(context.patch)).toBe(true);
    // The cut respects a line boundary.
    expect(context.patch.endsWith("\n")).toBe(false);
  });

  it("drops a leading partial block left by the runner's tail trim", async () => {
    const complete = fileSection("complete.ts", 5);
    const leading = "@@ -1 +1 @@\n-partial\n+block\n";
    const runner = createFakeGitRunner([
      { args: ["diff", "--cached", "--stat"], stdout: STAGED_STAT },
      { args: ["diff", "--cached", "--numstat", "-z"], stdout: "5\t0\tcomplete.ts\u0000" },
      { args: ["diff", "--cached", "-U3"], stdout: leading + complete },
      { args: ["log", "-n", "8", "--format=%s"], stdout: "" },
    ]);

    const context = await readCommitContext(runner, "/repo");

    expect(context.patch).toBe(complete);
    expect(context.truncated).toBe(true);
  });

  it("skips the patch above the line-count early-out but keeps the stat", async () => {
    const runner = createFakeGitRunner([
      { args: ["diff", "--cached", "--stat"], stdout: STAGED_STAT },
      {
        args: ["diff", "--cached", "--numstat", "-z"],
        stdout: `${MAX_COMMIT_PATCH_LINES - 1}\t1\tbig.ts\u0000`,
      },
      { args: ["log", "-n", "8", "--format=%s"], stdout: "" },
    ]);

    const context = await readCommitContext(runner, "/repo");

    expect(context.stat).toBe(STAGED_STAT);
    expect(context.patch).toBe("");
    expect(context.truncated).toBe(true);
    expect(context.insertions).toBe(MAX_COMMIT_PATCH_LINES - 1);
    expect(context.deletions).toBe(1);
    // stat, numstat, log — no unified patch.
    expect(runner.calls).toHaveLength(3);
  });

  it("counts binary rows as zero and caps the file count", async () => {
    const rows = Array.from(
      { length: MAX_COMMIT_CONTEXT_FILES + 5 },
      (_, index) => `1\t0\tf-${index}.ts\u0000`,
    ).join("");
    const runner = createFakeGitRunner([
      { args: ["diff", "--cached", "--stat"], stdout: STAGED_STAT },
      { args: ["diff", "--cached", "--numstat", "-z"], stdout: rows },
      { args: ["diff", "--cached", "-U3"], stdout: MODIFIED },
      { args: ["log", "-n", "8", "--format=%s"], stdout: "" },
    ]);

    const context = await readCommitContext(runner, "/repo");

    expect(context.files).toBe(MAX_COMMIT_CONTEXT_FILES);
    expect(context.insertions).toBe(MAX_COMMIT_CONTEXT_FILES + 5);
    expect(context.deletions).toBe(0);
  });

  it("parses binary and rename -z rows without counting lines", async () => {
    const runner = createFakeGitRunner([
      { args: ["diff", "--cached", "--stat"], stdout: STAGED_STAT },
      {
        args: ["diff", "--cached", "--numstat", "-z"],
        stdout: "-\t-\tbook.xlsx\u0000" + "0\t0\t\u0000old.txt\u0000new.txt\u0000",
      },
      { args: ["diff", "--cached", "-U3"], stdout: BINARY },
      { args: ["log", "-n", "8", "--format=%s"], stdout: "" },
    ]);

    const context = await readCommitContext(runner, "/repo");

    expect(context.files).toBe(2);
    expect(context.insertions).toBe(0);
    expect(context.deletions).toBe(0);
    expect(context.patch).toContain("Binary files");
  });

  it("caps the recent subjects at the wire bound", async () => {
    const subjects = Array.from({ length: 12 }, (_, index) => `feat: subject ${index}`).join("\n");
    const runner = createFakeGitRunner([
      { args: ["diff", "--cached", "--stat"], stdout: "" },
      { args: ["diff", "--cached", "--numstat", "-z"], stdout: "" },
      { args: ["log", "-n", "8", "--format=%s"], stdout: `${subjects}\n` },
    ]);

    const context = await readCommitContext(runner, "/repo");

    expect(context.recentSubjects).toHaveLength(MAX_RECENT_COMMIT_SUBJECTS);
    expect(context.recentSubjects[0]).toBe("feat: subject 0");
    expect(context.recentSubjects.at(-1)).toBe(`feat: subject ${MAX_RECENT_COMMIT_SUBJECTS - 1}`);
  });

  it("honours the default byte budget for a large diff", async () => {
    const section = fileSection("huge.ts", 4_000);
    const runner = createFakeGitRunner([
      { args: ["diff", "--cached", "--stat"], stdout: STAGED_STAT },
      { args: ["diff", "--cached", "--numstat", "-z"], stdout: "4000\t0\thuge.ts\u0000" },
      { args: ["diff", "--cached", "-U3"], stdout: section },
      { args: ["log", "-n", "8", "--format=%s"], stdout: "" },
    ]);

    const context = await readCommitContext(runner, "/repo");

    expect(section.length).toBeGreaterThan(MAX_COMMIT_CONTEXT_BYTES);
    expect(context.truncated).toBe(true);
    expect(context.patch.length).toBeLessThanOrEqual(MAX_COMMIT_CONTEXT_BYTES);
  });
});

/** The exact flags the engine passes to `git diff`. */
const APP_DIFF_FLAGS = [
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "-U3",
  "--src-prefix=a/",
  "--dst-prefix=b/",
];

/**
 * A disposable repository in the middle of a conflicted merge, with two
 * independent ordinary edits:
 *
 *  - `README.md` is unmerged (all three stages);
 *  - `src/keep.ts` is modified in the work tree only;
 *  - `src/ordinary.ts` and `src/staged.ts` are staged;
 *  - `src/untracked.ts` exists but is not in the index.
 *
 * The raw expectations below were recorded from this fixture and are asserted
 * verbatim, because the whole point of the conflict reader is what Git actually
 * prints — not our idea of it.
 */
async function conflictedMergeFixture(): Promise<{
  fixture: GitFixture;
  runner: ReturnType<typeof createNodeGitRunner>;
  mainSha: string;
}> {
  const fixture = await gitFixture();
  if (fixture.skipReason) throw new Error(fixture.skipReason);
  const runner = createNodeGitRunner();
  try {
    await fixture.write("src/keep.ts", "keep = 1;\n");
    await fixture.write("src/ordinary.ts", "ordinary = 1;\n");
    await fixture.git(["add", "-A"]);
    await fixture.git(["commit", "-m", "seed files"]);

    await fixture.git(["checkout", "-b", "side"]);
    await fixture.write("README.md", "side\n");
    await fixture.git(["commit", "-am", "side"]);
    await fixture.git(["checkout", "main"]);
    await fixture.write("README.md", "main\n");
    await fixture.git(["commit", "-am", "main"]);
    const merge = await fixture.tryGit(["merge", "side"]);
    expect(merge.code).not.toBe(0);

    await fixture.write("src/keep.ts", "keep = 2;\n");
    await fixture.write("src/ordinary.ts", "ordinary = 2;\n");
    await fixture.git(["add", "src/ordinary.ts"]);
    await fixture.write("src/staged.ts", "staged = 1;\n");
    await fixture.git(["add", "src/staged.ts"]);
    await fixture.write("src/untracked.ts", "untracked = 1;\n");
    return { fixture, runner, mainSha: (await fixture.git(["rev-parse", "HEAD"])).trim() };
  } catch (error) {
    await fixture.cleanup();
    throw error;
  }
}

describe("real unmerged diff output", () => {
  it("records the combined working section and the staged 'Unmerged path' line", async () => {
    const { fixture, runner } = await conflictedMergeFixture();
    try {
      const run = (args: string[]): Promise<{ code: number; stdout: string }> =>
        runner.run(fixture.root, args, { timeoutMs: 20_000 });

      // Aggregate working tree: a combined section for the unmerged path, then
      // the ordinary patch for the independently modified file.
      const working = await run(["diff", ...APP_DIFF_FLAGS]);
      expect(working.code).toBe(0);
      expect(working.stdout.startsWith("diff --cc README.md\n")).toBe(true);
      expect(working.stdout).toContain("@@@ -1,1 -1,1 +1,5 @@@");
      expect(working.stdout).toContain("++<<<<<<< HEAD");
      expect(working.stdout).toContain("\ndiff --git a/src/keep.ts b/src/keep.ts\n");
      expect(working.stdout).not.toContain("src/ordinary.ts");

      // Targeted working read of the unmerged path: the combined section only.
      const workingTarget = await run(["diff", ...APP_DIFF_FLAGS, "--", "README.md"]);
      expect(workingTarget.stdout.startsWith("diff --cc README.md\n")).toBe(true);
      expect(workingTarget.stdout).not.toContain("diff --git ");

      // Targeted working read of a regular path is an ordinary patch.
      const workingRegular = await run(["diff", ...APP_DIFF_FLAGS, "--", "src/keep.ts"]);
      expect(workingRegular.stdout.startsWith("diff --git a/src/keep.ts b/src/keep.ts\n")).toBe(
        true,
      );
      expect(workingRegular.stdout).not.toContain("README.md");

      // Aggregate index: a prose notice line, then the ordinary staged patches.
      const staged = await run(["diff", "--cached", ...APP_DIFF_FLAGS]);
      expect(staged.code).toBe(0);
      expect(staged.stdout.startsWith("* Unmerged path README.md\n")).toBe(true);
      expect(staged.stdout).toContain("diff --git a/src/ordinary.ts b/src/ordinary.ts");
      expect(staged.stdout).toContain("diff --git a/src/staged.ts b/src/staged.ts");
      expect(staged.stdout).not.toContain("src/keep.ts");

      // Targeted index read of the unmerged path is the notice line alone: no
      // patch section at all, so a parser must not read this as "no changes".
      const stagedTarget = await run(["diff", "--cached", ...APP_DIFF_FLAGS, "--", "README.md"]);
      expect(stagedTarget.stdout).toBe("* Unmerged path README.md\n");

      // A Git diff filter does NOT suppress the combined working section. This
      // is why the reader separates recognised sections instead of filtering.
      const filteredWorking = await run([
        "diff",
        "--diff-filter=ACDMRTXB",
        ...APP_DIFF_FLAGS,
        "--",
        "README.md",
      ]);
      expect(filteredWorking.stdout.startsWith("diff --cc README.md\n")).toBe(true);

      // The index genuinely has three unmerged stages for the path.
      const unmerged = await runner.run(fixture.root, ["ls-files", "--unmerged", "-z"], {
        timeoutMs: 20_000,
      });
      expect(unmerged.stdout.split("\u0000").filter((record) => record.length > 0)).toHaveLength(3);
    } finally {
      await fixture.cleanup();
    }
  }, 120_000);

  it("records a modify/delete conflict as the notice line in both scopes", async () => {
    const fixture = await gitFixture();
    if (fixture.skipReason) return;
    try {
      const runner = createNodeGitRunner();
      // A two-stage conflict has no combined patch: Git prints the prose line
      // for both the work tree and the index, even with a space in the name.
      await fixture.write("my file.txt", "one\n");
      await fixture.git(["add", "-A"]);
      await fixture.git(["commit", "-m", "seed"]);
      await fixture.git(["checkout", "-b", "side"]);
      await fixture.git(["rm", "my file.txt"]);
      await fixture.git(["commit", "-m", "delete"]);
      await fixture.git(["checkout", "main"]);
      await fixture.write("my file.txt", "two\n");
      await fixture.git(["commit", "-am", "modify"]);
      const merge = await fixture.tryGit(["merge", "side"]);
      expect(merge.code).not.toBe(0);

      for (const scopeFlags of [[], ["--cached"]]) {
        const result = await runner.run(fixture.root, ["diff", ...scopeFlags, ...APP_DIFF_FLAGS], {
          timeoutMs: 20_000,
        });
        expect(result.stdout).toBe("* Unmerged path my file.txt\n");
      }
      const targeted = await runner.run(
        fixture.root,
        ["diff", "--cached", ...APP_DIFF_FLAGS, "--", "my file.txt"],
        { timeoutMs: 20_000 },
      );
      expect(targeted.stdout).toBe("* Unmerged path my file.txt\n");
    } finally {
      await fixture.cleanup();
    }
  }, 120_000);
});

/**
 * The tests below assert what the reader does with the output recorded above.
 * The rule they pin: a conflict is a *notice*, never an empty diff, never a
 * nameless file with no hunks, and never a reason to hide the ordinary patches
 * that came beside it.
 */
describe("conflict-aware diff reads", () => {
  const UNMERGED_SHA = "a".repeat(40);
  function unmergedRecord(path: string, stage = 1): string {
    return `100644 ${UNMERGED_SHA} ${stage}\t${path}\u0000`;
  }
  const EMPTY_PROBE = { args: ["ls-files", "--unmerged", "-z"], stdout: "" };

  it("returns a notice-only read for a targeted working conflict", async () => {
    const { fixture, runner } = await conflictedMergeFixture();
    try {
      const diff = await readDiff(runner, fixture.root, { path: "README.md" });
      expect(diff.scope).toBe("working");
      expect(diff.files).toEqual([]);
      expect(diff.tooLarge).toBe(false);
      expect(diff.conflicted).toBe(true);
      expect(diff.conflictedPaths).toEqual(["README.md"]);
      expect(diff.conflictMessage).toMatch(/unresolved conflicts/);
      expect(diff.conflictMessage).toMatch(/no ordinary unified diff/);
    } finally {
      await fixture.cleanup();
    }
  }, 120_000);

  it("returns a notice-only read for a targeted staged conflict", async () => {
    const { fixture, runner } = await conflictedMergeFixture();
    try {
      const diff = await readDiff(runner, fixture.root, { path: "README.md", staged: true });
      expect(diff.scope).toBe("staged");
      expect(diff.files).toEqual([]);
      expect(diff.conflicted).toBe(true);
      expect(diff.conflictedPaths).toEqual(["README.md"]);
      expect(diff.conflictMessage).toMatch(/unresolved conflicts/);
    } finally {
      await fixture.cleanup();
    }
  }, 120_000);

  it("does not even read a patch for a confirmed targeted conflict", async () => {
    const runner = createFakeGitRunner([
      { args: ["ls-files", "--unmerged", "-z"], stdout: unmergedRecord("README.md") },
    ]);
    const diff = await readDiff(runner, "/repo", { path: "README.md" });
    expect(diff.conflicted).toBe(true);
    expect(diff.files).toEqual([]);
    // Only the probe ran: there is no ordinary patch to fetch.
    expect(runner.calls.map((call) => call.args)).toEqual([
      ["ls-files", "--unmerged", "-z", "--", ":(literal)README.md"],
    ]);
  });

  it("keeps every readable ordinary patch beside the working conflict notice", async () => {
    const { fixture, runner } = await conflictedMergeFixture();
    try {
      const diff = await readDiff(runner, fixture.root);
      // The combined README section is withheld; the ordinary patch survives.
      expect(diff.files.map((file) => file.path)).toEqual(["src/keep.ts"]);
      expect(diff.files[0]?.hunks.length).toBeGreaterThan(0);
      expect(diff.conflicted).toBe(true);
      expect(diff.conflictedPaths).toEqual(["README.md"]);
      expect(diff.conflictMessage).toMatch(/Ordinary changes are still listed/);
      expect(diff.tooLarge).toBe(false);
    } finally {
      await fixture.cleanup();
    }
  }, 120_000);

  it("keeps every readable ordinary patch beside the staged conflict notice", async () => {
    const { fixture, runner } = await conflictedMergeFixture();
    try {
      const diff = await readDiff(runner, fixture.root, { staged: true });
      expect(diff.files.map((file) => file.path)).toEqual(["src/ordinary.ts", "src/staged.ts"]);
      expect(diff.files.every((file) => file.hunks.length > 0)).toBe(true);
      expect(diff.conflicted).toBe(true);
      expect(diff.conflictedPaths).toEqual(["README.md"]);
    } finally {
      await fixture.cleanup();
    }
  }, 120_000);

  it("leaves a regular target beside a conflict unchanged", async () => {
    const { fixture, runner } = await conflictedMergeFixture();
    try {
      const diff = await readDiff(runner, fixture.root, { path: "src/keep.ts" });
      expect(diff.files.map((file) => file.path)).toEqual(["src/keep.ts"]);
      expect(diff.conflicted).toBeUndefined();
      expect(diff.conflictedPaths).toBeUndefined();
      expect(diff.conflictMessage).toBeUndefined();
    } finally {
      await fixture.cleanup();
    }
  }, 120_000);

  it("never consults the live index for a historical commit diff", async () => {
    const { fixture, runner, mainSha } = await conflictedMergeFixture();
    try {
      const diff = await readDiff(runner, fixture.root, { commit: mainSha });
      expect(diff.scope).toBe("commit");
      expect(diff.conflicted).toBeUndefined();
      const readme = diff.files.find((file) => file.path === "README.md");
      expect(readme?.hunks.length).toBeGreaterThan(0);

      // The same path, read from history, is still an ordinary patch even
      // though the live index has it unmerged right now.
      const targeted = await readDiff(runner, fixture.root, {
        commit: mainSha,
        path: "README.md",
      });
      expect(targeted.conflicted).toBeUndefined();
      expect(targeted.files[0]?.path).toBe("README.md");
      expect(targeted.files[0]?.hunks.length).toBeGreaterThan(0);
    } finally {
      await fixture.cleanup();
    }
  }, 120_000);

  it("reports conflict-only output as a notice, not 'no differences'", async () => {
    const fixture = await gitFixture();
    if (fixture.skipReason) return;
    try {
      const runner = createNodeGitRunner();
      await fixture.git(["checkout", "-b", "side"]);
      await fixture.write("README.md", "side\n");
      await fixture.git(["commit", "-am", "side"]);
      await fixture.git(["checkout", "main"]);
      await fixture.write("README.md", "main\n");
      await fixture.git(["commit", "-am", "main"]);
      expect((await fixture.tryGit(["merge", "side"])).code).not.toBe(0);

      const working = await readDiff(runner, fixture.root);
      expect(working.files).toEqual([]);
      expect(working.conflicted).toBe(true);
      expect(working.conflictedPaths).toEqual(["README.md"]);

      const staged = await readDiff(runner, fixture.root, { staged: true });
      expect(staged.files).toEqual([]);
      expect(staged.conflicted).toBe(true);
      expect(staged.conflictedPaths).toEqual(["README.md"]);
    } finally {
      await fixture.cleanup();
    }
  }, 120_000);

  it("recognises a modify/delete conflict named with a space", async () => {
    const fixture = await gitFixture();
    if (fixture.skipReason) return;
    try {
      const runner = createNodeGitRunner();
      await fixture.write("my file.txt", "one\n");
      await fixture.git(["add", "-A"]);
      await fixture.git(["commit", "-m", "seed"]);
      await fixture.git(["checkout", "-b", "side"]);
      await fixture.git(["rm", "my file.txt"]);
      await fixture.git(["commit", "-m", "delete"]);
      await fixture.git(["checkout", "main"]);
      await fixture.write("my file.txt", "two\n");
      await fixture.git(["commit", "-am", "modify"]);
      expect((await fixture.tryGit(["merge", "side"])).code).not.toBe(0);

      for (const staged of [false, true]) {
        const diff = await readDiff(
          runner,
          fixture.root,
          staged ? { path: "my file.txt", staged: true } : { path: "my file.txt" },
        );
        expect(diff.conflicted).toBe(true);
        expect(diff.conflictedPaths).toEqual(["my file.txt"]);
        expect(diff.files).toEqual([]);
      }
    } finally {
      await fixture.cleanup();
    }
  }, 120_000);

  it("recognises a combined section that appears after a clean probe", async () => {
    // The probe and the diff are two reads; a conflict can land between them.
    const combined = `diff --cc README.md
index 1111111,2222222..0000000
--- a/README.md
+++ b/README.md
@@@ -1,1 -1,1 +1,5 @@@
++<<<<<<< HEAD
 +main
++=======
+ side
++>>>>>>> side
`;
    const runner = createFakeGitRunner([
      EMPTY_PROBE,
      { args: ["diff", "--no-color"], stdout: combined },
    ]);
    const diff = await readDiff(runner, "/repo", { path: "README.md" });
    expect(diff.files).toEqual([]);
    expect(diff.conflicted).toBe(true);
    expect(diff.conflictedPaths).toEqual(["README.md"]);
    expect(diff.conflictMessage).toMatch(/unresolved conflicts/);
  });

  it("still keeps ordinary patches when the probe missed a conflict", async () => {
    const runner = createFakeGitRunner([
      EMPTY_PROBE,
      {
        args: ["diff", "--no-color"],
        stdout: `* Unmerged path src/conflict.ts\n${MODIFIED}`,
      },
    ]);
    const diff = await readDiff(runner, "/repo");
    expect(diff.files.map((file) => file.path)).toEqual(["src/app.ts"]);
    expect(diff.conflicted).toBe(true);
    expect(diff.conflictedPaths).toEqual(["src/conflict.ts"]);
  });

  it("warns even when no conflict path can be displayed", async () => {
    const runner = createFakeGitRunner([
      { args: ["ls-files", "--unmerged", "-z"], stdout: unmergedRecord("../escape") },
      { args: ["diff", "--no-color"], stdout: "" },
    ]);
    const diff = await readDiff(runner, "/repo");
    expect(diff.conflicted).toBe(true);
    expect(diff.conflictedPaths).toEqual([]);
    expect(diff.conflictMessage).toMatch(/could not be shown/);
    // Empty files are not rendered as "no differences" by the dialog.
    expect(diff.files).toEqual([]);
  });

  it("keeps tooLarge and truncated facts beside the notice", async () => {
    const runner = createFakeGitRunner([
      { args: ["ls-files", "--unmerged", "-z"], stdout: unmergedRecord("README.md") },
      {
        args: ["diff", "--no-color"],
        stdout: `* Unmerged path README.md\n${"x".repeat(MAX_DIFF_BYTES + 1)}`,
      },
    ]);
    const diff = await readDiff(runner, "/repo");
    expect(diff.tooLarge).toBe(true);
    expect(diff.conflicted).toBe(true);
    expect(diff.conflictedPaths).toEqual(["README.md"]);
  });

  it("treats a truncated stream as truncated, not as a complete read", async () => {
    const runner = createFakeGitRunner([
      EMPTY_PROBE,
      {
        args: ["diff", "--no-color"],
        stdout: `index 1111111..2222222 100644\n${MODIFIED}`,
        stdoutTruncated: true,
      },
    ]);
    const diff = await readDiff(runner, "/repo");
    // The leading partial section is dropped at the first complete header.
    expect(diff.files.map((file) => file.path)).toEqual(["src/app.ts"]);
    expect(diff.truncated).toBe(true);
    expect(diff.conflicted).toBeUndefined();
  });

  it("refuses a truncated stream with no complete section", async () => {
    const runner = createFakeGitRunner([
      EMPTY_PROBE,
      { args: ["diff", "--no-color"], stdout: "index 1111111..2222222", stdoutTruncated: true },
    ]);
    await expect(readDiff(runner, "/repo")).rejects.toThrow(/truncated/);
  });

  it("fails when the runner times out instead of showing a partial read", async () => {
    const runner = createFakeGitRunner([
      EMPTY_PROBE,
      { args: ["diff", "--no-color"], timedOut: true },
    ]);
    await expect(readDiff(runner, "/repo")).rejects.toThrow(/timed out/);
  });

  it("fails honestly when the unmerged probe fails", async () => {
    const runner = createFakeGitRunner([
      { args: ["ls-files", "--unmerged", "-z"], code: 128, stderr: "fatal: index unreadable" },
      { args: ["diff", "--no-color"], stdout: MODIFIED },
    ]);
    await expect(readDiff(runner, "/repo")).rejects.toThrow(
      /could not verify unresolved conflicts/,
    );
    // No ordinary patch was read, so the caller cannot mistake this for "clean".
    expect(runner.calls).toHaveLength(1);
  });

  it("keeps a glob-like target literal so a similarly named conflict is not pulled in", async () => {
    const fixture = await gitFixture();
    if (fixture.skipReason) return;
    try {
      const runner = createNodeGitRunner();
      await fixture.write("a[1].txt", "bracket one\n");
      await fixture.write("a1.txt", "plain one\n");
      await fixture.git(["add", "-A"]);
      await fixture.git(["commit", "-m", "seed names"]);

      await fixture.git(["checkout", "-b", "side"]);
      await fixture.write("a1.txt", "side\n");
      await fixture.git(["commit", "-am", "side"]);
      await fixture.git(["checkout", "main"]);
      await fixture.write("a1.txt", "main\n");
      await fixture.git(["commit", "-am", "main"]);
      expect((await fixture.tryGit(["merge", "side"])).code).not.toBe(0);

      await fixture.write("a[1].txt", "bracket two\n");

      // Recorded for the record: the *raw* pathspec is a glob, so it pulls in
      // the similarly named conflicted file in addition to the requested one.
      // The literal read below is the fix for exactly this.
      const raw = await runner.run(fixture.root, ["diff", ...APP_DIFF_FLAGS, "--", "a[1].txt"], {
        timeoutMs: 20_000,
      });
      expect(raw.stdout.startsWith("diff --cc a1.txt")).toBe(true);
      expect(raw.stdout).toContain("diff --git a/a[1].txt b/a[1].txt");

      // The literal read returns the requested file and nothing else.
      const bracket = await readDiff(runner, fixture.root, { path: "a[1].txt" });
      expect(bracket.files.map((file) => file.path)).toEqual(["a[1].txt"]);
      expect(bracket.conflicted).toBeUndefined();
      expect(bracket.conflictMessage).toBeUndefined();

      // The aggregate read still reports the conflict and the ordinary patch.
      const aggregate = await readDiff(runner, fixture.root);
      expect(aggregate.conflicted).toBe(true);
      expect(aggregate.conflictedPaths).toEqual(["a1.txt"]);
      expect(aggregate.files.map((file) => file.path)).toEqual(["a[1].txt"]);
    } finally {
      await fixture.cleanup();
    }
  }, 120_000);

  it.skipIf(process.platform === "win32")(
    "reads a colon-like filename literally on POSIX",
    async () => {
      // A colon is a valid filename on POSIX but not on Windows (Git reads the
      // name as a drive path and refuses it as outside the repository), so this
      // real fixture runs only where the platform supports it.
      const fixture = await gitFixture();
      if (fixture.skipReason) return;
      try {
        const runner = createNodeGitRunner();
        await fixture.write("name:part.txt", "one\n");
        await fixture.git(["add", "-A"]);
        await fixture.git(["commit", "-m", "seed"]);
        await fixture.write("name:part.txt", "two\n");

        const diff = await readDiff(runner, fixture.root, { path: "name:part.txt" });
        expect(diff.files.map((file) => file.path)).toEqual(["name:part.txt"]);
        expect(diff.conflicted).toBeUndefined();
      } finally {
        await fixture.cleanup();
      }
    },
    120_000,
  );

  it("sends a colon-like pathspec as one literal argv entry", async () => {
    // The `:(literal)` prefix is what keeps a leading colon from being read as
    // pathspec magic; the same argv shape is used for the probe and the patch.
    const runner = createFakeGitRunner([
      { args: ["ls-files", "--unmerged", "-z"], stdout: "" },
      { args: ["diff", "--no-color"], stdout: MODIFIED },
    ]);
    await readDiff(runner, "/repo", { path: ":magic.txt" });
    expect(runner.calls[0]?.args).toEqual([
      "ls-files",
      "--unmerged",
      "-z",
      "--",
      ":(literal):magic.txt",
    ]);
    const args = runner.calls[1]?.args ?? [];
    expect(args[args.length - 1]).toBe(":(literal):magic.txt");
  });

  it("reads a historical merge commit as an ordinary first-parent diff", async () => {
    const fixture = await gitFixture();
    if (fixture.skipReason) return;
    try {
      const runner = createNodeGitRunner();
      await fixture.write("README.md", "base\n");
      await fixture.write("notes.txt", "one\n");
      await fixture.git(["add", "-A"]);
      await fixture.git(["commit", "-m", "seed"]);

      await fixture.git(["checkout", "-b", "feature"]);
      await fixture.write("feature.txt", "feature\n");
      await fixture.git(["add", "feature.txt"]);
      await fixture.git(["commit", "-m", "feature"]);
      await fixture.git(["checkout", "main"]);
      await fixture.write("notes.txt", "two\n");
      await fixture.git(["commit", "-am", "main notes"]);
      await fixture.git(["merge", "--no-ff", "feature", "-m", "merge feature"]);
      const mergeSha = (await fixture.git(["rev-parse", "HEAD"])).trim();

      // A live conflict exists in a different path while that merge is read.
      await fixture.git(["checkout", "-b", "side2"]);
      await fixture.write("README.md", "side\n");
      await fixture.git(["commit", "-am", "side"]);
      await fixture.git(["checkout", "main"]);
      await fixture.write("README.md", "main\n");
      await fixture.git(["commit", "-am", "main readme"]);
      expect((await fixture.tryGit(["merge", "side2"])).code).not.toBe(0);

      // Recorded shape on this Git: an unexplicit `show` of a merge with these
      // flags prints nothing at all, so merge history would silently vanish.
      // The explicit first-parent format below is what keeps it readable.
      const unflagged = await runner.run(
        fixture.root,
        ["show", "--format=", ...APP_DIFF_FLAGS, mergeSha],
        { timeoutMs: 20_000 },
      );
      expect(unflagged.stdout).toBe("");

      // The engine's explicit format is an ordinary patch.
      const raw = await runner.run(
        fixture.root,
        ["show", "--format=", "--diff-merges=first-parent", ...APP_DIFF_FLAGS, mergeSha],
        { timeoutMs: 20_000 },
      );
      expect(raw.stdout.startsWith("diff --git ")).toBe(true);
      expect(raw.stdout).not.toContain("diff --cc ");

      const historical = await readDiff(runner, fixture.root, { commit: mergeSha });
      expect(historical.conflicted).toBeUndefined();
      expect(historical.conflictMessage).toBeUndefined();
      const featureFile = historical.files.find((file) => file.path === "feature.txt");
      expect(featureFile?.status).toBe("added");
      expect(featureFile?.hunks.length).toBeGreaterThan(0);

      const targeted = await readDiff(runner, fixture.root, {
        commit: mergeSha,
        path: "feature.txt",
      });
      expect(targeted.conflicted).toBeUndefined();
      expect(targeted.files.map((file) => file.path)).toEqual(["feature.txt"]);
      expect(targeted.files[0]?.hunks.length).toBeGreaterThan(0);

      // The live conflict is still reported for the path that has it.
      const live = await readDiff(runner, fixture.root, { path: "README.md" });
      expect(live.conflicted).toBe(true);
    } finally {
      await fixture.cleanup();
    }
  }, 120_000);

  it("never treats a historical combined presentation as a conflict", async () => {
    // A commit is read from history: `git show --cc`/`--combined` output for a
    // merge is not a live unmerged index and must not get a conflict notice.
    const combined = `diff --cc README.md
index 1111111,2222222..0000000
--- a/README.md
+++ b/README.md
@@@ -1,1 -1,1 +1,5 @@@
++<<<<<<< HEAD
 +main
++=======
+ side
++>>>>>>> side
`;
    const runner = createFakeGitRunner([{ args: ["show", "--format="], stdout: combined }]);
    const diff = await readDiff(runner, "/repo", { commit: "b".repeat(40), path: "README.md" });
    // No probe call, no conflict metadata: the splitter is a live-index reader.
    expect(runner.calls.map((call) => call.args[0])).toEqual(["show"]);
    expect(diff.conflicted).toBeUndefined();
    expect(diff.conflictedPaths).toBeUndefined();
    expect(diff.conflictMessage).toBeUndefined();
  });

  it("reads a truncated combined-only tail as a conflict notice, not a parse error", async () => {
    const combinedTail = `@@@ -1,1 -1,1 +1,5 @@@
++<<<<<<< HEAD
 +main
++=======
+ side
`;
    const runner = createFakeGitRunner([
      { args: ["ls-files", "--unmerged", "-z"], stdout: unmergedRecord("README.md") },
      { args: ["diff", "--no-color"], stdout: combinedTail, stdoutTruncated: true },
    ]);
    const diff = await readDiff(runner, "/repo");
    // No complete boundary survived, so nothing is parsed as an ordinary patch
    // and the read is not rendered as an empty diff.
    expect(diff.files).toEqual([]);
    expect(diff.truncated).toBe(true);
    expect(diff.conflicted).toBe(true);
    expect(diff.conflictedPaths).toEqual(["README.md"]);
  });

  it("finds the first verified boundary in a truncated tail", async () => {
    const runner = createFakeGitRunner([
      EMPTY_PROBE,
      {
        args: ["diff", "--no-color"],
        stdout: `@@@ partial combined body\n* Unmerged path src/conflict.ts\n${MODIFIED}`,
        stdoutTruncated: true,
      },
    ]);
    const diff = await readDiff(runner, "/repo");
    // The partial combined body before the notice is dropped, the notice is
    // recognized, and the complete ordinary section is parsed.
    expect(diff.files.map((file) => file.path)).toEqual(["src/app.ts"]);
    expect(diff.conflicted).toBe(true);
    expect(diff.conflictedPaths).toEqual(["src/conflict.ts"]);
    expect(diff.truncated).toBe(true);
  });

  it("keeps a genuine parse failure a parse failure", async () => {
    const runner = createFakeGitRunner([
      EMPTY_PROBE,
      { args: ["diff", "--no-color"], stdout: "this is not a patch\n" },
    ]);
    await expect(readDiff(runner, "/repo")).rejects.toThrow(DiffParseError);
    await expect(readDiff(runner, "/repo")).rejects.toThrow(/could not parse the diff/);
  });
});
