class RunTasksUI {
  constructor(editor) {
    this.editor = editor;
    this.root = null;
    this.data = null;
    this.generation = 0;
    this.request = 0;
    void editor.api.listFileBuildStrategies?.().then((items) => {
      if (Array.isArray(items)) RunPanel.buildStrategies = items;
      this.repaint();
    }).catch(() => {});
    this.unsubscribe = editor.api.onProjectTasksChanged?.((root) => {
      if (this.root && NCEPath.equals(root, this.root)) void this.refresh();
    });
  }

  get selected() {
    return this.entries().find((item) => item.id === this.data?.selected) || null;
  }

  get runnableProjectTasks() {
    return (this.data?.projectTasks || []).filter((task) => task.kind === "run-project");
  }

  get defaultProjectTask() {
    const tasks = this.runnableProjectTasks;
    return tasks.find((task) => task.provider === "npm" && task.script === "start") ||
      tasks.find((task) => task.provider === "npm" && task.script === "dev");
  }

  canRunProject() {
    const task = this.defaultProjectTask;
    return Boolean(this.root && (task
      ? !this.editor.executionManager.isPathLive(this.key(task))
      : this.runnableProjectTasks.some((item) => !this.editor.executionManager.isPathLive(this.key(item)))));
  }

  runProject() {
    if (!this.canRunProject()) return false;
    const task = this.defaultProjectTask;
    if (task) return this.launch(task, { focusOutput: true });

    const generation = this.generation;
    return this.editor.quickPanel.open({
      id: "run-project", title: "Run Project", placeholder: "Search project tasks…", preserveLabelCase: true,
      items: this.runnableProjectTasks.map((task) => ({
        id: task.id, label: task.name,
        disabled: this.editor.executionManager.isPathLive(this.key(task)),
      })),
      onAccept: ({ id }) => {
        if (generation !== this.generation) return;
        const current = this.runnableProjectTasks.find((task) => task.id === id);
        if (current) void this.launch(current, { focusOutput: true });
      },
    });
  }

  entries() {
    return [...(this.data?.projectTasks || []), ...(this.data?.configurations || [])];
  }

  key(task = this.selected) {
    return task ? `task:${task.id}` : null;
  }

  activateWorkspace(root) {
    if (this.root === root) return;
    this.root = root;
    this.data = null;
    this.generation++;
    this.dialog?.close();
    if (root) void this.refresh();
    this.repaint();
  }

  async refresh() {
    const root = this.root;
    if (!root) return false;
    const request = ++this.request;
    try {
      const result = await this.editor.api.listRunConfigurations({ workspaceRoot: root });
      if (request !== this.request || root !== this.root) return false;
      if (!result.ok) {
        this.error = result.error.message;
        return false;
      }
      this.error = null;
      this.data = result.value;
      this.repaint();
      return true;
    } catch {
      return false;
    }
  }

  repaint() {
    this.editor.executionButton?.refresh();
    this.editor.runPanel?.render();
    this.editor.refreshMenuContext?.();
  }

  async update(update) {
    const root = this.root;
    const generation = this.generation;
    if (!root) return false;
    const result = await this.editor.api.updateRunConfigurations({ workspaceRoot: root, update });
    if (this.generation !== generation) return false;
    if (!result.ok) throw new Error(result.error.message);
    this.request++;
    this.data = result.value;
    this.repaint();
    return true;
  }

  async selectConfiguration() {
    const generation = this.generation;
    await this.refresh();
    if (generation !== this.generation || !this.root) return false;
    return this.editor.quickPanel.open({
      id: "run-configurations", title: "Select Configuration",
      placeholder: "Search configurations…", preserveLabelCase: true,
      selectedId: this.data?.selected || "current",
      items: [
        { id: "current", label: "Current File" },
        ...(this.data?.projectTasks || []).map((task) => ({ id: task.id, label: task.name, keywords: ["Project Tasks"] })),
        ...(this.data?.configurations || []).map((task) => ({ id: task.id, label: task.name, description: "Custom Configurations" })),
      ],
      onAccept: (item) => void this.update({ action: "select", id: item.id === "current" ? null : item.id })
        .catch((error) => this.report(error.message)),
    });
  }

  async manageConfigurations() {
    const generation = this.generation;
    await this.refresh();
    if (generation !== this.generation || !this.root) return false;
    return this.editor.quickPanel.open({
      id: "manage-run-configurations", title: "Manage Configurations",
      placeholder: "Search configurations…", preserveLabelCase: true,
      items: [
        { id: "new", label: "New Configuration…" },
        ...(this.data?.configurations || []).map((task) => ({ id: task.id, label: task.name, task })),
      ],
      onAccept: ({ task }) => this.edit(task),
    });
  }

