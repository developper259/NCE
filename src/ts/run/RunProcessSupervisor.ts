import { spawn, ChildProcess } from "child_process";
import { promises as fs } from "fs";
import path from "path";
import { ipcMain } from "electron";
import { Window } from "../Window";
import type { IpcHandlerRegistrar } from "../manager/IpcRouter";
import {
  RuntimeProbe,
  describeRunTarget,
  isRunStrategy,
  type RunTarget,
} from "./RunTargets";
import {
  RuntimeResolver,
  type ResolvedRuntime,
  type RuntimeResolverOptions,
} from "./RuntimeResolver";
import { buildShellCommandLine } from "./ShellCommand";
import {
  MAX_ARGUMENTS,
  MAX_ARGUMENT_BYTES,
  parseProgramArguments,
} from "./RunArguments";

/**
 * Run: execute one file and stream what it prints.
 *
 * This is the supervisor, not a UI. It owns exactly one live process per
 * window, reports the real lifecycle of that process, and never reports a
 * state it has not observed. The renderer draws what it is told; it does not
 * decide whether something is running.
 *
 * Boundaries that matter:
 *
 * - The renderer sends a file path and a strategy. It never sends a command
 *   line, an executable, or arguments. Everything executable is derived here.
 * - The path is validated against the active workspace before spawn and again
 *   immediately before spawn, so a workspace switch cannot redirect a run.
 * - Every event carries the run id, so a late chunk from a previous run can be
 *   recognised and dropped instead of corrupting the new run's output.
 * - Output is streamed as it arrives, coalesced into small batches so a chatty
 *   program cannot flood IPC one character at a time.
 */

