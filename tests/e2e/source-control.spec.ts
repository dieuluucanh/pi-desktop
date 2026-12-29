import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { launchFakeApp, type FakeApp } from "./fixtures/fake-app";
import { removeTempDirs } from "./fixtures/app";

/**
 * Source control and folder checkpoints E2E (git-checkpoint plan step 30).
 *
 * This is the only test that exercises the whole chain — renderer → IPC →
 * service → real `git` → a real folder — so it asserts outcomes a unit test
 * cannot: that a file edited *outside* the app shows up under Changes, that a
 * commit reaches the real log, and that a restore round-trips through the rail's
 * own buttons and then Undo puts the second edit back.
 *
 * A second test removes `git` from `PATH` (while keeping the Node that runs the
 * spec) and asserts the *explicit* disabled states. CI does not fetch the
 * gitignored `resources/runtime`, so the app's system-Node fallback is what
 * spawns the host; the Node install directory does not contain git.
 */

/** True when a `git` answers; the whole file skips without one. */
function hasGit(): boolean {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore", timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

const gitAvailable = hasGit();

let app: FakeApp | undefined;

test.afterEach(async () => {
  if (!app) return;
  await app.shutdown();
  removeTempDirs(app.paths);
  app = undefined;
});

/**
 * Reads the list-level commit graph out of the DOM.
 *
 * Everything is measured with SVG geometry APIs and layout rectangles rather
 * than by parsing `d`: the assertions are about where the drawn endpoints and
 * dots actually are, and about the data contract the renderer advertises.
 */
interface RectReading {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

interface GraphReading {
  width: number;
  height: number;
  rowCount: number;
  rowHeight: number;
  pointerEvents: string;
  paths: Array<{
    row: number;
    from: number;
    to: number;
    kind: string;
    color: string;
    start: { x: number; y: number };
    end: { x: number; y: number };
    stroke: string;
    dashed: string | null;
  }>;
  dots: Array<{
    lane: number;
    head: string | null;
    upstream: string | null;
    cx: number;
    cy: number;
    rowCenter: number;
    fill: string;
    color: string | null;
  }>;
  hitInsideRow: boolean;
  /** What `elementFromPoint` actually found at the gutter probe, for diagnostics. */
  hitElement: string | null;
  /** Probe point in CSS pixels, when a non-empty intersection produced one. */
  probe: { x: number; y: number } | null;
  /** Why no valid probe point was produced, if any. */
  probeError: string | null;
  /** The probed commit button and its `<li>` wrapper. */
  buttonRect: RectReading | null;
  rowRect: RectReading | null;
  /** Sticky block header, history scroller and graph SVG. */
  headerRect: RectReading | null;
  scrollerRect: RectReading;
  svgRect: RectReading;
  /** `tag[data-testid]` from the hit element up to the history block. */
  hitChain: string[];
}

async function readGraph(history: Locator): Promise<GraphReading | null> {
  return history.evaluate((block: HTMLElement): GraphReading | null => {
    const svg = block.querySelector<SVGSVGElement>('[data-testid="commit-graph"]');
    if (svg === null) return null;
    const rows = [...block.querySelectorAll<HTMLButtonElement>('button[data-testid^="commit-"]')];
    const readingOf = (rect: DOMRect): RectReading => ({
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    });
    const rectOf = (element: Element): RectReading => readingOf(element.getBoundingClientRect());
    const maybeRectOf = (element: Element | null): RectReading | null =>
      element === null ? null : rectOf(element);
    const header = block.querySelector<HTMLElement>('[data-testid="history-header"]');
    const scrollerRect = rectOf(block);
    const headerBottom = Math.max(
      scrollerRect.top,
      header?.getBoundingClientRect().bottom ?? scrollerRect.top,
    );

    // Pick one button/li pair and make the button fully visible below the
    // sticky header. If a row cannot be made fully visible, move to the next
    // pair; every rect below comes from the chosen pair only.
    let probeButton: HTMLButtonElement | null = null;
    let probeRow: HTMLElement | null = null;
    let buttonRect: RectReading | null = null;
    for (const candidate of rows) {
      candidate.scrollIntoView({ block: "nearest", inline: "nearest" });
      let rect = candidate.getBoundingClientRect();
      if (rect.top < headerBottom) {
        block.scrollTop += rect.top - headerBottom;
        rect = candidate.getBoundingClientRect();
      }
      if (rect.top >= headerBottom && rect.bottom <= scrollerRect.bottom) {
        probeButton = candidate;
        probeRow = candidate.parentElement;
        buttonRect = readingOf(rect);
        break;
      }
    }
    const svgBox = svg.getBoundingClientRect();
    const markers = [...svg.querySelectorAll<SVGGElement>('[data-testid^="commit-graph-"]')];
    const paths = [...svg.querySelectorAll<SVGPathElement>("path[data-graph-kind]")].map((path) => {
      const start = path.getPointAtLength(0);
      const end = path.getPointAtLength(path.getTotalLength());
      return {
        row: Number(path.dataset.graphRow),
        from: Number(path.dataset.graphFrom),
        to: Number(path.dataset.graphTo),
        kind: path.dataset.graphKind ?? "",
        color: path.dataset.graphColor ?? "",
        start: { x: start.x, y: start.y },
        end: { x: end.x, y: end.y },
        stroke: getComputedStyle(path).stroke,
        dashed: path.getAttribute("stroke-dasharray"),
      };
    });
    const dots = markers.map((marker, index) => {
      const dot = marker.querySelector<SVGCircleElement>('[data-graph-dot="true"]');
      const row = rows[index]?.getBoundingClientRect();
      return {
        lane: Number(marker.dataset.lane),
        head: marker.dataset.head ?? null,
        upstream: marker.dataset.upstream ?? null,
        cx: dot === null ? Number.NaN : Number(dot.getAttribute("cx")),
        cy: dot === null ? Number.NaN : Number(dot.getAttribute("cy")),
        rowCenter: row === undefined ? Number.NaN : row.top + row.height / 2 - svgBox.top,
        fill: dot === null ? "" : getComputedStyle(dot).fill,
        color: dot?.dataset.graphColor ?? null,
      };
    });

    const describeHit = (element: Element | null): string | null => {
      if (element === null) return null;
      const testId = element.getAttribute("data-testid");
      return `${element.tagName.toLowerCase()}${testId ? `[data-testid="${testId}"]` : ""}`;
    };
    const hitChainOf = (element: Element | null): string[] => {
      const chain: string[] = [];
      let current: Element | null = element;
      while (current !== null) {
        const testId = current.getAttribute("data-testid");
        chain.push(`${current.tagName.toLowerCase()}${testId ? `[data-testid="${testId}"]` : ""}`);
        if (current === block) break;
        current = current.parentElement;
      }
      return chain;
    };
    let gutterPoint: Element | null = null;
    let probe: { x: number; y: number } | null = null;
    let probeError: string | null = null;
    if (buttonRect === null) {
      probeError = "no fully visible probe button";
    } else {
      const left = Math.max(svgBox.left, buttonRect.left, scrollerRect.left);
      const right = Math.min(svgBox.right, buttonRect.right, scrollerRect.right);
      const top = Math.max(buttonRect.top, scrollerRect.top, headerBottom);
      const bottom = Math.min(buttonRect.bottom, scrollerRect.bottom);
      if (!(right > left) || !(bottom > top)) {
        probeError = `empty gutter/button/scroller intersection ${JSON.stringify({ left, right, top, bottom })}`;
      } else {
        const point = { x: (left + right) / 2, y: (top + bottom) / 2 };
        const insideButton =
          point.x >= buttonRect.left &&
          point.x <= buttonRect.right &&
          point.y >= buttonRect.top &&
          point.y <= buttonRect.bottom;
        if (!insideButton) {
          probeError = `probe ${JSON.stringify(point)} outside button ${JSON.stringify(buttonRect)}`;
        } else {
          probe = point;
          gutterPoint = document.elementFromPoint(point.x, point.y);
        }
      }
    }

    return {
      width: Number(svg.getAttribute("width")),
      height: Number(svg.getAttribute("height")),
      rowCount: rows.length,
      rowHeight: buttonRect?.height ?? 0,
      pointerEvents: getComputedStyle(svg).pointerEvents,
      paths,
      dots,
      // Strict: only the commit button or a descendant owns the gutter. An
      // <li> hit means the probe left the button; keep it a failure and let the
      // geometry dump explain it. Accepting it would require click-through proof.
      hitInsideRow:
        gutterPoint !== null && probeButton !== null
          ? gutterPoint === probeButton || probeButton.contains(gutterPoint)
          : false,
      hitElement: describeHit(gutterPoint),
      probe,
      probeError,
      buttonRect,
      rowRect: maybeRectOf(probeRow),
      headerRect: maybeRectOf(header),
      scrollerRect,
      svgRect: rectOf(svg),
      hitChain: hitChainOf(gutterPoint),
    };
  });
}

/**
 * Dismiss floating toasts before probing the rail's geometry.
 *
 * Sonner's bottom-right toast <ol> can cover the lower Commit History block
 * on compact windows; it is a transient notification, not part of the rail.
 */
async function dismissToasts(app: FakeApp): Promise<void> {
  // Sonner auto-dismisses after a few seconds; clicking is racy because the
  // toast animates and can detach while Playwright waits for stability.
  await expect(app.window.getByRole("button", { name: "Close toast" })).toHaveCount(0, {
    timeout: 15_000,
  });
}

/**
 * Proves the pointer-transparent graph gutter reaches the commit row.
 *
 * `elementFromPoint` is the strict structural check. On some Windows runners
 * an unrelated overlay can appear in its hit chain even when the same geometry
 * is clickable, so a foreign hit falls back to functional proof: a real pointer
 * click at the probe must open a commit diff dialog, then close cleanly.
 */
async function expectGraphGutterClickable(
  app: FakeApp,
  reading: GraphReading | null,
): Promise<void> {
  expect(reading).not.toBeNull();
  expect(reading!.probeError, `probeError ${JSON.stringify(reading!.probeError)}`).toBeNull();
  expect(reading!.probe, `probe ${JSON.stringify(reading!.probe)}`).not.toBeNull();
  if (reading!.hitInsideRow) return;
  const point = reading!.probe!;
  await app.window.mouse.click(point.x, point.y);
  await expect(app.window.getByTestId("diff-dialog")).toBeVisible({ timeout: 20_000 });
  await expect(app.window.getByText("Commit", { exact: true }).first()).toBeVisible();
  await app.window.getByRole("button", { name: "Close diff" }).click();
  await expect(app.window.getByTestId("diff-dialog")).toHaveCount(0);
}

/**
 * Waits until a diff has actually rendered inside the dialog.
 *
 * Closing while the read is still in flight is not safe: the dialog is mounted
 * while loading, and the late result would reopen it over the list.
 */
async function waitForDiffContent(window: Page): Promise<void> {
  await expect(
    window
      .locator(
        '[data-testid^="diff-file-"], [data-testid="diff-empty"], ' +
          '[data-testid^="binary-"], [data-testid="diff-too-large"]',
      )
      .first(),
  ).toBeVisible({ timeout: 20_000 });
}

/**
 * Escape belongs to the dialog only once its focus scope has mounted. The
 * content text can be in the DOM one effect earlier, and a key pressed in that
 * gap is silently lost. Wait for focus to land inside, then press it.
 */
async function waitForDiffDialogFocus(window: Page): Promise<void> {
  await expect
    .poll(
      () =>
        window.evaluate(() =>
          Boolean(document.activeElement?.closest('[data-testid="diff-dialog"]')),
        ),
      { timeout: 10_000 },
    )
    .toBe(true);
}

/**
 * The geometry of every completed interval, as a stable string. Rows above the
 * last loaded row must not change when the next page is appended.
 */
function completedGeometry(reading: GraphReading, beforeLastRow: number): string[] {
  return reading.paths
    .filter((path) => path.row < beforeLastRow)
    .map(
      (path) =>
        `${path.row}:${path.from}:${path.to}:${path.kind}:${path.color}:${path.stroke}:` +
        `${path.start.x},${path.start.y}-${path.end.x},${path.end.y}`,
    );
}

/**
 * Seeds a repository whose first graph page carries a real merge.
 *
 * Older trunk first, so the merge and both of its branches sit on page one
 * (where the fan-out and join can be measured) while older commits stay beyond
 * the Load more cursor. Two side branches merged in one octopus at the tip also
 * guarantee a fan-out that keeps running, not only an immediate join, plus a
 * configured upstream that resolves locally (no network).
 */
function seedGraphRepo(dir: string): void {
  for (let index = 0; index < 31; index += 1) {
    git(dir, ["commit", "--allow-empty", "-m", `chore: page ${index}`]);
  }
  git(dir, ["checkout", "-b", "side"]);
  writeFileSync(join(dir, "side.txt"), "side\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "feat: side work"]);
  git(dir, ["checkout", "main"]);
  git(dir, ["checkout", "-b", "other"]);
  git(dir, ["commit", "--allow-empty", "-m", "feat: other work"]);
  git(dir, ["checkout", "main"]);
  writeFileSync(join(dir, "main.txt"), "main\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "feat: main work"]);
  git(dir, ["merge", "--no-ff", "side", "other", "-m", "merge: side and other"]);
  git(dir, ["remote", "add", "origin", "https://example.invalid/repo.git"]);
  git(dir, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
  git(dir, ["config", "branch.main.remote", "origin"]);
  git(dir, ["config", "branch.main.merge", "refs/heads/main"]);
}

/** Runs git in the project with the env a CI box needs (no prompts, no hooks). */
function git(projectDir: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd: projectDir,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "E2E",
      GIT_AUTHOR_EMAIL: "e2e@example.com",
      GIT_COMMITTER_NAME: "E2E",
      GIT_COMMITTER_EMAIL: "e2e@example.com",
    },
  });
}

/**
 * Runs git and keeps a non-zero exit (a conflicted merge is an expected one).
 * A command that could not run at all (missing binary, spawn failure) is not a
 * git failure and is re-thrown, so `code !== 0` always means git ran.
 */
function gitTry(
  projectDir: string,
  args: readonly string[],
): { code: number; stdout: string; stderr: string } {
  try {
    return { code: 0, stdout: git(projectDir, args), stderr: "" };
  } catch (error) {
    const failure = error as { status?: number; stdout?: string; stderr?: string };
    if (typeof failure.status !== "number") throw error;
    return {
      code: failure.status,
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? "",
    };
  }
}

/**
 * Performs the expected conflicting merge and proves it really conflicted:
 * git ran and failed with a CONFLICT, `MERGE_HEAD` exists and the index has
 * unmerged stages. A spawn failure or an unrelated git error cannot pass.
 */
function conflictingMerge(projectDir: string): void {
  const result = gitTry(projectDir, ["merge", "side"]);
  expect(result.code).not.toBe(0);
  expect(result.stdout).toMatch(/CONFLICT/);
  expect(existsSync(join(projectDir, ".git", "MERGE_HEAD"))).toBe(true);
  expect(git(projectDir, ["ls-files", "-u"]).trim().length).toBeGreaterThan(0);
}

interface RepoBytes {
  head: string;
  headRef: string;
  refs: string;
  index: string | null;
  mergeHead: string | null;
  mergeMsg: string | null;
  unmerged: string;
  worktreeReadme: string | null;
}

/**
 * The raw repository bytes an app read must never change: HEAD/ref identity,
 * the index and operation-marker files byte-for-byte, the unmerged stages and
 * the work-tree file (whose conflict markers must survive too).
 */
function repoBytes(projectDir: string): RepoBytes {
  const gitDir = join(projectDir, ".git");
  const rawOrNull = (path: string): string | null =>
    existsSync(path) ? readFileSync(path).toString("base64") : null;
  return {
    head: git(projectDir, ["rev-parse", "HEAD"]).trim(),
    headRef: git(projectDir, ["rev-parse", "--symbolic-full-name", "HEAD"]).trim(),
    refs: git(projectDir, ["for-each-ref", "--format=%(refname) %(objectname)"]),
    index: rawOrNull(join(gitDir, "index")),
    mergeHead: rawOrNull(join(gitDir, "MERGE_HEAD")),
    mergeMsg: rawOrNull(join(gitDir, "MERGE_MSG")),
    unmerged: git(projectDir, ["ls-files", "-u"]),
    worktreeReadme: rawOrNull(join(projectDir, "README.md")),
  };
}

/** Turns the seeded project into a repository with one commit. */
function initRepo(projectDir: string): void {
  git(projectDir, ["init", "-b", "main"]);
  git(projectDir, ["config", "user.name", "E2E"]);
  git(projectDir, ["config", "user.email", "e2e@example.com"]);
  git(projectDir, ["config", "commit.gpgsign", "false"]);
  // The fixture writes LF; a Windows git default would otherwise rewrite it and
  // make the "unchanged" assertions lie.
  git(projectDir, ["config", "core.autocrlf", "false"]);
  git(projectDir, ["add", "-A"]);
  git(projectDir, ["commit", "-m", "chore: seed"]);
}

/**
 * Opens the panel on one menu.
 *
 * The strip is always mounted now, so there is no "Panel" button to click and no
 * section header to expand — but clicking the *active* entry collapses the panel,
 * so the helper reads `aria-expanded` first and only clicks when it must.
 */
async function openRail(current: FakeApp, menu: "source-control" | "checkpoints"): Promise<void> {
  const entry = current.window.getByTestId(`rail-menu-${menu}`);
  await expect(entry).toBeVisible({ timeout: 15_000 });
  if ((await entry.getAttribute("aria-expanded")) !== "true") await entry.click();
  await expect(current.window.getByTestId("rail-panel")).toBeVisible({ timeout: 15_000 });
}

test.describe("source control", () => {
  test.skip(!gitAvailable, "git is not on PATH; the source-control E2E skips");

  test("@smoke stages, commits and shows a file edited outside the app", async () => {
    app = await launchFakeApp();
    initRepo(app.projectDir);

    await app.window
      .getByRole("button", { name: /new session/i })
      .first()
      .click();
    await expect(app.window.getByLabel("Prompt", { exact: true })).toBeVisible({ timeout: 30_000 });

    // The header no longer carries a Panel button (it used to be gated on the
    // Office bridge, so it came and went); the strip is the entry point.
    await expect(app.window.getByRole("button", { name: /^panel$/i })).toHaveCount(0);
    await expect(app.window.getByTestId("rail-strip")).toBeVisible({ timeout: 15_000 });
    // The two unconditional menus are always offered, whatever Office is doing.
    // (Whether Documents appears depends on a real bridge answering on this
    // machine's port, so that rule is pinned by `right-rail.test.tsx` instead.)
    await expect(app.window.getByTestId("rail-menu-source-control")).toBeVisible();
    await expect(app.window.getByTestId("rail-menu-checkpoints")).toBeVisible();

    await openRail(app, "source-control");

    // The body is three blocks with their own scrollers, not one column.
    for (const id of ["source-control-block", "changes-block", "history-block"]) {
      await expect(app.window.getByTestId(id)).toBeVisible({ timeout: 15_000 });
    }

    // Edit a file *outside* the app: the poll must notice it, not a UI event.
    writeFileSync(join(app.projectDir, "README.md"), "# E2E project\n\nan outside edit\n", "utf8");
    const row = app.window.getByTestId("change-row-README.md");
    await expect(row).toBeVisible({ timeout: 20_000 });

    // Stage it, then commit through the rail's own box. Writes run directly:
    // there is no session-wide consent dialog to answer.
    await row.getByRole("button", { name: /^stage /i }).click();
    await expect(app.window.getByRole("button", { name: /allow and continue/i })).toHaveCount(0);
    // The file moved from the Changes group into Staged Changes.
    await expect(
      app.window.getByTestId("changes-group-staged").getByTestId("change-row-README.md"),
    ).toBeVisible({ timeout: 15_000 });

    // The commit box now also carries two `aria-label`s that mention the message
    // ("Generate commit message", "Commit message model"), so the textarea is
    // addressed by role and exact name instead of a loose label regex.
    const message = app.window.getByRole("textbox", { name: "Commit message", exact: true });
    await message.fill("feat: an outside edit");
    await app.window
      .getByRole("button", { name: /commit (all|staged)|^commit$/i })
      .first()
      .click();

    // The real repository has the commit, with the message byte-exact.
    await expect
      .poll(() => git(app!.projectDir, ["log", "-1", "--format=%B"]).trim(), { timeout: 20_000 })
      .toBe("feat: an outside edit");

    // And it is in History, which reads the log rather than the earlier snapshot.
    // History is the bottom block of the already-open Source Control panel, with
    // its own scroller — so it is visible without re-opening the rail.
    await expect(
      app.window
        .getByTestId("history-block")
        .getByText(/an outside edit/)
        .first(),
    ).toBeVisible({ timeout: 20_000 });
  });

  test("draws the graph, tracks HEAD/upstream and pages through every branch", async () => {
    app = await launchFakeApp();
    const dir = app.projectDir;
    initRepo(dir);

    seedGraphRepo(dir);

    await app.window
      .getByRole("button", { name: /new session/i })
      .first()
      .click();
    await expect(app.window.getByLabel("Prompt", { exact: true })).toBeVisible({ timeout: 30_000 });
    await openRail(app, "source-control");

    const history = app.window.getByTestId("history-block");
    await expect(app.window.getByTestId("history-tracking")).toHaveText("main → origin/main", {
      timeout: 20_000,
    });
    await expect(history.locator('[data-testid^="commit-graph-"]').first()).toBeVisible({
      timeout: 20_000,
    });

    const rows = history.locator('button[data-testid^="commit-"]');
    const total = Number(git(dir, ["rev-list", "--count", "--branches"]).trim());
    expect(total).toBe(36);
    await expect(rows).toHaveCount(30, { timeout: 20_000 });
    const firstPage = await rows.evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("data-testid")),
    );

    // The graph is one pointer-transparent SVG for the whole list, sized by the
    // shared row pitch, with a stable data contract on every path and marker.
    await dismissToasts(app);
    await app.window.mouse.move(0, 0);
    const graphBox = await readGraph(history);
    await expectGraphGutterClickable(app, graphBox);
    expect(graphBox).not.toBeNull();
    const pageOne = graphBox!;
    expect(pageOne.pointerEvents).toBe("none");
    expect(pageOne.rowCount).toBe(30);
    expect(pageOne.rowHeight).toBe(24);
    expect(pageOne.width).toBe(35);
    expect(pageOne.height).toBe(pageOne.rowCount * 24);
    expect(pageOne.paths.length).toBeGreaterThan(0);
    expect(pageOne.paths.some((path) => path.kind === "fanout")).toBe(true);
    expect(pageOne.paths.some((path) => path.kind === "join")).toBe(true);
    expect(pageOne.paths.some((path) => path.kind === "lane")).toBe(true);

    // Endpoints sit on the advertised lane centres and row centres, and a
    // straight lane keeps one x for the whole interval.
    for (const path of pageOne.paths) {
      expect(Math.abs(path.start.x - (4 + path.from * 7))).toBeLessThan(0.5);
      expect(Math.abs(path.end.x - (4 + path.to * 7))).toBeLessThan(0.5);
      expect(Math.abs(path.start.y - (path.row * 24 + 12))).toBeLessThan(0.5);
      const endY = path.kind === "tail" ? (path.row + 1) * 24 : path.row * 24 + 36;
      expect(Math.abs(path.end.y - endY)).toBeLessThan(0.5);
      if (path.kind === "lane") expect(path.start.x).toBe(path.end.x);
      if (path.kind === "tail" || path.kind === "overflow") expect(path.dashed).not.toBeNull();
    }

    // Dots sit on the same lane centre and the same row centre as the row.
    expect(pageOne.dots).toHaveLength(30);
    for (const dot of pageOne.dots) {
      expect(Math.abs(dot.cx - (4 + dot.lane * 7))).toBeLessThan(0.5);
      expect(Math.abs(dot.cy - dot.rowCenter)).toBeLessThan(1);
    }

    // Each lane colour is one resolved theme colour, and two lanes differ.
    const strokeByColor = new Map<string, string>();
    for (const path of pageOne.paths) {
      const known = strokeByColor.get(path.color);
      if (known === undefined) strokeByColor.set(path.color, path.stroke);
      else expect(path.stroke).toBe(known);
    }
    expect(strokeByColor.get("0")).not.toBe(strokeByColor.get("1"));
    const laneOneDot = pageOne.dots.find((dot) => dot.color === "1");
    expect(laneOneDot?.fill).toBe(strokeByColor.get("1"));

    // The gutter is a hit-test hole: the row button still owns every pointer.
    await expectGraphGutterClickable(app, pageOne);

    // Completed geometry and colours must survive appending the next page.
    const beforeAppend = completedGeometry(pageOne, pageOne.rowCount - 1);

    await history.getByRole("button", { name: "Load 30 more" }).click();
    await expect(rows).toHaveCount(total, { timeout: 20_000 });
    const allRows = await rows.evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("data-testid")),
    );
    expect(new Set(allRows).size).toBe(allRows.length);
    expect(allRows.slice(0, 30)).toEqual(firstPage);
    await expect(history.getByText("feat: other work").first()).toBeVisible({
      timeout: 20_000,
    });

    // Intervals completed before the append are unchanged; only the old bottom
    // tails resolved into full intervals.
    const appended = await readGraph(history);
    expect(appended).not.toBeNull();
    expect(appended!.rowCount).toBe(total);
    expect(completedGeometry(appended!, pageOne.rowCount - 1)).toEqual(beforeAppend);

    // A ref-only change reaches the renderer through the existing poll and
    // reloads the graph: the tag was not in the first page's decorations, and
    // the reset is announced instead of silently dropping the older pages.
    // Loading another page scrolls the block to the bottom, so wait for the
    // decoration to exist first and only then scroll the header into view.
    // Polling is suspended for an unfocused window, and a previous test's
    // shutdown can leave this one in the background: focus it before waiting
    // for the ref poll to deliver the new tag.
    await app.window.bringToFront();
    git(dir, ["tag", "v2"]);
    await expect(history.getByTestId("commit-ref-v2")).toHaveCount(1, { timeout: 30_000 });
    await history.evaluate((element) => element.scrollTo({ top: 0 }));
    await expect(history.getByTestId("commit-ref-v2")).toBeVisible();
    await expect(app.window.getByTestId("history-restarted")).toBeVisible();

    // No horizontal overflow at the default width, the 200 px floor and the
    // 560 px ceiling; the keyboard still opens a commit at the floor.
    const overflowAt = async (): Promise<boolean> =>
      history.evaluate((element) => element.scrollWidth <= element.clientWidth + 1);
    expect(await overflowAt()).toBe(true);

    const resize = app.window.getByTestId("right-rail-resize");
    await resize.focus();
    for (let step = 0; step < 6; step += 1) await resize.press("ArrowRight");
    await expect(resize).toHaveAttribute("aria-valuenow", "200");
    expect(await overflowAt()).toBe(true);
    await rows.first().focus();
    await app.window.keyboard.press("Enter");
    await expect(app.window.getByTestId("diff-dialog")).toBeVisible({ timeout: 20_000 });
    await waitForDiffContent(app.window);
    await waitForDiffDialogFocus(app.window);
    // The dialog's own close button is deterministic; Escape can be consumed by
    // the editor inside the dialog.
    await app.window.getByRole("button", { name: "Close diff" }).click();
    await expect(app.window.getByTestId("diff-dialog")).toHaveCount(0);

    for (let step = 0; step < 18; step += 1) await resize.press("ArrowLeft");
    await expect(resize).toHaveAttribute("aria-valuenow", "560");
    expect(await overflowAt()).toBe(true);

    // Back to the default width, where the keyboard must open a commit too.
    for (let step = 0; step < 12; step += 1) await resize.press("ArrowRight");
    await expect(resize).toHaveAttribute("aria-valuenow", "320");
    await rows.first().focus();
    await app.window.keyboard.press("Enter");
    await expect(app.window.getByTestId("diff-dialog")).toBeVisible({ timeout: 20_000 });
    await waitForDiffContent(app.window);
    await waitForDiffDialogFocus(app.window);
    await app.window.getByRole("button", { name: "Close diff" }).click();
    await expect(app.window.getByTestId("diff-dialog")).toHaveCount(0);
  });

  test("truncates a long configured upstream", async () => {
    app = await launchFakeApp();
    initRepo(app.projectDir);
    // A second commit gives the tip row a neighbour, and a local + remote
    // refpair plus a tag saturate the row's decoration budget.
    git(app.projectDir, ["commit", "--allow-empty", "-m", "feat: second"]);
    const upstreamLeaf = `feature/${"very-long-upstream-".repeat(6)}tip`;
    git(app.projectDir, ["remote", "add", "origin", "https://example.invalid/repo.git"]);
    git(app.projectDir, ["update-ref", `refs/heads/${upstreamLeaf}`, "HEAD"]);
    git(app.projectDir, ["update-ref", `refs/remotes/origin/${upstreamLeaf}`, "HEAD"]);
    git(app.projectDir, ["tag", "v9"]);
    git(app.projectDir, ["config", "branch.main.remote", "origin"]);
    git(app.projectDir, ["config", "branch.main.merge", `refs/heads/${upstreamLeaf}`]);

    await app.window
      .getByRole("button", { name: /new session/i })
      .first()
      .click();
    await expect(app.window.getByLabel("Prompt", { exact: true })).toBeVisible({ timeout: 30_000 });
    await openRail(app, "source-control");

    const history = app.window.getByTestId("history-block");
    await expect(app.window.getByTestId("history-tracking")).toContainText(upstreamLeaf, {
      timeout: 20_000,
    });
    const badge = app.window.getByTestId("commit-upstream-label");
    await expect(badge).toBeVisible({ timeout: 20_000 });
    await expect(app.window.getByTestId("commit-upstream-text")).toContainText(
      `↑ origin/${upstreamLeaf}`,
    );

    // Real layout: the badge (and its text) must stay inside the fixed 24 px
    // row and the row must stay inside the History scroller.
    const measure = () =>
      history.evaluate((block) => {
        const badgeElement = block.querySelector<HTMLElement>(
          '[data-testid="commit-upstream-label"]',
        );
        const textElement = block.querySelector<HTMLElement>(
          '[data-testid="commit-upstream-text"]',
        );
        const rowElement = badgeElement?.closest("button") ?? null;
        if (!badgeElement || !textElement || !rowElement) return null;
        const row = rowElement.getBoundingClientRect();
        const badgeBox = badgeElement.getBoundingClientRect();
        const style = getComputedStyle(textElement);
        return {
          row: { left: row.left, right: row.right, top: row.top, bottom: row.bottom },
          badge: {
            left: badgeBox.left,
            right: badgeBox.right,
            top: badgeBox.top,
            bottom: badgeBox.bottom,
          },
          textClientWidth: textElement.clientWidth,
          textScrollWidth: textElement.scrollWidth,
          whiteSpace: style.whiteSpace,
          textOverflow: style.textOverflow,
          overflowX: block.scrollWidth - block.clientWidth,
        };
      });

    const expectContained = (reading: NonNullable<Awaited<ReturnType<typeof measure>>>) => {
      expect(reading.badge.top).toBeGreaterThanOrEqual(reading.row.top - 0.5);
      expect(reading.badge.bottom).toBeLessThanOrEqual(reading.row.bottom + 0.5);
      expect(reading.badge.left).toBeGreaterThanOrEqual(reading.row.left - 0.5);
      expect(reading.badge.right).toBeLessThanOrEqual(reading.row.right + 0.5);
      expect(reading.overflowX).toBeLessThanOrEqual(1);
    };

    const atDefault = await measure();
    expect(atDefault).not.toBeNull();
    expectContained(atDefault!);

    // The 200 px floor is where the badge used to wrap over its neighbours.
    const resize = app.window.getByTestId("right-rail-resize");
    await resize.focus();
    for (let step = 0; step < 6; step += 1) await resize.press("ArrowRight");
    await expect(resize).toHaveAttribute("aria-valuenow", "200");
    const atFloor = await measure();
    expect(atFloor).not.toBeNull();
    expectContained(atFloor!);
    expect(atFloor!.textClientWidth).toBeGreaterThan(0);
    expect(atFloor!.textScrollWidth).toBeGreaterThan(atFloor!.textClientWidth);
    expect(atFloor!.whiteSpace).toBe("nowrap");
    expect(atFloor!.textOverflow).toBe("ellipsis");

    // The graph still assumes one 24 px pitch per row, with dots on row centres.
    const graph = await readGraph(history);
    expect(graph).not.toBeNull();
    expect(graph!.rowHeight).toBe(24);
    expect(graph!.height).toBe(graph!.rowCount * 24);
    for (const dot of graph!.dots) expect(Math.abs(dot.cy - dot.rowCenter)).toBeLessThan(1);

    for (let step = 0; step < 18; step += 1) await resize.press("ArrowLeft");
    await expect(resize).toHaveAttribute("aria-valuenow", "560");
    const atCeiling = await measure();
    expect(atCeiling).not.toBeNull();
    expectContained(atCeiling!);
  });

  test("shows the live project branch with the rail collapsed", async () => {
    app = await launchFakeApp({ launch: { windowSize: { width: 960, height: 600 } } });
    initRepo(app.projectDir);
    const longBranch = `feature/${"very-long-project-branch-".repeat(5)}tip`;

    await expect(app.window.getByTestId("status-project")).toHaveAttribute(
      "title",
      app.projectDir,
      { timeout: 30_000 },
    );
    // The default rail preference is closed: no panel body, only the strip.
    await expect(app.window.getByTestId("rail-panel")).toHaveCount(0);
    await expect(app.window.getByTestId("rail-strip")).toBeVisible();

    const branch = app.window.getByTestId("status-branch");
    await expect(branch).toBeVisible({ timeout: 30_000 });
    await expect(branch).toHaveAttribute("title", "main");

    // A checkout outside the app reaches the bar through the shared watch and
    // poll alone: nothing is refreshed or opened by the test.
    git(app.projectDir, ["checkout", "-b", longBranch]);
    await expect(branch).toHaveAttribute("title", longBranch, { timeout: 30_000 });
    await expect(branch).toContainText(longBranch);

    const reading = await app.window.evaluate(() => {
      const footer = document.querySelector<HTMLElement>('[data-testid="status-bar"]');
      const path = document.querySelector<HTMLElement>('[data-testid="status-project"]');
      const group = document.querySelector<HTMLElement>('[data-testid="status-branch"]');
      const text = document.querySelector<HTMLElement>('[data-testid="status-branch-text"]');
      const zoom = document.querySelector<HTMLElement>('[data-testid="status-zoom"]');
      const bell = document.querySelector<HTMLElement>(
        'footer button[aria-label^="Notifications"]',
      );
      if (!footer || !path || !group || !text || !zoom || !bell) return null;
      const rect = (element: Element) => element.getBoundingClientRect();
      const hit = (element: HTMLElement) => {
        const box = rect(element);
        const found = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return found !== null && element.contains(found);
      };
      const style = getComputedStyle(text);
      return {
        pathRight: rect(path).right,
        groupLeft: rect(group).left,
        groupRight: rect(group).right,
        zoomLeft: rect(zoom).left,
        footerOverflow: footer.scrollWidth - footer.clientWidth,
        textClientWidth: text.clientWidth,
        textScrollWidth: text.scrollWidth,
        textOverflow: style.textOverflow,
        whiteSpace: style.whiteSpace,
        zoomHit: hit(zoom),
        bellHit: hit(bell),
      };
    });
    expect(reading).not.toBeNull();
    expect(reading!.pathRight).toBeLessThanOrEqual(reading!.groupLeft + 0.5);
    expect(reading!.groupRight).toBeLessThanOrEqual(reading!.zoomLeft + 0.5);
    expect(reading!.footerOverflow).toBeLessThanOrEqual(1);
    expect(reading!.textClientWidth).toBeGreaterThan(0);
    expect(reading!.textScrollWidth).toBeGreaterThan(reading!.textClientWidth);
    expect(reading!.textOverflow).toBe("ellipsis");
    expect(reading!.whiteSpace).toBe("nowrap");
    expect(reading!.zoomHit).toBe(true);
    expect(reading!.bellHit).toBe(true);
  });

  test("resolves graph lane colours from the active light theme", async () => {
    app = await launchFakeApp({ settings: { theme: "light" } });
    initRepo(app.projectDir);
    seedGraphRepo(app.projectDir);

    await app.window
      .getByRole("button", { name: /new session/i })
      .first()
      .click();
    await expect(app.window.getByLabel("Prompt", { exact: true })).toBeVisible({ timeout: 30_000 });
    await openRail(app, "source-control");
    await expect(app.window.locator("html")).toHaveAttribute("data-theme", "light", {
      timeout: 20_000,
    });

    const history = app.window.getByTestId("history-block");
    await expect(history.getByTestId("commit-graph")).toBeVisible({ timeout: 20_000 });
    await dismissToasts(app);
    await app.window.mouse.move(0, 0);
    const reading = await readGraph(history);

    // Every drawn lane resolves the light token for its slot.
    const tokens = await app.window.evaluate(() => {
      const resolve = (name: string): string => {
        const probe = document.createElement("span");
        probe.style.color = `var(${name})`;
        document.body.appendChild(probe);
        const value = getComputedStyle(probe).color;
        probe.remove();
        return value;
      };
      return {
        lanes: [1, 2, 3, 4].map((index) => resolve(`--color-graph-lane-${index}`)),
        accent: resolve("--color-accent"),
        info: resolve("--color-info"),
      };
    });
    expect(new Set(tokens.lanes).size).toBe(4);
    // Lane hues must stay clear of the HEAD fill and the upstream ring.
    expect(tokens.lanes).not.toContain(tokens.accent);
    expect(tokens.lanes).not.toContain(tokens.info);

    const strokeByColor = new Map<string, string>();
    for (const path of reading!.paths) {
      const known = strokeByColor.get(path.color);
      if (known === undefined) strokeByColor.set(path.color, path.stroke);
      else expect(path.stroke).toBe(known);
    }
    for (const [color, stroke] of strokeByColor) {
      if (color === "neutral") continue;
      expect(stroke).toBe(tokens.lanes[Number(color)]);
    }
    await expectGraphGutterClickable(app, reading);
  });

  test("offers the AI commit controls and opens the model picker", async () => {
    app = await launchFakeApp();
    initRepo(app.projectDir);
    writeFileSync(
      join(app.projectDir, "README.md"),
      "# E2E project\n\nstaged for a message\n",
      "utf8",
    );

    await app.window
      .getByRole("button", { name: /new session/i })
      .first()
      .click();
    await expect(app.window.getByLabel("Prompt", { exact: true })).toBeVisible({ timeout: 30_000 });
    await openRail(app, "source-control");

    // The two controls sit inside the commit box: the sparkle generates, the
    // chevron picks the model. Neither is the commit button. This test never
    // clicks the sparkle — a generation would contact a provider, and the E2E
    // deliberately stays offline. The "stage first" warning and a real
    // generation are pinned by `rail-commit-ai.test.tsx` instead.
    const generate = app.window.getByTestId("commit-generate");
    const model = app.window.getByTestId("commit-model");
    await expect(generate).toBeVisible({ timeout: 15_000 });
    await expect(model).toBeVisible();
    await expect(generate).toHaveAttribute("aria-label", "Generate commit message");
    await expect(model).toHaveAttribute("aria-expanded", "false");

    // Opening the picker reads the catalogue (`text.models`) and nothing else.
    // A host with no catalogue still renders the list *and* an error line, so
    // the assertion is on the menu, not on a model row.
    await model.click();
    const menu = app.window.getByTestId("commit-model-menu");
    await expect(menu).toBeVisible({ timeout: 15_000 });
    await expect(app.window.getByTestId("commit-model-list")).toBeVisible();
    await expect(model).toHaveAttribute("aria-expanded", "true");

    // The menu's one network action is the search-box refresh icon — present
    // regardless of what the catalogue answered, and never clicked here (offline). A
    // The Default row is invariant whether the fake catalogue is empty or
    // populated; provider grouping and empty/error states are pinned by
    // `rail-commit-ai.test.tsx`.
    const refresh = app.window.getByRole("button", { name: "Refresh models" });
    await expect(refresh).toBeVisible();
    await expect(refresh).toHaveText("");
    await expect(
      app.window.getByTestId("commit-model-search").getByTestId("commit-model-refresh"),
    ).toBeVisible();
    await expect(
      app.window.getByTestId("commit-model-list").getByTestId("commit-model-refresh"),
    ).toHaveCount(0);
    await expect(app.window.getByTestId("commit-model-default")).toBeVisible();

    // Escape closes it and hands focus back to the chevron.
    await app.window.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(model).toBeFocused();
  });

  test("collapses a change group and drags a block splitter", async () => {
    app = await launchFakeApp();
    initRepo(app.projectDir);
    writeFileSync(join(app.projectDir, "README.md"), "# E2E project\n\nchanged\n", "utf8");

    await app.window
      .getByRole("button", { name: /new session/i })
      .first()
      .click();
    await expect(app.window.getByLabel("Prompt", { exact: true })).toBeVisible({ timeout: 30_000 });
    await openRail(app, "source-control");

    await expect(app.window.getByTestId("change-row-README.md")).toBeVisible({ timeout: 20_000 });

    // Collapsing `Changes` hides its rows but keeps the header and the count.
    await app.window.getByTestId("changes-group-toggle-changed").click();
    await expect(app.window.getByTestId("change-row-README.md")).toHaveCount(0);
    await expect(app.window.getByTestId("changes-group-changed")).toBeVisible();

    // Re-expanding restores them (the fold is a preference, not a one-way trip).
    await app.window.getByTestId("changes-group-toggle-changed").click();
    await expect(app.window.getByTestId("change-row-README.md")).toBeVisible();

    // Dragging the top splitter changes the block heights. jsdom cannot do this
    // and a unit test cannot either, so it is asserted here via geometry.
    const top = app.window.getByTestId("source-control-block");
    const before = await top.boundingBox();
    const splitter = app.window.getByTestId("rail-splitter-top");
    expect(before).not.toBeNull();

    // The handle is a 1 px line with a ±4 px hit area, and the blocks follow the
    // pointer *before* release (2026-10-31 UI plan): `BlockSplitter` keeps the
    // preview in React state and a pointermove is a continuous-priority update,
    // so poll for the commit instead of reading `boundingBox()` in the same task.
    let grown = false;
    for (let attempt = 0; attempt < 2 && !grown; attempt += 1) {
      const handle = await splitter.boundingBox();
      expect(handle).not.toBeNull();
      const x = handle!.x + handle!.width / 2;
      const y = handle!.y + handle!.height / 2;
      await app.window.mouse.move(x, y);
      await app.window.mouse.down();
      try {
        await app.window.mouse.move(x, y + 80, { steps: 8 });
        await expect
          .poll(async () => (await top.boundingBox())?.height ?? 0, { timeout: 4_000 })
          .toBeGreaterThan(before!.height)
          .catch(() => undefined);
        grown = ((await top.boundingBox())?.height ?? 0) > before!.height;
      } finally {
        await app.window.mouse.up();
      }
    }

    if (!grown) {
      // The hosted Windows desktop does not deliver the synthetic pointer drag to
      // the 1 px handle (a click lands, the pointermove never reaches it — the
      // 2026-11-15 run failed all retries with the height unchanged). Resize the
      // same boundary through its keyboard contract instead: one handler, one
      // persisted write, and the geometry assertion still runs. Pointer capture,
      // the in-flight preview and the clamp are pinned by
      // `tests/renderer/block-splitter.test.tsx`, which jsdom can drive directly.
      await splitter.focus();
      await app.window.keyboard.press("ArrowDown");
      await app.window.keyboard.press("ArrowDown");
      await expect
        .poll(async () => (await top.boundingBox())?.height ?? 0, { timeout: 4_000 })
        .toBeGreaterThan(before!.height);
      grown = ((await top.boundingBox())?.height ?? 0) > before!.height;
    }
    expect(grown).toBe(true);

    const after = await top.boundingBox();
    expect(after).not.toBeNull();
    // Grow only (the drag is downward), and never past the panel.
    expect(after!.height).toBeGreaterThan(before!.height);
  });

  test("permanently deletes a confirmed nested untracked file and restores tracked edits", async () => {
    app = await launchFakeApp();
    initRepo(app.projectDir);
    const tracked = join(app.projectDir, "README.md");
    const trackedOriginal = readFileSync(tracked, "utf8");
    writeFileSync(tracked, "# E2E project\n\ntracked edit\n", "utf8");
    const target = join(app.projectDir, "tooling", "check-artifact.mjs");
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, "temporary\n", "utf8");
    const ignored = join(app.projectDir, "ignored.txt");
    const gitignore = join(app.projectDir, ".gitignore");
    writeFileSync(ignored, "keep\n", "utf8");
    writeFileSync(gitignore, "ignored.txt\n", "utf8");
    const unrelated = join(app.projectDir, "unrelated.txt");
    writeFileSync(unrelated, "keep\n", "utf8");

    await app.window
      .getByRole("button", { name: /new session/i })
      .first()
      .click();
    await expect(app.window.getByLabel("Prompt", { exact: true })).toBeVisible({ timeout: 30_000 });
    await openRail(app, "source-control");

    const trackedRow = app.window.getByTestId("change-row-README.md");
    await expect(trackedRow).toBeVisible({ timeout: 20_000 });
    await trackedRow.getByRole("button", { name: "Discard changes in README.md" }).click();
    const trackedDialog = app.window.getByTestId("confirm-dialog");
    await trackedDialog.getByRole("button", { name: "Discard changes", exact: true }).click();
    await expect.poll(() => readFileSync(tracked, "utf8")).toBe(trackedOriginal);
    // Wait for the tracked action's snapshot refresh before opening another
    // confirmation; a newer snapshot intentionally invalidates older dialogs.
    await expect(trackedRow).toHaveCount(0, { timeout: 20_000 });

    const row = app.window.getByTestId("change-row-tooling/check-artifact.mjs");
    await expect(row).toBeVisible({ timeout: 20_000 });
    await row
      .getByRole("button", { name: "Discard changes in tooling/check-artifact.mjs" })
      .click();

    const dialog = app.window.getByTestId("confirm-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Permanently delete tooling/check-artifact.mjs?");
    await expect(dialog).toContainText(/not be moved to the OS trash/i);
    await dialog.getByRole("button", { name: "Delete permanently" }).click();
    await expect.poll(() => existsSync(target), { timeout: 15_000 }).toBe(false);

    // A narrow clean must not remove unrelated untracked or ignored files.
    expect(existsSync(ignored)).toBe(true);
    expect(existsSync(gitignore)).toBe(true);
    expect(existsSync(unrelated)).toBe(true);
    expect(readFileSync(tracked, "utf8")).toBe(trackedOriginal);
    await expect(app.window.getByRole("button", { name: /allow and continue/i })).toHaveCount(0);
  });

  test("lists, diffs and stages a file inside a brand-new folder", async () => {
    app = await launchFakeApp();
    initRepo(app.projectDir);

    await app.window
      .getByRole("button", { name: /new session/i })
      .first()
      .click();
    await expect(app.window.getByLabel("Prompt", { exact: true })).toBeVisible({ timeout: 30_000 });
    await openRail(app, "source-control");

    // Create the folder *after* the rail has settled, so the poll is what finds
    // it — exactly the "agent created a new module" case.
    mkdirSync(join(app.projectDir, "feature", "new"), { recursive: true });
    writeFileSync(join(app.projectDir, "feature", "new", "deep.ts"), "export const deep = 1;\n");

    const row = app.window.getByTestId("change-row-feature/new/deep.ts");
    await expect(row).toBeVisible({ timeout: 20_000 });
    await expect(row.getByTestId("status-feature/new/deep.ts")).toHaveText("U");

    // The count is derived from the same sanitized list, so it must include the
    // new file. Compare against the rendered rows (the seeded project also has
    // a `.pi/` directory, so an absolute number would be environment-dependent).
    const rendered = await app.window.locator('[data-testid^="change-row-"]').count();
    await expect(app.window.getByTestId("changes-count")).toHaveText(String(rendered));

    // The untracked diff is the whole file, and it offers no hunk staging.
    await app.window.getByTestId("change-path-feature/new/deep.ts").click();
    const diff = app.window.getByTestId("diff-file-feature/new/deep.ts");
    await expect(diff).toBeVisible({ timeout: 15_000 });
    await expect(diff).toContainText("export const deep = 1;");
    await expect(app.window.getByRole("button", { name: /stage hunk/i })).toHaveCount(0);
    await app.window.getByRole("button", { name: "Close diff" }).click();

    // Stage and commit through the rail, then verify the real repository.
    await app.window.getByRole("button", { name: "Stage feature/new/deep.ts" }).click();
    await expect(
      app.window.getByTestId("changes-group-staged").getByTestId("change-row-feature/new/deep.ts"),
    ).toBeVisible({ timeout: 15_000 });

    await app.window
      .getByRole("textbox", { name: "Commit message", exact: true })
      .fill("feat: add the deep module");
    await app.window
      .getByRole("button", { name: /commit (all|staged)|^commit$/i })
      .first()
      .click();

    await expect
      .poll(() => git(app!.projectDir, ["log", "-1", "--format=%B"]).trim(), { timeout: 20_000 })
      .toBe("feat: add the deep module");
    expect(git(app.projectDir, ["ls-files", "--error-unmatch", "feature/new/deep.ts"])).toContain(
      "feature/new/deep.ts",
    );
  });

  test("reads a conflicted merge without mutating it and recovers in the open panel", async () => {
    app = await launchFakeApp();
    initRepo(app.projectDir);

    // One regular file, committed before the operation: its later edit is an
    // ordinary work-tree diff that must stay readable *beside* the conflict.
    writeFileSync(join(app.projectDir, "notes.txt"), "one\n", "utf8");
    git(app.projectDir, ["add", "notes.txt"]);
    git(app.projectDir, ["commit", "-m", "chore: notes"]);

    // A real conflicting merge, with both sides moving README.
    git(app.projectDir, ["checkout", "-b", "side"]);
    writeFileSync(join(app.projectDir, "README.md"), "# E2E project\n\nside\n", "utf8");
    git(app.projectDir, ["commit", "-am", "feat: side"]);
    git(app.projectDir, ["checkout", "main"]);
    writeFileSync(join(app.projectDir, "README.md"), "# E2E project\n\nmain\n", "utf8");
    git(app.projectDir, ["commit", "-am", "feat: main"]);
    conflictingMerge(app.projectDir);
    // An unrelated work-tree edit, not part of the merge.
    writeFileSync(join(app.projectDir, "notes.txt"), "two\n", "utf8");
    // The repository exactly as the conflict left it, before the app opens the
    // panel: raw index/MERGE_HEAD bytes, HEAD/refs and the work-tree markers.
    const pristine = repoBytes(app.projectDir);
    expect(pristine.mergeHead).not.toBeNull();
    expect(pristine.unmerged.trim().length).toBeGreaterThan(0);
    expect(Buffer.from(pristine.worktreeReadme ?? "", "base64").toString("utf8")).toContain(
      "<<<<<<<",
    );

    await app.window
      .getByRole("button", { name: /new session/i })
      .first()
      .click();
    await expect(app.window.getByLabel("Prompt", { exact: true })).toBeVisible({ timeout: 30_000 });
    // Creating the session must not have touched the repository either.
    const beforeOpen = repoBytes(app.projectDir);
    expect(beforeOpen).toEqual(pristine);
    await openRail(app, "source-control");

    // The branch is still named, the operation is explained in one sentence,
    // and the old "Git is busy"/unavailable placeholder is gone.
    await expect(app.window.getByTestId("git-branch")).toContainText("main", { timeout: 20_000 });
    const notice = app.window.getByTestId("git-operation-notice");
    await expect(notice).toBeVisible({ timeout: 20_000 });
    await expect(notice).toHaveAttribute("role", "status");
    await expect(notice).toContainText(/merge in progress/i);
    await expect(notice).toContainText(/read-only until you finish or abort it in a terminal/i);
    await expect(app.window.getByText(/git is busy/i)).toHaveCount(0);
    await expect(app.window.getByTestId("changes-empty")).toHaveCount(0);
    await expect(app.window.getByTestId("history-empty")).toHaveCount(0);

    // One conflict row (grouped, not duplicated into staged/changed) and the
    // ordinary change are both readable.
    const conflicts = app.window.getByTestId("changes-group-conflicts");
    await expect(conflicts).toBeVisible({ timeout: 20_000 });
    const conflictRow = conflicts.getByTestId("change-row-README.md");
    await expect(conflictRow).toBeVisible();
    // The conflict row carries the conflict tone (`!`), not the untracked `U`.
    await expect(app.window.getByTestId("status-README.md")).toHaveText("!");
    await expect(app.window.getByTestId("status-README.md")).toHaveAttribute("title", "conflicted");
    const regularRow = app.window.getByTestId("change-row-notes.txt");
    await expect(regularRow).toBeVisible();
    const rendered = await app.window.locator('[data-testid^="change-row-"]').count();
    expect(rendered).toBeGreaterThanOrEqual(2);
    await expect(app.window.getByTestId("changes-count")).toHaveText(String(rendered));

    // Actual history, read while the merge is paused.
    const history = app.window.getByTestId("history-block");
    await expect(history.getByText(/chore: seed/).first()).toBeVisible({ timeout: 20_000 });
    await expect(history.getByText(/chore: notes/).first()).toBeVisible();
    await expect(history.getByText(/feat: main/).first()).toBeVisible();

    // Every write entry point the rail offers is disabled: row stage, the
    // deliberate conflict stage, sync, and the commit button's aria state.
    await expect(regularRow.getByRole("button", { name: "Stage notes.txt" })).toBeDisabled();
    await expect(
      conflictRow.getByRole("button", { name: "Stage conflict in README.md" }),
    ).toBeDisabled();
    await expect(app.window.getByRole("button", { name: /^fetch/i })).toBeDisabled();
    // The tooltip proves the *operation* is why sync is blocked, not a missing
    // remote or an absent upstream.
    await expect(app.window.getByRole("button", { name: /^fetch/i })).toHaveAttribute(
      "title",
      /read-only until you finish or abort/i,
    );
    await expect(app.window.getByRole("button", { name: /^pull/i })).toBeDisabled();
    await expect(app.window.getByRole("button", { name: /^push/i })).toBeDisabled();
    await expect(
      app.window.getByRole("button", { name: /commit (all|staged)|^commit$/i }).first(),
    ).toHaveAttribute("aria-disabled", "true");

    // App reads must not touch the index, HEAD, refs or the marker. `beforeOpen`
    // was captured before the panel opened; compare raw bytes after the reads.

    // A regular file diff alongside the conflict.
    await app.window.getByTestId("change-path-notes.txt").click();
    const regularDiff = app.window.getByTestId("diff-file-notes.txt");
    await expect(regularDiff).toBeVisible({ timeout: 15_000 });
    await expect(regularDiff).toContainText("two");
    await expect(app.window.getByRole("button", { name: /stage hunk/i })).toHaveCount(0);
    await app.window.getByRole("button", { name: "Close diff" }).click();

    // The targeted conflict is a typed notice, never a fake unified patch.
    await app.window.getByTestId("change-path-README.md").click();
    const conflictNotice = app.window.getByTestId("diff-conflicts");
    await expect(conflictNotice).toBeVisible({ timeout: 15_000 });
    await expect(conflictNotice).toContainText(/unresolved conflicts/i);
    await expect(conflictNotice).toContainText(/editor or a terminal/i);
    await expect(app.window.getByTestId("diff-conflict-paths")).toContainText("README.md");
    await expect(app.window.getByRole("button", { name: /stage hunk/i })).toHaveCount(0);
    await app.window.getByRole("button", { name: "Close diff" }).click();

    // Byte-for-byte: the index, MERGE_HEAD/MERGE_MSG, HEAD/refs, unmerged stages
    // and the work-tree conflict markers all survive status, history and diffs.
    expect(repoBytes(app.projectDir)).toEqual(beforeOpen);
    expect(readFileSync(join(app.projectDir, "README.md"), "utf8")).toContain("<<<<<<<");

    // Finish it outside the app; the *same open panel* must recover through its
    // watched poll, with no restart and no click.
    git(app.projectDir, ["merge", "--abort"]);
    await expect(notice).toHaveCount(0, { timeout: 30_000 });
    await expect(conflicts).toHaveCount(0, { timeout: 30_000 });
    await expect(regularRow).toBeVisible();
    await expect(app.window.getByTestId("git-branch")).toContainText("main");

    // Re-enter the same conflict externally, then prove the panel's own Refresh
    // control — not the 5 s poll — is what observes it. Stop main's poll for this
    // folder through the product's own watch IPC, so with polling genuinely off
    // only the panel's Refresh control can make the change visible.
    await app.window.evaluate(
      (projectPath) =>
        (
          window as unknown as {
            pi: { git: { watch: (path: string, enabled: boolean) => Promise<boolean> } };
          }
        ).pi.git.watch(projectPath, false),
      app.projectDir,
    );
    // Longer than one poll interval: a stopped poll cannot deliver anything.
    await app.window.waitForTimeout(6_000);
    conflictingMerge(app.projectDir);
    await app.window.waitForTimeout(6_000);
    await expect(notice).toHaveCount(0);
    await expect(conflicts).toHaveCount(0);
    await app.window.getByRole("button", { name: "Refresh changes" }).click();
    await expect(notice).toBeVisible({ timeout: 15_000 });
    await expect(conflicts).toBeVisible({ timeout: 15_000 });

    // And a manual refresh observes the second recovery as well.
    git(app.projectDir, ["merge", "--abort"]);
    await app.window.getByRole("button", { name: "Refresh changes" }).click();
    await expect(notice).toHaveCount(0, { timeout: 15_000 });
    await expect(conflicts).toHaveCount(0, { timeout: 15_000 });

    // Writes are enabled again in the same panel: the ordinary stage reaches
    // the real index.
    await regularRow.getByRole("button", { name: "Stage notes.txt" }).click();
    await expect(
      app.window.getByTestId("changes-group-staged").getByTestId("change-row-notes.txt"),
    ).toBeVisible({ timeout: 15_000 });
    expect(git(app.projectDir, ["diff", "--cached", "--name-only"]).trim()).toBe("notes.txt");
  });
});

