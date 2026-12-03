# Release pipeline

Pi Desktop ships from `.github/workflows/release.yml`. There is no release-a-machine
step: pushing an annotated `v*` tag builds Windows, Linux and macOS on GitHub-hosted
runners, uploads every installer and every `electron-updater` manifest into a **draft**
GitHub Release, and publishes that release only once all three platforms succeeded.

The repository is public, which is part of the design rather than an accident:

- standard GitHub-hosted runners — macOS included — are free in a public repository;
- Release assets download without a token, which is exactly what `electron-updater`
  needs (`src/main/electron-updater.ts` is the only module that reads the feed);
- the feed URL is derived from `package.json`'s repository and must stay equal to
  `PI_DESKTOP_RELEASES_URL` (`src/shared/updates.ts`), which
  `tests/packaging/release.test.ts` asserts.

Making the repository private again would break the second point (a private repo's
release assets return 404 to end users) and start drawing macOS minutes from the plan's
included compute allowance.

## Triggers

| Event                                               | Builds        | Publishes                                         |
| --------------------------------------------------- | ------------- | ------------------------------------------------- |
| `push` of a `v*` tag                                | yes           | yes, automatically, when all three jobs pass      |
| `workflow_dispatch` with `publish: false` (default) | yes (dry run) | no — artefacts are uploaded as workflow artifacts |
| `workflow_dispatch` with `publish: true`            | yes           | yes (the tag must already exist)                  |

`prepare` resolves the tag (dispatch input, or `v<package.json version>`), refuses a tag
push whose tag disagrees with `package.json`, and refuses a missing
`docs/releases/<tag>.md`. The same file becomes the release body, so it must be final
before the tag is pushed.

## Draft → publish

`electron-updater` cannot see a draft release, so the draft is what makes the feed
atomic: the first moment `latest*.yml` is readable, every installer it names is already
uploaded. A partially uploaded draft is invisible to end users; a half-uploaded _live_
release would break updates for everyone until it was fixed.

```text
prepare   gh release create <tag> --draft --verify-tag --notes-file docs/releases/v0.12.0.md
windows   build → verify → gh release upload *.exe *.blockmap latest.yml --clobber
linux     build → verify → gh release upload *.AppImage *.deb latest-linux*.yml --clobber
macos     build → verify → gh release upload *.dmg *.zip latest-mac.yml --clobber
publish   gh release edit <tag> --draft=false --latest
          then re-reads the feed anonymously and checks a ranged GET per installer
```

`needs: [prepare, windows, linux, macos]` on the publish job is the whole safety
property: a failed or cancelled platform means the release stays a draft.

## Bundled Workflow staging

`resources/extensions/*` is gitignored and is not present in a clean checkout.
Every build stages the pinned Workflow tarball after the host build:

- `checks.yml` runs `npm run workflow:stage` and
  `npm run workflow:verify -- --offline --require-dev` after `build:host`, and
  sets `PI_REQUIRE_WORKFLOW_BUNDLE=1` so the parity suite fails rather than
  skips when the bundle is missing.
- `release.yml` runs the same stage/verify pair after `npm run build` in the
  Windows, Linux and macOS jobs, then `npm run workflow:package:verify` against
  each packaged app so an installer that lost the bundle fails before upload.

### Release pin gate

A `v*` release must ship a **published** Workflow build. `workflow:release:verify`
(`scripts/verify-workflow-release-pin.mjs`) runs in all three release jobs
before their build step and rejects a development pin:

- `source.kind` must be `release` (not `tarball`);
- the version must not carry a `-dev`/`-canary`/`-alpha`/`-beta`/`-rc` suffix;
- the release source must carry an http(s) URL, a tag and a `sha512-` integrity,
  and must not carry a local repo-relative path.

The repository currently pins a **repository-tracked development tarball**
(`resources/workflow/dieulc-workflow-0.17.10-dev.0.tgz`, the single `.gitignore`
exception) so a clean checkout and CI can stage offline. That pin is for
development and private E2E only: the gate intentionally fails, so no `v*`
release is permitted until a separate, authorized release-preparation changeset
publishes the Workflow package, re-pins a genuine release URL/version/integrity
through `workflow:lock`, re-runs staging, verification and packaged acceptance,
and reverts the offline staging flags where fetching is required. Packaged
acceptance and release records must report the actual bundled Workflow version
and source kind from verified metadata.

