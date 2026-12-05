import { beforeEach, describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";

import type { ExtensionWorkingState } from "../../src/shared/extension-ui";
import type { TabRecord, TabStatus } from "../../src/shared/session-ipc";
import { useAppStore } from "../../src/renderer/src/state/app-store";
import { effectiveTabStatus, useEffectiveTabStatus } from "../../src/renderer/src/state/tab-status";

/**
 * The status every dot paints. The persisted `TabStatus` is the host lifecycle
 * fact; an extension owning long-running work upgrades an idle tab to the
 * running accent while the host stays idle.
 */

const TAB_STATUSES: readonly TabStatus[] = [
  "starting",
  "idle",
  "running",
  "crashed",
  "failed",
  "stopped",
];

const OWNING_WORK: ExtensionWorkingState = {
  message: "Working · ESC to pause",
  visible: true,
  frames: null,
  intervalMs: null,
};

function tab(overrides: Partial<TabRecord> = {}): TabRecord {
  return {
    id: "tab-1",
    kind: "session",
    cwd: "C:/project",
    title: "Session",
    sessionFile: null,
    status: "idle",
    createdAt: 0,
    lastActiveAt: 0,
    model: null,
    ...overrides,
  };
}

describe("effectiveTabStatus", () => {
  it.each(TAB_STATUSES)("keeps %s unchanged when no extension owns work", (status) => {
    expect(effectiveTabStatus(status, null)).toBe(status);
    expect(effectiveTabStatus(status, undefined)).toBe(status);
  });

  it("upgrades idle to running while an extension owns work", () => {
    expect(effectiveTabStatus("idle", OWNING_WORK)).toBe("running");
  });

  it("keeps idle when the working surface is hidden", () => {
    expect(effectiveTabStatus("idle", { ...OWNING_WORK, visible: false })).toBe("idle");
  });

  it("keeps idle when there is no working message", () => {
    expect(effectiveTabStatus("idle", { ...OWNING_WORK, message: null })).toBe("idle");
  });

  it("keeps an idle tab running for a message with empty frames", () => {
    expect(effectiveTabStatus("idle", { ...OWNING_WORK, frames: [] })).toBe("running");
  });

  it.each(TAB_STATUSES.filter((status) => status !== "idle"))(
    "does not upgrade %s even while an extension owns work",
    (status) => {
      expect(effectiveTabStatus(status, OWNING_WORK)).toBe(status);
    },
  );
});

describe("useEffectiveTabStatus", () => {
  beforeEach(() => {
    useAppStore.setState({ extensionUi: {} });
  });

  it("reads the tab's working state from the store", () => {
    const record = tab();
    useAppStore.setState({
      extensionUi: {
        [record.id]: {
          statuses: {},
          widgets: [],
          working: OWNING_WORK,
          hiddenThinkingLabel: null,
          title: null,
          toolsExpanded: null,
          autocompleteProviders: 0,
          editor: null,
        },
      },
    });

    const { result } = renderHook(() => useEffectiveTabStatus(record));
    expect(result.current).toBe("running");
  });

  it("falls back to the host status when the store has no working state", () => {
    const record = tab({ status: "crashed" });
    const { result } = renderHook(() => useEffectiveTabStatus(record));
    expect(result.current).toBe("crashed");
  });
});
