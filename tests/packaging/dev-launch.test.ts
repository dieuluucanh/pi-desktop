import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Import the actual entry point without starting Electron, creating directories,
// installing signal handlers, or touching the working app's process tree.
vi.mock("node:child_process", () => ({ spawn: vi.fn(() => ({ on: vi.fn() })) }));
vi.mock("node:fs", () => ({ mkdirSync: vi.fn() }));
vi.mock("node:os", () => ({ homedir: () => "/fixture/home" }));

const localData = process.platform === "win32" ? "C:\\fixture\\local" : "/fixture/local";
const originalArgv = process.argv;
const devRoot =
  process.platform === "darwin"
    ? "/fixture/home/Library/Application Support/PiDesktop-Dev"
    : join(localData, "PiDesktop-Dev");

beforeEach(() => {
  process.argv = [
    process.execPath,
    fileURLToPath(new URL("../../scripts/dev.mjs", import.meta.url)),
  ];
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv("LOCALAPPDATA", localData);
  vi.stubEnv("XDG_DATA_HOME", localData);
  vi.stubEnv("PI_DESKTOP_USER_DATA_DIR", "production-desktop");
  vi.stubEnv("PI_CODING_AGENT_DIR", "production-profile");
  vi.stubEnv("PI_CODING_AGENT_SESSION_DIR", "production-sessions");
  vi.stubEnv("PI_DESKTOP_HOST_ENTRY", "installed-host.mjs");
  vi.stubEnv("PI_DESKTOP_RENDERER_PORT", "");
  vi.spyOn(process, "once").mockReturnValue(process);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  process.argv = originalArgv;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("development supervisor isolation", () => {
  it("creates both private directories before passing the same isolated environment to both watches", async () => {
    await import("../../scripts/dev.mjs");

    expect(spawn).toHaveBeenCalledTimes(2);
    const calls = vi.mocked(spawn).mock.calls;
    const options = calls[0]?.[2];
    expect(options).toBeDefined();
    expect(options).toBe(calls[1]?.[2]);
    const root = devRoot;
    expect(options).toMatchObject({
      cwd: fileURLToPath(new URL("../..", import.meta.url)),
      stdio: "inherit",
      shell: process.platform === "win32",
      env: {
        PI_DESKTOP_USER_DATA_DIR: join(root, "user-data"),
        PI_CODING_AGENT_DIR: join(root, "agent"),
        PI_DESKTOP_RENDERER_PORT: "5273",
      },
    });
    expect(options?.env).not.toHaveProperty("PI_CODING_AGENT_SESSION_DIR");
    expect(options?.env).not.toHaveProperty("PI_DESKTOP_HOST_ENTRY");
    expect(calls.map((call) => call[1])).toEqual([
      ["run", "dev:host"],
      ["run", "dev:electron"],
    ]);
    expect(calls.map((call) => call[0])).toEqual([
      process.platform === "win32" ? "npm.cmd" : "npm",
      process.platform === "win32" ? "npm.cmd" : "npm",
    ]);
    expect(mkdirSync).toHaveBeenCalledTimes(2);
    expect(mkdirSync).toHaveBeenNthCalledWith(1, join(root, "user-data"), { recursive: true });
    expect(mkdirSync).toHaveBeenNthCalledWith(2, join(root, "agent"), { recursive: true });
    expect(vi.mocked(mkdirSync).mock.invocationCallOrder[1]).toBeLessThan(
      vi.mocked(spawn).mock.invocationCallOrder[0] ?? 0,
    );
    expect(process.env.PI_CODING_AGENT_DIR).toBe("production-profile");
    expect(process.env.PI_DESKTOP_USER_DATA_DIR).toBe("production-desktop");
    expect(process.env.PI_DESKTOP_HOST_ENTRY).toBe("installed-host.mjs");
    expect(console.log).toHaveBeenCalledWith(`[dev] Pi profile: ${join(root, "agent")}`);
    expect(console.log).toHaveBeenCalledWith("[dev] Mode: isolated");
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("shares the home Pi profile only with the flag, warns before spawning, and creates only private Desktop data", async () => {
    process.argv.push("--shared-agent");
    await import("../../scripts/dev.mjs");

    expect(spawn).toHaveBeenCalledTimes(2);
    const calls = vi.mocked(spawn).mock.calls;
    const options = calls[0]?.[2];
    expect(options).toBe(calls[1]?.[2]);
    expect(options?.env).toMatchObject({
      PI_DESKTOP_USER_DATA_DIR: join(devRoot, "user-data-shared-agent"),
      PI_CODING_AGENT_DIR: join("/fixture/home", ".pi", "agent"),
      PI_DESKTOP_RENDERER_PORT: "5273",
    });
    expect(options?.env).not.toHaveProperty("PI_CODING_AGENT_SESSION_DIR");
    expect(options?.env).not.toHaveProperty("PI_DESKTOP_HOST_ENTRY");
    expect(calls.map((call) => call[1])).toEqual([
      ["run", "dev:host"],
      ["run", "dev:electron"],
    ]);
    expect(mkdirSync).toHaveBeenCalledExactlyOnceWith(join(devRoot, "user-data-shared-agent"), {
      recursive: true,
    });
    expect(console.log).toHaveBeenCalledWith("[dev] Mode: shared-agent");
    expect(console.log).toHaveBeenCalledWith(
      `[dev] Pi profile: ${join("/fixture/home", ".pi", "agent")}`,
    );
    expect(console.warn).toHaveBeenCalledExactlyOnceWith(
      expect.stringContaining("shared Pi profile is writable"),
    );
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining("Do not open the same session in both apps"),
    );
    expect(vi.mocked(console.warn).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(spawn).mock.invocationCallOrder[0] ?? 0,
    );
    expect(process.env.PI_CODING_AGENT_DIR).toBe("production-profile");
    expect(process.env.PI_DESKTOP_USER_DATA_DIR).toBe("production-desktop");
  });

  it("rejects unsupported CLI options before touching directories or spawning children", async () => {
    process.argv.push("--share-agent");
    await expect(import("../../scripts/dev.mjs")).rejects.toThrow("Usage:");
    expect(mkdirSync).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it.each(["isolated", "shared-agent"])(
    "fails closed on directory creation failure in %s mode",
    async (mode) => {
      if (mode === "shared-agent") process.argv.push("--shared-agent");
      vi.mocked(mkdirSync).mockImplementationOnce(() => {
        throw new Error("private directory unavailable");
      });
      await expect(import("../../scripts/dev.mjs")).rejects.toThrow(
        "private directory unavailable",
      );
      expect(spawn).not.toHaveBeenCalled();
    },
  );
});
