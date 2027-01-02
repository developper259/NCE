/**
 * Run panel: the OUTPUT view for the file runs of this window.
 *
 * This is a view over RunController. It draws what the controller reports and
 * sends user intent back to it; it does not decide whether a process is alive
 * and it does not build command lines. The main process owns the process, the
 * controller owns the state, this owns the pixels.
 *
 * One controller per file, keyed by path. The supervisor runs one program per
 * file and lets different files run side by side, so a single controller would
 * have to drop the output of whichever file the user is not looking at. The
 * visible controller is the active file's; `controller` answers for it, so the
 * rendering code below reads exactly as it did when there was only one.
 *
 * It is deliberately not the terminal: there is no input, no prompt, no ANSI
 * emulation. A program that wants input will block, exactly as it would in a
 * pipe, and the panel says so rather than pretending to be a shell.
 */

/** Languages the renderer offers to run, mirroring the main-process table. */
const RUNNABLE = Object.freeze({
  python: { strategy: "python-script", label: "Python", extensions: [".py"] },
  javascript: {
    strategy: "node-script",
    label: "Node.js",
    extensions: [".js", ".mjs", ".cjs"],
  },
});

/** Languages NCE knows about but cannot run, with the reason to show. */
const UNRUNNABLE_REASONS = Object.freeze({
  typescript:
    "TypeScript needs a build step. Run the compiled JavaScript, or use the terminal.",
});

class RunPanel {
  static RUNNABLE = RUNNABLE;

  /** The bottom panel id this view is registered under. */
  static PANEL_ID = "run";

  /**
   * How many events one unclaimed run may hold.
   *
   * The real hold is the gap between the main process starting to emit and
   * startRun() resolving: a few events, milliseconds. This cap is far above
   * that and far below anything that could matter, so it never truncates a
   * healthy start and never grows without bound if one never resolves.
   */
  static MAX_HELD_EVENTS = 500;

  /**
   * Why a file cannot be run, or null when it can.
   *
   * These are the checks the renderer can make without asking the main
   * process. Runtime availability is confirmed separately, because only the
   * main process can look at the machine.
   *
   * `ignoreUnsaved` exists for the Run path itself: Run saves the file first,
   * so "unsaved" is a step to perform, not a reason to refuse. Everywhere else
   * (the button's enabled state, the idle message) it stays a refusal.
   */
  static describeRunTarget(file, { ignoreUnsaved = false } = {}) {
    if (!file) return { runnable: false, reason: "Open a file to run it." };
    if (file.isPicture || file.type === "picture")
      return { runnable: false, reason: "Images cannot be run." };
    if (!file.path)
      return { runnable: false, reason: "Save the file before running it." };
    if (!ignoreUnsaved && !file.isSaved)
      return { runnable: false, reason: "Save the file before running it." };

    const language = String(file.language || "").toLowerCase();
    const fileName = String(file.name || file.path || "").toLowerCase();
    const compiled = RunPanel.buildStrategies?.find((item) => item.extensions.some((ext) => fileName.endsWith(ext)));
    if (compiled) return { runnable: true, strategy: "compiled-file", language: compiled.language, label: compiled.label, builds: true };
    const spec = RUNNABLE[language];
    if (!spec)
      return {
        runnable: false,
        reason:
          UNRUNNABLE_REASONS[language] ||
          `Running ${language || "this file type"} is not supported yet.`,
      };

    const name = String(file.name || file.path || "").toLowerCase();
    if (!spec.extensions.some((extension) => name.endsWith(extension)))
      return {
        runnable: false,
        reason: `Only ${spec.extensions.join(", ")} files run as ${spec.label}.`,
      };

    return { runnable: true, strategy: spec.strategy, language, label: spec.label };
  }

