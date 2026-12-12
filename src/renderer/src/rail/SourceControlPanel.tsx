/**
 * The Source Control menu body.
 *
 * Three vertically stacked blocks, VS Code's shape, each owning its own scroll
 * container and separated by a draggable splitter:
 *
 * ```text
 *  ┌ source-control-block ─────────────┐  branch row · commit composer · stashes
 *  ├──────── rail-splitter-top ────────┤
 *  ├ changes-block ────────────────────┤  Staged Changes / Changes (both pinned)
 *  ├──────── rail-splitter-middle ─────┤
 *  └ history-block ────────────────────┘  commit log
 * ```
 *
 * Each block's own header is pinned at `top-0`; inside the Changes block the two
 * group headers pin at `top-7`, directly under it, so "Staged Changes" and
 * "Changes" stay visible while their files scroll.
 *
 * Why three blocks rather than one pinned header over one scroller (the previous
 * composition): a long change list pushed the history off the bottom, so
 * scrolling to a commit scrolled the changed files away. Independent scrollers
 * mean neither list can evict the other, and the two splitters let the user say
 * which one they are working in.
 *
 * Two rules this file exists to hold:
 *
 *  - **`scroll: "self"`.** The body declares it to the rail host (see
 *    `SessionView`), because a host-level scroll container would carry the
 *    composer away with the lists.
 *  - **A render-time clamp is never persisted** (plan D2). The split is rendered
 *    through `railSplitFractions`, which clamps for display; only an explicit
 *    gesture — a drag released, a key pressed, a double-click — calls
 *    `setRailSplit`.
 *
 * Each block also remembers its own scroll offset per folder in memory, through
 * `useScrollMemory` (2026-11-25 rail scroll plan step 6). The `ready` gate is
 * the folder's git snapshot for the first two blocks and its commit-log page for
 * the third: a block showing "loading" has no list to measure, so the save side
 * stays silent until the real content arrives. Restores are independent, so
 * switching folders cannot carry one project's offset into another's block.
 */

import { useRef, useState } from "react";
import { DEFAULT_RAIL_SPLIT, type RailSplitPrefs } from "../../../shared/rail";
import { sameFolder } from "../../../shared/rail-scope";
import { useAppStore } from "../state/app-store";
import { resolveCommitDraftOwner, type CommitDraftOwner } from "../state/commit-draft";
import { BlockSplitter } from "./BlockSplitter";
import { ChangesSection } from "./ChangesSection";
import { operationNotice } from "./changes-view";
import { CommitBox } from "./CommitBox";
import { GitBranchRow, GitSyncNote, GitSyncStatus, StashList } from "./GitSection";
import { HistorySection } from "./HistorySection";
import { blockFlex, blockTestId } from "./source-control-view";
import { useScrollMemory } from "./use-scroll-memory";

export interface SourceControlPanelProps {
  /** The folder this panel is showing (a tab's cwd). */
  projectPath: string;
}

/** The identity a box is keyed by: one draft per tab (or the fallback). */
function commitOwnerKey(owner: CommitDraftOwner): string {
  return owner.kind === "tab" ? `tab:${owner.tabId}` : "project";
}

/**
 * The composer-only boundary. It renders no DOM of its own, so the box remains
 * the direct sibling of the branch/sync rows and Stashes. The host keys it by
 * destination (a different draft bucket), and the box inside it is keyed by
 * owner, so a tab switch remounts dialogs, identity consent, amend and local
 * busy state while the stored message and selection survive.
 */
function CommitComposer({ projectPath, owner }: { projectPath: string; owner: CommitDraftOwner }) {
  return <CommitBox key={commitOwnerKey(owner)} projectPath={projectPath} owner={owner} />;
}

