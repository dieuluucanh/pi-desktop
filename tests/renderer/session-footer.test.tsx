import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  hasSessionFooterContent,
  SESSION_FOOTER_REGION_CLASS,
  SESSION_FOOTER_REGION_TEST_ID,
} from "../../src/renderer/src/session/footer-layout";
import { SessionFooter } from "../../src/renderer/src/session/SessionFooter";
import type { ContributionView } from "../../src/shared/extension-contributions-view";

/**
 * The Pi-shaped session footer (minimal-session-ui step 6).
 *
 * `ComposerFooter` used to render a bespoke facts row, a context row and a
 * derived `mode: …` chip. The replacement follows terminal Pi: pwd (branch),
 * tokens/cost/context + model • thinking, then the extension statuses. The chip
 * is gone because the composer names the mode now, and the status line is where
 * `ctx.ui.setStatus` values (pi-lens, Office bridge) live.
 */

const CONTEXT = { percent: 42, tokens: 12_345, contextWindow: 200_000 };
const USAGE = { input: 12_340, output: 4_560, cacheRead: 1000, cacheWrite: 0 };

/** The rail is content-only; all height/scrolling lives in `SessionView`'s region. */
const FOOTER_CONTENT_CLASS =
  "flex min-w-0 flex-wrap items-start gap-x-3 gap-y-0.5 text-[11px] text-ink-faint";

/** A contribution row as the model hands it to the footer (plan step 4). */
function row(id: string, text: string, extra: Partial<ContributionView> = {}): ContributionView {
  return {
    ownerId: "workflow",
    id,
    kind: "status",
    slot: "status",
    tone: "neutral",
    order: 0,
    text,
    enabled: true,
    ...extra,
  };
}

