/**
 * The editor's document buffers.
 *
 * CodeMirror owns the live state; this registry keeps the last text and the
 * on-disk baseline for save/backup/conflict handling. It lives outside zustand
 * on purpose: a keystroke must not re-render the tab strip or the explorer.
 */

import type { FileEol } from "../../../shared/workspace";

export interface EditorBuffer {
  tabId: string;
  projectPath: string;
  path: string;
  text: string;
  baselineMtimeMs: number | null;
  eol: FileEol;
  bom: boolean;
  readOnly: boolean;
  /** Monotonic document identity used to fence stale viewport snapshots. */
  revision: number;
}

export type EditorBufferInput = Omit<EditorBuffer, "revision"> & { revision?: number };

const buffers = new Map<string, EditorBuffer>();

export function putBuffer(buffer: EditorBufferInput): void {
  const previous = buffers.get(buffer.tabId);
  const revision =
    previous && previous.text === buffer.text ? previous.revision : (previous?.revision ?? 0) + 1;
  buffers.set(buffer.tabId, { ...buffer, revision });
}

export function getBuffer(tabId: string): EditorBuffer | undefined {
  return buffers.get(tabId);
}

export function setBufferText(tabId: string, text: string): void {
  const buffer = buffers.get(tabId);
  if (!buffer || buffer.text === text) return;
  buffer.text = text;
  buffer.revision += 1;
}

export function updateBufferBaseline(tabId: string, mtimeMs: number | null): void {
  const buffer = buffers.get(tabId);
  if (buffer) buffer.baselineMtimeMs = mtimeMs;
}

/** Keeps a live buffer pointed at its file after a rename or move. */
export function updateBufferPath(tabId: string, projectPath: string, path: string): void {
  const buffer = buffers.get(tabId);
  if (!buffer) return;
  if (buffer.projectPath === projectPath && buffer.path === path) return;
  buffer.projectPath = projectPath;
  buffer.path = path;
  // A different path is a different editor identity; snapshots keyed by the
  // old path must not be applied to the new one even if the text matches.
  buffer.revision += 1;
}

/** Force a new document identity without changing the text (e.g. retargeting). */
export function invalidateBufferRevision(tabId: string): void {
  const buffer = buffers.get(tabId);
  if (buffer) buffer.revision += 1;
}

export function removeBuffer(tabId: string): void {
  buffers.delete(tabId);
}

export function clearBuffersExcept(tabIds: ReadonlySet<string>): void {
  for (const tabId of [...buffers.keys()]) {
    if (!tabIds.has(tabId)) buffers.delete(tabId);
  }
}
