/**
 * The staged Workflow bundle's identity document (plan steps 26–27).
 *
 * `scripts/stage-workflow-bundle.mjs` writes `workflow-bundle.json` next to the
 * pinned artifact. This module is the **pure** half of the reader: constants,
 * the document types and structural parsers. It imports nothing (no Node path
 * or filesystem module), so both the Electron main process (which resolves
 * the directory layout) and the Pi host process (which turns the staged copy
 * into `builtin:workflow`) agree on what a usable bundle is without the host
 * reaching into `src/main`.
 *
 * The parser is deliberately strict and returns `null` for anything that is not
 * the pinned schema, so a truncated or hand-edited document can never be
 * mistaken for a usable bundle.
 */

/**
 * True for the canonical Workflow publisher's own composer control.
 *
 * A PRESENTATION identity only. Workflow's published `checked` flag is the
 * legacy Terminal one-shot arm; Desktop has no arming step, so that flag is
 * never projected and never accepted as an override. Every other publisher
 * keeps its checked/armed contract untouched.
 */
export function isWorkflowComposerControl(control: { ownerId: string }): boolean {
  return control.ownerId === WORKFLOW_OWNER_ID;
}

/** Directory name of the staged copy (`<resources>/extensions/workflow`). */
export const WORKFLOW_BUNDLE_DIR = "workflow";
/** The identity document inside that directory. */
export const WORKFLOW_BUNDLE_METADATA = "workflow-bundle.json";
/** The artifact's entry module (a factory, like any Pi extension). */
export const WORKFLOW_BUNDLE_ENTRY = "index.ts";
/** The npm name the lock pins; the staged copy is always this package. */
export const WORKFLOW_PACKAGE_NAME = "@dieulc/workflow";
/** The owner the staged artifact publishes on the generic contribution bus. */
export const WORKFLOW_OWNER_ID = "@dieulc/workflow";
/** The public command behind the staged built-in refinement control. */
export const WORKFLOW_PUBLIC_COMMAND = "prompt";
/**
 * The legacy one-shot arm command Desktop no longer honours as an arm. It is
 * still recognised by exact source so a Desktop session can explain the change
 * instead of silently toggling a control the renderer ignores.
 */

/** The builtin resource name the SDK resolves for the staged artifact. */
export const WORKFLOW_BUILTIN_NAME = "workflow";
/** The builtin resource path Pi reports for that registration. */
export const WORKFLOW_BUILTIN_PATH = `builtin:${WORKFLOW_BUILTIN_NAME}`;
/** Bumped only with a document the old readers cannot understand. */
export const WORKFLOW_BUNDLE_SCHEMA = 1;
/** Explicit staged-directory override (development, tests, support). */
export const WORKFLOW_BUNDLE_OVERRIDE_ENV = "PI_DESKTOP_WORKFLOW_BUNDLE";

export type WorkflowBundleSource = "override" | "packaged" | "dev-resources" | "dev-out";

/**
 * One command's live source identity, narrowed for renderer-safe comparison.
 * Path/source/scope only: never a credential, a path outside the extension tree
 * or a diagnostic dump.
 */
export interface WorkflowCommandSourceIdentity {
  path: string | null;
  source: string | null;
  scope: string | null;
}

/**
 * Renderer-safe refinement provenance for one live session (prompt-refinement
 * follow-up). The **host** resolves this from live registrations and the
 * actually-registered artifact; the renderer never guesses from a path suffix.
 */
export interface WorkflowRefinementProvenance {
  /** Owner id the Workflow publisher uses on the contribution bus. */
  ownerId: typeof WORKFLOW_OWNER_ID;
  /** The public command the control advertises, when a registration exists. */
  command: string | null;
  /**
   * True only when the live registration is the staged built-in identity: the
   * SDK's `builtin:workflow` path, or the exact entry path of the staged bundle
   * the host registered. A profile/npm copy is never reported as the builtin.
   */
  builtin: boolean;
  /** Winning copy kind, from live provenance (never a basename heuristic). */
  source: "builtin" | "installed" | "absent";
  /** The artifact version the host resolved, or null when it is not known. */
  version: string | null;
  /** The path/source the winning registration reported, for diagnostics. */
  identity: string | null;
  /** True when the host advertises a usable composer-transform binding. */
  ready: boolean;
  /**
   * The invocation name the typed entrance resolves to (`prompt`, or a
   * collision suffix the SDK assigned). Null when it is ambiguous or absent.
   */
  publicInvocation: string | null;
  /** Source identity of that public registration, for exact typed-command match. */
  publicSource: WorkflowCommandSourceIdentity | null;
  /**
   * True only when the canonical Workflow control resolves live: a published
   * `composer-control`, its same-owner toggle/transform actions, the declared
   * public command and companion from one extension source, and a negotiated
   * binding. This is a routing verdict, never an execution authority: the host
   * re-resolves every fact when `composer.transform` starts.
   */
  compatible: boolean;
  /** Why `compatible` is false, in bounded user-facing words. */
  incompatibleReason: string | null;
}

