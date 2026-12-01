/**
 * Execution split button: the Run control in the top-right of the editor.
 *
 * One rounded control in two halves: the main half runs or stops the active
 * file, the chevron opens the action menu. They are separate buttons, so the
 * chevron never triggers a run and the main half never opens a menu.
 *
 * The button owns no execution logic. It asks ExecutionManager what the active
 * file is doing and RunPanel to do it, so the same engine serves the keyboard
 * shortcut, the menu and the button itself.
 */

class ExecutionSplitButton {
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
    this.element.className = "execution-split";
    this.element.hidden = true;

    this.mainButton = document.createElement("button");
    this.mainButton.type = "button";
    this.mainButton.className = "execution-split-main";

    this.icon = document.createElement("i");
    this.icon.className = "fi fi-rr-play execution-split-icon";
    this.icon.setAttribute("aria-hidden", "true");

    this.label = document.createElement("span");
    this.label.className = "execution-split-label";
    this.label.textContent = "Run";

    this.mainButton.append(this.icon, this.label);

    this.toggleButton = document.createElement("button");
    this.toggleButton.type = "button";
    this.toggleButton.className = "execution-split-toggle";
    this.toggleButton.setAttribute("aria-label", "Execution actions");
    this.toggleButton.setAttribute("aria-haspopup", "menu");
    this.toggleButton.setAttribute("aria-expanded", "false");
    this.toggleButton.title = "More execution actions";

    const chevron = document.createElement("i");
    chevron.className = "fi fi-rr-angle-small-down execution-split-chevron";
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

  /**
   * What the button should say and do right now.
   *
   * `mode` is one of: run, stop, stopping, hidden. Only a file that can run,
   * whose runtime is installed, gets a button at all.
   */
  resolveMode() {
    const file = this.file;
    if (!file) return { mode: "hidden", reason: "Open a file to run it." };

    const manager = this.manager;
    const record = manager?.activeRecord?.();
    if (record?.state === ExecutionManager.STATES.STOPPING) return { mode: "stopping", record };
    if (record && manager.isActiveLive()) return { mode: "stop", record };

    const target = RunPanel.describeRunTarget(file, { ignoreUnsaved: true });
    if (!target.runnable) return { mode: "hidden", reason: target.reason };

    const answer = this.editor.runAction?.runtimeAnswers?.get(this.editor.runAction?.runtimeKey);
    if (answer?.available === false)
      return {
        mode: "hidden",
        reason: answer.reason || `The ${target.label} runtime is not installed.`,
      };

    return { mode: "run", target };
  }

  refresh() {
    // The runtime probe still lives on RunAction, which the editor keeps for
    // exactly this: it is the one place that knows what is installed.
    this.editor.runAction?.render?.();

    const { mode, reason } = this.resolveMode();
    const hidden = mode === "hidden";

    this.element.hidden = hidden;
    this.element.dataset.mode = mode;
    this.mainButton.disabled = mode === "stopping";
    this.mainButton.setAttribute("aria-disabled", String(this.mainButton.disabled));

    if (hidden) {
      this.mainButton.title = reason || "This file cannot be run";
      this.mainButton.setAttribute("aria-label", this.mainButton.title);
      this.closeMenu();
      return;
    }

    if (mode === "stop" || mode === "stopping") {
      this.icon.className = "fi fi-rr-stop execution-split-icon";
      this.label.textContent = mode === "stopping" ? "Stopping" : "Stop";
      this.mainButton.title =
        mode === "stopping" ? "Waiting for the program to exit" : "Stop the running program";
      this.mainButton.setAttribute("aria-label", this.mainButton.title);
      return;
    }

    this.icon.className = "fi fi-rr-play execution-split-icon";
    this.label.textContent = "Run";
    this.mainButton.title = `Run ${this.file?.name || "the active file"}`;
    this.mainButton.setAttribute("aria-label", this.mainButton.title);
  }

