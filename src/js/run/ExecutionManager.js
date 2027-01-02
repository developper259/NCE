/**
 * Execution manager: which file is running, in what mode, with what arguments.
 *
 * The Run control is one button that acts on the active file, so it has to know
 * more than "something is running". It has to know *which* file, because a run
 * started on test.py must keep running while the user looks at index.js, and the
 * button must show Run for index.js and Stop for test.py.
 *
 * This class is that knowledge. It holds no DOM and never touches IPC directly
 * beyond the calls it is given, so the lifecycle can be tested without a
 * browser. The view asks it questions; it does not tell the view what to draw.
 *
 * State is keyed by absolute file path, because that is what the main process
 * identifies a run by. A run is one of:
 *
 *   idle     no run for this file
 *   live     a process exists (starting, running) or is being stopped
 *   done     the last run ended; its result is still worth showing
 *
 * The mode and arguments of the last run are remembered per file, so Restart
 * can repeat exactly what was asked for without the user retyping anything.
 */

/** Run modes the UI can offer. */
const EXECUTION_MODES = Object.freeze({
  PANEL: "panel",
  TERMINAL: "terminal",
});

/** Lifecycle states, mirroring the supervisor's. */
const EXECUTION_STATES = Object.freeze({
  IDLE: "idle",
  RESOLVING: "resolving",
  STARTING: "starting",
  BUILDING: "building",
  RUNNING: "running",
  STOPPING: "stopping",
  SUCCESS: "success",
  ERROR: "error",
  CANCELLED: "cancelled",
});

const EXECUTION_LIVE_STATES = new Set([
  EXECUTION_STATES.RESOLVING,
  EXECUTION_STATES.STARTING,
  EXECUTION_STATES.BUILDING,
  EXECUTION_STATES.RUNNING,
  EXECUTION_STATES.STOPPING,
]);

class ExecutionManager {
  static MODES = EXECUTION_MODES;
  static STATES = EXECUTION_STATES;

  constructor(editor) {
    this.editor = editor;

    /**
     * Per-file record, keyed by absolute path.
     *
     * `runId` is the main process's id for the current run. `mode` and `args`
     * are what the run was started with, kept after it ends so Restart and
     * "Run again with the same arguments" need no memory of their own.
     */
    this.records = new Map();

    /** Last arguments typed per file, offered back in the dialog. */
    this.lastArguments = new Map();

    /** Listeners notified when any execution state changes. */
    this.listeners = new Set();
    this.pendingTerminalExits = new Map();

    this.unsubscribe = null;
    this.unsubscribeTerminal = null;
    this.subscribe();
  }

  /** Follow the main process's run events. */
  subscribe() {
    if (this.unsubscribe) return true;
    const api = this.editor.api;
    if (typeof api?.onRunEvent !== "function") return false;
    this.unsubscribe = api.onRunEvent((event) => this.handleEvent(event));
    this.subscribeTerminalExits();
    return true;
  }

  /**
   * Follow terminal exits for runs launched in the integrated terminal.
   *
   * A terminal run is a direct PTY child, not a panel-supervised process. Its
   * Terminal:exit event carries the session id used as the run id, so the button
   * can finish the correct per-file record without a second lifecycle channel.
   */
  subscribeTerminalExits() {
    if (this.unsubscribeTerminal) return true;
    const api = this.editor.api;
    if (typeof api?.onTerminalExit !== "function") return false;
    this.unsubscribeTerminal = api.onTerminalExit((payload) => this.handleTerminalExit(payload));
    return true;
  }

  /** A terminal session ended: finish the run that was launched in it. */
  handleTerminalExit(payload) {
    const sessionId = typeof payload?.sessionId === "string" ? payload.sessionId : null;
    if (!sessionId) return false;
    const record = this.findByRunId(sessionId);
    if (!record) {
      if (this.pendingTerminalExits.size >= 32 && !this.pendingTerminalExits.has(sessionId))
        this.pendingTerminalExits.delete(this.pendingTerminalExits.keys().next().value);
      this.pendingTerminalExits.set(sessionId, {
        exitCode: Number.isFinite(payload?.exitCode) ? payload.exitCode : null,
        signal: payload?.signal ? String(payload.signal) : null,
      });
      return false;
    }
    return this.finishTerminalExit(record, payload);
  }

