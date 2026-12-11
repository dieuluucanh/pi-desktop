import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// @ts-expect-error -- plain ESM script without type declarations.
import { checkReleasePin, verifyReleasePin } from "../../scripts/verify-workflow-release-pin.mjs";

/**
 * Release-pin gate (prompt-refinement follow-up).
 *
 * A development Workflow pin (`source.kind: "tarball"` and/or a `-dev.N`
 * version) is legitimate for local development and private E2E, but it must
 * never be packaged into a Desktop `v*` release. These tests pin that rule and
 * prove the shipped lock is currently blocked — the gate is the mechanism, not
 * a claim that the repository is release-ready.
 */

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

const RELEASE_LOCK = {
  package: "@dieulc/workflow",
  version: "0.17.7",
  source: {
    kind: "release",
    tarball: "dieulc-workflow-0.17.7.tgz",
    url: "https://registry.npmjs.org/@dieulc/workflow/-/workflow-0.17.7.tgz",
    tag: "@dieulc/workflow@0.17.7",
    integrity: "sha512-abc",
  },
};

const DEV_TARBALL_LOCK = {
  package: "@dieulc/workflow",
  version: "0.17.8-dev.0",
  source: {
    kind: "tarball",
    tarball: "dieulc-workflow-0.17.8-dev.0.tgz",
    path: "resources/workflow/dieulc-workflow-0.17.8-dev.0.tgz",
    integrity: "sha512-abc",
  },
};

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  }
});

describe("release pin gate", () => {
  it("accepts a published release-kind pin", () => {
    expect(checkReleasePin(RELEASE_LOCK)).toEqual([]);
  });

  it("rejects the development tarball pin shape", () => {
    const problems = checkReleasePin(DEV_TARBALL_LOCK);
    expect(problems.join("\n")).toMatch(/development build/);
    expect(problems.join("\n")).toMatch(/source\.kind is "tarball"/);
  });

  it("rejects a release-kind pin that still points at a local path", () => {
    const problems = checkReleasePin({
      ...RELEASE_LOCK,
      source: { ...RELEASE_LOCK.source, path: "resources/workflow/x.tgz" },
    });
    expect(problems.join("\n")).toMatch(/must not carry a local repo-relative path/);
  });

  it("rejects a malformed or incomplete release source", () => {
    for (const source of [
      { ...RELEASE_LOCK.source, url: "file:///tmp/x.tgz" },
      { ...RELEASE_LOCK.source, tag: "" },
      { ...RELEASE_LOCK.source, integrity: "md5-abc" },
    ]) {
      expect(checkReleasePin({ ...RELEASE_LOCK, source }).length).toBeGreaterThan(0);
    }
    expect(checkReleasePin(null).length).toBeGreaterThan(0);
    expect(checkReleasePin({ package: "other", version: "1.0.0" }).length).toBeGreaterThan(0);
  });

  it("reads the repository lock and accepts the shipped release pin", () => {
    // The gate must be exercised against the actual tracked lock: it is a
    // published release pin now, so it is shippable.
    const result = verifyReleasePin({ root: repoRoot });
    expect(result.lockPath.endsWith("workflow.lock.json")).toBe(true);
    expect(result.ok).toBe(true);
    expect(result.version).toBe("0.21.0");
    expect(result.sourceKind).toBe("release");
    expect(result.problems).toEqual([]);
  });

  it("passes for a release-kind lock file on disk", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-release-pin-"));
    tempDirs.push(dir);
    const result = verifyReleasePinAt(dir, RELEASE_LOCK);
    expect(result.ok).toBe(true);
    expect(result.problems).toEqual([]);
  });
});

/**
 * Writes a lock at the canonical path under a temp root and runs the real
 * verifier, so the file-reading path is covered too.
 */
function verifyReleasePinAt(dir: string, lock: unknown) {
  const resources = join(dir, "resources");
  mkdirSync(resources, { recursive: true });
  writeFileSync(join(resources, "workflow.lock.json"), JSON.stringify(lock));
  return verifyReleasePin({ root: dir });
}

describe("workflow release gate wiring", () => {
  const releaseYaml = readFileSync(
    join(repoRoot, ".github", "workflows", "release.yml"),
    "utf8",
  ).replace(/\r\n/g, "\n");
  const checksYaml = readFileSync(
    join(repoRoot, ".github", "workflows", "checks.yml"),
    "utf8",
  ).replace(/\r\n/g, "\n");

  it("runs before the build in all three platform jobs", () => {
    const gateCalls = releaseYaml.match(/npm run workflow:release:verify/g) ?? [];
    expect(gateCalls).toHaveLength(3);
    for (const jobName of ["windows:", "linux:", "macos:"]) {
      const start = releaseYaml.indexOf(`\n  ${jobName}\n`);
      expect(start, `${jobName} exists`).toBeGreaterThan(-1);
      const rest = releaseYaml.slice(start);
      const gate = rest.indexOf("npm run workflow:release:verify");
      const build = rest.indexOf("npm run build");
      expect(gate, `${jobName} runs the gate`).toBeGreaterThan(-1);
      expect(gate).toBeLessThan(build);
    }
  });

  it("fetches the pinned release artifact in ordinary and release CI", () => {
    const stage = "npm run workflow:stage";
    expect(checksYaml.split(stage).length - 1).toBe(2);
    expect(releaseYaml.split(stage).length - 1).toBe(3);
    // A release pin has no tracked tarball, so offline staging is not an option.
    expect(checksYaml).not.toMatch(/workflow:stage -- --offline/);
    expect(releaseYaml).not.toMatch(/workflow:stage -- --offline/);
  });

  it("keeps ordinary checks free of the release-only gate", () => {
    // Ordinary CI stages the release pin but does not run the release-only gate.
    expect(checksYaml).not.toMatch(/workflow:release:verify/);
  });
});
