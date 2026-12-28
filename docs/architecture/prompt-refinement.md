# Prompt refinement: operation, upgrade and compatibility

> **Current release pin (v0.14.0):** Desktop bundles `@dieulc/workflow` 0.21.0 with Pi SDK 1.12.0. The version-specific acceptance material below is a historical 0.17.10-dev.0/1.7.0 snapshot, not a claim of current-bundle or live v0.14.0 acceptance.

The user-facing guide is [`guide/prompt-refinement.md`](../guide/prompt-refinement.md).
This page is the architecture/operations contract for the feature: how a live
desktop build runs it, how a bundled Workflow artifact is sourced and can be
overridden, disabled or bypassed in safe mode, how to upgrade and roll back each
half independently, and which claims are backed by a run versus which are honest
limits.

Publisher-side detail lives in the Workflow package README
(`agent/extensions/workflow/README.md#prompt-refinement`). The generic wire
contract is frozen in
[`extension-ui.md`](extension-ui.md#composer-transform-contract-frozen-row-13)
and `src/shared/composer-transform.ts`.

## 1. Operation

A refinement is host work whose observable state is per tab.

1. A publisher exposes an additive `kind: "composer-control"` (checked / enabled
   / one-shot-return) with same-owner `actionRef` (toggle) and `transformActionRef`
   (operation) references, plus `operation` metadata naming its public input
   command and a registered bootstrap companion.
2. The host resolves both commands' live SDK `sourceInfo` and refuses equal names
   from different extensions. It mints a CSPRNG request-scoped grant, arms a
   **single-use** EventBus rendezvous, and invokes the companion with a grant-only
   JSON bootstrap (`contract` + `grant`). A matching random proof hands the typed
   in-process port to the companion. The public command text is never parsed as
   internal JSON.
3. The extension runs one bounded `inspect → ask → inspect → compose → submit`
   operation in an isolated in-memory second session — its own `ModelRuntime`, no
   ambient extensions/skills/templates/themes/AGENTS context, explicit
   caller-filtered context blocks, exact active-tool assertion, disposal on any
   bootstrap failure.
4. The host drives typed frames (`start`, `started`, `progress`, `candidate`,
   `cancel`, `status`, `apply`, lifecycle). The per-tab reducer applies a
   candidate only to the exact still-current draft revision, and records an
   idempotent apply receipt. Nothing is sent to the chat and no synthetic turn is
   appended.
5. Trust/grants/read policy are re-resolved at each authority boundary (every
   inspection, provider request, question, candidate delivery and turn boundary).
   A narrowing policy generation cancels the operation and disposes the child;
   the candidate is never applied from stale authority.

Cancellation: Esc/Stop cancels the refinement first (never an unrelated Review).
The host's operation signal is linked to the same command-service controller the
child runtime and the questionnaire use, so a cancel during bootstrap, a model
request or a question aborts once. Desktop has no arming step, so there is no
"keep the control armed" state to preserve.
Conflicts: newer typing/attachment changes/ABA edits/tab switch keep the
candidate viewable but require an explicit replace against the confirmed
revision. Recovery: original draft + candidate live in a bounded in-memory store
outside the transcript; a lost apply ack is settled from the host receipt ledger;
a reload adopts the live operation; host restart/reload/session replacement/
publisher disable/tab close invalidate the job and grant while preserving draft
text (but binary images live only in renderer memory and do not survive a full
process loss).

## 2. Bundled source, override, disable and safe mode

Pi Desktop ships a **pinned** `@dieulc/workflow` artifact as `builtin:workflow`,
staged from a locally verified tarball or an explicitly pinned release artifact
with recorded integrity/source metadata (see
[`packaged-workflow-acceptance-2026-11-24.md`](packaged-workflow-acceptance-2026-11-24.md)
and [`runtime.md`](runtime.md)). Loading is offline and independent of a
developer checkout.

- **Diagnostics.** The resource hub and About & updates report the builtin
  version, its source and whether it was replaced; a duplicate default
  recommendation offer is gone.
- **Explicit override.** An npm/git/local/project install replaces the builtin
  exactly once and surfaces a provenance warning naming which copy won. Older
  installed versions override too.
- **Opt-out.** `-builtin:workflow` removes the builtin without touching the
  user's `packages`/settings.
- **Disable / re-enable.** The Extensions hub can disable and re-enable the
  builtin; reload and the resource hub stay consistent.
- **Safe mode.** Safe mode loads neither the builtin nor a third-party copy, and
  refuses package mutations.
- **No runtime install, no settings rewrite.** These paths never install at
  runtime, never overwrite `packages`/settings, and coexist with checkpoints.

Terminal Pi is unaffected: it loads the extension from npm or a checkout as
before.

## 3. Upgrade and rollback (the two halves independently)

Refinement spans two independently versioned halves — the Workflow extension and
the Desktop host. They upgrade and roll back separately.

**Workflow (W).**

- Upgrade: `pi update --extensions` (or pin `pi install npm:@dieulc/workflow@x.y.z`).
  A packaged Desktop upgrades its builtin by installing a newer Desktop build;
  `pi install` still overrides it once.
- Roll back: `pi install npm:@dieulc/workflow@<previous>`; or remove the override
  and re-enable the builtin in the Extensions hub.

**Desktop (D).**

- Upgrade: install the newer signed/unsigned build; the bundled artifact and the
  capability reader advance together.
- Roll back: reinstall the previous Desktop build. The renderer and host ship in
  one binary, so a rollback never leaves a mismatched contract pair.

**A negotiated Desktop requires the structured path.** The Desktop host
advertises `composerTransform` on the hello channel the publisher actually
reads; the staged built-in's owner, public command and builtin path are the
shared identity constants in `src/shared/workflow-bundle.ts`. A matching host
runs the built-in `/prompt` through `composer.transform` and the CAS apply. An
old or mismatched **host** that never negotiates now fails closed for that one
command: the typed route refuses with reason `unsupported-host` and the hint
"Refine prompt is unavailable in this host — the draft was left unchanged and
nothing was sent". No misleading draft-conflict text, editor write or model
call is produced, and the draft (including attachments) stays editable. A
foreign extension registering `/prompt` while Workflow is installed keeps its
own route; only the staged built-in is refused.

**Other mixed versions stay additive.** Contribution v1 is still additive for
genuinely old **extensions** and for commands other than the staged built-in:
the renderer keeps status/action rows, `composerTransformFallback()` reports
`nativeControl: false` and `attachmentAware: false`, and a text fallback never
promises attachment-aware transformation. An older Workflow that publishes only
status prose still renders as a plain generic row, not a parsed state. An old
Desktop does **not** get an additive text fallback for the built-in refinement
command — that path was the source of the false conflict report.

## 4. Compatibility matrix

| Concern            | Terminal Pi (W)                                       | Pi Desktop (D)                                                                                                                                                           |
| ------------------ | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Entry              | `/prompt <draft>` writes the editor                   | One icon-only Refine button overlaid in the prompt box bottom-right plus typed `/prompt`; both start directly, with no arming step and no toggle action                  |
| Capability         | Publishes `composer-transform-v1`                     | Consumes it; unknown kinds fail safe                                                                                                                                     |
| Model              | Extension-owned `/prompt-model`, Default-mode inherit | Same setting                                                                                                                                                             |
| Image attachments  | Path is literal text, no bytes (accepted limitation)  | Bounded bytes/IDs after vision-capability validation                                                                                                                     |
| Apply              | Expected-buffer check + `setEditorText`               | CAS on exact draft revision + idempotent receipt                                                                                                                         |
| Busy / conflicts   | Refused while a run/review/handoff owns the turn      | Same, plus `request-conflict` for a duplicate binding                                                                                                                    |
| Cancellation       | Esc cancels the refinement first                      | Esc/Stop routed to the operation first                                                                                                                                   |
| Recovery           | Draft preserved; recoverable failure                  | Draft preserved; reload adopts live job; receipt replay                                                                                                                  |
| Old host/extension | Terminal Pi always uses the extension's own text path | Old host refuses the staged built-in `/prompt` (`unsupported-host`, draft untouched); old extensions/other commands keep the additive fallback, `attachmentAware: false` |

## 5. Tested versions

The current Desktop pin is `@dieulc/workflow` **0.21.0** against Pi SDK **1.12.0**
(`tests/packaging/pi-pins.test.ts` enforces the family equality). The earlier
0.17.10-dev.0/1.7.0 acceptance record is historical. Its automated contract suite
covered the structured grant-only bootstrap and the shared fixture was byte-identical
between W and D (both suites asserted the same SHA-256); a live provider/turn
walkthrough was not re-run for v0.14.0.

Automated evidence is enumerated in
[`refinement-acceptance-2026-11-24.md`](refinement-acceptance-2026-11-24.md) and
[`product/parity.md`](../product/parity.md). Real-artifact, fake-host and
renderer suites cover the contract; the live/manual rows below are separate.

## 6. Honest acceptance limits

- **Semantic quality is human-reviewed, not guaranteed.** The rubric corpus and
  deterministic fake-provider harness check shape, literal/constraint
  preservation, language retention, suggestion consent, evidenced terminology and
  non-execution. They do not prove a candidate is _better_.
- **Not run here.** A live-model quality sample, Playwright composer E2E
  acceptance and real Terminal keyboard runs are recorded as **NOT RUN**, not
  inferred from unit substitutes. See
  [`refinement-acceptance-2026-11-24.md`](refinement-acceptance-2026-11-24.md).
- **Terminal structured images are an accepted difference** — the command handler
  receives no image bytes, and this build does not patch upstream
  `node_modules`.
- **Revocation is forward-looking.** A narrowed policy stops future reads and
  provider requests and prevents a stale apply; it does not recall provider data
  already disclosed in an earlier request.
- **Binary attachments do not survive a full app/renderer process loss**;
  surviving them would require a separate secure draft-blob store this build
  deliberately omits.
- Generic SDK APIs that Workflow does not use are outside this contract and are
  not advertised as supported.
- **Desktop has no delayed-send queue.** While a refinement is live, an ordinary
  prompt or managed-file Send is refused (with a composer notice) instead of
  being queued behind it. Shell and unrelated slash commands are unaffected.
  Terminal's SDK may queue a second submission; that is TUI behaviour, not part
  of the Workflow contract.
- **Historical host-contract limitation (0.17.10-dev.0 snapshot).** The bundled `0.17.10-dev.0` build requires a
  host to register `createWorkflowHostExtension({ buildComposition })` before an
  in-process Orchestrator child may start. Desktop does not register one yet, so
  `orchestrator_start` fails closed with `build_composition_missing` and
  dispatches nothing. Refinement, Plan/Build modes and direct Build are
  unaffected; wiring that host contract is separate work.
- **Real-artifact Electron result application is not yet verified here.** The
  deterministic host-level suite (`tests/host/refinement-cross-host.test.ts`)
  exercises the real artifact's inspect/ask/`prompt_submit` sequence and a
  candidate apply. The Electron spec asserts the button, typed start, the
  “Refining…” strip, no parent turn and cancel; scripting the real child's
  submit turn through the fake provider did not produce an applied candidate, so
  that row is recorded as NOT RUN rather than claimed.
