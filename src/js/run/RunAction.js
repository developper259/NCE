/**
 * Run action: the Run/Stop control in the editor's tab strip.
 *
 * One control that reflects the run it belongs to. It is not a toolbar: it
 * sits at the end of the tab strip, next to the file it acts on, because Run
 * is an action on the active file rather than a mode of the editor.
 *
 * The button is the only place that decides what a click means, and it decides
 * from the controller's state, not from its own memory of what it last sent.
 * That is what keeps a double click from starting two processes.
 */

class RunAction {
  constructor(editor) {
    this.editor = editor;
    this.panel = null;

    /**
     * What the runtime probe has said, per file.
     *
     * Keyed by workspace, path, language and strategy, because those are what
     * the probe resolves against. Keeping every answer, not just the last one,
     * is what stops the control from blinking: switching back to a tab that was
     * already answered repaints from the cache instead of hiding Run again
     * while a fresh probe runs.
     *
     * `available` is deliberately three-valued: `null` means the probe has not
     * answered yet, which is not the same as "missing". Only a real `false`
     * hides the control, so a slow or failed probe never removes a button that
     * would have worked.
     */
    this.runtimeAnswers = new Map();
    this.pendingRuntimeRequests = new Map();
    this.runtimeRequestId = 0;
    /** The key the control is currently showing an answer for. */
    this.runtimeKey = null;
    this.unsubscribeRuntimeInventory =
      this.editor.api?.versionManager?.onEvent?.((event) => {
        if (event?.type === "inventory-changed")
          this.invalidateRuntimeAnswers();
      }) || null;

    this.element = document.createElement("div");
    this.element.className = "run-action";

    this.button = document.createElement("button");
    this.button.type = "button";
    this.button.className = "run-action-button";
    this.button.setAttribute("aria-label", "Run the active file");

    this.icon = document.createElement("span");
    this.icon.className = "run-action-icon";
    this.icon.setAttribute("aria-hidden", "true");

    this.label = document.createElement("span");
    this.label.className = "run-action-label";
    this.label.textContent = "Run";

    this.button.append(this.icon, this.label);
    this.element.append(this.button);

    this.button.addEventListener("click", () => void this.onClick());
    this.subscribeActiveTab();
    this.render();
  }

  /**
   * Follow the active tab, wherever it changes.
   *
   * A tab can become active without an open or close event: clicking a tab,
   * cycling with the keyboard, or restoring a workspace all go through
   * TabManager.setFocusTab. Subscribing here rather than only in mount() means
   * the control still tracks the active file if the tab strip is not in the DOM
   * yet when the editor is built.
   */
  subscribeActiveTab() {
    if (typeof this.unsubscribeActiveTab === "function") return false;
    const subscribe = this.editor.tabManager?.onActiveTabChange;
    if (typeof subscribe !== "function") return false;
    this.unsubscribeActiveTab = subscribe.call(this.editor.tabManager, () => this.refresh());
    return true;
  }

  /**
   * Attach the runtime probe to the DOM, once it exists.
   *
   * The Run control itself is the split button in the editor's action zone, so
   * this class no longer inserts a button into the tab strip. It keeps its
   * element for the tests and for the runtime cache, and the split button reads
   * the answers from it.
   */
  mount() {
    this.subscribeActiveTab();
    return true;
  }

  /** The panel this action drives, created lazily by the bottom panel. */
  getPanel() {
    if (this.panel) return this.panel;
    const panel = this.editor.runPanel;
    if (panel) this.panel = panel;
    return this.panel;
  }

