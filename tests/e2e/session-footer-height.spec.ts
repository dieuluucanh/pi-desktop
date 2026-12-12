import { expect, test } from "@playwright/test";

import { removeTempDirs } from "./fixtures/app";
import { launchFakeApp, type FakeApp } from "./fixtures/fake-app";

const OWNER = "fixture.telemetry";
const LONG_TAIL = "CUSTOM-FOOTER-LONG-LINE-END";
const LAST_LINE = "CUSTOM FRAME · line 9/9 · LAST FOOTER LINE · reachable after scrolling";

/**
 * Geometry regression for the session footer viewport (2026-11-30 plan, steps 1 and 7).
 *
 * Both fixture extensions are deliberately generic: an arbitrary owner published
 * through the real `ctx.ui.setStatus(...)` and `host-contributions:update`
 * paths, and a plain `ctx.ui.setFooter()` frame with no product identifiers.
 * They reproduce the *shape* of a busy session — one long child line,
 * policy/profile lines, several status/progress rows and a TODO widget —
 * without naming any Workflow-specific feature. Geometry needs the real layout
 * engine, so this lives in the Electron suite rather than in jsdom.
 *
 * RED baseline (plan step 1): the only hook that existed before the source
 * change was `data-testid="session-footer"` on the built-in rail. Its computed
 * geometry was probed before the region assertions and recorded **96px height,
 * 128px scrollHeight** from the old `max-h-24`. In the green state the same
 * probe stays in the spec, but it now asserts that the content hook no longer
 * owns any cap or scroll; the stable `data-testid="session-footer-region"`
 * hook owns the fixed 40px viewport for both the built-in rail and a custom
 * `ctx.ui.setFooter()` frame.
 */

const TELEMETRY_EXTENSION = `
const OWNER = "fixture.telemetry";
export default function (pi) {
  let sessionId = "fixture";
  let revision = 0;
  let supported = false;

  function rows() {
    return [
      {
        id: "child", kind: "status", slot: "status", order: 10, tone: "info",
        text: "CHILD 1/9 · alpha/beta/gamma · ctx 43% · 12.3k in / 4.6k out · preparing a bounded footer viewport with a usable vertical scrollbar · the final row must stay reachable",
      },
      { id: "policy", kind: "status", slot: "status", order: 11, tone: "neutral", text: "POLICY· private profile · no shared agent data" },
      { id: "profile", kind: "status", slot: "status", order: 12, tone: "neutral", text: "PROFILE· isolated geometry run" },
      { id: "alpha", kind: "status", slot: "status", order: 13, tone: "neutral", text: "ROW alpha · contribution telemetry" },
      { id: "beta", kind: "status", slot: "status", order: 14, tone: "neutral", text: "ROW beta · contribution telemetry" },
      { id: "gamma", kind: "status", slot: "status", order: 15, tone: "neutral", text: "ROW gamma · contribution telemetry" },
      { id: "todos", kind: "progress", slot: "progress", order: 20, tone: "neutral", label: "TODO 3/9 · footer region", done: 3, total: 9, actions: [] },
      { id: "last", kind: "progress", slot: "progress", order: 21, tone: "neutral", label: "LAST ROW · reachable after scrolling", done: 9, total: 9, actions: [] },
    ];
  }

  function publish() {
    revision += 1;
    pi.events.emit("host-contributions:update", {
      version: 1,
      owner: { id: OWNER },
      sessionId,
      epoch: 0,
      revision,
      removed: [],
      contributions: [
        {
          id: "add-note", kind: "action", slot: "action", order: 0, tone: "neutral",
          label: "Add note", command: { name: "fixture-add-note" }, enabled: true,
        },
        ...rows(),
      ],
    });
  }

  pi.events.on("host-contributions:hello", () => { supported = true; publish(); });
  pi.events.on("host-contributions:probe", () => { if (supported) publish(); });
  pi.on("session_start", (_event, ctx) => {
    try { sessionId = ctx.sessionManager.getSessionId(); } catch { /* keep default */ }
    ctx.ui.setStatus("fixture-child", "CHILD 1/9 · alpha/beta/gamma · ctx 43% · 12.3k in / 4.6k out · preparing a bounded footer viewport with a usable vertical scrollbar · the final row must stay reachable");
    ctx.ui.setStatus("fixture-policy", "POLICY· private profile · no shared agent data");
    ctx.ui.setStatus("fixture-profile", "PROFILE· isolated geometry run");
    ctx.ui.setWidget("todos", ["TODO 3/9 · footer region"], { placement: "belowEditor" });
    if (supported) publish();
  });
  pi.registerCommand("fixture-add-note", { description: "Fixture note", handler: async () => {} });
}
`;

