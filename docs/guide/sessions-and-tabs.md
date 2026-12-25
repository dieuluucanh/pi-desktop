# Sessions and tabs

A **session** is one conversation with the agent, stored as JSONL in the Pi
profile. A **tab** is the app's handle on a session: each session tab owns its
own Pi host process, so tabs run in parallel and one crash does not disturb the
others.

## Creating and closing

- **New session**: `Ctrl/Cmd+N`, the title-bar button, or the sidebar’s **+ New
  session**. A project must be open first; without one the app says so instead of
  doing nothing.
- **Close**: the tab’s × or `Ctrl/Cmd+W`. Closing a tab stops its host.
- **Close others**, **duplicate** (a fresh session in the same project), rename,
  reorder (drag) and a right-click menu with fork/clone/export live on the tab.

Editor and web documents have their own tab rows. Sessions, the Office host and
web tabs stay in the top strip; file tabs appear in a second strip directly
under it, only while a file is open. Both rows share one active tab and both
scroll horizontally with the mouse wheel. The active tab is revealed when the
selection changes; a manual scroll position is kept across window switches and
tab status updates.

Right-click a tab — or press `Shift+F10` / the Menu key while its tab has focus —
for the lifecycle actions. The chip itself carries only its kind glyph, title and
×. Editor tabs add Copy Path (absolute), Copy Relative Path, Pin/Unpin, Close,
Close Others and Close All. Pinned tabs stay at the front, hide their X, survive
a relaunch and are skipped by Close All/Close Others. Close All/Close Others are
kind-scoped, so closing all sessions leaves editor, web and Office tabs open.
Removing a project closes every tab in that project, including pinned tabs.

Sessions are grouped by project in the sidebar; the group lists the same tabs as
the top strip (file tabs stay in the editor strip), and a running tab shows a
status dot. A tab whose host is idle but whose extension owns work — for
example an Orchestrator Build child — keeps the running dot until the extension
clears the working surface.

## Terminal tabs

A terminal tab is a real shell, not a Pi session: no agent, no transcript, and it
never wakes a host. Use it when you want to drive the shell yourself; the
composer's `!`/`!!` stays the "the agent should see this" runner.

- **Open one** with **New terminal** in the strip, `Ctrl/Cmd+Shift+T`, or **File
  → New Terminal**. `Ctrl/Cmd+J` toggles a terminal beside the session.
- The strip's joined chip opens your **saved default** shell on its left segment;
  the chevron opens a one-off terminal with another detected profile. The order
  is New session → New terminal → Grid layout.
- **Profiles** are detected in the main process: PowerShell 7, Windows PowerShell,
  Command Prompt, Git Bash and WSL distributions on Windows; `$SHELL` and the
  POSIX fallbacks elsewhere. **Settings → Terminal** picks the default, a custom
  absolute path, and the font, cursor, scrollback and copy behaviour. A terminal
  opened with a one-off profile keeps that shell across a relaunch.
- **Scrollback survives** tab switches and grid changes — the terminal is moved,
  not recreated — so a long build log stays where you left it. Shell chords
  (`Ctrl+C/N/P/W/B/G`, and the rest) go to the shell; only the app's own chords
  (copy/paste, find, clear, new/toggle/close terminal, tab cycling, palette, font
  zoom) are intercepted.
- **Trust still applies.** A terminal in an untrusted project does not spawn; the
  tab shows the trust notice, and **Retry** after granting trust starts it.
- It is a **local** shell only. There is no SSH/remote session, no tmux control
  mode and no docked split panel; those are backlog.

## Related child sessions

An extension can ask the app to open a **related session**: a normal tab in the
same project, owned by the session that requested it. The tab is a real session
with the usual tools, editor, input and transcript — not a hidden background
worker.

- It starts **idle**. The extension writes its assignment metadata before the
  session starts, and the child's first turn begins only when the parent hands
  it an authenticated start grant. A tab you open from a link stays idle.
- Opening the same related session again **focuses** the existing tab; it never
  starts a second writer for the same JSONL file.
- Closing the tab ends that child; the parent sees the close and must reconcile
  the task rather than silently respawning it.
- The assignment content is ordinary session metadata. You can inspect it from
  the transcript/session view; the parent's control secret is never placed in
  the tab, the prompt or the command line.

## Working with several sessions at once (grid)

The window can show several tabs side by side. The grid replaces only the content
area — the tab strips, the sidebar and the panel rail stay where they are.

- **Choose a layout** with the icon-only layout button at the far right of the
  session tab strip, from **View → Layout** in the menu, or from the command
  palette: single, two columns, three panes (left tall), three panes (right tall),
  or four panes. Hover an icon to see its name. The icons run widest to
  narrowest: four panes on the left, single on the right.
