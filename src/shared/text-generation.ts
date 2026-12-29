/**
 * The session-less text-generation contract (2026-11-25 plan, step 13).
 *
 * The commit-message generator is the first model call in the app that is not
 * bound to a session: it runs on the control host through
 * `ModelRuntime.completeSimple`, with no `AgentSession`, no JSONL and no
 * extension. This module is the wire contract shared by the renderer, main and
 * the host — the model catalogue, the request/result shapes and the bounds that
 * keep a 700 KB staged patch from becoming a 175 k-token request.
 *
 * Pure and SDK-free (the SDK contact stays in `src/host/sdk/**`).
 *
 * The default model is deliberately *not* re-resolved here: `readDefaultModelRef`
 * in `./model-default` is the app's one definition of "the effective saved
 * default", so the catalogue reports it instead of growing a second resolver.
 */

import { readDefaultModelRef, type ModelRef } from "./model-default";

export type { ModelRef };

/** One selectable model, already resolved to what the picker renders. */
export interface ModelChoice {
  provider: string;
  id: string;
  name: string;
}

/**
 * Credential-free auth info for one provider (2026-12-25 plan, step 1).
 *
 * This is the only provider state the `text.models` wire carries: a label for
 * grouping, whether the runtime resolved a credential, an optional status
 * source label, and the subscription flag. It never carries a key, token or
 * resolved env value — the normaliser copies these four fields and nothing
 * else, and `tests/host/text-generation.test.ts` walks every reply for
 * key-shaped values (the convention `tests/host/providers.test.ts` pins for
 * `providers.*`).
 */
export interface ProviderChoiceInfo {
  label: string;
  configured: boolean;
  source?: string;
  subscription?: boolean;
}

/**
 * What `text.models` answers. `defaultModel` is the saved default even when the
 * catalogue cannot resolve it (`defaultAvailable: false`), so the picker can say
 * so instead of quietly showing another model as selected.
 *
 * `providers` (keyed by provider id) and `scoped` (the `enabledModels` scope in
 * the server's own order) are optional so an older control host's reply stays
 * valid; the picker degrades to a flat, unannotated list without them.
 */
export interface TextGenerationModelCatalog {
  models: ModelChoice[];
  defaultModel: ModelChoice | null;
  defaultAvailable: boolean;
  providers?: Record<string, ProviderChoiceInfo>;
  scoped?: ModelRef[];
}

export interface TextGenerationRequest {
  /** `/^[A-Za-z0-9_-]{1,64}$/` — correlating one generate/cancel pair. */
  requestId: string;
  /** The project the request is scoped to; `null` means the control host's cwd. */
  cwd?: string | null;
  /** `null` = Default (resolve from the settings default, then the catalogue). */
  model?: ModelRef | null;
  /** System prompt, trimmed and non-empty. */
  system: string;
  /** User prompt, trimmed and non-empty. */
  prompt: string;
  /** Materialised by the sanitiser; always ≤ `MAX_OUTPUT_TOKENS`. */
  maxTokens?: number;
}

export interface TextGenerationResult {
  requestId: string;
  text: string;
  model: ModelChoice;
  usage?: { input: number; output: number };
}

/** An over-long system prompt is a bug, not a truncation point. */
export const MAX_SYSTEM_CHARS = 4_000;
/** One bounded patch summary plus patch; larger input is cut before the call. */
export const MAX_PROMPT_CHARS = 120_000;
/** Hard ceiling for one commit-message completion. */
export const MAX_OUTPUT_TOKENS = 2_048;
/** The cap used when a request does not name one. */
export const DEFAULT_OUTPUT_TOKENS = 1_024;
export const MAX_REQUEST_ID_LENGTH = 64;
/** Applies to both halves of a model ref (`provider` and `id`). */
export const MAX_MODEL_ID_LENGTH = 200;

/** The wire pattern for `requestId`; pinned so main, host and renderer agree. */
export const TEXT_GENERATION_REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Trim, then require a non-empty string no longer than `max` characters. */
function boundedText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > max) return null;
  return trimmed;
}

