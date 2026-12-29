import { describe, expect, it, vi } from "vitest";

import {
  loadUserExtensionResources,
  replayProviderRegistrations,
  type ReplayableExtensionsResult,
  type ReplayRuntime,
} from "../../src/host/sdk/extension-providers";
import { SAFE_MODE_RESOURCE_LOADER_OPTIONS } from "../../src/host/safe-mode";

/**
 * The control host's extension provider replay (2026-12-25 plan, step 2).
 *
 * These tests pin the three properties the plan made explicit: the replay
 * mirrors the SDK's `createAgentSessionServices` behaviour (register all three
 * kinds, one broken extension never aborts the rest, no config in messages),
 * it consumes the pending lists exactly once, and the loader it drives is the
 * same options shape the session/hub use (safe mode included).
 */

function recorder() {
  const calls: Array<{ kind: string; arg: unknown }> = [];
  const runtime: ReplayRuntime = {
    registerProvider: (name, config) => {
      calls.push({ kind: "provider", arg: { name, config } });
    },
    registerNativeProvider: (provider) => {
      calls.push({ kind: "native", arg: provider });
    },
    registerVirtualModel: (definition) => {
      calls.push({ kind: "virtual", arg: definition });
    },
  };
  return { calls, runtime };
}

function pending() {
  return {
    runtime: {
      pendingProviderRegistrations: [
        {
          name: "ai-z8",
          config: { baseUrl: "https://gw.example/v1" },
          extensionPath: "/ext/ai-z8",
        },
      ],
      pendingNativeProviderRegistrations: [
        { provider: { id: "native-a" }, extensionPath: "/ext/n" },
      ],
      pendingVirtualModelRegistrations: [
        { definition: { provider: "auto-router", id: "smart" }, extensionPath: "/ext/v" },
      ],
    },
  } satisfies ReplayableExtensionsResult;
}