/**
 * A publisher's custom footer replaces the built-in rail wholesale. The frame
 * is multi-line and one line is much wider than the pane; `AnsiBlock` keeps its
 * lines `whitespace-pre`, so overlong text is reachable only by scrolling the
 * wrapper horizontally instead of being wrapped or silently clipped.
 */
const CUSTOM_FOOTER_EXTENSION = `
const OWNER = "fixture.custom-footer";
export default function (pi) {
  let supported = false;

  function publish() {
    pi.events.emit("host-contributions:update", {
      version: 1,
      owner: { id: OWNER },
      sessionId: "fixture",
      epoch: 0,
      revision: 1,
      removed: [],
      contributions: [
        {
          id: "note", kind: "action", slot: "action", order: 0, tone: "neutral",
          label: "Add note", command: { name: "fixture-custom-note" }, enabled: true,
        },
      ],
    });
  }

  pi.events.on("host-contributions:hello", () => { supported = true; publish(); });
  pi.events.on("host-contributions:probe", () => { if (supported) publish(); });
  pi.on("session_start", (_event, ctx) => {
    // A generic action and widget keep the working bar and below-editor strip
    // mounted so both footer shapes can be measured against the same chrome.
    if (supported) publish();
    ctx.ui.setWidget("todos", ["TODO 3/9 · footer region"], { placement: "belowEditor" });
    ctx.ui.setFooter(() => ({
      render: () => [
        "CUSTOM FRAME · line 1/9 · bounded footer viewport",
        "CUSTOM FRAME · line 2/9 · status from the publisher",
        "CUSTOM FRAME · line 3/9 · policy: isolated fixture profile",
        "CUSTOM FRAME · line 4/9 · " + "wide-column ".repeat(32) + "${LONG_TAIL}",
        "CUSTOM FRAME · line 5/9 · status/progress presentation is owned here",
        "CUSTOM FRAME · line 6/9 · vertical scroll keeps every line reachable",
        "CUSTOM FRAME · line 7/9 · horizontal scroll keeps the long line intact",
        "CUSTOM FRAME · line 8/9 · no wrapping: lines stay whitespace-pre",
        "${LAST_LINE}",
      ],
    }));
  });
  pi.registerCommand("fixture-custom-note", { description: "Fixture note", handler: async () => {} });
}
`;

interface FooterGeometry {
  height: string;
  maxHeight: string;
  overflowY: string;
  flexShrink: string;
  clientHeight: number;
  scrollHeight: number;
  clientWidth: number;
  scrollWidth: number;
  containsComposer: boolean;
  containsWorkingBar: boolean;
  containsTodos: boolean;
  containsTranscript: boolean;
  sameColumn: boolean;
  transcriptFlexGrow: string | null;
  transcriptBottom: number;
  workingBarTop: number;
  composerTop: number;
  todosTop: number;
  regionTop: number;
  lastRowText: string;
}

let app: FakeApp | undefined;

test.setTimeout(120_000);

test.afterEach(async () => {
  if (!app) return;
  await app.shutdown();
  removeTempDirs(app.paths);
  app = undefined;
});

function watchRendererErrors(current: FakeApp): string[] {
  const errors: string[] = [];
  current.window.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  current.window.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  return errors;
}

async function openSession(current: FakeApp): Promise<void> {
  const newSession = current.window.getByRole("button", { name: /new session/i }).first();
  await expect(newSession).toBeVisible({ timeout: 60_000 });
  // `force` only skips Playwright's animation-stability wait; the button is
  // verified visible first. An unfocused Electron window can throttle rAF and
  // stall that wait without ever moving the control.
  await newSession.click({ timeout: 60_000, force: true });
  await expect(current.window.getByLabel("Prompt", { exact: true })).toBeVisible({
    timeout: 60_000,
  });
}

