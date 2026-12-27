# Source control and folder checkpoints

**Plan:** `2026-10-27-git-source-control-and-checkpoints`. Two features share one
right rail and two pure engines; this document is the architecture reference for
both. The user-facing guide is [`../guide/git-and-checkpoints.md`](../guide/git-and-checkpoints.md).

## The two engines

| Module               | Job                                                                                                       | Depends on                                                                                |
| -------------------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `src/git/**`         | Read a repository (`repo`, `status`, `diff`) and run one validated action from a closed union (`service`) | an injected `GitRunner`, a per-work-tree `GitMetadataProbe`, and an untracked-file reader |
| `src/checkpoints/**` | Snapshot an arbitrary folder into a **shadow** repository, list/restore/prune it                          | an injected `GitRunner`, a `CheckpointFs`, a `CheckpointTrash`                            |

Neither imports `electron` (`tests/architecture/no-electron-in-core.test.ts` adds
both to `CORE_DIRS`), neither reads `node:fs` directly (the Node adapters live in
`src/git/runner.ts` and `src/checkpoints/fs.ts`), and neither is allowed to throw
across the IPC boundary: a failure is a **value** with a code and a fix sentence.
The per-work-tree metadata probe is a port in exactly that sense: `probeOperation`
asks only for `"file" | "directory" | "other" | null`, and `src/main/index.ts`
implements it with `stat`. The engine itself still never reads the filesystem.

Two services sit above them in main and are equally Electron-free, because
everything platform-shaped arrives as a port:

| Service                          | Ports it needs                                                           |
| -------------------------------- | ------------------------------------------------------------------------ |
| `src/main/git-service.ts`        | `isFocused()` — polling pauses while the window is unfocused             |
| `src/main/checkpoint-service.ts` | `attachedPanes()`, `tabs()`, `safeMode()`, `fingerprint()`, `onChange()` |

`src/main/index.ts` is the only place those ports are implemented
(`BrowserWindow.isFocused`, the live Office registry, the tab table,
`window-all-closed` teardown).

## Reading `git status`

The rail asks git for **`status --porcelain=v2 --branch -z --untracked-files=all`**
(plus `--ignore-submodules=dirty`). `-uall` is not an optimisation detail: git's
default `-unormal` collapses every untracked directory into one `? <dir>/`
record, and a trailing-slash path is refused by `isSafeRepoPath` (an empty final
segment), so a file an agent just created in a brand-new folder would disappear
before the renderer saw it. VS Code passes `-uall` for the same reason. A
remaining `? <path>/` record can only be a **nested repository** (git refuses to
descend into another repository); `parseStatus` skips it deliberately. This app
does not discover nested repositories, so listing a non-diffable folder row that
stages a gitlink would be worse than leaving it to the Explorer.

The snapshot is capped at `MAX_STATUS_PATHS` (2 000) with `truncated: true`, and
the Changes block says so instead of pretending the list is complete. The status
read has its own **10 s budget** (`GIT_STATUS_READ_TIMEOUT_MS`); the cheap
`rev-parse`/config/stash probes keep their 2 s budget. A read that times out is
reported as `GitUnavailableReason: "timeout"` — never as `not_a_repo` — so the
empty state says _Git did not answer_ and does **not** offer _Initialize
repository_ to a folder that is already a repository.

**An untracked file's diff is synthesised.** `git diff` has no index side for it,
so `src/git/untracked.ts` reads the work-tree bytes through the editor's own
`readWorkspaceContent` (realpath containment, the 2 MB `MAX_DIFF_BYTES` product
cap, UTF-8 BOM stripping, and binary/UTF-16 detection all live there once) and
builds one all-added file section: header `-0,0 +1,N`, every line an `add`, a
trailing `\ No newline at end of file` when the file has none, and no
`patchOldPath`/`patchNewPath`. Binary files become one honest "binary" row;
an oversized file becomes the viewer's existing too-large notice. No hunk
staging is offered for an untracked file: a partial new file is not a sound index
state, so staging is whole-file from the Changes row. The engine only sees the
read through the injected `readUntrackedFile` port (`src/main/index.ts` wires the
shared `createNodeWorkspaceIo`), so `src/git/**` stays filesystem-free.

The staged, changed and conflict groups are each rendered in **path order**
(`orderFiles` in `rail/changes-view.ts`), not git's order. Sorting is a view
decision: the engine stays faithful to git's output, while the rail matches
VS Code's SCM list and stops untracked files from being appended below a long
list of modifications.

## Reading during an operation

Repository discovery and operation detection are separate. `readRepo()` resolves
the layout and identity unconditionally; it no longer rejects a repository
because a marker exists. The per-work-tree Git directory comes from
`git rev-parse --absolute-git-dir` (with a checked `--git-dir` fallback resolved
against the invocation directory for an old binary). Pi Desktop never guesses
`<root>/.git` and never reads markers from the common Git directory, because a
linked worktree keeps its markers elsewhere.

`probeOperation()` then stats the fixed per-work-tree markers through the
injected `GitMetadataProbe` — one `stat` each, no git subprocesses — in this
precedence order:

| Marker             | `GitRepoOperation` | Why it is checked there                                      |
| ------------------ | ------------------ | ------------------------------------------------------------ |
| `rebase-merge/`    | `rebase`           | a rebase may also leave a nested MERGE_HEAD/CHERRY_PICK_HEAD |
| `rebase-apply/`    | `rebase-apply`     | also covers `git am`                                         |
| `MERGE_HEAD`       | `merge`            |                                                              |
| `CHERRY_PICK_HEAD` | `cherry-pick`      |                                                              |
| `REVERT_HEAD`      | `revert`           |                                                              |
| `sequencer/todo`   | `sequencer`        | a multi-commit pick/revert between individual commits        |

