import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import type { Virtualizer } from "@tanstack/virtual-core";
import { TRANSCRIPT_VIRTUALIZE_THRESHOLD } from "../../../shared/performance";
import { isEditableTarget, isEditorSurfaceTarget } from "../shortcuts/dom-keys";
import type { TranscriptItem } from "./session-events";
import { isDetachKey } from "./scroll-follow";
import {
  captureTranscriptView,
  fallbackTranscriptScrollTop,
  recallTranscriptView,
  rememberTranscriptView,
  resolveTranscriptAnchor,
  transcriptViewGeneration,
  type TranscriptRowGeometry,
  type TranscriptViewEntry,
} from "./transcript-view-memory";

const RESTORE_DEADLINE_MS = 1_500;

interface ViewMemoryFollow {
  isPinned(): boolean;
  restoreScrollTop(top: number): void;
  cancelRestore(reason?: "gesture" | "position"): void;
}

export interface TranscriptViewMemoryOptions {
  tabId?: string;
  items: readonly TranscriptItem[];
  /** False while history is still being hydrated; saves and restores wait. */
  hydrated?: boolean;
  /** Only the focused pane may claim window-level keyboard cancellation. */
  active?: boolean;
  scrollRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  restorePending: boolean;
  onRestorePendingChange(pending: boolean): void;
  follow: ViewMemoryFollow;
}

interface RowGeometry {
  start: number;
  size: number;
}

function rowGeometry(
  node: HTMLDivElement,
  content: HTMLDivElement,
  itemId: string,
): RowGeometry | null {
  const contentTop = content.getBoundingClientRect().top;
  for (const row of node.querySelectorAll<HTMLElement>("[data-item-id]")) {
    if (row.dataset.itemId !== itemId) continue;
    const rect = row.getBoundingClientRect();
    return { start: rect.top - contentTop, size: rect.height };
  }
  return null;
}

function rowsForCapture(
  items: readonly TranscriptItem[],
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  node: HTMLDivElement,
  content: HTMLDivElement,
): TranscriptRowGeometry[] {
  if (items.length > TRANSCRIPT_VIRTUALIZE_THRESHOLD) {
    const rows: TranscriptRowGeometry[] = [];
    for (const virtualRow of virtualizer.getVirtualItems()) {
      const item = items[virtualRow.index];
      // A measured row whose size equals the estimate has no itemSizeCache
      // entry (the delta is zero). The element registry still proves that
      // TanStack has measured the row.
      if (!item || !virtualizer.elementsCache.has(item.id) || virtualRow.size <= 0) continue;
      rows.push({
        itemId: item.id,
        index: virtualRow.index,
        start: virtualRow.start,
        size: virtualRow.size,
      });
    }
    return rows;
  }

  const contentTop = content.getBoundingClientRect().top;
  const rows: TranscriptRowGeometry[] = [];
  for (const row of node.querySelectorAll<HTMLElement>("[data-item-id]")) {
    const itemId = row.dataset.itemId;
    const index = Number(row.dataset.rowIndex);
    if (!itemId || !Number.isInteger(index)) continue;
    const rect = row.getBoundingClientRect();
    rows.push({ itemId, index, start: rect.top - contentTop, size: rect.height });
  }
  return rows;
}

function isDialogTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("[role='dialog']") !== null;
}

/**
 * Coordinates transcript view memory with the follow hook. The follow hook owns
 * scroll intent; this hook owns persistence and cancellable anchor restoration.
 */
