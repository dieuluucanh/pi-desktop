import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  BACKUP_DIR_ENV,
  BLOB_DIR_ENV,
  HOST_BUILD_ENV,
  HOST_ROLE_ENV,
  NODE_BIN_ENV,
  NPM_CLI_ENV,
  ROLE_FLAG,
  SAFE_MODE_ENV,
  SERVICE_ENV,
  SERVICE_FLAG,
  SESSION_ID_ENV,
  WORKFLOW_BUNDLE_DIR_ENV,
  isHostRole,
  type HostRole,
} from "../shared/host-protocol";
import { resolveCheckpointExtension } from "./checkpoint-extension";
import { resolveWorkflowBuiltin, type WorkflowBuiltinResolution } from "./workflow-builtin";
import { createControlCore } from "./control-core";
import { createAttachmentTransferStore } from "./attachment-transfer";
import { createAttachmentImagePreparationStore } from "./attachment-image-preparation";
import { prepareRasterImage } from "../attachments/prepare-image";
import { createSdkImageEncoder } from "./sdk/attachment-image";
import { dispatchSdkAttachments } from "./sdk/attachments";
import {
  readAttachmentSubmissionAssociations,
  readAttachmentSubmissionHistory,
} from "./sdk/attachment-submission";
import { createExtensionRendererRegistry } from "./extension-renderers";
import { createFooterFacts } from "./footer-facts";
import { createExtensionUiBridge, createExtensionUiPort } from "./extension-ui";
import {
  createNodeFileListingIo,
  createNodeModelsFileIo,
  createNodeProjectIo,
  createNodeSettingsFileIo,
  createNodeWorkspaceFileIo,
} from "./file-io";
import { listWorkspaceFiles } from "../workspace/file-listing";
import { readWorkspaceFile, writeWorkspaceFile } from "../workspace/workspace-files";
import { inspectProject } from "./project-inspect";
import { createProjectTrust } from "./project-trust";
import { createProviderLoginHandlers } from "./provider-login";
import { PACKAGE_MUTATION_METHODS, PackageError } from "./packages";
import { SAFE_MODE_PACKAGE_REFUSAL } from "./safe-mode";
import type { CustomProviderStore } from "./custom-providers";
import type { ProviderPort } from "./providers";
import { createSessionCore, type SessionCore } from "./session-core";
import { createSdkContributionBridge, createSdkEventBus } from "./sdk/contributions";
import { createSdkComposerTransformHost } from "./sdk/composer-transform";
import { createSessionCatalog } from "./session-catalog";
import { createHostService, type HostHandler, type HostService } from "./service";
import {
  ProjectTrustStore,
  SessionManager,
  createSdkCustomProviderStore,
  createSdkBashPort,
  readSdkChangelog,
  createSdkCommandRunner,
  createSdkExtensionBinder,
  createSdkKeybindingPort,
  createSdkModelScope,
  createSdkPackagePort,
  createSdkProviderPort,
  createSdkResourceInspector,
  createSdkSessionRuntime,
  createSdkSettingsPort,
  createSdkShortcutRunner,
  createSdkThemePort,
  createSdkTuiSurface,
  createThemeSettingsManager,
  hasTrustRequiringProjectResources,
  listAllSessions,
  observeSdkModelChanges,
  renameStoredSession,
  thinkingByModel,
  VERSION,
} from "./sdk";

/**
 * Pi host entry point — the process that runs the Pi SDK (plan D4, D16).
 *
 * Two shapes:
 *
 * 1. **CLI shape** (default): behaves exactly like the `pi` binary by delegating
 *    to the SDK's exported `main()`. The bundled `bin/pi` shim points here, so
 *    extensions that shell out to `pi` (workflow's `explore` subagent, reviewer
 *    subagents) keep working with no global install (plan D16, risk R4).
 *
 * 2. **Service shape** (`--service`, or `PI_DESKTOP_HOST_MODE=service`): the
 *    JSONL protocol the Electron main process drives (plan step 4). Session
 *    semantics are injected in plan step 5.
 *
 * Service mode is selected only by an explicit flag or environment variable, so
 * no legitimate `pi` argument can ever be shadowed by the app.
 */

export const BLOB_DIR_DEFAULT = join(tmpdir(), "pi-desktop-blobs");