describe("replayProviderRegistrations", () => {
  it("registers all three kinds and clears every pending list", () => {
    const { calls, runtime } = recorder();
    const extensions = pending();

    expect(replayProviderRegistrations(runtime, extensions)).toEqual([]);
    expect(calls).toEqual([
      {
        kind: "provider",
        arg: { name: "ai-z8", config: { baseUrl: "https://gw.example/v1" } },
      },
      { kind: "native", arg: { id: "native-a" } },
      { kind: "virtual", arg: { provider: "auto-router", id: "smart" } },
    ]);
    expect(extensions.runtime?.pendingProviderRegistrations).toEqual([]);
    expect(extensions.runtime?.pendingNativeProviderRegistrations).toEqual([]);
    expect(extensions.runtime?.pendingVirtualModelRegistrations).toEqual([]);
  });

  it("is a no-op the second time: consumed lists cannot re-register", () => {
    const { calls, runtime } = recorder();
    const extensions = pending();

    replayProviderRegistrations(runtime, extensions);
    const firstCount = calls.length;
    replayProviderRegistrations(runtime, extensions);

    expect(calls).toHaveLength(firstCount);
  });

  it("keeps registering after a failing entry and reports it by path, not config", () => {
    const calls: string[] = [];
    const secret = "sk-super-secret-config";
    const runtime: ReplayRuntime = {
      registerProvider: (name) => {
        calls.push(name);
        if (name === "broken") throw new Error("no authentication method configured");
      },
      registerNativeProvider: () => undefined,
      registerVirtualModel: () => undefined,
    };
    const extensions: ReplayableExtensionsResult = {
      runtime: {
        pendingProviderRegistrations: [
          { name: "broken", config: { apiKey: secret }, extensionPath: "/ext/broken" },
          { name: "healthy", config: {}, extensionPath: "/ext/healthy" },
        ],
      },
    };

    const diagnostics = replayProviderRegistrations(runtime, extensions);

    expect(calls).toEqual(["broken", "healthy"]);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toContain("/ext/broken");
    expect(diagnostics[0]).toContain("no authentication method configured");
    // The message must never echo the entry's config (credentials stay put).
    expect(diagnostics.join("\n")).not.toContain(secret);
    expect(extensions.runtime?.pendingProviderRegistrations).toEqual([]);
  });

  it("tolerates missing or empty pending state", () => {
    const { calls, runtime } = recorder();
    expect(replayProviderRegistrations(runtime, undefined)).toEqual([]);
    expect(replayProviderRegistrations(runtime, {})).toEqual([]);
    expect(replayProviderRegistrations(runtime, { runtime: {} })).toEqual([]);
    expect(
      replayProviderRegistrations(runtime, {
        runtime: { pendingProviderRegistrations: undefined },
      }),
    ).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

describe("loadUserExtensionResources", () => {
  /** A fake loader capturing what the module would hand Pi. */
  function fakeLoader(result: ReplayableExtensionsResult = { runtime: {} }) {
    const seen: Array<{
      cwd: string;
      agentDir: string;
      loaderOptions: Record<string, unknown>;
    }> = [];
    let trustAsked: (() => Promise<boolean>) | null = null;
    const createLoader = vi.fn((options) => {
      seen.push(options);
      return {
        reload: async (reloadOptions?: { resolveProjectTrust?: () => Promise<boolean> }) => {
          trustAsked = reloadOptions?.resolveProjectTrust ?? null;
        },
        getExtensions: () => result,
      };
    });
    return { createLoader, seen, trust: () => trustAsked };
  }

  it("passes the control host cwd/agentDir and answers trust from the store", async () => {
    const loader = fakeLoader();
    await loadUserExtensionResources({
      agentDir: "/profile",
      cwd: "/work/app",
      isProjectTrusted: (cwd) => cwd === "/work/app",
      createLoader: loader.createLoader,
    });

    expect(loader.seen[0]?.cwd).toBe("/work/app");
    expect(loader.seen[0]?.agentDir).toBe("/profile");
    const resolve = loader.trust();
    expect(resolve).not.toBeNull();
    await expect(resolve!()).resolves.toBe(true);
  });

  it("treats a project as untrusted when the store does not answer", async () => {
    const loader = fakeLoader();
    await loadUserExtensionResources({
      agentDir: "/profile",
      cwd: "/work/app",
      createLoader: loader.createLoader,
    });
    await expect(loader.trust()!()).resolves.toBe(false);
  });

  it("spreads the safe-mode option fragment in safe mode", async () => {
    const loader = fakeLoader();
    await loadUserExtensionResources({
      agentDir: "/profile",
      cwd: "/work/app",
      safeMode: true,
      createLoader: loader.createLoader,
    });
    expect(loader.seen[0]?.loaderOptions).toMatchObject(SAFE_MODE_RESOURCE_LOADER_OPTIONS);
  });

  it("spreads the shared workflow-builtin fragment when one was resolved", async () => {
    const loader = fakeLoader();
    await loadUserExtensionResources({
      agentDir: "/profile",
      cwd: "/work/app",
      workflowBuiltin: {
        name: "workflow",
        path: "/staged/workflow",
        entryPath: "/staged/workflow/index.js",
        version: "9.9.9",
        registered: true,
        replaceable: true,
      } as never,
      createLoader: loader.createLoader,
    });
    // The same named-builtin fragment the session and the hub spread: an
    // inline `builtin:workflow` factory, never an `additionalExtensionPaths`
    // entry (which would override the user's `-builtin:workflow` opt-out).
    const factories = (
      loader.seen[0]?.loaderOptions as {
        extensionFactories?: Array<{ name?: string; builtin?: boolean }>;
      }
    )?.extensionFactories;
    expect(factories?.[0]?.name).toBe("workflow");
    expect(factories?.[0]?.builtin).toBe(true);
  });

  it("omits the workflow fragment when no builtin was resolved", async () => {
    const loader = fakeLoader();
    await loadUserExtensionResources({
      agentDir: "/profile",
      cwd: "/work/app",
      createLoader: loader.createLoader,
    });
    expect(loader.seen[0]?.loaderOptions).toEqual({});
  });

  it("hands back the loader's extensions result for the replay to consume", async () => {
    const result = pending();
    const loader = fakeLoader(result);
    const loaded = await loadUserExtensionResources({
      agentDir: "/profile",
      cwd: "/work/app",
      createLoader: loader.createLoader,
    });

    // Safe mode + a loader that found nothing: the replay registers nothing.
    const empty = recorder();
    expect(
      replayProviderRegistrations(
        empty.runtime,
        await loadUserExtensionResources({
          agentDir: "/profile",
          cwd: "/work/app",
          safeMode: true,
          createLoader: fakeLoader({ runtime: { pendingProviderRegistrations: [] } }).createLoader,
        }),
      ),
    ).toEqual([]);
    expect(empty.calls).toHaveLength(0);

    // The normal result carries the registrations untouched.
    const rec = recorder();
    expect(replayProviderRegistrations(rec.runtime, loaded)).toEqual([]);
    expect(rec.calls.map((call) => call.kind)).toEqual(["provider", "native", "virtual"]);
  });
});
