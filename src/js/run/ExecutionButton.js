/**
 * Execution button: the minimal Run/Stop control at the right of the tab strip.
 *
 * Two icons and nothing else: the main icon is Play when the active file is
 * idle and Stop while it runs, and the chevron opens the action menu. There is
 * no label, no permanent background and no border, so the control reads as part
 * of the tab bar rather than a widget sitting on top of it.
 *
 * The button owns no execution logic. It asks ExecutionManager what the active
 * file is doing and RunPanel to do it, so the same engine serves the keyboard
 * shortcut, the menu and the button itself.
 *
 * The state it draws is per file, never a global "is something running": a run
 * started on test.py keeps going while index.js is on screen, and the button
 * shows Play for index.js and Stop for test.py.
 */

class ExecutionButton {
  constructor(editor) {
    this.editor = editor;
    this.menuOpen = false;

    this.element = document.createElement("div");
    this.element.className = "execution-button";
    this.element.hidden = true;

    this.mainButton = document.createElement("button");
    this.mainButton.type = "button";
    this.mainButton.className = "execution-button-main";

    this.icon = document.createElement("i");
    this.icon.className = "fi fi-rr-play execution-button-icon";
    this.icon.setAttribute("aria-hidden", "true");

    this.mainButton.append(this.icon);

    this.toggleButton = document.createElement("button");
    this.toggleButton.type = "button";
    this.toggleButton.className = "execution-button-toggle";
    this.toggleButton.setAttribute("aria-label", "Execution options");
    this.toggleButton.setAttribute("aria-haspopup", "menu");
    this.toggleButton.setAttribute("aria-expanded", "false");
    this.toggleButton.title = "Execution options";

    const chevron = document.createElement("i");
    chevron.className = "fi fi-rr-angle-small-down execution-button-chevron";
    chevron.setAttribute("aria-hidden", "true");
    this.toggleButton.appendChild(chevron);

    this.element.append(this.mainButton, this.toggleButton);

    this.menu = new ExecutionMenu({ onClose: () => this.onMenuClosed() });
    this.menu.onChoose = (id) => void this.runAction(id);

    this.mainButton.addEventListener("click", () => void this.onMainClick());
    this.toggleButton.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.toggleMenu();
    });

    // A click anywhere else closes the menu, the way a native menu behaves.
    this.onDocumentPointerDown = (event) => {
      if (!this.menu.isOpen) return;
      if (this.element.contains?.(event.target)) return;
      if (this.menu.element.contains?.(event.target)) return;
      this.closeMenu();
    };
    document.addEventListener?.("pointerdown", this.onDocumentPointerDown, true);

    this.unsubscribeTab = this.editor.tabManager?.onActiveTabChange?.(() => this.refresh());
    this.unsubscribeState = this.editor.executionManager?.onChange?.(() => this.refresh());

    this.refresh();
  }

  /** The execution manager, created by the editor before this button. */
  get manager() {
    return this.editor.executionManager || null;
  }

  /** The Output panel, which owns the actual run and stop calls. */
  get panel() {
    return this.editor.runPanel || null;
  }

  /** The active file, or null. */
  get file() {
    return this.editor.tabManager?.activeFile || null;
  }

  restartTarget(mode) {
    const record = this.manager?.foregroundRecord();
    if (!this.manager?.canRestart(record, mode)) return null;
    const tasks = this.editor.runTasks;
    const task = record.task || tasks?.entries().find((item) => tasks.key(item) === record.path);
    const file = this.editor.tabManager?.tabs?.find((tab) => tab.path === record.path);
    return task || file ? { task, file } : null;
  }

  runtimeAnswer(file, target) {
    const probe = this.editor.runAction;
    return typeof probe?.getRuntimeAnswer === "function"
      ? probe.getRuntimeAnswer(file, target)
      : probe?.runtimeAnswers?.get(probe.runtimeKey);
  }

  /**
   * Whether a Run menu or shortcut action can act on its current file.
   * Execution state remains per path, and runtime availability comes from the
   * existing cached RunAction probe rather than an extra request from menus.
   */
  isActionAvailable(action, file = this.file) {
    const tasks = this.editor.runTasks;
    if (action === "select_configuration" || action === "manage_configurations") return Boolean(tasks?.root);
    if (action === "run-current-file") return this.isFileActionAvailable("run", file);
    if (action === "run-project") return tasks?.canRunProject?.() === true;
    if (action === "stop" || action === "stop_run") return this.manager?.canStop() === true;
    if (["restart", "restart_in_terminal", "restart-in-terminal"].includes(action))
      return this.restartTarget(action === "restart" ? null : ExecutionManager.MODES.TERMINAL) !== null;
    if (action === "run_file" && this.manager?.isPathLive(this.manager.foregroundRecord()?.path)) return true;
    if (tasks?.selected) {
      const live = this.manager.isActiveLive();
      switch (action) {
        case "build": return !live && Boolean(tasks.selected.build || tasks.selected.before || tasks.selected.kind === "build");
        case "build-and-run": return !live && Boolean(tasks.selected.before && !tasks.selected.build);
        case "run_file": return true;
        case "run-in-terminal": case "run_in_terminal":
          return !live && !tasks.selected.build && tasks.selected.kind !== "build";
        case "run": case "run-with-arguments": case "run_with_arguments": return !live;
        default: return false;
      }
    }
    return this.isFileActionAvailable(action, file);
  }

  isFileActionAvailable(action, file) {
    if (!file?.path) return false;
    const manager = this.manager;
    if (!manager) return false;
    const record = manager?.records?.get(file.path) || null;
    const live = Boolean(record && manager?.isPathLive?.(file.path));
    const target = RunPanel.describeRunTarget(file, { ignoreUnsaved: true });
    const answer = this.runtimeAnswer(file, target);
    const canStart = target.runnable && answer?.available === true && !live;
    const canReserveRunShortcut = target.runnable && answer?.available !== false;

    switch (action) {
      case "run":
      case "run-in-terminal":
        return canStart;
      case "run-with-arguments":
      case "run_with_arguments":
        return canStart;
      case "run_file":
        // This is the legacy Run/Stop shortcut. Keep it reserved during
        // transitions so a collision cannot fall through to Reload Window.
        return live || canReserveRunShortcut;
      case "run_in_terminal":
        return canStart;
      case "build":
      case "build-and-run":
        return canStart && Boolean(target.builds);
      default:
        return false;
    }
  }

  /**
   * What the button should show and do right now.
   *
   * `mode` is one of: run, starting, stop, stopping, hidden. Only a file that
   * can run, whose runtime is installed, gets a button at all.
   */
  resolveMode() {
    const file = this.file;
    const selected = this.editor.runTasks?.selected;
    const manager = this.manager;
    const record = manager?.foregroundRecord();
    if (record?.state === ExecutionManager.STATES.STOPPING) return { mode: "stopping", record };
    if (manager?.canStop(record)) return { mode: "stop", record };
    if (manager?.isPathLive(record?.path)) return { mode: "starting", record };

    if (!file && !selected) return { mode: "hidden", reason: "Open a file to run it." };
    if (selected) return { mode: "run" };
    const target = RunPanel.describeRunTarget(file, { ignoreUnsaved: true });
    if (!target.runnable) return { mode: "hidden", reason: target.reason };

    const answer = this.runtimeAnswer(file, target);
    if (answer?.available === false)
      return {
        mode: "hidden",
        reason: answer.reason || (target.builds
          ? `${target.label} needs a build step. Check the compiler and workspace.`
          : `The ${target.label} runtime is not installed.`),
      };
    if (answer?.available !== true)
      return { mode: "checking", target };

    return { mode: "run", target };
  }

  refresh() {
    // The runtime probe still lives on RunAction, which the editor keeps for
    // exactly this: it is the one place that knows what is installed.
    this.editor.runAction?.render?.();

    const { mode, reason } = this.resolveMode();
    const selected = this.editor.runTasks?.selected;
    const canPick = Boolean(this.editor.runTasks?.entries().length);
    const hidden = mode === "hidden" && !canPick;

    this.element.hidden = hidden;
    this.element.dataset.mode = mode;

    // Starting and Stopping are transient: the click is already in flight, so a
    // second one would either be refused or start a second process.
    const busy = mode === "checking" || mode === "starting" || mode === "stopping" || mode === "hidden";
    this.mainButton.disabled = busy;
    this.mainButton.setAttribute("aria-disabled", String(busy));

    if (hidden) {
      this.mainButton.title = reason || "This file cannot be run";
      this.mainButton.setAttribute("aria-label", this.mainButton.title);
      this.closeMenu();
      return;
    }

    if (mode === "checking" || mode === "starting") {
      this.icon.className = "fi fi-rr-play execution-button-icon execution-button-busy";
      this.mainButton.title = mode === "checking" ? "Checking runtime…" : "Starting…";
      this.mainButton.setAttribute(
        "aria-label",
        mode === "checking" ? "Checking whether this file can run" : "Starting the program",
      );
      return;
    }

    if (mode === "stop" || mode === "stopping") {
      this.icon.className = "fi fi-rr-stop execution-button-icon";
      this.mainButton.title = mode === "stopping" ? "Stopping…" : "Stop";
      this.mainButton.setAttribute(
        "aria-label",
        mode === "stopping" ? "Waiting for the program to exit" : "Stop the running program",
      );
      return;
    }

    this.icon.className = "fi fi-rr-play execution-button-icon";
    this.mainButton.title = selected ? `Run ${selected.name}` : "Run";
    this.mainButton.setAttribute("aria-label", `Run ${selected?.name || this.file?.name || "the active file"}`);
  }

  /** The main icon applies to the foreground execution until it ends. */
  async onMainClick() {
    const { mode, record } = this.resolveMode();
    if (mode === "run") return this.runAction("run");
    if (mode === "stop") return this.manager.stop(record.path);
    return false;
  }

  toggleMenu() {
    if (this.menu.isOpen) return this.closeMenu();
    return this.openMenu();
  }

  openMenu() {
    const { mode } = this.resolveMode();
    if (mode === "hidden" && !this.editor.runTasks?.entries().length) return false;

    this.menu.setItems(this.buildMenuItems());
    this.menu.anchor = this.toggleButton;
    this.menu.open(this.toggleButton);
    this.menuOpen = true;
    this.toggleButton.setAttribute("aria-expanded", "true");
    return true;
  }

  closeMenu() {
    const wasOpen = this.menu.isOpen;
    this.menu.close();
    this.menuOpen = false;
    this.toggleButton.setAttribute("aria-expanded", "false");
    return wasOpen;
  }

  onMenuClosed() {
    this.menuOpen = false;
    this.toggleButton.setAttribute("aria-expanded", "false");
  }

  buildMenuItems() {
    return [
      { id: "run-current-file", label: "Run Current File", icon: "fi-rr-document",
        disabled: !this.isActionAvailable("run-current-file") },
      { id: "run-project", label: "Run Project", icon: "fi-rr-folder-open",
        disabled: !this.isActionAvailable("run-project") },
      { id: "run-in-terminal", label: "Run in Terminal", icon: "fi-rr-terminal",
        disabled: !this.isActionAvailable("run-in-terminal") },
      { id: "select_configuration", label: "Select Configuration…", icon: "fi-rr-list",
        separatorBefore: true, disabled: !this.isActionAvailable("select_configuration") },
      { id: "manage_configurations", label: "Manage Configurations…", icon: "fi-rr-settings",
        disabled: !this.isActionAvailable("manage_configurations") },
    ];
  }

  /** Dispatch a menu choice. */
  async runAction(id) {
    const tasks = this.editor.runTasks;
    if (id === "select_configuration") return tasks?.selectConfiguration();
    if (id === "manage_configurations") return tasks?.manageConfigurations();
    if (id === "run-current-file")
      return this.startRun({ mode: ExecutionManager.MODES.PANEL, focusOutput: true });
    if (id === "run-project") return tasks?.runProject() || false;
    if (id === "stop") return this.manager?.stop(this.manager.foregroundRecord()?.path);
    if (id === "restart" || id === "restart-in-terminal") {
      const mode = id === "restart-in-terminal" ? ExecutionManager.MODES.TERMINAL : null;
      const target = this.restartTarget(mode);
      if (!target) return false;
      return target.task ? tasks.restart(target.task, mode) : this.restart({ mode, file: target.file });
    }
    if (tasks?.selected) {
      const task = tasks.selected;
      switch (id) {
        case "run": return tasks.launch(task);
        case "build": case "build-and-run":
          return this.isActionAvailable(id) && tasks.launch(task, { action: id, mode: "panel" });
        case "run-in-terminal":
          return this.isActionAvailable(id) && tasks.launch(task, { mode: "terminal" });
        case "run-with-arguments": {
          const text = await this.editor.runArgumentsDialog.open({ file: { path: tasks.key(task) } });
          if (typeof text !== "string") return false;
          const parsed = await this.editor.api.parseRunArguments(text);
          if (!parsed?.ok) return tasks.report(parsed?.message || "Invalid program arguments.");
          if (tasks.selected?.id !== task.id) return false;
          return tasks.launch(task, { args: parsed.args });
        }
        default: return false;
      }
    }
    const file = this.file;
    if (!file?.path) return false;

    switch (id) {
      case "run":
        return this.startRun({ file, mode: ExecutionManager.MODES.PANEL });
      case "build":
      case "build-and-run":
        if (!this.isActionAvailable(id, file)) return false;
        return this.startRun({ file, mode: ExecutionManager.MODES.PANEL, action: id });
      case "run-in-terminal":
        return this.startRun({ file, mode: ExecutionManager.MODES.TERMINAL });
      case "run-with-arguments": {
        if (!this.isActionAvailable(id, file)) return false;
        const text = await this.editor.runArgumentsDialog?.open?.({ file });
        if (typeof text !== "string") return false;
        const parsed = await this.editor.api?.parseRunArguments?.(text);
        if (!parsed?.ok || !Array.isArray(parsed.args)) {
          this.editor.notificationManager?.error?.(
            "Invalid program arguments",
            parsed?.message || "The arguments could not be parsed.",
          );
          return false;
        }
        return this.startRun({
          file,
          mode: ExecutionManager.MODES.PANEL,
          args: parsed.args,
        });
      }
      default:
        return false;
    }
  }

  /** Start one captured file in the panel or terminal. */
  async startRun({ mode, args = [], file = this.file, action = "run", focusOutput = false }) {
    const target = file?.path;
    if (!target) return false;
    const manager = this.manager;
    if (!manager) return false;
    if (mode === ExecutionManager.MODES.TERMINAL && action === "build") return false;
    const availability = mode === ExecutionManager.MODES.TERMINAL ? "run-in-terminal" : action;
    if (!this.isFileActionAvailable(availability, file)) return false;

    // Claim the file before the first await, so a second click cannot start a
    // second process while this one is still being prepared.
    manager.claim(target, { mode, args });
    const record = manager.records.get(target);
    const launchToken = record?.launchToken;
    const ownsLaunch = () => manager.records.get(target)?.launchToken === launchToken;
    if (record) {
      record.fileAction = action;
      record.buildOnly = action === "build";
    }

    if (mode === ExecutionManager.MODES.TERMINAL) {
      let result;
      try {
        result = await this.editor.runTerminalLauncher?.launch?.({ file, args, ...(action === "run" ? {} : { action }) });
      } catch (error) {
        // The launcher can throw before it returns a result: the terminal
        // bundle may fail to load, or opening the panel may reject. Without
        // this the record stays in resolving for good, which leaves the
        // button spinning and the file impossible to run again.
        result = {
          success: false,
          code: "LAUNCH_FAILED",
          reason: error?.message || "The program could not be launched.",
        };
      }
      if (!ownsLaunch()) return false;
      if (!result?.success) {
        manager.fail(target, {
          code: result?.code || "LAUNCH_FAILED",
          message: result?.reason || "The program could not be launched.",
          title: "Cannot run this file",
        });
        this.refresh();
        return false;
      }
      // The direct PTY session id is the handle Stop and the exit listener
      // work from. A success with no id would show Stop with nothing to stop
      // it by, so it is treated as a failed launch instead.
      if (typeof result.sessionId !== "string" || !result.sessionId) {
        manager.fail(target, {
          code: "NO_SESSION",
          message: "A terminal session could not be started.",
          title: "Cannot run this file",
        });
        this.refresh();
        return false;
      }
      manager.terminalStarted(target, result.sessionId);
      this.refresh();
      return result;
    }

    // The Output panel owns the run: it asks about unsaved changes, saves, and
    // calls the main process. The button does not duplicate any of that.
    await this.editor.bottomPanelManager?.openPanel?.("run", { focus: false });
    if (!ownsLaunch()) return false;
    this.refresh();
    const result = await this.panel?.run?.({
      args, path: target, ...(action === "run" ? {} : { action }), ...(focusOutput ? { focusOutput } : {}),
    });
    if (!ownsLaunch()) return false;
    if (result?.success === false) {
      manager.fail(target, {
        code: result.code || "RUN_FAILED",
        message: result.reason || "The file could not be started.",
        title: "Cannot run this file",
      });
    }
    // The manager tracks this file by run id. Without adopting it here the
    // record keeps the null id claim() left behind, every event from the main
    // process is dropped as unknown, and the button stays on Starting forever.
    if (result?.success && result.runId)
      manager.adoptRunId(target, result.runId);
    this.refresh();
    return result;
  }


  /**
   * Restart: stop, wait for the process to really exit, then start again.
   *
   * Waiting matters. Starting before the old process is gone would either be
   * refused as ALREADY_RUNNING or, worse, leave two processes on one file. The
   * wait is bounded so a process that refuses to die does not hang the button.
   */
  async restart({ mode = null, file = this.file, timeoutMs = 5000 }) {
    const manager = this.manager;
    const record = manager?.records.get(file?.path);
    if (!record) return false;
    const previousMode = mode || record.mode || ExecutionManager.MODES.PANEL;
    const previousArgs = [...(record.args || [])];

    const action = record.fileAction || (record.buildOnly ? "build" : "run");
    return manager.restart(record, previousMode, () => this.startRun({
      file, mode: previousMode, args: previousArgs, action,
      focusOutput: this.panel?.outputTargetPath === record.path,
    }), timeoutMs);
  }

  /**
   * Attach to the tab strip's action zone, once the DOM exists.
   *
   * The zone is a sibling of the scrollable tab list, not a child: the tabs
   * scroll under nothing, and the control never sits on top of a tab.
   */
  mount() {
    const host =
      document.querySelector?.(".file-manager .tab-strip-actions") ||
      document.querySelector?.(".editor-actions");
    if (!host) return false;
    host.replaceChildren(this.element);
    this.refresh();
    return true;
  }

  destroy() {
    document.removeEventListener?.("pointerdown", this.onDocumentPointerDown, true);
    if (typeof this.unsubscribeTab === "function") this.unsubscribeTab();
    if (typeof this.unsubscribeState === "function") this.unsubscribeState();
    this.menu.destroy();
  }
}

if (typeof window !== "undefined") window.ExecutionButton = ExecutionButton;