`workflow:package:verify` (`scripts/verify-packaged-workflow.mjs`) runs the
packaged bytes: the bundled Node, the unpacked host bundle and a clean profile,
with an empty `PATH` and a closed-port proxy. It takes the architecture from
`--arch` (or the host), because `afterPack` prunes every bundle to one
`runtime/node/<platform>-<arch>`. A package that does not carry the runtime it
was asked to verify is rejected before any temporary profile is created, with a
message naming the runtime the package actually contains — for example
`no bundled Node at …/runtime/node/darwin-x64/bin/node for darwin-x64; the
package contains darwin-arm64; pass --arch arm64 (or --node <path>)`. Verifying
one architecture's package with another architecture's interpreter is therefore
only legal through an explicit `--node` override.

## Network resilience

A release performs several kinds of network work: `npm ci` (registry tarballs and,
on both Linux jobs, a `node-pty` → `node-gyp` Node-headers download because the
package ships no Linux prebuild), `runtime:fetch` (nodejs.org), electron-builder
(the Electron zip plus its builder tools), `gh release create/upload/edit`, and
the anonymous `curl` feed checks. The v0.8.0 run failed because electron-builder's
downloader retries a GitHub 504 only for about 12 seconds: `app-builder-lib` wraps
`@electron/get@3.1.0` (which uses `got@11.8.6`) in
`retry({ retries: 3, interval: 2000, backoff: 2000 })` — 2 s, 4 s, 6 s — and all
four runners exhausted that window together.

The workflow now has two retry layers and a verified cache:

- `scripts/package-retry.sh` runs electron-builder three times with 60 s and
  120 s waits, removing `release/` between attempts.
- `scripts/retry.sh` does the same for `npm ci`, `gh release upload` and
  `gh release create`. The `publish` job has no checkout, so its
  `gh release edit` retry is an inline function rather than a script call.
- `scripts/fetch-retry.mjs` retries `runtime:fetch` and `--update-lock` on
  408/425/429/5xx and network errors, honours `Retry-After`, and enforces a
  per-attempt request timeout. The timeout covers the request/headers; the
  caller streams the body under the job timeout.
- The publish job re-checks each manifest and each ranged installer GET five
  times before failing, and every `curl` has a connect/overall timeout.

Release jobs also pin `setup-node` to `24.22.2`, matching
`resources/runtime/node.lock.json`, so the build is reproducible.

`DEBUG=@electron/get:*` is set on each package step, so the log names the
cache decision and the URL instead of a bare `Response code 504`. An
`if: failure()` step prints the cache sizes and the partially built `release/`
tree.

### Install scripts

npm 12 defaults `allowScripts` to **off** and blocks dependency install scripts,
including the implicit `node-gyp` build for a package with a `binding.gyp`.
`package.json` therefore carries a version-pinned approval for `node-pty`
(`"node-pty@1.1.0": true`), and `tests/packaging/native-install.test.ts` fails
when a bump forgets the review. Approve the minimum with
`npm approve-scripts --allow-scripts-pending` (never `--all`), and keep the
`node scripts/check-native-terminal.mjs` step in `checks.yml`: it loads the
module right after `npm ci`, so a policy change is a red job rather than a
Linux package whose terminal cannot start.

### Caching

Each build job restores and saves `actions/cache` entries for:

- `${{ runner.temp }}/electron-cache` — electron-builder's Electron zips,
  selected explicitly with `-c.electronDownload.cache=...`;
- `${{ runner.temp }}/electron-builder-cache` — `ELECTRON_BUILDER_CACHE`, the
  NSIS / winCodeSign / AppImage / fpm / 7zip tools.

Only successful jobs save the cache (`if: success()`), and the key carries a
`release-v1-` segment: bump it to discard a bad cache without changing a
dependency. This is deliberately not the `setup-node` npm cache: `node_modules`,
`~/.npm` and the dependency tree are never restored. The cached entries are the
Electron zips and builder-tool archives that electron-builder verifies against
`SHASUMS256.txt` and its hardcoded tool checksums; a tampered archive fails
verification rather than reaching an installer. node-gyp headers are not cached
because the workflow cannot independently verify them; `npm ci` is retried
instead. The release workflow runs on tags and `main` only, and a pull request
cannot write the base-branch cache. The cache is best-effort: a cold tag cache
still has both retry layers.

### Timeouts

