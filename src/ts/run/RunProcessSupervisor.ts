import { pathToFileURL } from "node:url";
import { CompilerOutput, type CompilerDiagnostic } from "./CompilerDiagnostics";
import { terminalLimits, type TerminalCreateResult } from "../terminal/TerminalTypes";
import { spawn, ChildProcess } from "child_process";
import { promises as fs } from "fs";
import path from "path";
import { dialog, ipcMain } from "electron";
import { Window } from "../Window";
import type { IpcHandlerRegistrar } from "../manager/IpcRouter";
import {
  RuntimeProbe,
  describeRunTarget,
  isRunStrategy,
} from "./RunTargets";
import {
  RuntimeResolver,
  type RuntimeResolverOptions,
} from "./RuntimeResolver";
import { record, requiresWorkspaceFile, substitute, type RunConfiguration } from "./RunConfigurations";
import { fileBuildStrategies, fileBuildStrategy, type FileBuildContext } from "./FileBuildStrategies";
import { artifactOutputPath, consumedArtifacts, dependencyOrder, freshArtifact, type BuildArtifact, type TaskStep } from "./BuildPipeline";
import { ProjectTaskDiscovery, npmTaskArguments, type ProjectTask } from "./ProjectTasks";
import { BuildOutputGuard } from "./BuildOutputGuard";
import { TaskOutputRedactor } from "./TaskOutput";
import { TaskError, type TaskCommand, type TaskPlan, type TaskState } from "./TaskExecution";
import { buildTerminalInvocation } from "./ShellCommand";
import {
  MAX_ARGUMENTS,
  MAX_ARGUMENT_BYTES,
  parseProgramArguments,
} from "./RunArguments";

/** Legacy Run IPC and task execution share the same per-window supervisor. */
export type RunState = TaskState;

export interface RunStartRequest {
  strategy: string;
  projectRoot: string;
  workspaceRoot: string;
  target: string;
  requestId?: string;
  /** Extra program arguments, already split by the renderer's dialog. */
  args?: string[];
  /** Where the program runs. `panel` streams into the Output view. */
  mode?: "panel" | "terminal";
}

export interface RunStartResult {
  ok: boolean;
  runId?: string;
  /** Present when the run could not start at all. */
  error?: { code: string; message: string };
}

/** Events pushed to the renderer, all tagged with the run they belong to. */
interface BuildDiagnosticDocument {
  path: string;
  uri: string;
  diagnostics: {
    severity: number;
    message: string;
    source: string;
    code?: string;
    origin: "build";
    range: { start: { line: number; character: number }; end: { line: number; character: number } };
  }[];
}

export type RunEvent =
  | { type: "diagnostics"; runId: string; workspace: string; targetPath: string; begin: boolean; documents: BuildDiagnosticDocument[] }
  | { type: "state"; runId: string; state: RunState; detail?: string; sessionId?: string }
  | { type: "runtime"; runId: string; executable: string; version: string | null; source: string }
  | { type: "system"; runId: string; text: string }
  | { type: "task"; runId: string; name: string; targetPath: string; requestId: string }
  | { type: "phase"; runId: string; phase: "building" | "running"; name: string; cwd: string }
  | { type: "output"; runId: string; stream: "stdout" | "stderr"; text: string }
  | {
      type: "exit";
      runId: string;
      exitCode: number | null;
      signal: string | null;
      durationMs: number;
      sessionId?: string;
      cancelled: boolean;
      timedOut: boolean;
      truncated: boolean;
    }
  | { type: "error"; runId: string; code: string; message: string; title: string };

/** How long a run may live before it is killed. Generous: a program may be slow. */
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
/** Output kept in memory for the renderer; beyond this the oldest is dropped. */
const MAX_STREAMED_CHARACTERS = 2 * 1024 * 1024;
/** Coalescing window for stdout/stderr chunks. */
const FLUSH_INTERVAL_MS = 16;
/** Projects share build outputs across windows of the same application. */
const buildOutputs = new BuildOutputGuard();

interface ActiveRun {
  id: string;
  taskId: string;
  buildOnly: boolean;
  workspace: string;
  generation: number;
  compiler?: Record<"stdout" | "stderr", CompilerOutput>;
  diagnosticDocuments: Map<string, BuildDiagnosticDocument>;
  redactors: Record<"stdout" | "stderr", TaskOutputRedactor>;
  child: ChildProcess | null;
  termination?: Promise<void>;
  terminal?: {
    open(command: TaskCommand): Promise<TerminalCreateResult>;
    ready(result: TerminalCreateResult): void;
    sessionId?: string;
    opening?: boolean;
  };
  buildAccess?: ReturnType<BuildOutputGuard["acquire"]>;
  builtArtifacts: Map<string, BuildArtifact>;
  cleanup?: (success: boolean) => Promise<void>;
  state: RunState;
  startedAt: number;
  cancelled: boolean;
  timedOut: boolean;
  truncated: boolean;
  streamedCharacters: number;
  pending: { stream: "stdout" | "stderr"; text: string }[];
  flushTimer: NodeJS.Timeout | null;
  timeoutTimer: NodeJS.Timeout | null;
  settled: boolean;
  /** The file this run belongs to, so the renderer can match it to a tab. */
  targetPath: string;
  /** The argv the program was started with, kept for Restart. */
  programArgs: string[];
  /** How the program was launched. */
  mode: "panel" | "terminal";
}

interface ConfiguredLaunch {
  file: unknown;
  args: string[];
  action: unknown;
  tasks: ProjectTask[];
  configurations?: RunConfiguration[];
}

export class RunProcessSupervisor {
  private readonly active = new Map<string, ActiveRun>();
  private readonly probe = new RuntimeProbe();
  private readonly discovery = new ProjectTaskDiscovery();
  private readonly preparing = new Set<string>();
  private readonly configuredLaunches = new Map<string, { runId: string; sessionId?: string; launch: ConfiguredLaunch }>();
  private readonly taskTerminals = new Map<string, string>();
  private readonly retainedBuilds = new Map<string, () => Promise<void>>();
  private workspaceGeneration = 0;
  private disposed = false;
  private readonly ipc: IpcHandlerRegistrar;
  private runCounter = 0;
  /**
   * The one runtime resolver, shared by panel runs and terminal runs.
   *
   * It is built from the window's own services (the Version Manager's managed
   * tools and NCE's embedded runtime) so a run uses exactly what the app knows
   * is installed, not a second opinion.
   */
  private readonly runtimes: RuntimeResolver;

  constructor(
    private readonly window: Window,
    ipc: IpcHandlerRegistrar = ipcMain as unknown as IpcHandlerRegistrar,
    runtimeOptions: RuntimeResolverOptions = {},
  ) {
    this.ipc = ipc;
    this.runtimes = new RuntimeResolver({
      managedTools: this.window.app?.versionManager?.managedTools ?? null,
      internalRuntime: this.window.resolveInternalRuntime ?? null,
      configuredExecutable: (runtime) => this.configuredRuntime(runtime),
      configuredCompiler: (language) => this.configuredRuntime(language),
      ...runtimeOptions,
    });
  }

