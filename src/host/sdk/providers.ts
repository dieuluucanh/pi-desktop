/**
 * The `ProviderPort` implementation over Pi's `ModelRuntime` (plan step 9).
 *
 * This is the only place that maps Pi's credential surface onto the app's
 * structural port. The rules it exists to keep:
 *
 * - **Pi owns the credential file.** `auth.json` (0600) is written by the SDK's
 *   `ModelRuntime.login`, never by the app; `setRuntimeApiKey` is the
 *   runtime-only path and is never persisted.
 * - **A key goes in and never comes back.** Everything this adapter returns is
 *   credential-free; the port's consumers already assume that.
 * - **Classification comes from Pi, not a list we maintain.** `subscription`
 *   is the runtime's `isUsingSubscription`, status is `getProviderAuthStatus`.
 *
 * `ModelRuntime.create` runs a local availability pass (no network unless
 * `allowModelNetwork`), which is what fills the environment/status snapshot the
 * Connections view shows.
 */

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { AuthInteraction, AuthPrompt } from "@earendil-works/pi-ai";
import {
  MAX_API_KEY_LENGTH,
  ProviderError,
  type ModelCatalogInput,
  type ModelCatalogResult,
  type ModelCompletionInput,
  type ModelCompletionPort,
  type ProviderAuthInteraction,
  type ProviderAuthStatus,
  type ProviderDescriptor,
  type ProviderPort,
} from "../providers";
import { isOfflineEnv } from "../../shared/diagnostics";
import type { ModelChoice, ModelRef, ProviderChoiceInfo } from "../../shared/text-generation";
import {
  loadUserExtensionResources,
  replayProviderRegistrations,
  type ReplayableExtensionsResult,
  type UserExtensionResourcesOptions,
} from "./extension-providers";
import { resolveSessionScope, type ModelScopeResolver } from "./model-scope";
import type { WorkflowBuiltinResolution } from "../workflow-builtin";

/**
 * The composition root's answer to "which user-scope extensions may this port
 * replay?". Evaluated at the port's **first `ensure()`** — never at port
 * construction — so the control host's late-resolved inputs (notably
 * `workflowBuiltin`) are observed at their final values.
 */
export interface ExtensionSourcesInput {
  /** The control host's cwd; project resources load only when it is trusted. */
  cwd: string;
  isProjectTrusted?: (cwd: string) => boolean;
  safeMode?: boolean;
  workflowBuiltin?: WorkflowBuiltinResolution | null;
}

export interface SdkProviderPortOptions {
  /** The Pi profile directory (`~/.pi/agent`); `auth.json` lives here. */
  agentDir: string;
  /** Overrides the profile's `models.json`; `null` disables custom models. */
  modelsPath?: string | null;
  /** Allow the create-time catalog refresh to use the network (default off). */
  allowModelNetwork?: boolean;
  /** Environment lookup, injected so a test never depends on the real env. */
  env?: Record<string, string | undefined>;
  /**
   * Gateway to the control host's user-scope extensions (2026-12-25 plan,
   * step 3). Absent means "no replay" — the port describes exactly the
   * built-in + `models.json` set, which is what a session-less host without
   * an extension story shows. Supplied, the first `ensure()` replays the
   * loader's pending provider registrations (safe mode yields none) and
   * awaits one offline `refresh` so cached extension catalogs land first.
   */
  resolveExtensionSources?: () => ExtensionSourcesInput | Promise<ExtensionSourcesInput>;
  /** Test seam for the loader; defaults to `loadUserExtensionResources`. */
  loadExtensionResources?: (
    options: UserExtensionResourcesOptions,
  ) => Promise<ReplayableExtensionsResult>;
  /** Test seam for `ModelRuntime.create`; the real thing is the default. */
  createRuntime?: (options: {
    authPath: string;
    modelsPath: string | null;
    allowModelNetwork: boolean;
  }) => Promise<ModelRuntime>;
  /** Test seam for Pi's scope resolution (catalogue ordering). */
  resolveScope?: ModelScopeResolver;
}

/** How long one explicit extension-catalog refresh may take. */
export const EXTENSION_REFRESH_TIMEOUT_MS = 10_000;

function choiceKey(ref: { provider: string; id: string }): string {
  return `${ref.provider}\u0000${ref.id}`;
}