  /** The main half: run when idle, stop when live. */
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
    if (mode === "hidden") return false;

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
   * A live run offers stopping and restarting; an idle file offers starting.
   * Build and Build & Run are always present and always disabled: they are
   * shown so the shape of the menu is stable, not because they do anything.
   */
  buildMenuItems(mode) {
    const live = mode === "stop" || mode === "stopping";
    const items = [];

    if (live) {
      items.push(
        { id: "stop", label: "Stop", icon: "fi-rr-stop" },
        {
          id: "restart",
          label: "Restart",
          icon: "fi-rr-refresh",
          disabled: mode === "stopping",
          hint: mode === "stopping" ? "Wait for the program to exit first." : "Stop, then run again.",
        },
        {
          id: "restart-in-terminal",
          label: "Restart in Terminal",
          icon: "fi-rr-terminal",
          disabled: mode === "stopping",
          hint:
            mode === "stopping"
              ? "Wait for the program to exit first."
              : "Stop, then run again in the integrated terminal.",
        },
      );
    } else {
      items.push(
        { id: "run", label: "Run", icon: "fi-rr-play" },
        { id: "run-in-terminal", label: "Run in Terminal", icon: "fi-rr-terminal" },
      );
    }

    items.push({
      id: "build",
      label: ExecutionSplitButton.DISABLED_ACTIONS.build.label,
      icon: ExecutionSplitButton.DISABLED_ACTIONS.build.icon,
      badge: ExecutionSplitButton.DISABLED_ACTIONS.build.badge,
      hint: ExecutionSplitButton.DISABLED_ACTIONS.build.hint,
      disabled: true,
      separatorBefore: true,
    });
    items.push({
      id: "build-and-run",
      label: ExecutionSplitButton.DISABLED_ACTIONS.buildAndRun.label,
      icon: ExecutionSplitButton.DISABLED_ACTIONS.buildAndRun.icon,
      badge: ExecutionSplitButton.DISABLED_ACTIONS.buildAndRun.badge,
      hint: ExecutionSplitButton.DISABLED_ACTIONS.buildAndRun.hint,
      disabled: true,
    });

    if (!live) {
      items.push({
        id: "run-with-arguments",
        label: "Run with Arguments…",
        icon: "fi-rr-edit",
        separatorBefore: true,
      });
    }

    return items;
  }

  /** Dispatch a menu choice. */
  async runAction(id) {
    const file = this.file;
    if (!file?.path) return false;

    switch (id) {
      case "run":
        return this.startRun({ mode: ExecutionManager.MODES.PANEL });
      case "run-in-terminal":
        return this.startRun({ mode: ExecutionManager.MODES.TERMINAL });
      case "stop":
        return this.stopRun();
      case "restart":
        return this.restart({ mode: null });
      case "restart-in-terminal":
        return this.restart({ mode: ExecutionManager.MODES.TERMINAL });
      case "run-with-arguments":
        return this.editor.runArgumentsDialog?.open?.() || false;
      default:
        return false;
    }
  }

  /** Start the active file, in the panel or in the terminal. */
  async startRun({ mode, args = [] }) {
    const file = this.file;
    if (!file?.path) return false;
    const manager = this.manager;
    if (!manager) return false;
    if (manager.isActiveLive()) return false;

    if (mode === ExecutionManager.MODES.TERMINAL)
      return this.editor.runTerminalLauncher?.launch?.({ file, args }) || false;

    // The Output panel owns the run: it asks about unsaved changes, saves, and
    // calls the main process. The button does not duplicate any of that.
    await this.editor.bottomPanelManager?.openPanel?.("run", { focus: false });
    this.refresh();
    const result = await this.panel?.run?.({ args });
    this.refresh();
    return result;
  }

  async stopRun() {
    const result = await this.panel?.stop?.();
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
  async restart({ mode = null }) {
    const manager = this.manager;
    const record = manager?.activeRecord?.();
    if (!record) return false;

    const previousMode = mode || record.mode || ExecutionManager.MODES.PANEL;
    const previousArgs = [...(record.args || [])];

    if (manager.isActiveLive()) {
      await this.stopRun();
      const exited = await this.waitForExit(record.path, 5000);
      if (!exited) return false;
    }

    return this.startRun({ mode: previousMode, args: previousArgs });
  }

  /** Wait until a file's run is no longer live. Resolves false on timeout. */
  waitForExit(path, timeoutMs) {
    const manager = this.manager;
    if (!manager) return Promise.resolve(false);
    const record = manager.records.get(path);
    if (!record || !manager.isActiveLive()) return Promise.resolve(true);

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
        if (!current || ![ExecutionManager.STATES.STARTING, ExecutionManager.STATES.RUNNING, ExecutionManager.STATES.STOPPING, ExecutionManager.STATES.RESOLVING].includes(current.state))
          finish(true);
      });
      const timer = setTimeout(() => finish(false), timeoutMs);
    });
  }

  /** Attach to the editor's action zone, once the DOM exists. */
  mount() {
    const host = document.querySelector?.(".editor-actions");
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

if (typeof window !== "undefined") window.ExecutionSplitButton = ExecutionSplitButton;
