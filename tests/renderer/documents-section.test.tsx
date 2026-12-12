import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { DocumentsSection } from "../../src/renderer/src/rail/DocumentsSection";
import { useAppStore } from "../../src/renderer/src/state/app-store";
import { parseOfficeDocumentPane } from "../../src/shared/office-documents";
import { DEFAULT_PREFS } from "../../src/shared/prefs";
import type { TabRecord } from "../../src/shared/session-ipc";
import { documentsViewFixture, installBridge } from "./fixtures";

/**
 * The Documents section (plan step 20, moved onto the rail by the 2026-10-27
 * plan): one row per attached pane, the actions that turn a document into a
 * targeted prompt, and — since the 2026-10-30 rail-headers plan — an honest body
 * when the bridge is not answering.
 *
 * The column itself — its `<aside>`, width, toggle and close button — belongs to
 * `RightRail` and is asserted in `right-rail.test.tsx`. The host row and the
 * bridge-switching actions belong to `DocumentsScope` (`rail-scope.test.tsx`).
 * This suite covers the *body*: the rows, the empty state, the waiting state, and
 * the two composer actions plus the `isHost` gate that decides whether they can
 * work.
 */

function tab(overrides: Partial<TabRecord> = {}): TabRecord {
  return {
    id: "tab-1",
    // The active tab is the Office host by default: `chatAboutDocument` only
    // writes in the session that owns the bridge. The host-gate block below
    // renders with `isHost={false}` to cover the other side.
    kind: "office",
    cwd: "C:/work/app",
    title: "app",
    sessionFile: null,
    status: "idle",
    createdAt: 1,
    lastActiveAt: 1,
    model: null,
    ...overrides,
  };
}

const excelPane = parseOfficeDocumentPane({
  host: "excel",
  paneId: "pane-1",
  document: { id: "url_sha256:aaaa1111", name: "Book1.xlsx" },
  targetId: "url_sha256:aaaa1111",
  focused: true,
  visible: true,
  windows: 1,
  ops: ["excel.read_range", "excel.write_range"],
  lastSeen: Date.now(),
})!;

const wordPane = parseOfficeDocumentPane({
  host: "word",
  paneId: "pane-2",
  document: { id: "url_sha256:bbbb2222", name: "Report.docx" },
  targetId: "url_sha256:bbbb2222",
  focused: false,
  visible: true,
  windows: 2,
  ops: [],
  lastSeen: Date.now(),
})!;

function resetStore() {
  installBridge();
  useAppStore.setState({
    prefs: { ...DEFAULT_PREFS, drafts: {}, rail: { ...DEFAULT_PREFS.rail, open: true } },
    project: { path: "C:/work/app", name: "app" },
    tabs: [tab()],
    activeTabId: "tab-1",
    officeDocuments: null,
    officeDocumentsLoaded: false,
    hint: null,
    view: "session",
  });
}

beforeEach(resetStore);