A bare `sequencer/` directory, `AUTO_MERGE`, `REBASE_HEAD`, bisect files and
lock files are **not** operations. `null` is verified absence; `unknown` means
the Git directory or a marker could not be checked, and is never reported as a
merge. The snapshot carries `repo.operation` (`GitRepoOperation | null`), and
`sanitizeRepoInfo` keeps a valid enum value or explicit `null`, mapping anything
else to `unknown`.

**Reads stay independent of the markers.** Status, stashes, branch, log, normal
diffs, HEAD message and commit context do not consult `repo.operation`; a merge,
rebase, cherry-pick or revert therefore shows a readable rail. A repository that
is discoverable but whose `git status` fails for another reason gets
`reason: "status_failed"` with the classified `statusError` — never
`not_a_repo`, and never an Init button.

**Writes are refused by one engine guard.** `service.action()` probes operation
state freshly _inside_ the canonical repo-root write queue, before dispatch and
before any checkpoint hook, and refuses the whole action union with
`operation_in_progress` (a confirmed marker) or `operation_check_failed`
(`unknown`). Both are recoverable: finish or abort in a terminal, or check
repository access and refresh. Destructive actions that separate the guard from
the write (safety snapshot, membership preflight, the push retry, each
checkout/clean) recheck before proceeding. The renderer disables the same entry points,
but the engine guard is authoritative for a stale view or a direct IPC request.
This orders Pi Desktop's own writes only: Git's required locks still apply, and
the app does not claim to eliminate a race with a terminal process.

**Optional locks are off.** The runner exports `GIT_OPTIONAL_LOCKS=0`, so a read
normally does not need `index.lock`; on Git 2.15+ a status read stays usable
while another process holds one. A read that genuinely fails is still reported
as `status_failed` (with `index_locked` when Git says so), never as a clean
tree. A mutation that needs the lock fails with `index_locked`, and the app
never removes a lock it did not create.

## Unmerged paths and their diffs

`git status --porcelain=v2` reports an unmerged path as a `u` record. `parseStatus`
routes those records out of `staged`/`changed` into `conflicts: GitFileEntry[]`
and counts each one once in `totalChanged`; `conflictCount` is the
pre-truncation count, so a conflict beyond the display cap still blocks a commit
and never reads as clean. `worktreeMissing` comes from the `<mW>` field
(`000000`), which suppresses _Open file_ for a deletion. `sanitizeGitSnapshot`
caps and re-sanitizes the list and keeps `conflictCount >= conflicts.length`.

Conflicts are not ordinary stage targets. `stage-conflict` is a separate action
with one path, validated by `isSafeRepoPath`; the renderer asks for confirmation
that it stages the file's current contents **or records its deletion**, and the
service re-reads `git ls-files --unmerged` for that exact literal path and
verifies operation absence before `git add`. Ordinary stage/unstage/discard,
hunks and commits refuse an unmerged target. There is no ours/theirs control and
no merge editor.

`git diff` has no ordinary unified output for an unmerged path (it prints a
combined `diff --cc` section or a `* Unmerged path` line). The service probes the
live unmerged index for staged/working reads and answers with
`conflicted: true`, `conflictedPaths` (bounded, display-safe) and a fixed
`conflictMessage`; a targeted conflict has no hunks, and an aggregate read keeps
every readable regular file and names the paths it could not show. Historical
diffs are not probed, so the same path read from a commit stays ordinary.

## Never touch the project's `.git`

A checkpoint is a commit in a **bare repository under the Pi profile**:

```text
<profileDir>/checkpoints/<basename>-<8 hex>/     a bare git repo
<profileDir>/checkpoints/config.json             the projected settings
```

Every invocation is `git --git-dir=<shadow> --work-tree=<project> …`, so:

- a folder **with no repository at all** can be checkpointed (an Office folder, a
  pile of images) — there is no `.gitignore` to read and nothing to initialise;
- a folder **with** a repository is never written to by this feature: no index, no
  ref, no `info/exclude`, no hook.

`info/exclude` in the shadow repo carries the defaults — `~$*` (Office lock
files), `.~lock.*#`, `node_modules/`, `dist/`, `.DS_Store`, `*.tmp` — plus the
user's extra patterns from Settings. A non-git folder has no ignore file, so
without these a Word lock file would create a new "change" every snapshot.

### The work-tree sidecar

The shadow repo holds a `pi-work-tree` file naming the folder it snapshots. A
profile copied to another machine, or a folder renamed, would otherwise let a
restore check one project's commits out over another's files. `ensure()` refuses
to snapshot or restore when the sidecar disagrees with the folder, and the rail
states that reason (`work_tree_mismatch`) rather than showing an empty timeline.

## The private-index recipe

Two sessions in the same project snapshot the same shadow repo. A shared
`.git/index` would race, and a lock-and-wait would serialise the whole app, so a
snapshot never uses `git commit`:

```text
GIT_INDEX_FILE=<shadow>/pi-index-<token>
  read-tree <parent>                        (seed the index from the last commit)
  add -A --pathspec-from-file=- --pathspec-file-nul < <bounded scan>
  write-tree                                → tree sha
  commit-tree <tree> [-p <parent>] -m <metadata>
  update-ref refs/heads/main <new> <old>    (compare-and-swap)
```

`--pathspec-file-nul` keeps a path with a space, a quote or a newline intact;
the scan is bounded, so a 200k-file folder degrades instead of hanging.