  /**
   * Ask the main process whether this file's runtime is installed.
   *
   * Only the main process can look at the machine, so the renderer cannot
   * answer this itself. The answer is cached per file, because the control is
   * repainted on every tab change and every run event and must not spawn a
   * probe each time.
   */
  syncRuntime(file, target) {
    const workspace = this.workspaceRoot();
    // The workspace root is part of the key because the probe resolves the
    // runtime against it. A file restored before its folder is open has to be
    // asked about again once the folder arrives, not answered from a cache
    // entry that was recorded when there was no workspace at all.
    const key = this.getRuntimeKey(file, target, workspace);
    this.runtimeKey = key;
    if (this.runtimeAnswers.has(key) || this.pendingRuntimeRequests.has(key)) return;

    const api = this.editor.api;
    if (typeof api?.resolveRun !== "function") {
      // A build without the probe cannot be asked, and the main process still
      // refuses a start with a real reason. Do not hide a control that works.
      this.runtimeAnswers.set(key, { available: true, reason: null });
      return;
    }

    if (!workspace) {
      // Not cached: the folder arriving is a different question, and this
      // answer would be wrong the moment it does.
      this.runtimeAnswers.set(key, {
        available: false,
        reason: "Open a folder before running a file.",
      });
      return;
    }

    const request = {
      strategy: target.strategy,
      projectRoot: workspace,
      workspaceRoot: workspace,
      target: file.path,
      language: target.language,
      name: file.name,
    };
    const requestId = ++this.runtimeRequestId;
    this.pendingRuntimeRequests.set(key, requestId);

    Promise.resolve(api.resolveRun(request))
      .then((result) => {
        if (this.pendingRuntimeRequests.get(key) !== requestId) return;
        this.pendingRuntimeRequests.delete(key);
        this.runtimeAnswers.set(key, {
          ...result,
          available: result?.available === true,
          reason: result?.reason || null,
          state: result?.available === true ? "available" :
            result?.code === "UNSUPPORTED_RUNTIME" ? "unsupported" :
              result?.code === "RUNTIME_NOT_EXECUTABLE" ||
                (result?.code === "RUNTIME_UNAVAILABLE" && /configured path/i.test(result?.reason || ""))
                ? "invalid-configuration" :
                result?.code === "RUNTIME_UNAVAILABLE" ? "not-installed" : "unknown",
        });
        if (this.runtimeKey === key) {
          this.render();
          this.editor.bottomBar?.refreshLanguageEnvironment?.();
          this.editor.executionButton?.refresh?.();
          this.editor.refreshMenuContext?.();
        }
      })
      .catch(() => {
        if (this.pendingRuntimeRequests.get(key) !== requestId) return;
        this.pendingRuntimeRequests.delete(key);
        // A probe that could not answer is not proof the runtime is missing.
        // Keep Run's established permissive fallback, while retaining the
        // uncertainty for status consumers. A failed probe is not evidence.
        this.runtimeAnswers.set(key, { available: true, state: "unknown", reason: "Unable to verify the runtime." });
        if (this.runtimeKey === key) {
          this.render();
          this.editor.bottomBar?.refreshLanguageEnvironment?.();
          this.editor.executionButton?.refresh?.();
          this.editor.refreshMenuContext?.();
        }
      });
  }

  workspaceRoot() {
    const root = this.editor.fileExplorer?.rootPath;
    return typeof root === "string" ? root.trim() : "";
  }

  /** The cache key shared by runtime probing and command availability. */
  getRuntimeKey(file, target, workspace = this.workspaceRoot()) {
    if (!file?.path || !target?.language || !target?.strategy) return null;
    return [workspace, file.path, target.language, target.strategy].join("\u0000");
  }

  getRuntimeAnswer(file, target) {
    const key = this.getRuntimeKey(file, target);
    return key ? this.runtimeAnswers.get(key) || null : null;
  }

  getRuntimeStatus(file = this.editor.tabManager?.activeFile) {
    const target = RunPanel.describeRunTarget(file, { ignoreUnsaved: true });
    if (!target.runnable) return { state: "not-applicable", reason: target.reason || null };
    const workspace = this.workspaceRoot();
    if (!workspace) return { state: "unknown", canRetry: false, language: target.language,
      label: target.label, reason: "Open a workspace to resolve this runtime." };
    const key = this.getRuntimeKey(file, target, workspace);
    const answer = key && this.runtimeAnswers.get(key);
    if (!answer) return { state: "checking", language: target.language, label: target.label };
    return { ...answer, canRetry: answer.state === "unknown", language: target.language, label: target.label };
  }

