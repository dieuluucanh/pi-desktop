/** In-memory CodeMirror viewport and selection snapshots, keyed by editor tab. */

import { EditorSelection } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

export const EDITOR_VIEW_MEMORY_LIMIT = 50;
const GENERATION_LIMIT = 200;

export interface EditorViewEntry {
  /** Buffer revision for which the snapshot was captured. */
  docRevision: number;
  /** CodeMirror's document-anchor scroll effect. */
  scrollSnapshot: ReturnType<EditorView["scrollSnapshot"]>;
  selection: EditorSelection;
  scrollTop: number;
  scrollLeft: number;
  line: number;
  column: number;
}

const entries = new Map<string, EditorViewEntry>();
const generations = new Map<string, string>();
let resetGeneration = 0;
let generationCounter = 0;

function touchGeneration(key: string, token: string): void {
  generations.delete(key);
  generations.set(key, token);
  while (generations.size > GENERATION_LIMIT) {
    const oldest = generations.keys().next();
    if (oldest.done) break;
    generations.delete(oldest.value);
  }
}

/**
 * A lifecycle token for one editor tab; reset invalidates all tokens.
 *
 * Tokens are globally unique (a monotonic counter plus the reset epoch), so a
 * tombstone can be pruned without ever allowing an old token to become valid
 * again: a recreated key receives a fresh, larger token.
 */
export function editorViewGeneration(key: string): string {
  const existing = generations.get(key);
  if (existing) {
    touchGeneration(key, existing);
    return existing;
  }
  const token = `${resetGeneration}:${++generationCounter}`;
  touchGeneration(key, token);
  return token;
}

function touch(key: string, entry: EditorViewEntry): void {
  entries.delete(key);
  entries.set(key, entry);
  while (entries.size > EDITOR_VIEW_MEMORY_LIMIT) {
    const oldest = entries.keys().next();
    if (oldest.done) break;
    entries.delete(oldest.value);
  }
}

export function rememberEditorView(
  key: string,
  entry: EditorViewEntry,
  expectedGeneration?: string,
): void {
  if (key.length === 0 || !Number.isInteger(entry.docRevision) || entry.docRevision < 0) return;
  if (expectedGeneration !== undefined && expectedGeneration !== editorViewGeneration(key)) return;
  if (
    !Number.isFinite(entry.scrollTop) ||
    !Number.isFinite(entry.scrollLeft) ||
    !Number.isInteger(entry.line) ||
    !Number.isInteger(entry.column)
  ) {
    return;
  }
  touch(key, entry);
}

export function recallEditorView(key: string): EditorViewEntry | undefined {
  const entry = entries.get(key);
  if (!entry) return undefined;
  touch(key, entry);
  return entry;
}

export function forgetEditorView(key: string): void {
  entries.delete(key);
  touchGeneration(key, `${resetGeneration}:${++generationCounter}`);
}

export function resetEditorViewMemory(): void {
  entries.clear();
  generations.clear();
  resetGeneration += 1;
}

/** Forget editor snapshots whose tabs are no longer present, including orphaned entries. */
export function pruneEditorViewMemory(openTabIds: ReadonlySet<string>): void {
  for (const key of [...entries.keys()]) {
    if (!openTabIds.has(key)) entries.delete(key);
  }
  // Remove tombstones for closed/never-captured keys outright. Tokens are
  // globally unique, so dropping a tombstone cannot revive a stale generation.
  for (const key of [...generations.keys()]) {
    if (!openTabIds.has(key)) generations.delete(key);
  }
}

/** Resolve the saved line/column against a possibly changed document. */
export function fallbackEditorPosition(
  doc: { lines: number; line(line: number): { from: number; length: number } },
  entry: EditorViewEntry,
): number {
  const lineNumber = Math.max(1, Math.min(entry.line, doc.lines));
  const line = doc.line(lineNumber);
  const column = Math.max(1, Math.min(entry.column, line.length + 1));
  return line.from + column - 1;
}

/**
 * Clamp a saved selection to a changed document without collapsing extra
 * cursors or dropping selection metadata. The main head prefers the saved
 * line/column fallback; every other boundary is clamped to the document.
 */
export function fallbackEditorSelection(
  doc: { length: number; lines: number; line(line: number): { from: number; length: number } },
  entry: EditorViewEntry,
): EditorSelection {
  const clamp = (value: number): number => Math.max(0, Math.min(value, doc.length));
  const fallbackHead = fallbackEditorPosition(doc, entry);
  const mainIndex = Math.max(
    0,
    Math.min(entry.selection.mainIndex, entry.selection.ranges.length - 1),
  );
  const ranges = entry.selection.ranges.map((range, index) => {
    const anchor = clamp(range.anchor);
    let head = clamp(range.head);
    if (index === mainIndex) {
      head = fallbackHead;
      if (range.empty) {
        return makeRange(
          fallbackHead,
          fallbackHead,
          range.goalColumn,
          range.bidiLevel,
          range.assoc,
          range.undirectional,
        );
      }
    }
    if (anchor === head && index !== mainIndex) {
      return makeRange(
        head,
        head,
        range.goalColumn,
        range.bidiLevel,
        range.assoc,
        range.undirectional,
      );
    }
    return makeRange(
      anchor,
      head,
      range.goalColumn,
      range.bidiLevel,
      range.assoc,
      range.undirectional,
    );
  });
  if (ranges.length === 0) return EditorSelection.single(fallbackHead);
  return EditorSelection.create(ranges, mainIndex);
}

function makeRange(
  anchor: number,
  head: number,
  goalColumn: number | undefined,
  bidiLevel: number | null,
  assoc: -1 | 0 | 1,
  undirectional: boolean,
): ReturnType<typeof EditorSelection.single>["main"] {
  if (undirectional && anchor !== head) {
    return EditorSelection.undirectionalRange(Math.min(anchor, head), Math.max(anchor, head));
  }
  return EditorSelection.range(anchor, head, goalColumn, bidiLevel ?? undefined, assoc);
}