export function SourceControlPanel({ projectPath }: SourceControlPanelProps) {
  const split = useAppStore((state) => state.prefs.rail.split);
  const setRailSplit = useAppStore((state) => state.setRailSplit);
  const tabs = useAppStore((state) => state.tabs);
  const activeTabId = useAppStore((state) => state.activeTabId);
  // Narrow selectors: a snapshot or log page for another folder must not
  // re-render this panel, and `undefined` is the one true "loading" state.
  const snapshot = useAppStore((state) => state.git[projectPath]);
  const logPage = useAppStore((state) => state.gitLog[projectPath]);
  // One notice for the displayed project, above the branch row. Healthy
  // snapshots have `operation: null` and render nothing at all.
  const operation = snapshot?.available ? (snapshot.repo?.operation ?? null) : null;
  const notice = operationNotice(operation);

  // The rail stays project-first; the commit box is the only part that follows
  // the tab. A non-web tab with a known cwd that disagrees with the rail's
  // folder must not show a fallback draft (it would be another project's work),
  // and a selected id that has not resolved yet is not a selection to act on.
  const activeTab =
    activeTabId === null ? null : (tabs.find((tab) => tab.id === activeTabId) ?? null);
  const unresolvedSelection = activeTabId !== null && activeTab === null;
  const folderMismatch =
    activeTab !== null &&
    activeTab.kind !== "web" &&
    activeTab.cwd.trim().length > 0 &&
    !sameFolder(activeTab.cwd, projectPath);
  const commitOwner =
    unresolvedSelection || folderMismatch
      ? null
      : resolveCommitDraftOwner({ folder: projectPath, activeTabId: activeTab?.id ?? null });

  const sourceControlScroll = useScrollMemory({
    key: `source-control:${projectPath}`,
    ready: snapshot !== undefined,
  });
  const changesScroll = useScrollMemory({
    key: `changes:${projectPath}`,
    ready: snapshot !== undefined,
  });
  const historyScroll = useScrollMemory({
    key: `history:${projectPath}`,
    ready: logPage !== undefined,
  });

  // The drag math needs the body's real height, which only the DOM knows.
  const bodyRef = useRef<HTMLDivElement | null>(null);
  // While a splitter is dragged, the blocks render from this preview instead of
  // the persisted split. The store is written once on release (D2).
  const [previewSplit, setPreviewSplit] = useState<RailSplitPrefs | null>(null);
  const shownSplit = previewSplit ?? split;
  const flex = blockFlex(shownSplit);

  return (
    <div ref={bodyRef} className="flex min-h-0 flex-1 flex-col" data-testid="source-control-panel">
      {/* Block 1: where am I, what am I committing, how do I move it. */}
      <div
        ref={sourceControlScroll}
        className="flex min-h-0 flex-col overflow-y-auto"
        style={{ flex: flex[0] }}
        data-testid={blockTestId("source-control")}
      >
        {notice ? (
          <div
            className="mx-3 mt-2 rounded-sm border border-warn/40 bg-warn/10 px-2 py-1 text-[11px] text-warn"
            role="status"
            data-testid="git-operation-notice"
          >
            <p className="font-medium">{notice.title}</p>
            <p className="mt-0.5 text-ink-muted">{notice.body}</p>
          </div>
        ) : null}
        <GitBranchRow projectPath={projectPath} />
        <GitSyncStatus projectPath={projectPath} />
        <GitSyncNote projectPath={projectPath} />
        {commitOwner ? (
          <CommitComposer
            key={`commit:${commitOwner.destination}`}
            projectPath={projectPath}
            owner={commitOwner}
          />
        ) : null}
        {/* No divider here: spacing alone separates the commit button from Stashes. */}
        <StashList projectPath={projectPath} />
      </div>

      <BlockSplitter
        edge="top"
        split={split}
        containerRef={bodyRef}
        label="Resize Source Control and Changes"
        onChange={(next) => {
          setPreviewSplit(null);
          setRailSplit(next);
        }}
        onPreview={setPreviewSplit}
        onReset={() => {
          setPreviewSplit(null);
          setRailSplit(DEFAULT_RAIL_SPLIT);
        }}
      />

      {/* Block 2: the working tree. */}
      <div
        ref={changesScroll}
        className="min-h-0 overflow-y-auto"
        style={{ flex: flex[1] }}
        data-testid={blockTestId("changes")}
      >
        <ChangesSection projectPath={projectPath} />
      </div>

      <BlockSplitter
        edge="middle"
        split={split}
        containerRef={bodyRef}
        label="Resize Changes and Commit History"
        onChange={(next) => {
          setPreviewSplit(null);
          setRailSplit(next);
        }}
        onPreview={setPreviewSplit}
        onReset={() => {
          setPreviewSplit(null);
          setRailSplit(DEFAULT_RAIL_SPLIT);
        }}
      />

      {/* Block 3: the log. */}
      <div
        ref={historyScroll}
        className="min-h-0 overflow-y-auto"
        style={{ flex: flex[2] }}
        data-testid={blockTestId("history")}
      >
        <HistorySection projectPath={projectPath} />
      </div>
    </div>
  );
}
