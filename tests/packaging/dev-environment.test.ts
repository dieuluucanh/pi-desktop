import { describe, expect, it } from "vitest";
import {
  createDevEnvironment,
  parseDevMode,
  type DevMode,
} from "../../scripts/dev-environment.mjs";

const windowsHome = "C:\\Users\\developer";

function windowsEnvironment(
  env: Record<string, string | undefined> = {},
  mode: DevMode = "isolated",
) {
  return createDevEnvironment({ env, platform: "win32", homeDir: windowsHome, mode });
}

describe("development mode selection", () => {
  it("defaults to isolation and requires the explicit shared-agent flag", () => {
    expect(parseDevMode([])).toBe("isolated");
    expect(parseDevMode(["--shared-agent"])).toBe("shared-agent");
  });

  it.each([
    { args: ["--unknown"] },
    { args: ["--shared-agent=false"] },
    { args: ["--shared-agent", "--shared-agent"] },
    { args: ["--shared-agent", "--unknown"] },
  ])("rejects unsupported arguments $args before launching", ({ args }) => {
    expect(() => parseDevMode(args)).toThrow("Usage:");
  });

  it("rejects unknown modes from untyped callers", () => {
    expect(() => windowsEnvironment({}, "typo" as DevMode)).toThrow("Unknown development mode");
  });
});

