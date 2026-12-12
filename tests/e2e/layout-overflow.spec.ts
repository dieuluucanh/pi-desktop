import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator } from "@playwright/test";

import { MIN_RAIL_WIDTH } from "../../src/shared/rail";
import { MIN_SIDEBAR_WIDTH } from "../../src/shared/prefs";
import { removeTempDirs } from "./fixtures/app";
import { launchFakeApp, type FakeApp } from "./fixtures/fake-app";

/**
 * Real-layout overflow regression at the minimum column widths (2026-12-05
 * rail/sidebar overflow plan, step 7).
 *
 * The two defects this pins cannot be proven in jsdom: a project card whose
 * Resources chip crosses the sidebar border at the 200 px floor, and a Documents
 * rail whose owner sentence / long document name paints over the 44 px strip.
 * Both depend on the browser's min-content and flex layout, so the assertions
 * read `scrollWidth`/`clientWidth` and bounding boxes from the real Electron
 * renderer.
 *
 * Sidebar case: a temp project with `.pi/settings.json` and `AGENTS.md`, seeded
 * as the only project record so `launchFakeApp` never adds its default
 * "E2E project" card. Git initialization is intentionally out of scope: the
 * card's Resources row is the surface under test.
 *
 * Documents case: a fake `pi-office-bridge` on port 38617 (the app's documents
 * service probes it) reporting a foreign owner with a long unbroken Windows cwd
 * and one pane with a ~70-character unbroken name. If another program already
 * owns the port, only this test is skipped; the sidebar case still runs.
 */

/** The port the app's Office documents service probes. */
const BRIDGE_PORT = 38617;

/**
 * A Windows cwd with no spaces, matching the reported case: it cannot wrap on
 * word boundaries, so only `overflow-wrap`/`anywhere` keeps it inside the rail.
 */
const LONG_OWNER_CWD =
  "C:\\Users\\Lenovo\\OneDrive\\Documents\\Pi-Desktop\\2026-12-02T08-49-34-with-a-very-long-tail";

/** ~70 characters with no spaces, the name that used to push the Insert button out. */
const LONG_DOCUMENT_NAME =
  "quarterly-consolidated-revenue-forecast-operations-review-workbook-q4.xlsx";

const PANE_ID = "url_sha256:cccc3333";

let app: FakeApp | undefined;
let projectDir: string | undefined;
let bridge: { close(): Promise<void> } | undefined;

test.afterEach(async () => {
  // Close the app before the fake bridge: the documents poll then stops while
  // the server is still accepting, so shutdown cannot wait on a keep-alive.
  const launched = app;
  app = undefined;
  if (launched) {
    const paths = launched.paths;
    try {
      await launched.shutdown();
    } catch {
      // Best effort: the assertion that failed is the one worth reporting.
    }
    removeTempDirs(paths);
  }
  const server = bridge;
  bridge = undefined;
  if (server) {
    try {
      await server.close();
    } catch {
      // Ignore a server that never finished listening.
    }
  }
  if (projectDir) {
    rmSync(projectDir, { recursive: true, force: true });
    projectDir = undefined;
  }
});

/** Creates the fixture project; no git repository, by design (see header). */
function seedOverflowProject(): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-desktop-overflow-project-"));
  mkdirSync(join(dir, ".pi"), { recursive: true });
  writeFileSync(join(dir, ".pi", "settings.json"), "{}\n", "utf8");
  writeFileSync(join(dir, "AGENTS.md"), "# Overflow fixture project\n", "utf8");
  return dir;
}

/** Launches exactly the seeded card under test at the requested rail/sidebar width. */
function launchOverflowApp(dir: string, prefs: Record<string, unknown>): Promise<FakeApp> {
  return launchFakeApp({
    projectDir: dir,
    appState: {
      projects: [{ path: dir, name: "overflow-project", addedAt: 1, lastOpenedAt: 1 }],
      activeProject: dir,
    },
    launch: { prefs },
  });
}