- **Fill a pane** with its header chevron or, when it is empty, the centred `+`
  button. Both open the same list of your open **session tabs** grouped by
  project, your open **editor tabs**, then **Browse saved sessions…** to resume
  one straight into that pane. The menu always hangs from the header chevron;
  “Pick a session” and “or drop a tab here” are labels, not buttons — only the
  `+` opens the list.
- **Drag a tab** from either tab strip (or a session in the sidebar) onto a pane.
  From a single/solo view the remembered multi-pane layout appears faded while
  you drag, so you can drop into any pane; releasing outside cancels and restores
  the single view. Each tab can be in one pane only, so dropping a tab that
  another pane already shows swaps the two panes.
- **Click a pane** to focus it. The focused pane is the tab the menu, the palette,
  model/thinking cycling and the panel rail act on, so the rail follows a pane in
  another project.
- **Single and grid run in parallel.** Clicking a tab that no pane holds shows it
  full-size without forgetting the layout; clicking a tab that a pane holds
  returns to the grid. The **Single** preset is the same one-tab view and keeps
  every pane assignment, so choosing a multi-pane preset later restores the split.
- **Clear a pane** with the header `×`: it removes that tab from the pane without
  closing the session, and the pane shows “Pick a session” again. If it held the
  focused tab, focus moves to the next occupied pane; the grid stays on screen
  even when the last pane is cleared. The tab strip's `×` still closes the
  session itself.
- Closing a tab empties its pane (it shows “Pick a session”); the other panes and
  the layout keep running. The layout, the last multi-pane preset and every pane
  assignment are remembered across a relaunch.

Every visible pane keeps its session awake. Sessions in panes you are not looking
at still sleep after a long idle period, and wake on the next click or keystroke.
A background review/web tab does not steal the selection: it opens beside the
session and keeps that session's host protected while the review is open.

A web tab closes like a browser tab. If the page asks to close (Plannotator's
auto-close), or you press its `×`, the app returns to the session that opened it
when that tab is still open; otherwise the most recently active tab wins. Closing
that session also closes its linked review tabs, while a web tab opened manually
with **Open URL in Tab…** is independent.

## Resuming and the session browser

Click the **History** button in the session strip (between **New terminal** and the
layout switcher), press `Ctrl/Cmd+Alt+O`, choose **Sessions…** from the app menu,
run `/resume`, or click **Browse saved sessions…** in an empty grid pane. The
browser opens on **This project** (the sessions saved for the folder you are in);
**All sessions** shows every project in the Pi profile. (`Ctrl/Cmd+Shift+O` is
**Open Project…**, not Sessions.) Sessions come from Pi’s own index, grouped by
project, newest first. The row of the session you are in is marked **Current**.
Each row shows its last activity in your local timezone;
an unreadable timestamp shows `—` instead of a fake 1970 date. Search runs in the
control host over the full transcript, not just the visible title: a word from an
old assistant message still finds its session. The host keeps that text out of
the UI process and returns a bounded page, so the browser may show “Showing N of
M matches — narrow the search” on very large profiles. **Refresh** re-reads the
profile; the host caches the listing for a few seconds while you type.

From there you can:

- **Resume** a session into a new tab (its full history loads). The browser
  closes as soon as you pick a row, so the tab appears immediately and shows its
  starting state while Pi reads the history in the background. Picking the
  **Current** session, or one already open in another tab, closes the browser and
  returns to that tab instead — one session file never runs two hosts, so its
  transcript can never be split between tabs;
- **Continue the most recent** session of a project — the same, once the host has
  found that project’s newest session (and a return to its tab when that session
  is the one you are in);
- **Rename** or **delete** a stored session — deletion goes to the OS trash, is
  validated against Pi’s index in the host and contained to the profile in the
  main process, and is recoverable;
- **Copy Path** from a tab’s right-click menu, the sidebar `…`, or a row in the
  browser to put the absolute session JSONL path on the clipboard (the item is
  disabled until a new session has persisted its first message), ready to paste
  into the composer;
- see sessions created by **terminal Pi** — they are the same files.

Picking a session never waits for the host: the dialog closes on the click and the
new tab reports its own progress. If that resume fails (a deleted file, a crashed
host), the browser stays closed and the reason appears in the status bar; the tab
remains in the strip so it can be restarted or closed. Tabs persisted by an older
build that point at one session file are collapsed to a single tab on the next
launch, keeping the most recently used one.

## History tree, fork and clone

- `/tree` (or the View menu) opens the conversation tree: branch navigation,
  entry labels, and **fork from an entry**.
- `/fork` — fork from an earlier user message.
- `/clone` — clone the current session and switch to the copy.
- `/export` — export the session to a self-contained HTML file and reveal it.