describe("development environment", () => {
  it("uses persistent private Desktop and Pi directories on Windows", () => {
    const env = windowsEnvironment({ LOCALAPPDATA: "D:\\Local Data" });
    expect(env.PI_DESKTOP_USER_DATA_DIR).toBe("D:\\Local Data\\PiDesktop-Dev\\user-data");
    expect(env.PI_CODING_AGENT_DIR).toBe("D:\\Local Data\\PiDesktop-Dev\\agent");
    expect(env.PI_DESKTOP_RENDERER_PORT).toBe("5273");
    expect(windowsEnvironment({ LOCALAPPDATA: "D:\\Local Data" })).toEqual(env);
  });

  it("shares only the canonical home Pi profile when explicitly requested", () => {
    const source = Object.freeze({
      LOCALAPPDATA: "D:\\Local Data",
      PI_CODING_AGENT_DIR: "D:\\inherited-profile",
      PI_DESKTOP_USER_DATA_DIR: "D:\\production-desktop",
    });
    const isolated = windowsEnvironment(source);
    const shared = windowsEnvironment(source, "shared-agent");
    expect(shared.PI_CODING_AGENT_DIR).toBe("C:\\Users\\developer\\.pi\\agent");
    expect(shared.PI_DESKTOP_USER_DATA_DIR).toBe(
      "D:\\Local Data\\PiDesktop-Dev\\user-data-shared-agent",
    );
    expect(shared.PI_DESKTOP_USER_DATA_DIR).not.toBe(isolated.PI_DESKTOP_USER_DATA_DIR);
    expect(shared.PI_DESKTOP_RENDERER_PORT).toBe(isolated.PI_DESKTOP_RENDERER_PORT);
    expect(source.PI_CODING_AGENT_DIR).toBe("D:\\inherited-profile");
  });

  it.each(["darwin", "linux"])(
    "shares the home Pi profile on %s without sharing Desktop state",
    (platform) => {
      const shared = createDevEnvironment({
        env: {},
        platform,
        homeDir: "/home/developer",
        mode: "shared-agent",
      });
      expect(shared.PI_CODING_AGENT_DIR).toBe("/home/developer/.pi/agent");
      expect(shared.PI_DESKTOP_USER_DATA_DIR).toContain("PiDesktop-Dev/user-data-shared-agent");
    },
  );

  it("falls back to the Windows home directory without LOCALAPPDATA", () => {
    expect(windowsEnvironment({ LOCALAPPDATA: " " }).PI_CODING_AGENT_DIR).toBe(
      "C:\\Users\\developer\\AppData\\Local\\PiDesktop-Dev\\agent",
    );
  });

  it.each([
    ["darwin", {}, "/home/developer/Library/Application Support/PiDesktop-Dev"],
    ["linux", {}, "/home/developer/.local/share/PiDesktop-Dev"],
    ["linux", { XDG_DATA_HOME: "/data" }, "/data/PiDesktop-Dev"],
  ])("resolves private data on %s", (platform, env, root) => {
    const result = createDevEnvironment({ env, platform, homeDir: "/home/developer" });
    expect(result.PI_DESKTOP_USER_DATA_DIR).toBe(`${root}/user-data`);
    expect(result.PI_CODING_AGENT_DIR).toBe(`${root}/agent`);
  });

  it.each(["isolated", "shared-agent"] as const)(
    "overrides production data paths and removes inherited routing in %s mode",
    (mode) => {
      const source = {
        PI_CODING_AGENT_DIR: "C:\\production\\agent",
        PI_DESKTOP_USER_DATA_DIR: "C:\\production\\desktop",
        PI_CODING_AGENT_SESSION_DIR: "C:\\production\\sessions",
        PI_PACKAGE_DIR: "C:\\installed\\pi",
        PI_DESKTOP_RUNTIME_DIR: "C:\\installed\\runtime",
        PI_DESKTOP_NODE: "C:\\installed\\node.exe",
        PI_DESKTOP_NPM_CLI: "C:\\installed\\npm-cli.js",
        PI_DESKTOP_HOST_ENTRY: "C:\\installed\\host.mjs",
        PI_DESKTOP_HOST_BUILD: "installed-build",
        PI_DESKTOP_HOST_MODE: "service",
        PI_DESKTOP_HOST_ROLE: "control",
        PI_DESKTOP_SESSION_ID: "working-session",
        PI_DESKTOP_TERMINAL_ENTRY: "C:\\installed\\terminal.mjs",
        PI_DESKTOP_TERMINAL_HOST: "1",
        PI_DESKTOP_EXTRACTION_ENTRY: "C:\\installed\\extraction-worker.mjs",
        PI_DESKTOP_EXTRACTION: "1",
        PI_DESKTOP_PI_CLI: "C:\\installed\\cli.js",
        PI_DESKTOP_WORKFLOW_BUNDLE_DIR: "C:\\installed\\workflow",
        PI_DESKTOP_BLOB_DIR: "C:\\production\\blobs",
        PI_DESKTOP_BACKUP_DIR: "C:\\production\\backups",
        PI_SUBAGENT_PI_CLI: "C:\\installed\\cli.js",
        PI_SUBAGENT_WORKFLOW_EXTENSION: "C:\\installed\\workflow.ts",
        PI_SUBAGENT_WORKFLOW_ISOLATE: "1",
        ELECTRON_RUN_AS_NODE: "1",
        ELECTRON_RENDERER_URL: "http://production.invalid",
      };
      const before = { ...source };
      const result = windowsEnvironment(source, mode);
      for (const key of Object.keys(source)) {
        if (key === "PI_CODING_AGENT_DIR" || key === "PI_DESKTOP_USER_DATA_DIR") {
          expect(result[key]).not.toBe(source[key as keyof typeof source]);
        } else {
          expect(result).not.toHaveProperty(key);
        }
      }
      expect(source).toEqual(before);
    },
  );

  it.each(["isolated", "shared-agent"] as const)(
    "handles Windows environment casing in %s mode",
    (mode) => {
      const env = windowsEnvironment(
        {
          LocalAppData: "D:\\Local",
          pi_coding_agent_dir: "C:\\production",
          Pi_Desktop_User_Data_Dir: "C:\\production-desktop",
          pi_desktop_host_entry: "C:\\installed\\host.mjs",
          Pi_Coding_Agent_Session_Dir: "C:\\production-sessions",
          pi_subagent_pi_cli: "C:\\installed\\cli.js",
          Pi_Desktop_Renderer_Port: " 5274 ",
        },
        mode,
      );
      expect(env.PI_CODING_AGENT_DIR).toBe(
        mode === "shared-agent"
          ? "C:\\Users\\developer\\.pi\\agent"
          : "D:\\Local\\PiDesktop-Dev\\agent",
      );
      expect(env.PI_DESKTOP_RENDERER_PORT).toBe("5274");
      expect(Object.keys(env).filter((key) => key.toUpperCase() === "PI_CODING_AGENT_DIR")).toEqual(
        ["PI_CODING_AGENT_DIR"],
      );
      expect(env).not.toHaveProperty("pi_desktop_host_entry");
      expect(env).not.toHaveProperty("Pi_Desktop_User_Data_Dir");
      expect(env).not.toHaveProperty("Pi_Coding_Agent_Session_Dir");
      expect(env).not.toHaveProperty("pi_subagent_pi_cli");
    },
  );

  it("preserves unrelated environment and feature flags without changing the parent", () => {
    const source = Object.freeze({
      PATH: "system-path",
      npm_execpath: "npm-cli.js",
      PI_OFFLINE: "1",
      PI_DESKTOP_SAFE_MODE: "1",
      PI_DESKTOP_ATTACHMENTS: "1",
    });
    const env = windowsEnvironment(source);
    expect(env).toMatchObject(source);
    expect(env).not.toBe(source);
  });

  it("preserves explicit ports for the existing Vite validation, defaulting only blank values", () => {
    expect(windowsEnvironment({ PI_DESKTOP_RENDERER_PORT: "5274" }).PI_DESKTOP_RENDERER_PORT).toBe(
      "5274",
    );
    expect(windowsEnvironment({ PI_DESKTOP_RENDERER_PORT: " " }).PI_DESKTOP_RENDERER_PORT).toBe(
      "5273",
    );
    expect(
      windowsEnvironment({ PI_DESKTOP_RENDERER_PORT: "invalid" }).PI_DESKTOP_RENDERER_PORT,
    ).toBe("invalid");
  });
});
