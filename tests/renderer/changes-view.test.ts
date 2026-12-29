import { describe, expect, it } from "vitest";
import {
  canOpenFile,
  confirmationStamp,
  confirmationStillValid,
  conflictPrompt,
  diffRequestFor,
  discardPrompt,
  emptyStateFor,
  gitWriteBlockReason,
  gitWritesBlocked,
  groupsOf,
  hasUnmergedConflicts,
  operationNotice,
  orderFiles,
  readFailureCopy,
} from "../../src/renderer/src/rail/changes-view";
import type {
  GitFileEntry,
  GitRepoInfo,
  GitRepoOperation,
  GitSnapshot,
} from "../../src/shared/git";

/**
 * The Changes view helpers (untracked-changes plan step 5).
 *
 * These three decisions used to live inside the component: which side a row's
 * diff reads, whether Open file is meaningful, and the order the two groups
 * render in. Keeping them pure is what makes the untracked case testable without
 * a DOM.
 */

function file(path: string, overrides: Partial<GitFileEntry> = {}): GitFileEntry {
  return {
    path,
    origPath: null,
    status: "modified",
    staged: false,
    unstaged: true,
    ...overrides,
  };
}

describe("diffRequestFor", () => {
  it("asks for the index side from the staged group", () => {
    expect(diffRequestFor(file("src/a.ts"), true)).toEqual({
      path: "src/a.ts",
      staged: true,
    });
  });

  it("asks for a work-tree read for an untracked file", () => {
    expect(diffRequestFor(file("new.ts", { status: "untracked" }), false)).toEqual({
      path: "new.ts",
      untracked: true,
    });
  });

  it("asks for the ordinary work-tree side otherwise", () => {
    expect(diffRequestFor(file("src/a.ts"), false)).toEqual({ path: "src/a.ts" });
  });
});

describe("canOpenFile", () => {
  it("refuses a deleted path and accepts everything else", () => {
    expect(canOpenFile(file("gone.ts", { status: "deleted" }))).toBe(false);
    expect(canOpenFile(file("src/a.ts"))).toBe(true);
    expect(canOpenFile(file("new.ts", { status: "untracked" }))).toBe(true);
    expect(canOpenFile(file("link.ts", { status: "renamed", origPath: "old.ts" }))).toBe(true);
  });

  it("refuses an unmerged row whose work-tree file is gone", () => {
    expect(canOpenFile(file("src/a.ts", { status: "conflicted" }))).toBe(true);
    expect(canOpenFile(file("src/a.ts", { status: "conflicted", worktreeMissing: true }))).toBe(
      false,
    );
  });
});

describe("groupsOf", () => {
  it("keeps conflicts out of the ordinary groups and counts them once", () => {
    const snapshot: GitSnapshot = {
      ...baseSnapshot(null),
      staged: [file("staged.ts", { staged: true, unstaged: false })],
      changed: [file("changed.ts")],
      conflicts: [file("conflict.ts", { status: "conflicted" })],
      conflictCount: 1,
    };
    const groups = groupsOf(snapshot);
    expect(groups.staged.map((entry) => entry.path)).toEqual(["staged.ts"]);
    expect(groups.changed.map((entry) => entry.path)).toEqual(["changed.ts"]);
    expect(groups.conflicts.map((entry) => entry.path)).toEqual(["conflict.ts"]);
    expect(groups.conflictCount).toBe(1);
    expect(groups.canStageAll).toBe(true);
    expect(groups.clean).toBe(false);
  });

  it("is not clean when only a capped-away conflict remains", () => {
    const groups = groupsOf({ ...baseSnapshot(null), conflictCount: 3 });
    expect(groups.conflicts).toEqual([]);
    expect(groups.conflictCount).toBe(3);
    expect(groups.clean).toBe(false);
  });

  it("uses the pre-cap count so a detached conflict row is still counted", () => {
    const snapshot: GitSnapshot = {
      ...baseSnapshot(null),
      conflicts: [file("conflict.ts", { status: "conflicted" })],
      conflictCount: 7,
    };
    expect(groupsOf(snapshot).conflictCount).toBe(7);
    expect(hasUnmergedConflicts(snapshot)).toBe(true);
    expect(hasUnmergedConflicts(baseSnapshot(null))).toBe(false);
  });
});