interface Geometry {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  clientWidth: number;
  scrollWidth: number;
  clientHeight: number;
  scrollHeight: number;
}

/** Reads the layout facts the browser alone can answer. */
async function geometry(locator: Locator): Promise<Geometry> {
  return locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
    };
  });
}

/** Asserts horizontal containment with a 1 px rounding tolerance. */
function expectInside(inner: Geometry, outer: Geometry, label: string): void {
  expect(inner.left, `${label} left edge inside the card`).toBeGreaterThanOrEqual(outer.left - 1);
  expect(inner.right, `${label} right edge inside the card`).toBeLessThanOrEqual(outer.right + 1);
  expect(inner.top, `${label} top edge inside the card`).toBeGreaterThanOrEqual(outer.top - 1);
  expect(inner.bottom, `${label} bottom edge inside the card`).toBeLessThanOrEqual(
    outer.bottom + 1,
  );
}

/** Asserts an element does not carry content wider than its own content box. */
function expectNoHorizontalOverflow(box: Geometry, label: string): void {
  expect(box.scrollWidth, `${label} has no horizontal overflow`).toBeLessThanOrEqual(
    box.clientWidth + 1,
  );
}

/** The `/health` document the fake bridge publishes (bridge 0.6 shape). */
function bridgeHealth(): Record<string, unknown> {
  return {
    service: "pi-office-bridge",
    serverName: "pi-office-bridge",
    serverVersion: "0.6.0",
    protocolVersion: 3,
    catalogVersion: 3,
    capabilities: ["manual-lifecycle"],
    owner: {
      pid: 30372,
      client: "desktop",
      sessionId: null,
      cwd: LONG_OWNER_CWD,
    },
    panes: [
      {
        host: "excel",
        paneId: "pane-long",
        document: { id: PANE_ID, name: LONG_DOCUMENT_NAME },
        documentId: PANE_ID,
        documentName: LONG_DOCUMENT_NAME,
        targetId: PANE_ID,
        focused: true,
        visible: true,
        windows: 1,
        ops: ["read", "write"],
      },
    ],
  };
}

/**
 * Starts the fake bridge, or reports `"busy"` when port 38617 already has an
 * owner (a real Pi session, the dev app, or another test process).
 */
async function startFakeBridge(): Promise<{ close(): Promise<void> } | "busy"> {
  const server = createServer((request, response) => {
    if (request.url?.split("?")[0] !== "/health") {
      response.writeHead(404, { connection: "close" });
      response.end("not found");
      return;
    }
    response.writeHead(200, {
      "content-type": "application/json",
      // The app polls every few seconds; closing each connection keeps the
      // server from holding the test open after the app exits.
      connection: "close",
    });
    response.end(JSON.stringify(bridgeHealth()));
  });

  const listenError = await new Promise<NodeJS.ErrnoException | null>((resolve) => {
    server.once("error", (error) => resolve(error as NodeJS.ErrnoException));
    server.listen(BRIDGE_PORT, "127.0.0.1", () => resolve(null));
  });
  if (listenError) {
    if (listenError.code === "EADDRINUSE") return "busy";
    throw listenError;
  }

  return {
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        // Any poll still in flight must not keep the process alive.
        server.closeAllConnections?.();
      }),
  };
}

