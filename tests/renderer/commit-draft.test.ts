import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  commitDraftFor,
  resolveCommitDraftOwner,
  updateCommitDraftIfCurrent,
  withCommitDraftSelection,
  withCommitDraftText,
  type CommitDraftOwner,
} from "../../src/renderer/src/state/commit-draft";
import { useAppStore } from "../../src/renderer/src/state/app-store";
import { DEFAULT_PREFS } from "../../src/shared/prefs";
import type { TabRecord } from "../../src/shared/session-ipc";
import { installBridge } from "./fixtures";

/**
 * Renderer-only commit drafts (per-tab composer drafts plan step 4).
 *
 * The contract these tests pin: a message belongs to the exact tab that typed
 * it (not the shared repo), a tab keeps one bucket per verbatim rail
 * destination, the project fallback is a separate owner, and nothing here is
 * persisted. A closed tab loses every destination while its fallback peers and
 * other tabs survive; a failed close and a remount keep the draft; a late write
 * from a reused id is dropped by the existing tab-lifetime fence.
 */

let revisionSeq = 700_000;

function nextRevision(): number {
  revisionSeq += 1;
  return revisionSeq;
}

function tab(id: string, kind: TabRecord["kind"] = "session", cwd = "/work/app"): TabRecord {
  return {
    id,
    kind,
    cwd,
    title: id,
    sessionFile: null,
    status: "idle",
    createdAt: 1,
    lastActiveAt: 1,
    model: null,
  };
}

function owner(tabId: string, destination: string): CommitDraftOwner {
  return resolveCommitDraftOwner({ folder: destination, activeTabId: tabId });
}

function projectOwner(destination: string): CommitDraftOwner {
  return resolveCommitDraftOwner({ folder: destination, activeTabId: null });
}

function setup(tabs: TabRecord[], activeTabId: string | null) {
  const handles = installBridge();
  useAppStore.setState({
    prefs: { ...DEFAULT_PREFS, drafts: {} },
    tabs,
    activeTabId,
    commitDrafts: {},
    commitDraftFallback: {},
    composerDrafts: {},
  });
  return handles;
}

function draft(ownerValue: CommitDraftOwner) {
  return useAppStore.getState().commitDraftFor(ownerValue);
}

beforeEach(() => {
  setup([tab("tab-a"), tab("tab-b")], "tab-a");
});

describe("owner resolution", () => {
  it("gives every tab kind its own owner and uses the fallback only for no selection", () => {
    for (const kind of ["session", "office", "web", "editor", "terminal"] as const) {
      const resolved = resolveCommitDraftOwner({
        folder: "C:/work/app",
        activeTabId: `${kind}-tab`,
      });
      expect(resolved).toEqual({
        kind: "tab",
        tabId: `${kind}-tab`,
        destination: "C:/work/app",
      });
    }

    expect(resolveCommitDraftOwner({ folder: "C:/work/app", activeTabId: null })).toEqual({
      kind: "project",
      destination: "C:/work/app",
    });
  });

  it("keeps the rail folder verbatim instead of normalising it", () => {
    const ownerValue = resolveCommitDraftOwner({
      folder: "C:/Work/App/",
      activeTabId: "tab-a",
    });
    expect(ownerValue.destination).toBe("C:/Work/App/");
  });
});

describe("pure record updates", () => {
  it("separates destinations that only sameFolder would consider equal", () => {
    let record = withCommitDraftText(undefined, "C:/Work/App/", "trailing slash");
    record = withCommitDraftText(record, "C:/work/app", "lower case");

    expect(commitDraftFor(record, "C:/Work/App/").text).toBe("trailing slash");
    expect(commitDraftFor(record, "C:/work/app").text).toBe("lower case");
  });

  it("stores exact multiline text including whitespace", () => {
    const text = "  subject line  \n\nbody\twith\ttabs\n\n";
    const record = withCommitDraftText(undefined, "/work/app", text);

    expect(commitDraftFor(record, "/work/app").text).toBe(text);
  });

  it("records a selection without bumping the content revision", () => {
    const record = withCommitDraftText(undefined, "/work/app", "hello world\nsecond");
    const before = commitDraftFor(record, "/work/app");
    const selected = withCommitDraftSelection(record, "/work/app", { start: 8, end: 2 });
    const after = commitDraftFor(selected, "/work/app");

    expect(after.selection).toEqual({ start: 2, end: 8 });
    expect(after.revision).toBe(before.revision);
    expect(after.attachmentRevision).toBe(before.attachmentRevision);
  });

  it("applies a CAS update only while the captured base is current", () => {
    const record = withCommitDraftText(undefined, "/work/app", "typed");
    const base = commitDraftFor(record, "/work/app");

    const applied = updateCommitDraftIfCurrent(record, "/work/app", base, (current) => ({
      ...current,
      text: "generated",
      revision: current.revision + 100,
    }));
    expect(applied).not.toBeNull();
    expect(commitDraftFor(applied ?? undefined, "/work/app").text).toBe("generated");

    // The base is stale: the draft moved on, so nothing is replaced.
    expect(
      updateCommitDraftIfCurrent(applied ?? undefined, "/work/app", base, (current) => ({
        ...current,
        text: "late",
      })),
    ).toBeNull();
  });
});