/** The provider ids a pending result is about to register (read before the
 * replay clears the lists); used to scope later refreshes to them. */
function pendingProviderIds(extensions: ReplayableExtensionsResult): string[] {
  const state = extensions?.runtime;
  if (!state) return [];
  const ids: string[] = [];
  for (const entry of state.pendingProviderRegistrations ?? []) {
    if (typeof entry?.name === "string" && entry.name.length > 0) ids.push(entry.name);
  }
  for (const entry of state.pendingNativeProviderRegistrations ?? []) {
    const id = (entry?.provider as { id?: unknown } | undefined)?.id;
    if (typeof id === "string" && id.length > 0) ids.push(id);
  }
  for (const entry of state.pendingVirtualModelRegistrations ?? []) {
    const provider = (entry?.definition as { provider?: unknown } | undefined)?.provider;
    if (typeof provider === "string" && provider.length > 0) ids.push(provider);
  }
  return ids;
}

/** The provider surface of `ModelRuntime` this adapter uses (kept structural). */
interface RuntimeProviderLike {
  id: string;
  name: string;
  auth: { apiKey?: { login?: unknown }; oauth?: { isSubscription?: boolean } };
}

function authTypesOf(provider: RuntimeProviderLike): string[] {
  const types: string[] = [];
  if (provider.auth.oauth) types.push("oauth");
  if (provider.auth.apiKey) types.push("api_key");
  return types;
}

/** The subset of Pi's `AssistantMessage` this adapter reads (kept structural). */
export interface CompletionMessageLike {
  content: readonly { type: string; text?: string }[];
  stopReason: string;
  errorMessage?: string;
  usage: { input: number; output: number };
}

/**
 * Turns one `AssistantMessage` into a result or a typed error (advisory R5).
 *
 * Pi reports provider failures as *values*, not rejections: auth, quota and
 * rate-limit errors arrive with `stopReason: "error"` and an `errorMessage`, and
 * an aborted request arrives with `stopReason: "aborted"`. Returning the joined
 * text in those cases would hand the caller an empty message and hide the cause,
 * so both become `ProviderError`s with the codes `text-generation.ts` maps.
 *
 * `"length"` is deliberately a success: the text is real, just cut off, and the
 * commit-message cleaner re-caps an over-long subject. `"toolUse"`/`"deferred"`
 * cannot arise from a request with no tools and no deferred option; they fall
 * through to the same success branch as `"stop"`.
 */
export function completionResultFromMessage(message: CompletionMessageLike): {
  text: string;
  usage: { input: number; output: number };
} {
  const text = message.content
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("");

  if (message.stopReason === "error") {
    throw new ProviderError(
      message.errorMessage ?? "the provider returned an error",
      "provider_error",
    );
  }
  if (message.stopReason === "aborted") {
    throw new ProviderError("generation was aborted", "aborted");
  }
  if (text.trim().length === 0) {
    throw new ProviderError("the model returned no text", "provider_error");
  }
  return { text, usage: { input: message.usage.input, output: message.usage.output } };
}

function toChoice(model: { provider: string; id: string; name: string }): ModelChoice {
  return { provider: model.provider, id: model.id, name: model.name };
}

/**
 * The credential-free provider annotations the catalogue carries (plan step 1).
 *
 * Everything here is classification, never a credential: the display label,
 * whether the runtime resolved any credential for the provider, the status
 * source label Pi itself exposes (`stored` / `environment` / …, the same value
 * the Connections view already receives), and the subscription flag. The
 * entry shape is built field-by-field, so nothing else can ride along.
 */
function providerChoicesOf(modelRuntime: ModelRuntime): Record<string, ProviderChoiceInfo> {
  const map: Record<string, ProviderChoiceInfo> = {};
  for (const provider of modelRuntime.getProviders()) {
    const status = modelRuntime.getProviderAuthStatus(provider.id);
    const info: ProviderChoiceInfo = {
      label:
        typeof provider.name === "string" && provider.name.trim().length > 0
          ? provider.name
          : provider.id,
      configured: status?.configured === true,
    };
    if (typeof status?.source === "string") info.source = status.source;
    info.subscription = modelRuntime.isUsingSubscription(provider.id) === true;
    map[provider.id] = info;
  }
  return map;
}