A stalled download used to consume the six-hour job default. The jobs now time
out at 10 minutes for `prepare`, 60 for Windows/Linux, 90 for macOS and 15 for
`publish`; a stuck request fails while the log still has the attempt banners.

## Per-platform build contract

Each job builds on its own OS and asserts the finished artefacts, not the build log.

| Platform | Runner                                           | Artefacts                                                                            | Manifests                                    |
| -------- | ------------------------------------------------ | ------------------------------------------------------------------------------------ | -------------------------------------------- |
| Windows  | `windows-latest` (bash)                          | `Pi-Desktop-<v>-win-x64-setup.exe`, `…-setup.exe.blockmap`, `…-win-x64-portable.exe` | `latest.yml`                                 |
| Linux    | `ubuntu-24.04` (x64), `ubuntu-24.04-arm` (arm64) | `…-linux-x86_64-appimage.AppImage`, `…-linux-amd64-deb.deb`, and the `arm64` pair    | `latest-linux.yml`, `latest-linux-arm64.yml` |
| macOS    | `macos-latest` (arm64 M1)                        | `…-mac-arm64.dmg`, `…-mac-x64.dmg`, `…-mac-arm64.zip`, `…-mac-x64.zip`               | `latest-mac.yml`                             |

`${os}` renders as `win`/`linux`/`mac` and `${arch}` as `x64`, `x86_64`, `amd64` or
`arm64` depending on the target, which is why `scripts/release-assets.mjs` encodes the
literal names instead of globbing for extensions. It runs in every job and fails when an
artefact is missing or when a manifest names a file that is not there — the two failures
that look like success until an installed app tries to update. The Linux job passes
`--arch <x64|arm64>` because the matrix builds one architecture per job: the guard then
expects only that arch's AppImage, deb and `latest-linux*.yml`, and omitting the flag
asks for both (what a local `npm run package:linux` produces).

Runtime fetching order matters in the Linux and macOS jobs: `runtime:fetch` writes
`resources/runtime/bin` for the **last** `--platform` it is given, and `runtime:verify`
executes that shim, so the foreign architecture is fetched first with `--skip-shims` and
the host architecture last.

### Windows

The release job runs `npm run build`, `runtime:fetch -- --platform win32-x64` and
`runtime:verify` as separate steps, then packages with electron-builder. Splitting them
means a transient-download retry never rebuilds the app or refetches the runtime;
`npm run package:win` remains the local one-shot equivalent. The job asserts that
`release/win-unpacked/resources/runtime/node` holds **exactly** `win32-x64` (the
`afterPack` prune), that `app-update.yml` names the GitHub provider, and that
`build-info.json` reports `channel: "release"` and the expected version.

### Linux

`dpkg-deb -I` checks the control fields and `dpkg-deb -c` proves the package contains the
bundled runtime (outside the asar), exactly one `linux-*` runtime, the unpacked host
bundle and the `.desktop` entry. AppImages are checked for the ELF magic and a size
above 150 MB — a truncated AppImage is the classic packaging failure.

Linux remains **beta**: the `.deb`/AppImage are built and inspected on a real Ubuntu
host, but a real install and first session on a desktop are not part of CI.

### macOS

macOS is **beta** too, and for a firmer reason: no human has launched it.

The bundle is ad-hoc signed (`-c.mac.identity=-`, `CSC_IDENTITY_AUTO_DISCOVERY=false`)
because no Apple Developer identity exists. Ad-hoc is the minimum for Apple Silicon — an
unsigned arm64 bundle reports "damaged" once quarantined — but it is still a real
signature, so the job requires:

- `codesign --verify --deep --strict` to pass for **both** `.app` bundles;
- `spctl -a` to say `rejected` and never `damaged` (notarization is what would make it
  accepted; that needs a Developer ID);
- the packaged `Contents/Resources/runtime/bin/pi --version` to run under
  `env -i PATH=/usr/bin:/bin`, and the bundled
  `runtime/node/darwin-arm64/bin/node --version` — this is what proves the
  `app.asar.unpacked` paths survive packaging;
- `build-info.json` to report `channel: "release"` and `macSigning: "adhoc"`;
- the packaged `node-pty` tree to carry the idempotent helper-path patch, and its
  `spawn-helper` to exist, be executable and be signed.

