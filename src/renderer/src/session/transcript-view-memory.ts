/**
 * In-memory transcript viewport memory and anchor arithmetic.
 *
 * This module deliberately has no React, Electron, filesystem, or app-store
 * dependency. A tab's DOM can be destroyed and recreated without losing the
 * logical place the reader was viewing. The LRU is bounded because it lives for
 * the whole renderer session, unlike an individual mounted transcript.
 */

export const TRANSCRIPT_VIEW_MEMORY_LIMIT = 50;

export interface TranscriptViewNeighbor {
  itemId: string;
  /** Index in the item order when the entry was captured. */
  index: number;
}

export interface TranscriptViewEntry {
  /** The first visible transcript item, when one could be measured. */
  anchorItemId: string | null;
  /** The item's index when the entry was captured. */
  anchorIndex: number;
  /** Pixels from the anchor row's top to the viewport's top (>= 0). */
  anchorOffsetPx: number;
  /** Raw offset fallback, used when no anchor or neighbor survives. */
  savedScrollTop: number;
  /** True means follow the tail; false means remain reading history. */
  pinned: boolean;
  /** Nearby ids and original indices provide deterministic pruning fallbacks. */
  neighbors: readonly TranscriptViewNeighbor[];
}

export interface TranscriptRowGeometry {
  itemId: string;
  index: number;
  /** Row start in content coordinates. */
  start: number;
  /** Row height in content coordinates. */
  size: number;
}

export interface TranscriptCaptureInput {
  items: readonly { id: string }[];
  /** Plain rows or the virtualizer's currently rendered rows. */
  rows: readonly TranscriptRowGeometry[];
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  pinned: boolean;
}

export interface ResolvedTranscriptAnchor {
  itemId: string;
  index: number;
  /** Zero for a neighboring fallback; the saved intra-row offset for an exact match. */
  offsetPx: number;
  source: "anchor" | "neighbor";
}

const entries = new Map<string, TranscriptViewEntry>();
const generations = new Map<string, string>();
const GENERATION_LIMIT = 100;
let generationCounter = 0;
let resetGeneration = 0;

function touchGeneration(key: string, token: string): void {
  generations.delete(key);
  generations.set(key, token);
  while (generations.size > GENERATION_LIMIT) {
    const oldest = generations.keys().next();
    if (oldest.done) break;
    generations.delete(oldest.value);
  }
}

/** A lifecycle token for one tab; reset invalidates every outstanding token. */
export function transcriptViewGeneration(key: string): string {
  const existing = generations.get(key);
  if (existing) {
    touchGeneration(key, existing);
    return existing;
  }
  const token = `${resetGeneration}:${++generationCounter}`;
  touchGeneration(key, token);
  return token;
}

function cloneEntry(entry: TranscriptViewEntry): TranscriptViewEntry {
  return {
    ...entry,
    neighbors: entry.neighbors.map((neighbor) => ({ ...neighbor })),
  };
}

function nonNegativeFinite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? Math.max(0, value) : fallback;
}

function normalizeEntry(entry: TranscriptViewEntry): TranscriptViewEntry | null {
  if (!Number.isFinite(entry.savedScrollTop) || !Number.isFinite(entry.anchorOffsetPx)) {
    return null;
  }
  const anchorItemId =
    entry.anchorItemId === null ||
    (typeof entry.anchorItemId === "string" && entry.anchorItemId.length > 0)
      ? entry.anchorItemId
      : null;
  const neighbors = Array.isArray(entry.neighbors)
    ? entry.neighbors.filter(
        (neighbor): neighbor is TranscriptViewNeighbor =>
          typeof neighbor?.itemId === "string" &&
          neighbor.itemId.length > 0 &&
          Number.isInteger(neighbor.index) &&
          neighbor.index >= 0,
      )
    : [];
  return {
    anchorItemId,
    anchorIndex: Number.isInteger(entry.anchorIndex) ? Math.max(0, entry.anchorIndex) : 0,
    anchorOffsetPx: nonNegativeFinite(entry.anchorOffsetPx),
    savedScrollTop: nonNegativeFinite(entry.savedScrollTop),
    pinned: entry.pinned === true,
    neighbors: neighbors.map((neighbor) => ({ ...neighbor })),
  };
}

function touch(key: string, entry: TranscriptViewEntry): void {
  entries.delete(key);
  entries.set(key, entry);
  while (entries.size > TRANSCRIPT_VIEW_MEMORY_LIMIT) {
    const oldest = entries.keys().next();
    if (oldest.done) break;
    entries.delete(oldest.value);
  }
}

export function rememberTranscriptView(
  key: string,
  entry: TranscriptViewEntry,
  expectedGeneration?: string,
): void {
  if (key.length === 0) return;
  if (expectedGeneration !== undefined && expectedGeneration !== transcriptViewGeneration(key)) {
    return;
  }
  const normalized = normalizeEntry(entry);
  if (!normalized) return;
  touch(key, cloneEntry(normalized));
}

