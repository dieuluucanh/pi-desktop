# Prompt refinement

Prompt refinement rewrites a **drafted request** and returns the result to the
composer. It never sends the request and never runs it: nothing happens until
you press Send yourself. It is provided by `@dieulc/workflow`; without that
extension the Refine prompt control simply does not appear, and nothing else
changes.

## Refining a draft

A publisher that implements the frozen `composer-transform-v1` capability adds
**one** icon-only **Refine prompt** button to the composer, immediately left of
Send. There is no arming step:

1. Type or paste your draft (or type `/prompt <draft>` and press Enter or Send).
2. Click the Refine button once, or press Enter/Send on the `/prompt` line. One
   muted `Refining prompt…` line appears above the composer. It has no model
   name and no Cancel button; Esc (or Stop) cancels. It steps aside for a
   clarification question and resumes after your answer. The conversation is
   **not** marked as running; no user or assistant turn is appended.
3. When the candidate comes back it is written directly into the composer,
   editable, with the caret where you would expect. There is no result dialog,
   change summary or Replace step. Review it, edit it, and only then send it.

A typed `/prompt <draft>` behaves like Terminal: the command line leaves the
composer while the request is refined, and the original draft is restored if
the operation is cancelled. The Refine-button entrance leaves the draft visible
while refining. Both entrances share the same operation and final result.

If you keep typing while refinement runs, your newer text wins. The candidate
is not inserted and the composer shows a one-line notice; there is no recovery
panel or Replace/Discard dialog.

While a refinement is live the draft stays editable, but an ordinary prompt or
file Send is temporarily refused with “Refinement is in progress. Wait for it to
finish or cancel it before sending.” Nothing is queued and nothing is sent; once
the refinement finishes or is cancelled, Send works normally. Shell commands and
unrelated slash commands keep their own behaviour.

If files are selected in the managed attachment tray, refining is refused with a
composer notice asking you to remove them first — refinement only rewrites the
draft text, and ordinary file Send is unchanged.

`/prompt-refine on|off` no longer arms anything in Desktop; it prints a pointer to
the two real entrances. Terminal Pi keeps its own toggle behaviour.

## Which model refines it

Refinement uses its own optional model, independent of your chat model, roles and
profiles. The order is: a **trusted** project setting → the global setting →
the Default-mode model. Configure it with `/prompt-model`:

- `/prompt-model status` shows the effective model, thinking level, its source
  and any shadowed scope.
- `/prompt-model set <provider/model> [thinking] [global|project]` saves a
  validated override.
- `/prompt-model inherit [global|project]` deliberately falls back to the
  Default-mode model (a trusted project inherit suppresses a global override).
- `/prompt-model reset [global|project]` removes only that scope.

A missing or invalid setting is reported and refinement refuses rather than
silently using another model. Refining never changes your chat model, roles,
profiles or Pi's saved default.

## What it can and cannot do

- **It only edits text.** Refinement cannot run a command, edit a file, create a
  plan, todo or checkpoint, start a review, approve a handoff or dispatch an
  Orchestrator child. A later human Send is the only way work begins.
- **It reads through your policies.** It inspects files only within your
  folder/read/trust policy, and applies grants, sensitive-file rules and
  exclusions per file before any text reaches the model. A narrowing change (a
  revoked grant, a new exclusion, lost trust) cancels the operation rather than
  delivering a stale result. Revocation stops _future_ reads and model requests;
  it cannot recall file text a provider already received.
- **It asks when it needs to.** If the request is ambiguous it may open a short
  questionnaire (1–4 questions) before composing.
- **Images are Desktop-only.** On Desktop an attached image is sent only after
  the selected model is confirmed to support vision; an unsupported image is
  disclosed and you are asked for a text description instead. In **Terminal Pi**
  a path like `images/error.png` is just literal prompt text — no image bytes are
  attached — so the model must not claim to have inspected a file it did not
  read.
- **It is bounded.** A refinement caps its model turns, inspections, question
  rounds and active time. Running out is a recoverable failure, not a silently
  truncated result.

## Busy, cancel and conflicts

- Refinement is refused (not queued) while a run owns the turn, a Review round is
  active or paused, a handoff or questionnaire owns input, or an Orchestrator
  child owns the operation.
- **Esc / Stop** cancels the refinement first; it never pauses or aborts an
  unrelated Review. Aborting a clarification question cancels the whole
  refinement and restores the original prompt. Turning the toggle off cancels
  and disarms; other errors keep it armed for a retry.
- If you keep typing while a refinement runs, your newer text **wins**. The
  candidate is not inserted and the composer shows a one-line notice. There is
  no result dialog and no Replace/Discard recovery surface.

## Recovery

- The original draft, the candidate and a short change summary stay in memory,
  outside the transcript and session file. You can always View/Copy the original.
- A lost apply acknowledgement is settled from the host's receipt ledger; a
  renderer reload adopts the live operation instead of starting a second one.
- A host restart, new/resume/fork/rewind session, `/reload`, disabling the
  extension, or closing the tab cancels the job and invalidates its grant. The
  candidate stays viewable but cannot be applied; your draft text is preserved.
- **Attached images do not survive a full app or renderer restart.** Image bytes
  live only in renderer memory; the saved draft carries text only. Surviving
  images would need a separate secure draft store, which this build does not
  have.

## Bundled, overridden, disabled and safe mode

Pi Desktop can bundle a pinned `@dieulc/workflow` artifact. It is loaded offline,
marked as the builtin, and reported (version/source/replacement) in the resource
hub and About & updates. An explicitly installed npm/git/local/project copy
overrides the builtin exactly once with a provenance note. `-builtin:workflow`
opts the builtin out without editing your settings; the Extensions hub can disable
and re-enable it; and safe mode loads neither the builtin nor a third-party copy.
Terminal Pi is unaffected — it loads the extension from npm or a checkout as
before.

## Compatibility and limits

A negotiated Desktop **requires** the structured path: its host advertises the
composer-transform capability on the hello channel the extension reads, so an
armed control and typed `/prompt` share one operation. If you run the built-in
`/prompt` in an old or mismatched host, Desktop refuses that one command with
"Refine prompt is unavailable in this host — the draft was left unchanged and
nothing was sent". Your text and attached images stay exactly as they were;
there is no misleading draft-conflict message and no model call. Other
extensions' commands and genuinely old extensions keep the additive text
fallback.

| Concern                       | Behaviour                                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------------- |
| Terminal Pi                   | `/prompt <draft>` writes the editor; image paths are text only                                          |
| Pi Desktop                    | Armed composer control; typed `/prompt` routes through the structured path                              |
| Refinement model              | Extension-owned `/prompt-model` with Default-mode inheritance                                           |
| Old / mismatched host         | Built-in `/prompt` is refused (`unsupported-host`); draft untouched, no conflict message, no model call |
| Old extension / other command | Additive fallback: text/status only, `attachmentAware: false`                                           |
| Apply                         | CAS on the exact draft revision + idempotent receipt                                                    |

**Current pin:** `@dieulc/workflow` 0.21.0 with Pi SDK 1.12.0. The earlier 0.17.5/1.7.0 acceptance record is historical. **Not proven here:**
semantic _quality_ is a human-reviewed property, not a guarantee; a live-model
quality sample, Playwright composer E2E and real Terminal keyboard acceptance are
recorded as NOT RUN rather than inferred from unit tests. See
[refinement acceptance](../architecture/refinement-acceptance-2026-11-24.md) and
the host-side [composer-transform contract](../architecture/extension-ui.md#composer-transform-contract-frozen-row-13).