  constructor(editor) {
    this.editor = editor;

    /**
     * Paths claimed by a run that a workspace change started or stopped. The
     * claim happens before the first await, so the run() wrapper's own bookkeeping
     * must not undo a reset that happened while the start was in flight.
     */
    this.abandonedClaimPaths = new Set();

    /** The workspace this panel's state belongs to. */
    this.currentWorkspaceKey = null;
    this.currentWorkspaceRoot = null;
    /**
     * Bumped on every workspace change, so a run that was still being started
     * when the folder changed can tell it no longer belongs here.
     */
    this.workspaceGeneration = 0;

    /** One controller per file path, so two files can run at once. */
    this.controllers = new Map();
    this.terminalPreparations = new Map();
    /** The last file the panel was asked to run, kept so it can stay visible. */
    this.lastPath = "";
    this.outputTargetPath = "";
    /** Entry id to its rendered text node, per controller, so growth is an append. */
    this.entryNodes = new Map();
    /** True while the view should follow new output. */
    this.following = true;
    this.unsubscribe = null;
    this.unsubscribeActiveTab = null;
    /** True when the user cleared the log, so the placeholder is a prompt. */
    this.cleared = false;
    /**
     * Events that arrived before any controller had adopted their run id.
     *
     * The main process starts a run and begins emitting before startRun()
     * resolves, so the first events (the runtime, the first output) can land
     * while the controller still has no id to claim them. Dropping them lost
     * the runtime line; holding them until adoptRunId() settles it keeps them.
     */
    this.unclaimedEvents = [];
    /**
     * Run ids whose events were dropped for want of a claim.
     *
     * The hold above is a short race, not a queue: if startRun() never
     * resolves, nothing would ever claim the events and the array would grow
     * for the life of the panel. A run that overflows its share is abandoned
     * and remembered here, so its later events are dropped rather than
     * re-buffered.
     */
    this.abandonedRunIds = new Set();

    this.element = document.createElement("div");
    this.element.className = "run-panel";

    this.info = this.buildInfo();
    this.log = this.buildLog();
    this.errorBlock = this.buildErrorBlock();
    this.jumpButton = this.buildJumpButton();

    this.empty = this.buildEmptyState();
    this.logWrap.append(this.log, this.jumpButton);
    // The empty state is a sibling of the log, at the bottom of the panel: the
    // Problems panel holds its own empty state in that same place.
    this.element.append(this.info, this.errorBlock, this.logWrap, this.empty);

    this.log.addEventListener("scroll", () => this.syncFollow());
    this.attachScroller();

    this.subscribeActiveTab();
    this.subscribe();
    this.render();
  }

  /**
   * Repaint when the active file changes.
   *
   * The tab strip already broadcasts this through onActiveTabChange, so the
   * panel joins that list rather than growing a second notification path.
   */
  subscribeActiveTab() {
    if (typeof this.unsubscribeActiveTab === "function") return false;
    const subscribe = this.editor.tabManager?.onActiveTabChange;
    if (typeof subscribe !== "function") return false;
    const unsubscribe = subscribe.call(this.editor.tabManager, () => this.onActiveFileChange());
    this.unsubscribeActiveTab = typeof unsubscribe === "function" ? unsubscribe : null;
    return true;
  }

  /**
   * True when the Output panel is the one on screen.
   *
   * "Open" is not enough: another panel can be showing in the same slot, and
   * repainting a hidden view would be work nobody can see.
   */
  isPanelVisible() {
    const manager = this.editor.bottomPanelManager;
    if (!manager) return true;
    return manager.visible === true && manager.activePanelId === RunPanel.PANEL_ID;
  }

  /**
   * The active file changed: refresh the placeholder, never the output.
   *
   * The log is shared by the files of this window, and output already on screen
   * belongs to whoever produced it: a tab switch must not wipe it or rebuild it
   * from another controller. The only thing that goes stale is the empty state,
   * which names the file, so it is refreshed only while there is no output.
   */
  onActiveFileChange() {
    if (!this.isPanelVisible()) return false;
    // Output already on screen is never touched: it belongs to whoever produced
    // it, and a tab switch is not a reason to clear what the user is reading.
    if (this.entryNodes.size > 0) return false;

    // Nothing is drawn yet. Either this file has output that was never drawn
    // (it ran while another file was on screen), or it has none at all and the
    // placeholder has to name it instead of the file the user just left.
    const entries = this.controller.entries;
    if (entries.length > 0) {
      this.clearLogNodes();
      for (const entry of entries) this.renderEntry(entry);
    }
    this.render();
    return true;
  }

  /**
   * The controller for a file, created on demand.
   *
   * A controller is created before the run is requested, so the claim that
   * blocks a double click and the state the view reads are the same object.
   */
  controllerFor(path) {
    const key = typeof path === "string" ? path : "";
    let controller = this.controllers.get(key);
    if (controller) return controller;
    controller = new RunController({
      onChange: () => {
        // Only the visible file repaints the panel; the others still notify so
        // the button and the tab strip stay honest about their state.
        if (key === this.visiblePath) this.render();
        this.editor.runAction?.refresh();
        this.editor.executionSplitButton?.refresh?.();
      },
      onEntry: (entry) => {
        if (key === this.visiblePath) this.renderEntry(entry);
      },
    });
    this.controllers.set(key, controller);
    return controller;
  }

  /** The Output target can differ from the selected Run configuration. */
  get visiblePath() {
    if (this.outputTargetPath) return this.outputTargetPath;
    const task = this.editor.runTasks?.key();
    if (task) return task;
    const active = this.editor.tabManager?.activeFile?.path;
    if (typeof active === "string" && active) return active;
    return this.lastPath || "";
  }

  /**
   * The controller the panel is drawn from.
   *
   * The active file's, so switching tabs shows that file's output. When no file
   * is open the last run stays on screen instead of the panel going blank.
   */
  get controller() {
    const path = this.visiblePath;
    const existing = this.controllers.get(path);
    if (existing) return existing;
    return this.controllerFor(path);
  }

  /** The controller for a specific file, without changing what is visible. */
  controllerForPath(path) {
    return this.controllerFor(path);
  }

  // ---- construction -------------------------------------------------------