describe("tab ownership", () => {
  it("isolates two tabs that share the same repo and destination", () => {
    setup([tab("tab-a"), tab("tab-b")], "tab-a");

    useAppStore.getState().writeCommitDraft(owner("tab-a", "/work/app"), "message A");
    useAppStore.getState().writeCommitDraft(owner("tab-b", "/work/app"), "message B");

    expect(draft(owner("tab-a", "/work/app")).text).toBe("message A");
    expect(draft(owner("tab-b", "/work/app")).text).toBe("message B");
    expect(useAppStore.getState().commitDrafts["tab-a"]?.["/work/app"]?.text).toBe("message A");
    expect(useAppStore.getState().commitDrafts["tab-b"]?.["/work/app"]?.text).toBe("message B");
  });

  it("keeps distinct rail destinations separate within one tab", () => {
    setup([tab("tab-a")], "tab-a");

    useAppStore.getState().writeCommitDraft(owner("tab-a", "/work/app"), "first repo");
    useAppStore.getState().writeCommitDraft(owner("tab-a", "/work/other"), "second repo");

    expect(draft(owner("tab-a", "/work/app")).text).toBe("first repo");
    expect(draft(owner("tab-a", "/work/other")).text).toBe("second repo");
  });

  it("gives a non-session tab its own bucket and keeps the fallback separate", () => {
    setup([tab("editor-1", "editor")], "editor-1");

    useAppStore.getState().writeCommitDraft(owner("editor-1", "/work/app"), "editor draft");
    useAppStore.getState().writeCommitDraft(projectOwner("/work/app"), "no tab selected");

    expect(draft(owner("editor-1", "/work/app")).text).toBe("editor draft");
    expect(draft(projectOwner("/work/app")).text).toBe("no tab selected");
    expect(useAppStore.getState().commitDraftFallback["/work/app"]?.text).toBe("no tab selected");
  });

  it("captures an untouched draft with a stable revision and no synthetic record", () => {
    setup([tab("tab-a")], "tab-a");
    const ownerValue = owner("tab-a", "/work/app");

    const first = useAppStore.getState().commitDraftSnapshot(ownerValue);
    const second = useAppStore.getState().commitDraftSnapshot(ownerValue);

    expect(second.revision).toBe(first.revision);
    expect(second.attachmentRevision).toBe(first.attachmentRevision);
    expect(first.text).toBe("");
    expect(useAppStore.getState().commitDrafts["tab-a"]).toBeUndefined();
  });
});