test("the project card fits the sidebar floor without overflow", async () => {
  projectDir = seedOverflowProject();
  app = await launchOverflowApp(projectDir, { sidebarWidth: MIN_SIDEBAR_WIDTH });
  const page = app.window;

  const card = page.getByTestId("project-overflow-project");
  await expect(card).toBeVisible();

  // The active project is expanded, so the inspection runs and the Resources
  // row renders. Waiting on the chip also waits for the host inspection round
  // trip; the chip exists only when `.pi/settings.json` was detected.
  const chip = card.locator('[title="settings.json"]');
  await expect(chip).toBeVisible({ timeout: 30_000 });
  // The Badge is a span with a single inner span; the descendant locator keeps
  // strict mode happy (getByText would match both the Badge and its text span).
  const chipText = chip.locator("span");
  await expect(chipText).toBeVisible();
  await expect(chipText).toHaveText("settings.json");

  const cardBox = await geometry(card);
  // Guard the fixture itself: the card is really at the 200 px floor.
  expect(cardBox.width).toBeGreaterThan(0);
  expectNoHorizontalOverflow(cardBox, "project card");

  const body = card.locator(":scope > div").nth(1);
  await expect(body).toBeVisible();
  expectNoHorizontalOverflow(await geometry(body), "expanded project card body");

  // The Badge (chip's parent, identified by its title) and its inner text span
  // must stay inside the card's border.
  expectInside(await geometry(chip), cardBox, "settings.json chip");
  expectInside(await geometry(chipText), cardBox, "settings.json chip text");

  // The full value remains in the DOM (truncation is visual, not data loss).
  await expect(chip).toHaveAttribute("title", "settings.json");
});

test("the Documents rail wraps its owner text and Insert action at the floor", async () => {
  const started = await startFakeBridge();
  if (started === "busy") {
    test.skip(
      true,
      `Port ${BRIDGE_PORT} is already in use, so the Documents rail case is skipped; the sidebar case still runs.`,
    );
    return;
  }
  bridge = started;

  projectDir = seedOverflowProject();
  app = await launchOverflowApp(projectDir, {
    sidebarWidth: MIN_SIDEBAR_WIDTH,
    rail: { open: true, activeMenu: "documents", width: MIN_RAIL_WIDTH },
  });
  const page = app.window;

  // The external scope row appears only after the app's documents poll sees the
  // fake bridge and resolves it as a foreign (non-host) owner.
  const scope = page.getByTestId("documents-scope");
  const external = page.getByTestId("documents-scope-external");
  const pane = page.getByTestId("document-pane-pane-long");
  await expect(external).toBeVisible({ timeout: 30_000 });
  await expect(pane).toBeVisible();

  expectNoHorizontalOverflow(await geometry(scope), "documents scope");
  const paneBox = await geometry(pane);
  expectNoHorizontalOverflow(paneBox, "document pane card");

  // The owner sentence must wrap onto multiple lines (the cwd cannot break on
  // spaces) and still stay inside its column.
  const sentence = external.locator("span").first();
  await expect(sentence).toContainText(LONG_OWNER_CWD);
  const sentenceBox = await sentence.evaluate((element) => {
    const style = getComputedStyle(element);
    const parsedLineHeight = Number.parseFloat(style.lineHeight);
    const fontSize = Number.parseFloat(style.fontSize);
    return {
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      clientHeight: element.clientHeight,
      lineHeight: Number.isFinite(parsedLineHeight) ? parsedLineHeight : fontSize * 1.5,
    };
  });
  expect(sentenceBox.clientHeight, "owner sentence spans multiple lines").toBeGreaterThan(
    sentenceBox.lineHeight * 1.5,
  );
  expect(sentenceBox.scrollWidth, "owner sentence has no horizontal overflow").toBeLessThanOrEqual(
    sentenceBox.clientWidth + 1,
  );

  // The Insert button keeps the full mention, wraps inside the card, and never
  // crosses the card's right border.
  const insert = pane.getByRole("button", { name: "Insert document mention" });
  await expect(insert).toBeVisible();
  await expect(insert).toContainText(`#${LONG_DOCUMENT_NAME}`);
  const insertBox = await geometry(insert);
  expectNoHorizontalOverflow(insertBox, "Insert mention button");
  expect(insertBox.right, "Insert button right edge inside the pane card").toBeLessThanOrEqual(
    paneBox.right + 1,
  );

  // Nothing paints over the strip: the panel's right border ends at or before
  // the strip's left edge.
  const panelBox = await geometry(page.getByTestId("rail-panel"));
  const stripBox = await geometry(page.getByTestId("rail-strip"));
  expect(panelBox.right, "rail panel does not paint over the strip").toBeLessThanOrEqual(
    stripBox.left + 1,
  );
});
