/**
 * Replaying user-scope extension provider registrations into a session-less
 * `ModelRuntime` (2026-12-25 plan, step 2).
 *
 * A gateway whose models come only from an extension's `registerProvider`
 * (think a private OpenAI-compatible server whose catalog is discovered at
 * runtime) is invisible to the control host: the terminal and session hosts go
 * through `createAgentSessionServices()`, which loads a `DefaultResourceLoader`
 * and replays its `pendingProviderRegistrations` into the runtime
 * (`node_modules/@earendil-works/pi-coding-agent/dist/core/agent-session-services.js`),
 * while the control host used to call `ModelRuntime.create()` bare. This module
 * gives the completion port the same replay, so `providers.*` and `text.*`
 * describe exactly the provider set a terminal `pi` sees with the same profile.
 *
 * Two deliberate decisions:
 *
 * - **Second loader.** The completion port owns its own `DefaultResourceLoader`
 *   (bound to the control host's cwd) rather than sharing the Extensions hub's
 *   cached one — `ensure()` has no project cwd, the hub's cache is keyed per
 *   project while the runtime is process-wide, and the port must not
 *   consume/clear the hub's cached `extensionsResult.runtime` pending lists
 *   (the hub's per-project `refresh: true` reload would race the one-time
 *   replay). Executing the factories twice in the process is the accepted
 *   cost of that race-free split; the hub only *describes* extensions and
 *   never registers their providers.
 * - **Replay exactly once.** `replayProviderRegistrations` consumes and clears
 *   each pending list as it registers, and the caller runs it behind a
 *   single-flight promise, so a re-invoked seam or concurrent first call can
 *   never re-register or double-run the loader.
 */

import { DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";
import { SAFE_MODE_RESOURCE_LOADER_OPTIONS } from "../safe-mode";
import type { WorkflowBuiltinResolution } from "../workflow-builtin";
import { workflowBuiltinLoaderOptions } from "./workflow-builtin";

/**
 * The runtime members a replay touches. `ModelRuntime` satisfies it; tests
 * pass a recorder. Registration is synchronous and recomposes the provider —
 * the awaited `refresh({ allowNetwork: false })` the caller performs afterwards
 * is what lands cached extension catalogs (offline, exactly like terminal Pi).
 */
export interface ReplayRuntime {
  registerProvider(name: string, config: unknown): void;
  registerNativeProvider(provider: unknown): void;
  registerVirtualModel(definition: unknown): void;
}

/** One `getExtensions()` result, structurally — only the pending lists matter. */
export interface ReplayableExtensionsResult {
  runtime?: {
    pendingProviderRegistrations?: Array<{ name: string; config: unknown; extensionPath?: string }>;
    pendingNativeProviderRegistrations?: Array<{ provider: unknown; extensionPath?: string }>;
    pendingVirtualModelRegistrations?: Array<{ definition: unknown; extensionPath?: string }>;
  };
}

/**
 * Registers every pending provider/native-provider/virtual-model entry the
 * loader collected and clears the lists so a second call registers nothing.
 *
 * Mirrors the SDK's own replay (`agent-session-services.js`): one broken
 * extension must not abort the others, and its failure surfaces as a message
 * naming the extension path. Messages are Pi's own error text — configs,
 * keys and headers are never echoed.
 *
 * Returns the diagnostic messages (empty when everything registered).
 */
export function replayProviderRegistrations(
  runtime: ReplayRuntime,
  extensions: ReplayableExtensionsResult | null | undefined,
): string[] {
  const diagnostics: string[] = [];
  const state = extensions?.runtime;
  if (!state) return diagnostics;

  const record = (extensionPath: string | undefined, error: unknown): void => {
    const message = error instanceof Error ? error.message : String(error);
    diagnostics.push(
      `Extension "${extensionPath ?? "unknown"}" error: ${message}`, // never include the config
    );
  };

  const providers = state.pendingProviderRegistrations;
  if (Array.isArray(providers)) {
    for (const entry of providers) {
      try {
        runtime.registerProvider(entry.name, entry.config);
      } catch (error) {
        record(entry.extensionPath, error);
      }
    }
    state.pendingProviderRegistrations = [];
  }

  const natives = state.pendingNativeProviderRegistrations;
  if (Array.isArray(natives)) {
    for (const entry of natives) {
      try {
        runtime.registerNativeProvider(entry.provider);
      } catch (error) {
        record(entry.extensionPath, error);
      }
    }
    state.pendingNativeProviderRegistrations = [];
  }

  const virtuals = state.pendingVirtualModelRegistrations;
  if (Array.isArray(virtuals)) {
    for (const entry of virtuals) {
      try {
        runtime.registerVirtualModel(entry.definition);
      } catch (error) {
        record(entry.extensionPath, error);
      }
    }
    state.pendingVirtualModelRegistrations = [];
  }

  return diagnostics;
}

/** What `loadUserExtensionResources` needs from the loader (seam-shaped). */
export interface ExtensionResourceLoaderLike {
  reload(options?: {
    resolveProjectTrust?: (info: unknown) => Promise<boolean> | boolean;
  }): Promise<void>;
  getExtensions(): ReplayableExtensionsResult;
}

export interface UserExtensionResourcesOptions {
  /** `~/.pi/agent`, resolved by the composition root. */
  agentDir: string;
  /** The control host's cwd; project resources load only when it is trusted. */
  cwd: string;
  /** The app's stored trust decision for the loader's cwd. */
  isProjectTrusted?: (cwd: string) => boolean;
  /** Safe mode (plan step 22): the loader sweeps up no third-party resources. */
  safeMode?: boolean;
  /** The same named builtin a session runtime and the hub register (plan 27). */
  workflowBuiltin?: WorkflowBuiltinResolution | null;
  /** Test seam: builds the loader. Defaults to Pi's `DefaultResourceLoader`. */
  createLoader?: (options: {
    cwd: string;
    agentDir: string;
    settingsManager: unknown;
    loaderOptions: Record<string, unknown>;
  }) => ExtensionResourceLoaderLike;
}

/**
 * Loads the user-scope extension resources for the control host: the same
 * option fragments the session runtime and the Extensions hub pass Pi
 * (`SAFE_MODE_RESOURCE_LOADER_OPTIONS` in safe mode, the Workflow named
 * builtin, project trust answered from the app's store instead of prompting —
 * an untrusted project simply keeps its resources hidden, exactly as Pi does).
 *
 * The returned result carries the pending provider registrations this module's
 * replay consumes; the caller clears them by replaying exactly once.
 */
export async function loadUserExtensionResources(
  options: UserExtensionResourcesOptions,
): Promise<ReplayableExtensionsResult> {
  const loaderOptions: Record<string, unknown> = {
    ...(options.safeMode ? SAFE_MODE_RESOURCE_LOADER_OPTIONS : {}),
    ...workflowBuiltinLoaderOptions(options.workflowBuiltin),
  };
  const create =
    options.createLoader ??
    ((input: {
      cwd: string;
      agentDir: string;
      settingsManager: unknown;
      loaderOptions: Record<string, unknown>;
    }) =>
      new DefaultResourceLoader({
        cwd: input.cwd,
        agentDir: input.agentDir,
        settingsManager: input.settingsManager as ConstructorParameters<
          typeof DefaultResourceLoader
        >[0]["settingsManager"],
        ...input.loaderOptions,
      }) as unknown as ExtensionResourceLoaderLike);

  const loader = create({
    cwd: options.cwd,
    agentDir: options.agentDir,
    settingsManager: SettingsManager.create(options.cwd, options.agentDir),
    loaderOptions,
  });
  await loader.reload({
    // Answer from the app's store instead of prompting: the control host has no
    // UI to ask a trust question with, mirroring the hub's behaviour.
    resolveProjectTrust: async () => options.isProjectTrusted?.(options.cwd) ?? false,
  });
  return loader.getExtensions();
}
