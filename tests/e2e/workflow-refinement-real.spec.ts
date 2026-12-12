import { expect, test } from "@playwright/test";

import { launchFakeApp, type FakeApp } from "./fixtures/fake-app";

/**
 * Real-Workflow refinement on a fresh session (prompt-refinement follow-up).
 *
 * Unlike `composer-refinement.spec.ts`, this spec does **not** install the
 * generic fixture publisher. It launches the actual staged `@dieulc/workflow`
 * artifact registered as `builtin:workflow`, so it exercises the real
 * contribution lifecycle:
 *
 *   - the reported bug was that a brand-new session published every Workflow
 *     contribution except the refine control, so `/prompt` looked like a no-op;
 *   - the fix creates the composer adapter during `session_start`, before the
 *     probe publishes.
 *
 * Both tests therefore start from a FRESH session and never invoke
 * `/prompt-refine` or arm anything first.
 */

const HOST_ENV = {
  // Never inherit a harness/app override: this spec must negotiate with the
  // repo-built host and the repo-staged bundle.
  PI_DESKTOP_HOST_ENTRY: "",
  PI_DESKTOP_HOST_BUILD: "",
  PI_DESKTOP_HOST_MODE: "",
  PI_DESKTOP_HOST_ROLE: "",
  PI_DESKTOP_SESSION_ID: "",
  PI_DESKTOP_NODE: "",
  PI_DESKTOP_NPM_CLI: "",
  PI_DESKTOP_SAFE_MODE: "",
  PI_DESKTOP_WORKFLOW_BUNDLE_DIR: "",
  // The real artifact's refinement consumes the legacy composer image path.
  PI_DESKTOP_ATTACHMENTS: "0",
};

let app: FakeApp | null = null;

test.afterEach(async () => {
  if (app) {
    await app.shutdown();
    app = null;
  }
});

/** A fresh launch with the repo-staged Workflow and no extra extension. */
async function launchReal(): Promise<FakeApp> {
  const launched = await launchFakeApp({ launch: { env: HOST_ENV } });
  app = launched;
  // A brand-new session: no prior command, no toggle, no warm-up.
  const newSession = launched.window.getByRole("button", { name: /new session/i }).first();
  await expect(newSession).toBeVisible({ timeout: 60_000 });
  await newSession.click({ timeout: 60_000 });
  await expect(composerBox(launched)).toBeVisible({ timeout: 60_000 });
  return launched;
}

/** The refinement control's name also contains "prompt", so match the textbox. */
function composerBox(current: FakeApp) {
  return current.window.getByRole("textbox", { name: "Prompt" });
}

test("a fresh real-Workflow session shows the Refine button without any toggle", async () => {
  const launched = await launchReal();
  // Exactly one icon-only button inside the prompt box, bottom-right, with no
  // toggle state: Desktop has no arming step.
  const refine = launched.window.getByTestId("composer-refine");
  await expect(refine).toHaveCount(1, { timeout: 60_000 });
  await expect(refine).toBeVisible();
  await expect(refine).toHaveAccessibleName("Refine prompt");
  await expect(refine).toHaveAttribute("title", "Refine prompt");
  await expect(refine).not.toHaveAttribute("aria-pressed");
  expect(
    await refine.evaluate((node) => node.closest('[data-testid="composer-input"]') !== null),
  ).toBe(true);
  // No generic row renders the refine control or its old toggle label.
  await expect(
    launched.window.getByTestId("composer-controls").getByTestId("composer-refine"),
  ).toHaveCount(0);
  await expect(
    launched.window.getByTestId("composer-control").filter({ hasText: "Refine prompt" }),
  ).toHaveCount(0);
});

test("typing /prompt first is not a no-op: it starts a real refinement", async () => {
  const launched = await launchReal();
  const composer = composerBox(launched);
  await composer.click();
  await composer.fill("/prompt make this request clearer");

  await composer.press("Enter");

  // The regression: the draft stayed, nothing ran, and no surface appeared. The
  // fix starts the structured operation, whose live strip is the visible proof.
  // (Candidate application with the real child is proved deterministically by
  // the host suite; scripting its submit turn through this fake provider is not
  // covered here and is recorded as NOT RUN.)
  await expect(launched.window.getByTestId("composer-refinement-status")).toBeVisible({
    timeout: 60_000,
  });
  await expect(launched.window.getByTestId("composer-refinement-status")).toContainText(
    "Refining prompt…",
  );
  // Typed /prompt consumes the command line while refining; nothing is sent.
  await expect(composer).toHaveValue("");

  // Cancel: the original prompt is restored and the strip disappears.
  await launched.window.keyboard.press("Escape");
  await expect(launched.window.getByTestId("composer-refinement-status")).toBeHidden({
    timeout: 60_000,
  });
  // The deterministic fixture spec proves the typed-cancel restore; the real
  // child may already have settled by the time Escape reaches the app.
  await expect(launched.window.getByTestId("composer-operation-replace")).toHaveCount(0);
  await expect(launched.window.getByTestId("composer-operation-view-result")).toHaveCount(0);
});

test("one click on the icon starts refinement without any arming step", async () => {
  const launched = await launchReal();
  const composer = composerBox(launched);
  await composer.click();
  await composer.fill("make this request clearer");

  await launched.window.getByTestId("composer-refine").click();

  await expect(launched.window.getByTestId("composer-refinement-status")).toBeVisible({
    timeout: 60_000,
  });
  // The published toggle is never pressed: one click is the whole gesture.
  await expect(launched.window.getByTestId("composer-refine")).not.toHaveAttribute("aria-pressed");
  // The draft stays until the candidate replaces it; nothing is sent.
  await expect(composer).toHaveValue("make this request clearer");

  await launched.window.keyboard.press("Escape");
});
