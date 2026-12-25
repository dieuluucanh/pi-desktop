import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Transcript } from "../../src/renderer/src/session/Transcript";
import {
  createTranscriptState,
  reduceSessionEvents,
  type TranscriptItem,
} from "../../src/renderer/src/session/session-events";
import { fixtures } from "./fixtures/session-events";
import { installBridge } from "./fixtures";
import { withVirtualizedGeometry } from "./fixtures/virtualizer-geometry";
import { TRANSCRIPT_VIRTUALIZE_THRESHOLD } from "../../src/shared/performance";
import {
  recallTranscriptView,
  rememberTranscriptView,
  resetTranscriptViewMemory,
  type TranscriptViewEntry,
} from "../../src/renderer/src/session/transcript-view-memory";

/**
 * Auto-follow and jump-to-latest (2026-10-26 session-parity plan step 10,
 * rewritten for pinned-state follow in the 2026-11-25 transcript follow plan
 * step 2).
 *
 * The old viewport only scrolled when the item count changed, so streaming
 * deltas — which grow a block without adding an item — scrolled out of view.
 * The follow decision is now a state: content growth never detaches, only a
 * real gesture (wheel up, touch drag, PageUp/Home/ArrowUp) or a scrollbar drag
 * above the recorded baseline does.
 *
 * jsdom has no layout and no `ResizeObserver`; these tests prime the scroller's
 * metrics by hand and drive the deterministic size-signature fallback.
 */

const VIEWPORT_PX = 400;
/** The tail of the initial 2 000 px transcript (2 000 − 400). */
const TAIL_PX = 1_600;

beforeEach(() => {
  installBridge();
  resetTranscriptViewMemory();
});

afterEach(() => {
  window.getSelection()?.removeAllRanges();
});

/** One assistant message whose text is progressively longer. */
function streamingItems(text: string): TranscriptItem[] {
  return reduceSessionEvents(createTranscriptState(), [
    fixtures.messageStart({ role: "assistant" }, "assistant-1"),
    fixtures.messageUpdate({ type: "text_start", contentIndex: 0 }),
    fixtures.messageUpdate({ type: "text_delta", contentIndex: 0, delta: text }),
  ]).items;
}

interface ScrollGeometry {
  read: () => number;
  write: (value: number) => void;
  setScrollHeight: (value: number) => void;
}

/**
 * jsdom reports zero scroll metrics. Give the scroll container a fixed geometry
 * so the component's real maths can run, and let a test grow the content the way
 * a coalesced `message_update` does.
 */
function primeScrollGeometry(): ScrollGeometry {
  const element = screen.getByTestId("transcript");
  let scrollTop = 0;
  let scrollHeight = 2_000;
  Object.defineProperty(element, "scrollHeight", {
    configurable: true,
    get: () => scrollHeight,
  });
  Object.defineProperty(element, "clientHeight", { value: VIEWPORT_PX, configurable: true });
  Object.defineProperty(element, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value;
    },
  });
  return {
    read: () => scrollTop,
    write: (value) => {
      scrollTop = value;
    },
    setScrollHeight: (value) => {
      scrollHeight = value;
    },
  };
}

function scroller(): HTMLElement {
  return screen.getByTestId("transcript");
}

/**
 * Geometry for the virtualized branch. Unlike `primeScrollGeometry`, the
 * `scrollTop` setter clamps the way a browser does, because the pin writes the
 * whole `scrollHeight` and lands on `scrollHeight - clientHeight`.
 */
function primeVirtualizedGeometry(): ScrollGeometry {
  const element = scroller();
  let scrollTop = 0;
  let scrollHeight = 2_000;
  const bottom = (): number => Math.max(0, scrollHeight - VIEWPORT_PX);
  Object.defineProperty(element, "scrollHeight", {
    configurable: true,
    get: () => scrollHeight,
  });
  Object.defineProperty(element, "clientHeight", { value: VIEWPORT_PX, configurable: true });
  Object.defineProperty(element, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = Math.max(0, Math.min(value, bottom()));
    },
  });
  return {
    read: () => scrollTop,
    write: (value) => {
      scrollTop = Math.max(0, Math.min(value, bottom()));
    },
    setScrollHeight: (value) => {
      scrollHeight = value;
    },
  };
}

