import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PREFS } from "../../src/shared/prefs";
import { EMPTY_EXTENSION_UI } from "../../src/shared/extension-ui";
import type { ProjectInspection, ProjectRecord } from "../../src/shared/projects";
import type { TabRecord } from "../../src/shared/session-ipc";
import { ProjectsSection } from "../../src/renderer/src/projects/ProjectsSection";
import { TAB_DRAG_MIME, TAB_DRAG_VERSION } from "../../src/shared/tab-drag";
import { useAppStore } from "../../src/renderer/src/state/app-store";
import { isTabDragActive } from "../../src/renderer/src/state/tab-drag-session";
import { installBridge } from "./fixtures";

const PATH = "C:\\work\\pi-desktop";

function record(path: string, overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    path,
    name: path.slice(path.lastIndexOf("\\") + 1),
    addedAt: 1,
    lastOpenedAt: 1,
    ...overrides,
  };
}

function inspection(): ProjectInspection {
  return {
    cwd: PATH,
    name: "pi-desktop",
    exists: true,
    isDirectory: true,
    gitBranch: "feature/plan-10",
    resources: {
      settings: true,
      agentsMd: true,
      extensions: false,
      skills: true,
      prompts: false,
      themes: false,
      packages: false,
    },
    sessionDir: "C:\\Users\\test\\.pi\\agent\\sessions\\--C--work-pi-desktop--",
    trust: {
      cwd: PATH,
      requiresTrust: true,
      decision: null,
      trusted: false,
      needsPrompt: true,
    },
  };
}

const LONG_BRANCH = "feature/rail-overflow-with-a-branch-name-that-cannot-fit-anywhere";

function longBranchInspection(): ProjectInspection {
  return { ...inspection(), gitBranch: LONG_BRANCH };
}

function tab(status: TabRecord["status"]): TabRecord {
  return {
    id: "tab-1",
    kind: "session",
    cwd: PATH,
    title: "Fix the sidebar",
    sessionFile: null,
    status,
    createdAt: 1,
    lastActiveAt: 2,
    model: null,
  };
}

function editorTab(): TabRecord {
  return {
    ...tab("idle"),
    id: "editor-1",
    kind: "editor",
    title: "a.ts",
    filePath: "a.ts",
    sessionFile: null,
  };
}

function officeTab(): TabRecord {
  return {
    ...tab("idle"),
    id: "office-1",
    kind: "office",
    title: "Excel",
  };
}

function resetStore(): void {
  useAppStore.setState({
    view: "welcome",
    project: null,
    projects: [],
    projectsLoaded: true,
    projectInspections: {},
    projectInspectionErrors: {},
    trustPrompt: null,
    trustBusy: false,
    sessionTrust: [],
    prefs: { ...DEFAULT_PREFS },
    hint: null,
    tabs: [],
    activeTabId: null,
    transcripts: {},
    sessionStates: {},
    extensionUi: {},
  });
}

beforeEach(() => {
  resetStore();
});

