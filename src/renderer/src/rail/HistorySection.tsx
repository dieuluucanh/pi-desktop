/**
 * The History section (commit-graph plan step 3).
 *
 * One revision-checked page of the graph history (30 rows), a *Load more* cursor
 * that appends only a matching revision, and a click that opens the commit's
 * diff in the shared viewer. A ref change while older pages are loaded restarts
 * at page one and says so; an inconclusive ref read is its own retry state,
 * never "no commits".
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { gitUnavailableMessage, type GitLogTracking } from "../../../shared/git";
import { useAppStore } from "../state/app-store";
import { CommitHistoryGraph } from "./CommitHistoryGraph";
import { CommitRow } from "./CommitRow";
import { graphRows } from "./history-graph";
import { historyKey } from "./history-view";
import { readFailureCopy } from "./changes-view";
import { RailBlockHeader } from "./RailBlockHeader";

export interface HistorySectionProps {
  projectPath: string;
}

/** How many commits the section loads per page (matches main's default). */
export const HISTORY_PAGE_SIZE = 30;

/** `refs/remotes/origin/main` → `origin/main`. */
function shortRef(refname: string): string {
  return refname.replace(/^refs\/(?:heads|remotes|tags)\//, "");
}

/** The tracking pair shown under the header, from exact ref identities. */
function trackingSummary(tracking: GitLogTracking): string {
  const branch = tracking.branchRef
    ? shortRef(tracking.branchRef)
    : tracking.headSha
      ? `detached at ${tracking.headSha.slice(0, 7)}`
      : "no commits";
  if (tracking.upstream.state === "none") return `${branch} · no upstream`;
  if (tracking.upstream.state === "gone") {
    return `${branch} → ${shortRef(tracking.upstream.refname)} (gone)`;
  }
  return `${branch} → ${shortRef(tracking.upstream.refname)}`;
}

export function HistorySection({ projectPath }: HistorySectionProps) {
  const snapshot = useAppStore((state) => state.git[projectPath]);
  const page = useAppStore((state) => state.gitLog[projectPath]);
  const loadGitLog = useAppStore((state) => state.loadGitLog);
  const refreshGit = useAppStore((state) => state.refreshGit);
  const openGitDiff = useAppStore((state) => state.openGitDiff);

  // The clock is captured once, in a lazy initializer: reading `Date.now()`
  // during render is impure, and a frozen "now" is the right behaviour anyway —
  // relative times should not jitter on every unrelated re-render. It sits above
  // the early returns so the hook order never changes.
  const [now] = useState(() => Date.now());
  // The watcher key whose page-one read this mount already asked for. It is a
  // ref (not state) so recording it does not schedule a second render; it is
  // written when the request starts and survives the one-shot restart and a
  // terminal failure, so the effect cannot relaunch it in a loop. Seeding it
  // from the stored page keeps a remount from re-reading a page it already has.
  const attemptedKey = useRef<string | null>(page?.key ?? null);

  const repo = snapshot?.repo;
  const key = historyKey(repo);
  const available = snapshot?.available === true;
  const entries = page?.entries;
  const graph = useMemo(() => graphRows(entries ?? []), [entries]);

  useEffect(() => {
    if (snapshot?.available !== true) return;
    if (key === null) {
      // An unknown revision must recover on the next verified poll even when the
      // recovered key equals the last good one, so forget the attempt here.
      attemptedKey.current = null;
      return;
    }
    if (attemptedKey.current === key) return;
    attemptedKey.current = key;
    void loadGitLog(projectPath, { key, auto: true });
  }, [snapshot?.available, key, projectPath, loadGitLog]);

  const unknownRefs = available && key === null;
  const retriableRead =
    snapshot !== undefined &&
    (snapshot.reason === "status_failed" || snapshot.reason === "timeout");
  const failure = readFailureCopy(snapshot, snapshot?.available ? undefined : snapshot?.reason);

  const retry = () => {
    if (available && key !== null) void loadGitLog(projectPath, { key });
    else void refreshGit(projectPath);
  };

  const rows = entries ?? [];
  const count =
    available && !unknownRefs && rows.length > 0
      ? `${rows.length}${page?.hasMore ? "+" : ""}`
      : undefined;
  const canLoadMore =
    available &&
    !unknownRefs &&
    page?.hasMore === true &&
    !page.loading &&
    !page.stale &&
    page.error === null;

  return (
    <div className="flex flex-col pb-2" data-testid="history-section">
      <RailBlockHeader
        title="Commit History"
        testId="history-header"
        {...(count === undefined ? {} : { count, countTestId: "history-count" })}
        {...(available || retriableRead
          ? {
              onRefresh: retry,
              refreshLabel: "Refresh commit history",
            }
          : {})}
      />

      {page?.tracking ? (
        <p
          className="min-w-0 truncate px-3 pt-1 text-[10px] text-ink-faint"
          data-testid="history-tracking"
          title={trackingSummary(page.tracking)}
        >
          {trackingSummary(page.tracking)}
        </p>
      ) : null}

      {page?.restarted ? (
        <p
          className="px-3 pt-1 text-[10px] text-warn"
          data-testid="history-restarted"
          role="status"
        >
          History restarted after refs changed
        </p>
      ) : null}

      {unknownRefs ? (
        <div className="px-3 py-2 text-[11px] text-ink-faint" data-testid="history-unknown">
          <p>Could not verify history refs. The commit list may be unchanged.</p>
          <button type="button" className="mt-1 underline hover:text-ink" onClick={retry}>
            Try again
          </button>
        </div>
      ) : null}

      {page?.stale ? (
        <p className="px-3 py-1 text-[11px] text-warn" data-testid="history-stale" role="status">
          History may be out of date.{" "}
          <button type="button" className="underline hover:text-ink" onClick={retry}>
            Retry
          </button>
        </p>
      ) : null}

      {page?.error && rows.length > 0 ? (
        <p className="px-3 py-1 text-[11px] text-warn" data-testid="history-error" role="status">
          {page.error}{" "}
          <button type="button" className="underline hover:text-ink" onClick={retry}>
            Retry
          </button>
        </p>
      ) : null}

      {snapshot === undefined ? (
        <p className="px-3 py-2 text-[11px] text-ink-faint" data-testid="history-empty">
          Loading commit history…
        </p>
      ) : !available ? (
        <div className="px-3 py-2 text-[11px] text-ink-faint" data-testid="history-empty">
          <p>{failure?.body ?? gitUnavailableMessage(snapshot.reason ?? "not_a_repo")}</p>
          {failure?.fix ? <p className="mt-1">{failure.fix}</p> : null}
          {retriableRead ? (
            <button
              type="button"
              className="mt-1 underline hover:text-ink"
              data-testid="history-retry"
              onClick={() => void refreshGit(projectPath)}
            >
              Try again
            </button>
          ) : null}
        </div>
      ) : rows.length === 0 ? (
        unknownRefs ? null : (
          <p className="px-3 py-2 text-[11px] text-ink-faint" data-testid="history-empty">
            {page === undefined || page.loading
              ? "Loading commits…"
              : (page.error ?? "No commits yet.")}
          </p>
        )
      ) : (
        <div className="relative" data-testid="history-graph-layer">
          <ul className="flex flex-col">
            {rows.map((entry, index) => (
              <CommitRow
                key={entry.sha}
                entry={entry}
                tracking={page?.tracking ?? null}
                remotes={repo?.remotes ?? []}
                graph={graph[index]!}
                now={now}
                onOpen={(sha) => void openGitDiff(projectPath, { commit: sha })}
              />
            ))}
          </ul>
          {/* One SVG for the whole list, painted after the rows so it stays
              visible over their hover background. It is absolutely positioned
              and pointer-transparent, so the gutter is a hit-test hole and the
              row stays the only focus target. It must stay a *sibling* of the
              list: a positioned list would make every `sr-only` chip label a
              scroll-overflow contributor at the narrow rail floor. */}
          <CommitHistoryGraph rows={graph} entries={rows} tracking={page?.tracking ?? null} />
        </div>
      )}

      {canLoadMore ? (
        <button
          type="button"
          className="mx-3 mt-1 self-start text-[11px] text-ink-faint underline hover:text-ink"
          disabled={page?.loading}
          onClick={() => void loadGitLog(projectPath, { more: true })}
        >
          {page?.loading ? "Loading…" : `Load ${HISTORY_PAGE_SIZE} more`}
        </button>
      ) : null}
    </div>
  );
}