/** Items that only render a notice, so a test can pad past the threshold. */
function noticeItems(count: number): TranscriptItem[] {
  return Array.from({ length: count }, (_, index) => ({
    kind: "notice",
    id: `virtual-notice-${index}`,
    notice: {
      id: `virtual-n-${index}`,
      severity: "info",
      event: "notice",
      text: `notice ${index}`,
    },
  }));
}

/**
 * Put the viewport on the tail the way the mount pin does. The geometry is
 * primed after the first render, so the first scroll is what records the
 * baseline the detach tests measure against.
 */
function settleOnTail(scroll: ScrollGeometry): void {
  scroll.write(TAIL_PX);
  fireEvent.scroll(scroller());
}

/** A real upward gesture: wheel up, then the scroll event the browser fires. */
function scrollUp(scroll: ScrollGeometry, to = TAIL_PX - 700): void {
  fireEvent.wheel(scroller(), { deltaY: -120 });
  scroll.write(to);
  fireEvent.scroll(scroller());
}

describe("auto-follow", () => {
  it("follows streamed text growth without a new item", () => {
    const { rerender } = render(<Transcript items={streamingItems("first")} />);
    const scroll = primeScrollGeometry();

    rerender(<Transcript items={streamingItems("first and a much longer continuation")} />);
    expect(scroll.read()).toBe(2_000);
  });

  it("keeps following when one commit adds more than the old threshold", () => {
    const { rerender } = render(<Transcript items={streamingItems("first")} />);
    const scroll = primeScrollGeometry();
    settleOnTail(scroll);

    // A single coalesced delta adds 400 px: the browser fires `scroll` after the
    // content grew, with `scrollTop` still on the old tail. The 80 px distance
    // rule detached here; pinned-state follow must not.
    scroll.setScrollHeight(2_400);
    fireEvent.scroll(scroller());

    expect(scroll.read()).toBe(TAIL_PX);
    expect(screen.queryByTestId("jump-to-latest")).toBeNull();

    rerender(<Transcript items={streamingItems("first and a much longer continuation")} />);
    expect(scroll.read()).toBe(2_400);
    expect(screen.queryByTestId("jump-to-latest")).toBeNull();
  });

  it("keeps following through a burst of growth across several scroll events", () => {
    const { rerender } = render(<Transcript items={streamingItems("first")} />);
    const scroll = primeScrollGeometry();
    settleOnTail(scroll);

    for (const height of [2_100, 2_200, 2_300, 2_400]) {
      scroll.setScrollHeight(height);
      fireEvent.scroll(scroller());
      expect(screen.queryByTestId("jump-to-latest")).toBeNull();
    }
    expect(scroll.read()).toBe(TAIL_PX);

    rerender(<Transcript items={streamingItems("first and a much longer continuation")} />);
    expect(scroll.read()).toBe(2_400);
    expect(screen.queryByTestId("jump-to-latest")).toBeNull();
  });

  it("detaches on a scrollbar drag upward, without any gesture event", () => {
    render(<Transcript items={streamingItems("first")} />);
    const scroll = primeScrollGeometry();
    settleOnTail(scroll);

    // No wheel: a scrollbar drag only ever produces scroll events.
    scroll.write(900);
    fireEvent.scroll(scroller());

    expect(screen.getByTestId("jump-to-latest")).toHaveTextContent("Jump to latest");
  });

  it("re-attaches and clears the pill when the reader scrolls back to the bottom", () => {
    const { rerender } = render(<Transcript items={streamingItems("first")} />);
    const scroll = primeScrollGeometry();
    settleOnTail(scroll);
    scrollUp(scroll);
    rerender(<Transcript items={streamingItems("first + more text")} />);
    expect(screen.getByTestId("jump-to-latest")).toHaveTextContent("New messages");

    scroll.write(TAIL_PX);
    fireEvent.scroll(scroller());

    expect(screen.queryByTestId("jump-to-latest")).toBeNull();
    rerender(<Transcript items={streamingItems("first + more text, continued")} />);
    expect(scroll.read()).toBe(2_000);
  });

  it("stops following when the user scrolls up and offers the pill", () => {
    const { rerender } = render(<Transcript items={streamingItems("first")} />);
    const scroll = primeScrollGeometry();
    scrollUp(scroll, 0);

    rerender(<Transcript items={streamingItems("first + more text")} />);
    expect(scroll.read()).toBe(0);
    expect(screen.getByTestId("jump-to-latest")).toHaveTextContent("New messages");
  });

  it("does not mistake a smooth pill jump for a user scroll", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Transcript items={streamingItems("first")} />);
    const scroll = primeScrollGeometry();
    settleOnTail(scroll);
    scrollUp(scroll);
    rerender(<Transcript items={streamingItems("first + more text")} />);
    expect(screen.getByTestId("jump-to-latest")).toHaveTextContent("New messages");

    await user.click(screen.getByTestId("jump-to-latest"));
    expect(scroll.read()).toBe(2_000);

    // The animation's own frames are ours, not the reader's: a mid-flight scroll
    // event that lands short must neither detach nor re-pin.
    scroll.setScrollHeight(2_400);
    scroll.write(1_200);
    fireEvent.scroll(scroller());
    expect(screen.queryByTestId("jump-to-latest")).toBeNull();
    expect(scroll.read()).toBe(1_200);

    // The next pin answers the growth instantly.
    rerender(<Transcript items={streamingItems("first + much more text")} />);
    expect(scroll.read()).toBe(2_400);
    expect(screen.queryByTestId("jump-to-latest")).toBeNull();
  });

  it("re-pins and clears the pill when it is clicked", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Transcript items={streamingItems("first")} />);
    const scroll = primeScrollGeometry();
    scrollUp(scroll);
    rerender(<Transcript items={streamingItems("first + more text")} />);

    await user.click(screen.getByTestId("jump-to-latest"));
    expect(scroll.read()).toBe(2_000);
    expect(screen.queryByTestId("jump-to-latest")).toBeNull();
  });

  it("pins instantly, not smoothly, when a delta grows the content", () => {
    const { rerender } = render(<Transcript items={streamingItems("first")} />);
    const scroll = primeScrollGeometry();

    // `scrollToBottom("auto")` is the follow path: the fallback writes
    // `scrollTop = scrollHeight` synchronously, so there is no animated middle
    // to observe (and no guard to miss).
    rerender(<Transcript items={streamingItems("first + more text")} />);
    expect(scroll.read()).toBe(2_000);
  });

  it("pins instantly, not smoothly, when a delta grows the content", () => {
    const { rerender } = render(<Transcript items={streamingItems("first")} />);
    const scroll = primeScrollGeometry();

    // `scrollToBottom("auto")` is the follow path: the fallback writes
    // `scrollTop = scrollHeight` synchronously, so there is no animated middle
    // to observe (and no guard to miss).
    rerender(<Transcript items={streamingItems("first + more text")} />);
    expect(scroll.read()).toBe(2_000);
  });

  it("does not chase the content while an overlay pauses follow", () => {
    const { rerender } = render(<Transcript items={streamingItems("first")} followPaused />);
    const scroll = primeScrollGeometry();

    rerender(<Transcript items={streamingItems("first + more text")} followPaused />);
    expect(scroll.read()).toBe(0);

    // Resuming re-pins only because the reader never left the tail.
    rerender(<Transcript items={streamingItems("first + more text")} />);
    expect(scroll.read()).toBe(2_000);
  });

  it("does not chase the content while the user has a selection", () => {
    const { rerender } = render(<Transcript items={streamingItems("first")} />);
    const scroll = primeScrollGeometry();
    const transcript = scroller();
    const row = transcript.querySelector("[data-row-index='0']") ?? transcript;
    const range = document.createRange();
    range.selectNodeContents(row);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    rerender(<Transcript items={streamingItems("first + more text")} />);

    // The selection is the user's; auto-follow offers the pill instead of
    // scrolling the viewport (and the selection) away.
    expect(scroll.read()).toBe(0);
    expect(screen.getByTestId("jump-to-latest")).toHaveTextContent("New messages");
  });

  it("jumps to the bottom on Ctrl+End, but not from inside a textarea", () => {
    render(
      <div>
        <Transcript items={streamingItems("first")} />
        <textarea aria-label="editor" />
      </div>,
    );
    const scroll = primeScrollGeometry();

    const editor = screen.getByLabelText("editor");
    editor.focus();
    fireEvent.keyDown(editor, { key: "End", ctrlKey: true });
    expect(scroll.read()).toBe(0);

    fireEvent.keyDown(document.body, { key: "End", ctrlKey: true });
    expect(scroll.read()).toBe(2_000);
  });

  it("does not raise the pill just by mounting a session", () => {
    render(<Transcript items={streamingItems("first")} />);
    primeScrollGeometry();

    expect(screen.queryByTestId("jump-to-latest")).toBeNull();
  });
});

