import { useEffect, useLayoutEffect, useRef } from "react";
import { EditorView, type ViewUpdate } from "@codemirror/view";

import type { LanguageId } from "../../../shared/languages";
import { useEditorStore } from "./editor-store";
import { getBuffer } from "./buffer-registry";
import { syncDocToView } from "./doc-sync";
import { registerEditorView, unregisterEditorView } from "./editor-registry";
import { languageExtension } from "./language-support";
import { createEditorState, type EditorCompartments } from "./setup";
import { editorTheme } from "./theme";
import {
  editorViewGeneration,
  fallbackEditorSelection,
  recallEditorView,
  rememberEditorView,
  type EditorViewEntry,
} from "./view-memory";

export interface CodeMirrorEditorProps {
  tabId: string;
  doc: string;
  languageId: LanguageId;
  readOnly: boolean;
  fontSize: number;
  wordWrap: boolean;
  tabSize: number;
  /**
   * Focus the editor when it mounts. False for a pane that is not the focused
   * one: with several editor panes mounted (2026-11-03 grid plan) each mount
   * calling `focus()` would steal the caret from the pane the user is typing in.
   */
  autoFocus?: boolean;
}

const FALLBACK_RESTORE_DEADLINE_MS = 1_500;

/**
 * Restore the clamped pixel fallback of a changed document after layout exists.
 * CodeMirror measures asynchronously, so an immediate `scrollTop` write may see
 * a zero-height scroller and be clamped to top. Retry (bounded) until layout
 * holds the target, the geometry is stable, or the reader takes over.
 */
function startFallbackScrollRestore(view: EditorView, saved: EditorViewEntry): () => void {
  const scroller = view.scrollDOM;
  let stopped = false;
  let frame: number | null = null;
  let observer: ResizeObserver | null = null;
  let deadline: ReturnType<typeof setTimeout> | null = null;
  let ownTop: number | null = null;
  let lastMaximum = -1;
  let stableFrames = 0;

  function onScroll(): void {
    if (stopped) return;
    if (ownTop !== null && Math.abs(scroller.scrollTop - ownTop) <= 1) return;
    stop();
  }
  function stop(): void {
    if (stopped) return;
    stopped = true;
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    observer?.disconnect();
    observer = null;
    if (deadline !== null) clearTimeout(deadline);
    deadline = null;
    scroller.removeEventListener("wheel", stop);
    scroller.removeEventListener("pointerdown", stop);
    scroller.removeEventListener("touchstart", stop);
    scroller.removeEventListener("keydown", stop);
    scroller.removeEventListener("scroll", onScroll);
  }
  const apply = (): boolean => {
    if (stopped) return true;
    const maximum = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const maximumLeft = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
    const targetTop = Math.min(Math.max(0, saved.scrollTop), maximum);
    const targetLeft = Math.min(Math.max(0, saved.scrollLeft), maximumLeft);
    if (maximum === lastMaximum) stableFrames += 1;
    else {
      lastMaximum = maximum;
      stableFrames = 0;
    }
    scroller.scrollTop = targetTop;
    scroller.scrollLeft = targetLeft;
    ownTop = scroller.scrollTop;
    const layoutReady = scroller.clientHeight > 0 && scroller.scrollHeight > 0;
    if (saved.scrollTop === 0 && saved.scrollLeft === 0) return true;
    if (!layoutReady) return false;
    const reached = Math.abs(scroller.scrollTop - targetTop) <= 1;
    return reached && (targetTop >= saved.scrollTop - 1 || stableFrames >= 3);
  };
  const schedule = (): void => {
    if (stopped || frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      if (apply()) stop();
      else schedule();
    });
  };

  scroller.addEventListener("wheel", stop, { passive: true });
  scroller.addEventListener("pointerdown", stop);
  scroller.addEventListener("touchstart", stop, { passive: true });
  scroller.addEventListener("keydown", stop);
  scroller.addEventListener("scroll", onScroll, { passive: true });
  if (typeof ResizeObserver === "function") {
    observer = new ResizeObserver(() => {
      if (apply()) stop();
      else schedule();
    });
    observer.observe(view.contentDOM);
  }
  deadline = setTimeout(stop, FALLBACK_RESTORE_DEADLINE_MS);
  if (apply()) stop();
  else schedule();
  return stop;
}