  /**
   * Runtime inventory and configured interpreter changes invalidate cached
   * answers. The next render performs one fresh probe for the active file.
   */
  invalidateRuntimeAnswers() {
    this.runtimeAnswers.clear();
    this.pendingRuntimeRequests.clear();
    this.runtimeRequestId += 1;
    this.runtimeKey = null;
    this.render();
    this.editor.bottomBar?.refreshLanguageEnvironment?.();
    this.editor.executionButton?.refresh?.();
    this.editor.refreshMenuContext?.();
    return true;
  }

  /**
   * What the button should say and do right now.
   *
   * `mode` is one of: run, stop, stopping, disabled, checking, hidden.
   * Only `run`, `stop` and `stopping` are actually shown. Everything else means
   * NCE does not offer Run for this file: no file is open, the file cannot be
   * run, or its runtime is not installed on this machine. A live process is
   * always shown, because stopping it must stay reachable.
   */
  resolveMode() {
    const panel = this.getPanel();
    const controller = panel?.controller;
    if (controller) {
      if (controller.isStopping) return { mode: "stopping" };
      if (controller.canStop) return { mode: "stop" };
    }
    const file = this.editor.tabManager?.activeFile;
    const target = RunPanel.describeRunTarget(file, { ignoreUnsaved: true });
    if (!target.runnable) return { mode: "hidden", reason: target.reason };

    const answer = this.runtimeAnswers.get(this.runtimeKey);
    if (answer?.available === false)
      return {
        mode: "hidden",
        reason: answer.reason || `The ${target.label} runtime is not installed.`,
      };
    if (answer?.available !== true) return { mode: "checking" };
    return { mode: "run", target };
  }

  render() {
    const file = this.editor.tabManager?.activeFile;
    // Unsaved changes are a step Run performs (it asks, then saves or runs what
    // is on disk), not a reason to refuse the click.
    const described = RunPanel.describeRunTarget(file, { ignoreUnsaved: true });
    if (described.runnable) this.syncRuntime(file, described);

    const { mode, reason } = this.resolveMode();
    // Run is offered only for a file that is open and whose runtime is present.
    const notOffered = mode !== "run" && mode !== "stop" && mode !== "stopping";

    this.element.dataset.mode = mode;
    this.element.hidden = notOffered;
    this.button.disabled = notOffered || mode === "stopping";
    this.button.setAttribute("aria-disabled", String(this.button.disabled));

    if (notOffered) {
      this.icon.dataset.icon = "run";
      this.label.textContent = "Run";
      this.button.title = reason || "This file cannot be run";
      this.button.setAttribute("aria-label", this.button.title);
      return;
    }

    if (mode === "stop" || mode === "stopping") {
      this.icon.dataset.icon = "stop";
      this.label.textContent = mode === "stopping" ? "Stopping" : "Stop";
      this.button.title =
        mode === "stopping" ? "Waiting for the program to exit" : "Stop the running program";
      this.button.setAttribute("aria-label", this.button.title);
      return;
    }

    this.icon.dataset.icon = "run";
    this.label.textContent = "Run";
    this.button.title = `Run ${file?.name || "the active file"}`;
    this.button.setAttribute("aria-label", this.button.title);
  }

  async onClick() {
    const { mode } = this.resolveMode();
    if (mode !== "run" && mode !== "stop") return;

    if (mode === "stop") {
      this.render();
      await this.getPanel()?.stop();
      this.render();
      return;
    }

    // Show the panel before starting, so the first output has somewhere to go.
    await this.editor.bottomPanelManager?.openPanel?.("run", { focus: false });
    this.render();
    const result = await this.getPanel()?.run();
    this.render();
    return result;
  }

  /** Called when the active file changes, or a run changes state. */
  refresh() {
    this.render();
  }

  destroy() {
    if (typeof this.unsubscribeActiveTab === "function")
      this.unsubscribeActiveTab();
    if (typeof this.unsubscribeRuntimeInventory === "function")
      this.unsubscribeRuntimeInventory();
    this.unsubscribeActiveTab = null;
    this.unsubscribeRuntimeInventory = null;
    this.runtimeAnswers.clear();
    this.pendingRuntimeRequests.clear();
    this.runtimeKey = null;
  }
}

if (typeof window !== "undefined") window.RunAction = RunAction;
