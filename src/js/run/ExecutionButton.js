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
  /** Menu actions that exist but are not implemented. */
  static DISABLED_ACTIONS = Object.freeze({
    build: {
      label: "Build",
      icon: "fi-rr-hammer",
      badge: "Not implemented",
      hint: "Build is not available yet.",
    },
    buildAndRun: {
      label: "Build & Run",
      icon: "fi-rr-rocket-lunch",
      badge: "Not implemented",
      hint: "Build & Run is not available yet.",
    },
  });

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

    this.configurationLabel = document.createElement("span");
    this.configurationLabel.className = "execution-configuration-label";
    this.configurationLabel.hidden = true;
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

  runLabel() {
    const selected = this.editor.runTasks?.selected;
    return selected ? (selected.provider ? "Run Project" : "Run Configuration") : "Run File";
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
    if (tasks?.selected) {
      const record = this.manager.activeRecord();
      const live = this.manager.isActiveLive();
      switch (action) {
        case "build": return !live && Boolean(tasks.selected.build || tasks.selected.before || tasks.selected.kind === "build");
        case "build-and-run": return !live && Boolean(tasks.selected.before && !tasks.selected.build);
        case "run_file": return true;
        case "run": case "run-in-terminal": case "run_in_terminal":
        case "run-with-arguments": case "run_with_arguments": return !live;
        case "stop": case "stop_run": case "restart": case "restart_in_terminal":
          return [ExecutionManager.STATES.RUNNING, ExecutionManager.STATES.BUILDING].includes(record?.state);
        default: return false;
      }
    }
    if (!file?.path) return false;
    const manager = this.manager;
    if (!manager) return false;
    const record = manager?.records?.get(file.path) || null;
    const state = record?.state || ExecutionManager.STATES.IDLE;
    const live = Boolean(record && manager?.isPathLive?.(file.path));
    const target = RunPanel.describeRunTarget(file, { ignoreUnsaved: true });
    const answer = this.runtimeAnswer(file, target);
    const canStart = target.runnable && answer?.available === true && !live;
    const canReserveRunShortcut = target.runnable && answer?.available !== false;
    const running = [ExecutionManager.STATES.RUNNING, ExecutionManager.STATES.BUILDING].includes(state);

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
      case "stop":
        return running;
      case "stop_run":
        return running && record?.mode !== ExecutionManager.MODES.TERMINAL;
      case "restart":
      case "restart_in_terminal":
      case "restart-in-terminal":
        return running;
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
    if (!file && !selected) return { mode: "hidden", reason: "Open a file to run it." };

    const manager = this.manager;
    const record = manager?.activeRecord?.();
    const state = record?.state;

    // A terminal command is running in the terminal session, so the main
    // Run button must not turn into a Stop control for it. The terminal can
    // still be managed from the options menu.
    if (
      record?.mode === ExecutionManager.MODES.TERMINAL &&
      [ExecutionManager.STATES.RUNNING, ExecutionManager.STATES.STOPPING].includes(state)
    ) {
      return { mode: "terminal", record };
    }

    if (state === ExecutionManager.STATES.STOPPING) return { mode: "stopping", record };
    if (state === ExecutionManager.STATES.RESOLVING || state === ExecutionManager.STATES.STARTING)
      return { mode: "starting", record };
    if (record && manager.isActiveLive()) return { mode: "stop", record };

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
    this.configurationLabel.textContent = selected?.name || "";
    this.configurationLabel.title = selected?.name || "";
    this.configurationLabel.hidden = !selected;
    if (selected && !this.configurationLabel.parentElement) this.mainButton.append(this.configurationLabel);
    if (!selected && this.configurationLabel.parentElement) this.configurationLabel.remove();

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
    this.mainButton.title = mode === "terminal" ? "Running in Terminal" : selected ? `Run ${selected.name}` : "Run";
    this.mainButton.setAttribute(
      "aria-label",
      mode === "terminal"
        ? `Running ${this.file?.name || "the active file"} in Terminal`
        : `Run ${this.file?.name || "the active file"}`,
    );
  }

  /** The main icon: Run for idle or terminal runs, Stop for panel runs. */
  async onMainClick() {
    const { mode } = this.resolveMode();
    if (mode === "run") return this.runAction("run");
    if (mode === "stop") return this.runAction("stop");
    return false;
  }

  toggleMenu() {
    if (this.menu.isOpen) return this.closeMenu();
    return this.openMenu();
  }

  openMenu() {
    const { mode } = this.resolveMode();
    if (mode === "hidden" && !this.editor.runTasks?.entries().length) return false;

    this.menu.setItems(this.buildMenuItems(mode));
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

  /**
   * The menu for the current state.
   *
   * A live panel run offers stopping and restarting. A terminal run leaves
   * the dropdown in its idle state, like the main Run button. Build and Build
   * & Run are always present and always disabled: they are shown so the shape
   * of the menu is stable, not because they do anything.
   */
  buildMenuItems(mode) {
    const live =
      mode === "stop" || mode === "stopping" || mode === "starting" ||
      (mode === "terminal" && Boolean(this.editor.runTasks));
    const busy = mode === "stopping" || mode === "starting";
    const items = [];

    if (live) {
      items.push(
        {
          id: "stop",
          label: "Stop",
          icon: "fi-rr-stop",
          disabled: busy,
          hint: busy ? "Wait for the program to exit first." : "Stop the program.",
        },
        {
          id: "restart",
          label: "Restart",
          icon: "fi-rr-refresh",
          disabled: busy,
          hint: busy ? "Wait for the program to exit first." : "Stop, then run again.",
        },
        {
          id: "restart-in-terminal",
          label: "Restart in Terminal",
          icon: "fi-rr-terminal",
          disabled: busy,
          hint: busy
            ? "Wait for the program to exit first."
            : "Stop, then run again in the integrated terminal.",
        },
      );
    } else {
      items.push(
        {
          id: "run",
          label: this.editor.runTasks ? this.runLabel() : "Run",
          icon: "fi-rr-play",
          disabled: !this.isActionAvailable("run"),
        },
        {
          id: "run-in-terminal",
          label: "Run in Terminal",
          icon: "fi-rr-terminal",
          disabled: !this.isActionAvailable("run-in-terminal"),
        },
      );
    }

    if (!this.editor.runTasks) {
      items.push({
        id: "build",
        label: ExecutionButton.DISABLED_ACTIONS.build.label,
        icon: ExecutionButton.DISABLED_ACTIONS.build.icon,
        badge: ExecutionButton.DISABLED_ACTIONS.build.badge,
        hint: ExecutionButton.DISABLED_ACTIONS.build.hint,
        disabled: true,
        separatorBefore: true,
      });
      items.push({
        id: "build-and-run",
        label: ExecutionButton.DISABLED_ACTIONS.buildAndRun.label,
        icon: ExecutionButton.DISABLED_ACTIONS.buildAndRun.icon,
        badge: ExecutionButton.DISABLED_ACTIONS.buildAndRun.badge,
        hint: ExecutionButton.DISABLED_ACTIONS.buildAndRun.hint,
        disabled: true,
      });
    } else {
      for (const [id, label, icon] of [
        ["build", "Build", "fi-rr-hammer"], ["build-and-run", "Build & Run", "fi-rr-rocket-lunch"],
      ]) {
        if (this.isActionAvailable(id)) items.push({ id, label, icon });
      }
    }

    if (!live) {
      items.push({
        id: "run-with-arguments",
        label: "Run with Arguments…",
        icon: "fi-rr-edit",
        separatorBefore: true,
        disabled: !this.isActionAvailable("run-with-arguments"),
      });
    }

    if (this.editor.runTasks?.root) items.push(
      { id: "select_configuration", label: "Select Configuration…", icon: "fi-rr-list", separatorBefore: true },
      { id: "manage_configurations", label: "Manage Configurations…", icon: "fi-rr-settings" },
    );
    return items;
  }

  /** Dispatch a menu choice. */
  async runAction(id) {
    const tasks = this.editor.runTasks;
    if (id === "select_configuration") return tasks?.selectConfiguration();
    if (id === "manage_configurations") return tasks?.manageConfigurations();
    if (tasks?.selected) {
      const task = tasks.selected;
      switch (id) {
        case "run": return tasks.launch(task);
        case "build": case "build-and-run":
          return this.isActionAvailable(id) && tasks.launch(task, { action: id, mode: "panel" });
        case "run-in-terminal": return tasks.launch(task, { mode: "terminal" });
        case "stop": return tasks.stop(task);
        case "restart": return tasks.restart(task);
        case "restart-in-terminal": return tasks.restart(task, "terminal");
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
      case "stop":
        return this.stopRun(file);
      case "restart":
        return this.restart({ mode: null, file });
      case "restart-in-terminal":
        return this.restart({ mode: ExecutionManager.MODES.TERMINAL, file });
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
  async startRun({ mode, args = [], file = this.file, action = "run" }) {
    if (!file?.path) return false;
    const manager = this.manager;
    if (!manager) return false;
    const availability = mode === ExecutionManager.MODES.TERMINAL ? "run-in-terminal" : action;
    if (!this.isActionAvailable(availability, file)) return false;

    // Claim the file before the first await, so a second click cannot start a
    // second process while this one is still being prepared.
    manager.claim(file.path, { mode, args });
    const record = manager.records.get(file.path);
    if (record) record.fileAction = action;

    if (mode === ExecutionManager.MODES.TERMINAL) {
      let result;
      try {
        result = await this.editor.runTerminalLauncher?.launch?.({ file, args });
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
      if (!result?.success) {
        manager.fail(file.path, {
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
        manager.fail(file.path, {
          code: "NO_SESSION",
          message: "A terminal session could not be started.",
          title: "Cannot run this file",
        });
        this.refresh();
        return false;
      }
      const current = manager.records.get(file.path);
      if (current) current.terminalPreparing = false;
      manager.adoptRunId(file.path, result.sessionId);
      manager.markRunning(file.path);
      this.refresh();
      return result;
    }

    // The Output panel owns the run: it asks about unsaved changes, saves, and
    // calls the main process. The button does not duplicate any of that.
    await this.editor.bottomPanelManager?.openPanel?.("run", { focus: false });
    this.refresh();
    const result = await this.panel?.run?.({ args, path: file.path, ...(action === "run" ? {} : { action }) });
    if (result?.success === false) {
      manager.fail(file.path, {
        code: result.code || "RUN_FAILED",
        message: result.reason || "The file could not be started.",
        title: "Cannot run this file",
      });
    }
    // The manager tracks this file by run id. Without adopting it here the
    // record keeps the null id claim() left behind, every event from the main
    // process is dropped as unknown, and the button stays on Starting forever.
    if (result?.success && result.runId)
      manager.adoptRunId(file.path, result.runId);
    this.refresh();
    return result;
  }

  async stopRun(file = this.file) {
    if (!file?.path) return false;
    const record = this.manager?.records?.get(file.path);
    if (!record || ![ExecutionManager.STATES.RUNNING, ExecutionManager.STATES.BUILDING].includes(record.state)) return false;

    if (record.mode === ExecutionManager.MODES.TERMINAL) {
      this.manager.markStopping(record.path);
      const id = record.runId;
      const terminal = this.editor.terminalPanel;
      if (typeof this.editor.api?.stopRun !== "function") {
        const closed = await terminal?.closeSession?.(id);
        if (closed === false) this.manager.markRunning(record.path);
        return closed !== false;
      }
      const stopped = await this.editor.api.stopRun(id);
      if (this.manager.records.get(file.path)?.runId !== id) return false;
      if (!stopped) this.manager.markRunning(file.path);
      else if (!record.terminalPreparing) {
        this.manager.finishTerminalExit(record, { sessionId: id });
        await terminal?.closeSession?.(id);
      }
      return stopped;
    }

    const result = await this.panel?.stop?.({ path: record.path });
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
    if (!file?.path || !this.isActionAvailable(
      mode === ExecutionManager.MODES.TERMINAL ? "restart_in_terminal" : "restart",
      file,
    )) return false;
    const manager = this.manager;
    const record = manager?.records?.get(file.path);
    if (!record) return false;

    const previousMode = mode || record.mode || ExecutionManager.MODES.PANEL;
    const previousArgs = [...(record.args || [])];

    if (manager.isPathLive(record.path)) {
      if (![ExecutionManager.STATES.RUNNING, ExecutionManager.STATES.BUILDING].includes(record.state)) return false;
      await this.stopRun(file);
      const exited = await this.waitForExit(record.path, timeoutMs);
      if (!exited) return false;
    }

    return this.startRun({ file, mode: previousMode, args: previousArgs, action: record.fileAction || "run" });
  }

  /** Wait until a file's run is no longer live. Resolves false on timeout. */
  waitForExit(path, timeoutMs) {
    const manager = this.manager;
    if (!manager) return Promise.resolve(false);
    const record = manager.records.get(path);
    if (!record || !manager.isPathLive(path)) return Promise.resolve(true);

    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        unsubscribe();
        clearTimeout(timer);
        resolve(value);
      };
      const unsubscribe = manager.onChange(() => {
        const current = manager.records.get(path);
        if (
          !current ||
          ![
            ExecutionManager.STATES.RESOLVING,
            ExecutionManager.STATES.STARTING,
            ExecutionManager.STATES.RUNNING,
            ExecutionManager.STATES.STOPPING,
          ].includes(current.state)
        )
          finish(true);
      });
      const timer = setTimeout(() => finish(false), timeoutMs);
    });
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
