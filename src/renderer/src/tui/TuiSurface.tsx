import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import { Copy } from "lucide-react";

import {
  bracketedPaste,
  domKeyToTerminalData,
  domWheelToTerminalData,
  isPasteChord,
} from "../../../shared/terminal-keys";
import type { TuiFrame, TuiSurfaceLayer, TuiSurfaceSnapshot } from "../../../shared/tui-surface";
import { useAppStore } from "../state/app-store";
import { copyText, readClipboardText, selectedTextWithin } from "../ui/clipboard";
import { createPasteIntake, type PasteSource } from "../ui/paste-intake";
import { appPlatform } from "../ui/platform";
import { AnsiBlock } from "./AnsiBlock";
import { frameText } from "./frame-text";
import { overlayPixelRect, type CellSize, type TuiGrid } from "./tui-geometry";

/**
 * The extension TUI surface (plan step 17; grid contract amended 2026-10-26).
 *
 * `ctx.ui.custom()` renders ANSI frames in the host; this displays them in a
 * monospace grid, forwards DOM keys as terminal bytes (so Pi's components see
 * the input they expect), frames a paste and scrolls a frame taller than its
 * viewport.
 *
 * The grid and the cell size belong to the session viewport, not to this
 * component (2026-10-26 plan, step 1): `SessionView` measures the session
 * column and passes `cell` in. Measuring the surface's own frame used to feed
 * `terminal.rows` back into the extension and collapsed row-aware components
 * (the workflow questionnaire) to a single row.
 *
 * `TuiSurface` owns the keyboard when a non-overlay `custom` component is
 * mounted, replacing the composer; `TuiOverlay` floats over the session view;
 * `TuiSlotFrame` renders the read-only header/footer slots. A custom editor is
 * never mounted: the native composer is always the editor.
 */

interface SurfaceInputHandlers {
  onKeyDown: (event: React.KeyboardEvent) => void;
  onPaste: (event: React.ClipboardEvent) => void;
  onWheel: (event: React.WheelEvent) => void;
}

/** Keys become terminal bytes; a plain wheel goes to the extension unless the fallback scroller overflows. */
function useSurfaceInput(
  onInput: (data: string) => void,
  requestPaste: (source: PasteSource) => void,
  deliverPaste: (text: string, source: PasteSource) => void,
  scrollRef: React.RefObject<HTMLDivElement | null>,
  surfaceRef: React.RefObject<HTMLDivElement | null>,
  cell: CellSize,
): SurfaceInputHandlers {
  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.nativeEvent.isComposing) return;
    // An extension frame is not an editable element, so Chromium never runs its
    // own paste command here: the surface recognises the chord and reads the
    // clipboard itself (2026-11-18 questionnaire paste plan).
    if (
      isPasteChord({
        key: event.key,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        platform: appPlatform(),
      })
    ) {
      event.preventDefault();
      requestPaste("app");
      return;
    }
    // A real selection wins over the terminal chord (2026-10-30 copy plan).
    // Ctrl+C with nothing selected must still reach the extension as `^C`,
    // because that is how a Pi component aborts; Esc keeps doing the same.
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c") {
      const selected = selectedTextWithin(surfaceRef.current);
      if (selected) {
        event.preventDefault();
        void copyText(selected);
        return;
      }
    }
    if (event.key === "PageUp" || event.key === "PageDown") {
      const node = scrollRef.current;
      if (node && node.scrollHeight > node.clientHeight + 1) {
        event.preventDefault();
        node.scrollTop += (event.key === "PageUp" ? -1 : 1) * node.clientHeight;
        return;
      }
    }
    const data = domKeyToTerminalData({
      key: event.key,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
      metaKey: event.metaKey,
    });
    if (data === null) return;
    event.preventDefault();
    onInput(data);
  };

  const onPaste = (event: React.ClipboardEvent): void => {
    const text = event.clipboardData?.getData("text");
    if (!text) return;
    event.preventDefault();
    deliverPaste(text, "native");
  };

  const onWheel = (event: React.WheelEvent): void => {
    const node = scrollRef.current;
    if (node && node.scrollHeight > node.clientHeight + 1) {
      node.scrollTop += event.deltaY;
      event.preventDefault();
      return;
    }
    // The frame fits its viewport: the wheel belongs to the extension (Pi's
    // terminal components read raw SGR wheel sequences). The local scroller is
    // only the fallback for a frame taller than the viewport.
    const rect = node?.getBoundingClientRect();
    const col = rect ? Math.floor((event.clientX - rect.left) / cell.width) : 0;
    const row = rect ? Math.floor((event.clientY - rect.top) / cell.height) : 0;
    const data = domWheelToTerminalData({
      deltaY: event.deltaY,
      deltaX: event.deltaX,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      col,
      row,
    });
    if (data === null) return;
    event.preventDefault();
    onInput(data);
  };

  return { onKeyDown, onPaste, onWheel };
}