**On CAS loss, the retry rebuilds.** Replaying `update-ref` with the same old
value cannot succeed, and a commit built against the stale parent would drop the
winner's tree. The retry re-reads the ref and re-commits the _same_ tree against
the new parent.

"Nothing changed" is decided by comparing the new tree with the parent's, never
from a commit exit code — a no-op commit is worse than no commit, because it
makes the timeline lie about how many snapshots exist.

## `git log` is the manifest

Each commit's message is a one-line JSON header:

```json
{
  "v": 1,
  "id": "<tree sha>",
  "kind": "run|manual|pre-op|pre-restore",
  "label": "…",
  "entryId": "…",
  "sessionId": "…",
  "files": 12,
  "skipped": 0,
  "note": null
}
```

That is what makes two writers safe: the host-side extension (run snapshots) and
main (manual, pre-op, pre-restore) append to the same log and both read it the
same way. `decodeCommitMetadata` returns `null` for anything that is not our
header, so a foreign commit, or a future format, is **skipped** rather than
crashing the timeline.

## Restore is never destructive

Restoring overwrites the working tree. Zed's issue #28676 is the cautionary
tale — a checkpoint restore with no undo of the undo. Three rules prevent it:

1. **A `pre-restore` snapshot is taken first**, and a restore whose safety
   snapshot fails is **aborted**. The rail receives that ref and turns it into a
   one-click **Undo restore**.
2. **A preview is mandatory.** The dialog groups _Will change_ / _Will be
   removed_ / _Untouched but open in Office_ before anything is written.
3. **Removing added files is opt-in.** Off by default, and when it is on, the
   files go to the OS trash (`shell.trashItem` through the injected port), never
   a bare delete.

`removeAdded` and `checkout-index` report **per-file** failures — a `.docx` held
open by Word cannot be written — and the restore continues, naming what it could
not do.

## Prune, and the suffix invariant

Three limits, oldest first: `maxPerSession` (default 100), `retentionDays`
(30) and `maxBytesPerProject` (2 GB). The newest checkpoint is never dropped,
even when it alone exceeds the budget.

`planPrune` orders candidates by `createdAt` **and then by log position**.
`createdAt` comes from git's `%ct`, which has one-second resolution, and a burst
of runs easily lands two snapshots in the same second — sorting on the timestamp
alone would then be free to drop the newest one. The log position is the real
chronology, so the store passes it.

The sweep itself runs **in the background** at `session_start`: it is a 30-day
maintenance pass, so awaiting its directory walk (and a `git log` per shadow
repo) would put retention on the critical path of every open
(2026-11-07 host-singleton plan). `store.ensure(cwd)` stays awaited — the
git-missing notice and the first snapshot depend on it.

Because the retained set is always a **suffix** of the log, dropping the oldest
commits needs nothing but moving the branch tip to the newest retained commit
(compare-and-swap, retried once on loss). Reachability then ends at that tip, and
`git gc --prune=now` reclaims the bytes. There is no `git replace` and no history
rewriting.

## Capture triggers

| Trigger       | Who                                             | When                                                                                                                                                       |
| ------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `run`         | the checkpoint extension, inside the agent loop | once per user prompt at Pi's `input` event (steer/follow-up included), before the prompt is processed; a Pi <1.4 host falls back to the first `turn_start` |
| `manual`      | the rail's _Snapshot now_                       | on click                                                                                                                                                   |
| `pre-op`      | the git engine's `preOpSnapshot` port           | immediately before a discard or a branch switch; a failure aborts the action                                                                               |
| `pre-restore` | the checkpoint service                          | immediately before a restore, or a `/checkpoint`                                                                                                           |
| idle scan     | `src/main/checkpoint-service.ts`                | while an Office pane is attached, **in the live bridge owner's folder**, that folder is idle, its fingerprint changed, and `scanIntervalMs` has elapsed    |

The idle scan exists because a tool hook cannot see Word save a document. Its
fingerprint is a bounded `stat` walk (count, max mtime, total bytes), not a
content hash: noticing the change must cost milliseconds on a 40 MB `.docx`.

**Its target is the live bridge owner's folder only** (`officeHostProjectPath`,
wired in `src/main/index.ts` from `/health.owner.sessionId`, with the old
`office` tab as a 0.5.x fallback). The bridge
publishes a document name and a `url_sha256:` id, never a path, so there is no
honest way to attribute a save to an arbitrary project. Scanning every folder the
rail had ever looked at meant that opening one workbook started collecting
"Office documents changed" checkpoints in unrelated projects. A folder is scanned
only when the host works in it _and_ the rail has asked about it (`interested`);
manual, pre-op and run snapshots are unaffected because their caller scopes them.

## The Source Control menu's three blocks

The menu body is three vertically stacked blocks, VS Code's shape, each owning
its own `overflow-y-auto`:

```text
┌ source-control-block   branch row · commit composer · collapsible Stashes
├─────────────── rail-splitter-top
├ changes-block          [pinned] Changes · [pinned] Staged Changes / Changes
├─────────────── rail-splitter-middle
└ history-block          [pinned] Commit History · the log
```

Three scrollers instead of one pinned header over one list, because a long change
list used to push the commit log off the bottom — scrolling to a commit scrolled
the changed files away. Neither list can now evict the other.

**Each block remembers its scroll position per folder** (2026-11-25 transcript/
rail plan step 6). The memory is in-process only, keyed `block:folder` in an LRU
map bounded to 50 entries: it survives remounts (a menu or view switch) but is
deliberately not persisted across launches. A block never writes its offset
while it is showing its loading/empty state — a block with no list would save a
clamped `0` over the offset it is about to restore — and a wheel, pointer or key
gesture cancels any pending restore, so the reader always wins.