  report(message) {
    this.editor.notificationManager?.error?.("Run", message);
  }

  handleKeyDown(event) {
    if (!this.dialog?.open || !this.dialog.contains(event.target)) return false;
    const shortcuts = this.editor.keyBindingManager;
    if (event.key !== "Escape" && shortcuts?.isNativeInputTarget(event.target)) shortcuts.onKey(event);
    return true;
  }

  edit(task) {
    const workspaceRoot = this.root;
    if (!workspaceRoot) return;
    this.dialog?.close();
    const { dialog } = new RunConfigurationDialog(task, {
      configurations: this.data?.configurations ?? [],
      projectTasks: this.data?.projectTasks ?? [],
      errorMessage: this.error,
      pickExecutable: () => this.editor.api.selectFile(),
      pickDirectory: async () => {
        const result = await this.editor.api.pickRunWorkingDirectory({ workspaceRoot });
        if (!result.ok) throw new Error(result.error.message);
        return result.value;
      },
      update: (change) => this.update(change),
      duplicate: (configuration) => this.edit({
        ...configuration, id: crypto.randomUUID(), name: `${configuration.name} copy`, draft: true,
      }),
    });
    this.dialog = dialog;
    document.body.append(dialog);
    dialog.addEventListener("close", () => {
      dialog.remove();
      if (this.dialog === dialog) this.dialog = null;
    }, { once: true });
    dialog.showModal();
  }

  async launch(task = this.selected, {
    mode = task?.build ? "panel" : task?.mode || "panel", args = [], action = "run", focusOutput = false,
    file = this.editor.tabManager?.activeFile?.path, restartOf,
  } = {}) {
    const root = this.root;
    const key = this.key(task);
    const manager = this.editor.executionManager;
    if (!root || !key || manager.isPathLive(key)) return false;
    const generation = this.generation;
    const candidates = (this.editor.tabManager?.files || this.editor.tabManager?.tabs || [])
      .filter((tab) => tab.path && tab.isSaved === false && NCEPath.isInside(tab.path, root));
    manager.claim(key, { mode, args });
    const owner = manager.records.get(key);
    owner.action = action;
    owner.task = task;
    owner.buildOnly = action === "build" || task.build === true || task.kind === "build";
    owner.contextFile = file;
    const launchToken = owner.launchToken;
    const ownsLaunch = () => this.generation === generation && this.root === root &&
      manager.records.get(key)?.launchToken === launchToken;
    const isCurrent = () => ownsLaunch() && owner.state !== ExecutionManager.STATES.CANCELLED;
    const request = { workspaceRoot: root, id: task.id, file, args, action, ...(restartOf ? { restartOf } : {}) };
    let result;
    try {
      await this.editor.bottomPanelManager.openPanel("run", { focus: false });
      if (generation !== this.generation) return false;
      const output = this.editor.runPanel;
      if (!isCurrent() || (candidates.length && await output.resolveUnsavedChanges(candidates, isCurrent) === "cancel")) {
        result = { success: false, code: "CANCELLED" };
      } else if (mode === "terminal") {
        const requestId = output.prepareTerminalTask(key, { name: task.name, task: true, language: task.language });
        try {
          result = await this.editor.runTerminalLauncher.launchProgram(
            { ...request, requestId }, task.name,
            this.editor.api.startConfiguredTaskTerminal, isCurrent,
          );
        } finally { output.forgetTerminalTask(requestId); }
        if (result?.success && ownsLaunch()) {
          manager.terminalStarted(key, result.sessionId);
        }
      } else {
        result = await output.startTask({
          task, key, focusOutput, request: { ...request, mode },
        });
      }
    } catch (error) {
      result = { success: false, reason: error?.message };
    }
    if (!ownsLaunch()) return false;
    if (!result?.success) {
      manager.fail(key, { code: result?.code, message: result?.reason, title: "Cannot start the task" });
      if (mode === "terminal" && result?.code !== "CANCELLED" && owner.state !== ExecutionManager.STATES.CANCELLED)
        this.report(result?.reason || "The terminal task could not be started.");
    }
    return result;
  }

  async restart(task = this.selected, overrideMode) {
    if (!task) return false;
    const key = this.key(task);
    const manager = this.editor.executionManager;
    const record = manager.records.get(key);
    if (!record) return false;
    const mode = overrideMode || record.mode;
    return manager.restart(record, mode, (restartOf) => this.launch(record.task || task, {
      mode, args: record.args, action: record.action, file: record.contextFile, restartOf,
      focusOutput: this.editor.runPanel?.outputTargetPath === key,
    }));
  }

  destroy() {
    this.unsubscribe?.();
    this.dialog?.close();
    this.generation++;
    this.request++;
  }
}
