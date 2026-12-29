/**
 * The commit-message model list (2026-11-25 plan step 18; provider grouping and
 * refresh from the 2026-12-25 plan step 6).
 *
 * The chevron beside the sparkle opens this **inline**, in flow below the
 * textarea. It is deliberately not a portal popup: the rail is 320 px wide, so a
 * floating menu clips and steals pointer events (the branch list and the `⋯`
 * options made the same call).
 *
 * The list has one writer: selecting a row saves `prefs.commitMessage.model`
 * (`null` = Default) through the store and closes. Nothing here calls a model —
 * the catalogue is read once on open and the store caches it per folder, so
 * reopening the menu is free. The one network action the menu owns is the
 * **Refresh models** icon in the filter search box: a single targeted refresh the user asked for.
 *
 * The rows arrive in the server's order (the `enabledModels` scope first, like
 * terminal Pi) and are never re-sorted here. Providers get a header at their
 * first row; a provider the runtime knows about but that has **no** rows gets
 * no header — an unconfigured provider is filtered by the availability pass and
 * contributes nothing, exactly like the terminal picker. A provider that does
 * have rows while `configured: false` (only possible via the offline fallback
 * catalogue) renders muted with a one-line sign-in hint.
 *
 * Two states are explained rather than hidden:
 *
 *  - the catalogue failed to load — the error line stays and the Default row is
 *    still rendered (disabled, because no default could be resolved);
 *  - the saved pick is no longer in the catalogue — the list still renders and a
 *    line names the missing model instead of silently checking nothing.
 */

