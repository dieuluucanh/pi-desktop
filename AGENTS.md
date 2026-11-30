# Repo conventions

Pi Desktop is an Electron app that hosts the Pi coding agent. The plan is the
authority: **`.pi/plans/2026-09-19-pi-desktop-core-first-rebaseline.md`** (the
executable step list — core-first: Pi agent GUI first, Pi for Office re-homed as
an optional integration), with `.pi/plans/2026-09-18-pi-desktop-app.md` as the
design authority for everything the plan does not amend. `.pi/plans/*` is
gitignored, so keep it in sync locally.

## Layout

```text
src/main/        Electron main process (windows, app menu, IPC router, supervisor, office wiring)
src/main/office/ UI-free Office setup backend (detect, registry, manifest, sideload, verify, wizard)
src/main/packages/ Pi-compatible package plumbing for pre-host bootstrap
src/git/         the git engine (runner, repo, status, diff, service) — pure Node
src/checkpoints/ the shadow-repo checkpoint engine, its fs adapter and config — pure Node
src/extensions/  the app's own Pi extension (run snapshots + /checkpoint) — pure Node, no SDK import
src/preload/     the only place that touches contextBridge/ipcRenderer
src/renderer/src/layout/   app chrome: sidebar, tab strip, status bar, palette
src/renderer/src/rail/     the docked panel rail: the always-visible menu strip, its
                           three menu bodies (Source Control, Checkpoints, Documents)
                           and their dialogs
src/renderer/src/views/    one module per full-page view (welcome, session, settings, …)
src/renderer/src/ui/       owned primitives on Radix (button, dialog, scroll area, …)
src/renderer/src/state/    renderer view state (zustand); never talks to a Pi host directly
src/renderer/src/styles/   tokens.css is the only source of theme values (Tailwind v4 @theme)
src/host/        Pi host process: runs the SDK under the bundled Node runtime
src/shared/      types + constants shared by all of the above (ipc.ts is the IPC allowlist)
packages/checkpoints/  the publishable @dieulc/checkpoints package (tracked metadata, generated index.mjs)
resources/       vendored Office manifest, fetched Node/npm runtime
site/            public Astro/Starlight site + docs build (separate package and lockfile)
tests/           vitest: node project (tests/**) + jsdom renderer project (tests/renderer/)
```

## Hard rules

1. **`src/main/office/**`, `src/main/packages/**`, `src/host/**`, `src/git/**`,
   `src/checkpoints/**` and `src/extensions/**` never import `electron`** — and
   neither do `src/main/git-service.ts` / `src/main/checkpoint-service.ts`. They
   are pure Node so they stay unit-testable and can run in the host process; the
   Electron facts (`trashItem`, window focus, the Office pane registry) arrive as
   injected ports. Enforced by `tests/architecture/no-electron-in-core.test.ts`.
2. **All filesystem/platform access goes through an injected port** (`FsPort`,
   `CommandRunner`, `FetchLike`, `openPath`, `now`, `sleep`). No `node:fs` calls
   directly in modules that need tests.
3. **Never hand-write Pi state.** `settings.json`, `auth.json`, `models.json`
   and session JSONL files are written through the SDK managers
   (`SettingsManager`, `ModelRuntime`, `SessionManager`) or, pre-host, through
   the atomic helpers in `src/main/packages/settings.ts`.
4. **SDK contact stays inside `src/host/sdk/*`** so a pi upgrade touches one
   directory. `src/extensions/**` mirrors the few SDK members it uses as a
   structural interface instead of importing them — that is what lets
   `packages/checkpoints/index.mjs` load with no `node_modules` beside it.
5. **User data is never overwritten on parse failure.** Malformed JSON throws
   (`SettingsParseError`) and is surfaced, not repaired silently.
6. **Every new module ships with unit tests in the same step**, using the
   in-memory ports where possible.
7. **Checkpoint writes never touch the project's `.git`.** Every checkpoint
   invocation is `git --git-dir=<profile>/checkpoints/<key> --work-tree=<project>`,
   and the shadow repo's `info/exclude` carries the default ignores. See
   `docs/architecture/source-control.md`.
8. **The checkpoint config has one writer.** `prefs.checkpoints` is the source;
   main projects it to `<profile>/checkpoints/config.json`, and the host-side
   extension only reads it. Never add a second writable copy.
9. **Safe mode must hard-disable the checkpoint extension.** `noExtensions` does
   _not_ gate `additionalExtensionPaths` — use
   `checkpointExtensionLoaderOptions` in `src/host/safe-mode.ts`, which is the one
   place the decision is made.
10. **The site is generated from `docs/`.** `site/src/content/docs/` generated
    files are gitignored; edit `docs/` and run `npm run site:sync`. The site
    never imports app/Electron code and its dependencies stay in
    `site/package-lock.json`.