  finishTerminalExit(record, payload) {
    if (!record || record.mode !== EXECUTION_MODES.TERMINAL || record.supervisedTerminal) return false;
    if (!EXECUTION_LIVE_STATES.has(record.state)) return false;
    record.exit = {
      exitCode: Number.isFinite(payload?.exitCode) ? payload.exitCode : null,
      signal: payload?.signal ? String(payload.signal) : null,
      durationMs: 0,
      cancelled: record.state === EXECUTION_STATES.STOPPING,
    };
    record.state =
      record.state === EXECUTION_STATES.STOPPING
        ? EXECUTION_STATES.CANCELLED
        : record.exit.exitCode === 0
          ? EXECUTION_STATES.SUCCESS
          : EXECUTION_STATES.ERROR;
    void this.closeCancelledTerminal(record);
    this.notify();
    return true;
  }

  destroy() {
    if (typeof this.unsubscribe === "function") this.unsubscribe();
    if (typeof this.unsubscribeTerminal === "function") this.unsubscribeTerminal();
    this.unsubscribe = null;
    this.unsubscribeTerminal = null;
    this.listeners.clear();
    this.records.clear();
    this.pendingTerminalExits.clear();
  }

  /** Register a callback for state changes. Returns an unsubscribe function. */
  onChange(callback) {
    if (typeof callback !== "function") return () => {};
    this.listeners.add(callback);
    return () => this.listeners.delete(callback);
  }

  notify() {
    for (const listener of [...this.listeners]) {
      try {
        listener(this);
      } catch {
        // A broken listener must not stop the others from repainting.
      }
    }
  }

  /** The record for a path, created on demand. */
  record(path) {
    const key = typeof path === "string" ? path : "";
    let record = this.records.get(key);
    if (!record) {
      record = {
        path: key,
        runId: null,
        launchToken: Symbol(),
        state: EXECUTION_STATES.IDLE,
        mode: EXECUTION_MODES.PANEL,
        args: [],
        exit: null,
        error: null,
      };
      this.records.set(key, record);
    }
    return record;
  }

  /** The record for the active file, or null when nothing is open. */
  activeRecord() {
    const path = this.editor.runTasks?.key() || this.editor.tabManager?.activeFile?.path;
    if (typeof path !== "string" || !path) return null;
    return this.records.get(path) || null;
  }

  /** Explicit runs shown in Output can be independent of the selected configuration. */
  foregroundRecord() {
    const path = this.editor.runPanel?.outputTargetPath;
    return this.isPathLive(path) ? this.records.get(path) : this.activeRecord();
  }

  canStop(record = this.foregroundRecord()) {
    return Boolean(record?.runId && EXECUTION_LIVE_STATES.has(record.state) &&
      record.state !== EXECUTION_STATES.STOPPING);
  }

  canRestart(record, mode) {
    return this.canStop(record) && (mode !== EXECUTION_MODES.TERMINAL || record.buildOnly !== true);
  }

  async restart(record, mode, launch, timeoutMs) {
    if (!this.canRestart(record, mode)) return false;
    const { runId, launchToken } = record;
    const isCurrent = () => this.records.get(record.path) === record && record.launchToken === launchToken;
    if (!await this.stop(record.path) || !isCurrent() || !await this.waitForExit(record, timeoutMs)) return false;
    if (!isCurrent()) return false;
    return launch(runId);
  }

  async stop(path) {
    const record = this.records.get(path);
    const api = this.editor.api;
    if (!record || !this.canStop(record) || typeof api?.stopRun !== "function") return false;
    const { runId, state, launchToken } = record;
    this.markStopping(path);

    let accepted = false;
    try { accepted = Boolean(await api.stopRun(runId)); } catch {}
    if (!accepted && this.records.get(path) === record && record.launchToken === launchToken &&
        record.state === EXECUTION_STATES.STOPPING && !record.exit) {
      record.state = state;
      this.notify();
    }
    return accepted;
  }

  async closeCancelledTerminal(record) {
    if (record.state !== EXECUTION_STATES.CANCELLED || record.mode !== EXECUTION_MODES.TERMINAL ||
        record.terminalPreparing || !record.runId) return;
    try { await this.editor.terminalPanel?.closeSession?.(record.runId); } catch {}
  }