/**
 * Resolves the winning Workflow registration's kind from **exact** identity:
 * the SDK's builtin path, or the entry path of the staged bundle this host
 * registered. Anything else is an installed/other copy.
 *
 * This replaces the earlier "path ends with workflow/index.ts" heuristic, which
 * classified installed and npm copies as the builtin and therefore could never
 * tell a fixed override from the bundled artifact.
 */
export function resolveWorkflowRefinementSource(input: {
  sourceInfo: unknown;
  builtinPath?: string | null;
  stagedEntryPath?: string | null;
}): { builtin: boolean; identity: string | null } {
  if (input.sourceInfo === null || typeof input.sourceInfo !== "object") {
    return { builtin: false, identity: null };
  }
  const info = input.sourceInfo as Record<string, unknown>;
  const path = typeof info.path === "string" ? info.path : "";
  const source = typeof info.source === "string" ? info.source : "";
  const identity = path.length > 0 ? path : source.length > 0 ? `package:${source}` : null;
  if (identity === null) return { builtin: false, identity: null };
  const builtinPath = input.builtinPath ?? WORKFLOW_BUILTIN_PATH;
  const stagedEntry = input.stagedEntryPath ?? null;
  const builtin = identity === builtinPath || (stagedEntry !== null && identity === stagedEntry);
  return { builtin, identity };
}

export interface WorkflowBundleFileHash {
  path: string;
  sha256: string;
}

export interface WorkflowBundleMetadata {
  schema: number;
  package: string;
  version: string;
  entry: string;
  license: string;
  integrity: string;
  hostPeers: string[];
  files: WorkflowBundleFileHash[];
}

export interface WorkflowBundleResolution {
  ok: boolean;
  source: WorkflowBundleSource | null;
  dir: string | null;
  metadataPath: string | null;
  entryPath: string | null;
  /** Parsed and structurally validated metadata, when readable. */
  metadata: WorkflowBundleMetadata | null;
  problems: string[];
  hint: string | null;
}

const SAFE_RELATIVE = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._/-]+$/;

function isSafeRelativePath(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && SAFE_RELATIVE.test(value);
}

/**
 * Parse the staged `workflow-bundle.json`. Returns null for anything that is
 * not the pinned schema, so a hand-edited or truncated document cannot be
 * mistaken for a usable bundle.
 */
export function parseWorkflowBundleMetadata(value: unknown): WorkflowBundleMetadata | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const metadata = value as Record<string, unknown>;
  if (metadata.schema !== WORKFLOW_BUNDLE_SCHEMA) return null;
  if (metadata.package !== WORKFLOW_PACKAGE_NAME) return null;
  if (typeof metadata.version !== "string" || metadata.version.length === 0) return null;
  if (metadata.entry !== WORKFLOW_BUNDLE_ENTRY) return null;
  if (typeof metadata.license !== "string" || metadata.license.length === 0) return null;
  if (typeof metadata.integrity !== "string" || !metadata.integrity.startsWith("sha512-"))
    return null;
  if (!Array.isArray(metadata.hostPeers) || metadata.hostPeers.length === 0) return null;
  if (!metadata.hostPeers.every((peer) => typeof peer === "string" && peer.length > 0)) return null;
  if (!Array.isArray(metadata.files) || metadata.files.length === 0) return null;
  for (const file of metadata.files) {
    if (file === null || typeof file !== "object") return null;
    const record = file as Record<string, unknown>;
    if (!isSafeRelativePath(record.path)) return null;
    if (typeof record.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(record.sha256)) return null;
  }
  if (
    !metadata.files.some((file) => (file as WorkflowBundleFileHash).path === WORKFLOW_BUNDLE_ENTRY)
  ) {
    return null;
  }
  return {
    schema: WORKFLOW_BUNDLE_SCHEMA,
    package: metadata.package,
    version: metadata.version,
    entry: metadata.entry,
    license: metadata.license,
    integrity: metadata.integrity,
    hostPeers: [...(metadata.hostPeers as string[])],
    files: (metadata.files as WorkflowBundleFileHash[]).map((file) => ({
      path: file.path,
      sha256: file.sha256,
    })),
  };
}

/** True only for a resolution whose metadata document parses and names the entry. */
export function isUsableWorkflowBundle(
  resolution: WorkflowBundleResolution,
  metadata: unknown = resolution.metadata,
): boolean {
  if (!resolution.ok || !resolution.entryPath) return false;
  const parsed = parseWorkflowBundleMetadata(metadata);
  return parsed !== null && parsed.entry === WORKFLOW_BUNDLE_ENTRY;
}