/**
 * The virtualized path (2026-11-25 plan step 3).
 *
 * Past `TRANSCRIPT_VIRTUALIZE_THRESHOLD` the rows are absolute and estimated at
 * 96 px, so the scroller's `scrollHeight` comes from the virtualizer's total
 * size. That total size is a content signal of its own: a measured row settling
 * changes it without changing any text, and the viewport must still land on the
 * true tail instead of detaching into the pill.
 */
describe("virtualized follow", () => {
  /** The item count the user reported: 60 rows, still one live tail. */
  const VIRTUALIZED_ITEM_COUNT = TRANSCRIPT_VIRTUALIZE_THRESHOLD + 10;

  /** 59 notices plus one streamed message: past the threshold, with a live tail. */
  const tail = (text: string): TranscriptItem[] => [
    ...noticeItems(VIRTUALIZED_ITEM_COUNT - 1),
    ...streamingItems(text),
  ];

  it("keeps a 60-item transcript pinned to the measured tail", () => {
    withVirtualizedGeometry(() => {
      const { container, rerender } = render(<Transcript items={tail("tail")} />);

      // The virtualized branch: absolute `data-index` rows and a total-size
      // spacer instead of the plain list's `data-row-index` rows.
      const rows = container.querySelectorAll("[data-index]");
      expect(rows.length).toBeGreaterThan(0);
      expect(rows[0]?.className).toContain("absolute");
      expect(container.querySelector("[data-row-index]")).toBeNull();
      const content = screen.getByTestId("transcript-content");
      expect(Number.parseInt(content.style.height, 10)).toBeGreaterThan(0);
      // The browser's scroll anchoring must never compete with the pin.
      expect(scroller().style.overflowAnchor).toBe("none");

      const scroll = primeVirtualizedGeometry();
      // Put the viewport on the primed tail, the way a real mount pin lands.
      scroll.write(2_000);
      fireEvent.scroll(scroller());
      expect(scroll.read()).toBe(2_000 - VIEWPORT_PX);

      // A coalesced delta grows the tail and the virtualizer's total size.
      scroll.setScrollHeight(2_600);
      rerender(<Transcript items={tail("tail, then a burst of streamed text")} />);

      expect(scroll.read()).toBe(2_600 - VIEWPORT_PX);
      expect(screen.queryByTestId("jump-to-latest")).toBeNull();
    });
  });
});