Each `.app` is verified with the architecture it carries: the arm64 bundle
(`release/mac-arm64`) with `--arch arm64`, the x64 bundle (`release/mac`) with
`--arch x64`. `afterPack` prunes each to its own runtime, so the x64 package holds
only `runtime/node/darwin-x64`, and asking the verifier for `--arch arm64` on it is
a rejection, not a test failure. The x64 interpreter is a thin x64 binary that only
runs under Rosetta, which the hosted image does not install: when
`arch -x86_64 /usr/bin/true` succeeds the job warms the translation with
`arch -x86_64 "$x64_node" --version` and runs the verifier with the same 180 s
budget the PTY step uses; otherwise it asserts the packaged `darwin-x64` Node is
present but does not execute it, verifies the bundle with the arm64 interpreter
through `--node "$arm_node"`, and records the substitution as a `::warning::` plus
a step-summary line. Both paths still check the bundle content and its twelve
acceptance rows; only which interpreter starts the packaged host depends on
Rosetta.

The PTY smoke opens a real shell from the **arm64** bundle. The runner is arm64, so the
x64 bundle only runs when Rosetta is installed; the job exercises it when
`arch -x86_64 /usr/bin/true` succeeds, and otherwise records the skip in the summary
after asserting the x64 helper, its mode, its signature and the packaged patch. A
hosted runner does not install Rosetta, so plan on the structural path there.

A 15-second launch of the packaged `.app` is recorded in the run summary with
`continue-on-error`, because a macOS runner may have no GUI session. It is evidence, not
a gate.

`latest-mac.yml` is a single file for both arches; the job prints it into the summary so a
dry run can confirm that both `-arm64.` and `-x64.` zips are listed before the tag is cut.

#### Why macOS updates are download-only

Squirrel.Mac validates a downloaded update against the running app's _designated
requirement_. An ad-hoc signature's requirement is cdhash-based and changes with every
build, so an in-app update can never install — it fails with
`Code signature … did not pass validation`.

Rather than offer a button that must fail, `resolveUpdateSupport` refuses the updater on
macOS unless `build-info.json` says `macSigning: "developer-id"` (one predicate,
`inAppUpdatesAllowed`, shared with the port construction in `src/main/index.ts`). The
Settings card then shows **Manual updates** and links to the Releases page, and
`describeUnsupported` explains where updates come from.

Restoring in-app macOS updates needs either the Apple Developer Program (Developer ID +
notarization, the only friction-free option) or a stable **self-signed** certificate whose
designated requirement stays constant across releases. Both are backlog items; neither
changes anything outside `release.yml`, the workflow secrets and `PI_MAC_SIGNING`.

## Dry run

```bash
gh workflow run release.yml --ref <branch> -f publish=false
```

Run this on the exact commit that will be tagged **before** pushing the tag. Same
builds, same assertions, no release. Each job uploads its installers and manifests as a
workflow artifact (`windows-<v>`, `linux-<arch>-<v>`, `macos-<v>`), which is how a new
platform is validated before anything is published. In the log, check the
`actions/cache/restore` and `save` lines, the `@electron/get:*` URL lines and the
`attempt N/3` package banners. Artifact storage is free on a public repository; they
still expire, so download what you need.

## Product site

The public site is `https://dieuluucanh.github.io/pi-desktop/`. It lives in
`site/` (Astro + Starlight, its own `package-lock.json`) and is deployed by
`.github/workflows/pages.yml` on a push to `main` and by `workflow_dispatch`.
There is deliberately no `release: published` trigger: the release workflow
publishes with the repository `GITHUB_TOKEN`, and GitHub suppresses workflow runs
for events generated by that token. The version bump and
`docs/releases/<tag>.md` are merged to `main` before the tag, so the `main`
deploy already carries the release content.

The site's installer buttons link directly at the versioned release assets
(`…/releases/download/v<version>/Pi-Desktop-<version>-<suffix>`), so they download
without JavaScript. A small client script then makes one anonymous request to the
public Releases API and applies the newest **published** release. It never treats
an older release as an upgrade: if `releases/latest` is behind the version the
page was built for (the normal window between the Pages deploy and the release
publish), the buttons keep the newest installer that actually exists and the
status line says `Latest published v<old> · v<new> is publishing`. That
behind-build answer is deliberately not cached, so the next load after `publish`
switches to the new release; a release at or ahead of the build is cached for ten
minutes. If the request fails, the static build links stay. The site is built
from `main` before the tag is pushed, so in that window the newest version's links
can briefly 404 for visitors without JavaScript; with JavaScript the page offers
the previous published installer and names the pending version instead of
silently presenting it as latest. Release asset names are **not** renamed for the
site — they are part of the updater manifests and the release guard. The site
build checks every internal link and anchor against the GitHub Pages base path.