async function setZoom(current: FakeApp, percent: 100 | 200): Promise<void> {
  await current.menuCommand("zoom-reset");
  await expect.poll(() => current.zoomPercent(), { timeout: 15_000 }).toBe(100);
  if (percent === 200) {
    // ZOOM_LEVELS: 100 → 110 → 125 → 150 → 175 → 200.
    for (const expected of [110, 125, 150, 175, 200]) {
      await current.menuCommand("zoom-in");
      await expect.poll(() => current.zoomPercent(), { timeout: 15_000 }).toBe(expected);
    }
  }
  await expect.poll(() => current.zoomPercent(), { timeout: 15_000 }).toBe(percent);
}

function annotateGeometry(label: string, geometry: FooterGeometry): void {
  const line = `[session-footer-height] ${label}: ${JSON.stringify(geometry)}`;
  console.log(line);
  test.info().annotations.push({ type: "session-footer-geometry", description: line });
}

async function measureGeometry(current: FakeApp, owner?: string): Promise<FooterGeometry> {
  const geometry = await current.window.evaluate((contributionOwner) => {
    const select = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const regionElement = select("session-footer-region");
    const transcript = select("transcript");
    const composer = select("composer-drop");
    const workingBar = select("working-bar");
    const todos = select("extension-widgets-belowEditor");
    const lastRow = contributionOwner ? select(`contribution-row-${contributionOwner}:last`) : null;
    if (!regionElement || !transcript || !composer || !workingBar || !todos) {
      return null;
    }
    const style = window.getComputedStyle(regionElement);
    const rect = (node: HTMLElement) => node.getBoundingClientRect();
    // `transcript` has a `h-full` immediate parent; the flexible sibling of
    // the region is the wrapper directly under the session viewport.
    const viewport = regionElement.closest("[data-tui-viewport]");
    const flexSibling = viewport
      ? [...viewport.children].find(
          (child) => child !== regionElement && child.contains(transcript),
        )
      : null;
    return {
      height: style.height,
      maxHeight: style.maxHeight,
      overflowY: style.overflowY,
      flexShrink: style.flexShrink,
      clientHeight: regionElement.clientHeight,
      scrollHeight: regionElement.scrollHeight,
      clientWidth: regionElement.clientWidth,
      scrollWidth: regionElement.scrollWidth,
      containsComposer: regionElement.contains(composer),
      containsWorkingBar: regionElement.contains(workingBar),
      containsTodos: regionElement.contains(todos),
      containsTranscript: regionElement.contains(transcript),
      sameColumn:
        regionElement.closest("[data-tui-viewport]") !== null &&
        regionElement.closest("[data-tui-viewport]") === transcript.closest("[data-tui-viewport]"),
      transcriptFlexGrow: flexSibling ? window.getComputedStyle(flexSibling).flexGrow : null,
      transcriptBottom: rect(transcript).bottom,
      workingBarTop: rect(workingBar).top,
      composerTop: rect(composer).top,
      todosTop: rect(todos).top,
      regionTop: rect(regionElement).top,
      lastRowText: lastRow?.textContent ?? "",
    };
  }, owner ?? null);
  expect(geometry, "the region and all session chrome must be measurable").not.toBeNull();
  if (!geometry) throw new Error("the region and all session chrome must be measurable");
  return geometry;
}

/** The transcript alone grows into the reclaimed height; the stack order is fixed. */
function expectChromeRelationship(geometry: FooterGeometry): void {
  expect(geometry.containsComposer).toBe(false);
  expect(geometry.containsWorkingBar).toBe(false);
  expect(geometry.containsTodos).toBe(false);
  expect(geometry.containsTranscript).toBe(false);
  expect(geometry.transcriptBottom).toBeLessThanOrEqual(geometry.workingBarTop + 1);
  expect(geometry.workingBarTop).toBeLessThan(geometry.composerTop);
  expect(geometry.composerTop).toBeLessThan(geometry.todosTop);
  expect(geometry.todosTop).toBeLessThan(geometry.regionTop);
  expect(geometry.sameColumn).toBe(true);
  expect(Number(geometry.transcriptFlexGrow)).toBeGreaterThan(0);
  expect(geometry.flexShrink).toBe("0");
}