/** The `ModelRuntime` members one-shot completion needs (kept structural). */
export interface CompletionRuntimeLike {
  getModel(
    provider: string,
    id: string,
  ): { provider: string; id: string; name: string } | undefined;
  completeSimple(
    model: { provider: string; id: string; name: string },
    context: {
      systemPrompt: string;
      messages: { role: "user"; content: string; timestamp: number }[];
    },
    options: { signal: AbortSignal; maxTokens: number; sessionId: string },
  ): Promise<CompletionMessageLike>;
}

/**
 * Builds the one-shot `complete` implementation over a lazily resolved runtime.
 *
 * **Session invariant.** This is the only place one-shot completion builds
 * request options, and pi-ai reads the request-level conversation id from
 * `options.sessionId` (`ModelRuntime.prepareRequest` → the provider's header and
 * payload builders). The id must therefore be non-empty — an empty one is
 * dropped, which is what makes OpenCode Go/Zen answer HTTP 400
 * `MissingSessionID` — and identical across calls, otherwise provider routing
 * and prompt-cache affinity degrade. One id per port (the default parameter is
 * evaluated once at `createSdkProviderPort` time) gives the whole control-host
 * process a stable conversation.
 *
 * The `x-opencode-session` header is only emitted when pi-ai's `isOpenCode()`
 * holds: provider id exactly `opencode`/`opencode-go`, or a baseUrl whose
 * hostname is exactly `opencode.ai`. A model missing from the vendored catalogue
 * must therefore resolve through an entry that keeps one of those identities —
 * a `models.json` overlay or the refreshed `models-store.json` — or it gets a
 * valid id and no header.
 */
export function createCompletion(
  getRuntime: () => Promise<CompletionRuntimeLike>,
  sessionId: string = randomUUID(),
): ModelCompletionPort["complete"] {
  // A blank id would silently drop the header/payload field, so fall back to a
  // freshly minted one instead of forwarding it.
  const conversationId = sessionId.trim().length > 0 ? sessionId : randomUUID();

  return async (input: ModelCompletionInput) => {
    const runtime = await getRuntime();
    const model = runtime.getModel(input.model.provider, input.model.id);
    if (!model) {
      throw new ProviderError(
        `unknown model ${input.model.provider}/${input.model.id}`,
        "unknown_model",
      );
    }
    const message = await runtime.completeSimple(
      model,
      {
        systemPrompt: input.system,
        messages: [{ role: "user", content: input.prompt, timestamp: Date.now() }],
      },
      { signal: input.signal, maxTokens: input.maxTokens, sessionId: conversationId },
    );
    return completionResultFromMessage(message);
  };
}

/**
 * Answers Pi's api-key login prompts with a key the app already collected.
 *
 * The built-in flows ask one `secret` question ("Enter Anthropic API key"), so a
 * write-only form can satisfy them without ever displaying the key. A provider
 * that needs more (a gateway URL, an account id) cannot be configured from a
 * single text field; it is refused with a pointer to the sign-in flow rather
 * than silently answering with a wrong value.
 */
export function keyOnlyInteraction(apiKey: string): AuthInteraction {
  let consumed = false;
  return {
    prompt: async (prompt: AuthPrompt): Promise<string> => {
      if (prompt.type === "secret" && !consumed) {
        consumed = true;
        return apiKey;
      }
      throw new ProviderError(
        "this provider needs more than an API key; use Sign in instead",
        "needs_interaction",
      );
    },
    notify: (): void => {
      // Login progress is not surfaced for a one-field key write.
    },
  };
}