export function recallTranscriptView(key: string): TranscriptViewEntry | undefined {
  const entry = entries.get(key);
  if (!entry) return undefined;
  // Reading is use: keep an actively restored tab ahead of idle entries.
  touch(key, entry);
  return cloneEntry(entry);
}

export function forgetTranscriptView(key: string): void {
  entries.delete(key);
  touchGeneration(key, `${resetGeneration}:${++generationCounter}`);
}

export function resetTranscriptViewMemory(): void {
  entries.clear();
  generations.clear();
  resetGeneration += 1;
}

function validRow(row: TranscriptRowGeometry): boolean {
  return (
    typeof row.itemId === "string" &&
    row.itemId.length > 0 &&
    Number.isInteger(row.index) &&
    row.index >= 0 &&
    Number.isFinite(row.start) &&
    row.start >= 0 &&
    Number.isFinite(row.size) &&
    row.size > 0
  );
}

/**
 * Capture the first row intersecting the viewport. `offsetPx` is positive when
 * the viewport starts part-way down that row. If geometry is not ready, return
 * null rather than saving a misleading zero offset.
 */
export function captureTranscriptView(input: TranscriptCaptureInput): TranscriptViewEntry | null {
  const { items, rows, scrollTop, scrollHeight, clientHeight, pinned } = input;
  if (
    items.length === 0 ||
    !Number.isFinite(scrollTop) ||
    !Number.isFinite(scrollHeight) ||
    !Number.isFinite(clientHeight) ||
    scrollTop < 0 ||
    scrollHeight <= 0 ||
    clientHeight <= 0 ||
    scrollTop > Math.max(0, scrollHeight - clientHeight) + 1
  ) {
    return null;
  }
  const validRows = rows.filter(validRow);
  if (validRows.length === 0) return null;

  const viewportBottom = scrollTop + clientHeight;
  const intersecting = validRows
    .filter((row) => row.start + row.size > scrollTop && row.start < viewportBottom)
    .sort((left, right) => left.start - right.start || left.index - right.index);
  // Never invent an anchor from a hidden, empty, or out-of-range viewport.
  const selected = intersecting[0];
  if (!selected) return null;

  const itemIndex = items.findIndex((item) => item.id === selected.itemId);
  if (itemIndex < 0) return null;
  const neighbors: TranscriptViewNeighbor[] = [];
  for (const distance of [-2, -1, 1, 2]) {
    const index = itemIndex + distance;
    const item = items[index];
    if (item && item.id !== selected.itemId) {
      neighbors.push({ itemId: item.id, index });
    }
  }

  return {
    anchorItemId: selected.itemId,
    anchorIndex: itemIndex,
    anchorOffsetPx: Math.min(selected.size, nonNegativeFinite(scrollTop - selected.start)),
    savedScrollTop: nonNegativeFinite(scrollTop),
    pinned,
    neighbors,
  };
}

/**
 * Resolve an entry against the current item order. An exact id is authoritative;
 * otherwise choose the nearest surviving neighbor by distance from the saved
 * index, preferring the earlier item on a tie. A null result means the caller
 * should use its clamped pixel fallback (or wait for hydration).
 */
export function resolveTranscriptAnchor(
  entry: TranscriptViewEntry,
  items: readonly { id: string }[],
): ResolvedTranscriptAnchor | null {
  if (entry.anchorItemId !== null) {
    const index = items.findIndex((item) => item.id === entry.anchorItemId);
    if (index >= 0) {
      return {
        itemId: entry.anchorItemId,
        index,
        offsetPx: nonNegativeFinite(entry.anchorOffsetPx),
        source: "anchor",
      };
    }
  }

  let best: { item: { id: string }; index: number; distance: number } | null = null;
  for (const neighbor of entry.neighbors) {
    const index = items.findIndex((item) => item.id === neighbor.itemId);
    if (index < 0) continue;
    // Use the saved order, not the shifted index after rows were pruned.
    const distance = Math.abs(neighbor.index - entry.anchorIndex);
    if (!best || distance < best.distance || (distance === best.distance && index < best.index)) {
      best = { item: items[index]!, index, distance };
    }
  }
  if (!best) return null;
  return { itemId: best.item.id, index: best.index, offsetPx: 0, source: "neighbor" };
}

/** Clamp the raw offset fallback to the current scrollable range. */
export function fallbackTranscriptScrollTop(
  entry: TranscriptViewEntry,
  scrollHeight: number,
  clientHeight: number,
): number {
  const maximum =
    Number.isFinite(scrollHeight) && Number.isFinite(clientHeight)
      ? Math.max(0, scrollHeight - Math.max(0, clientHeight))
      : 0;
  return Math.min(nonNegativeFinite(entry.savedScrollTop), maximum);
}