/** The stable 40px viewport owns the scroll, in both footer shapes and at either zoom. */
function expectRegionGeometry(geometry: FooterGeometry): void {
  expect(geometry.height).toBe("40px");
  expect(geometry.maxHeight).toBe("40px");
  expect(geometry.overflowY).toBe("auto");
  expect(geometry.clientHeight).toBe(40);
  expect(geometry.scrollHeight).toBeGreaterThan(geometry.clientHeight);
}

test("the built-in footer is a fixed scrolling region and owns no other chrome", async () => {
  app = await launchFakeApp({
    launch: { extensions: { "footer-telemetry.js": TELEMETRY_EXTENSION } },
  });
  const errors = watchRendererErrors(app);
  await openSession(app);

  // The extension really ran: the real statuses, contribution rows and the
  // below-editor TODO widget must all be on screen before measuring anything.
  await expect(app.window.getByTestId("extension-status-fixture-child")).toBeVisible({
    timeout: 60_000,
  });
  for (const id of ["policy", "profile"]) {
    await expect(app.window.getByTestId(`extension-status-fixture-${id}`)).toBeVisible();
  }
  for (const id of ["child", "policy", "profile", "alpha", "beta", "gamma", "todos", "last"]) {
    await expect(app.window.getByTestId(`contribution-row-${OWNER}:${id}`)).toBeVisible();
  }
  await expect(app.window.getByTestId("working-bar")).toBeVisible();
  await expect(app.window.getByTestId("extension-widgets-belowEditor")).toBeVisible();

  // RED baseline probe: keep querying the hook that existed before the source
  // change. The red run measured height 96px / scrollHeight 128px from the old
  // `max-h-24` on this content node. Green state: the cap and scroll moved to
  // the wrapper, so the content itself has no max-height and does not scroll.
  const baseline = await app.window.evaluate(() => {
    const footer = document.querySelector<HTMLElement>('[data-testid="session-footer"]');
    if (!footer) return null;
    const style = window.getComputedStyle(footer);
    return {
      height: style.height,
      maxHeight: style.maxHeight,
      clientHeight: footer.clientHeight,
      scrollHeight: footer.scrollHeight,
    };
  });
  const baselineLine = `[session-footer-height] existing [data-testid="session-footer"] baseline: ${JSON.stringify(baseline)}`;
  console.log(baselineLine);
  test.info().annotations.push({
    type: "session-footer-red-baseline",
    description: baselineLine,
  });
  expect(baseline, "the existing session-footer hook must be measurable").not.toBeNull();
  expect(baseline?.maxHeight).toBe("none");
  expect(baseline?.height).toMatch(/^\d+(?:\.\d+)?px$/);
  expect(baseline?.scrollHeight).toBeLessThanOrEqual((baseline?.clientHeight ?? 0) + 1);

  const region = app.window.getByTestId("session-footer-region");
  await expect(region).toBeVisible({ timeout: 10_000 });

  // The built-in rail wraps its columns (`whitespace-pre-wrap`); the custom
  // frame below deliberately does not. This difference is why the shared
  // wrapper needs both overflow axes.
  const railWhitespace = await app.window.evaluate(() => {
    const status = document.querySelector<HTMLElement>(
      '[data-testid="extension-status-fixture-child"]',
    );
    const line = status?.querySelector<HTMLElement>("[data-ansi-line]");
    return line ? window.getComputedStyle(line).whiteSpace : null;
  });
  expect(railWhitespace).toBe("pre-wrap");

  const gaps: number[] = [];
  for (const percent of [100, 200] as const) {
    await setZoom(app, percent);
    const label = `built-in rail @ ${percent}%`;
    const geometry = await measureGeometry(app, OWNER);
    annotateGeometry(label, geometry);
    expectRegionGeometry(geometry);
    expectChromeRelationship(geometry);
    expect(geometry.lastRowText).toContain("LAST ROW");
    gaps.push(geometry.workingBarTop - geometry.transcriptBottom);

    // All telemetry stays reachable. Poll the row's actual rect after scrolling,
    // not just scrollTop: the fixed 40 px region can be shorter than a wrapped
    // row at 200 % zoom. A row that fits must be fully contained; a taller row
    // must have both its top and its bottom reachable by scrolling.
    await expect
      .poll(
        () =>
          region.evaluate((node, owner) => {
            const report = (
              kind: string,
              reachable: boolean,
              extra: Record<string, unknown>,
            ): string =>
              reachable ? `reachable:${kind}` : `unreachable:${kind} ${JSON.stringify(extra)}`;
            const row = node.querySelector<HTMLElement>(
              `[data-testid="contribution-row-${owner}:last"]`,
            );
            if (!row) return "unreachable:missing-row";
            node.scrollTop = node.scrollHeight;
            const regionRect = node.getBoundingClientRect();
            let rowRect = row.getBoundingClientRect();
            const intersects =
              rowRect.bottom > regionRect.top + 1 && rowRect.top < regionRect.bottom - 1;
            if (!intersects) {
              return report("not-intersecting", false, {
                rowTop: rowRect.top,
                rowBottom: rowRect.bottom,
                regionTop: regionRect.top,
                regionBottom: regionRect.bottom,
              });
            }
            row.scrollIntoView({ block: "nearest" });
            rowRect = row.getBoundingClientRect();
            if (rowRect.height <= regionRect.height) {
              const reachable =
                rowRect.top >= regionRect.top - 1 && rowRect.bottom <= regionRect.bottom + 1;
              return report("fits", reachable, {
                rowTop: rowRect.top,
                rowBottom: rowRect.bottom,
                regionTop: regionRect.top,
                regionBottom: regionRect.bottom,
                rowHeight: rowRect.height,
                regionHeight: regionRect.height,
              });
            }
            row.scrollIntoView({ block: "start" });
            const topRect = row.getBoundingClientRect();
            const topReachable =
              topRect.top >= regionRect.top - 1 && topRect.top < regionRect.bottom;
            row.scrollIntoView({ block: "end" });
            const bottomRect = row.getBoundingClientRect();
            const bottomReachable =
              bottomRect.bottom <= regionRect.bottom + 1 && bottomRect.bottom > regionRect.top;
            return report("tall", topReachable && bottomReachable, {
              topReachable,
              bottomReachable,
              rowHeight: rowRect.height,
              regionHeight: regionRect.height,
            });
          }, OWNER),
        { message: "the last contribution row must be reachable by scrolling" },
      )
      .toMatch(/^reachable:(fits|tall)$/);
  }
  // Display zoom changes pixel dimensions but not the transcript/working-bar
  // relationship: the gap is the same at 100% and 200%.
  expect(Math.abs((gaps[1] ?? 0) - (gaps[0] ?? 0))).toBeLessThanOrEqual(2);
  expect(errors).toEqual([]);
});