  /**
   * An explicitly configured runtime, from settings.
   *
   * This is priority one in the resolver: a user who names an interpreter gets
   * that interpreter. An empty or absent setting returns null, which means
   * "resolve it normally".
   */
  private configuredRuntime(runtime: "node" | "python" | "c" | "cpp"): string | null {
    const settings = this.window.app?.settings;
    if (!settings || typeof settings.get !== "function") return null;
    const value = settings.get(`run.${runtime}.path`);
    return typeof value === "string" && value.trim() ? value.trim() : null;
  }

  handleIPC(): void {
    this.ipc.handle("Run:parseArguments", async (_event, input: unknown) =>
      parseProgramArguments(input),
    );
    this.ipc.handle("Run:start", async (_event, request: unknown) =>
      this.start(request),
    );
    this.ipc.handle("Run:stop", async (_event, runId: unknown) =>
      this.stop(runId),
    );
    this.ipc.handle("Run:resolve", async (_event, request: unknown) =>
      this.resolve(request),
    );
    this.ipc.handle("Run:list", async () => this.list());
    this.ipc.handle("Run:startTerminal", async (_event, request: unknown, size: unknown, workspaceKey: unknown) =>
      this.startTerminalRun(request, size, workspaceKey),
    );
    this.ipc.handle("Tasks:capabilities", () => fileBuildStrategies.map(({ language, label, extensions }) =>
      ({ language, label, extensions })));
    this.ipc.handle("Tasks:list", (_event, request) => this.taskResponse(async () => {
      const { workspace } = await this.taskWorkspace(request);
      const [data, projectTasks] = await Promise.all([
        this.configurationStore().load(workspace), this.discovery.list(workspace),
      ]);
      return { ...data, projectTasks };
    }));
    this.ipc.handle("Tasks:update", (_event, request) => this.taskResponse(async () => {
      const { input, workspace } = await this.taskWorkspace(request);
      const data = await this.configurationStore().update(workspace, input.update);
      return { ...data, projectTasks: await this.discovery.list(workspace) };
    }));
    this.ipc.handle("Tasks:pickWorkingDirectory", (_event, request) => this.taskResponse(async () => {
      const { workspace, assertCurrent } = await this.taskWorkspace(request);
      const parent = this.window.window;
      if (!parent || parent.isDestroyed())
        throw new TaskError("WINDOW_UNAVAILABLE", "The workspace window is unavailable.");
      const { canceled, filePaths } = await dialog.showOpenDialog(parent, {
        title: "Select Working Directory", defaultPath: workspace, properties: ["openDirectory"],
      });
      if (canceled || !filePaths[0]) return null;
      const directory = await this.workspacePath(workspace, filePaths[0], "directory");
      assertCurrent();
      const relative = path.relative(workspace, directory);
      // The working directory accepts workspace-relative paths and substitutions.
      if (relative.includes("${"))
        throw new TaskError("INVALID_TASK_PATH", "This directory contains a reserved substitution marker.");
      return relative || "${workspaceRoot}";
    }));
    this.ipc.handle("Tasks:start", (_event, request) => this.startTask(request));
    this.ipc.handle("Tasks:startTerminal", (_event, request, size, key) =>
      this.startTaskTerminal(request, size, key));

  }

  private configurationStore() {
    const store = this.window.app?.runConfigurations;
    if (!store) throw new TaskError("CONFIGURATIONS_UNAVAILABLE", "Workspace configurations are unavailable.");
    return store;
  }

  private async taskResponse<T>(operation: () => Promise<T>) {
    try {
      return { ok: true as const, value: await operation() };
    } catch (error) {
      return {
        ok: false as const,
        error: error instanceof TaskError
          ? { code: error.code, message: error.message }
          : { code: "TASK_FAILED", message: "The workspace task could not be prepared." },
      };
    }
  }

  private async taskWorkspace(request: unknown) {
    const active = this.activeWorkspace();
    if (this.disposed || !active || !record(request) ||
        typeof request.workspaceRoot !== "string" || !path.isAbsolute(request.workspaceRoot) ||
        this.taskKey(path.resolve(request.workspaceRoot)) !== this.taskKey(active))
      throw new TaskError("WORKSPACE_CHANGED", "Open the workspace that owns this task.");
    const generation = this.workspaceGeneration;
    const workspace = await fs.realpath(active);
    if (this.window.pathAccess && !await this.window.pathAccess.isAuthorized(workspace, { requireDirectory: true }))
      throw new TaskError("OUTSIDE_WORKSPACE", "This workspace is not authorized.");
    const assertCurrent = () => {
      if (this.disposed || generation !== this.workspaceGeneration || this.activeWorkspace() !== active)
        throw new TaskError("WORKSPACE_CHANGED", "The active workspace changed.");
    };
    assertCurrent();
    return { input: request, workspace, assertCurrent };
  }

  private async workspacePath(workspace: string, value: string, type: "directory" | "file") {
    const real = await fs.realpath(path.resolve(workspace, value)).catch(() => null);
    const relative = real && path.relative(workspace, real);
    if (real === null || relative === null || path.isAbsolute(relative) ||
        relative === ".." || relative.startsWith(`..${path.sep}`))
      throw new TaskError("INVALID_TASK_PATH", "The task path must exist inside the active workspace.");
    const status = await fs.stat(real);
    if (!(type === "directory" ? status.isDirectory() : status.isFile()) ||
        (this.window.pathAccess && !await this.window.pathAccess.isAuthorized(real,
          type === "directory" ? { requireDirectory: true } : { requireFile: true })))
      throw new TaskError("INVALID_TASK_PATH", "The task path is unavailable or has the wrong type.");
    return real;
  }

  manifestChanged(file: string, root: string): void {
    if (path.relative(root, file) !== "package.json") return;
    this.discovery.invalidate();
    const target = this.window.window;
    if (target && !target.isDestroyed() && !target.webContents.isDestroyed())
      target.webContents.send("Tasks:changed", root);
  }

  private async projectPlan(
    task: ProjectTask, workspace: string, mode: TaskPlan["mode"], programArgs: string[],
  ): Promise<TaskPlan> {
    const runtime = await this.runtimes.resolveNpm();
    if (!runtime)
      throw new TaskError("NPM_UNAVAILABLE", "Install npm with a system Node.js distribution and make it available on PATH.");
    const args = [...runtime.prefix, ...npmTaskArguments(task, programArgs)];
    const checked = buildTerminalInvocation({ executable: runtime.executablePath, args, cwd: workspace });
    if (!checked.ok) throw new TaskError(checked.error.code, checked.error.message);
    return {
      ...task, id: `task:${workspace}:${task.id}`, targetPath: `task:${task.id}`,
      workspace, mode, programArgs, lifetime: task.lifetime,
      command: { runtime, args, cwd: workspace },
    };
  }

