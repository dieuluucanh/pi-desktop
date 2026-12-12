#!/usr/bin/env node
/**
 * Release-pin gate for the bundled Workflow artifact.
 *
 * A Desktop `v*` release must ship a **published** Workflow build. A
 * development pin — `source.kind: "tarball"` and/or a `-dev.N` version — is
 * fine for local/CI development and private end-to-end tests, but it must never
 * be packaged into an installer. This script is the one place that decision is
 * made, and it runs in every release job *before* the build/upload steps.
 *
 * It validates the existing lock schema (it never re-implements staging) and
 * then applies the release-only rule:
 *
 *   - `source.kind` must be `release`;
 *   - the version must not carry a development pre-release suffix;
 *   - a release source must carry a resolvable URL, tag and integrity.
 *
 * Exit codes: 0 accepted, 1 rejected (with a remediation), 2 usage error.
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(SCRIPT_DIR, "..");
const LOCK_FILE = "resources/workflow.lock.json";

const DEV_VERSION = /-(?:dev|canary|next|alpha|beta|rc)[.-]/i;
const RELEASE_KIND = "release";

const HELP = `Verify the bundled Workflow pin may ship in a release

  node scripts/verify-workflow-release-pin.mjs [flags]

  --root <dir>   repository root (default: this checkout)
  --json         machine-readable result
  --help         this text

A development pin (tarball source or -dev.N version) is rejected: publish the
Workflow package, re-pin its release URL/integrity with \`npm run workflow:lock\`,
then rerun staging and packaged acceptance.
`;

function fail(message) {
  const error = new Error(message);
  error.code = "usage";
  throw error;
}

export function parseArgs(argv = []) {
  const options = { root: DEFAULT_ROOT, json: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--root") {
      const value = argv[++index];
      if (typeof value !== "string" || value.startsWith("--")) fail("--root needs a value");
      options.root = resolve(value);
    } else if (arg === "--json") options.json = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else fail(`unknown argument: ${arg}`);
  }
  return options;
}

/**
 * Pure verdict for one lock document. Returns the problems in the order a
 * maintainer can act on them; an empty array means "releaseable".
 */
export function checkReleasePin(lock) {
  const problems = [];
  if (!lock || typeof lock !== "object") {
    return ["the lock is not a JSON object"];
  }
  const version = typeof lock.version === "string" ? lock.version.trim() : "";
  if (version.length === 0) {
    problems.push(`lock version is missing in ${LOCK_FILE}`);
  } else if (DEV_VERSION.test(version)) {
    problems.push(
      `lock version ${version} is a development build; publish the Workflow package and re-pin the release before tagging`,
    );
  }

  const source = lock.source;
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    problems.push("lock source is missing");
    return problems;
  }
  const kind = typeof source.kind === "string" ? source.kind : "";
  if (kind !== RELEASE_KIND) {
    problems.push(
      `lock source.kind is "${kind || "missing"}"; a v* release needs a published release pin, not a local tarball`,
    );
  }
  if (kind === RELEASE_KIND) {
    if (typeof source.url !== "string" || !/^https?:\/\//.test(source.url)) {
      problems.push("release source.url must be an http(s) artifact URL");
    }
    if (typeof source.tag !== "string" || source.tag.length === 0) {
      problems.push("release source.tag is missing");
    }
    if (typeof source.integrity !== "string" || !source.integrity.startsWith("sha512-")) {
      problems.push("release source.integrity must be a sha512 digest");
    }
    if (typeof source.path === "string" && source.path.length > 0) {
      problems.push("release source must not carry a local repo-relative path");
    }
  }
  if (lock.package !== "@dieulc/workflow") {
    problems.push("lock package is not @dieulc/workflow");
  }
  return problems;
}

export function verifyReleasePin({ root = DEFAULT_ROOT } = {}) {
  const lockPath = join(root, LOCK_FILE);
  let lock;
  try {
    lock = JSON.parse(readFileSync(lockPath, "utf8"));
  } catch (error) {
    return {
      ok: false,
      lockPath,
      version: null,
      sourceKind: null,
      problems: [
        `cannot read ${LOCK_FILE}: ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  }
  const problems = checkReleasePin(lock);
  return {
    ok: problems.length === 0,
    lockPath,
    version: typeof lock.version === "string" ? lock.version : null,
    sourceKind: typeof lock.source?.kind === "string" ? lock.source.kind : null,
    problems,
  };
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const result = verifyReleasePin({ root: options.root });
  if (options.json) {
    process.stdout.write(
      `${JSON.stringify({
        ok: result.ok,
        version: result.version,
        sourceKind: result.sourceKind,
        problems: result.problems,
      })}\n`,
    );
  } else if (result.ok) {
    process.stdout.write(
      `verify-workflow-release-pin: @dieulc/workflow@${result.version} (${result.sourceKind}) may ship in a release\n`,
    );
  } else {
    process.stderr.write(
      "verify-workflow-release-pin: this Workflow pin must not ship in a release\n",
    );
    for (const problem of result.problems) process.stderr.write(`  - ${problem}\n`);
  }
  return result.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = main();
  } catch (error) {
    process.stderr.write(
      `verify-workflow-release-pin: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 2;
  }
}