test("a custom setFooter frame scrolls on both axes without losing its lines", async () => {
  app = await launchFakeApp({
    launch: { extensions: { "footer-frame.js": CUSTOM_FOOTER_EXTENSION } },
  });
  const errors = watchRendererErrors(app);
  await openSession(app);

  const region = app.window.getByTestId("session-footer-region");
  await expect(region).toBeVisible({ timeout: 30_000 });
  const firstLine = app.window.getByText("CUSTOM FRAME · line 1/9 · bounded footer viewport");
  await expect(firstLine).toBeVisible({ timeout: 30_000 });
  await expect(app.window.getByTestId("working-bar")).toBeVisible();

  const frame = await app.window.evaluate((tail) => {
    const node = document.querySelector<HTMLElement>('[data-testid="session-footer-region"]');
    if (!node) return null;
    const lines = [...node.querySelectorAll<HTMLElement>("[data-ansi-line]")];
    const long = lines.find((line) => (line.textContent ?? "").includes(tail));
    return {
      count: lines.length,
      longText: long?.textContent ?? "",
      lastText: lines[lines.length - 1]?.textContent ?? "",
      whiteSpace: long ? window.getComputedStyle(long).whiteSpace : null,
    };
  }, LONG_TAIL);
  expect(frame, "the custom footer frame must be mounted in the region").not.toBeNull();
  expect(frame?.count).toBe(9);
  expect(frame?.longText).toContain(LONG_TAIL);
  expect(frame?.lastText).toContain("LAST FOOTER LINE");
  expect(frame?.whiteSpace).toBe("pre");

  const gaps: number[] = [];
  for (const percent of [100, 200] as const) {
    await setZoom(app, percent);
    const geometry = await measureGeometry(app);
    annotateGeometry(`custom setFooter frame @ ${percent}%`, geometry);
    expectRegionGeometry(geometry);
    expectChromeRelationship(geometry);
    expect(geometry.clientWidth).toBeGreaterThan(0);
    expect(geometry.scrollWidth).toBeGreaterThan(geometry.clientWidth);
    gaps.push(geometry.workingBarTop - geometry.transcriptBottom);

    // Scroll both axes to their extremes: the last line fits vertically.
    const scrolled = await region.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
      node.scrollLeft = node.scrollWidth;
      return {
        top: node.scrollTop,
        left: node.scrollLeft,
        maxTop: node.scrollHeight - node.clientHeight,
        maxLeft: node.scrollWidth - node.clientWidth,
      };
    });
    expect(scrolled.top).toBeGreaterThan(0);
    expect(scrolled.left).toBeGreaterThan(0);
    expect(scrolled.top).toBeGreaterThanOrEqual(scrolled.maxTop - 1);
    expect(scrolled.left).toBeGreaterThanOrEqual(scrolled.maxLeft - 1);

    const lastLineReachable = await region.evaluate((node, last) => {
      const regionRect = node.getBoundingClientRect();
      const lines = [...node.querySelectorAll<HTMLElement>("[data-ansi-line]")];
      const line = lines.find((candidate) => (candidate.textContent ?? "").includes(last));
      if (!line) return false;
      const rect = line.getBoundingClientRect();
      return rect.top >= regionRect.top - 1 && rect.bottom <= regionRect.bottom + 1;
    }, "LAST FOOTER LINE");
    expect(lastLineReachable, "the last frame line must be reachable").toBe(true);

    // Bring the long line back into the 40px viewport, then scroll to the end
    // of that line: its tail must be visible on *both* axes at once.
    const longLineReachable = await region.evaluate((node, tail) => {
      const lines = [...node.querySelectorAll<HTMLElement>("[data-ansi-line]")];
      const line = lines.find((candidate) => (candidate.textContent ?? "").includes(tail));
      if (!line) return null;
      line.scrollIntoView({ block: "nearest", inline: "nearest" });
      node.scrollLeft = node.scrollWidth;
      const regionRect = node.getBoundingClientRect();
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      let textNode = walker.nextNode();
      let tailRect: DOMRect | null = null;
      while (textNode) {
        const text = textNode.textContent ?? "";
        const index = text.indexOf(tail);
        if (index >= 0) {
          const range = document.createRange();
          range.setStart(textNode, index);
          range.setEnd(textNode, index + tail.length);
          tailRect = range.getBoundingClientRect();
          break;
        }
        textNode = walker.nextNode();
      }
      return {
        visible:
          tailRect !== null &&
          tailRect.top >= regionRect.top - 1 &&
          tailRect.bottom <= regionRect.bottom + 1 &&
          tailRect.left >= regionRect.left - 1 &&
          tailRect.right <= regionRect.right + 1,
        scrollLeft: node.scrollLeft,
        scrollTop: node.scrollTop,
      };
    }, LONG_TAIL);
    expect(longLineReachable, "the long line and its tail must exist").not.toBeNull();
    expect(longLineReachable?.scrollLeft).toBeGreaterThan(0);
    expect(longLineReachable?.visible, "the long line's tail must be reachable on both axes").toBe(
      true,
    );
  }
  expect(Math.abs((gaps[1] ?? 0) - (gaps[0] ?? 0))).toBeLessThanOrEqual(2);
  expect(errors).toEqual([]);
});