// Re-exported so the supervisor and tests import the protocol constants from the
// host entry point as well as from `src/shared/host-protocol.ts`.
export { SERVICE_ENV, SERVICE_FLAG, SESSION_ID_ENV };

export type HostInvocation = { mode: "cli"; args: string[] } | { mode: "service"; args: string[] };

export function classifyInvocation(
  argv: readonly string[],
  env: Record<string, string | undefined> = {},
): HostInvocation {
  const wantsService = argv.includes(SERVICE_FLAG) || env[SERVICE_ENV] === "service";
  const args = argv.filter((arg) => arg !== SERVICE_FLAG);
  return wantsService ? { mode: "service", args } : { mode: "cli", args };
}

/** Delegates to the Pi coding agent CLI (the SDK's `main`), via the SDK boundary. */
export async function runCli(args: readonly string[]): Promise<void> {
  const { runSdkCli } = await import("./sdk/index");
  await runSdkCli(args);
}

function flagValue(args: readonly string[], flag: string): string | null {
  const index = args.indexOf(flag);
  if (index === -1) return null;
  return args[index + 1] ?? null;
}

/**
 * Builds the session core with the real SDK adapters. Split out so the service
 * loop stays readable and the SDK import stays inside `src/host/sdk`.
 */
/**
 * The bundled checkpoint extension's path (git-checkpoint plan step 24).
 *
 * `vite.host.config.ts` emits it as a *sibling* of the host bundle
 * (`out/host/pi-checkpoints.mjs`), because a runtime extension loader needs a
 * real file — asar is unpacked but not readable through `import()`. Resolution
 * is lazy and failure-tolerant: a dev tree that has not rebuilt, or a host run
 * outside a bundle, simply has no extension.
 */
export function resolveCheckpointExtensionPath(
  hostModuleUrl: string,
  exists: (target: string) => boolean,
): string | null {
  const target = fileURLToPath(new URL("./pi-checkpoints.mjs", hostModuleUrl));
  return exists(target) ? target : null;
}

/** Node's `existsSync`, injected so the resolver is testable without a bundle. */
function extensionFileExists(target: string): boolean {
  try {
    return statSync(target).isFile();
  } catch {
    return false;
  }
}

/** Any path (directory or file) that exists; injected into the resolver too. */
function pathExists(target: string): boolean {
  try {
    return existsSync(target);
  } catch {
    return false;
  }
}

/**
 * The bundled Workflow builtin for this host process (plan step 27).
 *
 * Main resolved the staged directory (packaged `resources/extensions/workflow`
 * or the development `resources/`/`out/` copies) and passed it as
 * {@link WORKFLOW_BUNDLE_DIR_ENV}; this host verifies the identity document and
 * registers `builtin:workflow`. The SDK still owns enable/disable
 * (`-builtin:workflow`, project trust) and replacement by an installed copy.
 *
 * Safe mode resolves to "nothing registered" without reading the disk, and an
 * absent/invalid artifact is reported rather than replaced by a checkout or a
 * runtime install.
 */
export function resolveHostWorkflowBuiltin(
  env: Record<string, string | undefined>,
  dependencies: {
    safeMode?: boolean;
    exists?(target: string): boolean;
    readFile?(target: string): string;
  } = {},
): WorkflowBuiltinResolution {
  const exists = dependencies.exists ?? pathExists;
  return resolveWorkflowBuiltin({
    ...(dependencies.safeMode ? { safeMode: true } : {}),
    bundleDir: env[WORKFLOW_BUNDLE_DIR_ENV]?.trim() || null,
    exists,
    readFile: dependencies.readFile ?? ((target) => readFileSync(target, "utf8")),
  });
}