Navigation and forking re-hydrate the transcript from the session file, so the
view always matches what the SDK recorded.

## Recovery

Each tab remembers its session file. If a host crashes, the supervisor restarts
it and re-issues `session.resume`; the tab shows a **Restart** banner and emits a
“session recovered” notice. Diagnostics lists host logs, incidents and extension
errors if you need to dig in — see [Troubleshooting](troubleshooting.md).

## Crash-free persistence

Tabs, order and the active tab are stored in app state and restored on launch,
but **no host is spawned until a tab is activated**. The most recently used tab
is warmed in the background so the first session is fast.

## Following the transcript

The transcript follows new output as it streams. While the view is on the tail,
every new message, tool result and streamed delta keeps it there. Scroll up —
with the wheel, a touch drag or `PageUp`/`Home`/`↑` — and following stops at once,
leaving you where you are. Scroll back down to the bottom, or press the **Jump to
latest** pill (`Ctrl+End`), to resume. The pill reads **New messages · jump to
latest** only when content arrived while you were reading above; if nothing new
has come in since you scrolled up it stays plain **Jump to latest**.

While a session is streaming, scrolling up, touching the transcript or dragging
the scrollbar detaches follow immediately; new output keeps arriving but the
viewport stays put and the pill appears. A slow drag cannot be beaten by the
next streamed paint because the gesture itself cancels follow before its scroll
event arrives. Only the focused grid pane reacts to `PageUp`/`Home`/`ArrowUp`,
`Ctrl+End` and `Ctrl+F`; an input, textarea, CodeMirror editor or dialog keeps
its own keys.

## Remembered view ranges

Switching between session tabs, between a session and an editor file, or between
single and grid views restores each surface's last range. A transcript left at the
tail returns to the tail and keeps following; one left while reading history
returns to the same items and remains detached until you scroll to the bottom,
click **Jump to latest** or press `Ctrl+End`. An editor restores its scroll
position and caret, including a selection range. Terminal and web tabs are not
part of this contract.

The memory is bounded and in-memory only (the current app run, never prefs, IPC
or session files). A fresh launch opens sessions at the tail and editors at the
top. Transcripts anchor the first visible item plus its intra-row offset, falling
back to nearby items if the transcript was pruned and finally to a clamped pixel
offset. Editors save a CodeMirror document snapshot keyed by the buffer revision;
if the file changed while the tab was away, the caret and scroll position are
clamped safely to the new document instead of applying a stale snapshot. Closing,
discarding or replacing a tab forgets its entry; ordinary tab switches, solo/grid
changes and transcript rehydration keep it. A reader gesture during restoration
always wins, and a cancelled restoration does not run again later.

Only the active grid pane owns the transcript's global keys, so several panes can
be open without one pane's scroll request moving another.

## Composer

The composer is a plain text area with Pi’s autocomplete contract:

- `Enter` sends, `Shift+Enter` inserts a newline; IME composition is respected.
- The box grows with your text up to about nine lines, then scrolls; it has no
  manual resize handle.
- While the agent is streaming, Enter **steers** the current turn. `Ctrl+Q` /
  `Alt+Enter` queue a **follow-up** instead. Queued messages appear as pending
  rows above the composer labelled **Steering** / **Follow-up**: the rows list
  the texts this app queued for you, and `Alt+Up` restores them all into the
  draft ("restore all"). A turn an extension queued for itself appears as one
  dim line — like terminal Pi — and is not restored by `Alt+Up` or `Esc`; those
  actions say when they discard one ("Discarded N queued extension turn(s).").
  A Settings queue-mode change applies to open sessions without a reload.
- `!command` runs a shell command in the session folder (streamed into the
  transcript, `Esc` cancels it); `!!command` keeps it out of the model's context.
  The composer shows a **shell** chip and a `! shell` hint. Unlike `/`, `@` and
  `#`, a shell line has no built-in completion menu (matching terminal Pi); an
  extension that provides `!` autocomplete still works. Commands are
  non-interactive: `git status`, `git add`, `git push -u origin main` work with
  configured credentials, but a password/TUI prompt needs a real terminal.
- The **mode control** sits in the prompt's top-right corner. It always shows
  the mode the session is actually in (for example `Plan` or `Orchestrator`),
  and when the extension supports it, clicking it — or pressing its key, such as
  `Tab` — advances that extension's mode cycle. Both paths run the same
  extension-side cycle, so the label cannot disagree with the keyboard; it
  updates only when the new mode is published, never optimistically. Clicking
  keeps your draft and caret in the prompt, and the control is reachable with the
  keyboard. There is no separate row of mode buttons above the composer.
- A large paste collapses to `[paste #1 +240 lines]`; the body stays in memory
  and is expanded when sent. After a restart the marker says its content is lost
  rather than sending the token.