/** Lifecycle states, in the order a run passes through them. */
export type RunState =
  | "resolving"
  | "starting"
  | "running"
  | "stopping"
  | "success"
  | "error"
  | "cancelled";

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
export type RunEvent =
  | { type: "state"; runId: string; state: RunState; detail?: string }
  | { type: "runtime"; runId: string; executable: string; version: string | null; source: string }
  | { type: "system"; runId: string; text: string }
  | { type: "output"; runId: string; stream: "stdout" | "stderr"; text: string }
  | {
      type: "exit";
      runId: string;
      exitCode: number | null;
      signal: string | null;
      durationMs: number;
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

interface ActiveRun {
  id: string;
  child: ChildProcess;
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
  /** The resolved runtime, kept so a restart does not resolve it again. */
  runtime: ResolvedRuntime;
  /** Working directory the program was started in. */
  cwd: string;
  /** How the program was launched. */
  mode: "panel" | "terminal";
}

export class RunProcessSupervisor {
  private readonly active = new Map<string, ActiveRun>();
  private readonly probe = new RuntimeProbe();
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
  private configuredRuntime(runtime: "node" | "python"): string | null {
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
    this.ipc.handle("Run:describeTerminal", async (_event, request: unknown) =>
      this.describeTerminalCommand(request),
    );
    this.ipc.handle("Run:buildTerminalCommand", async (_event, request: unknown) =>
      this.buildTerminalCommandLine(request),
    );
  }

  /**
   * Turn an already-resolved command into a line for a specific shell.
   *
   * The renderer writes this line into the integrated terminal, so the quoting
   * has to match the shell that will read it. Doing it here keeps one copy of
   * the shell grammar in the main process, where it can be tested without a
   * terminal, instead of a second copy in the renderer that can drift.
   */
  private buildTerminalCommandLine(request: unknown): {
    ok: boolean;
    command?: string;
    error?: { code: string; message: string };
  } {
    if (!request || typeof request !== "object")
      return { ok: false, error: { code: "INVALID_REQUEST", message: "A command is required." } };
    const input = request as Record<string, unknown>;
    if (typeof input.executable !== "string" || !input.executable.trim())
      return { ok: false, error: { code: "INVALID_REQUEST", message: "An executable is required." } };

    const args: string[] = [];
    if (input.args !== undefined) {
      if (!Array.isArray(input.args))
        return { ok: false, error: { code: "INVALID_REQUEST", message: "Arguments must be an array." } };
      if (input.args.length > MAX_ARGUMENTS)
        return { ok: false, error: { code: "INVALID_REQUEST", message: "Too many arguments." } };
      for (const value of input.args) {
        if (typeof value !== "string" || value.includes("\0"))
          return { ok: false, error: { code: "INVALID_ARGUMENT", message: "An argument is not a valid string." } };
        if (Buffer.byteLength(value, "utf8") > MAX_ARGUMENT_BYTES)
          return { ok: false, error: { code: "INVALID_ARGUMENT", message: "An argument is too long." } };
        args.push(value);
      }
    }

    const cwd = typeof input.cwd === "string" && input.cwd.trim() ? input.cwd.trim() : null;
    const shell = typeof input.shell === "string" ? input.shell : "";
    return {
      ok: true,
      command: buildShellCommandLine({ executable: input.executable, args, cwd }, shell),
    };
  }

  /** Every live run, so the renderer can rebuild its per-file view. */
  private list(): {
    runs: {
      runId: string;
      targetPath: string;
      mode: "panel" | "terminal";
      state: RunState;
      args: string[];
    }[];
  } {
    return {
      runs: [...this.active.values()].map((run) => ({
        runId: run.id,
        targetPath: run.targetPath,
        mode: run.mode,
        state: run.state,
        args: [...run.programArgs],
      })),
    };
  }

  /** The live run for a file, if one exists. */
  private runForTarget(targetPath: string): ActiveRun | null {
    for (const run of this.active.values())
      if (run.targetPath === targetPath) return run;
    return null;
  }

  /** The single live run for this window, if any. */
  getActiveRunId(): string | null {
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

    const resolution = await this.runtimes.resolve(description.target.runtime, workspace);
    if (!resolution.available)
      return {
        available: false,
        code: resolution.error.code,
        reason: resolution.error.message,
        expectedPath: resolution.error.expectedPath,
      };

    const runtime = resolution.runtime;
    const version =
      runtime.version ??
      (await this.probe.version(runtime.executablePath, runtime.prefix));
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
      !isRunStrategy(input.strategy) ||
      typeof input.projectRoot !== "string" ||
      typeof input.workspaceRoot !== "string" ||
      typeof input.target !== "string"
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

  /** True when `candidate` resolves to `root` or something inside it. */
  private async realInside(candidate: string, root: string): Promise<boolean> {
    const resolvedRoot = await fs.realpath(root);
    const resolvedCandidate = await fs.realpath(candidate);
    return (
      resolvedCandidate === resolvedRoot ||
      resolvedCandidate.startsWith(`${resolvedRoot}${path.sep}`)
    );
  }

  /**
   * Start a run.
   *
   * Returns as soon as the process has been spawned and its state reported, so
   * the renderer can show Starting immediately. Everything after that arrives
   * as events.
   */
  async start(request: unknown): Promise<RunStartResult> {
    const input = this.readRequest(request);
    if (!input)
      return this.fail("INVALID_REQUEST", "A run request is required.", "Cannot run this file");

    // One run per file. A second click on the same file is refused rather than
    // queued, so two programs can never write to one panel. A different file
    // is allowed to run alongside: switching tabs must not stop anything.
    const existing = this.runForTarget(path.resolve(input.target));
    if (existing && !existing.settled)
      return this.fail(
        "ALREADY_RUNNING",
        "This file is already running. Stop it before starting it again.",
        "This file is already running",
      );

    const workspace = this.activeWorkspace();
    if (!workspace)
      return this.fail(
        "NO_ACTIVE_WORKSPACE",
        "Open a folder before running a file.",
        "No folder is open",
      );

    const description = describeRunTarget({
      language: input.language,
      name: input.name,
      path: input.target,
      isSaved: true,
    });
    if (!description.runnable || !description.target)
      return this.fail(
        "NOT_RUNNABLE",
        description.reason || "This file cannot be run.",
        "Cannot run this file",
      );
    const target: RunTarget = description.target;

    // The declared strategy must match the language the file actually is.
    if (target.strategy !== input.strategy)
      return this.fail(
        "STRATEGY_MISMATCH",
        "The file type and the requested runner do not match.",
        "Cannot run this file",
      );

    const projectRoot = path.resolve(input.projectRoot);
    const targetPath = path.resolve(input.target);

    // The target must be inside the workspace, before and after resolution.
    try {
      if (
        !(await this.realInside(projectRoot, workspace)) ||
        !(await this.realInside(targetPath, workspace))
      )
        return this.fail(
          "OUTSIDE_WORKSPACE",
          "This file is outside the open folder.",
          "Cannot run this file",
        );
      const stats = await fs.stat(targetPath);
      if (!stats.isFile())
        return this.fail(
          "INVALID_TARGET",
          "The file could not be found on disk.",
          "Cannot run this file",
        );
    } catch {
      return this.fail(
        "INVALID_TARGET",
        "The file could not be found on disk. It may have been moved or deleted.",
        "Cannot run this file",
      );
    }

    const runId = `run-${Date.now()}-${++this.runCounter}`;
    this.emit({ type: "state", runId, state: "resolving" });

    const resolution = await this.runtimes.resolve(target.runtime, projectRoot);
    if (!resolution.available)
      return this.fail(
        resolution.error.code,
        resolution.error.message,
        `Cannot run ${path.basename(targetPath)}`,
      );
    const runtime = resolution.runtime;

    const version =
      runtime.version ??
      (await this.probe.version(runtime.executablePath, runtime.prefix));
    this.emit({
      type: "runtime",
      runId,
      executable: runtime.executablePath,
      version,
      source: runtime.source,
    });
    this.logLaunch({
      target,
      runtime,
      version,
      cwd: projectRoot,
      targetPath,
      mode: input.mode,
    });

    this.emit({ type: "state", runId, state: "starting" });

    // Re-validate immediately before spawn: the workspace may have changed
    // while the runtime was being resolved.
    try {
      if (
        !(await this.realInside(projectRoot, workspace)) ||
        !(await this.realInside(targetPath, workspace))
      )
        return this.fail(
          "WORKSPACE_CHANGED",
          "The folder changed while the file was starting.",
          "Cannot run this file",
        );
    } catch {
      return this.fail(
        "INVALID_TARGET",
        "The file could not be found on disk.",
        "Cannot run this file",
      );
    }

    const args = [...runtime.prefix, path.relative(projectRoot, targetPath), ...input.args];
    return this.spawnRun(runId, runtime, args, projectRoot, target, {
      targetPath,
      programArgs: [...input.args],
      mode: input.mode,
    });
  }

  /**
   * Write one diagnostic block per launch.
   *
   * The point is to answer "which runtime ran this, and why that one?" from a
   * log alone, without guessing. Environment variables are never printed: they
   * routinely carry tokens.
   */
  private logLaunch(details: {
    target: RunTarget;
    runtime: ResolvedRuntime;
    version: string | null;
    cwd: string;
    targetPath: string;
    mode: "panel" | "terminal";
  }): void {
    const { target, runtime, version, cwd, targetPath, mode } = details;
    console.log(
      [
        `[Execution] Language: ${target.label}`,
        `[Execution] Runtime: ${runtime.name}`,
        `[Execution] Runtime version: ${version ?? "unknown"}`,
        `[Execution] Runtime source: ${runtime.source}`,
        `[Execution] Executable: ${runtime.executablePath}`,
        `[Execution] Working directory: ${cwd}`,
        `[Execution] Target file: ${targetPath}`,
        `[Execution] Execution mode: ${mode}`,
      ].join("\n"),
    );
  }

  private spawnRun(
    runId: string,
    runtime: ResolvedRuntime,
    args: string[],
    cwd: string,
    target: RunTarget,
    meta: { targetPath: string; programArgs: string[]; mode: "panel" | "terminal" },
  ): RunStartResult {
    let child: ChildProcess;
    try {
      child = spawn(runtime.executablePath, args, {
        cwd,
        shell: false,
        windowsHide: true,
        detached: process.platform !== "win32",
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.emit({
        type: "error",
        runId,
        code: "SPAWN_FAILED",
        message,
        title: "Cannot start the program",
      });
      return { ok: false, error: { code: "SPAWN_FAILED", message } };
    }

    const run: ActiveRun = {
      id: runId,
      child,
      state: "starting",
      startedAt: Date.now(),
      cancelled: false,
      timedOut: false,
      truncated: false,
      streamedCharacters: 0,
      pending: [],
      flushTimer: null,
      timeoutTimer: null,
      settled: false,
      targetPath: meta.targetPath,
      programArgs: meta.programArgs,
      runtime,
      cwd,
      mode: meta.mode,
    };
    this.active.set(runId, run);

    child.stdout?.on("data", (chunk) => this.queue(run, "stdout", chunk));
    child.stderr?.on("data", (chunk) => this.queue(run, "stderr", chunk));

    child.on("spawn", () => {
      // Only now is the process really running. Until this fires the UI shows
      // Starting, never Running.
      if (run.settled) return;
      run.state = "running";
      this.emit({ type: "state", runId, state: "running" });
    });

    child.on("error", (error: NodeJS.ErrnoException) => {
      if (run.settled) return;
      this.emit({
        type: "error",
        runId,
        code: error.code || "PROCESS_ERROR",
        message: error.message,
        title: "Cannot start the program",
      });
      this.settle(run, { exitCode: null, signal: null });
    });

    child.on("close", (exitCode, signal) => {
      this.settle(run, { exitCode, signal });
    });

    run.timeoutTimer = setTimeout(() => {
      if (run.settled) return;
      run.timedOut = true;
      this.emit({
        type: "system",
        runId,
        text: `Stopped after ${Math.round(DEFAULT_TIMEOUT_MS / 60000)} minutes: the program did not finish.`,
      });
      this.killTree(child);
    }, DEFAULT_TIMEOUT_MS);
    run.timeoutTimer.unref?.();

    void target;
    return { ok: true, runId };
  }

  /**
   * Start a run in the integrated terminal.
   *
   * The program is launched by the same supervisor, with the same runtime
   * resolution and the same argument validation, but its output is not streamed
   * into the Output panel: the renderer writes the resolved command into a
   * terminal session instead. This method exists so the renderer can ask what
   * the command is without being trusted to build it.
   */
  async describeTerminalCommand(request: unknown): Promise<{
    ok: boolean;
    executable?: string;
    args?: string[];
    cwd?: string;
    error?: { code: string; message: string };
  }> {
    const input = this.readRequest(request);
    if (!input)
      return { ok: false, error: { code: "INVALID_REQUEST", message: "A run request is required." } };

    const workspace = this.activeWorkspace();
    if (!workspace)
      return { ok: false, error: { code: "NO_ACTIVE_WORKSPACE", message: "Open a folder before running a file." } };

    const description = describeRunTarget({
      language: input.language,
      name: input.name,
      path: input.target,
      isSaved: true,
    });
    if (!description.runnable || !description.target)
      return {
        ok: false,
        error: { code: "NOT_RUNNABLE", message: description.reason || "This file cannot be run." },
      };

    const projectRoot = path.resolve(input.projectRoot);
    const targetPath = path.resolve(input.target);
    try {
      if (
        !(await this.realInside(projectRoot, workspace)) ||
        !(await this.realInside(targetPath, workspace))
      )
        return { ok: false, error: { code: "OUTSIDE_WORKSPACE", message: "This file is outside the open folder." } };
    } catch {
      return { ok: false, error: { code: "INVALID_TARGET", message: "The file could not be found on disk." } };
    }

    const resolution = await this.runtimes.resolve(description.target.runtime, projectRoot);
    if (!resolution.available)
      return {
        ok: false,
        error: {
          code: resolution.error.code,
          message: resolution.error.message,
        },
      };
    const runtime = resolution.runtime;

    const version =
      runtime.version ??
      (await this.probe.version(runtime.executablePath, runtime.prefix));
    this.logLaunch({
      target: description.target,
      runtime,
      version,
      cwd: projectRoot,
      targetPath,
      mode: "terminal",
    });

    return {
      ok: true,
      executable: runtime.executablePath,
      args: [...runtime.prefix, path.relative(projectRoot, targetPath), ...input.args],
      cwd: projectRoot,
    };
  }

  /** Coalesce chunks so a fast writer cannot flood IPC. */
  private queue(run: ActiveRun, stream: "stdout" | "stderr", chunk: Buffer | string): void {
    if (run.settled) return;
    const text = String(chunk);
    if (!text) return;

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
    run.settled = true;
    if (run.flushTimer) clearTimeout(run.flushTimer);
    if (run.timeoutTimer) clearTimeout(run.timeoutTimer);
    this.flush(run);
    this.active.delete(run.id);

    const durationMs = Date.now() - run.startedAt;
    const cancelled = run.cancelled;

    this.emit({
      type: "exit",
      runId: run.id,
      exitCode: outcome.exitCode,
      signal: outcome.signal,
      durationMs,
      cancelled,
      timedOut: run.timedOut,
      truncated: run.truncated,
    });

    // A deliberate stop is a neutral outcome, not a failure.
    const state: RunState = cancelled
      ? "cancelled"
      : outcome.exitCode === 0
        ? "success"
        : "error";
    this.emit({ type: "state", runId: run.id, state });
  }

  /**
   * Stop a run.
   *
   * The state moves to Stopping and stays there until the process really
   * exits, so the UI never claims a stop that has not happened.
   */
  async stop(runId: unknown): Promise<boolean> {
    if (typeof runId !== "string") return false;
    const run = this.active.get(runId);
    if (!run || run.settled) return false;
    if (run.state === "stopping") return true;
    run.cancelled = true;
    run.state = "stopping";
    this.emit({ type: "state", runId, state: "stopping" });
    this.killTree(run.child);
    return true;
  }

  /** Terminate the process tree, escalating from TERM to KILL. */
  private killTree(child: ChildProcess): void {
    if (!child.pid) return;
    if (process.platform === "win32") {
      const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        shell: false,
        windowsHide: true,
      });
      killer.unref();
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

  /** Kill everything this window started. Called when the window closes. */
  dispose(): void {
    for (const run of [...this.active.values()]) {
      run.cancelled = true;
      this.killTree(run.child);
      if (run.flushTimer) clearTimeout(run.flushTimer);
      if (run.timeoutTimer) clearTimeout(run.timeoutTimer);
    }
    this.active.clear();
  }
}