function createCore(options: {
  cwd: string;
  agentDir: string;
  emit: (event: string, payload?: unknown, sessionId?: string) => void;
  npmCommand?: readonly string[] | null;
  backupDir?: string;
  safeMode?: boolean;
  checkpointsExtensionPath?: string | null;
  workflowBuiltin?: WorkflowBuiltinResolution | null;
  bindSession?: (session: never, runtime: never) => Promise<void>;
}): SessionCore {
  const trustStore = new ProjectTrustStore(options.agentDir);
  const settingsIo = createNodeSettingsFileIo();
  const modelsIo = createNodeModelsFileIo();
  const fileListingIo = createNodeFileListingIo();
  // One shared bus per host process: the runtime loader receives this instance,
  // so an extension's `pi.events` and the contribution bridge are the same bus.
  const contributionBus = createSdkEventBus();
  // Profile keybindings (plan step 15): one port for the whole host process.
  const keybindingPort = createSdkKeybindingPort({ agentDir: options.agentDir, io: modelsIo });

  return createSessionCore({
    cwd: options.cwd,
    agentDir: options.agentDir,
    ...(options.npmCommand ? { npmCommand: options.npmCommand } : {}),
    ...(options.safeMode ? { safeMode: true } : {}),
    ...(options.checkpointsExtensionPath
      ? { checkpointsExtensionPath: options.checkpointsExtensionPath }
      : {}),
    ...(options.workflowBuiltin ? { workflowBuiltin: options.workflowBuiltin } : {}),
    ...(options.bindSession ? { bindSession: options.bindSession as never } : {}),
    emit: options.emit,
    listAttachmentSubmissions: (session) => readAttachmentSubmissionAssociations(session as never),
    listAttachmentSubmissionHistory: (session) => readAttachmentSubmissionHistory(session as never),
    dispatchAttachmentPrompt: (input) =>
      dispatchSdkAttachments({
        session: input.session as never,
        turnId: input.turnId,
        attemptId: input.attemptId,
        planId: input.planId,
        sourceTextSha256: input.sourceTextSha256,
        scope: input.scope,
        assets: input.assets,
        expectedModel: input.expectedModel,
        text: input.text,
        images: input.images,
        revalidate: input.revalidate,
        isCurrent: input.isCurrent,
        ...(input.onLateFailure ? { onLateFailure: input.onLateFailure } : {}),
      }),
    createAttachmentTransferStore: (current) =>
      createAttachmentTransferStore({
        now: Date.now,
        current,
        sha256: (bytes) => createHash("sha256").update(bytes).digest("hex"),
        schedule: (delay, callback) => {
          const timer = setTimeout(callback, delay);
          return () => clearTimeout(timer);
        },
      }),
    // Public SDK image preparation runs only in the host: main stages an
    // owner-checked original, the host validates and resizes it, and main pulls
    // the bytes back and persists its own immutable representation.
    createAttachmentImagePreparation: () =>
      createAttachmentImagePreparationStore({
        now: Date.now,
        sha256: (bytes) => createHash("sha256").update(bytes).digest("hex"),
        schedule: (delay, callback) => {
          const timer = setTimeout(callback, delay);
          return () => clearTimeout(timer);
        },
        encode: (input) => prepareRasterImage(input.bytes, createSdkImageEncoder(), input.limits),
      }),
    trustStore,
    contributionBus,
    createContributionBridge: (host) =>
      createSdkContributionBridge({
        host,
        bus: contributionBus,
        onError: (error) => console.error("[contributions]", error),
      }),
    // Source-bound composer operations (prompt-refinement row 14): the SDK
    // adapter supplies live command provenance, the companion string handler
    // invocation and the CSPRNG; the host core owns the job/grants/rendezvous.
    createComposerTransformHost: (options) =>
      createSdkComposerTransformHost({
        ...options,
        clock: {
          now: () => Date.now(),
          setTimeout: (callback, ms) => setTimeout(callback, ms),
          clearTimeout: (handle) => clearTimeout(handle as Parameters<typeof clearTimeout>[0]),
        },
        onError: (error) => {
          options.onError?.(error);
          console.error("[composer-transform]", error);
        },
        log: (line) => {
          console.error(`[composer-transform] ${line}`);
          options.log?.(line);
        },
      }),
    requiresTrust: (cwd) => hasTrustRequiringProjectResources(cwd),
    // Settings writes use the session's own manager for the session cwd, so a
    // change is visible to this session without a second manager (plan step 12).
    createSettingsPort: (manager, sessionCwd) =>
      createSdkSettingsPort({
        agentDir: options.agentDir,
        cwd: sessionCwd,
        io: settingsIo,
        ...(options.backupDir ? { backupDir: options.backupDir } : {}),
        ...(manager ? { manager: manager as never } : {}),
        ...(options.npmCommand ? { npmCommand: options.npmCommand } : {}),
      }),
    newSessionManager: (cwd, sessionDir) => SessionManager.create(cwd, sessionDir) as never,
    openSessionManager: (sessionFile, cwd, sessionDir) =>
      SessionManager.open(sessionFile, sessionDir, cwd) as never,
    listFiles: (cwd, options) => listWorkspaceFiles(createNodeFileListingIo(), cwd, options),
    // Workspace file access (plan step 23): one node adapter, rooted at the
    // session cwd by the guard inside `workspace-files.ts`.
    readWorkspaceFile: (root, path, options) =>
      readWorkspaceFile(createNodeWorkspaceFileIo(), root, path, options ?? {}),
    writeWorkspaceFile: (root, path, text) =>
      writeWorkspaceFile(createNodeWorkspaceFileIo(), root, path, text),
    // Themes (plan step 15) resolve against the session's own manager and
    // loader when a session is open, so the catalogue is the running truth.
    createThemePort: (input) =>
      createSdkThemePort({
        agentDir: options.agentDir,
        cwd: options.cwd,
        manager: input.manager as never,
        loaderThemes: input.loader,
        io: modelsIo,
        listing: fileListingIo,
      }),
    keybindingPort,
    // Extension shortcuts (plan step 15) run through the live runner with
    // the app's effective bindings, so a user remap is honoured.
    wrapShortcutRunner: (runner) => createSdkShortcutRunner(runner as never),
    // Extension commands: direct execution and argument completion through
    // the live runner (2026-10-24 command parity plan).
    wrapCommandRunner: (runner) => createSdkCommandRunner(runner as never),
    // `!`/`!!` runs go through Pi's `user_bash` hook first (plan step 7), so an
    // extension can supply operations or replace the execution.
    createBashPort: (session) => createSdkBashPort(session.extensionRunner),
    // `/changelog` reads Pi's packaged CHANGELOG.md through the file port.
    readChangelog: () => readSdkChangelog((path) => settingsIo.read(path)),
    // Extension-driven model/thinking selections (`/profile`, role switches)
    // are announced only on the extension runner; refresh the snapshot from
    // that broadcast so the header/footer follow the live session.
    observeModelChanges: observeSdkModelChanges,
    // Per-model thinking capabilities for the model picker preview (2026-10-31
    // UI plan). The SDK call stays in `src/host/sdk/model-thinking.ts`.
    describeModelThinking: thinkingByModel,
    // Resolve and rewrite the model scope (`enabledModels`) for the live scope
    // methods. The session-creation resolution lives in `createSdkSessionRuntime`.
    modelScope: createSdkModelScope(),
    createRuntime: async (request) => {
      // Annotated with the adapter's own parameter type: if the SDK adapter ever
      // requires another field, this line fails to compile instead of drifting.
      const runtimeRequest: Parameters<typeof createSdkSessionRuntime>[0] = {
        cwd: request.cwd,
        agentDir: request.agentDir,
        sessionManager: request.sessionManager as never,
        eventBus: contributionBus,
        ...(request.npmCommand ? { npmCommand: request.npmCommand } : {}),
        ...(request.projectTrusted === undefined ? {} : { projectTrusted: request.projectTrusted }),
        // The staged Workflow artifact is a NAMED BUILTIN, so the loader needs
        // the resolved factory. Dropping it here meant the builtin was resolved
        // and reported as "registered" while never actually loading: the app had
        // no Workflow commands, no contributions and no refine control, which is
        // why `/prompt` looked like a no-op.
        ...(request.workflowBuiltin ? { workflowBuiltin: request.workflowBuiltin } : {}),
        // Phase timings for the last open (2026-11-07 plan): the adapter owns
        // services/scope/session, the core owns trust/bind/reconcile.
        ...(request.onPhase ? { onPhase: request.onPhase } : {}),
      };
      const created = await createSdkSessionRuntime(runtimeRequest);
      return { runtime: created.runtime, session: created.session };
    },
  });
}