function Cursor({ frame, cell }: { frame: TuiFrame; cell: CellSize }): ReactElement | null {
  if (!frame.cursor) return null;
  return (
    <span
      aria-hidden="true"
      data-tui-cursor=""
      className="pointer-events-none absolute block animate-pulse bg-accent"
      style={{
        top: frame.cursor.row * cell.height,
        left: frame.cursor.col * cell.width,
        width: cell.width,
        height: cell.height,
      }}
    />
  );
}

/** Hidden probe the session viewport measures to size one monospace cell. */
export function TuiCellProbe(): ReactElement {
  return (
    <span
      data-tui-cell-probe=""
      aria-hidden="true"
      className="pointer-events-none invisible absolute font-mono text-xs leading-tight"
    >
      W
    </span>
  );
}

export interface TuiSlotFrameProps {
  frame: TuiFrame;
  className?: string;
}

/** A read-only header/footer frame (no keyboard, no measurement). */
export function TuiSlotFrame({ frame, className }: TuiSlotFrameProps): ReactElement {
  return (
    <div className={className} data-tui-slot="">
      <AnsiBlock frame={frame} className="font-mono text-xs leading-tight" />
    </div>
  );
}

export interface TuiSurfaceProps {
  tabId: string;
  snapshot: TuiSurfaceSnapshot;
  /**
   * One mounted surface from the stack. Absent renders the snapshot's top
   * surface (the legacy single-slot contract).
   */
  layer?: TuiSurfaceLayer;
  /** The session viewport's monospace cell (measured by `SessionView`). */
  cell: CellSize;
  /** The session viewport's grid; sizes a docked sheet and clamps a float. */
  grid: TuiGrid;
  /**
   * `dock` renders in flow in the composer region (a non-overlay `custom`
   * panel, or a bottom-anchored full-width overlay such as the workflow
   * questionnaire). `float` positions the overlay over the session column with
   * no dim backdrop.
   */
  variant: "dock" | "float";
  /** Bumped when the session view reclaims the keyboard for this surface. */
  focusToken?: number;
  /**
   * True only for the focused pane. A background pane must never take DOM focus
   * or claim terminal keyboard ownership just because its extension repainted
   * (2026-11-22 parity row 28); it badges its tab instead.
   */
  active?: boolean;
}

/**
 * The keyboard-owning surface. The dock replaces the composer region; the float
 * is an absolute child of the session column. Neither is a page-level modal.
 */