describe("discardPrompt", () => {
  it("asks for permanent deletion of an untracked file", () => {
    expect(discardPrompt(file("scratch.ts", { status: "untracked" }))).toEqual({
      title: "Permanently delete scratch.ts?",
      description:
        "This file is not tracked by git. It will be permanently deleted from the folder and will not be moved to the OS trash. A pre-op checkpoint is taken before deletion.",
      confirmLabel: "Delete permanently",
    });
  });
});

describe("conflictPrompt", () => {
  it("names the current contents as the outcome", () => {
    const prompt = conflictPrompt(file("src/a.ts", { status: "conflicted" }));
    expect(prompt.title).toMatch(/stage the conflict/i);
    expect(prompt.description).toMatch(/current contents/i);
    expect(prompt.description).toMatch(/does not choose a side/i);
    expect(prompt.confirmLabel).toBe("Stage conflict");
  });

  it("names a deletion when the work-tree file is gone", () => {
    const prompt = conflictPrompt(
      file("src/a.ts", { status: "conflicted", worktreeMissing: true }),
    );
    expect(prompt.title).toMatch(/record the deletion/i);
    expect(prompt.description).toMatch(/records that deletion/i);
    expect(prompt.confirmLabel).toBe("Record deletion");
  });
});

describe("orderFiles", () => {
  it("orders by path, numerically and case-insensitively", () => {
    const ordered = orderFiles([file("b.ts"), file("f10.ts"), file("a.ts"), file("f2.ts")]).map(
      (entry) => entry.path,
    );
    expect(ordered).toEqual(["a.ts", "b.ts", "f2.ts", "f10.ts"]);
  });

  it("does not mutate the caller's array", () => {
    const input = [file("b.ts"), file("a.ts")];
    orderFiles(input);
    expect(input.map((entry) => entry.path)).toEqual(["b.ts", "a.ts"]);
  });
});

function repo(operation: GitRepoOperation | null): GitRepoInfo {
  return {
    root: "/work/app",
    gitDir: "/work/app/.git",
    branch: "main",
    head: "abc1234",
    detached: false,
    empty: false,
    upstream: null,
    ahead: 0,
    behind: 0,
    remotes: [],
    identity: null,
    operation,
  };
}

function snapshot(operation: GitRepoOperation | null): GitSnapshot {
  return baseSnapshot(operation);
}

function baseSnapshot(operation: GitRepoOperation | null): GitSnapshot {
  return {
    projectPath: "/work/app",
    available: true,
    repo: repo(operation),
    staged: [],
    changed: [],
    conflicts: [],
    conflictCount: 0,
    truncated: false,
    totalChanged: 0,
    stashes: [],
    fetchedAt: new Date(0).toISOString(),
  };
}

describe("operationNotice", () => {
  it("says nothing for a verified absence", () => {
    expect(operationNotice(null)).toBeNull();
    expect(operationNotice(undefined)).toBeNull();
  });

  it.each([
    ["merge", "Merge in progress"],
    ["rebase", "Rebase in progress"],
    ["rebase-apply", "Rebase or patch application in progress"],
    ["cherry-pick", "Cherry-pick in progress"],
    ["revert", "Revert in progress"],
    ["sequencer", "Cherry-pick or revert sequence in progress"],
  ] as const)("labels %s truthfully", (operation, title) => {
    const notice = operationNotice(operation);
    expect(notice?.title).toBe(title);
    expect(notice?.body).toMatch(/terminal/i);
    expect(notice?.body).toMatch(/read-only/i);
  });

  it("does not claim an operation when the state could not be checked", () => {
    const notice = operationNotice("unknown");
    expect(notice?.title).toMatch(/could not be checked/i);
    expect(notice?.body).toMatch(/writes are disabled/i);
    expect(notice?.body).toMatch(/refresh/i);
    expect(notice?.title).not.toMatch(/merge|rebase|cherry-pick|revert/i);
  });
});

describe("gitWritesBlocked", () => {
  it("allows writes only for a verified absence", () => {
    expect(gitWritesBlocked(snapshot(null))).toBe(false);
    for (const operation of [
      "merge",
      "rebase",
      "rebase-apply",
      "cherry-pick",
      "revert",
      "sequencer",
      "unknown",
    ] as const) {
      expect(gitWritesBlocked(snapshot(operation)), operation).toBe(true);
    }
  });

  it("blocks every write for an unavailable snapshot", () => {
    expect(gitWritesBlocked(undefined)).toBe(true);
    expect(gitWritesBlocked({ ...snapshot(null), available: false, repo: undefined })).toBe(true);
  });
});

