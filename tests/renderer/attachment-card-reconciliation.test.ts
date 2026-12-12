import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AttachmentTranscriptCard } from "../../src/shared/attachments";
import { DEFAULT_PREFS } from "../../src/shared/prefs";
import type { SessionEventEntry } from "../../src/shared/session-ipc";
import {
  createTranscriptState,
  reduceSessionEvents,
  type TranscriptState,
} from "../../src/renderer/src/session/session-events";
import {
  clearPendingAttachmentCards,
  flushPendingAttachmentCards,
  pendingAttachmentCardCount,
  rememberPendingAttachmentCard,
  useAppStore,
} from "../../src/renderer/src/state/app-store";
import { installBridge } from "./fixtures";

/**
 * A card accepted by the host can arrive before (or after) its live user
 * message is folded into the transcript. The pending map exists so the earlier
 * arrival is not lost, and it must stay bounded and die with its tab/epoch.
 */

const TAB = "tab-1";

const opaque = (n: number): string =>
  `123e4567-e89b-42d3-a456-${String(426614174000 + n).padStart(12, "0")}`;

function card(turn = 99): AttachmentTranscriptCard {
  return {
    version: 1,
    status: "submitted",
    associationEntryId: `assoc-${turn}`,
    userEntryId: `user-entry-${turn}`,
    turnId: opaque(turn),
    files: [{ representationId: opaque(1), originalId: opaque(2), modality: "text" }],
  };
}

function messageStart(turnId: string): SessionEventEntry {
  return {
    event: "message_start",
    payload: {
      attachmentTurnId: turnId,
      message: { role: "user", content: "Review this file" },
    },
  } as SessionEventEntry;
}

function messageOf(state: TranscriptState) {
  const item = state.items.at(-1);
  if (item?.kind !== "message") throw new Error("expected a message item");
  return item.message;
}

function reset(): void {
  installBridge();
  clearPendingAttachmentCards(TAB);
  useAppStore.setState({
    prefs: { ...DEFAULT_PREFS, drafts: {} },
    tabs: [
      {
        id: TAB,
        kind: "session",
        cwd: "C:/work/app",
        title: "app",
        sessionFile: null,
        status: "idle",
        createdAt: 1,
        lastActiveAt: 1,
        model: null,
      },
    ],
    activeTabId: TAB,
    sessionEpochs: { [TAB]: 0 },
    transcripts: {},
  });
}

describe("attachment transcript card reconciliation", () => {
  beforeEach(reset);

  it("applies a card that arrived before its live message", () => {
    rememberPendingAttachmentCard({ tabId: TAB, card: card(), sessionEpoch: 0 });
    const folded = reduceSessionEvents(createTranscriptState(), [messageStart(opaque(99))]);

    const flushed = flushPendingAttachmentCards(TAB, folded);

    expect(messageOf(flushed).attachmentCard).toMatchObject({ turnId: opaque(99) });
    expect(pendingAttachmentCardCount()).toBe(0);
  });

  it("keeps a card while its message is absent and evicts only the oldest at the cap", () => {
    for (let turn = 0; turn < 33; turn += 1) {
      rememberPendingAttachmentCard({ tabId: TAB, card: card(turn), sessionEpoch: 0 });
    }
    expect(pendingAttachmentCardCount()).toBe(32);

    // Turn 0 was the oldest entry and is gone; turn 1 is the oldest survivor.
    const evicted = flushPendingAttachmentCards(
      TAB,
      reduceSessionEvents(createTranscriptState(), [messageStart(opaque(0))]),
    );
    expect(messageOf(evicted).attachmentCard).toBeUndefined();

    const kept = flushPendingAttachmentCards(
      TAB,
      reduceSessionEvents(createTranscriptState(), [messageStart(opaque(1))]),
    );
    expect(messageOf(kept).attachmentCard).toMatchObject({ turnId: opaque(1) });
  });

  it("drops a tab's cards when the tab closes", () => {
    rememberPendingAttachmentCard({ tabId: TAB, card: card(1), sessionEpoch: 0 });
    rememberPendingAttachmentCard({ tabId: TAB, card: card(2), sessionEpoch: 0 });

    clearPendingAttachmentCards(TAB);

    expect(pendingAttachmentCardCount()).toBe(0);
  });

  it("drops cards from a replaced session epoch but keeps the current one", () => {
    rememberPendingAttachmentCard({ tabId: TAB, card: card(1), sessionEpoch: 0 });
    rememberPendingAttachmentCard({ tabId: TAB, card: card(2), sessionEpoch: 1 });

    clearPendingAttachmentCards(TAB, 1);

    expect(pendingAttachmentCardCount()).toBe(1);
    const flushed = flushPendingAttachmentCards(
      TAB,
      reduceSessionEvents(createTranscriptState(), [messageStart(opaque(2))]),
    );
    expect(messageOf(flushed).attachmentCard).toMatchObject({ turnId: opaque(2) });
  });

  it("retries the host lookup before giving up on the card", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({ attachmentCard: null })
      .mockResolvedValueOnce({ attachmentCard: card() });
    (window.pi as unknown as { sessions: { request: unknown } }).sessions.request = request;
    useAppStore.setState({
      transcripts: {
        [TAB]: reduceSessionEvents(createTranscriptState(), [messageStart(opaque(99))]),
      },
    });

    await useAppStore.getState().reconcileAttachmentSubmission(TAB, {
      outcome: "accepted",
      turnId: opaque(99),
      attemptId: opaque(5),
      userEntryId: "user-entry-99",
      associationEntryId: "assoc-99",
    });

    expect(request).toHaveBeenCalledTimes(2);
    const transcript = useAppStore.getState().transcripts[TAB];
    expect(transcript).toBeDefined();
    expect(messageOf(transcript!).attachmentCard).toMatchObject({ turnId: opaque(99) });
  });

  it("remembers the card when the live message has not been folded yet", async () => {
    const request = vi.fn().mockResolvedValue({ attachmentCard: card() });
    (window.pi as unknown as { sessions: { request: unknown } }).sessions.request = request;
    useAppStore.setState({ transcripts: { [TAB]: createTranscriptState() } });

    await useAppStore.getState().reconcileAttachmentSubmission(TAB, {
      outcome: "accepted",
      turnId: opaque(99),
      attemptId: opaque(5),
      userEntryId: "user-entry-99",
      associationEntryId: "assoc-99",
    });

    expect(pendingAttachmentCardCount()).toBe(1);
    const flushed = flushPendingAttachmentCards(
      TAB,
      reduceSessionEvents(createTranscriptState(), [messageStart(opaque(99))]),
    );
    expect(messageOf(flushed).attachmentCard).toMatchObject({ turnId: opaque(99) });
    expect(pendingAttachmentCardCount()).toBe(0);
  });
});