export function TuiSurface({
  tabId,
  snapshot,
  layer,
  cell,
  grid,
  variant,
  focusToken = 0,
  active = true,
}: TuiSurfaceProps): ReactElement | null {
  const sendTuiInput = useAppStore((state) => state.sendTuiInput);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [copied, setCopied] = useState(false);
  // One intake per surface: the chord path and a native `paste` event can both
  // fire for a single gesture (a menu accelerator racing the keydown), and the
  // clipboard text must reach the extension once.
  const intakeRef = useRef(createPasteIntake());
  const readingRef = useRef(false);

  const deliverPaste = useCallback(
    (text: string, source: PasteSource) => {
      if (text.length === 0) return;
      if (!intakeRef.current.accept(text, source)) return;
      void sendTuiInput(tabId, bracketedPaste(text));
    },
    [sendTuiInput, tabId],
  );

  const requestPaste = useCallback(
    (source: PasteSource) => {
      // A second request while the read is in flight is the same gesture; two
      // deliberate pastes cannot overlap inside one clipboard read.
      if (readingRef.current) return;
      readingRef.current = true;
      void readClipboardText().then((text) => {
        readingRef.current = false;
        deliverPaste(text, source);
      });
    },
    [deliverPaste],
  );

  const input = useSurfaceInput(
    (data) => {
      // The real Workflow questionnaire is a ctx.ui.custom overlay. Esc closes
      // the component; this renderer-side hook also aborts the whole refinement
      // when an older Workflow override would otherwise keep composing.
      if (data === "\x1b" && useAppStore.getState().composerOperationView(tabId).isAwaitingInput) {
        void useAppStore.getState().cancelComposerOperationForQuestionnaire(tabId);
      }
      void sendTuiInput(tabId, data);
    },
    requestPaste,
    deliverPaste,
    scrollRef,
    containerRef,
    cell,
  );

  const topLayer = snapshot.layers.at(-1);
  const frame = layer?.frame ?? topLayer?.frame ?? snapshot.custom;
  const isOverlay = layer?.overlay ?? topLayer?.overlay ?? snapshot.overlay;
  const bounds = layer?.bounds ?? topLayer?.bounds ?? snapshot.bounds;
  useEffect(() => {
    if (frame && active) containerRef.current?.focus();
  }, [frame, focusToken, active]);

  // Main routes a menu/context-menu Paste to the tab whose extension frame owns
  // the keyboard; another tab's surface must not answer it.
  useEffect(() => {
    const api = window.pi;
    if (!api?.tui) return;
    return api.tui.onPasteRequest((requested) => {
      if (requested !== tabId) return;
      requestPaste("native");
    });
  }, [tabId, requestPaste]);

  // Focus is reported the way a terminal reports it, so main can send menu
  // Paste here instead of running a native command the frame cannot receive.
  useEffect(() => {
    const api = window.pi;
    return () => api?.tui?.setFocus(tabId, false);
  }, [tabId]);

  const reportFocus = (focused: boolean): void => {
    // Only the focused pane may report keyboard ownership: a background pane's
    // frame would otherwise reroute the menu Paste of the pane the user is in.
    if (!active) return;
    window.pi?.tui?.setFocus(tabId, focused);
  };
  const handleBlur = (event: React.FocusEvent<HTMLDivElement>): void => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    reportFocus(false);
  };

  if (!frame) return null;

  const copySurface = (): void => {
    const text = selectedTextWithin(containerRef.current) ?? frameText(frame);
    if (!text) return;
    void copyText(text).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1_500);
    });
  };

  const copyFloating = (
    <button
      type="button"
      data-testid="tui-copy"
      className="absolute bottom-1 right-1 z-30 flex items-center gap-1 rounded-xs border border-line bg-surface/90 px-1.5 py-0.5 text-[10px] text-ink-faint opacity-0 transition-opacity hover:text-ink focus-visible:opacity-100 group-hover:opacity-100"
      aria-label="Copy extension text"
      title="Copy the selected text, or the whole extension surface"
      onMouseDown={(event) => event.preventDefault()}
      onClick={copySurface}
    >
      <Copy className="size-3" aria-hidden />
      {copied ? "Copied" : "Copy"}
    </button>
  );

  const body = (
    <div
      ref={scrollRef}
      className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
      onWheel={input.onWheel}
    >
      <div className="relative inline-block">
        <AnsiBlock frame={frame} className="font-mono text-xs leading-tight" selection />
        <Cursor frame={frame} cell={cell} />
      </div>
    </div>
  );

  if (variant === "float") {
    const column = { width: grid.cols * cell.width, height: grid.rows * cell.height };
    const rect = bounds
      ? overlayPixelRect(bounds, cell, column)
      : { top: 0, left: 0, width: column.width, height: frame.height * cell.height };
    return (
      <div
        ref={containerRef}
        tabIndex={0}
        autoFocus={active}
        data-tui-overlay=""
        data-tui-surface="overlay"
        aria-label="Extension dialog"
        className="group absolute z-20 flex flex-col overflow-hidden border border-line bg-surface outline-none"
        style={rect}
        onKeyDown={input.onKeyDown}
        onPaste={input.onPaste}
        onFocus={() => reportFocus(true)}
        onBlur={handleBlur}
      >
        {body}
        {copyFloating}
      </div>
    );
  }

  // The dock is a real flex child of the session column: it never floats, the
  // transcript shrinks above it, and a component taller than the column scrolls
  // inside it instead of covering the transcript.
  const dockMaxHeight = grid.rows * cell.height;
  return (
    <div
      ref={containerRef}
      tabIndex={0}
      autoFocus={active}
      data-tui-surface="dock"
      aria-label={isOverlay ? "Extension dialog" : "Extension input"}
      className="group relative flex min-h-0 shrink flex-col overflow-hidden border-t border-line bg-surface outline-none"
      style={{ maxHeight: dockMaxHeight }}
      onKeyDown={input.onKeyDown}
      onPaste={input.onPaste}
      onFocus={() => reportFocus(true)}
      onBlur={handleBlur}
    >
      {isOverlay ? null : (
        <div className="flex shrink-0 items-center gap-2 border-b border-line px-2 py-1 text-[11px] text-ink-faint">
          <span className="font-medium text-ink-muted">Extension UI</span>
          <span>keys are forwarded to the extension</span>
          <button
            type="button"
            data-testid="tui-copy"
            className="ml-auto flex shrink-0 items-center gap-1 text-[11px] text-ink-faint hover:text-ink"
            aria-label="Copy extension text"
            title="Copy the selected text, or the whole extension surface"
            onMouseDown={(event) => event.preventDefault()}
            onClick={copySurface}
          >
            <Copy className="size-3" aria-hidden />
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      )}
      {body}
      {isOverlay ? copyFloating : null}
    </div>
  );
}