/** A bounded `{ provider, id }` pair, or null when the value is not one. */
function sanitizeModelRef(value: unknown): ModelRef | null {
  const record = asRecord(value);
  if (!record) return null;
  const provider = boundedText(record.provider, MAX_MODEL_ID_LENGTH);
  const id = boundedText(record.id, MAX_MODEL_ID_LENGTH);
  if (!provider || !id) return null;
  return { provider, id };
}

function sanitizeMaxTokens(value: unknown): number | null {
  if (value === undefined || value === null) return DEFAULT_OUTPUT_TOKENS;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const whole = Math.floor(value);
  if (whole < 1) return null;
  return Math.min(whole, MAX_OUTPUT_TOKENS);
}

/**
 * Validates one `text.generate` request; returns `null` for anything invalid.
 * Never throws, so a malformed frame becomes a typed refusal instead of a crash.
 *
 * The result is fully materialised: `cwd` and `model` are always present
 * (`null` meaning "unset") and `maxTokens` always carries a number, so the host
 * cannot accidentally call the provider without an output cap.
 */
export function sanitizeTextGenerationRequest(input: unknown): TextGenerationRequest | null {
  const record = asRecord(input);
  if (!record) return null;

  const requestId = record.requestId;
  if (typeof requestId !== "string" || !TEXT_GENERATION_REQUEST_ID_PATTERN.test(requestId)) {
    return null;
  }

  const system = boundedText(record.system, MAX_SYSTEM_CHARS);
  if (system === null) return null;

  const prompt = boundedText(record.prompt, MAX_PROMPT_CHARS);
  if (prompt === null) return null;

  const maxTokens = sanitizeMaxTokens(record.maxTokens);
  if (maxTokens === null) return null;

  let cwd: string | null = null;
  if (record.cwd !== undefined && record.cwd !== null) {
    if (typeof record.cwd !== "string") return null;
    const trimmed = record.cwd.trim();
    cwd = trimmed.length > 0 ? trimmed : null;
  }

  let model: ModelRef | null = null;
  if (record.model !== undefined && record.model !== null) {
    model = sanitizeModelRef(record.model);
    if (model === null) return null;
  }

  return { requestId, cwd, model, system, prompt, maxTokens };
}

/** `"provider/id"` — the one spelling used in logs, errors and toasts. */
export function formatModelRef(ref: ModelRef): string {
  return `${ref.provider}/${ref.id}`;
}

/** A trimmed, bounded, non-empty string no longer than `max`, or null. */
function boundedPart(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > max) return null;
  return trimmed;
}

/**
 * Reads one own property without letting a hostile getter throw through the
 * validator. The contract is that a malformed reply becomes a typed refusal
 * (`null` / a dropped row), never an exception in the request pipeline.
 */
function readField(record: Record<string, unknown>, key: string): unknown {
  try {
    return record[key];
  } catch {
    return undefined;
  }
}

/** One `{ provider, id, name }` row, or null when it is not one. */
function parseModelChoiceRow(value: unknown): ModelChoice | null {
  const record = asRecord(value);
  if (!record) return null;
  const provider = boundedPart(readField(record, "provider"), MAX_MODEL_ID_LENGTH);
  const id = boundedPart(readField(record, "id"), MAX_MODEL_ID_LENGTH);
  const name = boundedPart(readField(record, "name"), MAX_MODEL_ID_LENGTH);
  if (!provider || !id || !name) return null;
  return { provider, id, name };
}

/**
 * One provider entry, copied field-by-field from the whitelist only.
 *
 * Unknown keys (a stray `apiKey`, `headers`, anything) are dropped here, so a
 * malformed or over-eager host can never smuggle credential-shaped state to
 * the renderer through the catalogue.
 */
function parseProviderChoiceRow(value: unknown): ProviderChoiceInfo | null {
  const record = asRecord(value);
  if (!record) return null;
  const label = boundedPart(readField(record, "label"), MAX_MODEL_ID_LENGTH);
  if (label === null) return null;
  const configured = readField(record, "configured");
  if (typeof configured !== "boolean") return null;
  const info: ProviderChoiceInfo = { label, configured };
  const source = boundedPart(readField(record, "source"), MAX_MODEL_ID_LENGTH);
  if (source !== null) info.source = source;
  const subscription = readField(record, "subscription");
  if (typeof subscription === "boolean") info.subscription = subscription;
  return info;
}

