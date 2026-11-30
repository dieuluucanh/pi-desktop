/**
 * Development-only data and runtime isolation. Keep this pure: the supervisor
 * creates private directories and passes this environment to its children.
 * Shared-agent mode deliberately permits app writes to the normal Pi profile;
 * the launcher itself never copies or edits profile files or the parent env.
 */
import { posix, win32 } from "node:path";

const replacedVariables = new Set([
  "ELECTRON_RUN_AS_NODE",
  "ELECTRON_RENDERER_URL",
  "PI_PACKAGE_DIR",
  "PI_CODING_AGENT_DIR",
  "PI_CODING_AGENT_SESSION_DIR",
  "PI_DESKTOP_USER_DATA_DIR",
  "PI_DESKTOP_RENDERER_PORT",
  "PI_DESKTOP_RUNTIME_DIR",
  "PI_DESKTOP_NODE",
  "PI_DESKTOP_NPM_CLI",
  "PI_DESKTOP_HOST_ENTRY",
  "PI_DESKTOP_HOST_BUILD",
  "PI_DESKTOP_HOST_MODE",
  "PI_DESKTOP_HOST_ROLE",
  "PI_DESKTOP_SESSION_ID",
  "PI_DESKTOP_TERMINAL_ENTRY",
  "PI_DESKTOP_TERMINAL_HOST",
  "PI_DESKTOP_EXTRACTION_ENTRY",
  "PI_DESKTOP_EXTRACTION",
  "PI_DESKTOP_PI_CLI",
  "PI_DESKTOP_WORKFLOW_BUNDLE_DIR",
  "PI_DESKTOP_BLOB_DIR",
  "PI_DESKTOP_BACKUP_DIR",
]);

/** Sharing requires the explicit CLI flag, never an inherited environment value. */
export function parseDevMode(args) {
  if (args.length === 0) return "isolated";
  if (args.length === 1 && args[0] === "--shared-agent") return "shared-agent";
  throw new Error("Usage: node scripts/dev.mjs [--shared-agent]");
}

/**
 * Desktop data is always private. The Pi profile is private by default, or
 * explicitly ~/.pi/agent in shared-agent mode (not an inherited override).
 * Vite validates the configurable port and fails rather than falling back.
 */
export function createDevEnvironment({ env, platform, homeDir, mode = "isolated" }) {
  if (mode !== "isolated" && mode !== "shared-agent") {
    throw new Error(`Unknown development mode: ${mode}`);
  }
  const paths = platform === "win32" ? win32 : posix;
  const normalize = (key) => (platform === "win32" ? key.toUpperCase() : key);
  const value = (key) =>
    Object.entries(env)
      .find(([name]) => normalize(name) === key)?.[1]
      ?.trim();

  let dataHome;
  if (platform === "win32") {
    dataHome = value("LOCALAPPDATA") || paths.join(homeDir, "AppData", "Local");
  } else if (platform === "darwin") {
    dataHome = paths.join(homeDir, "Library", "Application Support");
  } else {
    dataHome = value("XDG_DATA_HOME") || paths.join(homeDir, ".local", "share");
  }
  const devRoot = paths.join(dataHome, "PiDesktop-Dev");

  const childEnv = Object.fromEntries(
    Object.entries(env).filter(([name]) => {
      const key = normalize(name);
      return !replacedVariables.has(key) && !key.startsWith("PI_SUBAGENT_");
    }),
  );
  return {
    ...childEnv,
    // Separate mode-specific app state avoids restoring another profile's tabs.
    PI_DESKTOP_USER_DATA_DIR: paths.join(
      devRoot,
      mode === "shared-agent" ? "user-data-shared-agent" : "user-data",
    ),
    PI_CODING_AGENT_DIR:
      mode === "shared-agent" ? paths.join(homeDir, ".pi", "agent") : paths.join(devRoot, "agent"),
    PI_DESKTOP_RENDERER_PORT: value("PI_DESKTOP_RENDERER_PORT") || "5273",
  };
}