**Block headers are pinned** (2026-10-30 rail-headers plan). Each block's header
is the first child of its scroller, `sticky top-0` with an opaque `bg-surface`
and a `border-b` hairline, so the block's name, count and its one block-wide
control (_Refresh_) stay visible while the list scrolls. Both blocks render the
same `RailBlockHeader` primitive — two hand-rolled sticky headers would drift —
and `tests/architecture/rail-ownership.test.ts` keeps the rule in one place.
The header sits **outside** the `gap-1` column that holds the rows: a gap on the
scroll container would leave a transparent strip travelling under the header.

**Changes group headers are pinned too** (2026-10-30 copy/composer/theme/zoom
plan, amending the rail-headers plan's D2). `RailBlockHeader` is a fixed `h-7`
(28 px); the `Staged Changes` and `Changes` rows are `sticky top-7 z-[9]` with
the same opaque surface, so they pin directly under the block header while
their own group is in view. Both groups share the offset: scrolling into
_Changes_ lets its header replace _Staged Changes_ at the same position, the
way VS Code's sections behave. Collapsing a group leaves its header pinned.

**The Commit History block always has its header**, including when git is
unavailable: it then explains the state (`gitUnavailableMessage`) instead of
rendering nothing, because a titled block that vanishes is the same bug class as
a vanishing menu.

**Sizing** is two persisted fractions (`prefs.rail.split = { top, middle }`,
History being the remainder) so they always sum to 1. A drag calls
`railSplitWithDelta` from `src/shared/rail.ts`, which takes the container height
as an argument — jsdom has no layout, so the arithmetic is a node test rather
than a DOM one. Each boundary moves only its two neighbours: the top splitter
trades height between Source Control and Changes with History fixed, and the
middle splitter trades between Changes and History with Source Control fixed.

**Floors.** Every block may be at least `MIN_BLOCK_PX` (80 px) and at least
`MIN_SPLIT_FRACTION` (15 %) of the body. A panel shorter than three floors cannot
honour them; every block still scrolls internally, so content stays reachable
even at its floor, and `clampRailSplit` never produces a negative remainder.

**A render-time clamp is never written back.** The displayed split is clamped
against the height measured _now_, which differs per window size; persisting that
would silently rewrite the user's preference whenever the window was small. Only
an explicit gesture writes — a drag commits once on `pointerup` (never per
pixel), a keyboard nudge once per key, and `Home`/`End` go to the floors.

**Collapse** lives where it is cheap, not at block level: the `Staged Changes` /
`Changes` headers and the `Stashes` header each own an `aria-expanded` toggle
(`prefs.rail.collapsed`), with the group action as a **sibling** button so
_Stage all_ never doubles as a fold. Stashes start collapsed — three stashes used
to cost four rows in a column that also has to show changed files — while
_Stash changes_ stays outside the fold, because stashing is what you do while
looking at a change.

**Rows act where they read.** Clicking a row's path opens the diff for the side
that group represents: the index side under _Staged Changes_, the work tree under
_Changes_, and the synthesised full-file addition for an untracked file. The
hover actions are _Open file_, _Stage_/_Unstage_, and _Discard_. _Open file_ is
hidden for a `deleted` path, because there is no work-tree file to open;
_Discard_ is hidden on a staged-only row, because the service's revert has no
work-tree edit to undo. Tracked discard uses `git checkout --`. Untracked discard
requires an explicit permanent-deletion confirmation and uses one narrowly
scoped `git clean -f -- :(literal)<path>` per file, never a broad clean. A pre-op
checkpoint is taken first, and the existing conflict/operation guards are
rechecked before each write. The rows are rendered in path order (`orderFiles`),
not git's order, so a newly created file cannot sink below a long list of
modifications.

## Network actions: one status, one toast

`fetch`/`pull`/`push` are the only actions with a visible lifecycle. The
renderer keeps `gitSync[folder]` (`running` → `ok`/`error`, plus the exact
`GitAction` so _Retry_ replays it) and `gitErrors[folder]`; both are keyed by
folder and bounded like the snapshot map. `runGitAction` writes `running` before
the IPC call, dedupes a second click on the same folder through a module-level
in-flight map (the engine already serialises, but two clicks used to mean two
pushes), and writes the terminal state plus a `sonner` toast. The rail renders
that state in the sync row (`GitSyncStatus`), so the outcome is at the click
site; the Changes block's banner remains the panel-wide record. An `ok` line is
transient: `GitSyncStatus` hides it after `GIT_SYNC_SUCCESS_HIDE_MS` (4 s),
measured from `GitSyncState.at`, so a rail reopened later does not restart the
window. An `error` line stays until dismissed or retried. A timed-out child
is classified as `timeout` (with the duration in the message) instead of
`unknown`/"git exited with code 1": `failed(result: GitResult)` is the one
constructor, so `timedOut` cannot be dropped by a call site again. When a
`--set-upstream` retry fails, the retry's own stderr is what gets classified and
reported — repeating `no_upstream` would tell the user to do what just failed.

## Writes are direct (2026-11-01)

There is no session-wide write-consent gate. `runGitAction` is the one write
entry point, and the rail's buttons call it directly: staging, unstaging,
committing, stashing, branch creation/switching and hunk staging all act on the
click. The earlier `GitConsentDialog`/`gitConsentGranted` pair was renderer-only
and session-only anyway — the IPC handler never checked it — so it added a
prompt without adding a boundary.

Destructive actions own their confirmation instead. `Discard` uses the shared
`ConfirmDialog` and names the file; an untracked discard explicitly asks for
permanent deletion, while `Drop` in the stash list asks before
deleting the entry; a branch switch with a dirty tree asks first; and the
identity form keeps its explicit `.git/config` checkbox. Network verbs were
already outside the old gate and remain explicit, target-named buttons.

## History freshness and paging

A log page is keyed to the repository's whole ref state, not just HEAD:
`historyKey = repo.historyRefsKey`, an opaque digest over every name, tip and
symbolic target under `refs/heads`, `refs/remotes` and `refs/tags`, plus HEAD's
exact identity and the active branch's configured upstream. `readHistoryRefs`
(`src/git/history-refs.ts`) produces it during a snapshot; it is `null` when the
inventory is inconclusive (timeout, failure or a truncated buffer), and History
renders that as a retry state rather than "no commits". The ref probe uses the
same 10 s status-read budget and the runner's 16 MiB cap, with compact records.
The field is optional on `GitRepoInfo`; the sanitizer normalizes an absent or
invalid key to `null`, and the push signature includes it so a ref-only move
reaches the renderer. `historyKey()` in `history-view.ts` reads that field.

The History section compares that key with `GitLogPage.key` and reloads page one
when it differs; `seq` increments per request and a response whose `seq` was
superseded is dropped, so a slow read cannot overwrite a newer state or a manual
refresh. The key excludes `fetchedAt` and the stash list, so ordinary polls do
not refetch the log.

Paging is revision-checked. `readGraphLog` (`src/git/graph-log.ts`) walks every
non-symbolic local and remote branch tip plus a detached HEAD, deduplicated and
fed to `git log --stdin` in `--topo-order`. A page carries an opaque `revision`
(a digest over the ref key, canonical root, work-tree Git directory and optional
path). A continuation sends `skip`, `revision` and the last loaded `anchor`; the
reader re-reads refs before and after the log, verifies the anchor row with a
one-row overlap, and returns `{ kind: "changed" }` rather than mixing two
histories. A page also returns `hasMore` from a one-row lookahead and the exact
`tracking` pair (HEAD, branch ref, upstream as `none`/`gone`/`resolved`). A
verified empty tip set returns a successful empty page without invoking
`git log`, because empty stdin falls back to HEAD. Timeouts, truncation and
malformed output are retryable errors, never end-of-history.

On `changed`, the store retries page one once inside the same sequence fence and
sets `restarted` when older pages were discarded; a second change becomes a
retryable error. A failed read keeps the last good rows, marks them `stale`, and
disables continuity. An unknown `historyRefsKey` clears the attempted-key marker
so the next verified poll reloads automatically, even if the recovered key
equals the old one.

## History graph and tracking cues

The graph gutter is pure layout (`src/renderer/src/rail/history-graph.ts`): rows
arrive in Git's order, lanes wait for a target sha, the first parent continues in
place, extra parents fan out, and lanes only join when the target is the same.
Every row reports the segments that leave its centre for the next row's centre,
so a lane that does not change slot is one straight stroke through both row
centres instead of two half-cells. A fan-out/join is a single full-interval cubic
with vertical endpoint tangents; coincident endpoints are continuous, and
disconnected runs are never bridged while grouping paths. It reserves four
visible lanes plus one overflow rail so resizing or paging does not move the
commit column; lanes past the budget collapse onto the overflow rail as a dashed
neutral indicator and are named in the row's accessible text and the hover card.
The open end below the last loaded row is a short dashed tail, not a line into an
invented parent. Because layout is recomputed from the accumulated rows,
appending a page leaves every earlier dot, colour and completed interval
byte-identical; only the old bottom tails resolve into full intervals and
`continuesBelow`/`parentBelow` can settle.

`CommitHistoryGraph.tsx` draws one SVG for the whole list, sized from the shared
geometry exports (`GRAPH_ROW_HEIGHT`, `GRAPH_GUTTER_WIDTH`, `GRAPH_ROW_INSET`,
`laneX`) that the row uses for its height, padding and gutter spacer, so the
viewBox is never rescaled and dots stay on row centres at any zoom. Paths paint
before markers. Four lane tokens in `tokens.css` (`--color-graph-lane-1..4`) give
each visible lane its own hue; an ordinary dot shares its lane's colour, and the
`HEAD` dot keeps the accent fill while the resolved upstream tip keeps the info
ring, so a lane hue never stands in for a tip. The tokens are deliberately not
`THEME_CHROME_VARIABLES` swatches: a lane colour identifies a drawn slot for the
loaded rows, not a branch or remote ref, and may be reused once that lane ends.
The SVG is `aria-hidden`, not focusable and pointer-transparent, and it is a
sibling of the list rather than inside a positioned list, so `sr-only` chip text
cannot grow the scroller at the 200 px rail floor. Each segment carries
`data-graph-row`/`from`/`to`/`kind`/`color` and each dot group keeps
`commit-graph-<shortSha>` plus `data-head`/`data-upstream`/`data-lane`, which is
the contract the Electron E2E measures with SVG geometry APIs.

The row prioritizes two text labels: `HEAD` on the commit HEAD
points at and the exact configured upstream on its resolved tip (a gone upstream
stays in the tracking summary). The upstream-tip rule lives in one place
(`isUpstreamTip`), so a tag that merely shares a label never claims the tip. A
local branch + remote fold into one chip by label, but chips and tones use the
reader's typed `refname`, never a name that merely looks like a branch. The hover
card lists every typed ref with its kind and the ordered parent shas. The
tracking summary and the restart notice are plain, non-sticky lines between the
pinned header and the list, so the rail keeps its three blocks, three scrollers
and two splitters.

The row folds a local branch and its matching remote-tracking refs into one chip
(`main`, plus a cloud when `origin/main` or another remote points there); a
remote-only ref reads as a cloud plus the leaf (`☁ main`). Every raw ref name
(minus symbolic remote aliases) is listed in the hover card. `origin/main`
appears on a commit only when the typed remote ref is decorated there, which is
what stops an unpushed tip from being labelled as pushed.

Every name in the row stays on one line. The `HEAD` badge and the upstream tip
badge never wrap, and their text ellipsises inside a bounded badge exactly like
a ref chip, so a row can never paint over its neighbours in the fixed 24 px
pitch. The hover card carries the complete upstream name even when the
decoration cap left the ref out of the row, and the tracking summary truncates
to one line with the full pair in its `title`.

## Scope: folder, session, app

The three rail menus act on two scopes, and the panel header shows the folder it
is acting on: `projectFolderName(scopeTitle)` beside the menu title, with the full
path as the header's `title`. There is no per-menu scope row (2026-10-30
project-scoped rail plan): the rail is app chrome scoped to the **selected
project**, so the panel and the sidebar cannot disagree, and the menu bodies stay
folder-free — the header is the one answer to "which folder?".

