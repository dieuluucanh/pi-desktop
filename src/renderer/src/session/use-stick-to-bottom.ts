/**
 * The transcript's follow engine.
 *
 * Following is a state, not a distance guess. A pinned viewport follows content
 * growth; a reader who moves above the pinned baseline becomes unpinned. The
 * hook also treats explicit gestures and an in-progress pointer interaction as
 * intent before the browser delivers the corresponding scroll event.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { hasSelectionWithin } from "../ui/clipboard";
import {
  PIN_EPSILON_PX,
  SMOOTH_GUARD_MS,
  bottomScrollTop,
  decideScrollFollow,
  isAtBottom,
  isDetachKey,
  isScrollUpTouch,
  isScrollUpWheel,
  isUpwardScrollIntent,
  type ScrollMetrics,
} from "./scroll-follow";

export interface StickToBottomOptions {
  /** The transcript's item count; growth pins when the view is following. */
  itemCount: number;
  /** A size signature of the last item's streamed text (`streamSize`). */
  contentSignature: number;
  /** The virtualizer's total size, when the transcript virtualizes. */
  contentSize?: number;
  /** Suspends follow while an overlay owns the user's attention. */
  paused?: boolean;
  /** Only the focused pane may claim window-level scroll-up keys. */
  active?: boolean;
  /** Initial follow state restored from per-tab view memory. */
  initialPinned?: boolean;
  /** Suspends scroll-event classification while an anchor restore is pending. */
  restorePending?: boolean;
}

export interface StickToBottom {
  scrollRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  atBottom: boolean;
  hasNews: boolean;
  isPinned(): boolean;
  scrollToBottom(behavior?: ScrollBehavior, options?: { force?: boolean }): void;
  detachForJump(): void;
  /** Restore a reading offset without converting it into a follow pin. */
  restoreScrollTop(top: number): void;
  /** Cancel the hook's own-restore scroll-event guard and reconcile the position. */
  cancelRestore(reason?: "gesture" | "position"): void;
}

function metricsOf(node: HTMLDivElement): ScrollMetrics {
  return {
    scrollTop: node.scrollTop,
    scrollHeight: node.scrollHeight,
    clientHeight: node.clientHeight,
  };
}

function isEditableTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  return Boolean(
    element?.closest?.(
      "input, textarea, select, [contenteditable='true'], .cm-editor, [role='dialog']",
    ),
  );
}

