# Git and checkpoints in the panel rail

The **panel rail** is docked to the right edge of a session, the way VS Code's
activity bar is. An always-visible vertical strip carries three menus —
**Source Control**, **Checkpoints** and **Documents** — and clicking one expands
its panel beside it; clicking the active one collapses the panel back to the
strip. <kbd>Ctrl/Cmd</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd> (rebindable in Settings →
Shortcuts) toggles the panel, and Go → Source Control / Checkpoints / Documents
opens a specific menu.

The strip's order is yours: drag an entry to a new position. The order, the last
menu you opened and the panel's width are remembered per app.

## The Source Control menu

The menu is **three blocks**, stacked, each with its own scrollbar:

1. **Source Control** — the branch row, the commit box and Stashes.
2. **Changes** — _Staged Changes_ and _Changes_.
3. **Commit History** — the log.

Because each block scrolls on its own, a long change list can no longer push the
history off the bottom (and scrolling to a commit cannot scroll your staged files
away). Drag the divider between two blocks to give one more room; double-click a
divider to reset. With the divider focused, <kbd>↑</kbd>/<kbd>↓</kbd> nudge it,
<kbd>Shift</kbd> nudges further, and <kbd>Home</kbd>/<kbd>End</kbd> jump to the
extremes. No block can shrink below a readable 80 px, and the split is remembered
across launches.

The top block, one row at a time:

- **The branch row** — the branch name is the switch button (or _detached @ sha_,
  or _no commits yet_), `↑n ↓n` beside it, then Fetch, Pull and Push as icons.
  Their tooltip names the target. A line appears underneath **only** when
  something is unavailable ("no upstream", "no remote is configured").