export function createSdkProviderPort(options: SdkProviderPortOptions): ProviderPort {
  const env = options.env ?? process.env;
  const authPath = join(options.agentDir, "auth.json");
  const modelsPath =
    options.modelsPath === null
      ? null
      : (options.modelsPath ?? join(options.agentDir, "models.json"));

  let runtime: ModelRuntime | null = null;
  let loading: Promise<ModelRuntime> | null = null;
  // Providers that came from an extension registration, remembered so the
  // explicit refresh targets exactly them (built-in catalogs are Pi's own
  // concern and a targeted refresh keeps the rail's search-box refresh icon bounded).
  const extensionProviderIds = new Set<string>();

  /**
   * One flight: create the runtime, replay the user-scope extension provider
   * registrations behind it, and await one offline refresh so cached extension
   * catalogs (`models-store.json`) land before the first answer — the same
   * sequence `createAgentSessionServices` runs for a terminal. The whole
   * sequence shares the single `loading` promise, so concurrent first callers
   * cannot re-register or double-run the loader.
   */
  const loadEverything = async (): Promise<ModelRuntime> => {
    const createArgs = {
      authPath,
      ...(modelsPath === null ? { modelsPath: null } : { modelsPath }),
      allowModelNetwork: options.allowModelNetwork === true,
    };
    const modelRuntime = options.createRuntime
      ? await options.createRuntime(createArgs)
      : await ModelRuntime.create(createArgs);
    if (options.resolveExtensionSources) {
      try {
        const sources = await options.resolveExtensionSources();
        const load = options.loadExtensionResources ?? loadUserExtensionResources;
        const extensions = await load({
          agentDir: options.agentDir,
          cwd: sources.cwd,
          ...(sources.isProjectTrusted ? { isProjectTrusted: sources.isProjectTrusted } : {}),
          ...(sources.safeMode ? { safeMode: true } : {}),
          workflowBuiltin: sources.workflowBuiltin ?? null,
        });
        const ids = pendingProviderIds(extensions);
        // Errors are Pi's own per-extension messages; the replay never aborts
        // the others and never echoes a config. A loader that throws entirely
        // still leaves a usable port: built-ins + models.json.
        replayProviderRegistrations(modelRuntime, extensions);
        for (const id of ids) extensionProviderIds.add(id);
        if (ids.length > 0) {
          await modelRuntime.refresh({ allowNetwork: false });
        }
      } catch {
        // Fail-soft by design: the credential surface must not go down with a
        // broken extension loader.
      }
    }
    return modelRuntime;
  };

  const ensure = async (): Promise<ModelRuntime> => {
    if (runtime) return runtime;
    loading ??= loadEverything();
    runtime = await loading;
    return runtime;
  };

  /**
   * The runtime after `listProviders()` has awaited it. `authStatus` and
   * `modelCount` are synchronous in the port (slice 1), and `collectProviders`
   * always lists first, so this never races in practice; before then the honest
   * answer is "nothing is configured".
   */
  const loaded = (): ModelRuntime | null => runtime;

  const descriptorOf = (provider: RuntimeProviderLike): ProviderDescriptor => {
    const status = loaded()?.getProviderAuthStatus(provider.id);
    const envVars =
      status?.source === "environment" && typeof status.label === "string" ? [status.label] : [];
    return {
      id: provider.id,
      label: provider.name,
      authTypes: authTypesOf(provider),
      subscription: loaded()?.isUsingSubscription(provider.id) === true,
      envVars,
    };
  };

  return {
    listProviders: async () => {
      const modelRuntime = await ensure();
      return modelRuntime.getProviders().map(descriptorOf);
    },

    authStatus: (providerId: string): ProviderAuthStatus => {
      const status = loaded()?.getProviderAuthStatus(providerId);
      return status ? { ...status } : { configured: false };
    },

    modelCount: (providerId: string): number => loaded()?.getModels(providerId).length ?? 0,

    setKey: async (providerId: string, apiKey: string): Promise<void> => {
      const modelRuntime = await ensure();
      if (apiKey.length > MAX_API_KEY_LENGTH) {
        throw new ProviderError(`an API key may be at most ${MAX_API_KEY_LENGTH} characters`);
      }
      const provider = modelRuntime.getProviders().find((entry) => entry.id === providerId);
      if (!provider) throw new ProviderError(`unknown provider: ${providerId}`, "unknown_provider");
      if (!provider.auth.apiKey?.login) {
        throw new ProviderError(
          `${provider.name} has no API-key login; set its environment variable or sign in with OAuth`,
          "no_api_key_login",
        );
      }
      await modelRuntime.login(providerId, "api_key", keyOnlyInteraction(apiKey));
    },

    logout: async (providerId: string): Promise<void> => {
      const modelRuntime = await ensure();
      await modelRuntime.logout(providerId);
    },

    setRuntimeKey: async (providerId: string, apiKey: string): Promise<void> => {
      const modelRuntime = await ensure();
      await modelRuntime.setRuntimeApiKey(providerId, apiKey);
    },

    clearRuntimeKey: async (providerId: string): Promise<void> => {
      const modelRuntime = await ensure();
      await modelRuntime.removeRuntimeApiKey(providerId);
    },

    refresh: async (): Promise<void> => {
      const modelRuntime = await ensure();
      await modelRuntime.refresh({ force: true });
    },

    loginOAuth: async (providerId: string, interaction: ProviderAuthInteraction): Promise<void> => {
      const modelRuntime = await ensure();
      const provider = modelRuntime.getProviders().find((entry) => entry.id === providerId);
      if (!provider) throw new ProviderError(`unknown provider: ${providerId}`, "unknown_provider");
      if (!provider.auth.oauth) {
        throw new ProviderError(`${provider.name} has no OAuth login`, "no_oauth_login");
      }
      // The interaction mirrors pi-ai's `AuthInteraction`, so it is forwarded as
      // it stands: Pi owns the flow, the app owns its prompts and progress.
      await modelRuntime.login(providerId, "oauth", interaction as AuthInteraction);
    },

    // Session-less one-shot generation (plan step 16): no `AgentSession`, no
    // JSONL, no extension, over the same lazy runtime `providers.*` uses.
    completion: {
      availableModels: async (input?: ModelCatalogInput): Promise<ModelCatalogResult> => {
        const modelRuntime = await ensure();
        if (input?.refresh === true && extensionProviderIds.size > 0) {
          try {
            // Explicit `allowNetwork: true` would bypass the runtime's
            // PI_OFFLINE gate, so the app's own check decides. Targeted at the
            // extension-registered providers and bounded: the rail's Refresh
            // row must not re-fetch every built-in catalog.
            await modelRuntime.refresh({
              force: true,
              allowNetwork: !isOfflineEnv((options.env ?? process.env).PI_OFFLINE),
              providers: [...extensionProviderIds],
              signal: AbortSignal.timeout(EXTENSION_REFRESH_TIMEOUT_MS),
            });
          } catch {
            // Fail-soft: a failed refresh keeps serving the cached catalog.
          }
        }

        let rows: ModelChoice[];
        try {
          // `getAvailable()` awaits the auth/availability pass (advisory R7), so
          // a cold control host does not report a partial catalogue and the
          // "first available" fallback cannot pick an unusable model.
          rows = (await modelRuntime.getAvailable()).map(toChoice);
        } catch {
          // Offline/expired profiles: Pi's availability pass can throw while the
          // static catalogue is still complete. Showing it keeps the picker
          // usable, and `defaultAvailable` still tells the truth about whether
          // the saved default is in that list.
          rows = modelRuntime.getModels().map(toChoice);
        }

        // Scope ordering: `enabledModels` rows first, in scope order, then the
        // remaining available rows in the runtime's order (the terminal's
        // picker order; the renderer never re-sorts).
        let models = rows;
        let scoped: ModelRef[] | undefined;
        const patterns = input?.patterns;
        if (patterns && patterns.length > 0) {
          const { scopedModels } = await resolveSessionScope(
            { patterns, runtime: modelRuntime },
            options.resolveScope ? { resolve: options.resolveScope } : {},
          );
          const byKey = new Map(rows.map((row) => [choiceKey(row), row]));
          const first: ModelChoice[] = [];
          const placed = new Set<string>();
          const refs: ModelRef[] = [];
          const seenRef = new Set<string>();
          for (const entry of scopedModels) {
            const model = (entry as { model?: { provider?: unknown; id?: unknown } }).model;
            const provider = model?.provider;
            const id = model?.id;
            if (typeof provider !== "string" || typeof id !== "string") continue;
            const key = choiceKey({ provider, id });
            if (!seenRef.has(key)) {
              seenRef.add(key);
              // The resolved scope is reported even for a scoped model the
              // availability pass cannot currently reach — the session picker
              // reports the same set, and the UI explains the difference.
              refs.push({ provider, id });
            }
            const row = byKey.get(key);
            if (row && !placed.has(key)) {
              placed.add(key);
              first.push(row);
            }
          }
          models = [...first, ...rows.filter((row) => !placed.has(choiceKey(row)))];
          scoped = refs;
        }

        return {
          models,
          providers: providerChoicesOf(modelRuntime),
          ...(scoped ? { scoped } : {}),
        };
      },

      complete: createCompletion(ensure),
    },

    envHas: (name: string): boolean => {
      const value = env[name];
      return typeof value === "string" && value.length > 0;
    },
  };
}
