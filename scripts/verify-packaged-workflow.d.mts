/**
 * Types for `scripts/verify-packaged-workflow.mjs` (plan step 39).
 *
 * The rows run against a real package in the release/acceptance flow; the pure
 * layout, environment and registration helpers are unit-tested from
 * `tests/packaging/packaged-workflow-acceptance.test.ts`.
 */

export const REQUIRED_REFINEMENT_COMMANDS: readonly string[];
export const REQUIRED_PARITY_COMMANDS: readonly string[];
export const PI_CLI_RELATIVE: string;

export interface VerifyPackagedOptions {
  help: boolean;
  resources: string | null;
  dir: string | null;
  root: string;
  platform: string;
  arch: string;
  node: string | null;
  timeoutMs: number;
  keep: boolean;
  json: boolean;
}

export function parseVerifyArgs(argv: string[]): VerifyPackagedOptions | { help: true };

/** Accepts a `resources` dir or electron-builder's `<app>-unpacked` dir. */
export function resourcesDirFor(target: string): string;

export interface PackagedPaths {
  resourcesDir: string;
  hostBundle: string;
  nodePath: string;
  piCliPath: string;
  extensionsDir: string;
  unpackedExtensionsDir: string;
}

export function packagedPaths(
  resourcesDir: string,
  platform?: string,
  arch?: string,
): PackagedPaths;

/** The `runtime/node/<platform>-*` directories the package contains. */
export function availableRuntimes(resourcesDir: string, platform?: string): string[];

export interface BundledNodeRequest {
  platform: string;
  arch: string;
  override?: string | null;
}

/** Refuses a package that does not carry the runtime it was asked to verify. */
export function requireBundledNode(paths: PackagedPaths, request: BundledNodeRequest): void;

/** The staged directory a packaged main would hand the host. */
export function packagedBundleDir(paths: PackagedPaths): string;

export function sha256Of(file: string): string;

export interface PackagedEnvOptions {
  tempDir: string;
  agentDir: string;
  blobDir: string;
  bundleDir?: string;
  safeMode?: boolean;
  platform?: string;
}

/** A minimal env: no developer profile, no system toolchain, no network path. */
export function packagedEnv(options: PackagedEnvOptions): Record<string, string>;

export interface StartHostOptions {
  nodePath: string;
  hostBundle: string;
  cwd: string;
  env: Record<string, string>;
  timeoutMs?: number;
}

export interface PackagedHost {
  request(method: string, params?: unknown): Promise<unknown>;
  close(): Promise<string>;
}

/** Minimal JSONL driver for the packaged host protocol. */
export function startHost(options: StartHostOptions): PackagedHost;

export interface PackagedArtifactInput {
  extensionsDir: string;
  lock: unknown;
  metadata: unknown;
}

/** Every problem with the staged copy, or an empty array. */
export function checkPackagedArtifact(input: PackagedArtifactInput): string[];

/** Rows that count as a Workflow registration in a resources snapshot. */
export function workflowRegistrations(snapshot: unknown): Array<Record<string, unknown>>;

/** Command names a resource row advertises. */
export function contributedCommands(row: unknown): string[];

export interface DesktopRefinementCapabilityInput {
  /** The generic contribution hello, normally `createContributionHost().hello()`. */
  hello: unknown;
  /** The staged Workflow directory whose source constants are checked. */
  artifactDir: string;
  /** Repository root holding `src/shared`; defaults to this checkout. */
  root?: string;
}

export interface DesktopRefinementCapabilityResult {
  ok: boolean;
  problems: string[];
  negotiated: boolean;
  ownerId: string | null;
  publicCommand: string | null;
}

/** Shared by the packaged verifier and its unit-level acceptance case. */
export function checkDesktopRefinementCapability(
  input: DesktopRefinementCapabilityInput,
): Promise<DesktopRefinementCapabilityResult>;

export const sep: string;

export function main(argv: string[]): Promise<number>;

export interface SessionReadinessInput {
  hello: unknown;
  state: unknown;
  contributions: unknown;
  transform: {
    /**
     * The shared neutral `ComposerTransformResult`: `ok: true` or a structured
     * `{ code, message }` error, exactly as `src/shared/composer-transform.ts`
     * returns it.
     */
    negotiateComposerTransform?: (
      capabilities: unknown,
    ) => { ok: true } | { ok: false; error: { code: string; message: string } };
    WORKFLOW_OWNER_ID?: string;
  };
}

export interface SessionReadinessResult {
  ok: boolean;
  problems: string[];
  controlCount: number;
}

/**
 * Data-only verdict for one packaged session. `session.create` → `state.get` →
 * `contributions.state` results feed it; a synthetic hello never does.
 */
export function assessSessionReadiness(input: SessionReadinessInput): SessionReadinessResult;

export interface SessionReadinessObservation {
  hello: unknown;
  state: unknown;
  contributions: unknown;
  error: string | null;
  stderr: string;
}

/**
 * Spawns a `--role session` packaged host with a private offline profile and
 * runs the real readiness sequence. Reports an error instead of throwing.
 */
export function startSessionReadinessScenario(
  context: unknown,
): Promise<SessionReadinessObservation>;