- **A sync in progress, and its outcome** — the running verb shows a spinner and
  all three verbs are disabled while it runs. A status line directly under the
  branch row says _Pushing to origin/main…_, then _Pushed._ or the failure with
  its fix. A successful line hides itself after four seconds; a failed line stays
  until you dismiss it and offers _Retry_. The same outcome arrives as a
  notification, so it is visible even if the panel is scrolled or another menu
  is open. A network call that runs past its timeout says so ("git timed out
  after 120 s") rather than reporting an exit code.
- **The commit box** — a message that grows up to ten rem and then scrolls,
  <kbd>Ctrl/Cmd</kbd>+<kbd>Enter</kbd> to commit, the counter and the identity it
  will use (hover it for the config file it came from), and a <kbd>⋯</kbd> menu holding
  _Amend last commit_ (which prefills the previous message) plus _Change_ /
  _Set identity_. The **sparkle** in the message's top-right corner writes the
  message for you, and the **chevron** beside it picks the model: _Default_ (the
  model your Default mode uses, resolved per project) or any model in the
  catalogue. It reads the **staged** changes only — the message lands in the
  composer and you still press _Commit_. An existing draft is never replaced
  without a confirmation, and an empty index is a warning, not an automatic
  `git add`: the sparkle is `/commit`, never `/commit -a`.
- **Stashes** — collapsed by default, with the count and _Stash changes_ still
  visible in the header. Open it for _Restore_ and _Drop_; dropping asks first,
  since the entry is deleted.

_Staged Changes_, _Changes_ and _Stashes_ each fold away when you click their
header, and the fold is remembered. _Stage all_ / _Unstage all_ are separate
buttons, so bulk-staging never folds the list you are working through. The
_Staged Changes_ and _Changes_ rows stay pinned under the block header while
their files scroll, so the list you are working in is always named.

The **Changes** block opens with its own header: the title, the combined count,
and an icon-only refresh at the right. A clean tree shows just that header — the
count says 0, so nothing spends two rows explaining an empty list.

The rail is scoped to the **project you selected** in the sidebar, not to
the tab that happens to be on screen. Selecting a project jumps to its most
recently active open session; selecting a session selects its project. The panel
header shows the folder's name beside the menu title; hover it for the full path.

**The commit message is per tab, not per repository.** Two sessions in one
project keep two different unsent messages, and a tab in another project keeps
its own. While the selected project and a non-web tab disagree, the commit box
is hidden instead of showing another project's draft or an empty box that would
write to the wrong repository; select the tab's project in the sidebar and the
box returns with that tab's message. The box also waits while a selected tab id
has not resolved.

Collapsing the rail, switching to Checkpoints and back, or moving the tab through
solo/grid remounts the box without losing the message or its selection. Amend,
the options menu, identity consent and a running commit are transient and reset
on return: re-enter amend explicitly and the last message is prefilled again.
A successful commit clears only the message that was submitted for that tab,
and only while it is still unchanged; failure or newer typing keeps it. Closing
a tab discards its unsent message, while a failed close preserves it.

Commit messages are **renderer memory only**: after a renderer reload or an app
restart every commit box starts empty, including the project-only fallback.
Ordinary prompt text in the session composer is the durable draft (persisted
with the rest of the desktop state); the two lifetimes are deliberately
different.

_Commit_ stays pressable even when something is missing. It explains what (stage
something, write a message, set a git identity) only when you press it, as a
notification, instead of printing a standing warning above the button.

Generation is a model call, so it carries the same privacy fact as any other:
the staged patch — a `--stat` summary, the recent commit subjects used as a
style hint, and a bounded, truncated diff — is sent to the provider behind the
model you chose, exactly as `/commit` already sends it when its model runs
`git diff --staged` through bash. The app itself **stages nothing and commits
nothing**; changes that are not staged are never read and never leave your
machine, so the index you see is the index git will commit.

## What it needs

- **Changes / History / Git** need `git` on your `PATH`. It is not bundled with
  the app — it resolves from the same `PATH` your terminal uses.
- **Checkpoints** need `git` too, but the folder does **not** need to be a
  repository. That is the point: it works in an Office folder.

If git is missing, every git and checkpoint surface says so, with instructions.
Nothing fails silently.

## Changes and History

- **Changes** shows two or three collapsible groups, _Staged Changes_, _Changes_
  and — while the index has unmerged paths — _Conflicts_, with
  `M`/`A`/`D`/`R`/`C`/`U` badges, a per-file hover menu (_Open file_,
  _Stage_/_Unstage_, _Discard_), and group-level _Stage all_ / _Unstage all_.
  Clicking the path opens the side that group represents: the index side under
  _Staged Changes_, the work tree under _Changes_. Rows are
  sorted by path rather than git's order, so a newly created file cannot sink
  below a long list of modifications. A discard of a tracked file is a `git
checkout --`; after an explicit confirmation, a discard of an **untracked** file
  permanently deletes it with a narrowly scoped `git clean -f`, after taking the
  required pre-op checkpoint.
- **A conflict is its own group.** An unmerged path appears exactly once, in
  _Conflicts_, never duplicated into _Staged Changes_ or _Changes_. Clicking its
  path opens a typed notice instead of a unified diff, because git has no
  ordinary one for an unmerged path — resolve it in your editor or a terminal.
  Ordinary files stay diffable beside it. _Stage all_ and the commit box never
  include a conflict: staging one is a deliberate, confirmed action on its own
  row (it records the file's current contents, or its deletion), and a commit is
  refused while the index is unmerged. A conflict can exist without an active
  operation (a stash pop, for example), which is why the group is not tied to
  the operation notice.
- **New files are first-class rows.** A file created in a folder that did not
  exist yet — the common case when an agent scaffolds a feature — appears with
  its own `U` row, within one poll, and the header count and _Stage all_ include
  it. Click its path for a full-file diff: every line is shown as added, and
  there is no _Stage hunk_ button, because a new file has no index side to apply
  one hunk to. _Stage_ on the row stages the whole file. A binary file shows one
  "binary file changed" row; an oversized file shows the viewer's too-large
  notice. A nested git repository is deliberately not listed here (the Explorer
  still sees it), which matches VS Code's SCM list.
- **_Open file_ opens an editor tab** at that path and is hidden for a deleted
  row, because there is no work-tree file to open.
- **A slow repository says so.** `git status` is given 10 s while the panel
  polls; if it still does not answer, the panel says _Git did not answer_ and
  offers no _Initialize repository_ button. Use a terminal for a repository that
  large.
- **A failed read is a failed read.** When `git status` fails for another reason
  — an unreadable index, a held lock it cannot bypass — the panel shows git's own
  words and offers _Try again_ / _Refresh_, never _Initialize repository_ for a
  folder that already is one.
- **History** draws the commit graph inline, newest first, with _Load more_. The
  log walks **every local branch and every remote-tracking ref the clone already
  knows**, plus a detached HEAD, so commits that exist only on the configured
  upstream are visible before a merge. It never fetches: remote-tracking rows
  show what the last fetch learned. Tags decorate reachable commits but are not
  walked on their own, and stashes stay in their own block.
- Each commit is one line: a graph gutter, the message, then the refs it carries
  at the right. The gutter keeps four visible lanes and one overflow rail. Lines
  run continuously from dot to dot — a lane that keeps its column is a straight
  line, a fork or merge is one rounded curve — and each visible lane has its own
  colour, which an ordinary dot shares. Colour only tells drawn lanes apart for
  the loaded rows: it does not name a branch, and it can be reused once a lane
  ends. The `HEAD` dot keeps its accent fill and the configured upstream tip its
  ring, so the actual tips never depend on a lane colour. It joins lanes at a
  shared parent, continues a lane below the page boundary with a dashed tail,
  and shows `+N` when more than four branches are live at once. Under the header a
  tracking line names the checked-out branch and its **configured** upstream
  (`main → origin/main`), including `(gone)` when the upstream record remains but
  the ref does not. The tip rows carry `HEAD` and upstream labels; a tag or an
  unrelated remote with a similar name is never labelled as the upstream.
- A local branch and its matching remote-tracking branch fold into one chip —
  `main` with a cloud — and a ref that exists only on a remote reads as a cloud
  plus the branch name, in cyan; tags stay neutral. Hover a row for the whole
  message (subject and body), every typed ref, the ordered parent shas, the
  author, the absolute and relative date and the full sha, with _Copy hash_ and
  _Copy message_; the message is selectable, so <kbd>Ctrl/Cmd</kbd>+<kbd>C</kbd>
  works too. Clicking a row opens its diff.
- The list reloads itself when **any** branch, remote-tracking ref, tag or HEAD
  moves — a new commit, a fetch, a push, a branch switch or a tag edit — so
  _Refresh_ is only for forcing a re-read. _Load more_ appends only a page read
  against the same ref state; if a ref moved while older pages were loaded, the
  list restarts at page one and says _History restarted after refs changed_.
  While the ref inventory cannot be verified, the block says so and offers
  _Try again_ instead of claiming there are no commits.
  Every navigation gesture is still keyboard-only safe: each row is one button,
  the graph SVG is decorative, and the accessible row text names the commit,
  HEAD/upstream tips and any hidden lanes.
- **Stashes** (collapsed until you open it, or until you use _Stash changes_)
  lists what is parked, with _Restore_ and _Drop_.
  **Hunk staging.** The diff viewer renders each hunk with _Stage hunk_ (for a
  working file) or _Unstage hunk_ (for a staged one). A binary file shows one
  "binary file changed" row with _Reveal in file manager_.

**Writes run directly.** Like VS Code, the button you press is the intent:
staging, unstaging, committing, stashing, creating or switching branches and
staging a hunk all act immediately. Destructive actions keep their own
confirmation instead — _Discard_ names the file (and explicitly asks before
permanently deleting an untracked file), _Drop_ asks before deleting a stash
entry, and switching
branches with a dirty tree confirms first. Writing your git identity to
`.git/config` still requires the form's own checkbox. Network operations remain
explicit named buttons and never run on a timer. **The one exception is an
in-progress Git operation** — then every write is disabled; see below.

**Authentication is git's.** `GIT_TERMINAL_PROMPT=0` means a missing credential
fails immediately with git's own message plus a hint, instead of a hidden prompt
that never appears. The app stores no credential, token or password.

Status is polled while a session tab is open **and** the window has focus, so a
background window costs nothing — the strip's changed-file count stays live even
when the panel is collapsed.

## While a Git operation is in progress

A merge, rebase, cherry-pick, revert or patch application does **not** make the
panel unavailable. When the repository is in one of those states, the panel says
so above the branch row (for example _Merge in progress._) and keeps everything
read-only usable:

- the branch row, the changed-file list and its _Conflicts_ group, the stashes,
  commit history, _Open file_, file diffs and _Refresh_;
- a regular file's diff, even while a different path is conflicted.

Every write is disabled instead — stage/unstage/discard, hunk staging, Stage
all, commit and amend, branch create/switch, stash writes, the identity form,
and Fetch/Pull/Push (a fetch writes refs, so it counts as a write). The
sentence under the notice is the instruction: finish or abort the operation in a
terminal (`git merge --continue`, `git rebase --abort`, …). The app never runs
those commands for you, never edits or removes the operation's marker files, and
never resolves, stages or discards a conflict on its own.

Finishing or aborting outside the app needs no restart and no reopening of the
panel: the poll notices the change, and _Refresh_ forces the same re-read
immediately. The notice disappears and the write controls come back.

If the operation state cannot be verified at all (a permissions or I/O failure
reading the Git directory), the panel says _Operation state could not be
checked_ rather than naming a merge it did not observe, and writes stay disabled
until a refresh succeeds.

This is a read-only window, not a merge editor: there is no ours/theirs control,
no three-way view and no automatic resolution. Pi Desktop orders its own writes
and cannot stop a terminal process from running git at the same time, so git's
own locks still apply.

## Checkpoints: what they are

A checkpoint is a snapshot of the **whole folder** into a hidden git repository
under your Pi profile. It is not a commit in your project: your `.git`,
`.gitignore` and working tree are never touched, and a folder with no repository
works just as well.

When they are taken:

| Kind                        | When                                                                                                                                                   |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Prompt (`run`)**          | automatically, once per user prompt, before it is processed (steer and follow-up included; from a Pi extension)                                        |
| **Manual**                  | when you press _Snapshot now_                                                                                                                          |
| **Safety (`pre-op`)**       | immediately before a discard or a branch switch — and if the snapshot fails, the action is refused                                                     |
| **Restore (`pre-restore`)** | immediately before any restore, so the restore is undoable                                                                                             |
| **Idle scan**               | while a Word/Excel/PowerPoint document is open in the app, a session in that folder is idle, and the folder changed (default: at most every 5 minutes) |

The idle scan is the only way to notice a document you saved in Word, because a
tool hook cannot see another application write a file.

## Checkpoints: restoring

Restoring overwrites files, so it is a three-step flow:

1. _Preview & restore…_ on a row.
2. The dialog shows **Will change**, **Will be removed** (with the exact files) and
   any target that is **open in Word/Excel right now** — close those first, because
   an open document cannot be written.
3. _Restore_. A safety snapshot is taken first; a restore whose safety snapshot
   fails does not happen at all.

Afterwards the section offers **Undo restore**, which puts back the state you had
just before restoring. **Removing files created after the checkpoint is opt-in**
(the checkbox is off by default) and always goes to the OS trash.

### What a checkpoint is not

- It is **not** a commit: nothing is staged, nothing enters your history, and no
  remote ever sees it.
- It does **not** capture your conversation. A prompt checkpoint records which
  turn it belongs to; `/checkpoint` in terminal Pi can use that. A prompt that never
  got a turn is kept as an unlinked, files-only checkpoint. The rail only labels
  the link.
- It is **not** a backup: the bytes live on the same disk, in
  `<profile>/checkpoints/`.

## Retention and disk use

Defaults: **100 checkpoints per folder, 30 days, 2 GB per folder**, files over
25 MB skipped and counted. The newest checkpoint is never pruned, even when it
alone is bigger than the budget.

The section's footer shows the current usage and offers _Prune now…_. Settings →
Checkpoints sets the limits and the extra ignore patterns (the Office lock files
and `node_modules/` are ignored by default).

Only the recent checkpoints of a folder are cheap: git stores unchanged files
once, so the ten snapshots of a mostly-unchanged folder are far smaller than ten
copies.

## `/checkpoint` in terminal Pi

Pi Desktop bundles the extension, so no install is needed there. Terminal Pi
users install the published package:

```bash
pi install npm:@dieulc/checkpoints
```

Update it with `pi update --extensions`; remove it with
`pi remove npm:@dieulc/checkpoints`. A development checkout can use
`npm run build:extension && pi install path:<repo>/packages/checkpoints`.

The host prefers an installed profile/npm copy over the bundled one, so the
extension never loads twice. Pick **one** installed copy — a profile copy or the
npm package, not both. The `~/.pi` dotfiles clone no longer contains this
package; install the npm package if you want folder checkpoints in terminal Pi.

If you already have `0.1.1` installed, update it (`pi update --extensions`) before
relying on `/checkpoint`: Pi Desktop prefers the installed copy over its bundled
extension, and `0.1.1` still registers the old command name.

`/checkpoint` lists this session's checkpoints and offers **Files and
conversation**, **Files only** or **Conversation only** (unlinked prompts are
Files only). It takes a safety snapshot before restoring files, exactly as the
rail does, and it reads the same shadow repository — so a checkpoint taken by the
app appears in terminal Pi and vice versa.

`@dieulc/workflow` keeps its older `/rewind` command for git-backed message and
tracked-file restore. That implementation uses its own shadow repository under
`<profile>/checkpoints/checkpoint-<slug>.git`; it is separate from the folder
store above.

## Safe mode

Safe mode hard-disables the checkpoint extension, so **automatic** snapshots do
not happen. Manual snapshots, the pre-op hook and restores still work, and the
section says so. Safe mode's promise — zero third-party code loaded — is not
weakened by the app's own extension.

A session whose host predates the extension reports that too (_automatic
snapshots are unavailable_), rather than leaving you to wonder why no prompt
checkpoints appear.

## Where the bytes live

```text
<Pi profile>/checkpoints/
  config.json                       the projected settings (written by the app only)
  <folder-name>-<hash>/             one bare git repository per folder
```

The profile is `~/.pi/agent` by default; Settings → Profile shows the exact path,
and an app-private profile keeps them under the app's data folder instead.

`config.json` is derived from the app's own preferences: editing it by hand works
until the next time you change a checkpoint setting, which rewrites it.