| Menu           | Scope                     | Where the truth lives                                | How to switch                                                            |
| -------------- | ------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------ |
| Source Control | the rail's project folder | `state.git[folder]`; main polls that folder          | select a project, or click a session in it                               |
| Checkpoints    | the same project folder   | `<profile>/checkpoints/<basename>-<hash>` per folder | select a project; rows keep the per-session chips                        |
| Documents      | the app-wide bridge       | one bridge on port 38617, owner from `/health`       | Connect/Disconnect, _Open host session_, _Move bridge here_, _Take over_ |

Selecting a project jumps to its most recently active **open** tab (never a
saved-but-closed session, and never a `web` tab); a project with no open tab
clears the active selection so Welcome shows while the rail keeps that project's
source control and checkpoints.

The **Changes** block opens with its pinned header — the title, the combined file
count, and an icon-only _Refresh changes_ button — followed by the two collapsible
lists. A clean tree renders no paragraph: the count already says 0. The
**Commit History** block has the same shape (title, loaded-commit count, refresh)
and reloads page one rather than the current cursor; it also reloads itself when
the repo-state key moves (see _History freshness_).

**History rows are one line** (2026-11-01 commit-history plan). A row is the
commit icon, the subject (`flex-1 truncate`) and the refs right-aligned at a fixed
`h-6`; at most two chips show (`COMMIT_ROW_CHIP_LIMIT`), then `+N`. The raw refs,
author, absolute and relative date, full sha and the whole message
(`GitCommitEntry.subject` + `body`, from `%s` + `%b`) live in a `ui/hover-card`
(Radix HoverCard) portaled to the body and opened on the left, so the block's
scroller cannot clip it and its text stays selectable. The card offers _Copy
hash_ and _Copy message_ and closes on <kbd>Esc</kbd> or when the row opens its
diff. `title` is intentionally absent from the row, so there is no second hover
surface.