/** Which core a host process builds (plan D-A3): flag first, then environment. */
export function resolveHostRole(
  args: readonly string[] = [],
  env: Record<string, string | undefined> = {},
): HostRole {
  const fromFlag = flagValue(args, ROLE_FLAG);
  if (isHostRole(fromFlag)) return fromFlag;
  const fromEnv = env[HOST_ROLE_ENV];
  return isHostRole(fromEnv) ? fromEnv : "session";
}

/**
 * The control core's real adapters: settings, providers/credentials and the
 * profile-wide session list. Deliberately no session runtime — a control host
 * never owns an `AgentSession` (plan D-A3).
 */
function createControlHostCore(options: {
  cwd: string;
  agentDir: string;
  backupDir?: string;
  safeMode?: boolean;
  providers: ProviderPort;
  customProviders: CustomProviderStore;
  npmCommand?: readonly string[] | null;
  workflowBuiltin?: WorkflowBuiltinResolution | null;
}) {
  const trust = createProjectTrust({
    store: new ProjectTrustStore(options.agentDir),
    requiresTrust: (cwd) => hasTrustRequiringProjectResources(cwd),
  });
  const projectIo = createNodeProjectIo();
  const modelsIo = createNodeModelsFileIo();
  const fileListingIo = createNodeFileListingIo();
  // One cache and one host-side search path for the session browser. The full
  // text stays here; `session.list` only sends the bounded projection.
  const sessionCatalog = createSessionCatalog({ loadAll: () => listAllSessions() });

  return createControlCore({
    // One port; it resolves a `SettingsManager` per project cwd on demand, so a
    // project's settings are editable with no session open (plan step 12). Trust
    // comes from the same store the session flow uses, so an untrusted project
    // refuses project writes exactly as Pi does.
    settings: createSdkSettingsPort({
      agentDir: options.agentDir,
      cwd: options.cwd,
      io: createNodeSettingsFileIo(),
      ...(options.backupDir ? { backupDir: options.backupDir } : {}),
      isProjectTrusted: (cwd) => trust.status(cwd).trusted,
    }),
    listSessions: () => sessionCatalog.all(),
    listSessionPage: (query) => sessionCatalog.page(query),
    disposeCatalog: () => sessionCatalog.dispose(),
    // Renaming a closed session goes through `SessionManager`, the SDK's own
    // writer — the control host still never builds an `AgentSession`.
    renameSession: async (sessionFile, name) => renameStoredSession(sessionFile, name),
    // The port is lazy: no `ModelRuntime` is built until the Connections view
    // (or onboarding) asks for providers.
    providers: options.providers,
    customProviders: options.customProviders,
    // Packages (plan step 14): install/update/remove through Pi's package
    // manager, with the bundled npm as a runtime-only override so installs work
    // even when `npm` is absent from PATH.
    packages: createSdkPackagePort({
      agentDir: options.agentDir,
      defaultCwd: options.cwd,
      ...(options.npmCommand ? { npmCommand: options.npmCommand } : {}),
      isProjectTrusted: (cwd) => trust.status(cwd).trusted,
    }),
    trust,
    defaultCwd: options.cwd,
    // The hub loads resources for a project on demand, so it works with no
    // session open; an untrusted project keeps its project resources hidden.
    resources: createSdkResourceInspector({
      agentDir: options.agentDir,
      cwd: options.cwd,
      isProjectTrusted: (cwd) => trust.status(cwd).trusted,
      ...(options.safeMode ? { safeMode: true } : {}),
      ...(options.workflowBuiltin ? { workflowBuiltin: options.workflowBuiltin } : {}),
    }),
    ...(options.workflowBuiltin ? { workflowBuiltin: options.workflowBuiltin } : {}),
    // Profile keybindings and the theme catalogue (plan step 15) work with no
    // session open; the theme port is built per project cwd over a fresh
    // settings manager, exactly as the control settings port does.
    keybindings: createSdkKeybindingPort({ agentDir: options.agentDir, io: modelsIo }),
    createThemePort: (cwd) =>
      createSdkThemePort({
        agentDir: options.agentDir,
        cwd,
        manager: createThemeSettingsManager(cwd, options.agentDir),
        io: modelsIo,
        listing: fileListingIo,
      }),
    projectInspect: (cwd) =>
      inspectProject(cwd, {
        io: projectIo,
        agentDir: options.agentDir,
        trust,
        joinPath: join,
      }),
  });
}