One-time setup: Settings → Pages → Source = **GitHub Actions**. The site build
regenerates docs from `docs/`; never edit generated content under
`site/src/content/docs/`.

## Cutting the next release

Before bumping the app version, check the agent the build will bundle:

- `npm run pi:status` prints the pinned Pi agent against npm's `latest`. If it is
  behind, merge the daily `pi-agent-watch` PR (or run `npm run pi:update`) before
  writing the notes. A major release is reported, never taken automatically.
- `prepare` repeats the check and **warns** by default. Pass
  `require_latest_pi=true` to the dispatch to make a stale agent a hard failure.
  An unreadable npm registry is always a warning: a release must not depend on
  npm being up.

1. Bump `package.json` (`npm version <v> --no-git-tag-version`) and the lockfile.
2. Write `docs/releases/v<v>.md` — it becomes the release body. `tests/packaging/release.test.ts`
   requires `## Known limitations` and the phrases `Unsigned builds`, `macOS and Linux are
beta`, `Upstream` and `Verified structurally, not on a live machine`; update the guide,
   README, docs index, backlog and traceability with the same version.
3. Run the gates, merge to `main`, push.
4. Dry-run the release commit before tagging:
   `gh workflow run release.yml --ref main -f publish=false`. Confirm the cache
   restore/save, the `@electron/get:*` URL lines and the `attempt N/3` package
   banners. This is the only step that exercises the complete pipeline before a tag.
5. `git tag -a v<v> -m "Pi Desktop v<v>" && git push origin v<v>`.
6. Watch the run: `prepare` creates the draft, three builds upload, `publish` flips it and
   verifies the feed anonymously. If a build fails on an upstream 5xx, a timeout or a
   truncated download, run `gh run rerun <id> --failed`: the draft is reused and uploads
   are `--clobber`. If the failure is deterministic (a wrong command, archive name or
   platform config), land the fix and cut a **new patch release**; never move the tag.
   Delete the stale draft when a new patch supersedes it and keep the old tag as history.
7. Install from the published URL on each platform you can reach and record what you did
   not verify.
8. Confirm `https://api.github.com/repos/dieuluucanh/pi-desktop/releases/latest` returns
   the new tag first, then the site shows the new version and its release-notes page, and the
   primary download resolves to the new installer. If the release run is still uploading, the
   site intentionally keeps the previous published installer and says `v<new> is publishing`;
   that is not a site failure. If the site lags after `releases/latest` has advanced (for example
   a tag was cut from a commit that never reached `main`), run the Pages `workflow_dispatch`
   and investigate why.

## Failure modes this pipeline is built against

| Failure                                  | Guard                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------ |
| Tag does not match `package.json`        | `prepare` exits 1 before building                                        |
| Missing release notes                    | `prepare` exits 1 (the body would be empty)                              |
| One platform fails after others uploaded | the release stays a draft; nothing is served                             |
| Forgot a manifest                        | `scripts/release-assets.mjs` per job; the publish step re-reads all four |
| Manifest names an uploaded-soon file     | the asset guard checks the file exists locally, before upload            |
| Wrong runtime in a package               | `afterPack` prune + per-package runtime assertion                        |
| Broken mac signature                     | `codesign --verify` + the `damaged` check                                |
| Feed not actually public                 | anonymous `curl` in the publish job, no token                            |
| Upstream 5xx during a download           | two retry layers (`package-retry.sh`, `retry.sh`, `fetchWithRetry`)      |
| Stalled download                         | per-request timeouts + 10/60/90/15-minute job timeouts                   |
| npm registry 5xx                         | npm fetch retries + `scripts/retry.sh 3 30 -- npm ci`                    |
| Upload or publish API 5xx                | `scripts/retry.sh` with `--clobber`; inline publish retry                |
| Retry budget exhausted                   | the job fails and the release stays a draft; rerun or cut a new patch    |
| Cache poisoning                          | checksum-verified upstream archives; no `node_modules`/npm cache; tags   |
| Tag cache miss                           | best-effort cache; both retry layers still run                           |
| Two releases racing                      | `concurrency: release-<ref>`, `cancel-in-progress: false`                |

### The bundled Pi agent (2026-11-15 update-channels plan)