11. **`node-pty` is imported only by `src/host/pty-node.ts`.** The terminal host
    (`src/host/terminal-main.ts`) must not import the Pi SDK, and a `terminal`
    tab is never `isHostBackedTab`. Packaging must keep `npmRebuild: false` and
    let `afterPack` prune the prebuilds to the target platform/arch.

## Desktop development safety

- Launch interactive test instances through **`npm run dev`** (fully isolated by
  default). Use **`npm run dev:shared-agent`** only when requested for UI testing
  with the normal `~/.pi/agent` settings/authentication/extensions. Do not bypass
  the supervisor with `dev:electron`, `electron-vite`, or a direct Electron launch.
  Automated E2E tests retain their own private test directories.
- Desktop `userData` is always private under the OS-local `PiDesktop-Dev` root
  (Windows: `%LOCALAPPDATA%/PiDesktop-Dev`). Isolated mode uses `user-data/` and
  `agent/`; shared-agent mode uses `user-data-shared-agent/` and the canonical
  `~/.pi/agent`, not an inherited `PI_CODING_AGENT_DIR`. Separate mode-specific
  Desktop state prevents restoring another profile's tabs. Neither mode copies
  production Desktop layout. Dev data persists between runs.
- Shared-agent mode is **writable, not a sandbox**: global settings, credentials,
  packages/extensions and sessions are shared with normal Pi. Never open the same
  session concurrently in stable and dev apps. Use fully isolated `npm run dev`
  for migrations, settings/session persistence, package management and destructive
  tests. Do not edit/update stable extension files while testing their dev copy.
- Both modes clear inherited Desktop runtime, session and subagent routing
  overrides and leave the parent environment unchanged. Keep the installed stable
  app and its Desktop data untouched; never install an experimental build over it.
  Prefer an external terminal; stop dev with Ctrl+C in its launcher terminal.
- Never kill processes by executable name (`electron.exe`, `node.exe`, etc.).
  Stop only the identified development PID/tree; never stop a port owner without
  first verifying that it belongs to this development run.
- Isolation is not an OS sandbox. Use disposable projects for destructive tests;
  do not enable Office/native integrations unless explicitly testing their
  shared external resources. Do not run competing watchers/builds in one checkout.
- Do not weaken this isolation policy without explicit user approval.

## Style

- TypeScript strict, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`.
- Relative imports, no path aliases.
- Prettier: 100 columns, double quotes, semicolons, trailing commas.
- ESLint flat config; `npm run lint` must be clean.
- Renderer styling: Tailwind v4 utilities plus `src/renderer/src/ui/*` primitives
  (shadcn-style, built on Radix). Never hard-code a colour, radius or font — add
  or use a token in `src/renderer/src/styles/tokens.css`.
- Global keyboard accelerators belong to the Electron menu (`src/main/menu.ts`),
  which forwards typed `MenuCommand`s to the renderer; the renderer only owns
  keys local to a component (command palette, dialogs, composer).
- Tests: `npm test` (vitest, node + renderer projects). `npm run typecheck` runs
  both TS projects.

## Workflow

- `npm run dev` starts the Electron app with main/preload watch, the host bundle
  watch and the renderer dev server, with automatic development data isolation.
  `npm run dev:shared-agent` explicitly shares `~/.pi/agent` while retaining private
  Desktop data and the same build/watch/cleanup supervisor.
- `npm run build` builds the host bundle plus main/preload/renderer.
- `npm run build:extension` builds `packages/checkpoints/index.mjs`;
  `npm run verify:extension` checks the package/tarball contract.
- `npm run release:extension:status` compares the package with npm;
  `npm run release:extension -- --bump patch --branch dev --yes` publishes it.
- `npm run site:dev`, `site:check`, `site:build` and `site:screenshots` work in
  the isolated `site/` package; `site/check-links.mjs` verifies the GitHub Pages
  base path. The site deploys from `main` via `.github/workflows/pages.yml`.
- `npm run package:win|mac|linux` produces installers locally (unsigned; signing is backlog
  B1/B2). Releases themselves are cut by pushing a `v*` tag:
  `.github/workflows/release.yml` builds all three platforms, uploads installers and
  `latest*.yml` manifests to a draft Release, and publishes it only when all three pass.
  See `docs/architecture/release-pipeline.md`; `npm run release:assets -- --platform <p>
--dir release --version <v>` checks a local `release/` before anything is uploaded.
- One plan step per change set; commit as `feat(<area>): <what> (plan step N)`.
- Gates before every commit: `npm run format:check && npm run typecheck && npm run lint && npm test && npm run build`.
  Assert exit codes without piping (`cmd > /tmp/x.log 2>&1; echo $?`).
