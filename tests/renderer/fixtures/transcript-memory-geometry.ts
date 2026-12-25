/**
 * jsdom has no layout, so the view-memory code path needs a scroller with real
 * metrics and rows with real rectangles. The plain-list geometry primer lives
 * here so a unit test and a full-shell (grid/solo) integration test can prime
 * any one of several mounted transcripts by element instead of by a global
 * `screen.getByTestId` lookup.
 */
import { act, fireEvent } from "@testing-library/react";

export interface MemoryGeometry {
  readonly element: HTMLElement;
  read(): number;
  write(value: number): void;
  setScrollHeight(value: number): void;
}

function rect(top: number, height: number): DOMRect {
  return {
    top,
    bottom: top + height,
    left: 0,
    right: 100,
    width: 100,
    height,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

/**
 * Prime a plain (non-virtualized) transcript scroller. `rowCount` rows of
 * `rowHeight` px each are laid out inside `viewport` px, and every scroll
 * property is backed by a mutable local so the component's real maths runs.
 */
export function primeTranscriptMemoryGeometry(
  element: HTMLElement,
  rowCount = 3,
  viewport = 100,
  rowHeight = 100,
): MemoryGeometry {
  let scrollTop = 0;
  let scrollHeight = rowCount * rowHeight;
  const maximum = (): number => Math.max(0, scrollHeight - viewport);
  const clamp = (value: number): number => Math.max(0, Math.min(value, maximum()));
  Object.defineProperty(element, "scrollHeight", { configurable: true, get: () => scrollHeight });
  Object.defineProperty(element, "clientHeight", { configurable: true, value: viewport });
  Object.defineProperty(element, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = clamp(value);
    },
  });
  Object.defineProperty(element, "scrollTo", {
    configurable: true,
    value: (options: ScrollToOptions | number): void => {
      scrollTop = clamp(typeof options === "number" ? options : (options.top ?? 0));
      fireEvent.scroll(element);
    },
  });
  const content = element.querySelector<HTMLElement>('[data-testid="transcript-content"]');
  if (content) content.getBoundingClientRect = () => rect(0, scrollHeight);
  const rows = element.querySelectorAll<HTMLElement>("[data-item-id]");
  rows.forEach((row, index) => {
    row.getBoundingClientRect = () => rect(index * rowHeight, rowHeight);
  });
  return {
    element,
    read: () => scrollTop,
    write: (value) => {
      scrollTop = clamp(value);
    },
    setScrollHeight: (value) => {
      scrollHeight = value;
    },
  };
}

/** Advance several animation frames so rAF-coalesced saves and restores settle. */
export async function settleMemoryFrames(frames = 3): Promise<void> {
  for (let index = 0; index < frames; index += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
  }
}