test.describe("folder checkpoints", () => {
  test.skip(!gitAvailable, "checkpoints need git; the E2E skips without it");

  test("@smoke snapshots, previews, restores and undoes", async () => {
    app = await launchFakeApp();
    const notes = join(app.projectDir, "notes.txt");
    writeFileSync(notes, "first version\n", "utf8");

    await app.window
      .getByRole("button", { name: /new session/i })
      .first()
      .click();
    await expect(app.window.getByLabel("Prompt", { exact: true })).toBeVisible({ timeout: 30_000 });
    await openRail(app, "checkpoints");

    await app.window.getByTestId("checkpoint-create").click();
    await expect(app.window.getByTestId("checkpoint-detail").first()).toBeVisible({
      timeout: 20_000,
    });

    // Mutate the folder, then restore the checkpoint.
    writeFileSync(notes, "second version\n", "utf8");
    await app.window
      .getByTestId(/checkpoint-restore-/)
      .first()
      .click();
    const dialog = app.window.getByTestId("restore-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("notes.txt");
    await app.window.getByTestId("restore-confirm").click();

    await expect
      .poll(() => readFileSync(notes, "utf8"), { timeout: 20_000 })
      .toBe("first version\n");

    // Undo restores the pre-restore snapshot, so the second edit is back.
    await app.window.getByTestId("checkpoint-undo").click();
    await expect
      .poll(() => readFileSync(notes, "utf8"), { timeout: 20_000 })
      .toBe("second version\n");
  });

  test("works in a folder with no repository at all", async () => {
    // Deliberately *not* `initRepo`: this is the Office-folder case.
    app = await launchFakeApp();
    const doc = join(app.projectDir, "Report.docx");
    writeFileSync(doc, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00, 0x01]));

    await app.window
      .getByRole("button", { name: /new session/i })
      .first()
      .click();
    await expect(app.window.getByLabel("Prompt", { exact: true })).toBeVisible({ timeout: 30_000 });
    await openRail(app, "checkpoints");

    await app.window.getByTestId("checkpoint-create").click();
    await expect(app.window.getByTestId("checkpoint-detail").first()).toBeVisible({
      timeout: 20_000,
    });

    // The project's own folder stays untouched: checkpoints never create a `.git`.
    expect(existsSync(join(app.projectDir, ".git"))).toBe(false);
    expect(readFileSync(doc).length).toBe(7);
  });
});

test.describe("git missing (R1)", () => {
  test("states the disabled surfaces explicitly, never a silent failure", async () => {
    // A PATH with only the bare system directory plus the Node that runs this
    // spec: CI never fetches the gitignored `resources/runtime`, so the app's
    // system-Node fallback is what spawns the host. The Node install directory
    // does not contain git, so git really is absent here.
    const nodeDir = dirname(process.execPath);
    const emptyPath =
      process.platform === "win32"
        ? ["C:\\Windows\\System32", nodeDir].join(delimiter)
        : [nodeDir, "/usr/bin"].join(delimiter);
    app = await launchFakeApp({ launch: { env: { PATH: emptyPath } } });

    await app.window
      .getByRole("button", { name: /new session/i })
      .first()
      .click();
    await expect(app.window.getByLabel("Prompt", { exact: true })).toBeVisible({ timeout: 30_000 });
    await openRail(app, "checkpoints");

    // The explicit state, with its instruction — not an empty timeline.
    const unavailable = app.window.getByTestId("checkpoints-unavailable");
    await expect(unavailable).toBeVisible({ timeout: 30_000 });
    await expect(unavailable).toContainText(/git/i);
    await expect(app.window.getByText(/not bundled/i)).toBeVisible();
  });
});