import { useEffect, useState, type RefObject } from "react";
import { Check, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import {
  formatModelRef,
  sameModelRef,
  type ModelChoice,
  type ProviderChoiceInfo,
} from "../../../shared/text-generation";
import type { CommitMessageModelRef } from "../../../shared/commit-prefs";
import { useAppStore } from "../state/app-store";
import { cn } from "../ui/cn";

export interface CommitModelMenuProps {
  /** The folder whose catalogue is shown and whose pref is written. */
  projectPath: string;
  onClose(): void;
  /** Where Escape sends focus — the chevron that opened this list. */
  returnFocusTo?: RefObject<HTMLButtonElement | null>;
}

/** One contiguous server-ordered run of a provider's visible rows. */
interface ProviderGroup {
  provider: string;
  label: string;
  /** False only when the host explicitly reported the provider unconfigured. */
  configured: boolean;
  models: ModelChoice[];
}

/** Groups the visible rows in server order — a header where the provider changes. */
function groupRows(
  models: readonly ModelChoice[],
  providers: Record<string, ProviderChoiceInfo> | undefined,
): ProviderGroup[] {
  const groups: ProviderGroup[] = [];
  for (const model of models) {
    const last = groups[groups.length - 1];
    if (last && last.provider === model.provider) {
      last.models.push(model);
      continue;
    }
    const info = providers?.[model.provider];
    groups.push({
      provider: model.provider,
      label: info?.label ?? model.provider,
      configured: info ? info.configured : true,
      models: [model],
    });
  }
  return groups;
}

export function CommitModelMenu({ projectPath, onClose, returnFocusTo }: CommitModelMenuProps) {
  const catalogue = useAppStore((state) => state.commitModels[projectPath]);
  const saved = useAppStore((state) => state.prefs.commitMessage.model);
  const loadCommitModels = useAppStore((state) => state.loadCommitModels);
  const setCommitMessageModel = useAppStore((state) => state.setCommitMessageModel);

  const [query, setQuery] = useState("");
  const [loadFailed, setLoadFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // Idempotent: the store caches a folder's catalogue, so a second open (or a
  // reopen after a pick) never re-asks the host.
  useEffect(() => {
    let live = true;
    void loadCommitModels(projectPath).then((result) => {
      if (live && !result.ok) setLoadFailed(true);
    });
    return () => {
      live = false;
    };
  }, [loadCommitModels, projectPath]);

  // Escape belongs to the list while it is open: close it and hand focus back to
  // the chevron, so a keyboard user is never stranded. Capture phase, because the
  // focus may still be on the chevron itself.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
      returnFocusTo?.current?.focus();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onClose, returnFocusTo]);

  const select = (model: CommitMessageModelRef | null): void => {
    setCommitMessageModel(model);
    onClose();
  };

  const refresh = (): void => {
    if (refreshing) return;
    setRefreshing(true);
    // The store replaces the cached entry on success and keeps it on failure;
    // the menu stays open either way and the outcome is one toast.
    void loadCommitModels(projectPath, { refresh: true }).then((result) => {
      setRefreshing(false);
      if (result.ok) {
        toast.success("Model list refreshed");
      } else {
        toast.warning(result.error);
      }
    });
  };

  const defaultModel = catalogue?.defaultModel ?? null;
  const defaultAvailable = catalogue?.defaultAvailable ?? false;
  const defaultSelected = saved === null;
  const defaultLabel = defaultModel ? `Default (${formatModelRef(defaultModel)})` : "Default";

  const needle = query.trim().toLowerCase();
  const labelOf = (provider: string): string => catalogue?.providers?.[provider]?.label ?? provider;
  const matches = (model: ModelChoice): boolean => {
    if (needle.length === 0) return true;
    // The provider *label* is searchable too: what the header shows is what a
    // user types, and it is not always the provider id.
    return (
      model.name.toLowerCase().includes(needle) ||
      model.provider.toLowerCase().includes(needle) ||
      labelOf(model.provider).toLowerCase().includes(needle) ||
      model.id.toLowerCase().includes(needle)
    );
  };
  const models = (catalogue?.models ?? []).filter(matches);
  const groups = groupRows(models, catalogue?.providers);

  const savedMissing =
    saved !== null &&
    catalogue != null &&
    !catalogue.models.some((model) => sameModelRef(model, saved));

  const emptyCatalogue = catalogue != null && catalogue.models.length === 0;

  return (
    <div
      id="commit-model-menu"
      data-testid="commit-model-menu"
      role="group"
      aria-label="Commit message model"
      className="flex flex-col gap-1 rounded-sm border border-line bg-raised/40 p-1"
    >
      <div className="relative" data-testid="commit-model-search">
        <input
          aria-label="Filter models"
          placeholder="Filter models"
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="w-full rounded-sm border border-line bg-sunken py-1 pl-2 pr-8 text-[11px] text-ink outline-none focus:border-accent"
        />
        {/* The only network action, and only on request: the store replaces the
            cached catalogue on success and keeps it on failure. */}
        <button
          type="button"
          data-testid="commit-model-refresh"
          disabled={refreshing}
          onClick={refresh}
          aria-label="Refresh models"
          title="Refresh models"
          aria-busy={refreshing}
          className="absolute right-1 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-xs text-ink-faint hover:bg-raised hover:text-ink disabled:opacity-50 disabled:hover:bg-transparent"
        >
          <RefreshCw className={cn("size-3", refreshing && "animate-spin")} aria-hidden />
        </button>
      </div>

      <div
        className="flex max-h-56 flex-col gap-0.5 overflow-y-auto"
        data-testid="commit-model-list"
      >
        <button
          type="button"
          data-testid="commit-model-default"
          aria-pressed={defaultSelected}
          disabled={defaultModel === null}
          title={
            defaultModel
              ? `Use the Default mode model (${formatModelRef(defaultModel)})`
              : "No default model is configured"
          }
          onClick={() => select(null)}
          className={cn(
            "flex w-full items-center gap-2 rounded-xs px-1 py-0.5 text-left text-[11px] hover:bg-raised disabled:opacity-50 disabled:hover:bg-transparent",
            defaultSelected ? "text-ink" : "text-ink-faint",
          )}
        >
          <span aria-hidden className="flex size-3.5 shrink-0 items-center justify-center">
            {defaultSelected ? <Check className="size-3" /> : null}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate">{defaultLabel}</span>
            {defaultModel && !defaultAvailable ? (
              <span className="block truncate text-[10px] text-warn">
                This model is unavailable
              </span>
            ) : null}
          </span>
        </button>

        {catalogue == null ? (
          loadFailed ? null : (
            <p className="px-1 text-[11px] text-ink-faint" data-testid="commit-model-loading">
              Loading models…
            </p>
          )
        ) : models.length === 0 ? (
          <p className="px-1 text-[11px] text-ink-faint" data-testid="commit-model-empty">
            {needle.length > 0 ? "No model matches that filter." : "No models are available."}
          </p>
        ) : (
          groups.map((group, index) => (
            <div
              key={`${group.provider}-${index}`}
              data-testid="commit-model-provider"
              data-provider={group.provider}
            >
              <div
                data-testid={`commit-model-group-${group.provider}`}
                className={cn(
                  "flex items-baseline gap-1 px-1 pt-1 text-[10px] font-medium uppercase tracking-wide",
                  group.configured ? "text-ink" : "text-ink-faint",
                )}
              >
                <span className="min-w-0 flex-1 truncate">{group.label}</span>
                <span className="font-mono text-[9px]">{group.models.length}</span>
              </div>
              {!group.configured ? (
                <p
                  data-testid={`commit-model-hint-${group.provider}`}
                  className="px-1 text-[10px] text-warn"
                >
                  Not signed in — add a key under Connections. These models may not answer.
                </p>
              ) : null}
              {group.models.map((model) => {
                const selected = sameModelRef(model, saved);
                const key = `${model.provider}/${model.id}`;
                return (
                  <button
                    key={key}
                    type="button"
                    data-testid={`commit-model-${key}`}
                    aria-pressed={selected}
                    title={`${model.name} (${key})`}
                    onClick={() => select({ provider: model.provider, id: model.id })}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-xs px-1 py-0.5 text-left text-[11px] hover:bg-raised",
                      selected ? "text-ink" : "text-ink-faint",
                      // Fallback-catalogue rows of an unconfigured provider:
                      // present but muted — the hint above explains why.
                      group.configured ? undefined : "opacity-60",
                    )}
                  >
                    <span
                      aria-hidden
                      className="flex size-3.5 shrink-0 items-center justify-center"
                    >
                      {selected ? <Check className="size-3" /> : null}
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                      {model.name}
                      <span className="ml-1 font-mono text-[10px] text-ink-faint">{key}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          ))
        )}
      </div>

      {/* The fully-empty catalogue gets the same pointer as a muted group:
          there is nothing to pick until a provider is configured. */}
      {emptyCatalogue && !loadFailed ? (
        <p data-testid="commit-model-empty-hint" className="px-1 text-[10px] text-warn">
          Configure a provider under Connections to generate commit messages.
        </p>
      ) : null}

      {loadFailed && catalogue == null ? (
        <p role="alert" data-testid="commit-model-error" className="px-1 text-[11px] text-danger">
          The model list could not be loaded.
        </p>
      ) : null}

      {savedMissing && saved !== null ? (
        <p data-testid="commit-model-saved-missing" className="px-1 text-[11px] text-warn">
          The saved model {formatModelRef(saved)} is unavailable — pick another one.
        </p>
      ) : null}
    </div>
  );
}