The **commit box** keeps only the message, the meta row and the button. A
blocking condition (nothing staged, no message, no git identity, an over-long
message) is explained at the moment the button is pressed, as a notification; the
button stays pressable and carries the reason in its `title` and `aria-disabled`,
so no row is spent on a standing warning.

### Commit drafts are owned by a tab (2026-12-05)

`src/renderer/src/state/commit-draft.ts` resolves the owner, and the store keeps
the records. The owner is the active tab id when the tab is eligible, or a
separate project fallback for a genuinely empty selection; the **destination** is
the rail's folder string verbatim. `commitDrafts[tabId][destination]` holds one
`ComposerDraftState` (message plus selection) per tab and destination, and
`commitDraftFallback[destination]` holds the no-selection bucket. Nothing is
normalised or encoded, so two spellings that `sameFolder` treats as equal still
own separate drafts.

The rail stays project-first. Only the commit box follows the tab, and only when
the tab and the rail agree: `SourceControlPanel` omits the box while a selected id
has not resolved or a known non-web cwd differs from `railScopeFolder` under
`sameFolder`. A web tab or a tab with no meaningful cwd uses its own bucket for
each destination. The rest of the panel — branch row, sync verbs, Stashes, Changes
and History — is unchanged and still describes the project.

- **Remounts reset only transient state.** `CommitBox` is keyed by owner and the
  composer boundary by destination, so dialogs, identity consent, amend and local
  `busy` reset when the owner or destination changes. The message and textarea
  selection live in the store and are restored without `focus()`. Collapsing the
  rail, switching menus, a pane move or a grid re-layout therefore loses nothing
  unsent; re-enter amend explicitly and it prefills the last message again only
  while the box is mounted, amend is still selected and the draft is unchanged.
- **Every async write carries its origin.** Stage-then-commit captures owner,
  destination, message, revision, amend and (for a tab) `captureDraftLifetime`
  before the first await, and commits at that destination. Success clears the
  submitted message only through a revision/lifetime CAS while it is still
  unchanged; failure, newer typing or another owner keeps its draft. The HEAD
  prefill and AI generation apply under the same mount/revision fences, so a late
  reply from a box that unmounted (or was superseded) does nothing. Git
  mutations stay serialized by the existing repo-root queue in
  `src/git/service.ts`; there is no second queue and no action token.
- **Close versus restart.** Closing a tab drops every destination for that tab
  through `dropClosedTabComposerState`/`TAB_SCOPED_RECORDS`; a failed close keeps
  them and the project fallback is never touched. Commit drafts are renderer
  memory only — never written to `prefs`, IPC or disk — so a renderer reload or
  app restart starts with every box empty. Ordinary prompt text is the durable
  draft and is persisted separately (see `docs/architecture/app-shell.md`).