export function useTranscriptViewMemory({
  tabId,
  items,
  hydrated = true,
  active = true,
  scrollRef,
  contentRef,
  virtualizer,
  restorePending,
  onRestorePendingChange,
  follow,
}: TranscriptViewMemoryOptions): { cancelRestore(reason?: "gesture" | "position"): void } {
  const itemsRef = useRef(items);
  const virtualizerRef = useRef(virtualizer);
  const followRef = useRef(follow);
  const restorePendingRef = useRef(restorePending);
  const onRestorePendingChangeRef = useRef(onRestorePendingChange);
  const activeRef = useRef(active);
  const hydratedRef = useRef(hydrated);
  const ownRestoreTopRef = useRef<number | null>(null);
  const restoreProgrammaticRef = useRef(false);
  const restoreCleanupRef = useRef<(() => void) | null>(null);
  const handledNodeRef = useRef<HTMLDivElement | null>(null);
  const restoreCancelledRef = useRef(false);
  const ready = items.length > 0 && hydrated;

  // Publish the latest props in a layout effect so callbacks and the next
  // layout cleanup read current values rather than a stale effect closure.
  useLayoutEffect(() => {
    itemsRef.current = items;
    virtualizerRef.current = virtualizer;
    followRef.current = follow;
    restorePendingRef.current = restorePending;
    onRestorePendingChangeRef.current = onRestorePendingChange;
    activeRef.current = active;
    hydratedRef.current = hydrated;
  }, [items, virtualizer, follow, restorePending, onRestorePendingChange, active, hydrated]);

  const cancelRestore = useCallback(
    (reason: "gesture" | "position" = "gesture"): void => {
      // This also stops the effect-local rAF/observer/deadline through its cleanup.
      restoreCleanupRef.current?.();
      restoreCleanupRef.current = null;
      const wasPending = restorePendingRef.current;
      restorePendingRef.current = false;
      if (wasPending) restoreCancelledRef.current = true;
      ownRestoreTopRef.current = null;
      restoreProgrammaticRef.current = false;
      handledNodeRef.current = scrollRef.current;
      followRef.current.cancelRestore(reason);
      if (wasPending) onRestorePendingChangeRef.current(false);
    },
    [scrollRef],
  );

  // A fresh scroller (mount or empty → populated rehydration) re-arms a
  // detached entry. The same node is never re-armed, so user input that
  // cancelled a restore cannot be undone by a later render.
  useLayoutEffect(() => {
    const node = scrollRef.current;
    if (!tabId || restorePending || restoreCancelledRef.current) return;
    if (!node || node === handledNodeRef.current) return;
    handledNodeRef.current = node;
    const entry = recallTranscriptView(tabId);
    if (entry && !entry.pinned) {
      restorePendingRef.current = true;
      onRestorePendingChangeRef.current(true);
    }
  }, [tabId, restorePending, ready, items.length, scrollRef]);

  // Intent listeners exist even while history is still hydrating or the
  // scroller has not mounted, so a wheel/touch/pointer/key gesture always wins.
  useLayoutEffect(() => {
    if (!tabId || !restorePending) return;
    const node = scrollRef.current;
    const cancelGesture = (): void => {
      cancelRestore("gesture");
    };
    const cancelForScroll = (): void => {
      if (!restorePendingRef.current || restoreProgrammaticRef.current) return;
      const current = scrollRef.current;
      if (!current) return;
      const ownTop = ownRestoreTopRef.current;
      if (ownTop !== null && Math.abs(current.scrollTop - ownTop) <= 1) return;
      cancelRestore("position");
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!activeRef.current || !isDetachKey(event.key)) return;
      if (
        isEditableTarget(event.target) ||
        isEditorSurfaceTarget(event.target) ||
        isDialogTarget(event.target)
      ) {
        return;
      }
      cancelRestore("gesture");
    };
    if (node) {
      node.addEventListener("wheel", cancelGesture, { passive: true });
      node.addEventListener("pointerdown", cancelGesture);
      node.addEventListener("touchstart", cancelGesture, { passive: true });
      node.addEventListener("scroll", cancelForScroll, { passive: true });
    }
    window.addEventListener("keydown", onKeyDown);
    return () => {
      if (node) {
        node.removeEventListener("wheel", cancelGesture);
        node.removeEventListener("pointerdown", cancelGesture);
        node.removeEventListener("touchstart", cancelGesture);
        node.removeEventListener("scroll", cancelForScroll);
      }
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [tabId, restorePending, ready, items.length, scrollRef, cancelRestore]);

  // Save on scroll (snapshot taken synchronously while attached, written with
  // rAF coalescing) and flush the last snapshot during cleanup. Reading the DOM
  // in a cleanup can yield a detached scroller (scrollTop 0); keeping the last
  // attached snapshot avoids losing the reading range on an immediate switch.
  useLayoutEffect(() => {
    const node = scrollRef.current;
    const content = contentRef.current;
    if (!tabId || !node || !content || !ready) return;
    const generation = transcriptViewGeneration(tabId);
    let frame: number | null = null;
    let latest: TranscriptViewEntry | null = null;
    const captureNow = (): TranscriptViewEntry | null => {
      if (!tabId || restorePendingRef.current || !hydratedRef.current) return null;
      if (!node.isConnected) return null;
      return captureTranscriptView({
        items: itemsRef.current,
        rows: rowsForCapture(itemsRef.current, virtualizerRef.current, node, content),
        scrollTop: node.scrollTop,
        scrollHeight: node.scrollHeight,
        clientHeight: node.clientHeight,
        pinned: followRef.current.isPinned(),
      });
    };
    const writeLatest = (entry: TranscriptViewEntry | null): void => {
      if (!tabId || !entry || restorePendingRef.current || !hydratedRef.current) return;
      // Pinned state can change in the same scroll dispatch after the geometry
      // snapshot; record the follow engine's final state for this position.
      const pinned = followRef.current.isPinned();
      rememberTranscriptView(tabId, { ...entry, pinned }, generation);
    };
    const scheduleSave = (): void => {
      const entry = captureNow();
      if (entry) {
        latest = entry;
        // A fresh post-cancel save means the reader's new range is in memory;
        // a later rehydrated scroller may safely restore that instead.
        restoreCancelledRef.current = false;
      }
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        writeLatest(latest);
      });
    };
    const onScroll = (): void => {
      if (restorePendingRef.current) return;
      scheduleSave();
    };
    node.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      node.removeEventListener("scroll", onScroll);
      if (frame !== null) cancelAnimationFrame(frame);
      const fresh = captureNow();
      if (fresh) latest = fresh;
      writeLatest(latest);
    };
  }, [tabId, ready, scrollRef, contentRef]);

  // Restore a detached entry after history and row geometry are ready. Virtual
  // rows are brought into view first; only their measured DOM geometry can
  // produce the final intra-row offset. Every retry is cancellable.
  useEffect(() => {
    if (!tabId || !restorePending || !ready) return;
    const node = scrollRef.current;
    const content = contentRef.current;
    if (!node || !content) return;

    const generation = transcriptViewGeneration(tabId);
    let stopped = false;
    let frame: number | null = null;
    let observer: ResizeObserver | null = null;
    let deadline: ReturnType<typeof setTimeout> | null = null;
    let requestedIndex: number | null = null;

    const cleanup = (): void => {
      stopped = true;
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      observer?.disconnect();
      observer = null;
      if (deadline !== null) clearTimeout(deadline);
      deadline = null;
      if (restoreCleanupRef.current === cleanup) restoreCleanupRef.current = null;
    };
    const finish = (): void => {
      if (stopped) return;
      stopped = true;
      cleanup();
      restorePendingRef.current = false;
      restoreCancelledRef.current = false;
      ownRestoreTopRef.current = null;
      handledNodeRef.current = node;
      onRestorePendingChangeRef.current(false);
    };
    const write = (top: number): void => {
      if (stopped) return;
      if (transcriptViewGeneration(tabId) !== generation) {
        cancelRestore("position");
        return;
      }
      restoreProgrammaticRef.current = true;
      if (itemsRef.current.length > TRANSCRIPT_VIRTUALIZE_THRESHOLD) {
        // scrollToIndex has its own reconciliation loop. Replace it with an
        // absolute offset, otherwise a later frame can overwrite the intra-row
        // offset with the row's start position.
        virtualizerRef.current.scrollToOffset(top, { behavior: "auto" });
      }
      followRef.current.restoreScrollTop(top);
      ownRestoreTopRef.current = node.scrollTop;
      restoreProgrammaticRef.current = false;
      finish();
    };
    const attempt = (): boolean => {
      if (stopped) return true;
      if (transcriptViewGeneration(tabId) !== generation) {
        cancelRestore("position");
        return true;
      }
      // Re-read memory so an invalidated entry can never be restored from a
      // stale render-time snapshot.
      const entry = recallTranscriptView(tabId);
      if (!entry || entry.pinned) {
        cancelRestore("position");
        return true;
      }
      const resolved = resolveTranscriptAnchor(entry, itemsRef.current);
      if (!resolved) {
        // A later hydration batch may still contain the anchor. The deadline
        // below supplies the bounded pixel fallback instead of committing early.
        return false;
      }

      let target: number;
      if (itemsRef.current.length > TRANSCRIPT_VIRTUALIZE_THRESHOLD) {
        const virtualRow = virtualizerRef.current
          .getVirtualItems()
          .find((row) => row.index === resolved.index);
        if (
          !virtualRow ||
          virtualRow.size <= 0 ||
          !virtualizerRef.current.elementsCache.has(resolved.itemId)
        ) {
          const maximum = Math.max(0, node.scrollHeight - node.clientHeight);
          const estimatedStart = resolved.index * 96;
          const geometryReady = node.clientHeight > 0 && node.scrollHeight > 0;
          // An effect can run before the browser has laid out the scroller.
          // Do not start TanStack's reconciliation until the DOM can actually
          // hold the requested offset; otherwise its later write looks like a
          // competing user scroll and cancels the restore.
          if (!geometryReady) return false;
          const requestWasEffective =
            requestedIndex === resolved.index &&
            geometryReady &&
            node.scrollTop >= Math.min(estimatedStart, maximum) - 1;
          if (!requestWasEffective) {
            requestedIndex = resolved.index;
            restoreProgrammaticRef.current = true;
            virtualizerRef.current.scrollToIndex(resolved.index, {
              align: "start",
              behavior: "auto",
            });
            ownRestoreTopRef.current = node.scrollTop;
            restoreProgrammaticRef.current = false;
          }
          return false;
        }
        target = virtualRow.start + resolved.offsetPx;
      } else {
        const geometry = rowGeometry(node, content, resolved.itemId);
        if (!geometry || geometry.size <= 0) return false;
        target = geometry.start + resolved.offsetPx;
      }
      if (!Number.isFinite(target)) return false;
      const maximum = Math.max(0, node.scrollHeight - node.clientHeight);
      if (target > maximum + 1) return false;
      write(target);
      return true;
    };
    const schedule = (): void => {
      if (stopped || frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        if (!attempt()) schedule();
      });
    };

    restoreCleanupRef.current = cleanup;
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(() => {
        if (!stopped && !attempt()) schedule();
      });
      observer.observe(content);
    }
    deadline = setTimeout(() => {
      if (stopped) return;
      if (transcriptViewGeneration(tabId) !== generation) {
        cancelRestore("position");
        return;
      }
      const entry = recallTranscriptView(tabId);
      if (!entry) {
        cancelRestore("position");
        return;
      }
      write(fallbackTranscriptScrollTop(entry, node.scrollHeight, node.clientHeight));
    }, RESTORE_DEADLINE_MS);

    if (!attempt()) schedule();
    return cleanup;
  }, [tabId, restorePending, ready, scrollRef, contentRef, cancelRestore]);

  return { cancelRestore };
}