  private async customPlan(
    config: RunConfiguration,
    workspace: string,
    file: string | undefined,
    mode: TaskPlan["mode"],
    extraArgs: string[],
    project: ProjectTask | undefined,
  ): Promise<TaskPlan> {
    const expand = (value: string) => substitute(value, { workspaceRoot: workspace, file });
    const cwd = await this.workspacePath(workspace, expand(config.cwd), "directory");
    const programArgs = [...config.args.map(expand), ...extraArgs];
    let command: TaskPlan["command"];
    if (config.projectTask) {
      if (!project || cwd !== workspace)
        throw new TaskError("TASK_NOT_FOUND", "Select an available project script and use the workspace root as its working directory.");
      const plan = await this.projectPlan(project, workspace, mode, programArgs);
      ({ command } = plan);
    } else {
      const executable = expand(config.executable);
      const runtime = await this.runtimes.resolveExecutable(executable);
      if (!runtime) throw new TaskError("EXECUTABLE_UNAVAILABLE", "Select an available native executable.");
      if (path.isAbsolute(executable) && this.window.pathAccess &&
          !await this.window.pathAccess.isAuthorized(executable, { requireFile: true })) {
        const system = await this.runtimes.resolveExecutable(path.basename(executable));
        if (!system || await fs.realpath(system.executablePath) !== await fs.realpath(executable))
          throw new TaskError("UNAUTHORIZED_EXECUTABLE", "Choose an authorized file or a tool from the system PATH.");
      }
      const invocation = buildTerminalInvocation({ executable: runtime.executablePath, args: programArgs, cwd });
      if (!invocation.ok) throw new TaskError(invocation.error.code, invocation.error.message);
      command = { runtime, cwd, args: programArgs };
    }
    const values = Object.entries(config.environment).map(([key, value]) => [key, expand(value)] as const);
    const configuredNames = new Set(values.map(([key]) => process.platform === "win32" ? key.toUpperCase() : key));
    const env = Object.fromEntries([
      ...Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "ELECTRON_RUN_AS_NODE" &&
        !configuredNames.has(process.platform === "win32" ? key.toUpperCase() : key)),
      ...values,
    ]);
    return {
      id: `task:${workspace}:${config.id}`, name: config.name, kind: "custom", origin: "workspace",
      workspace, targetPath: `task:${config.id}`, mode, programArgs,
      command: { ...command, env, sensitiveValues: values.map(([, value]) => value) },
    };
  }

  private async withConfiguredPlan<T>(
    request: unknown,
    terminal: boolean,
    launch: (plan: TaskPlan, snapshot: ConfiguredLaunch) => T | Promise<T>,
  ): Promise<T> {
    const { workspace, input, assertCurrent } = await this.taskWorkspace(request);
    if (typeof input.id !== "string" || input.id.length > 256)
      throw new TaskError("INVALID_REQUEST", "Select a valid configuration.");
    const key = `task:${workspace}:${input.id}`;
    if (this.preparing.has(key) || this.hasActiveTask(key))
      throw new TaskError("ALREADY_RUNNING", "This task is already running.");
    this.preparing.add(key);
    try {
      const id = input.id;
      const previous = this.configuredLaunches.get(key);
      const restarting = input.restartOf !== undefined;
      if (restarting && (typeof input.restartOf !== "string" || !previous ||
          (input.restartOf !== previous.runId && input.restartOf !== previous.sessionId)))
        throw new TaskError("RESTART_UNAVAILABLE", "The previous execution is no longer available.");
      const saved = restarting ? previous?.launch : undefined;
      const tasks = saved?.tasks ?? await this.discovery.list(workspace);
      const project = tasks.find((item) => item.id === id);
      const extraArgs = saved?.args ?? input.args ?? [];
      if (!Array.isArray(extraArgs) || extraArgs.length > MAX_ARGUMENTS || extraArgs.some((arg) =>
        typeof arg !== "string" || arg.includes("\0") || Buffer.byteLength(arg) > MAX_ARGUMENT_BYTES))
        throw new TaskError("INVALID_ARGUMENT", "Use a bounded list of program arguments.");
      const fileInput = saved ? saved.file : input.file;
      const action = saved?.action ?? input.action ?? "run";
      const snapshot: ConfiguredLaunch = { file: fileInput, action, args: [...extraArgs], tasks };
      let plan: TaskPlan;
      if (project) {
        plan = await this.projectPlan(project, workspace, terminal ? "terminal" : "panel", extraArgs);
      } else {
        const configurations = saved?.configurations ?? (await this.configurationStore().load(workspace)).configurations;
        const config = configurations.find((item) => item.id === id);
        if (!config) throw new TaskError("TASK_NOT_FOUND", "This configuration no longer exists.");

        const mode = terminal ? "terminal" : input.mode === "panel" ? "panel" : config.mode;
        if (!terminal && mode === "terminal")
          throw new TaskError("TERMINAL_REQUIRED", "Start this task from the terminal.");
        if (!["run", "build", "build-and-run"].includes(String(action)))
          throw new TaskError("INVALID_REQUEST", "Unknown task action.");
        if (action === "build" && !config.build && !config.before)
          throw new TaskError("BUILD_UNAVAILABLE", "Configure a build task or prerequisite first.");
        if (action === "build-and-run" && (!config.before || config.build))
          throw new TaskError("BUILD_UNAVAILABLE", "Choose a run configuration with a build prerequisite.");
        const chain = dependencyOrder(config, configurations);
        snapshot.configurations = [...chain];
        if (action === "build" && !config.build) chain.pop();
        if (terminal && (action === "build" || config.build))
          throw new TaskError("OUTPUT_REQUIRED", "Use Output for a build without a program to run.");
        const file = chain.some(requiresWorkspaceFile) && typeof fileInput === "string" && path.isAbsolute(fileInput)
          ? await this.workspacePath(workspace, fileInput, "file") : undefined;
        const steps: TaskStep[] = [];
        for (const item of chain) {
          const isBuild = item.id !== config.id || action === "build" || Boolean(item.build);
          const projectTask = tasks.find((task) => task.id === item.projectTask);
          const lifetime = item.lifetime ?? (isBuild ? "finite" : projectTask?.lifetime);
          const resolveItem = () => this.customPlan(item, workspace, file, mode, item === config ? extraArgs : [], projectTask);
          if (!isBuild && steps.length) {
            steps.push({ name: item.name, phase: "running",
              command: async () => (await resolveItem()).command,
              lifetime, timeoutMs: item.timeoutMs });
            continue;
          }
          const resolved = await resolveItem();
          const artifactPath = isBuild && item.artifact ? path.resolve(workspace,
            substitute(item.artifact, { workspaceRoot: workspace, file })) : undefined;
          steps.push({ name: item.name, phase: isBuild ? "building" : "running", command: resolved.command,
            outputPath: artifactPath ? await artifactOutputPath(workspace, artifactPath) : undefined,
            prepareArtifact: artifactPath ? () => freshArtifact(workspace, artifactPath, item.artifactPolicy) : undefined,
            lifetime, timeoutMs: item.timeoutMs });
        }
        const first = steps[0].command;
        if (typeof first === "function") throw new TaskError("INVALID_CONFIGURATION", "The first task needs an executable.");
        plan = {
          id: key, name: config.name, kind: action === "build" || config.build ? "build" :
            config.before ? "build-and-run" : "custom",
          purpose: config.purpose ?? (config.build ? "build" : tasks.find((task) => task.id === config.projectTask)?.purpose),
          targetPath: `task:${config.id}`, origin: "workspace", workspace, mode, programArgs: extraArgs,
          command: first, steps,
        };
      }
      assertCurrent();
      return await launch(plan, snapshot);
    } finally {
      this.preparing.delete(key);
    }
  }

  async startTask(request: unknown) {
    return this.taskResponse(() => this.withConfiguredPlan(request, false, (plan, snapshot) => {
      const runId = `run-${Date.now()}-${++this.runCounter}`;
      const { runtime } = plan.command;
      this.emit({ type: "state", runId, state: "starting" });
      this.emit({ type: "runtime", runId, executable: runtime.executablePath, version: runtime.version, source: runtime.source });
      return this.spawnRun(runId, plan, undefined, undefined, snapshot);
    }));
  }

  private async startTaskTerminal(request: unknown, size: unknown, key: unknown) {
    const result = await this.taskResponse(() => this.withConfiguredPlan(request, true,
      (plan, snapshot) => this.launchTaskTerminal(plan, size, key, record(request) ? request.requestId : undefined, snapshot)));
    return result.ok ? result.value : { success: false as const, error: result.error };
  }

  private async launchTaskTerminal(
    plan: TaskPlan, size: unknown, workspaceKey: unknown, requestId: unknown, snapshot?: ConfiguredLaunch,
  ): Promise<TerminalCreateResult> {
    if (plan.kind === "build") {
      await plan.cleanup?.().catch(() => {});
      throw new TaskError("OUTPUT_REQUIRED", "Use Output for a build without a program to run.");
    }
    const terminal = this.window.terminalManager;
    if (!terminal) {
      await plan.cleanup?.().catch(() => {});
      throw new TaskError("TERMINAL_UNAVAILABLE", "The terminal process manager is unavailable.");
    }
    const generation = this.workspaceGeneration;
    const validSize = (input: unknown) => Number.isInteger(input) && Number(input) > 0 && Number(input) <= terminalLimits.maxDimension;
    const scope = await terminal.getWorkspaceScope();
    if (!record(size) || !validSize(size.cols) || !validSize(size.rows) ||
        scope.workspaceKey !== workspaceKey || path.relative(await fs.realpath(plan.workspace), scope.cwd) !== "" ||
        generation !== this.workspaceGeneration || this.disposed) {
      await plan.cleanup?.().catch(() => {});
      throw new TaskError("TERMINAL_SCOPE", "The terminal size or workspace is invalid.");
    }
    return new Promise((ready) => {
      const result = this.spawnRun(`run-${Date.now()}-${++this.runCounter}`, plan, {
        ready,
        open: ({ runtime, cwd, args, env, sensitiveValues }) =>
          terminal.startProgramSession({ executable: runtime.executablePath, cwd, args }, size, workspaceKey,
            { env, sensitiveValues }),
      }, typeof requestId === "string" && /^[a-zA-Z0-9-]{1,80}$/.test(requestId) ? requestId : undefined, snapshot);
      if (!result.ok)
        ready({ success: false, error: { code: result.error?.code || "TASK_FAILED",
          message: result.error?.message.split("\0").at(-1) || "The terminal task could not start." } });
    });
  }

  /**
   * Resolve and start a program as a direct PTY child. The terminal gets a
   * dedicated process session, so no generated command is typed into an
   * interactive shell or mixed with user input.
   */
  async startTerminalRun(request: unknown, size: unknown, workspaceKey: unknown) {
    try {
      if (request && typeof request === "object" && !Array.isArray(request) &&
          Object.prototype.hasOwnProperty.call(request, "shell"))
        return {
          success: false as const,
          error: {
            code: "UNSUPPORTED_SHELL",
            message: "Run in Terminal launches the resolved program directly and does not accept a shell.",
          },
        };
      if (record(request) && request.strategy === "compiled-file") {
        const input = this.readRequest(request);
        if (!input) throw new TaskError("INVALID_REQUEST", "The build request is invalid.");
        return await this.withCompiledFile(request, input, "terminal",
          (plan) => this.launchTaskTerminal(plan, size, workspaceKey, request.requestId));
      }
      return await this.withFilePlan(request, "terminal",
        (plan) => this.launchTaskTerminal(plan, size, workspaceKey, record(request) ? request.requestId : undefined), false);
    } catch (error) {
      return {
        success: false as const,
        error: {
          code: error instanceof TaskError ? error.code : "TERMINAL_START_FAILED",
          message: error instanceof Error ? error.message : "The program could not be started in the terminal.",
        },
      };
    }
  }

  /** Every live run, so the renderer can rebuild its per-file view. */
  private list(): {
    runs: {
      runId: string;
      targetPath: string;
      mode: "panel" | "terminal";
      buildOnly: boolean;
      state: RunState;
      args: string[];
    }[];
  } {
    return {
      runs: [...this.active.values()].map((run) => ({
        runId: run.terminal?.sessionId ?? run.id,
        targetPath: run.targetPath,
        mode: run.mode,
        buildOnly: run.buildOnly,
        state: run.state,
        args: [...run.programArgs],
      })),
    };
  }

  private hasActiveTask(key: string): boolean {
    return [...this.active.values()].some((run) => run.taskId === key || this.taskKey(run.targetPath) === key);
  }

  private taskKey(target: string): string {
    return process.platform === "win32" ? target.toLowerCase() : target;
  }

  /** The single live run for this window, if any. */
  getActiveRunId(): string | null {
    if (this.disposed) return null;
    for (const run of this.active.values()) return run.id;
    return null;
  }

  private emit(event: RunEvent): void {
    const target = this.window.window;
    if (!target || target.isDestroyed() || target.webContents.isDestroyed()) return;
    try {
      target.webContents.send("Run:event", event);
    } catch {
      // The window went away mid-run; the process is killed by dispose().
    }
  }

  private fail(code: string, message: string, title: string): RunStartResult {
    return { ok: false, error: { code, message: `${title}\u0000${message}` } };
  }

  /**
   * Answer "could this file run, and with what?" without starting anything.
   *
   * The renderer uses this to decide whether Run is enabled and what to say in
   * its tooltip, so the button never promises a runtime that is not there.
   */
  private async resolve(request: unknown) {
    const input = this.readRequest(request);
    if (!input) return { available: false, code: "INVALID_REQUEST" as const };

    const workspace = this.activeWorkspace();
    if (!workspace) return { available: false, code: "NO_ACTIVE_WORKSPACE" as const };

    if (input.strategy === "compiled-file") {
      const strategy = fileBuildStrategy(input.target);
      if (!strategy) return { available: false, code: "NOT_RUNNABLE" as const };
      try {
        const source = await this.validateFile(workspace, input.projectRoot, input.target);
        const context = await this.buildContext(input, workspace, source);
        const { reason } = await strategy.probe(context);
        return { available: !reason, reason, language: strategy.language, label: strategy.label };
      } catch {
        return { available: false, code: "INVALID_TARGET" as const };
      }
    }

    const description = describeRunTarget({
      language: input.language,
      name: input.name,
      path: input.target,
      isSaved: true,
    });
    if (!description.runnable || !description.target)
      return {
        available: false,
        code: "NOT_RUNNABLE" as const,
        reason: description.reason,
      };

    try {
      await this.validateFile(workspace, input.projectRoot, input.target);
    } catch {
      return { available: false, code: "INVALID_TARGET" as const };
    }
    const resolution = await this.runtimes.resolve(description.target.runtime, workspace);
    if (!resolution.available)
      return {
        available: false,
        code: resolution.error.code,
        reason: resolution.error.message,
        expectedPath: resolution.error.expectedPath,
      };

    const runtime = resolution.runtime;
    const version = runtime.version;
    return {
      available: true,
      language: description.target.language,
      label: description.target.label,
      executable: runtime.executablePath,
      version,
      source: runtime.source,
    };
  }

  private readRequest(request: unknown): {
    strategy: string;
    projectRoot: string;
    workspaceRoot: string;
    target: string;
    language?: string;
    name?: string;
    args: string[];
    mode: "panel" | "terminal";
  } | null {
    if (!request || typeof request !== "object") return null;
    const input = request as Record<string, unknown>;
    if (
      typeof input.strategy !== "string" ||
      (!isRunStrategy(input.strategy) && input.strategy !== "compiled-file") ||
      typeof input.projectRoot !== "string" ||
      typeof input.workspaceRoot !== "string" ||
      typeof input.target !== "string" ||
      [input.target, input.projectRoot, input.workspaceRoot].some(
        (value) => !path.isAbsolute(value) || value.includes("\0"),
      )
    )
      return null;

    // Arguments arrive as an array of strings and are validated here, never
    // concatenated into a command line. Each entry is checked on its own: a
    // value that contains a space is one argument, not two, so joining and
    // re-splitting would silently change what the program receives.
    let args: string[] = [];
    if (input.args !== undefined) {
      if (!Array.isArray(input.args)) return null;
      if (input.args.length > MAX_ARGUMENTS) return null;
      for (const value of input.args) {
        if (typeof value !== "string") return null;
        if (value.includes("\0")) return null;
        if (Buffer.byteLength(value, "utf8") > MAX_ARGUMENT_BYTES) return null;
        args.push(value);
      }
    }

    const mode = input.mode === "terminal" ? "terminal" : "panel";

    return {
      strategy: input.strategy,
      projectRoot: input.projectRoot,
      workspaceRoot: input.workspaceRoot,
      target: input.target,
      language: typeof input.language === "string" ? input.language : undefined,
      name: typeof input.name === "string" ? input.name : undefined,
      args,
      mode,
    };
  }

  private activeWorkspace(): string | null {
    const root = this.window.watcher?.getWatchedPath?.();
    return typeof root === "string" && root.trim() ? path.resolve(root) : null;
  }

  private async validateFile(workspace: string, projectRoot: string, targetPath: string): Promise<string> {
    const [root, cwd, file] = await Promise.all([
      fs.realpath(workspace), fs.realpath(projectRoot), fs.realpath(targetPath),
    ]);
    const inside = (candidate: string) => {
      const relative = path.relative(root, candidate);
      return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
    };
    if (!inside(cwd) || !inside(file))
      throw new TaskError("OUTSIDE_WORKSPACE", "This file is outside the open folder.", "Cannot run this file");
    if (this.window.pathAccess && (
      !(await this.window.pathAccess.isAuthorized(cwd, { requireDirectory: true })) ||
      !(await this.window.pathAccess.isAuthorized(file, { requireFile: true }))
    ))
      throw new TaskError("OUTSIDE_WORKSPACE", "This file is outside the open folder.", "Cannot run this file");
    if (!(await fs.stat(cwd)).isDirectory() || !(await fs.stat(file)).isFile())
      throw new TaskError("INVALID_TARGET", "The file could not be found on disk.", "Cannot run this file");
    return file;
  }

  private async withFilePlan<T>(
    request: unknown,
    mode: TaskPlan["mode"] | null,
    use: (plan: TaskPlan, runId: string) => T | Promise<T>,
    announce = true,
  ): Promise<T> {
    const input = this.readRequest(request);
    if (!input) throw new TaskError("INVALID_REQUEST", "A run request is required.", "Cannot run this file");
    const workspace = this.activeWorkspace();
    if (!workspace || this.disposed)
      throw new TaskError("NO_ACTIVE_WORKSPACE", "Open a folder before running a file.", "No folder is open");
    const generation = this.workspaceGeneration;
    const projectRoot = path.resolve(input.projectRoot);
    const targetPath = path.resolve(input.target);
    const key = this.taskKey(targetPath);
    if (this.preparing.has(key) || this.hasActiveTask(key))
      throw new TaskError("ALREADY_RUNNING", "This file is already running.", "This file is already running");
    this.preparing.add(key);
    let canonicalKey: string | undefined;
    try {
      const description = describeRunTarget({
        language: input.language, name: targetPath, path: targetPath, isSaved: true,
      });
      const target = description.target;
      if (!target)
        throw new TaskError("NOT_RUNNABLE", description.reason || "This file cannot be run.", "Cannot run this file");
      if (target.strategy !== input.strategy)
        throw new TaskError("STRATEGY_MISMATCH", "The file type and the requested runner do not match.", "Cannot run this file");

      const canonical = await this.validateFile(workspace, projectRoot, targetPath);
      const realKey = this.taskKey(canonical);
      if (realKey !== key) {
        if (this.preparing.has(realKey) || this.hasActiveTask(realKey))
          throw new TaskError("ALREADY_RUNNING", "This file is already running.");
        canonicalKey = realKey;
        this.preparing.add(realKey);
      }

      const runId = `run-${Date.now()}-${++this.runCounter}`;
      const resolution = await this.runtimes.resolve(target.runtime, projectRoot);
      if (!resolution.available)
        throw new TaskError(resolution.error.code, resolution.error.message, `Cannot run ${path.basename(targetPath)}`);
      const runtime = resolution.runtime;
      const version = runtime.version ?? await this.probe.version(runtime.executablePath, runtime.prefix);
      if (await this.validateFile(workspace, projectRoot, targetPath) !== canonical ||
          this.disposed || generation !== this.workspaceGeneration || this.activeWorkspace() !== workspace)
        throw new TaskError("WORKSPACE_CHANGED", "The folder changed while the file was starting.", "Cannot run this file");

      const relative = path.relative(projectRoot, targetPath);
      const script = relative.startsWith("-") ? `.${path.sep}${relative}` : relative;
      const plan: TaskPlan = {
        id: realKey, name: path.basename(targetPath), kind: "run-file", origin: "file",
        language: target.language, workspace, targetPath, mode: mode ?? input.mode,
        programArgs: input.args,
        command: { runtime: { ...runtime, version }, cwd: projectRoot, args: [...runtime.prefix, script, ...input.args] },
      };
      if (announce) {
        this.emit({ type: "state", runId, state: "resolving" });
        this.emit({ type: "runtime", runId, executable: runtime.executablePath, version, source: runtime.source });
        this.emit({ type: "state", runId, state: "starting" });
      }
      return await use(plan, runId);
    } catch (error) {
      if (error instanceof TaskError) throw error;
      throw new TaskError("INVALID_TARGET", "The file could not be found on disk or prepared for execution.", "Cannot run this file");
    } finally {
      this.preparing.delete(key);
      if (canonicalKey) this.preparing.delete(canonicalKey);
    }
  }

  private async buildContext(
    input: { projectRoot: string; args: string[] },
    workspace: string,
    source: string,
    options: { run?: boolean; compileArgs?: string[] } = {},
  ): Promise<FileBuildContext> {
    return {
      workspace: await fs.realpath(workspace), source, cwd: await fs.realpath(input.projectRoot),
      resolver: this.runtimes, args: input.args, run: options.run ?? true, compileArgs: options.compileArgs ?? [],
    };
  }

  private async withCompiledFile<T>(
    request: Record<string, unknown>, input: NonNullable<ReturnType<RunProcessSupervisor["readRequest"]>>,
    mode: TaskPlan["mode"], launch: (plan: TaskPlan) => T | Promise<T>,
  ): Promise<T> {
    const { workspace, assertCurrent } = await this.taskWorkspace(request);
    const strategy = fileBuildStrategy(input.target);
    if (!strategy) throw new TaskError("NOT_RUNNABLE", "This file type has no build strategy.");
    if (mode === "terminal" && request.action === "build")
      throw new TaskError("OUTPUT_REQUIRED", "Use Output for a build without a program to run.");
    if (request.action !== undefined && request.action !== "run" &&
        request.action !== "build" && request.action !== "build-and-run")
      throw new TaskError("INVALID_REQUEST", "Unknown build action.");
    const key = this.taskKey(path.resolve(input.target));
    if (this.preparing.has(key) || this.hasActiveTask(key))
      throw new TaskError("ALREADY_RUNNING", "This file is already being built or run.");
    this.preparing.add(key);
    let canonicalKey: string | undefined;
    let prepared: Awaited<ReturnType<typeof strategy.prepare>> | undefined;
    try {
      const source = await this.validateFile(workspace, input.projectRoot, input.target);
      const realKey = this.taskKey(source);
      if (realKey !== key) {
        if (this.preparing.has(realKey) || this.hasActiveTask(realKey))
          throw new TaskError("ALREADY_RUNNING", "This file is already being built or run.");
        canonicalKey = realKey;
        this.preparing.add(realKey);
      }
      const run = request.action !== "build";
      const compileArgs = request.compileArgs ?? [];
      if (!Array.isArray(compileArgs) || compileArgs.length > MAX_ARGUMENTS || compileArgs.some((arg) =>
        typeof arg !== "string" || arg.includes("\0") || Buffer.byteLength(arg) > MAX_ARGUMENT_BYTES))
        throw new TaskError("INVALID_BUILD_ARGUMENTS", "Use a bounded list of compiler arguments.");
      const settings = strategy.language === "c" || strategy.language === "cpp"
        ? this.window.app?.settings?.get(`run.${strategy.language}.args`) : null;
      const parsed = parseProgramArguments(settings);
      if (!parsed.ok) throw new TaskError(parsed.code, parsed.message);
      const context = await this.buildContext(input, workspace, source, { run, compileArgs: [...parsed.args, ...compileArgs] });
      prepared = await strategy.prepare(context);
      if (await this.validateFile(workspace, input.projectRoot, input.target) !== source)
        throw new TaskError("WORKSPACE_CHANGED", "The source file changed during preparation.");
      assertCurrent();
      const plan: TaskPlan = {
        ...prepared, id: realKey, kind: run ? "build-and-run" : "build", origin: "file",
        language: strategy.language, name: path.basename(source), workspace,
        targetPath: path.resolve(input.target), mode, programArgs: input.args,
      };
      const result = launch(plan);
      prepared = undefined;
      return await result;
    } catch (error) {
      if (!(error instanceof TaskError))
        throw new TaskError("BUILD_PREPARATION_FAILED", "The source file or toolchain could not be prepared.");
      throw error;
    } finally {
      await prepared?.cleanup?.().catch(() => {});
      this.preparing.delete(key);
      if (canonicalKey) this.preparing.delete(canonicalKey);
    }
  }

  async start(request: unknown): Promise<RunStartResult> {
    try {
      if (record(request) && request.strategy === "compiled-file") {
        const input = this.readRequest(request);
        if (!input) throw new TaskError("INVALID_REQUEST", "The build request is invalid.");
        return await this.withCompiledFile(request, input, "panel", (plan) =>
          this.spawnRun(`run-${Date.now()}-${++this.runCounter}`, plan));
      }
      return await this.withFilePlan(request, null, (plan, runId) => this.spawnRun(runId, plan));
    } catch (error) {
      if (error instanceof TaskError) return this.fail(error.code, error.message, error.title);
      throw error;
    }
  }

  private spawnRun(
    runId: string, plan: TaskPlan, terminal?: ActiveRun["terminal"], requestId?: string, snapshot?: ConfiguredLaunch,
  ): RunStartResult {
    const steps: TaskStep[] = plan.steps ?? [{
      name: plan.name, phase: plan.kind === "build" ? "building" : "running", command: plan.command,
      lifetime: plan.lifetime,
    }];
    const builds = steps.filter((step) => step.phase === "building");
    let buildAccess: ActiveRun["buildAccess"];
    if ((plan.sharedBuild || plan.origin !== "file") && builds.length) {
      try {
        buildAccess = buildOutputs.acquire(this.taskKey(plan.workspace), builds.map((step) => step.outputPath));
      } catch (error) {
        void plan.cleanup?.().catch(() => {});
        if (!(error instanceof TaskError)) throw error;
        return this.fail(error.code, error.message, error.title);
      }
    }
    const run: ActiveRun = {
      id: runId, taskId: plan.id, buildOnly: plan.kind === "build", child: null, terminal, workspace: plan.workspace,
      generation: this.workspaceGeneration, diagnosticDocuments: new Map(),
      buildAccess, builtArtifacts: new Map(),
      cleanup: async (success) => {
        if (!plan.cleanup) return;
        const previous = this.retainedBuilds.get(plan.id);
        this.retainedBuilds.delete(plan.id);
        const keep = success && plan.kind === "build" && !this.disposed;
        if (keep) this.retainedBuilds.set(plan.id, plan.cleanup);
        await previous?.().catch(() => {});
        if (!keep) await plan.cleanup();
      },
      redactors: { stdout: new TaskOutputRedactor([]), stderr: new TaskOutputRedactor([]) },
      state: "starting", startedAt: Date.now(), cancelled: false, timedOut: false, truncated: false,
      streamedCharacters: 0, pending: [], flushTimer: null, timeoutTimer: null, settled: false,
      targetPath: plan.targetPath, programArgs: plan.programArgs, mode: plan.mode,
    };
    this.active.set(runId, run);
    if (snapshot) {
      this.configuredLaunches.delete(plan.id);
      if (this.configuredLaunches.size >= 128)
        this.configuredLaunches.delete(this.configuredLaunches.keys().next().value!);
      this.configuredLaunches.set(plan.id, { runId, launch: snapshot });
    }
    if (requestId) this.emit({ type: "task", runId, targetPath: plan.targetPath, requestId, name: plan.name });
    if (builds.length) this.emitDiagnostics(run, true);
    void this.executeStep(run, steps, 0).catch((error) => this.failStep(run, error));
    return { ok: true, runId };
  }

  private failStep(run: ActiveRun, error: unknown) {
    if (run.settled) return;
    if (run.cancelled) {
      this.settle(run, { exitCode: null, signal: null });
      return;
    }
    this.emit({
      type: "error", runId: run.id,
      code: error instanceof TaskError ? error.code : "SPAWN_FAILED",
      message: error instanceof TaskError ? error.message : "The executable could not be started.",
      title: "Task failed",
    });
    run.terminal?.ready({ success: false, error: {
      code: error instanceof TaskError ? error.code : "SPAWN_FAILED",
      message: error instanceof TaskError ? error.message : "The executable could not be started.",
    } });
    this.settle(run, { exitCode: null, signal: null });
  }

  private emitDiagnostics(run: ActiveRun, begin: boolean) {
    if (run.cancelled || run.settled || run.generation !== this.workspaceGeneration) return;
    this.emit({
      type: "diagnostics", runId: run.id, workspace: run.workspace, targetPath: run.targetPath, begin,
      documents: [...run.diagnosticDocuments.values()],
    });
  }

  private async addCompilerDiagnostics(run: ActiveRun, entries: CompilerDiagnostic[]) {
    const usable = await Promise.all(entries.slice(0, 500).map(async (entry) => {
      try {
        return { ...entry, path: await this.workspacePath(run.workspace, entry.path, "file") };
      } catch {
        return null;
      }
    }));
    if (run.settled || run.cancelled || run.generation !== this.workspaceGeneration) return;
    for (const entry of usable) {
      if (!entry) continue;
      const position = { line: entry.line, character: entry.column };
      let document = run.diagnosticDocuments.get(entry.path);
      if (!document) {
        document = { uri: pathToFileURL(entry.path).href, path: entry.path, diagnostics: [] };
        run.diagnosticDocuments.set(entry.path, document);
      }
      document.diagnostics.push({
        message: entry.message, severity: entry.severity, source: entry.source,
        code: entry.code, origin: "build", range: { start: position, end: position },
      });
    }
    this.emitDiagnostics(run, false);
  }

  private clearStepTimeout(run: ActiveRun): void {
    if (run.timeoutTimer) clearTimeout(run.timeoutTimer);
    run.timeoutTimer = null;
  }

  private armStepTimeout(run: ActiveRun, step: TaskStep): void {
    const duration = step.timeoutMs ?? (step.lifetime === "persistent" ? undefined : DEFAULT_TIMEOUT_MS);
    if (duration === undefined) return;
    run.timeoutTimer = setTimeout(() => {
      if (run.settled || run.state === "stopping") return;
      this.emit({ type: "system", runId: run.id, text: "The task exceeded its time limit." });
      void this.terminateRun(run, "timeout");
    }, duration);
    run.timeoutTimer.unref();
  }

  private async executeStep(run: ActiveRun, steps: TaskStep[], index: number): Promise<void> {
    const step = steps[index];
    const command = typeof step.command === "function" ? await step.command() : step.command;
    const artifactCheck = step.prepareArtifact ? await step.prepareArtifact() : undefined;
    const consumed = step.phase === "running" && run.builtArtifacts.size
      ? await consumedArtifacts(run.builtArtifacts.values(), command) : [];
    if (run.cancelled || run.settled || this.disposed) return;
    if (step.phase === "running") run.buildAccess?.beginRun(consumed);
    const { runtime, args, cwd, env, sensitiveValues } = command;
    run.compiler = step.diagnostics ? {
      stdout: new CompilerOutput(step.diagnostics, cwd), stderr: new CompilerOutput(step.diagnostics, cwd),
    } : undefined;
    run.redactors = { stdout: new TaskOutputRedactor(sensitiveValues ?? []),
      stderr: new TaskOutputRedactor(sensitiveValues ?? []) };
    this.emit({ type: "phase", runId: run.id, phase: step.phase, name: step.name, cwd });
    if (step.phase === "building")
      this.emit({ type: "system", runId: run.id, text: `Building ${step.name}` });
    else if (index > 0) this.emit({ type: "system", runId: run.id, text: `Running ${step.name}` });
    this.emit({ type: "runtime", runId: run.id, executable: runtime.executablePath, version: runtime.version, source: runtime.source });
    if (run.terminal && step.phase === "running") {
      const terminal = run.terminal;
      terminal.opening = true;
      const started = await terminal.open(command);
      terminal.opening = false;
      if (!started.success) throw new TaskError(started.error.code, started.error.message);
      terminal.sessionId = started.sessionId;
      const snapshot = this.configuredLaunches.get(run.taskId);
      if (snapshot?.runId === run.id) snapshot.sessionId = started.sessionId;
      this.taskTerminals.set(started.sessionId, run.id);
      if (run.settled || run.cancelled || this.disposed) {
        await this.window.terminalManager?.stopProgramSession(started.sessionId);
        this.taskTerminals.delete(started.sessionId);
        this.settle(run, { exitCode: null, signal: null });
        return;
      }
      const result = this.window.terminalManager?.programResult(started.sessionId);
      this.armStepTimeout(run, step);
      run.state = "running";
      this.emit({ type: "state", runId: run.id, state: run.state });
      terminal.ready(started);
      const outcome = await result;
      this.taskTerminals.delete(started.sessionId);
      this.settle(run, outcome ?? { exitCode: null, signal: null });
      return;
    }
    const child = spawn(runtime.executablePath, args, {
      cwd, env, shell: false, windowsHide: true, detached: process.platform !== "win32",
    });
    run.child = child;
    child.stdout?.setEncoding("utf8").on("data", (chunk) => this.queue(run, "stdout", chunk));
    child.stderr?.setEncoding("utf8").on("data", (chunk) => this.queue(run, "stderr", chunk));
    child.once("spawn", () => {
      if (run.settled || run.state === "stopping") return;
      run.state = step.phase;
      this.emit({ type: "state", runId: run.id, state: step.phase });
    });
    child.once("error", () => this.failStep(run, new TaskError("PROCESS_ERROR", "The executable could not be launched.")));
    child.once("close", async (exitCode, signal) => {
      if (run.settled) return;
      this.clearStepTimeout(run);
      this.queue(run, "stdout", "", true);
      this.queue(run, "stderr", "", true);
      if (run.flushTimer) clearTimeout(run.flushTimer);
      this.flush(run);
      try {
        if (run.termination) await run.termination;
        run.child = null;
        if (run.compiler && !run.cancelled)
          await this.addCompilerDiagnostics(run, [...run.compiler.stdout.finish(), ...run.compiler.stderr.finish()]);
        if (run.settled) return;
        if (exitCode === 0 && !run.cancelled && !run.timedOut) {
          const artifact = await artifactCheck?.validate();
          if (run.settled || run.cancelled) return;
          if (artifact) {
            run.builtArtifacts.set(this.taskKey(artifact.file), artifact);
            this.emit({ type: "system", runId: run.id, text: `Artifact: ${artifact.file}` });
          }
          if (index + 1 < steps.length) {
            await this.executeStep(run, steps, index + 1);
            return;
          }
        }
        this.settle(run, { exitCode, signal });
      } catch (error) {
        this.failStep(run, error);
      }
    });
    this.armStepTimeout(run, step);
  }

  /** Internal description for callers that only need the resolved argv. */
  async describeTerminalCommand(request: unknown) {
    try {
      return await this.withFilePlan(request, "terminal", ({ command }) => ({
        ok: true as const, executable: command.runtime.executablePath, args: command.args, cwd: command.cwd,
      }), false);
    } catch (error) {
      if (!(error instanceof TaskError)) throw error;
      return { ok: false as const, error: { code: error.code, message: error.message } };
    }
  }

  /** Coalesce chunks so a fast writer cannot flood IPC. */
  private queue(run: ActiveRun, stream: "stdout" | "stderr", chunk: string, last = false): void {
    if (run.settled) return;
    const text = run.redactors[stream].write(chunk, last);
    if (!text) return;
    run.compiler?.[stream].write(text);

    if (run.streamedCharacters + text.length > MAX_STREAMED_CHARACTERS) {
      if (!run.truncated) {
        run.truncated = true;
        this.emit({
          type: "system",
          runId: run.id,
          text: "Output limit reached. Further output is not shown.",
        });
      }
      return;
    }
    run.streamedCharacters += text.length;
    run.pending.push({ stream, text });

    if (run.flushTimer) return;
    run.flushTimer = setTimeout(() => this.flush(run), FLUSH_INTERVAL_MS);
    run.flushTimer.unref?.();
  }

  private flush(run: ActiveRun): void {
    run.flushTimer = null;
    if (!run.pending.length) return;
    const batch = run.pending;
    run.pending = [];
    for (const item of batch)
      this.emit({
        type: "output",
        runId: run.id,
        stream: item.stream,
        text: item.text,
      });
  }

  /** Report the end of a run exactly once. */
  private settle(
    run: ActiveRun,
    outcome: { exitCode: number | null; signal: string | null },
  ): void {
    if (run.settled) return;
    this.queue(run, "stdout", "", true);
    this.queue(run, "stderr", "", true);
    run.settled = true;
    if (run.flushTimer) clearTimeout(run.flushTimer);
    this.clearStepTimeout(run);
    this.flush(run);
    this.active.delete(run.id);
    run.buildAccess?.release();
    run.terminal?.ready({ success: false, error: {
      code: run.cancelled ? "CANCELLED" : run.timedOut ? "TASK_TIMEOUT" : "BUILD_FAILED",
      message: run.cancelled ? "The task was cancelled." :
        run.timedOut ? "The task exceeded its time limit." : "The build did not complete successfully. See Output.",
    } });
    void run.cleanup?.(outcome.exitCode === 0 && !run.cancelled && !run.timedOut).catch(() => {});

    const durationMs = Date.now() - run.startedAt;
    const cancelled = run.cancelled;

    this.emit({
      type: "exit",
      runId: run.id,
      exitCode: outcome.exitCode,
      signal: outcome.signal,
      durationMs,
      ...(run.terminal?.sessionId ? { sessionId: run.terminal.sessionId } : {}),
      cancelled,
      timedOut: run.timedOut,
      truncated: run.truncated,
    });

    // A deliberate stop is a neutral outcome, not a failure.
    const state: RunState = cancelled
      ? "cancelled"
      : outcome.exitCode === 0 && !run.timedOut
        ? "success"
        : "error";
    this.emit({ type: "state", runId: run.id, state,
      ...(run.terminal?.sessionId ? { sessionId: run.terminal.sessionId } : {}) });
  }

  /**
   * Stop a run.
   *
   * The state moves to Stopping and stays there until the process really
   * exits, so the UI never claims a stop that has not happened.
   */
  async stop(runId: unknown): Promise<boolean> {
    if (typeof runId !== "string") return false;
    const run = this.active.get(this.taskTerminals.get(runId) ?? runId);
    if (!run || run.settled) return false;
    return this.terminateRun(run, "cancel");
  }

  private async terminateRun(run: ActiveRun, reason: "cancel" | "timeout"): Promise<boolean> {
    if (run.state === "stopping") return true;
    this.clearStepTimeout(run);
    run.cancelled = reason === "cancel";
    run.timedOut = reason === "timeout";
    run.state = "stopping";
    this.emit({ type: "state", runId: run.id, state: "stopping" });
    if (run.terminal?.sessionId)
      return Boolean(await this.window.terminalManager?.stopProgramSession(run.terminal.sessionId));
    if (run.child) this.killTree(run, run.child);
    else if (!run.terminal?.opening) this.settle(run, { exitCode: null, signal: null });
    return true;
  }

  /** Terminate the process tree, escalating from TERM to KILL. */
  private killTree(run: ActiveRun, child: ChildProcess): void {
    if (!child.pid) return;
    if (process.platform === "win32") {
      run.termination ??= new Promise<number | null>((resolve) => {
        const taskkill = path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
        try {
          const killer = spawn(taskkill, ["/PID", String(child.pid), "/T", "/F"], {
            shell: false, windowsHide: true, stdio: "ignore",
          });
          killer.once("error", () => resolve(null));
          killer.once("close", resolve);
        } catch { resolve(null); }
      }).then((code) => {
        if (code !== 0) { try { child.kill(); } catch {} }
      });
      return;
    }
    const pid = child.pid;
    const signalGroup = (signal: NodeJS.Signals) => {
      try {
        process.kill(-pid, signal);
      } catch {
        try {
          child.kill(signal);
        } catch {
          // Already gone.
        }
      }
    };
    signalGroup("SIGTERM");
    if (child.exitCode !== null || child.signalCode !== null) {
      signalGroup("SIGKILL");
      return;
    }
    const timer = setTimeout(() => signalGroup("SIGKILL"), 750);
    timer.unref?.();
    child.once("exit", () => {
      clearTimeout(timer);
      signalGroup("SIGKILL");
    });
  }

  private releaseBuilds() {
    for (const cleanup of this.retainedBuilds.values()) void cleanup().catch(() => {});
    this.retainedBuilds.clear();
  }

  workspaceChanged(): void {
    this.releaseBuilds();
    this.workspaceGeneration += 1;
    this.discovery.invalidate();
    this.configuredLaunches.clear();
    for (const run of this.active.values()) void this.stop(run.id);
    for (const id of this.taskTerminals.keys()) void this.stop(id);
  }

  /** Kill everything this window started. Called when the window closes. */
  dispose(): void {
    this.disposed = true;
    this.workspaceChanged();
  }
}