describe("gitWriteBlockReason", () => {
  it("names a confirmed operation and its terminal instruction", () => {
    expect(gitWriteBlockReason(snapshot("merge"))).toMatch(/Merge in progress/);
    expect(gitWriteBlockReason(snapshot("merge"))).toMatch(/terminal/i);
  });

  it("never claims an operation when the state could not be checked", () => {
    const reason = gitWriteBlockReason(snapshot("unknown"));
    expect(reason).toMatch(/could not be checked/i);
    expect(reason).toMatch(/writes are disabled/i);
    expect(reason).not.toMatch(/merge|rebase|cherry-pick|revert in progress/i);
  });

  it("says the repository is unavailable rather than blaming an operation", () => {
    const reason = gitWriteBlockReason({
      ...snapshot(null),
      available: false,
      repo: undefined,
      reason: "status_failed",
    });
    expect(reason).toMatch(/unavailable/i);
    expect(reason).not.toMatch(/operation/i);
  });
});

describe("readFailureCopy", () => {
  it("keeps local timeout guidance and hides the network/credential fix", () => {
    const timedOut = {
      ...snapshot(null),
      available: false,
      reason: "timeout" as const,
      message:
        "git did not answer within 10 s. The folder may be very large, or another git process may be holding the index. Try again, or use a terminal for this repository.",
      statusError: {
        code: "timeout" as const,
        message: "git timed out after 10 s.",
        fix: "Check the network connection and the credential helper, then retry.",
        recoverable: true,
      },
    };
    const copy = readFailureCopy(timedOut, "timeout");
    expect(copy?.body).toBe(timedOut.message);
    expect(copy?.fix).toBeNull();
    expect(JSON.stringify(copy)).not.toMatch(/network|credential|token|auth/i);
  });

  it("keeps a classified fix for an actual status failure", () => {
    const locked = {
      ...snapshot(null),
      available: false,
      reason: "status_failed" as const,
      statusError: {
        code: "index_locked" as const,
        message: "fatal: Unable to create index.lock: File exists.",
        fix: "Close the other git process.",
        recoverable: true,
      },
    };
    const copy = readFailureCopy(locked, "status_failed");
    expect(copy?.fix).toMatch(/other git process/i);
    expect(copy?.body).toMatch(/index\.lock/);
  });
});

describe("confirmationStamp", () => {
  const project = "/work/app";

  it("is valid only for the project and snapshot object it opened against", () => {
    const first = snapshot(null);
    const stamp = confirmationStamp(project, first);
    expect(confirmationStillValid(stamp, project, first)).toBe(true);
    expect(confirmationStillValid(null, project, first)).toBe(false);
    // The same values in a new object are a distinct update.
    expect(confirmationStillValid(stamp, project, { ...first })).toBe(false);
    // Another project cannot reuse it, even with the same fetchedAt.
    expect(confirmationStillValid(stamp, "/work/other", first)).toBe(false);
  });

  it("invalidates a distinct update that happens to share fetchedAt", () => {
    const first = snapshot(null);
    const stamp = confirmationStamp(project, first);
    const operating = snapshot("merge");
    expect(operating.fetchedAt).toBe(first.fetchedAt);
    expect(confirmationStillValid(stamp, project, operating)).toBe(false);
  });

  it("does not re-arm after an operation recovers", () => {
    const first = snapshot(null);
    const stamp = confirmationStamp(project, first);
    expect(confirmationStillValid(stamp, project, snapshot("merge"))).toBe(false);
    // A later healthy read is a new snapshot object; the old stamp stays closed.
    expect(confirmationStillValid(stamp, project, snapshot(null))).toBe(false);
  });
});

describe("emptyStateFor read failures", () => {
  it("offers a retry and never Initialize for a status failure", () => {
    const state = emptyStateFor({ ...snapshot(null), available: false }, "status_failed");
    expect(state?.action).toBe("refresh");
    expect(state?.title).toMatch(/could not read/i);
  });

  it("offers a retry for a timeout", () => {
    expect(emptyStateFor(undefined, "timeout")?.action).toBe("refresh");
  });

  it("still offers Initialize only for a confirmed plain folder", () => {
    expect(emptyStateFor(undefined, "not_a_repo")?.action).toBe("init");
  });
});