interface MemoryGeometry {
  read(): number;
  write(value: number): void;
  setScrollHeight(value: number): void;
}

function memoryRect(top: number, height: number): DOMRect {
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

/** Prime plain-list geometry with real row rectangles for anchor capture/restore. */
function primeMemoryGeometry(rowCount = 3, viewport = 100): MemoryGeometry {
  const element = scroller();
  let scrollTop = 0;
  let scrollHeight = rowCount * 100;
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
    },
  });
  const content = screen.getByTestId("transcript-content");
  content.getBoundingClientRect = () => memoryRect(0, scrollHeight);
  const rows = element.querySelectorAll<HTMLElement>("[data-item-id]");
  rows.forEach((row, index) => {
    row.getBoundingClientRect = () => memoryRect(index * 100, 100);
  });
  return {
    read: () => scrollTop,
    write: (value) => {
      scrollTop = clamp(value);
    },
    setScrollHeight: (value) => {
      scrollHeight = value;
    },
  };
}

function primeVirtualMemoryGeometry(itemCount: number): MemoryGeometry {
  const element = scroller();
  const viewport = 400;
  let scrollTop = 0;
  const scrollHeight = itemCount * 96;
  const maximum = Math.max(0, scrollHeight - viewport);
  const clamp = (value: number): number => Math.max(0, Math.min(value, maximum));
  Object.defineProperty(element, "scrollHeight", { configurable: true, value: scrollHeight });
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
  return {
    read: () => scrollTop,
    write: (value) => {
      scrollTop = clamp(value);
    },
    setScrollHeight: () => undefined,
  };
}