  buildInfo() {
    const info = document.createElement("div");
    info.className = "run-panel-info";
    info.hidden = true;

    this.infoFile = document.createElement("span");
    this.infoFile.className = "run-panel-info-file";

    this.infoLanguage = document.createElement("span");
    this.infoLanguage.className = "run-panel-info-item";

    this.infoRuntime = document.createElement("span");
    this.infoRuntime.className = "run-panel-info-item run-panel-info-runtime";

    this.infoResult = document.createElement("span");
    this.infoResult.className = "run-panel-info-item run-panel-info-result";

    info.append(this.infoFile, this.infoLanguage, this.infoRuntime, this.infoResult);
    return info;
  }

  buildLog() {
    this.logWrap = document.createElement("div");
    this.logWrap.className = "run-panel-log-wrap";

    const log = document.createElement("div");
    log.className = "run-panel-log";
    log.setAttribute("role", "log");
    log.setAttribute("aria-live", "polite");
    log.setAttribute("aria-atomic", "false");
    log.tabIndex = 0;
    return log;
  }

  /**
   * Draw the app's own scrollbar over the log instead of the native one.
   *
   * The log keeps its overflow so the browser still does the scrolling; only
   * the bar is hidden (see `.run-panel-log` in run.css) and this object draws
   * the shared `.scroller` in its place. Without a scroller manager, or before
   * the panel is in the document, the native bar stays as the fallback: a
   * missing scrollbar is worse than an unstyled one.
   */
  attachScroller() {
    if (this.scroller || typeof RunPanelScroller !== "function") return false;
    if (!this.logWrap?.isConnected && !this.element?.isConnected) return false;
    this.scroller = new RunPanelScroller(
      this.editor,
      this.log,
      this.logWrap,
      this.log,
    );
    if (!this.scroller.vScroller) {
      this.scroller = null;
      return false;
    }
    this.log.classList.add("run-panel-log-custom-scroll");
    return true;
  }

  /** Called when the panel becomes the visible one and when it is resized. */
  refreshScroller() {
    if (!this.scroller) this.attachScroller();
    this.scroller?.refresh({ invalidateMetrics: true });
  }

  destroyScroller() {
    this.scroller?.destroy();
    this.scroller = null;
    this.log?.classList.remove("run-panel-log-custom-scroll");
  }