export function useStickToBottom({
  itemCount,
  contentSignature,
  contentSize = 0,
  paused = false,
  active = true,
  initialPinned = true,
  restorePending = false,
}: StickToBottomOptions): StickToBottom {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const pinnedRef = useRef(initialPinned);
  const pinnedTopRef = useRef(0);
  const baselineInitializedRef = useRef(false);
  const lastScrollNodeRef = useRef<HTMLDivElement | null>(null);
  const lastScrollTopRef = useRef<number | null>(null);
  const lastScrollHeightRef = useRef<number | null>(null);
  const interactingRef = useRef(false);
  const pointerIdRef = useRef<number | null>(null);
  const pinRequestedRef = useRef(false);
  const restoreOwnTopRef = useRef<number | null>(null);
  /** A deadline while a smooth jump animates the viewport. */
  const smoothUntilRef = useRef<number | null>(null);
  const [atBottom, setAtBottom] = useState(initialPinned);
  const [hasNews, setHasNews] = useState(false);

  const recordPosition = useCallback((node: HTMLDivElement, pinned: boolean): void => {
    const metrics = metricsOf(node);
    const bottom = bottomScrollTop(metrics);
    // Some test/browser shims do not clamp scrollTop like a real scroller. Keep
    // the logical pinned position at the tail rather than recording an overshoot.
    lastScrollTopRef.current = pinned
      ? Math.min(Math.max(0, metrics.scrollTop), bottom)
      : Math.max(0, metrics.scrollTop);
    lastScrollHeightRef.current = metrics.scrollHeight;
  }, []);

  /** Write an explicit or already-authorized pin and record its new baseline. */
  const writePin = useCallback(
    (behavior: ScrollBehavior = "auto"): void => {
      const node = scrollRef.current;
      if (!node) return;
      smoothUntilRef.current = behavior === "smooth" ? Date.now() + SMOOTH_GUARD_MS : null;
      restoreOwnTopRef.current = null;
      if (typeof node.scrollTo === "function") {
        node.scrollTo({ top: node.scrollHeight, behavior });
      } else {
        node.scrollTop = node.scrollHeight;
      }
      pinnedRef.current = true;
      baselineInitializedRef.current = true;
      pinnedTopRef.current = bottomScrollTop(metricsOf(node));
      recordPosition(node, true);
      setAtBottom(true);
      setHasNews(false);
    },
    [recordPosition],
  );

  const isPinned = useCallback((): boolean => pinnedRef.current, []);

  /** Stop following: a gesture or a jump took the viewport; the pill is the way back. */
  const detach = useCallback((): void => {
    const node = scrollRef.current;
    restoreOwnTopRef.current = null;
    if (node) recordPosition(node, false);
    // A gesture also cancels a pending smooth jump: the reader wins the race.
    smoothUntilRef.current = null;
    if (!pinnedRef.current) return;
    pinnedRef.current = false;
    setAtBottom(false);
  }, [recordPosition]);

  /** Re-read the DOM before an automatic pin, including before its scroll event. */
  const detachForCurrentPosition = useCallback(
    (node: HTMLDivElement): boolean => {
      const metrics = metricsOf(node);
      const previous =
        lastScrollTopRef.current !== null && lastScrollHeightRef.current !== null
          ? {
              scrollTop: lastScrollTopRef.current,
              scrollHeight: lastScrollHeightRef.current,
            }
          : null;
      if (isUpwardScrollIntent(metrics, previous)) {
        detach();
        return true;
      }
      if (pinnedRef.current && baselineInitializedRef.current) {
        const decision = decideScrollFollow({
          pinned: true,
          pinnedTop: pinnedTopRef.current,
          ...metrics,
        });
        if (decision.kind === "detach") {
          detach();
          return true;
        }
      }
      return false;
    },
    [detach],
  );

  const scrollToBottom = useCallback(
    (behavior: ScrollBehavior = "auto", options?: { force?: boolean }): void => {
      const node = scrollRef.current;
      if (!node) {
        // Ctrl+End on the detached empty transcript has no scroller yet. Record
        // the forced pin so the first populated layout still lands on the tail.
        if (options?.force) {
          smoothUntilRef.current = null;
          restoreOwnTopRef.current = null;
          pinRequestedRef.current = false;
          pinnedRef.current = true;
          baselineInitializedRef.current = false;
          pinnedTopRef.current = 0;
          setAtBottom(true);
          setHasNews(false);
        }
        return;
      }
      if (!options?.force) {
        if (interactingRef.current) {
          // Coalesce a pin requested during a drag; pointer release re-evaluates it.
          pinRequestedRef.current = true;
          return;
        }
        if (detachForCurrentPosition(node)) return;
      }
      // A live selection belongs to the user. Auto-follow must not move the
      // viewport out from under a drag-select while a response streams.
      if (!options?.force && hasSelectionWithin(node)) {
        setAtBottom(false);
        setHasNews(true);
        return;
      }
      writePin(behavior);
    },
    [detachForCurrentPosition, writePin],
  );

  /** Coalesce automatic pin requests while a pointer owns the viewport. */
  const requestPin = useCallback((): void => {
    if (paused) return;
    if (interactingRef.current) {
      pinRequestedRef.current = true;
      return;
    }
    pinRequestedRef.current = false;
    scrollToBottom();
  }, [paused, scrollToBottom]);

  /** Explicit jumps (find navigation) take the viewport; follow resumes via the pill. */
  const detachForJump = useCallback((): void => {
    detach();
  }, [detach]);

  const restoreScrollTop = useCallback(
    (top: number): void => {
      const node = scrollRef.current;
      if (!node) return;
      const target = Number.isFinite(top) ? Math.max(0, top) : 0;
      smoothUntilRef.current = null;
      pinRequestedRef.current = false;
      pinnedRef.current = false;
      baselineInitializedRef.current = true;
      if (typeof node.scrollTo === "function") {
        node.scrollTo({ top: target, behavior: "auto" });
      } else {
        node.scrollTop = target;
      }
      const actualTop = metricsOf(node).scrollTop;
      restoreOwnTopRef.current = actualTop;
      pinnedTopRef.current = actualTop;
      recordPosition(node, false);
      setAtBottom(false);
    },
    [recordPosition],
  );

  const cancelRestore = useCallback(
    (reason: "gesture" | "position" = "gesture"): void => {
      restoreOwnTopRef.current = null;
      const node = scrollRef.current;
      if (!node) return;
      const metrics = metricsOf(node);
      if (reason === "position") {
        const decision = decideScrollFollow({
          pinned: pinnedRef.current,
          pinnedTop: pinnedTopRef.current,
          ...metrics,
        });
        if (decision.kind === "pin") {
          pinnedRef.current = true;
          baselineInitializedRef.current = true;
          pinnedTopRef.current = decision.pinnedTop;
          recordPosition(node, true);
          setAtBottom(true);
          setHasNews(false);
          return;
        }
        if (decision.kind === "stay" && pinnedRef.current) {
          baselineInitializedRef.current = true;
          pinnedTopRef.current = decision.pinnedTop;
          recordPosition(node, true);
          setAtBottom(true);
          setHasNews(false);
          return;
        }
      }
      // A gesture or a competing scroll cancels a pending restore; the
      // reader's current position wins and stays detached.
      pinnedRef.current = false;
      baselineInitializedRef.current = true;
      pinnedTopRef.current = metrics.scrollTop;
      recordPosition(node, false);
      setAtBottom(false);
    },
    [recordPosition],
  );

  const handleScroll = useCallback((): void => {
    const node = scrollRef.current;
    if (!node || restorePending) return;
    const metrics = metricsOf(node);
    const ownRestoreTop = restoreOwnTopRef.current;
    if (ownRestoreTop !== null) {
      if (Math.abs(metrics.scrollTop - ownRestoreTop) <= PIN_EPSILON_PX) {
        restoreOwnTopRef.current = null;
        recordPosition(node, false);
        return;
      }
      // A different position means the reader competed with the restore.
      restoreOwnTopRef.current = null;
    }
    const guard = smoothUntilRef.current;
    if (guard !== null) {
      // Our own smooth jump is animating the viewport: its scroll events are not
      // evidence of anything. The landing scroll ends the guard and pins.
      if (isAtBottom(metrics)) {
        smoothUntilRef.current = null;
        pinnedRef.current = true;
        baselineInitializedRef.current = true;
        pinnedTopRef.current = bottomScrollTop(metrics);
        recordPosition(node, true);
        setAtBottom(true);
        setHasNews(false);
        return;
      }
      if (Date.now() < guard) {
        // Keep the in-flight position as the baseline for the next automatic
        // pin. Otherwise the next delta can mistake our own animation frame for
        // a reader's upward scroll after the guard has expired.
        pinnedTopRef.current = metrics.scrollTop;
        recordPosition(node, true);
        return;
      }
      smoothUntilRef.current = null;
    }

    const previous =
      lastScrollTopRef.current !== null && lastScrollHeightRef.current !== null
        ? {
            scrollTop: lastScrollTopRef.current,
            scrollHeight: lastScrollHeightRef.current,
          }
        : null;
    if (isUpwardScrollIntent(metrics, previous)) {
      detach();
      return;
    }

    // The first scroll can arrive before the first pin. If it is already above
    // the tail, the reader moved before any baseline existed: detach instead of
    // adopting that position as a supposedly pinned one.
    if (pinnedRef.current && !baselineInitializedRef.current) {
      if (!isAtBottom(metrics)) {
        detach();
        return;
      }
      pinnedTopRef.current = bottomScrollTop(metrics);
      baselineInitializedRef.current = true;
    }

    const decision = decideScrollFollow({
      pinned: pinnedRef.current,
      pinnedTop: pinnedTopRef.current,
      ...metrics,
    });
    if (decision.kind === "ignore") {
      recordPosition(node, false);
      return;
    }
    if (decision.kind === "detach") {
      detach();
      return;
    }
    pinnedRef.current = true;
    baselineInitializedRef.current = true;
    pinnedTopRef.current = decision.pinnedTop;
    recordPosition(node, true);
    setAtBottom(true);
    setHasNews(false);
  }, [detach, recordPosition, restorePending]);

  // The hook owns the scroller listeners so callers keep the same markup without
  // threading handlers through the interface. `itemCount` re-attaches them after
  // the empty state swaps in the real scroller.
  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    if (lastScrollNodeRef.current !== node) {
      lastScrollNodeRef.current = node;
      lastScrollTopRef.current = node.scrollTop;
      lastScrollHeightRef.current = node.scrollHeight;
      baselineInitializedRef.current = false;
    }
    node.addEventListener("scroll", handleScroll, { passive: true });

    // Gestures are intent *before* the scroll event they cause.
    const onWheel = (event: WheelEvent): void => {
      if (isScrollUpWheel(event.deltaY)) detach();
    };
    let touchY: number | null = null;
    const onTouchStart = (event: TouchEvent): void => {
      touchY = event.touches.length === 1 ? (event.touches[0]?.clientY ?? null) : null;
    };
    const onTouchMove = (event: TouchEvent): void => {
      const currentY = event.touches[0]?.clientY;
      if (currentY === undefined) return;
      if (touchY === null) {
        touchY = currentY;
        return;
      }
      if (isScrollUpTouch(touchY, currentY)) detach();
    };
    const onTouchEnd = (): void => {
      touchY = null;
    };

    const onPointerDown = (event: PointerEvent): void => {
      if (event.pointerType === "mouse" && event.button !== 0) return;
      const current = scrollRef.current;
      if (current) {
        detachForCurrentPosition(current);
        recordPosition(current, pinnedRef.current);
      }
      interactingRef.current = true;
      pointerIdRef.current = event.pointerId;
    };
    const onPointerMove = (event: PointerEvent): void => {
      if (!interactingRef.current) return;
      if (
        pointerIdRef.current !== null &&
        event.pointerId !== undefined &&
        event.pointerId !== pointerIdRef.current
      ) {
        return;
      }
      const current = scrollRef.current;
      if (!current) return;
      const previous = lastScrollTopRef.current;
      if (previous !== null && current.scrollTop < previous - PIN_EPSILON_PX) detach();
      recordPosition(current, pinnedRef.current);
    };
    const onPointerEnd = (event: PointerEvent): void => {
      if (!interactingRef.current && pointerIdRef.current === null) return;
      if (
        pointerIdRef.current !== null &&
        event.pointerId !== undefined &&
        event.pointerId !== pointerIdRef.current
      ) {
        return;
      }
      interactingRef.current = false;
      pointerIdRef.current = null;
      if (pinnedRef.current || pinRequestedRef.current) requestPin();
    };

    node.addEventListener("wheel", onWheel, { passive: true });
    node.addEventListener("touchstart", onTouchStart, { passive: true });
    node.addEventListener("touchmove", onTouchMove, { passive: true });
    node.addEventListener("touchend", onTouchEnd);
    node.addEventListener("touchcancel", onTouchEnd);
    node.addEventListener("pointerdown", onPointerDown);
    node.addEventListener("pointermove", onPointerMove);
    node.addEventListener("pointerup", onPointerEnd);
    node.addEventListener("pointercancel", onPointerEnd);
    // The window fallback covers a drag that leaves the scroller before release.
    window.addEventListener("pointerup", onPointerEnd);
    window.addEventListener("pointercancel", onPointerEnd);
    return () => {
      node.removeEventListener("scroll", handleScroll);
      node.removeEventListener("wheel", onWheel);
      node.removeEventListener("touchstart", onTouchStart);
      node.removeEventListener("touchmove", onTouchMove);
      node.removeEventListener("touchend", onTouchEnd);
      node.removeEventListener("touchcancel", onTouchEnd);
      node.removeEventListener("pointerdown", onPointerDown);
      node.removeEventListener("pointermove", onPointerMove);
      node.removeEventListener("pointerup", onPointerEnd);
      node.removeEventListener("pointercancel", onPointerEnd);
      window.removeEventListener("pointerup", onPointerEnd);
      window.removeEventListener("pointercancel", onPointerEnd);
      interactingRef.current = false;
      pointerIdRef.current = null;
    };
  }, [itemCount, handleScroll, detach, detachForCurrentPosition, recordPosition, requestPin]);

  // Window-level keys work even though the transcript scroller is not focusable.
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!isDetachKey(event.key) || event.ctrlKey || event.metaKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      detach();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, detach]);

  /** The follow pin, before paint so a new delta never appears a frame above the tail. */
  const lastCount = useRef(itemCount);
  const lastSignature = useRef(contentSignature);
  const lastSize = useRef(contentSize);
  useLayoutEffect(() => {
    const changed =
      itemCount !== lastCount.current ||
      contentSignature !== lastSignature.current ||
      contentSize !== lastSize.current;
    lastCount.current = itemCount;
    lastSignature.current = contentSignature;
    lastSize.current = contentSize;
    if (changed && !pinnedRef.current) {
      setHasNews(true);
      return;
    }
    if (paused || !pinnedRef.current || interactingRef.current) return;
    requestPin();
  }, [itemCount, contentSignature, contentSize, paused, requestPin]);

  // Layout growth (an image decoding, a Mermaid block settling) does not change
  // text length, so observe the content box, coalesced to one pin per frame.
  useEffect(() => {
    const content = contentRef.current;
    if (!content || itemCount === 0 || typeof ResizeObserver === "undefined") return;
    let frame: number | null = null;
    const observer = new ResizeObserver(() => {
      if (paused || !pinnedRef.current || interactingRef.current || frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        if (paused || !pinnedRef.current || interactingRef.current) return;
        requestPin();
      });
    });
    observer.observe(content);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [paused, requestPin, itemCount]);

  return {
    scrollRef,
    contentRef,
    atBottom,
    hasNews,
    isPinned,
    scrollToBottom,
    detachForJump,
    restoreScrollTop,
    cancelRestore,
  };
}