async function settleMemoryFrames(frames = 3): Promise<void> {
  for (let index = 0; index < frames; index += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
  }
}

function memoryEntry(overrides: Partial<TranscriptViewEntry> = {}): TranscriptViewEntry {
  return {
    anchorItemId: "virtual-notice-1",
    anchorIndex: 1,
    anchorOffsetPx: 50,
    savedScrollTop: 150,
    pinned: false,
    neighbors: [
      { itemId: "virtual-notice-0", index: 0 },
      { itemId: "virtual-notice-2", index: 2 },
    ],
    ...overrides,
  };
}

describe("transcript view memory", () => {
  it("restores a detached reading anchor after unmount and remount", async () => {
    const items = noticeItems(3);
    const first = render(<Transcript tabId="tab-a" items={items} />);
    const firstGeometry = primeMemoryGeometry();
    firstGeometry.write(200);
    fireEvent.scroll(scroller());
    firstGeometry.write(150);
    fireEvent.scroll(scroller());
    await settleMemoryFrames();
    expect(recallTranscriptView("tab-a")).toMatchObject({
      anchorItemId: "virtual-notice-1",
      anchorOffsetPx: 50,
      pinned: false,
    });
    first.unmount();

    const other = render(<Transcript tabId="tab-b" items={items} />);
    const otherGeometry = primeMemoryGeometry();
    expect(otherGeometry.read()).toBe(0);
    other.unmount();

    const second = render(<Transcript tabId="tab-a" items={items} />);
    const secondGeometry = primeMemoryGeometry();
    await settleMemoryFrames();
    expect(secondGeometry.read()).toBe(150);
    expect(recallTranscriptView("tab-a")?.pinned).toBe(false);
    expect(screen.getByTestId("jump-to-latest")).toBeInTheDocument();
    second.unmount();
  });

  it("resumes following a pinned tab on the next content change", () => {
    rememberTranscriptView("tab-pinned", memoryEntry({ pinned: true }));
    const view = render(<Transcript tabId="tab-pinned" items={noticeItems(3)} />);
    const geometry = primeMemoryGeometry();
    geometry.setScrollHeight(400);

    view.rerender(<Transcript tabId="tab-pinned" items={noticeItems(4)} />);
    expect(geometry.read()).toBe(300);
    expect(screen.queryByTestId("jump-to-latest")).toBeNull();
  });

  it("restores a detached entry after empty-state hydration", async () => {
    rememberTranscriptView("tab-late", memoryEntry());
    const view = render(<Transcript tabId="tab-late" items={[]} empty={{ cwd: "C:/work" }} />);
    view.rerender(<Transcript tabId="tab-late" items={noticeItems(3)} />);
    const geometry = primeMemoryGeometry();
    await settleMemoryFrames();
    expect(geometry.read()).toBe(150);
  });

  it("restores a virtualized anchor using measured row offsets", async () => {
    const count = TRANSCRIPT_VIRTUALIZE_THRESHOLD + 10;
    rememberTranscriptView(
      "tab-virtual",
      memoryEntry({
        anchorItemId: "virtual-notice-40",
        anchorIndex: 40,
        anchorOffsetPx: 10,
        savedScrollTop: 3_850,
      }),
    );
    await withVirtualizedGeometry(async () => {
      const view = render(<Transcript tabId="tab-virtual" items={noticeItems(count)} />);
      const geometry = primeVirtualMemoryGeometry(count);
      await settleMemoryFrames();
      expect(geometry.read()).toBe(40 * 96 + 10);
      view.unmount();
    });
  });

  it("lets reader input cancel a pending restore", async () => {
    rememberTranscriptView("tab-cancel", memoryEntry());
    render(<Transcript tabId="tab-cancel" items={noticeItems(3)} />);
    const geometry = primeMemoryGeometry(1);
    geometry.setScrollHeight(300);
    geometry.write(40);
    fireEvent.wheel(scroller(), { deltaY: -120 });
    fireEvent.scroll(scroller());
    await settleMemoryFrames();
    expect(geometry.read()).toBe(40);
  });

  it("restores a missing anchor through a surviving neighbor", async () => {
    rememberTranscriptView(
      "tab-neighbor",
      memoryEntry({
        anchorItemId: "gone",
        anchorIndex: 0,
        anchorOffsetPx: 50,
        savedScrollTop: 50,
        neighbors: [{ itemId: "virtual-notice-2", index: 2 }],
      }),
    );
    render(<Transcript tabId="tab-neighbor" items={noticeItems(4)} />);
    const geometry = primeMemoryGeometry(4, 100);
    await settleMemoryFrames();
    expect(geometry.read()).toBe(200);
  });

  it("waits for hydrated readiness before restoring a saved range", async () => {
    rememberTranscriptView("tab-hydration-wait", memoryEntry());
    const view = render(
      <Transcript tabId="tab-hydration-wait" items={noticeItems(3)} hydrated={false} />,
    );
    const geometry = primeMemoryGeometry();
    await settleMemoryFrames();
    expect(geometry.read()).toBe(0);

    view.rerender(<Transcript tabId="tab-hydration-wait" items={noticeItems(3)} hydrated />);
    await settleMemoryFrames();
    expect(geometry.read()).toBe(150);
  });

  it("cancels a hydration-pending restore on a scroll-up key before the scroller mounts", async () => {
    rememberTranscriptView("tab-hydrate-key", memoryEntry());
    const view = render(
      <Transcript tabId="tab-hydrate-key" items={[]} empty={{ cwd: "C:/work" }} hydrated={false} />,
    );
    fireEvent.keyDown(window, { key: "PageUp" });
    view.rerender(<Transcript tabId="tab-hydrate-key" items={noticeItems(3)} hydrated />);
    const geometry = primeMemoryGeometry();
    await settleMemoryFrames();
    expect(geometry.read()).toBe(0);
  });

  it("cancels a pending restore when the jump-to-latest pill is clicked", async () => {
    rememberTranscriptView("tab-pill", memoryEntry({ savedScrollTop: 1_500, anchorOffsetPx: 50 }));
    const view = render(<Transcript tabId="tab-pill" items={noticeItems(3)} hydrated={false} />);
    const geometry = primeMemoryGeometry();
    fireEvent.click(screen.getByTestId("jump-to-latest"));
    expect(geometry.read()).toBe(200);

    view.rerender(<Transcript tabId="tab-pill" items={noticeItems(3)} hydrated />);
    await settleMemoryFrames();
    expect(geometry.read()).toBe(200);
    expect(screen.queryByTestId("jump-to-latest")).toBeNull();
  });

  it("cancels a pending restore on find navigation", async () => {
    rememberTranscriptView("tab-find-cancel", memoryEntry());
    const view = render(
      <Transcript tabId="tab-find-cancel" items={noticeItems(3)} hydrated={false} />,
    );
    const geometry = primeMemoryGeometry();
    fireEvent.keyDown(window, { key: "f", ctrlKey: true });
    const input = screen.getByLabelText("Find in transcript");
    fireEvent.change(input, { target: { value: "notice 1" } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 180));
    });
    expect(screen.getByTestId("transcript-find-count")).not.toHaveTextContent("no results");

    view.rerender(<Transcript tabId="tab-find-cancel" items={noticeItems(3)} hydrated />);
    await settleMemoryFrames();
    expect(geometry.read()).toBe(0);
  });

  it("forces a tail pin from Ctrl+End on the detached empty transcript", async () => {
    rememberTranscriptView("tab-empty-pin", memoryEntry({ pinned: false }));
    const view = render(
      <Transcript tabId="tab-empty-pin" items={[]} empty={{ cwd: "C:/work" }} hydrated={false} />,
    );
    fireEvent.keyDown(window, { key: "End", ctrlKey: true });
    view.rerender(<Transcript tabId="tab-empty-pin" items={noticeItems(3)} hydrated />);
    const geometry = primeMemoryGeometry(4, 100);
    view.rerender(<Transcript tabId="tab-empty-pin" items={noticeItems(4)} hydrated />);
    await settleMemoryFrames();
    expect(geometry.read()).toBe(300);
    expect(screen.queryByTestId("jump-to-latest")).toBeNull();
  });

  it("keeps Ctrl+End for CodeMirror, select and dialog targets", () => {
    render(<Transcript tabId="tab-ctrl-end-guard" items={noticeItems(3)} />);
    const geometry = primeMemoryGeometry();
    geometry.write(150);
    fireEvent.scroll(scroller());

    const editor = document.createElement("div");
    editor.className = "cm-editor";
    const editorChild = document.createElement("div");
    editor.appendChild(editorChild);
    const select = document.createElement("select");
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const dialogButton = document.createElement("button");
    dialog.appendChild(dialogButton);
    document.body.append(editor, select, dialog);
    try {
      fireEvent.keyDown(editorChild, { key: "End", ctrlKey: true });
      fireEvent.keyDown(select, { key: "End", ctrlKey: true });
      fireEvent.keyDown(dialogButton, { key: "End", ctrlKey: true });
      expect(geometry.read()).toBe(150);
    } finally {
      editor.remove();
      select.remove();
      dialog.remove();
    }
  });

  it("flushes the last offset synchronously on unmount for an immediate remount", async () => {
    const items = noticeItems(3);
    const first = render(<Transcript tabId="tab-flush" items={items} />);
    const firstGeometry = primeMemoryGeometry();
    firstGeometry.write(150);
    fireEvent.scroll(scroller());
    first.unmount();
    expect(recallTranscriptView("tab-flush")).toMatchObject({
      savedScrollTop: 150,
      pinned: false,
    });

    render(<Transcript tabId="tab-flush" items={items} />);
    const secondGeometry = primeMemoryGeometry();
    await settleMemoryFrames();
    expect(secondGeometry.read()).toBe(150);
  });

  it("re-arms detached restoration when a mounted transcript rehydrates a new scroller", async () => {
    rememberTranscriptView("tab-rehydrate", memoryEntry());
    const view = render(<Transcript tabId="tab-rehydrate" items={noticeItems(3)} />);
    const firstGeometry = primeMemoryGeometry();
    await settleMemoryFrames();
    expect(firstGeometry.read()).toBe(150);

    view.rerender(<Transcript tabId="tab-rehydrate" items={[]} empty={{ cwd: "C:/work" }} />);
    expect(screen.queryByTestId("transcript")).toBeNull();
    view.rerender(<Transcript tabId="tab-rehydrate" items={noticeItems(3)} />);
    const secondGeometry = primeMemoryGeometry();
    await settleMemoryFrames();
    expect(secondGeometry.read()).toBe(150);
  });
});