describe("close and lifetime", () => {
  it("prunes every destination of a closed tab through applyTabs and keeps the fallback", () => {
    setup([tab("tab-a"), tab("tab-b")], "tab-a");
    useAppStore.getState().writeCommitDraft(owner("tab-a", "/work/app"), "A app");
    useAppStore.getState().writeCommitDraft(owner("tab-a", "/work/other"), "A other");
    useAppStore.getState().writeCommitDraft(owner("tab-b", "/work/app"), "B app");
    useAppStore.getState().writeCommitDraft(projectOwner("/work/app"), "project only");

    useAppStore.getState().applyTabs({
      tabs: [tab("tab-b")],
      activeTabId: "tab-b",
      revision: nextRevision(),
    });

    expect(useAppStore.getState().commitDrafts["tab-a"]).toBeUndefined();
    expect(draft(owner("tab-b", "/work/app")).text).toBe("B app");
    expect(draft(projectOwner("/work/app")).text).toBe("project only");
  });

  it("drops a commit-only tab in the already-retired cleanup path", async () => {
    setup([tab("tab-a")], "tab-a");
    useAppStore.getState().writeCommitDraft(owner("tab-a", "/work/app"), "unfinished");

    // Model a table push that retired the record before the close gesture's
    // local cleanup ran. Only the commit draft exists, so this also pins the
    // `dropClosedTabComposerState` early-return guard.
    useAppStore.setState({ tabs: [], activeTabId: null });
    await useAppStore.getState().closeTab("tab-a");

    expect(useAppStore.getState().commitDrafts["tab-a"]).toBeUndefined();
  });

  it("keeps the draft on a failed close and accepts further typing", async () => {
    const { bridge } = setup([tab("tab-a"), tab("tab-b")], "tab-a");
    useAppStore.getState().writeCommitDraft(owner("tab-a", "/work/app"), "still here");
    (bridge.sessions as unknown as { close: unknown }).close = vi
      .fn()
      .mockRejectedValueOnce(new Error("close transport failed"));

    await useAppStore.getState().closeTab("tab-a");

    expect(useAppStore.getState().tabs.some((entry) => entry.id === "tab-a")).toBe(true);
    expect(draft(owner("tab-a", "/work/app")).text).toBe("still here");

    useAppStore.getState().writeCommitDraft(owner("tab-a", "/work/app"), "continued");
    expect(draft(owner("tab-a", "/work/app")).text).toBe("continued");
  });

  it("keeps drafts across a tab table push and a selection change", () => {
    setup([tab("tab-a"), tab("tab-b")], "tab-a");
    useAppStore.getState().writeCommitDraft(owner("tab-a", "/work/app"), "A draft");
    useAppStore.getState().writeCommitDraft(owner("tab-b", "/work/app"), "B draft");

    useAppStore.getState().applyTabs({
      tabs: [tab("tab-a"), tab("tab-b")],
      activeTabId: "tab-b",
      revision: nextRevision(),
    });

    expect(draft(owner("tab-a", "/work/app")).text).toBe("A draft");
    expect(draft(owner("tab-b", "/work/app")).text).toBe("B draft");
  });

  it("drops a late write after close and a reused id, but accepts the new owner", () => {
    setup([tab("tab-a"), tab("tab-b")], "tab-a");
    const ownerValue = owner("tab-a", "/work/app");
    useAppStore.getState().writeCommitDraft(ownerValue, "original");
    const base = useAppStore.getState().commitDraftSnapshot(ownerValue);
    const lifetime = useAppStore.getState().captureDraftLifetime("tab-a");

    useAppStore.getState().applyTabs({
      tabs: [tab("tab-b")],
      activeTabId: "tab-b",
      revision: nextRevision(),
    });
    // The bucket is gone; a late synchronous write must not resurrect it.
    useAppStore.getState().writeCommitDraft(ownerValue, "late sync");
    expect(useAppStore.getState().commitDrafts["tab-a"]).toBeUndefined();

    useAppStore.getState().applyTabs({
      tabs: [tab("tab-a"), tab("tab-b")],
      activeTabId: "tab-a",
      revision: nextRevision(),
    });

    // The id is back, but it is a new lifetime: a deferred result captured by
    // the old owner must not overwrite the new owner's draft.
    expect(
      useAppStore.getState().applyCommitDraftText(ownerValue, base, "late async", lifetime),
    ).toBe(false);
    expect(draft(ownerValue).text).toBe("");

    useAppStore.getState().writeCommitDraft(ownerValue, "new owner");
    expect(draft(ownerValue).text).toBe("new owner");
  });

  it("refuses a stale-base write but applies against the current owner and lifetime", () => {
    setup([tab("tab-a")], "tab-a");
    const ownerValue = owner("tab-a", "/work/app");
    useAppStore.getState().writeCommitDraft(ownerValue, "first");
    const base = useAppStore.getState().commitDraftSnapshot(ownerValue);
    const lifetime = useAppStore.getState().captureDraftLifetime("tab-a");

    // Typing moves the revision past the captured base.
    useAppStore.getState().writeCommitDraft(ownerValue, "second");
    expect(
      useAppStore.getState().applyCommitDraftText(ownerValue, base, "generated", lifetime),
    ).toBe(false);
    expect(draft(ownerValue).text).toBe("second");

    const current = useAppStore.getState().commitDraftSnapshot(ownerValue);
    expect(
      useAppStore.getState().applyCommitDraftText(ownerValue, current, "generated", lifetime),
    ).toBe(true);
    expect(draft(ownerValue).text).toBe("generated");
  });
});

describe("renderer-memory only", () => {
  it("never writes commit drafts to preferences or IPC", () => {
    const { bridge } = setup([tab("tab-a")], "tab-a");
    const prefsBefore = JSON.stringify(useAppStore.getState().prefs);
    const prefsSet = vi.spyOn(bridge.prefs, "set");
    const request = vi.spyOn(bridge.sessions, "request");

    const tabDraft = owner("tab-a", "/work/app");
    useAppStore.getState().writeCommitDraft(tabDraft, "local only");
    useAppStore.getState().setCommitDraftSelection(tabDraft, { start: 0, end: 5 });
    useAppStore
      .getState()
      .applyCommitDraftText(
        tabDraft,
        useAppStore.getState().commitDraftSnapshot(tabDraft),
        "generated",
        useAppStore.getState().captureDraftLifetime("tab-a"),
      );
    useAppStore.getState().writeCommitDraft(projectOwner("/work/app"), "fallback only");

    expect(JSON.stringify(useAppStore.getState().prefs)).toBe(prefsBefore);
    expect(useAppStore.getState().prefs.drafts).toEqual({});
    expect(prefsSet).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });
});
