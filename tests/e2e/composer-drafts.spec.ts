import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

import { removeTempDirs } from "./fixtures/app";
import { launchFakeApp, type FakeApp } from "./fixtures/fake-app";

/**
 * Per-tab prompt and commit drafts, through the real window (2026-12-05
 * per-tab composer plan, step 7).
 *
 * This is the acceptance case the unit tests cannot cover: two real Git
 * repositories, three real session tabs (two in one repo, one in the other), the
 * real rail, a real commit and a real fake-provider turn. It seeds the *second*
 * repo's tab as active while the *first* repo is the selected project, which is
 * the mismatch window the rail must not paper over with a project fallback.
 *
 * Ownership, the mismatch rule, the project fallback and transient remounts are
 * pinned where they are deterministic instead of here:
 *  - `tests/renderer/source-control-panel.test.tsx` — web/empty-cwd/non-session
 *    buckets, the unresolved-selection and mismatch windows, identity reset on
 *    owner switch, and the submitted-message CAS.
 *  - `tests/renderer/commit-draft.test.ts` — every tab kind's owner, the
 *    project-only fallback, close pruning, and that nothing is persisted.
 *  - `tests/renderer/project-rail.test.tsx` — rail collapse and menu-switch
 *    remounts, and the panel with no folder at all.
 *  - `tests/renderer/composer.test.tsx` — grid-pane focus reassignment, stale
 *    completions and per-tab caret restoration.
 *
 * The one check that needs a browser beyond the app's own UI is the async
 * safety of a real Git write: the test waits for the rail to name the destination
 * project before touching the box, so no fixed sleep races automatic project
 * following.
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
let repoA: string | undefined;
let repoB: string | undefined;

test.afterEach(async () => {
  const launched = app;
  app = undefined;
  if (launched) {
    await launched.shutdown();
    removeTempDirs(launched.paths);
  }
  for (const dir of [repoA, repoB]) {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
  repoA = undefined;
  repoB = undefined;
});

/** Runs git in a scratch repository with the env a CI box needs. */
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
 * Creates a real repository with one changed tracked file.
 *
 * The subject under test is the composer, not the graph, so one seed commit plus
 * an uncommitted edit is enough for the rail's changes list and for the
 * stage-then-commit path. Local identity avoids the first-run identity dialog.
 */
function seedRepo(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `pi-desktop-drafts-${label}-`));
  writeFileSync(join(dir, "README.md"), `# ${label}\n`, "utf8");
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.name", "E2E"]);
  git(dir, ["config", "user.email", "e2e@example.com"]);
  git(dir, ["config", "commit.gpgsign", "false"]);
  git(dir, ["config", "core.autocrlf", "false"]);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "chore: seed"]);
  writeFileSync(join(dir, "README.md"), `# ${label}\n\nworking tree edit\n`, "utf8");
  return dir;
}

interface SeededTab {
  id: string;
  kind: "session";
  cwd: string;
  title: string;
  sessionFile: null;
  status: "stopped";
  createdAt: number;
  lastActiveAt: number;
  model: null;
}

function seedTab(id: string, cwd: string, title: string, createdAt: number): SeededTab {
  return {
    id,
    kind: "session",
    cwd,
    title,
    sessionFile: null,
    status: "stopped",
    createdAt,
    lastActiveAt: createdAt,
    model: null,
  };
}

/** Opens (or leaves open) the Source Control menu body. */
async function openSourceControl(window: Page): Promise<void> {
  const entry = window.getByTestId("rail-menu-source-control");
  await expect(entry).toBeVisible({ timeout: 15_000 });
  if ((await entry.getAttribute("aria-expanded")) !== "true") await entry.click();
  await expect(window.getByTestId("rail-panel")).toBeVisible({ timeout: 15_000 });
}

/** Waits until the rail names exactly this folder, i.e. project following settled. */
async function expectRailScope(window: Page, folder: string): Promise<void> {
  await expect(window.getByTestId("rail-scope-folder")).toHaveText(basename(folder), {
    timeout: 20_000,
  });
}

/** The rail's one commit textarea (the box is the only owner-rendered composer). */
function commitMessage(window: Page) {
  return window.getByRole("textbox", { name: "Commit message", exact: true });
}

