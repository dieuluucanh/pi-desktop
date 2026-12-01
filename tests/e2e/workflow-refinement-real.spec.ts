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

test("a fresh real-Workflow session shows the Refine control without any toggle", async () => {
  const launched = await launchReal();
  const control = launched.window.getByTestId("composer-control").first();
  await expect(control).toBeVisible({ timeout: 60_000 });
  await expect(control).toHaveAttribute("aria-pressed", "false");
  await expect(control).toHaveAttribute("data-checked", "false");
  // `/prompt-refine` was never run: the control came from the bind itself.
  await expect(launched.window.getByTestId("composer-controls")).toBeVisible();
});

test("typing /prompt first is not a no-op: it starts a real refinement", async () => {
  const launched = await launchReal();
  const composer = composerBox(launched);
  await composer.click();
  await composer.fill("/prompt make this request clearer");

  await composer.press("Enter");

  // The regression: the draft stayed, nothing ran, and no surface appeared. The
  // fix keeps the draft but starts the structured operation, whose panel is the
  // visible proof (it is rendered only for a live/ready operation).
  await expect(launched.window.getByTestId("composer-operation-panel")).toBeVisible({
    timeout: 60_000,
  });
  // Nothing was sent to the parent agent, and the draft is preserved verbatim.
  await expect(composer).toHaveValue("/prompt make this request clearer");

  // Cancel so the run does not outlive the test.
  await launched.window.keyboard.press("Escape");
});