/**
 * Mounts one CodeMirror view per editor tab.
 *
 * The view is created once per tab (identity is the tab id), so switching tabs
 * does not lose undo history. Preferences are reconfigured through the
 * compartments created by `createEditorState`; the language extension is loaded
 * lazily after the view exists.
 */
export function CodeMirrorEditor(props: CodeMirrorEditorProps): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const compartmentsRef = useRef<EditorCompartments | null>(null);
  /** Set while a host-driven document replacement dispatches its transaction. */
  const suppressDocChangeRef = useRef(false);

  // Snapshots are measured synchronously on scroll/update while the view is
  // attached and then written with rAF coalescing. Unmount cleanup flushes the
  // last measured snapshot even if React has already detached the DOM (reading
  // a detached scroller would yield scrollTop 0 and overwrite the real range).
  useLayoutEffect(() => {
    if (!hostRef.current) return;
    const generation = editorViewGeneration(props.tabId);
    let captureFrame: number | null = null;
    let latestEntry: EditorViewEntry | null = null;
    const captureEntry = (): EditorViewEntry | null => {
      const view = viewRef.current;
      const buffer = getBuffer(props.tabId);
      if (!view || !buffer) return null;
      // Never let a detached view overwrite a live snapshot with zeros.
      if (!view.contentDOM.isConnected) return null;
      // The revision describes the view's visible document. If an external
      // buffer replacement has not reached the view yet, saving under that
      // revision would mislabel an old snapshot as the new document.
      if (view.state.doc.length !== buffer.text.length) return null;
      if (view.state.doc.toString() !== buffer.text) return null;
      const selection = view.state.selection;
      const head = selection.main.head;
      const line = view.state.doc.lineAt(head);
      return {
        docRevision: buffer.revision,
        scrollSnapshot: view.scrollSnapshot(),
        selection,
        scrollTop: view.scrollDOM.scrollTop,
        scrollLeft: view.scrollDOM.scrollLeft,
        line: line.number,
        column: head - line.from + 1,
      };
    };
    const rememberLatest = (): void => {
      if (!latestEntry) return;
      const buffer = getBuffer(props.tabId);
      if (!buffer || buffer.revision !== latestEntry.docRevision) return;
      rememberEditorView(props.tabId, latestEntry, generation);
    };
    const scheduleCapture = (): void => {
      const entry = captureEntry();
      if (entry) latestEntry = entry;
      if (captureFrame !== null) return;
      captureFrame = requestAnimationFrame(() => {
        captureFrame = null;
        rememberLatest();
      });
    };
    const onUpdate = (update: ViewUpdate): void => {
      const store = useEditorStore.getState();
      // A document replaced by a reload/format result is already in the buffer;
      // treating its transaction as a user edit would mark the tab dirty and
      // schedule a backup (2026-11-03 plan step 8).
      if (update.docChanged && !suppressDocChangeRef.current) {
        store.setText(props.tabId, update.state.doc.toString());
      }
      if (update.selectionSet || update.docChanged) {
        const head = update.state.selection.main.head;
        const line = update.state.doc.lineAt(head);
        store.setPosition(props.tabId, {
          line: line.number,
          column: head - line.from + 1,
          selectionLength: update.state.selection.ranges.reduce(
            (total, range) => total + (range.to - range.from),
            0,
          ),
        });
      }
      scheduleCapture();
    };
    const saved = recallEditorView(props.tabId);
    const buffer = getBuffer(props.tabId);
    const restoreSnapshot = saved && buffer?.revision === saved.docRevision ? saved : undefined;
    const created = createEditorState({
      doc: props.doc,
      readOnly: props.readOnly,
      fontSize: props.fontSize,
      wordWrap: props.wordWrap,
      tabSize: props.tabSize,
      selection: restoreSnapshot?.selection,
      onUpdate,
      onSave: () => void useEditorStore.getState().save(props.tabId),
      onFormat: () => void useEditorStore.getState().format(props.tabId),
    });
    compartmentsRef.current = created.compartments;
    const view = new EditorView({
      state: created.state,
      parent: hostRef.current,
      ...(restoreSnapshot ? { scrollTo: restoreSnapshot.scrollSnapshot } : {}),
    });
    viewRef.current = view;
    let fallbackCleanup: (() => void) | null = null;
    if (saved && buffer && !restoreSnapshot) {
      // The document changed while this tab was away. Restore a safe clamped
      // selection and pixel offset instead of applying a stale scroll effect.
      view.dispatch({ selection: fallbackEditorSelection(view.state.doc, saved) });
      fallbackCleanup = startFallbackScrollRestore(view, saved);
    }
    const onScroll = (): void => scheduleCapture();
    view.scrollDOM.addEventListener("scroll", onScroll, { passive: true });
    registerEditorView(props.tabId, view);
    // Only the focused pane claims the caret (see `autoFocus`). CodeMirror's
    // focus helper prevents scrolling, so it cannot undo a restored snapshot.
    if (props.autoFocus !== false) view.focus();
    return () => {
      if (captureFrame !== null) cancelAnimationFrame(captureFrame);
      fallbackCleanup?.();
      fallbackCleanup = null;
      view.scrollDOM.removeEventListener("scroll", onScroll);
      // Flush synchronously: a tab switch may unmount before the next rAF, and
      // the host node may already be detached by the time cleanup runs.
      const fresh = captureEntry();
      if (fresh) latestEntry = fresh;
      rememberLatest();
      unregisterEditorView(props.tabId, view);
      view.destroy();
      viewRef.current = null;
      compartmentsRef.current = null;
    };
    // A new state is created for a new tab only; doc/pref changes are handled
    // below through the compartments.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.tabId]);

  // Replace the document in place when the buffer changes outside the editor
  // (a reload, an external edit, a recovered backup). Remounting the view is
  // what used to flash the screen and lose undo history.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    suppressDocChangeRef.current = true;
    try {
      syncDocToView(view, props.doc);
    } finally {
      suppressDocChangeRef.current = false;
    }
  }, [props.doc]);

  useEffect(() => {
    const view = viewRef.current;
    const compartments = compartmentsRef.current;
    if (!view || !compartments) return;
    void languageExtension(props.languageId).then((extension) => {
      if (viewRef.current === view) {
        view.dispatch({ effects: compartments.language.reconfigure(extension) });
      }
    });
  }, [props.languageId]);

  useEffect(() => {
    const view = viewRef.current;
    const compartments = compartmentsRef.current;
    if (!view || !compartments) return;
    view.dispatch({ effects: compartments.font.reconfigure(editorTheme(props.fontSize)) });
  }, [props.fontSize]);

  useEffect(() => {
    const view = viewRef.current;
    const compartments = compartmentsRef.current;
    if (!view || !compartments) return;
    view.dispatch({
      effects: compartments.wrap.reconfigure(props.wordWrap ? EditorView.lineWrapping : []),
    });
  }, [props.wordWrap]);

  useEffect(() => {
    const view = viewRef.current;
    const compartments = compartmentsRef.current;
    if (!view || !compartments) return;
    view.dispatch({
      effects: compartments.tabSize.reconfigure(view.state.tabSize === props.tabSize ? [] : []),
    });
  }, [props.tabSize]);

  return (
    <div
      ref={hostRef}
      className="h-full min-h-0 overflow-hidden [&_.cm-editor]:h-full"
      data-testid="editor-surface"
    />
  );
}
