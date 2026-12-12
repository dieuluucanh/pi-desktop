/** Pure development-launch environment; no profile files are read or written. */
export type DevMode = "isolated" | "shared-agent";

export function parseDevMode(args: readonly string[]): DevMode;

export interface DevEnvironmentInput {
  env: Record<string, string | undefined>;
  platform: string;
  homeDir: string;
  mode?: DevMode;
}

export interface DevEnvironment extends Record<string, string | undefined> {
  PI_DESKTOP_USER_DATA_DIR: string;
  PI_CODING_AGENT_DIR: string;
  PI_DESKTOP_RENDERER_PORT: string;
}

export function createDevEnvironment(input: DevEnvironmentInput): DevEnvironment;
