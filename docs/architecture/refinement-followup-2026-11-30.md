# Prompt-refinement follow-up: fresh-session lifecycle (2026-11-30)

The first implementation advertised the `composer-transform-v1` capability
correctly but `/prompt` still did nothing on a fresh session. Three independent
defects were found by source tracing and are fixed in this changeset.

## Defects

0. **The bundled Workflow never loaded at all (Desktop host).** `createCore`
   built the SDK runtime request without the resolved `workflowBuiltin`, so the
   named-builtin factory never reached the resource loader. The app reported the
   builtin as `registered` on `host.hello` while the session had **zero**
   Workflow commands and **zero** contributions — no `/prompt`, no Refine
   control, nothing. That is why `/prompt` looked like a no-op in both isolated
   and shared-agent dev sessions. Fix: forward `request.workflowBuiltin` into
   `createSdkSessionRuntime`. After the fix the same real host reports 24
   Workflow commands and publishes the unchecked control immediately.
1. **Fresh-session publication deadlock (Workflow).** The composer adapter was
   created only by `/prompt-refine` and its companion. `session_start` created
   and probed the contribution publisher but never the adapter, and
   `composerContributionInput()` returns `undefined` while the adapter is
   absent, so a brand-new session published every Workflow contribution
   _except_ the refine control. The renderer then refused the built-in `/prompt`
   and the only notice was the global status-bar hint — which reads as "nothing
   happened". Fix: the adapter is created (or rebound) during `session_start`
   before the contribution probe, passively, with no model work.
2. **Incompatible binding identities.** Desktop synthesized
   `bindingId: "tab:<id>"`, while the extension used its SDK session id and its
   own generation counters; the four-field binding could never match, so a
   host-minted operation was refused as `invalid-binding`. Fix: the host mints
   one canonical binding (unpredictable id + host generation) and publishes it on
   the capability hello **and** on `SessionSnapshot.composerTransform`; both
   consumers adopt that identity. The renderer no longer synthesizes one.
3. **Candidate/status revision conflation.** The real adapter emits its first
   candidate as revision `1`, while the host incremented a status sequence and
   rejected any candidate `<=` it, so the genuine result was always discarded.
   Fix: candidate identity is compared only with the previous candidate; the
   status sequence advances independently. The reducer also ignores an older
   candidate frame on the direct path.

## Evidence

| Check                                                                  | Result                            |
| ---------------------------------------------------------------------- | --------------------------------- |
| `composer-fresh-readiness.test.ts` (real entrypoint, no prior toggle)  | pass                              |
| `refinement-cross-host.test.ts` fresh-session control                  | pass                              |
| host candidate-1-after-progress / older-candidate                      | pass                              |
| reducer candidate ordering                                             | pass                              |
| `workflow:verify -- --offline --require-dev`                           | pass (0.17.7-dev.0, 2 copies)     |
| `workflow:release:verify`                                              | fails by design (development pin) |
| real host session: 24 Workflow commands + immediate unchecked control  | pass                              |
| real-Workflow Electron regression (`workflow-refinement-real.spec.ts`) | pass (2/2)                        |
| protocol-fixture Electron suite (`composer-refinement.spec.ts`)        | **14/16 fail**                    |

The protocol-fixture suite is a **known regression** of the correct fix: it installs a
synthetic publisher and used to pass only because the bundled Workflow never loaded.
Now that it really loads, that suite's fixture logs repeated `probe` events but no
`started`, and its control is not found. It is recorded here rather than deleted or
silently skipped; the real-artifact suite above covers the user-visible behaviour.

The Electron regression launches the **bundled** artifact (no fixture publisher),
opens a fresh session, asserts the unchecked control appears with no
`/prompt-refine`, then types `/prompt <text>` as the first refinement action and
asserts a real refinement starts with the draft preserved.

## Rollout limit

The fix changes the **staged** artifact and the Desktop host. It does not touch
an installed `~/.pi/agent/extensions/workflow` copy, which can replace the
builtin in `dev:shared-agent`. Normal shared-agent refinement therefore stays on
the old copy until the user separately authorizes updating it.
