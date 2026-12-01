import { describe, expect, it } from "vitest";

import {
  WORKFLOW_BUILTIN_PATH,
  WORKFLOW_OWNER_ID,
  WORKFLOW_PUBLIC_COMMAND,
  resolveWorkflowRefinementSource,
} from "../../src/shared/workflow-bundle";

/**
 * Exact refinement provenance (prompt-refinement follow-up, step 7).
 *
 * The earlier rule classified **any** path ending in `workflow/index.ts` as the
 * bundled artifact, so an installed copy or an npm install was indistinguishable
 * from the builtin. Identity is now exact: the SDK's `builtin:workflow` path or
 * the host's own staged entry path. These tests pin that, because the renderer
 * routes `/prompt` from this verdict.
 */

const STAGED_ENTRY = "C:/app/resources/extensions/workflow/index.ts";

describe("resolveWorkflowRefinementSource", () => {
  it("recognizes the SDK builtin path", () => {
    const result = resolveWorkflowRefinementSource({
      sourceInfo: { path: WORKFLOW_BUILTIN_PATH, source: "builtin" },
    });
    expect(result.builtin).toBe(true);
    expect(result.identity).toBe(WORKFLOW_BUILTIN_PATH);
  });

  it("recognizes the exact staged entry path the host registered", () => {
    const result = resolveWorkflowRefinementSource({
      sourceInfo: { path: STAGED_ENTRY },
      stagedEntryPath: STAGED_ENTRY,
    });
    expect(result.builtin).toBe(true);
  });

  it("does not treat a look-alike workflow/index.ts path as the builtin", () => {
    for (const path of [
      "C:/Users/dev/.pi/agent/extensions/workflow/index.ts",
      "C:/Users/dev/node_modules/@dieulc/workflow/index.ts",
      "/home/dev/.pi/agent/extensions/workflow/index.ts",
    ]) {
      const result = resolveWorkflowRefinementSource({ sourceInfo: { path } });
      expect(result.builtin, path).toBe(false);
      expect(result.identity).toBe(path);
    }
  });

  it("requires the exact staged entry, not just a matching suffix", () => {
    const result = resolveWorkflowRefinementSource({
      sourceInfo: { path: "C:/other/resources/extensions/workflow/index.ts" },
      stagedEntryPath: STAGED_ENTRY,
    });
    expect(result.builtin).toBe(false);
  });

  it("reports a package-only identity without claiming it is the builtin", () => {
    const result = resolveWorkflowRefinementSource({ sourceInfo: { source: "@dieulc/workflow" } });
    expect(result.builtin).toBe(false);
    expect(result.identity).toBe("package:@dieulc/workflow");
  });

  it("returns no identity for a missing or malformed sourceInfo", () => {
    expect(resolveWorkflowRefinementSource({ sourceInfo: undefined })).toEqual({
      builtin: false,
      identity: null,
    });
    expect(resolveWorkflowRefinementSource({ sourceInfo: null })).toEqual({
      builtin: false,
      identity: null,
    });
    expect(resolveWorkflowRefinementSource({ sourceInfo: "nope" })).toEqual({
      builtin: false,
      identity: null,
    });
  });

  it("keeps the shared owner and public command identity stable", () => {
    // The host projection, the publisher and the renderer all key off these.
    expect(WORKFLOW_OWNER_ID).toBe("@dieulc/workflow");
    expect(WORKFLOW_PUBLIC_COMMAND).toBe("prompt");
    expect(WORKFLOW_BUILTIN_PATH).toBe("builtin:workflow");
  });
});