  waitForExit(record, timeoutMs = 5000) {
    const launchToken = record.launchToken;
    const isLive = () => this.records.get(record.path) === record &&
      record.launchToken === launchToken && this.isPathLive(record.path);
    if (!isLive()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const finish = (result) => {
        unsubscribe();
        clearTimeout(timer);
        resolve(result);
      };
      const unsubscribe = this.onChange(() => { if (!isLive()) finish(true); });
      const timer = setTimeout(() => finish(false), timeoutMs);
    });
  }

  /** True when the active file has a process. */
  isActiveLive() {
    const record = this.activeRecord();
    return this.isPathLive(record?.path);
  }

  /** True when a specific file has an execution in a live or transitional state. */
  isPathLive(path) {
    if (typeof path !== "string" || !path) return false;
    const record = this.records.get(path);
    return Boolean(record && EXECUTION_LIVE_STATES.has(record.state));
  }

  /** True when the active file's process is being stopped. */
  isActiveStopping() {
    return this.activeRecord()?.state === EXECUTION_STATES.STOPPING;
  }

  /**
   * Apply an event from the main process.
   *
   * Events carry a run id, not a path, so the record is found by id. An event
   * for an unknown id is a run this manager did not start in this session (a
   * reload, or a run started before the window was rebuilt) and is adopted only
   * when it names a target we can match.
   */
  handleEvent(event) {
    if (!event || typeof event !== "object" || event.type === "task") return false;
    const runId = typeof event.runId === "string" ? event.runId : null;
    if (!runId) return false;

    const record = this.findByRunId(runId) || this.findByRunId(event.sessionId) || this.adopt(event);
    if (!record) return false;

    switch (event.type) {
      case "state": {
        const next = event.state;
        if (!Object.values(EXECUTION_STATES).includes(next)) return false;
        if (record.state === EXECUTION_STATES.STOPPING &&
            EXECUTION_LIVE_STATES.has(next) && next !== EXECUTION_STATES.STOPPING) return false;
        if (record.state === next) return true;
        // A terminal state is final for that run id. A late `running` from a
        // dying process must not resurrect it.
        if (
          [EXECUTION_STATES.SUCCESS, EXECUTION_STATES.ERROR, EXECUTION_STATES.CANCELLED].includes(
            record.state,
          ) &&
          ![
            EXECUTION_STATES.SUCCESS,
            EXECUTION_STATES.ERROR,
            EXECUTION_STATES.CANCELLED,
          ].includes(next)
        )
          return false;
        record.state = next;
        if (next === EXECUTION_STATES.RUNNING) record.error = null;
        void this.closeCancelledTerminal(record);
        this.notify();
        return true;
      }
      case "exit": {
        record.exit = {
          exitCode: Number.isFinite(event.exitCode) ? event.exitCode : null,
          signal: event.signal ? String(event.signal) : null,
          durationMs: Number.isFinite(event.durationMs) ? event.durationMs : 0,
          cancelled: event.cancelled === true,
        };
        this.notify();
        return true;
      }
      case "error": {
        record.error = {
          code: String(event.code || "RUN_FAILED"),
          message: String(event.message || ""),
          title: String(event.title || "Cannot run this file"),
        };
        this.notify();
        return true;
      }
      default:
        return false;
    }
  }

  findByRunId(runId) {
    for (const record of this.records.values())
      if (record.runId === runId) return record;
    return null;
  }

  /**
   * Attach an unknown run to a record.
   *
   * Only a run that names its target can be adopted, and only if no other
   * record already claims that run id.
   */
  adopt(event) {
    const target = typeof event.targetPath === "string" ? event.targetPath : null;
    if (!target) return null;
    const record = this.record(target);
    if (record.runId && record.runId !== event.runId) return null;
    record.runId = event.runId;
    if (event.mode === EXECUTION_MODES.TERMINAL || event.mode === EXECUTION_MODES.PANEL)
      record.mode = event.mode;
    return record;
  }

  /**
   * Claim a run before it is requested.
   *
   * The claim happens before the first await, so a second click cannot start a
   * second process while the first is still being prepared.
   */
  claim(path, { mode, args }) {
    const record = this.record(path);
    record.state = EXECUTION_STATES.RESOLVING;
    // The supervisor id can become a terminal session id during startup.
    record.launchToken = Symbol();
    record.runId = null;
    record.exit = null;
    record.error = null;
    record.mode = mode === EXECUTION_MODES.TERMINAL ? EXECUTION_MODES.TERMINAL : EXECUTION_MODES.PANEL;
    record.args = Array.isArray(args) ? [...args] : [];
    if (record.args.length) this.lastArguments.set(path, [...record.args]);
    record.buildOnly = false;
    record.terminalPreparing = false;
    record.supervisedTerminal = false;
    this.notify();
    return record;
  }

  /** Attach the run id the main process assigned. */
  adoptRunId(path, runId) {
    if (typeof runId !== "string" || !runId) return false;
    const record = this.record(path);
    record.runId = runId;
    const pendingExit = this.pendingTerminalExits.get(runId);
    if (pendingExit) {
      this.pendingTerminalExits.delete(runId);
      this.finishTerminalExit(record, { sessionId: runId, ...pendingExit });
    }
    this.notify();
    return true;
  }

  terminalStarted(path, sessionId) {
    const record = this.records.get(path);
    if (!record) return false;
    record.terminalPreparing = false;
    if (!this.adoptRunId(path, sessionId)) return false;
    if (record.supervisedTerminal) void this.closeCancelledTerminal(record);
    this.markRunning(path);
    return true;
  }

  /**
   * The process is really up.
   *
   * A panel run learns this from the supervisor's `running` event; a terminal
   * run learns it after the main process creates its dedicated PTY child.
   */
  markRunning(path) {
    const record = this.record(path);
    if (!EXECUTION_LIVE_STATES.has(record.state) || record.state === EXECUTION_STATES.STOPPING) return false;
    record.state = EXECUTION_STATES.RUNNING;
    record.error = null;
    this.notify();
    return true;
  }

  /** The user asked to stop; the process has not exited yet. */
  markStopping(path) {
    const record = this.record(path);
    if (!EXECUTION_LIVE_STATES.has(record.state)) return false;
    record.state = EXECUTION_STATES.STOPPING;
    this.notify();
    return true;
  }

  /** Mark a run as failed before it ever reached the main process. */
  fail(path, { code, message, title }) {
    const record = this.record(path);
    if (code === "CANCELLED" || record.state === EXECUTION_STATES.CANCELLED) {
      record.state = EXECUTION_STATES.CANCELLED;
      this.notify();
      return record;
    }
    record.state = EXECUTION_STATES.ERROR;
    record.runId = null;
    record.error = {
      code: String(code || "RUN_FAILED"),
      message: String(message || ""),
      title: String(title || "Cannot run this file"),
    };
    this.notify();
    return record;
  }

  /**
   * Forget every per-file record when the workspace changes.
   *
   * Records are keyed by absolute path, so one from the previous workspace can
   * never match a file in the new one. Keeping it would leave Restart and the
   * Run control answering for a file that is no longer open.
   */
  resetWorkspace() {
    this.pendingTerminalExits.clear();
    if (!this.records.size && !this.lastArguments.size) return false;
    this.records.clear();
    this.lastArguments.clear();
    this.notify();
    return true;
  }

  /** Return a record to idle, discarding its result. */
  reset(path) {
    const record = this.record(path);
    record.state = EXECUTION_STATES.IDLE;
    record.runId = null;
    record.exit = null;
    record.error = null;
    this.notify();
    return record;
  }

  /** The last arguments used for a file, for the dialog's default value. */
  argumentsFor(path) {
    return [...(this.lastArguments.get(path) || [])];
  }

  rebasePath(oldPath, newPath) {
    if (typeof oldPath !== "string" || !oldPath ||
        typeof newPath !== "string" || !newPath || NCEPath.equals(oldPath, newPath))
      return false;
    let changed = false;
    for (const [key, record] of [...this.records]) {
      if (!NCEPath.isInside(record.path || key, oldPath)) continue;
      const nextPath = NCEPath.rebase(record.path || key, oldPath, newPath);
      const existing = this.records.get(nextPath);
      if (existing && existing !== record) continue;
      this.records.delete(key);
      record.path = nextPath;
      this.records.set(nextPath, record);
      changed = true;
    }
    for (const [key, args] of [...this.lastArguments]) {
      if (!NCEPath.isInside(key, oldPath)) continue;
      const nextPath = NCEPath.rebase(key, oldPath, newPath);
      this.lastArguments.delete(key);
      this.lastArguments.set(nextPath, args);
      changed = true;
    }
    if (changed) this.notify();
    return changed;
  }

  /**
   * Rebuild the per-file view from the main process.
   *
   * A window reload loses the renderer's memory but not the processes, so the
   * supervisor is asked what is still alive and the records are rebuilt from
   * that. Without this a run started before a reload would be invisible and
   * unstoppable.
   */
  async syncFromMain() {
    const api = this.editor.api;
    if (typeof api?.listRuns !== "function") return false;
    let result;
    try {
      result = await api.listRuns();
    } catch {
      return false;
    }
    const runs = Array.isArray(result?.runs) ? result.runs : [];
    for (const run of runs) {
      if (typeof run?.targetPath !== "string" || typeof run?.runId !== "string") continue;
      const record = this.record(run.targetPath);
      record.runId = run.runId;
      record.state = Object.values(EXECUTION_STATES).includes(run.state)
        ? run.state
        : EXECUTION_STATES.RUNNING;
      record.mode = run.mode === EXECUTION_MODES.TERMINAL
        ? EXECUTION_MODES.TERMINAL
        : EXECUTION_MODES.PANEL;
      record.supervisedTerminal = record.mode === EXECUTION_MODES.TERMINAL;
      record.buildOnly = run.buildOnly === true;
      record.args = Array.isArray(run.args) ? [...run.args] : [];
    }
    this.notify();
    return true;
  }
}

if (typeof window !== "undefined") window.ExecutionManager = ExecutionManager;