The message already obeys `MAX_COMMIT_MESSAGE` before submission
(`commitReadiness`), so the refusal is explained instead of git truncating the
text. Tests: `tests/renderer/commit-draft.test.ts` (owners, selection, close,
no persistence), `source-control-panel.test.tsx` (mismatch, unresolved
selection, web/empty-cwd buckets, owner-switch remount, submitted-message CAS),
`project-rail.test.tsx` (collapse and menu remounts), `rail-commit.test.tsx` and
`commit-ai-store.test.ts`/`rail-commit-ai.test.tsx` (commit and generation
races), and the real-window `tests/e2e/composer-drafts.spec.ts`.

Checkpoints is deliberately folder-wide rather than per-session: the store is per
folder, and hiding older folder state behind a session filter would make a
restore from a new session look impossible. The existing _This session_ /
_Before the fork_ chips carry the session linkage instead.

## The host-side extension

`src/extensions/pi-checkpoints.ts` is a normal Pi extension with one source and
three load paths:

- **bundled** — `additionalExtensionPaths` on the host's resource loader;
- **profile copy** — `<profile>/extensions/checkpoints/index.mjs`, discovered by Pi;
- **npm package** — `<profile>/npm/node_modules/@dieulc/checkpoints`, discovered by Pi.

The host resolves **profile → npm → bundled** (`src/host/checkpoint-extension.ts`)
and only passes the bundled path through `additionalExtensionPaths`. An installed
copy therefore wins, and the bundled copy never loads alongside it. The npm
package is `@dieulc/checkpoints`; the unscoped `pi-checkpoints` name belongs to
another author. The package is maintained and released from this repository:
`packages/checkpoints` holds its manifest/README/LICENSE/CHANGELOG, and
`npm run build:extension` generates `index.mjs` from
`src/extensions/pi-checkpoints.ts`. Development can use
`npm run build:extension && pi install path:<repo>/packages/checkpoints`.

The terminal command is `/checkpoint` (files, conversation, or both).
`@dieulc/workflow` keeps its older git-only `/rewind` implementation, which uses
a different shadow repository and does not share this folder store.

### Safe mode does not disable `additionalExtensionPaths`

This is the one non-obvious rule in the whole feature. The SDK builds its
extension list as

```js
// node_modules/@earendil-works/pi-coding-agent/dist/core/resource-loader.js
extensionPaths = this.noExtensions
  ? cliEnabledExtensions
  : this.mergePaths(cliEnabledExtensions, enabledExtensions);
```

and `cliEnabledExtensions` **is** the `additionalExtensionPaths` list. Merging our
path into the safe-mode object would therefore keep loading it and quietly break
the "zero third-party code" promise. `checkpointExtensionLoaderOptions` in
`src/host/safe-mode.ts` makes the two branches mutually exclusive, and
`tests/host/safe-mode.test.ts` asserts both **as values**.

The host reports `capabilities.checkpointsExtension` and
`capabilities.checkpointExtensionSource` (`profile`, `package`, `bundled`, or
null) on `host.hello`; a stale host answers nothing, which the rail reads as
"automatic snapshots are unavailable" (never as silence).

### Structural types, not an SDK import

The extension imports **neither** `@earendil-works/*` nor `electron`. It declares
the narrow `CheckpointExtensionApi` it uses, the same way
`src/renderer/src/completion/types.ts` and `src/shared/model-scope.ts` mirror
theirs. AGENTS rule 4 is the first reason; the second is that
`packages/checkpoints/index.mjs` has to load with **no `node_modules` beside it**,
and a real SDK import would make that impossible. A test greps the import
specifiers to keep it true.

## Configuration: one writer

`prefs.checkpoints` (validated in `userData/app-state.json`) is the source.
Main **projects** it to `<profileDir>/checkpoints/config.json` on every change
(`projectConfigFromPrefs`), and the extension only ever reads that file — at each
snapshot, so a toggle applies without a host restart. Two writable copies would
drift; this is why there is no second store.

A malformed config file is **reported and kept** (AGENTS rule 5). Main falls back
to the defaults for that read; the next explicit prefs change replaces it.

## Commit message generation is app-native

The sparkle in the commit box (2026-11-25 transcript/rail plan, Task 3) is the
app's only model call that is **not bound to a session**. It runs on the
**control host** through `ModelCompletionPort`, which `src/host/sdk/providers.ts`
implements over Pi's `ModelRuntime.completeSimple` on the same lazy runtime the
provider hub already owns. Three consequences, each pinned by a test:

- **No `AgentSession` and no JSONL.** A generation writes no transcript turn and
  no session file, so it cannot appear in the transcript, History or the tree.
  `/commit` does write a turn; this does not.
- **No renderer prompt and no `commands.run`.** The renderer builds a plain
  `text.generate` request from the commit box; it never invokes `/commit`, and
  the control host never needs a session tab.
- **No extension dependency.** `/commit` is contributed by the bundled Workflow
  extension. The sparkle is app-native, so it works with Workflow absent — and
  when Workflow _is_ installed, `/commit` stays available and independent. Two
  paths to the same suggestion, one of which leaves a trace in the transcript.

**Staged only.** The input is `readCommitContext` (`src/git/diff.ts`):
`git diff --cached --stat`, `--numstat` for the file and line totals, and the
unified patch (`-U3 --no-color --no-ext-diff --no-textconv`). The `--stat` block
is always read; the patch is skipped outright when the numstat total crosses
`MAX_COMMIT_PATCH_LINES`, and otherwise truncated at the last complete
`diff --git` header at or below `MAX_COMMIT_CONTEXT_BYTES` (60 KB), with
`truncated: true` carried into the prompt as its own marker. A 700 KB staged
diff therefore cannot become a 175 k-token request. Nothing in this path stages:
an empty index is an explanation, never an implicit `git add` — it is `/commit`,
not `/commit -a`.