- `Ctrl+G` opens the expanded editor; a configured `externalEditor` (or
  `$VISUAL`/`$EDITOR`) is also offered and awaited. Terminal editors need a TTY
  the app does not have.
- `Ctrl+F` searches the transcript (all matches, next/prev, regex with `.*`);
  scrolling up while a response streams stops auto-follow and offers
  **Jump to latest** (`Ctrl+End`).
- **Stop** (or `Esc`) clears the queue, aborts the run and restores the
  interrupted text into the composer — the same recipe terminal Pi uses.
- Drafts are kept per tab, so switching tabs or restarting the app does not lose
  an unfinished prompt.
- **Each tab owns its draft.** The text (newlines included), attachments and the
  last caret/range belong to that tab's id — not to the repository, pane slot or
  session file. Two sessions in one project therefore never see each other's
  prompt. Returning by the tab strip or the tab shortcuts restores the exact text
  and selection without stealing focus. A docked review/permission dialog, a
  pane move, a grid re-layout, a rail collapse or a menu switch remounts the
  composer without losing the draft; only closing the tab discards the live
  record.
- Prompt text is persisted with the rest of the desktop state after a short
  debounce, so a restart restores it. Attachments and collapsed paste bodies are
  renderer memory: after a restart the marker says its content is gone. A host
  restart inside the same tab is not a new draft owner.
- Completion menus, the picked completion source and an interrupted send are
  transient, not part of the draft: a remount starts them clear.
- `↑` recalls prompts already sent in this tab, newest first, once the caret is
  on the first **displayed** row — a long soft-wrapped prompt moves the caret up
  one row at a time first; `↓` mirrors this from the last displayed row and
  returns to the draft (and caret) you had when you started. `Shift+↑` / `Ctrl+↑`
  keep their native selection/word movement and never recall history. Editing a
  recalled prompt — or sending it — ends history mode and adopts the visible
  text, exactly like terminal Pi. History is rebuilt from the session when a tab
  loads, so it survives an app restart and includes sessions created in terminal
  Pi; prompts sent in the current run stay on top. A command prompt is recalled
  as the command you typed when the app knows it. After a compaction only the
  prompts still in the active context remain (same as terminal Pi), and `!`
  shell commands are only in the current run.
- Paste or drop images to attach them; they are downscaled in the renderer and
  passed to the model as inline image content.

## Sessions on disk, sharing and bug reports

- `/session` shows the file, id, model, context and the full token breakdown
  (input/output/cache read/write, cost), plus queue modes and automation state.
- `/copy` (or `Ctrl+X` outside an editor) copies the last assistant answer.
- `/export` writes a standalone HTML page; `/export jsonl` writes Pi's own
  session JSONL and reveals it. `/import [path]` opens a JSONL picker and asks
  before replacing the open conversation.
- `/share` uploads a **secret gist** (unlisted, not private — anyone with the
  link can read it) through GitHub's `gh` CLI and opens Pi's viewer URL. Keys and
  tokens are redacted first. `gh auth login` must include the gist scope; a
  missing `gh` offers "Export HTML instead".
- `/bug [what happened]` writes a local zip with versions, diagnostics, a
  non-LLM summary and (optionally) the redacted transcript, then reveals it.
  Nothing is uploaded from this build; Radius upload is not wired.
- `/changelog` shows the Pi changelog, `/hotkeys` the shortcuts dialog and
  `/quit` closes the session tab.

## Related

- [Projects](projects.md) · [Models and thinking](models-and-thinking.md)
- [Getting started](getting-started.md) · [FAQ](faq.md)

## Extension-contributed related sessions

An extension can ask the host to create or open a **normal** related session
(a child or sibling tab) with bounded bootstrap entries. The host:

- resolves the owning extension from the command that made the request, not from
  an owner string in the payload;
- checks the negotiated capability (`create`/`open`/`focus`/`inspect`/
  `interrupt`/`close`) before any work starts, and answers `unsupported` when the
  host cannot do it;
- writes bootstrap entries before the session runtime is created — they are
  data, never an automatic turn;
- reuses the pending or settled answer for a duplicate request id, so a retry or
  a lost bus message never opens a second child tab;
- keeps the archive/transcript when a child is closed.

A related tab is an ordinary session: its own extensions, tools, model and
transcript. Closing the parent does not kill an unrelated tab, and inspecting a
running child focuses its owner rather than opening a second writer. When the
host cannot prove ownership, the request is rejected instead of guessed.

The opt-in Workflow Orchestrator uses this path (`/orchestrator`); it remains
experimental and live orchestration is not released yet. See the workflow
repository's `docs/orchestrator-live-acceptance.md` for the unrun live checklist.