describe("SessionFooter", () => {
  it("renders the pwd, stats/context, model and status rows", () => {
    render(
      <SessionFooter
        homeDir={"C:\\Users\\me"}
        facts={{
          cwd: "C:\\Users\\me\\app",
          branch: "main",
          model: "anthropic/claude-sonnet-4",
          modelId: "claude-sonnet-4",
          thinking: "medium",
          context: CONTEXT,
          cost: 0.0432,
          usage: USAGE,
        }}
        statuses={{ "pi-lens-lsp": "LSP ✓ tsserver" }}
      />,
    );

    expect(screen.getByTestId("session-footer")).toBeInTheDocument();
    expect(screen.getByTestId("session-footer-pwd")).toHaveTextContent("~\\app (main)");
    expect(screen.getByText("↑12.3k ↓4.6k R1.0k $0.043")).toBeInTheDocument();
    expect(screen.getByTestId("session-footer-context")).toHaveTextContent("42%/200.0k");
    expect(screen.getByTestId("session-footer-model")).toHaveTextContent(
      "claude-sonnet-4 • medium",
    );
    expect(screen.getByTestId("extension-status-pi-lens-lsp")).toHaveTextContent("LSP ✓ tsserver");
  });

  it("uses the full path and model key in titles", () => {
    const cwd = "C:\\Users\\someone\\very\\deeply\\nested\\workspace\\project-folder";
    render(
      <SessionFooter
        homeDir={"C:\\Users\\me"}
        facts={{ cwd, model: "anthropic/claude-sonnet-4", modelId: "claude-sonnet-4" }}
      />,
    );

    const pwd = screen.getByTestId("session-footer-pwd");
    expect(pwd.textContent).not.toBe(cwd);
    expect(pwd).toHaveAttribute("title", cwd);
    expect(screen.getByTestId("session-footer-model")).toHaveAttribute(
      "title",
      "anthropic/claude-sonnet-4",
    );
  });

  it("puts the token/provider/auto detail in the stats row title", () => {
    render(
      <SessionFooter
        facts={{
          context: CONTEXT,
          cost: 0.01,
          usage: USAGE,
          model: "anthropic/claude",
          provider: "anthropic",
          auto: { compaction: true, retry: false },
        }}
      />,
    );

    const title = screen.getByTestId("session-footer-context").parentElement?.getAttribute("title");
    expect(title).toContain("in 12.3k");
    expect(title).toContain("out 4.6k");
    expect(title).toContain("cache r 1.0k / w 0");
    expect(title).toContain("model anthropic/claude");
    expect(title).toContain("provider anthropic");
    expect(title).toContain("auto-compaction");
    // Pi appends the marker to the context chunk.
    expect(screen.getByTestId("session-footer-context")).toHaveTextContent("(auto)");
  });

  it("marks the context tone at Pi's thresholds", () => {
    const view = render(<SessionFooter facts={{ context: { ...CONTEXT, percent: 72 } }} />);
    expect(screen.getByTestId("session-footer-context")).toHaveClass("text-warn");
    view.unmount();

    render(<SessionFooter facts={{ context: { ...CONTEXT, percent: 95 } }} />);
    expect(screen.getByTestId("session-footer-context")).toHaveClass("text-danger");
  });

  it("sorts statuses by key and keeps ANSI colour out of the text", () => {
    render(
      <SessionFooter
        facts={{}}
        statuses={{ workflow: "\x1b[33m⏸ plan\x1b[0m", autocompact: "idle" }}
      />,
    );

    const items = screen
      .getByTestId("session-footer-statuses")
      .querySelectorAll("[data-testid^='extension-status-']");
    expect([...items].map((node) => node.getAttribute("data-testid"))).toEqual([
      "extension-status-autocompact",
      "extension-status-workflow",
    ]);

    const workflow = screen.getByTestId("extension-status-workflow");
    expect(workflow.textContent).toBe("⏸ plan");
    expect(workflow.textContent).not.toContain("\x1b");
    expect(workflow.querySelector("[style]")).not.toBeNull();
    expect(workflow).toHaveAttribute("title", "Extension status: workflow\n⏸ plan");
  });

  it("shows every extension status; no key is special-cased away", () => {
    // Orchestrator step 11 removed the Workflow-specific suppression list: a
    // non-publishing extension keeps its ordinary statuses here.
    render(
      <SessionFooter
        facts={{}}
        statuses={{
          workflow: "🔍 review",
          "workflow-review": "🔍 Reviewing plan… · /review pause",
        }}
      />,
    );

    expect(screen.getByTestId("extension-status-workflow")).toHaveTextContent("🔍 review");
    expect(screen.getByTestId("extension-status-workflow-review")).toHaveTextContent(
      "🔍 Reviewing plan…",
    );
  });

  it("shows the reviewer model from the status line, separate from the parent model", () => {
    // The reviewer publishes its model on the live review line. The footer
    // renders that text verbatim; the parent model stays in its own surface.
    const reviewLine = "🔍 review · pass 2/2 · reviewer model → synthetic/hf:reviewer";
    render(
      <SessionFooter
        facts={{
          model: "anthropic/claude-sonnet-4",
          modelId: "claude-sonnet-4",
          thinking: "high",
        }}
        statuses={{ workflow: "⏸ plan", "workflow-review": reviewLine }}
      />,
    );

    expect(screen.getByTestId("extension-status-workflow-review")).toHaveTextContent(reviewLine);
    expect(screen.getByTestId("extension-status-workflow")).toHaveTextContent("⏸ plan");
    const parent = screen.getByTestId("session-footer-model");
    expect(parent).toHaveTextContent("claude-sonnet-4 • high");
    expect(parent).not.toHaveTextContent("reviewer model");
  });

  it("does not keep an otherwise empty rail alive", () => {
    const { container } = render(<SessionFooter facts={{}} statuses={{}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renders the status row even without session facts", () => {
    render(<SessionFooter facts={{}} statuses={{ "server-logs": "tailing app.log" }} />);
    expect(screen.getByTestId("session-footer-statuses")).toBeInTheDocument();
    expect(screen.getByText("tailing app.log")).toBeInTheDocument();
  });

  it("has no mode chip (the composer names the mode now)", () => {
    render(<SessionFooter facts={{ cwd: "/w" }} statuses={{ workflow: "⏸ plan" }} />);
    expect(screen.queryByTestId("composer-mode")).toBeNull();
    expect(screen.queryByText(/^mode: /i)).toBeNull();
  });

  it("renders one wrapping rail with the facts and statuses as columns", () => {
    render(
      <SessionFooter
        facts={{
          cwd: "C:\\Users\\me\\app",
          modelId: "claude-sonnet-4",
          thinking: "medium",
          context: CONTEXT,
          cost: 0.0432,
          usage: USAGE,
        }}
        statuses={{ "pi-lens-lsp": "LSP ✓ tsserver" }}
      />,
    );

    const footer = screen.getByTestId("session-footer");
    expect(footer.className).toBe(FOOTER_CONTENT_CLASS);
    expect(footer.className).toContain("flex-wrap");
    expect(footer.className).not.toContain("flex-col");
    // The old `min-h-10 max-h-24 overflow-*` rail is now content-only: the
    // bounded region is the wrapper in SessionView, not this row.
    for (const geometry of [
      "mt-1",
      "h-10",
      "max-h-10",
      "min-h-10",
      "max-h-24",
      "overflow-y-auto",
      "overflow-x-hidden",
      "overflow-x-auto",
      "px-3",
      "pb-1",
      "py-1",
      "pr-1",
      "border-t",
      "shrink-0",
    ]) {
      expect(footer.className).not.toContain(geometry);
    }
    // pwd, stats/context, statuses and model are direct columns of the rail.
    expect(screen.getByTestId("session-footer-pwd").parentElement).toBe(footer);
    expect(screen.getByTestId("session-footer-statuses").parentElement).toBe(footer);
    expect(screen.getByTestId("session-footer-model").parentElement).toBe(footer);
    expect(screen.getByTestId("extension-status-pi-lens-lsp").className).toContain("max-w-[72ch]");
    expect(screen.getByTestId("extension-status-pi-lens-lsp").className).not.toContain("truncate");
  });

  it("keeps every status in the content rail, even past the old scroll cap", () => {
    const statuses = Object.fromEntries(
      Array.from({ length: 8 }, (_, index) => [`status-${index}`, `value ${index}`]),
    );
    render(<SessionFooter facts={{}} statuses={statuses} />);
    const footer = screen.getByTestId("session-footer");
    expect(footer.className).toBe(FOOTER_CONTENT_CLASS);
    // Scrolling belongs to the region; the rail must still hand it all eight
    // statuses, unwrapped by truncation and as columns of the same row.
    const statusRow = screen.getByTestId("session-footer-statuses");
    expect(statusRow.parentElement).toBe(footer);
    expect(statusRow.className).not.toContain("truncate");
    for (let index = 0; index < 8; index += 1) {
      const status = screen.getByTestId(`extension-status-status-${index}`);
      expect(status).toBeInTheDocument();
      expect(status).toHaveTextContent(`value ${index}`);
      expect(status.parentElement).toBe(statusRow);
      expect(status.className).not.toContain("truncate");
    }
  });

  it("renders single-line widgets inline and counts them as content", () => {
    render(
      <SessionFooter
        facts={{}}
        widgets={<span data-testid="inline-widget">pi-lens compact</span>}
      />,
    );
    expect(screen.getByTestId("session-footer")).toBeInTheDocument();
    expect(screen.getByTestId("inline-widget").parentElement).toBe(
      screen.getByTestId("session-footer"),
    );
  });

  it("renders contribution rows after the extension statuses, in model order", () => {
    render(
      <SessionFooter
        facts={{}}
        statuses={{ workflow: "⏸ plan" }}
        contributionRows={[
          row("running", "child · fixing the footer", { tone: "info" }),
          row("todos", "3 of 7", {
            kind: "progress",
            slot: "progress",
            done: 3,
            total: 7,
            detail: "child progress",
          }),
          row("review", "review pending", { tone: "warning" }),
        ]}
      />,
    );

    const ids = [
      ...screen
        .getByTestId("session-footer")
        .querySelectorAll("[data-testid^='contribution-row-']"),
    ].map((node) => node.getAttribute("data-testid"));
    expect(ids).toEqual([
      "contribution-row-workflow:running",
      "contribution-row-workflow:todos",
      "contribution-row-workflow:review",
    ]);

    const status = screen.getByTestId("extension-status-workflow");
    const first = screen.getByTestId("contribution-row-workflow:running");
    expect(status.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(first).toHaveTextContent("child · fixing the footer");
    expect(first).toHaveClass("text-info");
    expect(first).toHaveAttribute("title", "child · fixing the footer");
    expect(screen.getByTestId("contribution-row-workflow:todos")).toHaveAttribute(
      "title",
      "child progress",
    );
  });

  it("renders progress counts and the stale marker", () => {
    render(
      <SessionFooter
        facts={{}}
        contributionRows={[
          row("todos", "Todos", {
            kind: "progress",
            slot: "progress",
            done: 3,
            total: 7,
            stale: true,
          }),
        ]}
      />,
    );

    const progress = screen.getByTestId("contribution-row-workflow:todos");
    expect(progress.textContent).toBe("Todos3/7 ⚠");
    expect(progress).toHaveAttribute("data-kind", "progress");
  });

  it("keeps contribution rows alive in the empty-rail guard", () => {
    const { container } = render(
      <SessionFooter facts={{}} statuses={{}} contributionRows={[row("todos", "3/7")]} />,
    );
    expect(container).not.toBeEmptyDOMElement();
    expect(screen.getByTestId("contribution-row-workflow:todos")).toHaveTextContent("3/7");
  });

  it("wraps a long contribution status instead of truncating it", () => {
    const long = "child · ".repeat(20).trim();
    render(
      <SessionFooter facts={{}} contributionRows={[row("running", long, { tone: "accent" })]} />,
    );

    const node = screen.getByTestId("contribution-row-workflow:running");
    expect(node.className).toContain("max-w-[72ch]");
    expect(node.className).toContain("break-words");
    expect(node.className).not.toContain("truncate");
    expect(node.className).toContain("text-accent");
    expect(node.textContent).toBe(long);
  });

  it("wraps a long ANSI status and keeps its colour", () => {
    const long = "plan ".repeat(30).trim();
    render(<SessionFooter facts={{}} statuses={{ workflow: `\x1b[33m${long}\x1b[0m` }} />);

    const status = screen.getByTestId("extension-status-workflow");
    expect(status.className).toContain("max-w-[72ch]");
    expect(status.className).toContain("whitespace-pre-wrap");
    expect(status.className).toContain("break-words");
    expect(status.className).not.toContain("truncate");
    expect(status.textContent).toBe(long);
    // ANSI colour survives the wrapping treatment.
    const coloured = status.querySelector("[data-ansi-line] span");
    expect(coloured).toHaveStyle({ color: "rgb(215, 175, 95)" });
  });

  it("leaves rows to the built-in rail only (a custom footer replaces it)", () => {
    // `ctx.ui.setFooter()` makes the view render the publisher's frame instead of
    // this component, so contribution rows are not injected into a custom
    // footer by design. They render here, and only here.
    render(<SessionFooter facts={{}} contributionRows={[row("todos", "3/7")]} />);
    expect(screen.getByTestId("session-footer")).toContainElement(
      screen.getByTestId("contribution-row-workflow:todos"),
    );
  });

  it("renders nothing when there is nothing to say", () => {
    const { container } = render(<SessionFooter facts={{}} contributionRows={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("session footer layout", () => {
  it("owns the stable hook and the fixed bounded region class literal", () => {
    expect(SESSION_FOOTER_REGION_TEST_ID).toBe("session-footer-region");
    expect(SESSION_FOOTER_REGION_CLASS).toBe(
      "mt-1 h-10 max-h-10 min-h-0 shrink-0 overflow-y-auto overflow-x-auto px-3 pb-1",
    );
  });

  it("keeps an idle rail empty so the 40px region is not rendered", () => {
    const emptyUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    expect(hasSessionFooterContent({})).toBe(false);
    expect(
      hasSessionFooterContent(
        { cost: 0, usage: emptyUsage, context: null, modelId: null, thinking: null },
        {},
        [],
        null,
      ),
    ).toBe(false);
    expect(hasSessionFooterContent({}, {}, [], false)).toBe(false);
  });

  it("counts each fact column the rail would render", () => {
    expect(hasSessionFooterContent({ cwd: "/work/app" })).toBe(true);
    expect(hasSessionFooterContent({ cost: 0.01 })).toBe(true);
    expect(hasSessionFooterContent({ context: CONTEXT })).toBe(true);
    expect(hasSessionFooterContent({ modelId: "claude-sonnet-4" })).toBe(true);
    // A thinking level alone still produces the model column (`thinking high`).
    expect(hasSessionFooterContent({ thinking: "high" })).toBe(true);
  });

  it("counts statuses, contribution rows and widgets like the rail's guard", () => {
    expect(hasSessionFooterContent({}, { workflow: "" })).toBe(true);
    expect(hasSessionFooterContent({}, { z: "last", a: "first" })).toBe(true);
    expect(hasSessionFooterContent({}, {}, [row("todos", "3/7")])).toBe(true);
    expect(hasSessionFooterContent({}, {}, [], <span data-testid="inline-widget" />)).toBe(true);
  });
});