/** One `{ provider, id }` scope row, or null when it is not one. */
function parseScopedRow(value: unknown): ModelRef | null {
  const record = asRecord(value);
  if (!record) return null;
  const provider = boundedPart(readField(record, "provider"), MAX_MODEL_ID_LENGTH);
  const id = boundedPart(readField(record, "id"), MAX_MODEL_ID_LENGTH);
  if (!provider || !id) return null;
  return { provider, id };
}

/**
 * Validates a `text.models` reply into a catalogue, or null when it is not one
 * (2026-12-25 plan, step 1; the renderer's old hand-rolled parser, which
 * failed the *whole* reply on a single bad row, is replaced by this).
 *
 * The envelope must be sound (`models` an array, `defaultAvailable` a boolean,
 * `defaultModel` null or one valid row) — that is a stale/incompatible host,
 * which the UI must report instead of rendering `undefined.map`. Individual
 * rows are different: one bad row is dropped alone, and one bad provider
 * entry is dropped without hiding that provider's models. Row order is
 * preserved verbatim because the server owns the order (scoped-first).
 */
export function normalizeTextGenerationCatalog(raw: unknown): TextGenerationModelCatalog | null {
  const source = asRecord(raw);
  if (!source) return null;
  if (!Array.isArray(source.models)) return null;
  if (typeof source.defaultAvailable !== "boolean") return null;

  let defaultModel: ModelChoice | null = null;
  if (source.defaultModel !== null && source.defaultModel !== undefined) {
    defaultModel = parseModelChoiceRow(source.defaultModel);
    if (!defaultModel) return null;
  }

  const models: ModelChoice[] = [];
  for (const entry of source.models) {
    const row = parseModelChoiceRow(entry);
    // Invalid rows drop individually: one broken host row must not erase the
    // whole picker (that is how a single bad extension row used to hide every
    // provider, including healthy ones).
    if (row) models.push(row);
  }

  const catalog: TextGenerationModelCatalog = {
    models,
    defaultModel,
    defaultAvailable: source.defaultAvailable,
  };

  let rawProviderEntries: Array<[string, unknown]> | null = null;
  if (source.providers !== undefined && source.providers !== null) {
    const rawProviders = asRecord(source.providers);
    // A non-object `providers` is simply absent info, not a broken catalogue.
    if (rawProviders) {
      try {
        rawProviderEntries = Object.entries(rawProviders);
      } catch {
        rawProviderEntries = null;
      }
    }
  }
  if (rawProviderEntries) {
    const providers: Record<string, ProviderChoiceInfo> = {};
    for (const [key, value] of rawProviderEntries) {
      const row = parseProviderChoiceRow(value);
      if (row) {
        const key$ = boundedPart(key, MAX_MODEL_ID_LENGTH);
        if (key$) providers[key$] = row;
      }
    }
    catalog.providers = providers;
  }

  if (Array.isArray(source.scoped)) {
    const scoped: ModelRef[] = [];
    for (const entry of source.scoped) {
      const row = parseScopedRow(entry);
      if (row) scoped.push(row);
    }
    catalog.scoped = scoped;
  }

  return catalog;
}

/** True only when both refs exist and name the same provider and id. */
export function sameModelRef(
  a: ModelRef | null | undefined,
  b: ModelRef | null | undefined,
): boolean {
  if (!a || !b) return false;
  return a.provider === b.provider && a.id === b.id;
}

/**
 * The saved default, resolved against the catalogue (plan decision D12).
 *
 * Precedence is `readDefaultModelRef`'s: the project document wins over the
 * global one. A default that the catalogue does not contain is still reported —
 * with `name: id` and `defaultAvailable: false` — because that is exactly the
 * case the picker has to explain.
 */
export function resolveCatalogueDefault(
  scopes: { global?: unknown; project?: unknown } | null | undefined,
  models: readonly ModelChoice[],
): { defaultModel: ModelChoice | null; defaultAvailable: boolean } {
  const ref = readDefaultModelRef(scopes);
  if (!ref) return { defaultModel: null, defaultAvailable: false };
  const match = models.find((model) => sameModelRef(model, ref));
  if (match) return { defaultModel: { ...match }, defaultAvailable: true };
  return {
    defaultModel: { provider: ref.provider, id: ref.id, name: ref.id },
    defaultAvailable: false,
  };
}
