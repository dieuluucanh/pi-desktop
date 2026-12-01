import { clampZoomFactor } from "../shared/zoom";
import type { WebTabBounds } from "../shared/web-tabs";

/**
 * Geometry bridge for native web tabs (plan step 3).
 *
 * The renderer measures its host with `getBoundingClientRect()`, i.e. in CSS
 * pixels of the *zoomed* app renderer. Electron's `WebContentsView.setBounds`
 * takes device-independent pixels in the window's content area. The conversion
 * is `dip = cssPx × appZoomFactor`; the web tab's own page zoom is a different
 * factor and must never be used here.
 *
 * Fixed chrome (sidebar, rail panel, rail strip) is itself CSS-sized, so the
 * host's DIP rectangle changes when the app zoom changes. There is deliberately
 * no cache: the correction is a fresh renderer report after a zoom change, not
 * a stale rectangle multiplied by a newer factor.
 */

/** The slice of an `IpcMainInvokeEvent` this conversion needs. */
export interface WebBoundsSender {
  getZoomFactor?(): number;
}

/** Reads the app renderer's applied zoom from an IPC sender, defaulting to 1. */
export function senderZoom(event: unknown): number {
  const sender = (event as { sender?: WebBoundsSender } | null)?.sender;
  const factor = sender?.getZoomFactor?.();
  return typeof factor === "number" && Number.isFinite(factor) && factor > 0 ? factor : 1;
}

/** Converts a renderer CSS-pixel rectangle into window-content DIPs. */
export function cssPxBoundsToDip(bounds: WebTabBounds, zoomFactor: unknown): WebTabBounds {
  const factor = clampZoomFactor(zoomFactor);
  const round = (value: number): number => Math.round(value * factor);
  return {
    x: round(bounds.x),
    y: round(bounds.y),
    width: Math.max(0, round(bounds.width)),
    height: Math.max(0, round(bounds.height)),
    visible: bounds.visible,
  };
}

/**
 * Last-resort clip to the window content area. `visible` is carried through so
 * this safety net cannot undo the renderer's overlay-hide contract.
 */
export function clampBoundsToViewport<
  T extends { x: number; y: number; width: number; height: number },
>(bounds: T, viewport: { width: number; height: number }): T {
  if (!Number.isFinite(viewport.width) || !Number.isFinite(viewport.height)) return bounds;
  const maxWidth = Math.max(0, Math.round(viewport.width));
  const maxHeight = Math.max(0, Math.round(viewport.height));
  const x = Math.min(Math.max(0, Math.round(bounds.x)), maxWidth);
  const y = Math.min(Math.max(0, Math.round(bounds.y)), maxHeight);
  return {
    ...bounds,
    x,
    y,
    width: Math.max(0, Math.min(Math.round(bounds.width), maxWidth - x)),
    height: Math.max(0, Math.min(Math.round(bounds.height), maxHeight - y)),
  };
}