/** A tab chip's accessible tab button, addressed by its seeded id. */
function tab(window: Page, id: string) {
  return window.getByTestId(`tab-${id}`).getByRole("tab");
}

function prompt(window: Page) {
  return window.getByRole("textbox", { name: "Prompt", exact: true });
}

/** The JSON body's last user turn, as plain text (string or text-part array). */
function lastUserText(body: Record<string, unknown>): string {
  const messages = body.messages;
  if (!Array.isArray(messages)) return "";
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index] as { role?: unknown; content?: unknown } | undefined;
    if (message?.role !== "user") continue;
    const content = message.content;
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content
      .map((part) => {
        if (!part || typeof part !== "object") return "";
        const text = (part as { text?: unknown }).text;
        return typeof text === "string" ? text : "";
      })
      .join("");
  }
  return "";
}

/** The ordinary prompt drafts the renderer has persisted (not commit drafts). */
function savedDrafts(userDataDir: string): Record<string, string> {
  const path = join(userDataDir, "app-state.json");
  if (!existsSync(path)) return {};
  try {
    const state = JSON.parse(readFileSync(path, "utf8")) as {
      prefs?: { drafts?: Record<string, string> };
    };
    return state.prefs?.drafts ?? {};
  } catch {
    return {};
  }
}

test.describe("per-tab composer drafts", () => {
  test.skip(!gitAvailable, "git is not on PATH; the composer-drafts E2E skips");

  test("@smoke isolates prompt and commit drafts across tabs and repositories", async () => {
    repoA = seedRepo("repo-a");
    repoB = seedRepo("repo-b");

    const promptA1 = "A1 draft line one\nA1 second line";
    const promptA2 = "A2 draft line one\nA2 second line";
    const promptB1 = "B1 draft line one\nB1 second line";
    const commitA1 = "A1 commit line one\n\nA1 commit body";
    const commitA2 = "A2 commit line one\nA2 commit body";
    const commitB1 = "B1 commit line one\nB1 commit body";

    app = await launchFakeApp({
      projectDir: repoA,
      appState: {
        projects: [
          { path: repoA, name: "repo-a", addedAt: 1, lastOpenedAt: 2 },
          { path: repoB, name: "repo-b", addedAt: 2, lastOpenedAt: 1 },
        ],
        // The rail is project-first: project A is selected while B's tab is active.
        activeProject: repoA,
        tabs: [
          seedTab("tab-a1", repoA, "A one", 1),
          seedTab("tab-a2", repoA, "A two", 2),
          seedTab("tab-b1", repoB, "B one", 3),
        ],
        activeTabId: "tab-b1",
      },
    });
    const window = app.window;

    // ---- The mismatch window: A's Git data, no commit box. -------------------
    await openSourceControl(window);
    await expect(window.getByTestId("tab-tab-b1").getByRole("tab")).toHaveAttribute(
      "aria-selected",
      "true",
      { timeout: 30_000 },
    );
    await expectRailScope(window, repoA);
    // The rest of the panel is A's: wait for the real branch row and changed file,
    // so "no box" cannot be a still-loading panel.
    await expect(window.getByTestId("git-branch")).toContainText("main", { timeout: 30_000 });
    await expect(window.getByTestId("change-row-README.md")).toBeVisible({ timeout: 30_000 });
    await expect(window.getByTestId("source-control-block")).toBeVisible();
    await expect(window.getByTestId("changes-block")).toBeVisible();
    await expect(window.getByTestId("history-block")).toBeVisible();
    await expect(window.getByTestId("commit-box")).toHaveCount(0);

    // ---- Resolve the mismatch by selecting B's project, then type there. -----
    await window
      .getByTestId("project-repo-b")
      .getByRole("button", { name: "repo-b", exact: true })
      .click();
    await expectRailScope(window, repoB);
    await expect(window.getByTestId("commit-box")).toBeVisible({ timeout: 30_000 });
    await expect(prompt(window)).toHaveValue("");
    await expect(commitMessage(window)).toHaveValue("");
    await prompt(window).fill(promptB1);
    await commitMessage(window).fill(commitB1);

    // ---- A1: its own composer and commit draft. ------------------------------
    await tab(window, "tab-a1").click();
    await expect(prompt(window)).toBeVisible({ timeout: 30_000 });
    await expectRailScope(window, repoA);
    await expect(window.getByTestId("commit-box")).toBeVisible({ timeout: 30_000 });
    await expect(prompt(window)).toHaveValue("");
    await expect(commitMessage(window)).toHaveValue("");
    await prompt(window).fill(promptA1);
    await commitMessage(window).fill(commitA1);

    // ---- A2: a different owner in the same repo. -----------------------------
    await tab(window, "tab-a2").click();
    await expect(prompt(window)).toBeVisible({ timeout: 30_000 });
    await expect(window.getByTestId("commit-box")).toBeVisible({ timeout: 30_000 });
    await expect(prompt(window)).toHaveValue("");
    await expect(commitMessage(window)).toHaveValue("");
    await prompt(window).fill(promptA2);
    await commitMessage(window).fill(commitA2);

    // ---- Grid: both panes keep their own drafts through the remount. --------
    await app.menuCommand("grid-two");
    await expect(window.getByTestId("pane-grid")).toHaveAttribute("data-layout", "two");
    await window.getByTestId("pane-picker-0").click();
    await window.getByTestId("pane-pick-tab-a1").click();
    await expect(
      window.getByTestId("pane-0").getByRole("textbox", { name: "Prompt", exact: true }),
    ).toHaveValue(promptA1, { timeout: 30_000 });
    await window.getByTestId("pane-picker-1").click();
    await window.getByTestId("pane-pick-tab-a2").click();
    await expect(
      window.getByTestId("pane-1").getByRole("textbox", { name: "Prompt", exact: true }),
    ).toHaveValue(promptA2, { timeout: 30_000 });

    // Solo shows the active tab; the pane remount changes nothing.
    await app.menuCommand("grid-single");
    await expect(window.getByTestId("pane-grid")).toHaveCount(0);
    await expect(prompt(window)).toHaveValue(promptA2);

    // ---- Return to B by keyboard: exact restoration before the send. --------
    await app.menuCommand("next-tab");
    await expect(tab(window, "tab-b1")).toHaveAttribute("aria-selected", "true", {
      timeout: 15_000,
    });
    // Selecting a tab selects its project. Wait for the rail to follow before
    // touching the box, instead of sleeping on the transition.
    await expectRailScope(window, repoB);
    await expect(window.getByTestId("commit-box")).toBeVisible({ timeout: 30_000 });
    await expect(prompt(window)).toHaveValue(promptB1);
    await expect(commitMessage(window)).toHaveValue(commitB1);

    // ---- One real fake-provider send: exact payload, other drafts intact. ---
    app.provider.enqueue({ kind: "text", text: "B reply" });
    await prompt(window).press("Enter");
    await expect.poll(() => app!.provider.requests.length, { timeout: 30_000 }).toBeGreaterThan(0);
    const request = app.provider.requests.at(-1);
    expect(lastUserText(request?.body ?? {})).toBe(promptB1);
    const bodyText = JSON.stringify(request?.body ?? {});
    expect(bodyText).not.toContain("A1 draft line one");
    expect(bodyText).not.toContain("A2 draft line one");
    await expect(prompt(window)).toHaveValue("", { timeout: 30_000 });
    // The commit draft is the unsent work and survives the prompt send.
    await expect(commitMessage(window)).toHaveValue(commitB1);

    // ---- One real commit at A, from A1's captured destination. --------------
    await tab(window, "tab-a1").click();
    await expectRailScope(window, repoA);
    await expect(window.getByTestId("commit-box")).toBeVisible({ timeout: 30_000 });
    await expect(prompt(window)).toHaveValue(promptA1);
    await expect(commitMessage(window)).toHaveValue(commitA1);
    await window
      .getByTestId("commit-box")
      .getByRole("button", { name: /stage all and commit|^commit$/i })
      .click();
    await expect
      .poll(() => git(repoA!, ["log", "-1", "--format=%B"]).trim(), { timeout: 20_000 })
      .toBe(commitA1);
    // The committed message belongs to the commit, not the next one.
    await expect(commitMessage(window)).toHaveValue("", { timeout: 20_000 });

    // A2's and B1's drafts are untouched by A1's commit.
    await tab(window, "tab-a2").click();
    await expectRailScope(window, repoA);
    await expect(window.getByTestId("commit-box")).toBeVisible({ timeout: 20_000 });
    await expect(prompt(window)).toHaveValue(promptA2);
    await expect(commitMessage(window)).toHaveValue(commitA2);
    await app.menuCommand("next-tab");
    await expect(tab(window, "tab-b1")).toHaveAttribute("aria-selected", "true", {
      timeout: 15_000,
    });
    await expectRailScope(window, repoB);
    await expect(window.getByTestId("commit-box")).toBeVisible({ timeout: 20_000 });
    await expect(prompt(window)).toHaveValue("");
    await expect(commitMessage(window)).toHaveValue(commitB1);

    // ---- Close/reopen: a fresh tab has no inherited commit draft. ------------
    await tab(window, "tab-a2").click();
    await app.menuCommand("close-session");
    await expect(window.getByTestId("tab-tab-a2")).toHaveCount(0, { timeout: 20_000 });
    await expectRailScope(window, repoA);
    await window
      .getByTestId("session-tab-strip")
      .getByRole("button", { name: "New session" })
      .click();
    await expect(window.getByTestId("session-tab-strip").getByRole("tab")).toHaveCount(3, {
      timeout: 30_000,
    });
    await expect(prompt(window)).toBeVisible({ timeout: 30_000 });
    await expect(window.getByTestId("commit-box")).toBeVisible({ timeout: 30_000 });
    await expect(prompt(window)).toHaveValue("");
    await expect(commitMessage(window)).toHaveValue("");

    // ---- Rail collapse and menu switch keep the unsent message. -------------
    await commitMessage(window).fill("collapse-proof");
    await window.getByTestId("rail-menu-source-control").click();
    await expect(window.getByTestId("rail-panel")).toHaveCount(0);
    await window.getByTestId("rail-menu-source-control").click();
    await expect(window.getByTestId("rail-panel")).toBeVisible({ timeout: 15_000 });
    await expect(commitMessage(window)).toHaveValue("collapse-proof");
    await window.getByTestId("rail-menu-checkpoints").click();
    await expect(commitMessage(window)).toHaveCount(0);
    await window.getByTestId("rail-menu-source-control").click();
    await expect(commitMessage(window)).toHaveValue("collapse-proof");

    // ---- Relaunch: prompt text is durable; commit drafts are renderer-only. --
    await expect
      .poll(() => savedDrafts(app!.paths.userDataDir)["tab-a1"], { timeout: 20_000 })
      .toBe(promptA1);
    await app.relaunch();
    const relaunched = app.window;
    await expect(relaunched.getByTestId("session-tab-strip")).toBeVisible({ timeout: 30_000 });

    await relaunched.getByTestId("tab-tab-a1").getByRole("tab").click();
    await expect(relaunched.getByLabel("Prompt", { exact: true })).toHaveValue(promptA1, {
      timeout: 30_000,
    });
    await openSourceControl(relaunched);
    await expectRailScope(relaunched, repoA);
    await expect(relaunched.getByTestId("commit-box")).toBeVisible({ timeout: 30_000 });
    await expect(
      relaunched.getByRole("textbox", { name: "Commit message", exact: true }),
    ).toHaveValue("");

    // B1's prompt was sent, so it comes back empty; its unsent commit draft is
    // deliberately gone after the restart. Clicking the tab also selects its
    // project, so wait for the rail to follow rather than racing it.
    await relaunched.getByTestId("tab-tab-b1").getByRole("tab").click();
    await expectRailScope(relaunched, repoB);
    await expect(relaunched.getByTestId("commit-box")).toBeVisible({ timeout: 30_000 });
    await expect(relaunched.getByRole("textbox", { name: "Prompt", exact: true })).toHaveValue("");
    await expect(
      relaunched.getByRole("textbox", { name: "Commit message", exact: true }),
    ).toHaveValue("");
  });
});