/**
 * The bundled `[node, npm-cli.js]` command (plan step 14), when the supervisor
 * provided both paths. `null` means the host has no runtime npm override and
 * package operations fall back to PATH.
 */
export function resolveNpmCommand(env: Record<string, string | undefined>): string[] | null {
  const nodePath = env[NODE_BIN_ENV]?.trim();
  const npmCli = env[NPM_CLI_ENV]?.trim();
  if (!nodePath || !npmCli) return null;
  return [nodePath, npmCli];
}

/**
 * Runs the host protocol service on stdio until the supervisor shuts it down.
 * Returns only when the process is about to exit.
 */
export function runService(
  args: readonly string[] = [],
  env: Record<string, string | undefined> = process.env,
): Promise<void> {
  const blobDir = env[BLOB_DIR_ENV]?.trim() || BLOB_DIR_DEFAULT;
  const backupDir = env[BACKUP_DIR_ENV]?.trim() || undefined;
  const agentDir = env.PI_CODING_AGENT_DIR?.trim() || join(process.cwd(), ".pi", "agent");
  const bridgePort = flagValue(args, "--port") ?? env.PI_OFFICE_BRIDGE_PORT ?? null;
  const cwd = flagValue(args, "--cwd") ?? process.cwd();
  const role = resolveHostRole(args, env);
  const safeMode = env[SAFE_MODE_ENV] === "1";
  const npmCommand = resolveNpmCommand(env);

  return new Promise<void>((resolve) => {
    // The core is built before the service (which owns the frame writer), so the
    // emitter is forwarded through this small indirection.
    const forward = {
      emit: (
        _event: string,
        _payload?: unknown,
        _sessionId?: string,
        _sessionEpoch?: number,
      ): void => undefined,
    };
    // Filled after the core exists. Extension UI events are process-global, so
    // without this default every `oi.*` frame would arrive with no session id
    // and could be mistaken for the replacement session (2026-11-06 loop).
    let coreIdentity = (): { sessionId: string | null; epoch: number } => ({
      sessionId: null,
      epoch: 0,
    });

    // The control host owns the app-wide credential surface, so its provider port
    // is shared by the `providers.*` handlers and the login bridge below.
    //
    // The extension-sources input is a THUNK evaluated at the port's first
    // `ensure()` (first `providers.*`/`text.*` request), never at construction:
    // `workflowBuiltin` is resolved further down, and snapshotting it here
    // would hand the port an unfinished value. Trust uses the same store and
    // predicate `createControlHostCore` uses, so an untrusted control-host
    // project keeps its resources hidden exactly as Pi does. (2026-12-25 plan,
    // step 3.)
    const providerPort =
      role === "control"
        ? createSdkProviderPort({
            agentDir,
            resolveExtensionSources: () => {
              const extensionTrust = createProjectTrust({
                store: new ProjectTrustStore(agentDir),
                requiresTrust: (target) => hasTrustRequiringProjectResources(target),
              });
              return {
                cwd,
                isProjectTrusted: (target: string) => extensionTrust.status(target).trusted,
                safeMode,
                workflowBuiltin,
              };
            },
          })
        : null;
    const customProviderStore = providerPort
      ? createSdkCustomProviderStore({
          modelsPath: join(agentDir, "models.json"),
          io: createNodeModelsFileIo(),
        })
      : null;

    // Extension UI (plan step 16) exists only for session hosts: a control host
    // never owns an `AgentSession`, so it has no extensions to bind. The port
    // owns dialogs, statuses, widgets and the composer mirror; its `bindSession`
    // callback installs Pi's real `ExtensionUIContext` on each attached session.
    const uiPort =
      role === "control"
        ? null
        : createExtensionUiPort({
            emit: (event, payload) => forward.emit(event, payload, undefined),
          });
    // The TUI surface (plan step 17) renders extension components to ANSI frames
    // and routes the renderer's key bytes back to them. It shares the UI port's
    // `onTerminalInput` handlers, which must run before the focused component.
    const tuiSurface =
      uiPort === null
        ? null
        : createSdkTuiSurface({
            emit: (event, payload) => forward.emit(event, payload, undefined),
            terminalInput: () => uiPort.terminalInputHandlers(),
          });
    // Extension-owned renderers (plan step 18) run in the host and return ANSI
    // lines for tool cards, custom messages and custom entries. Session hosts
    // only: a control host has no runner to render from.
    const rendererRegistry =
      uiPort === null
        ? null
        : createExtensionRendererRegistry({
            emit: (event, payload) => forward.emit(event, payload, undefined),
          });
    const keybindingIo = createNodeModelsFileIo();
    const keybindingPort = createSdkKeybindingPort({ agentDir, io: keybindingIo });
    const readKeybindings = async (): Promise<Record<string, unknown>> => {
      const text = await keybindingPort.read();
      if (!text) return {};
      try {
        const parsed = JSON.parse(text) as unknown;
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : {};
      } catch {
        // A malformed keybindings.json is surfaced by the Settings view; the
        // surface falls back to defaults rather than failing to bind.
        return {};
      }
    };
    // The footer's git probe is per host process: a watcher is started only
    // while an extension footer is subscribed, so an idle session costs nothing.
    const footerGitIo = createNodeProjectIo();
    const bindSession =
      uiPort && tuiSurface
        ? createSdkExtensionBinder({
            port: uiPort,
            tuiSurface,
            ...(rendererRegistry ? { renderers: rendererRegistry } : {}),
            readKeybindings,
            // A custom footer gets the real branch/provider facts Pi provides
            // (row 28): the branch is polled only while a footer is subscribed,
            // and the provider count follows the live session model runtime.
            footerFacts: (session, runtime) =>
              createFooterFacts({
                cwd: runtime.cwd,
                io: footerGitIo,
                availableProviderCount: () => {
                  const available = session.modelRuntime?.getAvailableSnapshot?.() ?? [];
                  return new Set(
                    available
                      .map((model) => model.provider)
                      .filter((provider): provider is string => typeof provider === "string"),
                  ).size;
                },
              }),
            emit: (event, payload, sessionId) => forward.emit(event, payload, sessionId),
          })
        : null;

    // Resolved before the core is built: safe mode ignores it entirely, and the
    // capability reported on `host.hello` says which copy was found. A profile
    // clone or npm install wins over the bundled fallback; only the bundled
    // copy is passed through `additionalExtensionPaths` (the other two are
    // discovered by Pi's loader).
    const checkpointExtension = resolveCheckpointExtension({
      hostModuleUrl: import.meta.url,
      agentDir,
      exists: extensionFileExists,
      ...(safeMode ? { safeMode: true } : {}),
    });
    const checkpointExtensionPath = checkpointExtension.path;

    // The bundled Workflow builtin (plan step 27), resolved once per host
    // process: the session runtime and the Extensions hub's control-host loader
    // must register the same named builtin, so one resolution feeds both. Main
    // chose the staged directory (including an explicit override) and safe mode
    // short-circuits without touching the disk.
    const workflowBuiltin = resolveHostWorkflowBuiltin(env, { safeMode });

    const core =
      providerPort && customProviderStore
        ? createControlHostCore({
            cwd,
            agentDir,
            ...(backupDir ? { backupDir } : {}),
            ...(safeMode ? { safeMode: true } : {}),
            ...(npmCommand ? { npmCommand } : {}),
            providers: providerPort,
            customProviders: customProviderStore,
            ...(workflowBuiltin ? { workflowBuiltin } : {}),
          })
        : createCore({
            cwd,
            agentDir,
            ...(backupDir ? { backupDir } : {}),
            ...(safeMode ? { safeMode: true } : {}),
            // Safe mode never even resolves the path: the loader-options helper
            // would ignore it, and reporting the capability as true would be a
            // lie the rail then acts on.
            ...(safeMode || checkpointExtensionPath === null
              ? {}
              : { checkpointsExtensionPath: checkpointExtensionPath }),
            ...(npmCommand ? { npmCommand } : {}),
            ...(bindSession ? { bindSession } : {}),
            ...(workflowBuiltin ? { workflowBuiltin } : {}),
            emit: (event, payload, sessionId) => forward.emit(event, payload, sessionId),
          });

    if ("identity" in core && typeof core.identity === "function") {
      coreIdentity = () => core.identity();
    }

    const handlers: Partial<Record<string, HostHandler>> = { ...core.handlers() };
    // Safe mode (plan step 22) is enforced at the composition root: installing or
    // removing a package is the one mutation that could re-introduce third-party
    // code, so every package mutation is refused outright.
    if (safeMode) {
      for (const method of PACKAGE_MUTATION_METHODS) {
        handlers[method] = async () => {
          throw new PackageError(SAFE_MODE_PACKAGE_REFUSAL, "safe_mode");
        };
      }
    }
    if (uiPort) Object.assign(handlers, uiPort.handlers());
    if (tuiSurface) Object.assign(handlers, tuiSurface.handlers());
    if (rendererRegistry) Object.assign(handlers, rendererRegistry.handlers());

    // Provider OAuth login is a control-host flow that reuses the `oi.respond`
    // answer path for its prompts (plan step 9, slice 3). It needs its own
    // bridge because the UI port is session-only.
    const ui = createExtensionUiBridge({
      emit: (event, payload) => forward.emit(event, payload, undefined),
    });
    const providerLogin = providerPort
      ? createProviderLoginHandlers({
          resolvePort: () => providerPort,
          emit: (event, payload) => forward.emit(event, payload, undefined),
          request: (method, params) => ui.request(method, params),
        })
      : null;
    if (providerLogin) {
      Object.assign(handlers, ui.handlers());
      Object.assign(handlers, providerLogin.handlers());
    }

    const service: HostService = createHostService({
      stdin: process.stdin,
      stdout: process.stdout,
      blobDir,
      handlers,
      // The control core owns no session, so it reports no open timings.
      lastOpen: () => {
        if (!("lastOpenTimings" in core)) return null;
        return typeof core.lastOpenTimings === "function" ? core.lastOpenTimings() : null;
      },
      info: {
        sessionId: flagValue(args, "--session") ?? env[SESSION_ID_ENV] ?? null,
        cwd,
        bridgePort: bridgePort === null ? null : Number(bridgePort),
        nodeVersion: process.version,
        piVersion: VERSION,
        role,
        startedAt: Date.now(),
        buildId: env[HOST_BUILD_ENV]?.trim() || null,
        // A stale host never reaches this line at all, so "false" here means
        // exactly what the rail reads it as (R9).
        capabilities: {
          checkpointsExtension: checkpointExtension.source !== null,
          checkpointExtensionSource: checkpointExtension.source,
          workflowBuiltin: {
            registered: workflowBuiltin.registered,
            version: workflowBuiltin.version,
            source: workflowBuiltin.source,
            replaceable: workflowBuiltin.replaceable,
            path: workflowBuiltin.path,
            disabledBy: workflowBuiltin.disabledBy,
          },
          // Advertise only what this core actually wired; a control host or a
          // build missing a required port reports null.
          attachmentDeliveryVersion:
            "attachmentDeliverySupport" in core &&
            typeof core.attachmentDeliverySupport === "function"
              ? core.attachmentDeliverySupport()
              : null,
        },
      },
      onShutdown: () => {
        service.stop();
        ui.dispose("the host is shutting down");
        uiPort?.dispose("the host is shutting down");
        tuiSurface?.dispose("the host is shutting down");
        rendererRegistry?.dispose("the host is shutting down");
        providerLogin?.dispose();
        void core.dispose();
        // Give the response frame a tick to flush before the process ends.
        setTimeout(() => resolve(), 10);
      },
    });

    forward.emit = (event, payload, sessionId, sessionEpoch) => {
      const identity = coreIdentity();
      service.emit(
        event,
        payload,
        sessionId ?? identity.sessionId ?? undefined,
        sessionEpoch ?? identity.epoch,
      );
    };
    service.start();
  });
}

export async function hostMain(
  argv: readonly string[],
  env: Record<string, string | undefined> = process.env,
): Promise<void> {
  const invocation = classifyInvocation(argv, env);
  if (invocation.mode === "service") {
    await runService(invocation.args, env);
    return;
  }
  await runCli(invocation.args);
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  hostMain(process.argv.slice(2), process.env)
    .then(() => {
      process.exit(0);
    })
    .catch((error: unknown) => {
      const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
      process.stderr.write(`pi-desktop host failed: ${detail}\n`);
      process.exit(1);
    });
}