- **A stale agent does not block a release by default.** `prepare` prints the
  bundled and latest versions in the job summary and annotates a warning; the
  build proceeds. `require_latest_pi=true` is the opt-in hard gate.
- **A registry failure never blocks a release.** If `npm view` cannot answer,
  `prepare` says the check is inconclusive and continues.
- **The bump happens before the tag.** `pi-agent-watch.yml` opens a PR when a
  minor/patch is published; the tag build always installs the committed lockfile.

## Native terminal (`node-pty`)

`node-pty` 1.x is N-API, so a binary is ABI-stable across the bundled Node 24
and Electron; `electron-builder.yml` sets `npmRebuild: false` so packaging never
replaces it. `afterPack` prunes the module to the target platform/arch and
**fails the package** when no usable binary survives, when `out/host/terminal.mjs`
is missing, when a Linux tree still carries `build/Release/pty.node`, or when the
ELF needs more than the support floor.

`node-pty@1.1.0` ships prebuilds only for macOS and Windows. Linux has none, so
each Linux job runs `npm run pty:linux -- --arch ${{ matrix.arch }}`, which
compiles in a pinned `debian:bullseye` container (glibc 2.31, GCC 10 →
`GLIBCXX_3.4.28`) and writes
`node_modules/node-pty/prebuilds/linux-<arch>/pty.node` plus `BUILD-INFO.json`
(node-pty version, Node, image digest, measured floor). `build/` is deleted
because node-pty's loader prefers it over `prebuilds/`.

The runners are pinned (`ubuntu-24.04`, `ubuntu-24.04-arm`). `ubuntu-latest` had
moved to a 26.04-era glibc (2.42), and the v0.8.0 AppImage shipped a binary that
could not load on Linux Mint 22 (2.39). The image digest is resolved before the
build, so `BUILD-INFO.json` names exactly what compiled it.

The container build is deliberately self-contained, because the first dry run of
this release failed on both points:

- Debian 11 has left security support, so `deb.debian.org` still serves the
  `bullseye-security` index while its pool 404s. The script rewrites
  `/etc/apt/sources.list` to `archive.debian.org` with `check-valid-until=no`.
- The image has no system Node and the module is compiled from a `/tmp` copy,
  so the bundled Node goes on `PATH` and the workspace `node_modules` on
  `NODE_PATH` (`binding.gyp` requires `node-addon-api`).

`afterPack` also **fails a macOS package** whose `prebuilds/darwin-<arch>/`
lacks an executable `spawn-helper`: node-pty execs it to allocate the PTY, the
npm tarball stores it `0644`, and a broken one only surfaces as
`posix_spawnp failed` on the first terminal open.

The same helper exposed a second defect: node-pty 1.1.0 rewrites `app.asar` to
`app.asar.unpacked` unconditionally, so a module that already lives under
`app.asar.unpacked` resolves `app.asar.unpacked.unpacked/spawn-helper` and every
macOS spawn fails. `afterPack` patches the packaged `lib/unixTerminal.js` to make
that rewrite idempotent (mirroring [node-pty #924](https://github.com/microsoft/node-pty/pull/924))
and throws when the upstream source no longer matches, so a dependency bump
re-opens the decision instead of silently shipping it.

Verification, in order:

- `readelf --version-info` in `afterPack` rejects a binary above the floor;
- the `.deb` listing must contain the pinned prebuild and `terminal.mjs`, and no
  `build/Release/pty.node`;
- `scripts/verify-packaged-terminal.mjs` opens a real PTY from the unpacked app,
  the `.deb` and the AppImage, then runs once more inside `debian:bullseye` with
  the app's own bundled Node — the only place where "it loads on the runner"
  cannot hide a floor mismatch. On macOS it requires the packaged
  `spawn-helper` to exist and be executable first, and a spawn failure names the
  shell, the cwd and the helper's mode instead of only the opaque
  `posix_spawnp failed`.

The `linux.target` entries in `electron-builder.yml` deliberately carry **no**
`arch` list: a pinned list overrides `--x64`/`--arm64`, so each job would package
both architectures and `afterPack` would fail on the one whose runtime the job
did not fetch. The publish job still gates on `[prepare, windows, linux, macos]`
because the matrix aggregates under `linux`.

npm 12 blocks dependency install scripts by default, including implicit node-gyp
builds; see [Install scripts](#install-scripts) for the pinned `allowScripts`
approval.