**A real model choice.** `prefs.commitMessage.model` (`{ provider, id } | null`)
is the one writer, and `null` means **Default**, resolved from the project's then
the global `defaultProvider`/`defaultModel` — the same keys Workflow's
Default-mode model mirrors, read through `readDefaultModelRef` so the app keeps
one definition. `text.models` answers the catalogue, that default and
`defaultAvailable`, so a saved model the catalogue no longer offers is _named_ in
the picker instead of silently replaced. `text.generate` echoes the model that
actually answered and the success toast names it.

**Discovery parity with the terminal (2026-12-25 plan).** A gateway whose models
exist only through a user extension's `registerProvider`/`refreshModels` (a
private OpenAI-compatible server with a discovered catalog) used to be invisible
to the rail: terminal and session hosts replay the loader's
`pendingProviderRegistrations` into their runtime
(`createAgentSessionServices`), while the control host built its `ModelRuntime`
bare. The completion port now performs the same replay in its own single-flight
`ensure()` — a port-owned `DefaultResourceLoader` bound to the control host's cwd
(the Extensions hub's per-project cache is deliberately not shared: consuming
its pending lists would race that hub's reload), then one awaited
`refresh({ allowNetwork: false })` so **cached** extension catalogs
(`models-store.json`, through the extension's own `refreshModels`) land offline —
exactly what an offline terminal shows. Safe mode yields no extension providers,
keeping the "zero third-party code" promise. Freshness: opening the menu never
reaches the network; the menu's **search-box refresh icon** performs one bounded
(10 s) `force` refresh **scoped to the extension-registered providers** (built-in
catalogs stay Pi's own concern), fail-soft — a failed refresh keeps serving the
cached catalog. `PI_OFFLINE` is honored by the app's own `isOfflineEnv` check,
because an explicit `allowNetwork: true` would otherwise bypass Pi's gate.
When the catalogue is empty and the host is online, one automatic attempt runs,
once per process. The reply also carries the `enabledModels` scope (patterns
from `effectiveScopePatterns`, project over global) with scoped models **first**
in server order, and credential-free per-provider annotations
(`label`/`configured`/`source`/`subscription` — rebuilt field by field at the
host boundary and walked for key-shaped values in `tests/host/text-generation.test.ts`).
The picker renders a provider header only for providers that **have rows** — an
unconfigured provider is filtered by the availability pass and contributes
nothing, like the terminal — while rows of a `configured: false` provider (only
possible via the offline fallback catalog) render muted with a sign-in hint, and
a fully empty catalogue points at Connections. **Limitation:** the replay covers
user/global extensions; a project-scoped provider extension stays visible only
to sessions in that project.

**One bounded request, never replayed.** The host aborts a generation after
`GENERATION_TIMEOUT_MS` (90 s) and answers `timeout`; main's transport waits
120 s (`REQUEST_TIMEOUT_OVERRIDES`) so the host's code wins over a refusal.
`text.cancel` aborts by `requestId`, and the second click on the sparkle is that
cancel. `text.generate` is deliberately absent from `PASSIVE_METHODS` and
`READ_ONLY_RETRY_METHODS`: a dropped frame must never start a second model call.

**A stable conversation id, no session.** The session-less call still carries a
host-owned conversation id — one opaque UUID minted per control-host process by
`createCompletion` in `src/host/sdk/providers.ts`, the single minter — so provider
request routing and prompt caching work as they do for a real session. OpenCode
Go and Zen require it as `x-opencode-session`, which pi-ai derives from that id,
and answer HTTP 400 `MissingSessionID` without it; a normal `AgentSession`, and a
`pi` CLI session, gets its id from `SessionManager`. Nothing is written: no
session file, no JSONL, no transcript turn.

The result is a **draft in the composer**, cleaned by `cleanCommitMessage`
(fences, labels and quotes stripped, subject capped at 72 characters, body at 6
lines). Only the user's Commit click commits, and a non-empty draft is replaced
only after a `ConfirmDialog`.

## Trust boundaries

- **Folders.** The IPC layer resolves a renderer-supplied path against the open
  tab cwds plus the remembered projects (`requireProjectPath`). `..` paths,
  unknown folders and Windows spelling differences are all covered by
  `tests/main/ipc.test.ts`.
- **Actions.** `parseGitAction` and `parseCheckpointAction` are closed unions. A
  ref must be a full 40-hex sha, so `--hard` cannot be smuggled through.
- **Credentials.** git's own. `GIT_TERMINAL_PROMPT=0` means a missing credential
  fails fast with git's message and a copy-paste hint instead of hanging the UI.
  No secret enters the app.
- **Diagnostics.** The bundle names repositories and checkpoint folders, and
  **redacts an identity email** — the rail shows `Name <email>`, the bundle shows
  `Name <***@***>`. Every other redaction pattern in `redactSecrets` is key- or
  prefix-shaped and would never match a bare address.

## Rail separator and live splitter (2026-10-31)

The rail's left separator is a dedicated `z-20`, pointer-events-none overlay
rather than the aside's `border-l`; sticky block headers (`z-10`/`z-[9]`) can no
longer paint over it while scrolling. The two block splitters report an
`onPreview` split while the pointer moves, and `SourceControlPanel` renders the
three blocks from that preview. The persisted `prefs.rail.split` is still written
exactly once on release; keyboard nudges and double-click reset write
immediately.