describe("documents panel", () => {
  it("explains an unreachable bridge instead of vanishing", () => {
    // The menu stays in the rail from the install fact (2026-10-30 rail-headers
    // plan), so a body that returned null would leave a titled, blank panel.
    render(<DocumentsSection isHost />);

    expect(screen.getByTestId("documents-section")).toBeInTheDocument();
    const waiting = screen.getByTestId("documents-unavailable");
    expect(waiting).toHaveTextContent("The Office bridge is off");
    expect(waiting).toHaveTextContent(/connect this session from the row above/i);
    // The pane list and the "bridge is up but nothing attached" copy are both
    // wrong while the port is silent.
    expect(screen.queryByTestId("documents-empty")).not.toBeInTheDocument();
    // The re-check and the route into Office stay reachable.
    expect(screen.getByRole("button", { name: "Refresh documents" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Office" })).toBeInTheDocument();
  });

  it("names the probe's verdict when another program owns the port", () => {
    useAppStore.setState({
      officeDocuments: documentsViewFixture({
        available: false,
        status: "not-our-bridge",
        error: 'Port 38617 is served by "someone-else" instead of the Pi Office bridge.',
      }),
    });
    render(<DocumentsSection isHost />);

    const waiting = screen.getByTestId("documents-unavailable");
    expect(waiting).toHaveTextContent("Port 38617 is used by something else");
    expect(waiting).toHaveTextContent(/served by "someone-else"/i);
  });

  it("recovers the pane list when a later probe answers", () => {
    render(<DocumentsSection isHost />);
    expect(screen.getByTestId("documents-unavailable")).toBeInTheDocument();

    act(() => {
      useAppStore.setState({
        officeDocuments: documentsViewFixture({
          available: true,
          status: "ok",
          panes: [excelPane],
        }),
      });
    });

    expect(screen.queryByTestId("documents-unavailable")).not.toBeInTheDocument();
    expect(screen.getByText("Book1.xlsx")).toBeInTheDocument();
  });

  it("lists each pane with its host, id, windows and advertised ops", () => {
    useAppStore.setState({
      officeDocuments: documentsViewFixture({
        available: true,
        status: "ok",
        panes: [excelPane, wordPane],
      }),
    });
    render(<DocumentsSection isHost />);

    expect(screen.getByTestId("documents-section")).toBeInTheDocument();
    expect(screen.getByText("Book1.xlsx")).toBeInTheDocument();
    expect(screen.getByText("Report.docx")).toBeInTheDocument();
    expect(screen.getByText("Excel")).toBeInTheDocument();
    expect(screen.getByText("Word")).toBeInTheDocument();
    expect(screen.getByText("2 ops")).toBeInTheDocument();
    expect(screen.getByText("legacy v1 ops")).toBeInTheDocument();
    expect(screen.getByText("2 windows")).toBeInTheDocument();
    expect(screen.getByText("focused")).toBeInTheDocument();
  });

  it("shows a helpful empty state when the bridge is up but nothing is attached", () => {
    useAppStore.setState({
      officeDocuments: documentsViewFixture({ available: true, status: "ok", panes: [] }),
    });
    render(<DocumentsSection isHost />);

    expect(screen.getByTestId("documents-empty")).toHaveTextContent(
      /open the pi for office add-in/i,
    );
    expect(screen.getByRole("button", { name: /re-check for documents/i })).toBeInTheDocument();
  });

  it("tags the composer draft from 'Chat about this'", async () => {
    useAppStore.setState({
      officeDocuments: documentsViewFixture({ available: true, status: "ok", panes: [excelPane] }),
    });
    render(<DocumentsSection isHost />);

    await userEvent.click(screen.getByRole("button", { name: /chat about book1\.xlsx/i }));

    expect(useAppStore.getState().prefs.drafts["tab-1"]).toBe(
      '[office:excel "Book1.xlsx" id=url_sha256:aaaa1111] ',
    );
  });

  it("inserts a #mention from a row", async () => {
    useAppStore.setState({
      officeDocuments: documentsViewFixture({ available: true, status: "ok", panes: [excelPane] }),
    });
    render(<DocumentsSection isHost />);

    await userEvent.click(screen.getByRole("button", { name: /insert document mention/i }));

    expect(useAppStore.getState().prefs.drafts["tab-1"]).toBe("#Book1.xlsx ");
  });

  it("wraps the Insert button and the row for a long unbroken document name", async () => {
    // The rail is narrow: a 70-character name with no spaces must wrap inside the
    // card instead of pushing the Insert button past the column edge
    // (2026-12-05 rail-overflow plan). The name is unique, so the mention is the
    // name itself.
    const longName = `${"LongDocumentNameWithoutAnySpaces".padEnd(65, "x")}.docx`;
    expect(longName).toHaveLength(70);
    const longPane = parseOfficeDocumentPane({
      host: "excel",
      paneId: "pane-long",
      document: { id: "url_sha256:cccc3333", name: longName },
      targetId: "url_sha256:cccc3333",
      focused: false,
      visible: true,
      windows: 1,
      ops: [],
      lastSeen: Date.now(),
    })!;
    expect(longPane.mention).toBe(longName);
    useAppStore.setState({
      officeDocuments: documentsViewFixture({ available: true, status: "ok", panes: [longPane] }),
    });
    render(<DocumentsSection isHost />);

    const insert = screen.getByRole("button", { name: /insert document mention/i });
    // The full mention stays in the label and in the tooltip, even while the
    // visible line wraps.
    expect(insert).toHaveTextContent(`Insert #${longName}`);
    expect(insert).toHaveAttribute("title", `Insert #${longName}`);
    // `h-auto` + wrapping classes override the button's one-line base.
    expect(insert).toHaveClass(
      "h-auto",
      "max-w-full",
      "whitespace-normal",
      "[overflow-wrap:anywhere]",
      "min-w-0",
    );

    const card = screen.getByTestId("document-pane-pane-long");
    expect(card).toHaveClass("min-w-0");
    const actionRow = insert.parentElement;
    expect(actionRow).not.toBeNull();
    expect(actionRow).toHaveClass("min-w-0");
  });
});

describe("the host gate", () => {
  beforeEach(() => {
    useAppStore.setState({
      officeDocuments: documentsViewFixture({ available: true, status: "ok", panes: [excelPane] }),
    });
  });

  it("disables both composer actions outside the host session", () => {
    render(<DocumentsSection isHost={false} />);

    expect(screen.getByRole("button", { name: /chat about book1\.xlsx/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /insert document mention/i })).toBeDisabled();
  });

  it("says nothing in the body — the scope row owns that sentence", () => {
    render(<DocumentsSection isHost={false} />);

    // The host/non-host explanation lives once, in `DocumentsScope`, so the two
    // cannot disagree (2026-10-30 project-scoped rail plan).
    expect(screen.queryByTestId("documents-not-host")).not.toBeInTheDocument();
    expect(screen.queryByText(/not the office host/i)).not.toBeInTheDocument();
  });

  it("keeps the rows themselves readable: the facts are still true", () => {
    render(<DocumentsSection isHost={false} />);
    // A non-host session can still see what is attached; it just cannot act.
    expect(screen.getByText("Book1.xlsx")).toBeInTheDocument();
    expect(screen.getByText("Excel")).toBeInTheDocument();
  });

  it("carries the reason in each disabled button's title", () => {
    render(<DocumentsSection isHost={false} />);
    expect(screen.getByRole("button", { name: /chat about book1\.xlsx/i })).toHaveAttribute(
      "title",
      expect.stringMatching(/only the office host session/i),
    );
    // The title names where the fix is, now that the body carries no banner.
    expect(screen.getByRole("button", { name: /chat about book1\.xlsx/i })).toHaveAttribute(
      "title",
      expect.stringMatching(/documents header/i),
    );
  });

  it("leaves the actions enabled and the note absent as the host", async () => {
    render(<DocumentsSection isHost />);

    expect(screen.queryByTestId("documents-not-host")).not.toBeInTheDocument();
    const chat = screen.getByRole("button", { name: /chat about book1\.xlsx/i });
    expect(chat).toBeEnabled();
    expect(chat).not.toHaveAttribute("title");

    await userEvent.click(chat);
    expect(useAppStore.getState().prefs.drafts["tab-1"]).toBe(
      '[office:excel "Book1.xlsx" id=url_sha256:aaaa1111] ',
    );
  });

  it("no longer renders the host footer: one owner for host controls", () => {
    render(<DocumentsSection isHost />);
    // The host facts and the switch action moved up into DocumentsScope.
    expect(screen.queryByText(/port 38617/i)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /promote to office host/i }),
    ).not.toBeInTheDocument();
  });
});