describe("ProjectsSection", () => {
  it("shows the empty state before any project is remembered", () => {
    installBridge();
    render(<ProjectsSection />);
    expect(screen.getByText(/no projects yet/i)).toBeInTheDocument();
  });

  it("renders a project's workspace facts and its sessions", () => {
    installBridge({ projects: [record(PATH)], activeProject: PATH });
    useAppStore.setState({
      projects: [record(PATH, { useProjectSettings: true })],
      project: { path: PATH, name: "pi-desktop" },
      projectInspections: { [PATH]: inspection() },
      tabs: [tab("running")],
    });

    render(<ProjectsSection />);

    expect(screen.getByText("pi-desktop")).toBeInTheDocument();
    expect(screen.getByText("feature/plan-10")).toBeInTheDocument();
    expect(screen.getByText("settings.json")).toBeInTheDocument();
    expect(screen.getByText("AGENTS.md")).toBeInTheDocument();
    expect(screen.getByText(/sessions\\--C--work-pi-desktop--/)).toBeInTheDocument();
    expect(screen.getByText("Fix the sidebar")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /new session here/i })).toBeInTheDocument();
  });

  it("keeps the full chip and branch text when they cannot fit", () => {
    installBridge({ projects: [record(PATH)], activeProject: PATH });
    useAppStore.setState({
      projects: [record(PATH)],
      project: { path: PATH, name: "pi-desktop" },
      projectInspections: { [PATH]: longBranchInspection() },
    });

    render(<ProjectsSection />);

    const chipText = screen.getByText("settings.json");
    expect(chipText).toHaveTextContent("settings.json");
    expect(chipText).toHaveClass("min-w-0", "truncate");

    const chip = screen.getByTitle("settings.json");
    expect(chip).toHaveClass("min-w-0", "max-w-full");
    expect(chip).toContainElement(chipText);
    expect(chip.parentElement).toHaveClass("min-w-0", "max-w-full");

    const branch = screen.getByTitle(LONG_BRANCH);
    expect(branch).toHaveClass("min-w-0", "max-w-full");
    expect(branch).toHaveTextContent(LONG_BRANCH);
    expect(screen.getByText(LONG_BRANCH)).toHaveClass("min-w-0", "truncate");
  });

  it("lists session and Office tabs but not editor tabs under a project", () => {
    installBridge({ projects: [record(PATH)], activeProject: PATH });
    useAppStore.setState({
      projects: [record(PATH)],
      project: { path: PATH, name: "pi-desktop" },
      projectInspections: { [PATH]: inspection() },
      tabs: [tab("idle"), officeTab(), editorTab()],
    });

    render(<ProjectsSection />);

    expect(screen.getByText("Fix the sidebar")).toBeInTheDocument();
    expect(screen.getByText("Excel")).toBeInTheDocument();
    expect(screen.queryByText("a.ts")).toBeNull();
    expect(screen.queryByTestId("sidebar-session-editor-1")).toBeNull();
    expect(screen.getByRole("button", { name: /new session here/i })).toBeInTheDocument();
  });

  it("publishes the typed tab payload from a session row", () => {
    // The sidebar row is a drag source for the grid panes, exactly like a strip
    // chip (2026-11-03 plan).
    installBridge({ projects: [record(PATH)], activeProject: PATH });
    useAppStore.setState({
      projects: [record(PATH)],
      project: { path: PATH, name: "pi-desktop" },
      projectInspections: { [PATH]: inspection() },
      tabs: [tab("idle")],
      activeTabId: "tab-1",
    });
    render(<ProjectsSection />);

    const data = new Map<string, string>();
    const transfer = {
      types: [] as string[],
      effectAllowed: "none",
      setData(type: string, value: string): void {
        data.set(type, value);
        if (!this.types.includes(type)) this.types.push(type);
      },
      getData(type: string): string {
        return data.get(type) ?? "";
      },
    };
    const row = screen.getByTestId("sidebar-session-tab-1");
    fireEvent.dragStart(row, { dataTransfer: transfer });

    expect(transfer.getData(TAB_DRAG_MIME)).toBe(
      JSON.stringify({ version: TAB_DRAG_VERSION, tabId: "tab-1" }),
    );
    expect(row).toHaveAttribute("draggable", "true");
    expect(isTabDragActive()).toBe(true);

    fireEvent.dragEnd(row, { dataTransfer: transfer });
    expect(isTabDragActive()).toBe(false);
  });

  it("opens the session lifecycle menu and renames inline", async () => {
    installBridge({ projects: [record(PATH)], activeProject: PATH });
    useAppStore.setState({
      projects: [record(PATH)],
      project: { path: PATH, name: "pi-desktop" },
      projectInspections: { [PATH]: inspection() },
      tabs: [tab("idle")],
      activeTabId: "tab-1",
    });
    const duplicate = vi.spyOn(useAppStore.getState(), "duplicateTab").mockResolvedValue(undefined);
    const rename = vi.spyOn(useAppStore.getState(), "renameSession").mockResolvedValue(undefined);
    render(<ProjectsSection />);

    const trigger = screen.getByRole("button", { name: "Session actions for Fix the sidebar" });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });
    await userEvent.click(await screen.findByText("Duplicate in this project"));
    expect(duplicate).toHaveBeenCalledWith("tab-1");

    fireEvent.doubleClick(screen.getByText("Fix the sidebar"));
    const input = screen.getByRole("textbox", { name: "Rename Fix the sidebar" });
    await userEvent.clear(input);
    await userEvent.type(input, "Renamed{Enter}");
    expect(rename).toHaveBeenCalledWith("tab-1", "Renamed");
  });

  it("paints an idle session as working while an extension owns it", () => {
    installBridge({ projects: [record(PATH)], activeProject: PATH });
    useAppStore.setState({
      projects: [record(PATH)],
      project: { path: PATH, name: "pi-desktop" },
      projectInspections: { [PATH]: inspection() },
      tabs: [tab("idle")],
      extensionUi: {
        "tab-1": {
          ...EMPTY_EXTENSION_UI,
          working: {
            message: "Working · ESC to pause",
            visible: true,
            frames: null,
            intervalMs: null,
          },
        },
      },
    });
    const { unmount } = render(<ProjectsSection />);

    const row = screen.getByTestId("sidebar-session-tab-1");
    expect(row).toHaveAttribute("data-status", "running");
    // The persisted lifecycle fact is still idle.
    expect(row).toHaveAttribute("data-host-status", "idle");
    expect(row).toHaveTextContent("●");
    expect(screen.getByTestId("project-running")).toBeInTheDocument();
    unmount();

    // Hiding the working row returns the row and the project dot to idle.
    useAppStore.setState({
      extensionUi: {
        "tab-1": {
          ...EMPTY_EXTENSION_UI,
          working: {
            message: "Working · ESC to pause",
            visible: false,
            frames: null,
            intervalMs: null,
          },
        },
      },
    });
    render(<ProjectsSection />);
    expect(screen.getByTestId("sidebar-session-tab-1")).toHaveAttribute("data-status", "idle");
    expect(screen.getByTestId("sidebar-session-tab-1")).toHaveTextContent("○");
    expect(screen.queryByTestId("project-running")).toBeNull();
  });

  it("shows the trust state and asks when it needs a decision", async () => {
    installBridge({ projects: [record(PATH)], activeProject: PATH });
    const request = vi.fn(async () => inspection());
    const { bridge } = installBridge({ projects: [record(PATH)], activeProject: PATH });
    (bridge.sessions as unknown as { request: unknown }).request = request;
    useAppStore.setState({
      projects: [record(PATH)],
      project: { path: PATH, name: "pi-desktop" },
      projectInspections: { [PATH]: inspection() },
    });

    render(<ProjectsSection />);
    const chip = screen.getByTestId("project-trust");
    expect(chip).toHaveTextContent("trust?");

    await userEvent.click(chip);
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ method: "project.inspect", params: { cwd: PATH } }),
    );
  });

  it("activates a project when its name is clicked", async () => {
    const { bridge } = installBridge({
      projects: [record(PATH)],
      activeProject: null,
    });
    const mutate = vi.spyOn(bridge.projects, "mutate");
    useAppStore.setState({
      projects: [record(PATH)],
      project: null,
      projectInspections: { [PATH]: inspection() },
    });

    render(<ProjectsSection />);
    await userEvent.click(screen.getByRole("button", { name: "pi-desktop" }));

    expect(mutate).toHaveBeenCalledWith({ action: "activate", path: PATH });
  });

  it("removes a project from the list", async () => {
    const { bridge } = installBridge({ projects: [record(PATH)], activeProject: PATH });
    const mutate = vi.spyOn(bridge.projects, "mutate");
    useAppStore.setState({
      projects: [record(PATH)],
      project: { path: PATH, name: "pi-desktop" },
      projectInspections: { [PATH]: inspection() },
    });

    render(<ProjectsSection />);
    await userEvent.click(
      screen.getByRole("button", { name: /remove pi-desktop and close its tabs/i }),
    );

    expect(mutate).toHaveBeenCalledWith({ action: "remove", path: PATH });
  });
});