  buildJumpButton() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "run-panel-jump";
    button.textContent = "Jump to latest";
    button.hidden = true;
    button.addEventListener("click", () => {
      this.following = true;
      this.scrollToEnd();
      this.syncFollow();
    });
    return button;
  }

  buildErrorBlock() {
    const block = document.createElement("div");
    block.className = "run-panel-error";
    block.hidden = true;
    block.setAttribute("role", "alert");

    this.errorTitle = document.createElement("p");
    this.errorTitle.className = "run-panel-error-title";

    this.errorMessage = document.createElement("p");
    this.errorMessage.className = "run-panel-error-message";

    this.errorActions = document.createElement("div");
    this.errorActions.className = "run-panel-error-actions";

    block.append(this.errorTitle, this.errorMessage, this.errorActions);
    return block;
  }

  // ---- lifecycle ----------------------------------------------------------

  /** Subscribe to main-process run events exactly once. */
  subscribe() {
    if (this.unsubscribe) return;
    const api = this.editor.api;
    if (typeof api?.onRunEvent !== "function") return;
    this.unsubscribe = api.onRunEvent((event) => this.handleEvent(event));
  }

  unsubscribeEvents() {
    if (typeof this.unsubscribe === "function") this.unsubscribe();
    this.unsubscribe = null;
  }

  prepareTerminalTask(key, target) {
    const requestId = crypto.randomUUID();
    this.terminalPreparations.set(requestId, { key, target });
    return requestId;
  }

  forgetTerminalTask(requestId) {
    this.terminalPreparations.delete(requestId);
  }

  handleEvent(event) {
    if (event?.type === "task") {
      const expected = this.terminalPreparations.get(event.requestId);
      if (!expected || expected.key !== event.targetPath) return;
      this.terminalPreparations.delete(event.requestId);
      this.outputTargetPath = expected.key === this.editor.runTasks?.key() ? "" : expected.key;
      this.lastPath = expected.key;
      if (this.visiblePath === expected.key) {
        this.following = true;
        this.cleared = false;
        this.clearLogNodes();
      }
      this.controllerFor(expected.key).begin(expected.target, event.runId);
      const record = this.executionManager?.records?.get(expected.key);
      if (record) {
        record.supervisedTerminal = true;
        this.executionManager.adoptRunId(expected.key, event.runId);
        record.terminalPreparing = true;
      }
    }
    // Route by run id: the event belongs to whichever file started that run,
    // which is not necessarily the file on screen.
    const runId = typeof event?.runId === "string" ? event.runId : null;
    const owner = runId ? this.controllerForRunId(runId) : this.controller;
    if (!owner) {
      // No controller has claimed this run yet. Keep the event; the claim that
      // follows startRun() replays it in order.
      if (runId && !this.abandonedRunIds.has(runId)) this.holdEvent(event);
      return;
    }
    this.deliver(owner, event);
  }

  /**
   * Hold one event for a run whose controller has not claimed it yet.
   *
   * Bounded on purpose. The legitimate hold is a handful of events over a few
   * milliseconds; anything larger means the start never resolved, and keeping
   * it would be an unbounded buffer fed by a live process.
   */
  holdEvent(event) {
    const runId = event.runId;
    if (!this.heldCounts) this.heldCounts = new Map();
    const held = this.heldCounts.get(runId) || 0;
    if (held >= RunPanel.MAX_HELD_EVENTS) {
      this.abandonedRunIds.add(runId);
      this.heldCounts.delete(runId);
      this.unclaimedEvents = this.unclaimedEvents.filter((each) => each.runId !== runId);
      return;
    }
    this.heldCounts.set(runId, held + 1);
    this.unclaimedEvents.push(event);
  }

  /** Apply one event to its owner and follow the output if the run ended. */
  deliver(owner, event) {
    const accepted = owner.apply(event);
    if (!accepted) return;
    // A run that has ended is a good moment to stop following, so the final
    // output stays where the user can read it.
    if (owner.isTerminal && this.following) this.scrollToEnd();
  }

  /**
   * Replay the events held for this run id, oldest first.
   *
   * Called once a controller knows its id. Anything still unclaimed belongs to
   * another file's run and stays held for it.
   */
  claimUnclaimedEvents(controller, updateExecution = false) {
    if (!this.unclaimedEvents.length || !controller?.runId) return;
    const mine = [];
    const rest = [];
    for (const event of this.unclaimedEvents)
      (event.runId === controller.runId ? mine : rest).push(event);
    this.unclaimedEvents = rest;
    this.heldCounts?.delete(controller.runId);
    for (const event of mine) {
      this.deliver(controller, event);
      if (updateExecution) this.executionManager?.handleEvent(event);
    }
  }

  /** The controller that owns a run id, or null when no file claims it. */
  controllerForRunId(runId) {
    for (const controller of this.controllers.values())
      if (controller.runId === runId) return controller;
    return null;
  }

  /**
   * The workspace changed: forget everything that belonged to the old folder.
   *
   * The view is reused across workspaces, but a controller, a log and a
   * remembered path all name files under the previous root. Showing them under
   * the new one is how output from another project ended up on screen. The
   * terminal panel already takes this hook; this is the same contract for the
   * run view.
   */
  activateWorkspace(workspaceKey, workspaceRoot = null) {
    if (typeof workspaceKey !== "string" || !workspaceKey) return false;
    const changed = this.currentWorkspaceKey !== workspaceKey;
    this.currentWorkspaceKey = workspaceKey;
    this.currentWorkspaceRoot = workspaceRoot || null;
    if (!changed) return false;
    this.workspaceGeneration += 1;
    this.resetForWorkspace();
    return true;
  }

  /** Drop every trace of the previous workspace's runs. */
  resetForWorkspace() {
    const api = this.editor.api;
    for (const controller of this.controllers.values()) {
      const runId = controller.runId;
      // Whatever still arrives for it is a late event from a run this panel
      // has forgotten; dropping it keeps it out of the unclaimed buffer.
      if (runId) this.abandonedRunIds.add(runId);
      // A process still alive belongs to a folder that is no longer open: its
      // output can never be shown here again, so it is stopped rather than
      // left running with nobody watching it. A run that has no id yet is still
      // being started: startRun stops it when the late answer arrives.
      if (runId && controller.canStop && typeof api?.stopRun === "function") {
        try {
          void api.stopRun(runId);
        } catch {
          // A stop that cannot be sent is not a reason to keep the stale state.
        }
      }
    }
    this.controllers.clear();
    this.terminalPreparations.clear();
    this.lastPath = "";
    this.outputTargetPath = "";
    this.following = true;
    this.cleared = false;
    this.unclaimedEvents = [];
    this.heldCounts?.clear();
    this.clearLogNodes();
    this.jumpButton.hidden = true;
    this.log.scrollTop = 0;
    // render() reads the controller getter, which creates one on demand for the
    // visible path. The panel is now empty, so it must not leave a controller
    // behind for a path that no longer belongs to this workspace.
    this.render();
    this.controllers.clear();
    this.refreshScroller();
  }

  onOpen() {
    this.subscribe();
    this.render();
    this.attachScroller();
    this.refreshScroller();
  }

  onActivate() {
    this.subscribe();
    this.render();
    this.refreshScroller();
  }

  onDeactivate() {
    this.scroller?.suspend();
  }

  onClose() {}

  destroy() {
    this.destroyScroller();
    this.unsubscribeEvents();
    if (typeof this.unsubscribeActiveTab === "function") this.unsubscribeActiveTab();
    this.unsubscribeActiveTab = null;
    this.entryNodes.clear();
    // Nothing can claim a held event once the panel is gone.
    this.unclaimedEvents = [];
    this.heldCounts?.clear();
    this.abandonedRunIds.clear();
  }

  focus() {
    this.log.focus();
  }

  // ---- rendering ----------------------------------------------------------

  render() {
    const state = this.controller.state;
    this.element.dataset.state = state;

    // Stopping a run is the bottom panel header's kill button, so the header has
    // to hear about every state change: that button only exists while a run is
    // live. Without this it would keep whatever it read when the panel opened.
    this.editor.bottomPanelManager?.syncControls?.();

    this.renderInfo();
    this.renderError();
    this.refreshEmptyState();
  }

  renderInfo() {
    const { target, runtime, exit } = this.controller;
    const hasRun = Boolean(target);
    this.info.hidden = !hasRun;
    if (!hasRun) {
      // Empty the spans as well as hiding them. A hidden block that still holds
      // the last file's name is one CSS change away from showing it again.
      this.infoFile.textContent = "";
      this.infoFile.title = "";
      this.infoLanguage.textContent = "";
      this.infoRuntime.hidden = true;
      this.infoRuntime.textContent = "";
      this.infoRuntime.title = "";
      this.infoResult.textContent = "";
      delete this.infoResult.dataset.state;
      return;
    }

    this.infoFile.textContent = target.name || target.path || "";
    this.infoFile.title = target.path || "";

    const spec = RunPanel.RUNNABLE[String(target.language || "").toLowerCase()];
    this.infoLanguage.textContent = spec ? spec.label : "";

    if (runtime && (runtime.version || target.task || this.controller.phase?.state === "building")) {
      // The version alone. The runtime's name is already the language label
      // beside it, and the directory it lives in is a detail of how NCE
      // resolved it: a managed runtime resolves to an absolute path inside the
      // app's own tools directory, which filled the header with noise. The
      // full path and the name stay available in the tooltip.
      this.infoRuntime.hidden = false;
      this.infoRuntime.textContent = runtime.version || NCEPath.basename(runtime.executable);
      this.infoRuntime.title = `${NCEPath.basename(runtime.executable) || runtime.executable} ${runtime.version}`;
    } else {
      // Nothing to say, and an empty flex item still costs a gap, so the span
      // is hidden rather than left blank.
      this.infoRuntime.hidden = true;
      this.infoRuntime.textContent = "";
      this.infoRuntime.title = "";
    }

    // Result is only meaningful once the process has ended.
    if (exit && this.controller.isTerminal) {
      const parts = [];
      if (this.controller.state === RunController.STATES.CANCELLED) {
        parts.push("stopped");
      } else if (exit.exitCode !== null && exit.exitCode !== undefined) {
        parts.push(`exit ${exit.exitCode}`);
      } else if (exit.signal) {
        parts.push(exit.signal);
      }
      const duration = RunController.formatDuration(exit.durationMs);
      if (duration) parts.push(duration);
      this.infoResult.textContent = parts.join(" · ");
      this.infoResult.dataset.state = this.controller.state;
    } else {
      const phase = this.controller.phase?.state;
      this.infoResult.textContent = phase === "building" ? "Building" : target.task && phase === "running" ? "Running" : "";
      delete this.infoResult.dataset.state;
    }
  }

  /**
   * Show an actionable error block.
   *
   * Only errors that have a real remedy get an action. A program that exited
   * non-zero gets no button, because there is nothing for NCE to do about it.
   */
  renderError() {
    const error = this.controller.error;
    const state = this.controller.state;

    // A cancelled run is not an error and gets no block.
    if (!error || state === RunController.STATES.CANCELLED) {
      this.errorBlock.hidden = true;
      return;
    }

    this.errorBlock.hidden = false;
    this.errorTitle.textContent = error.title;
    this.errorMessage.textContent = error.message;
    this.errorActions.replaceChildren();

    const action = this.errorAction(error.code);
    if (action) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "run-panel-button run-panel-error-action";
      button.textContent = action.label;
      button.addEventListener("click", action.run);
      this.errorActions.append(button);
    }
  }

  /** The remedy for an error code, when one exists. */
  errorAction(code) {
    if (code === "RUNTIME_UNAVAILABLE" || code === "COMPILER_UNAVAILABLE")
      return {
        label: "Open Version Manager",
        run: () => this.editor.openVersionManager?.(),
      };
    return null;
  }

  /** The quiet line shown when there is nothing to display. */
  buildEmptyState() {
    const empty = document.createElement("p");
    empty.className = "run-panel-empty";
    this.refreshEmptyState(empty);
    return empty;
  }

  /**
   * Write the quiet line, and pick its position with it.
   *
   * A prompt ("Press Run to execute ...") sits at the top-left, where the log
   * starts. A result ("No output.") sits at the bottom-left, where the run
   * ended: the text belongs to the place it describes.
   */
  refreshEmptyState(element = this.empty) {
    const hasEntries = this.controller.entries.length > 0;

    // A cleared log shows the prompt even while the process is still live: the
    // user emptied the view, and leaving it blank would look like a bug.
    element.hidden = hasEntries || (this.controller.isLive && !this.cleared);
    const text = this.emptyText();
    element.textContent = text;
    const isPrompt = text !== "No output.";
    element.classList.toggle("run-panel-empty-bottom", !isPrompt);
    element.classList.toggle("run-panel-empty-top", isPrompt);
  }

  emptyText() {
    // A cleared log is empty on purpose, so it goes back to the prompt. The run
    // may still be live (Clear does not stop it), and "No output." would read
    // as a result when it is only the state of the view.
    if (this.cleared || this.controller.state === RunController.STATES.IDLE) {
      const file = this.editor.tabManager?.activeFile;
      const target = RunPanel.describeRunTarget(file);
      return target.runnable
        ? `Press Run to execute ${file.name}.`
        : target.reason;
    }
    return "No output.";
  }

  /**
   * Append one log entry.
   *
   * Growth is an append on the entry's text node, not a rewrite of the log,
   * so a chatty program costs one DOM write per batch instead of a full
   * re-render per chunk. The controller merges consecutive chunks into one
   * entry, so the delta is whatever was added since the last render.
   */
  renderEntry(entry) {
    if (!entry) return;
    this.empty.hidden = true;

    let node = this.entryNodes.get(entry.id);
    if (!node) {
      const line = document.createElement("div");
      line.className = `run-panel-line run-panel-line-${entry.kind}`;
      line.dataset.kind = entry.kind;
      const text = document.createTextNode(entry.text);
      line.append(text);
      this.log.append(line);
      node = { line, text, length: entry.text.length };
      this.entryNodes.set(entry.id, node);
    } else if (entry.text.length > node.length) {
      node.text.appendData(entry.text.slice(node.length));
      node.length = entry.text.length;
    }

    if (this.following) this.scrollToEnd();
    else this.syncFollow();
  }

  // ---- scrolling ----------------------------------------------------------

  scrollToEnd() {
    this.log.scrollTop = this.log.scrollHeight;
    this.scroller?.syncFromViewport({ invalidateMetrics: true });
  }

  /** True when the view is close enough to the bottom to keep following. */
  isAtEnd() {
    const distance = this.log.scrollHeight - this.log.scrollTop - this.log.clientHeight;
    return distance <= 24;
  }

  /** Follow new output only while the user is at the bottom. */
  syncFollow() {
    this.following = this.isAtEnd();
    this.jumpButton.hidden = this.following;
  }

  // ---- commands -----------------------------------------------------------

  /**
   * Ask what to do with unsaved changes before running.
   *
   * Run executes the file on disk, so a dirty buffer has to be resolved first:
   * Save writes it, Don't Save runs what is already on disk, Cancel aborts.
   * The prompt is the editor's own, so the wording and the buttons match the
   * one shown when closing a tab.
   *
   * Returns "proceed" when the run may continue, or "cancel" when it may not.
   */
  async resolveUnsavedChanges(files, isCurrent = () => true) {
    for (const file of Array.isArray(files) ? files : [files]) {
      if (!isCurrent()) return "cancel";
      if (file?.isSaved !== false) continue;
      const popup = this.editor.savePopupManager;
      if (typeof popup?.confirmClose !== "function") return "cancel";
      try {
        const choice = await popup.confirmClose(file.id);
        if (!isCurrent()) return "cancel";
        if (choice === "dontSave") continue;
        if (choice !== "save" || !await this.saveFile(file)) return "cancel";
      } catch {
        return "cancel";
      }
    }
    return isCurrent() ? "proceed" : "cancel";
  }

  /**
   * Run the active file.
   *
   * Unsaved changes are never silently ignored: they are resolved with the
   * save prompt first, and a cancel means the file is not run at all.
   */
  async run({ args = [], path = null, action = "run", focusOutput = false } = {}) {
    const target = path || this.editor.tabManager?.activeFile?.path;
    const controller = this.controllerFor(target);
    if (controller.isLive) return { success: false, code: "ALREADY_RUNNING" };
    // Claim the run before the first await. The save prompt and the save itself
    // are asynchronous, so a second click would otherwise get past the guard
    // above and start a second process while the first was still asking.
    controller.begin(null, null);
    // The header's Run button lives here, not in ExecutionButton, so this is
    // where the editor's Run control has to learn that a run started. Claiming
    // before the first await also means the tab-strip button turns to Stop at
    // the same moment this one does, rather than after the process is up.
    this.claimExecution(target, { args, action });
    let result;
    try {
      result = await this.startRun({ args, path: target, action, focusOutput });
    } catch (error) {
      controller.reset();
      this.failExecution(target, error);
      this.render();
      throw error;
    }
    // A refusal is a return value, not a throw, and it can come from any of the
    // early exits in startRun (not runnable, no workspace, no API, cancelled,
    // unsaved, or the main process saying no). The claim above already told the
    // tab-strip control a run had started, so every one of them has to be
    // reported or that control stays on Starting for good. A run a workspace
    // change abandoned is the one exception: its claim was already reported to
    // the manager before the change, and reporting it again would bring the
    // record back.
    if (!result?.success && !this.abandonedClaimPaths.delete(target)) {
      this.failExecution(target, { code: result?.code });
    }
    return result;
  }

  async startTask({ task, key, request, focusOutput = false }) {
    const generation = this.workspaceGeneration;
    const controller = this.controllerFor(key);
    this.outputTargetPath = focusOutput || key !== this.editor.runTasks?.key() ? key : "";
    controller.begin({ name: task.name, path: "", language: task.language, task: true }, null);
    this.lastPath = key;
    this.following = true;
    this.cleared = false;
    this.clearLogNodes();
    this.render();
    let response;
    try { response = await this.editor.api.startConfiguredTask(request); }
    catch (error) { response = { ok: false, error: { code: "RUN_FAILED", message: error?.message } }; }
    const result = response?.ok ? response.value : response;
    if (generation !== this.workspaceGeneration) {
      if (result?.runId) void this.editor.api.stopRun(result.runId);
      return { success: false, code: "WORKSPACE_CHANGED" };
    }
    if (!result?.ok || !result.runId) {
      const error = result?.error || {};
      controller.apply({ type: "error", runId: null, code: error.code,
        title: "Cannot start the task", message: error.message || "The task could not be started." });
      controller.applyState(RunController.STATES.ERROR);
      return { success: false, code: error.code, reason: error.message };
    }
    controller.adoptRunId(result.runId);
    this.adoptExecution(key, result.runId);
    this.claimUnclaimedEvents(controller, true);
    return { success: true, runId: result.runId };
  }

  async startRun({ args = [], path = null, action = "run", focusOutput = false } = {}) {
    const generation = this.workspaceGeneration;
    const file = path
      ? this.editor.tabManager?.tabs?.find((tab) => tab.path === path)
      : this.editor.tabManager?.activeFile;
    const controller = this.controllerFor(file?.path || path);
    // Run saves the file before starting, so an unsaved file is still runnable.
    const target = RunPanel.describeRunTarget(file, { ignoreUnsaved: true });
    if (!target.runnable) {
      controller.reset();
      this.render();
      return { success: false, code: "NOT_RUNNABLE", reason: target.reason };
    }

    const root = this.editor.fileExplorer?.rootPath;
    if (typeof root !== "string" || !root.trim()) {
      controller.reset();
      this.render();
      return { success: false, code: "NO_WORKSPACE", reason: "Open a folder before running a file." };
    }

    const api = this.editor.api;
    if (typeof api?.startRun !== "function") {
      controller.reset();
      this.render();
      return { success: false, code: "UNAVAILABLE", reason: "Running files is unavailable in this build." };
    }

    // Resolve the dirty buffer before anything else: Save writes it, Don't Save
    // runs the file as it is on disk, Cancel aborts without starting.
    const isCurrent = () => this.workspaceGeneration === generation && this.editor.fileExplorer?.rootPath === root;
    const capturedPath = file.path;
    if ((await this.resolveUnsavedChanges(file, isCurrent)) === "cancel" || !isCurrent() || file.path !== capturedPath) {
      controller.reset();
      this.render();
      return {
        success: false,
        code: "CANCELLED",
        reason: "The file was not saved, so it was not run.",
      };
    }

    // A file that was never saved has no path on disk to execute yet.
    if (!file.path) {
      controller.reset();
      this.render();
      return {
        success: false,
        code: "NOT_SAVED",
        reason: "Save the file before running it.",
      };
    }

    // A snapshot of the target, so a later tab switch cannot change what the
    // panel claims it ran.
    const snapshot = {
      id: file.id,
      name: file.name,
      path: file.path,
      language: target.language,
    };

    this.lastPath = file.path;
    this.outputTargetPath = focusOutput ? file.path : "";
    controller.begin(snapshot, null);
    // A new run is not a cleared log: its own empty state, if it prints nothing,
    // is a result and has to say so.
    this.cleared = false;
    if (file.path === this.visiblePath) {
      this.clearLogNodes();
      this.following = true;
    }
    this.render();

    let result;
    try {
      result = await api.startRun({
        strategy: target.strategy,
        projectRoot: root,
        workspaceRoot: root,
        target: file.path,
        language: target.language,
        name: file.name,
        args: Array.isArray(args) ? args : [],
        ...(target.builds ? { action } : {}),
        mode: "panel",
      });
    } catch (error) {
      result = {
        ok: false,
        error: { code: "RUN_FAILED", message: error?.message || String(error) },
      };
    }

    // The workspace can change while the start is in flight: the folder may be
    // switched, or the panel closed and rebuilt. The controller this run
    // belongs to may no longer be in the map, so the generation is the truth.
    if (this.workspaceGeneration !== generation) {
      // The folder changed while the process was starting. It belongs to a
      // workspace that is no longer open, so it is stopped here instead of
      // running on with no panel left to show its output.
      if (result?.ok && result.runId && typeof api?.stopRun === "function") {
        try {
          void api.stopRun(result.runId);
        } catch {
          // Nothing to do: the run is forgotten either way.
        }
      }
      if (result?.runId) this.abandonedRunIds.add(result.runId);
      // The reset may have already forgotten this run, but the controller it
      // started can still be in the map: drop it so it does not survive the
      // switch under a run id that is now abandoned. The run() wrapper below
      // reports the claim for the same path, so it is remembered as abandoned
      // and the wrapper leaves the manager alone.
      this.abandonedClaimPaths.add(file.path);
      if (this.controllers.get(file.path) === controller) this.controllers.delete(file.path);
      return {
        success: false,
        code: "WORKSPACE_CHANGED",
        reason: "The folder changed while the file was starting.",
      };
    }

    if (!result?.ok) {
      const code = result?.error?.code || "RUN_FAILED";
      const [title, message] = String(result?.error?.message || "").split("\u0000");
      controller.apply({
        type: "error",
        runId: controller.runId,
        code,
        title: title || "Cannot run this file",
        message: message || title || "The file could not be started.",
      });
      controller.applyState(RunController.STATES.ERROR);
      return { success: false, code };
    }

    controller.adoptRunId(result.runId);
    // The editor's Run control tracks this file by run id. Without the handoff
    // it keeps the null that claim() left behind and stays on Run while this
    // panel shows Stop.
    this.adoptExecution(file.path, result.runId);
    this.claimUnclaimedEvents(controller, true);
    return { success: true, runId: result.runId };
  }

  /** The editor's execution manager, if the editor has one. */
  get executionManager() {
    return this.editor.executionManager || null;
  }

  /**
   * Tell the editor's Run control that this panel started a run.
   *
   * The panel is the one that talks to the main process, so it is the one that
   * knows a run exists. The tab-strip control reads the ExecutionManager, so
   * without this the two controls disagree: the panel shows Stop while the
   * tab strip still offers Run.
   */
  claimExecution(path, { args = [], action = "run" } = {}) {
    if (typeof path !== "string" || !path) return false;
    const manager = this.executionManager;
    if (typeof manager?.claim !== "function") return false;
    const pending = manager.records?.get(path);
    if (pending?.state !== "resolving" || pending.mode !== "panel")
      manager.claim(path, { mode: "panel", args });
    const record = manager.records?.get(path);
    if (record) {
      record.fileAction = action;
      record.buildOnly = action === "build";
    }
    return true;
  }

  /** The main process assigned a run id: hand it to the Run control too. */
  adoptExecution(path, runId) {
    if (typeof path !== "string" || !path) return false;
    const manager = this.executionManager;
    if (typeof manager?.adoptRunId !== "function") return false;
    manager.adoptRunId(path, runId);
    if (typeof manager.markRunning === "function") manager.markRunning(path);
    return true;
  }

  /** The run never started: the Run control must not stay on Starting. */
  failExecution(path, error) {
    if (typeof path !== "string" || !path) return false;
    const manager = this.executionManager;
    if (typeof manager?.fail !== "function") return false;
    manager.fail(path, {
      code: error?.code || "RUN_FAILED",
      message: error?.message || "The file could not be started.",
      title: "Cannot run this file",
    });
    return true;
  }

  /** Save the file through the editor's own save path. */
  async saveFile(file) {
    try {
      if (typeof this.editor.tabManager?.saveFileOnce === "function") {
        const saved = await this.editor.tabManager.saveFileOnce(file);
        return saved !== false && file.isSaved !== false;
      }
      if (typeof file.save === "function") {
        await file.save();
        return file.isSaved !== false;
      }
    } catch {
      return false;
    }
    return false;
  }

  /** Stop the run of a file. The state stays Stopping until the process exits. */
  async stop({ path = null } = {}) {
    const target = path || this.visiblePath;
    const manager = this.executionManager;
    if (typeof manager?.stop === "function") return manager.stop(target);
    const controller = this.controllers.get(target);
    const runId = controller?.runId;
    if (!runId || !controller.canStop) return false;
    const api = this.editor.api;
    if (typeof api?.stopRun !== "function") return false;
    // Say so before the call: the tab-strip control should show Stopping the
    // moment this one does, not after the process has actually exited.
    if (typeof manager?.markStopping === "function") manager.markStopping(target);
    try {
      return Boolean(await api.stopRun(runId));
    } catch {
      return false;
    }
  }

  /** Clear the visible output. Does not touch the process. */
  clear() {
    this.controller.clear();
    this.clearLogNodes();
    // The log is empty because the user emptied it, not because the run printed
    // nothing: the placeholder goes back to the prompt rather than reporting a
    // result. The next run clears this again.
    this.cleared = true;
    this.refreshEmptyState();
  }

  /**
   * The bottom panel's clear action.
   *
   * The panel header owns the button, so this is the hook it calls. It is the
   * same work as clear(), named for the panel contract.
   */
  onClear() {
    this.clear();
    return true;
  }

  clearLogNodes() {
    this.log.replaceChildren();
    this.entryNodes.clear();
  }
}

if (typeof window !== "undefined") window.RunPanel = RunPanel;
