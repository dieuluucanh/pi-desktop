import type { ExtensionWorkingState } from "../../../shared/extension-ui";
import type { TabRecord, TabStatus } from "../../../shared/session-ipc";
import { useAppStore } from "./app-store";
import { extensionOwnsWork } from "./extension-working";

/**
 * The status every dot paints. `tab.status` is the host's own streaming fact;
 * an extension can own long-running work while the host is idle (the in-process
 * Orchestrator Build child, a manual review). Those tabs are "working" in the
 * UI while the persisted lifecycle stays `idle`.
 *
 * Only `idle` is upgraded: `starting`, `running`, `crashed`, `failed` and
 * `stopped` keep their raw meaning, so a stopped host cannot inherit a stale
 * extension message.
 */
export function effectiveTabStatus(
  status: TabStatus,
  working: ExtensionWorkingState | null | undefined,
): TabStatus {
  return status === "idle" && extensionOwnsWork(working) ? "running" : status;
}

export function useEffectiveTabStatus(tab: TabRecord): TabStatus {
  return useAppStore((state) => effectiveTabStatus(tab.status, state.extensionUi[tab.id]?.working));
}
