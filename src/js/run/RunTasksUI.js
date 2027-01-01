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
        ...(this.data?.projectTasks || []).map((task) => ({ id: task.id, label: task.name, description: "Project Tasks" })),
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

  edit(task) {
    if (!this.root) return;
    this.dialog?.remove();
    const dialog = document.createElement("dialog");
    this.dialog = dialog;
    dialog.className = "execution-dialog execution-config-dialog";
    const form = document.createElement("form");
    const title = document.createElement("h2");
    title.className = "execution-dialog-title";
    title.textContent = task ? "Edit Run Configuration" : "New Run Configuration";
    form.append(title);
    const field = (label, name, value, type = "input") => {
      const wrapper = document.createElement("label");
      wrapper.textContent = label;
      const control = document.createElement(type);
      control.name = name;
      control.className = "execution-dialog-input";
      control.setAttribute("autocomplete", "off");
      control.spellcheck = false;
      wrapper.append(control);
      form.append(wrapper);
      if (type !== "select") control.value = value;
      return control;
    };
    const name = field("Name", "name", task?.name || "");
    name.required = true;
    const source = field("Project task", "projectTask", null, "select");
    const option = (parent, value, label) => {
      const node = document.createElement("option");
      node.value = value;
      node.textContent = label;
      parent.append(node);
    };
    option(source, "", "Use an executable");
    for (const project of this.data?.projectTasks || []) option(source, project.id, project.name);
    source.value = task?.projectTask || "";
    const executable = field("Executable", "executable", task?.executable || "");
    const synchronize = () => { executable.disabled = Boolean(source.value); executable.required = !source.value; };
    source.addEventListener("change", synchronize);
    synchronize();
    const args = field("Arguments (JSON list)", "args", JSON.stringify(task?.args || []), "textarea");
    const cwd = field("Working directory", "cwd", task?.cwd || "${workspaceRoot}");
    cwd.required = true;
    const environment = field("Environment (JSON object, encrypted locally)", "environment",
      JSON.stringify(task?.environment || {}), "textarea");
    const mode = field("Output mode", "mode", null, "select");
    option(mode, "panel", "Output");
    option(mode, "terminal", "Terminal");
    mode.value = task?.mode || "panel";
    const before = field("Prerequisite", "before", null, "select");
    option(before, "", "None");
    for (const each of this.data?.configurations || []) {
      if (each.id !== task?.id) option(before, each.id, each.name);
    }
    before.value = task?.before || "";
    const artifact = field("Expected artifact (optional)", "artifact", task?.artifact || "");
    const build = field("Build task", "build", "");
    build.type = "checkbox";
    build.checked = task?.build === true;
    const error = document.createElement("p");
    error.className = "execution-dialog-hint";
    error.setAttribute("role", "alert");
    error.textContent = this.error || "";
    const actions = document.createElement("div");
    actions.className = "execution-dialog-actions";
    const button = (label, handler, type = "button") => {
      const node = document.createElement("button");
      node.type = type;
      node.className = "execution-dialog-button";
      node.textContent = label;
      if (handler) node.addEventListener("click", handler);
      actions.append(node);
      return node;
    };
    let busy = false;
    const save = async (id) => {
      if (busy) return;
      busy = true;
      try {
        const configuration = {
          id, name: name.value, executable: executable.value, args: JSON.parse(args.value),
          cwd: cwd.value, environment: JSON.parse(environment.value), mode: mode.value,
          before: before.value || null, build: build.checked,
          ...(artifact.value ? { artifact: artifact.value } : {}),
          ...(source.value ? { projectTask: source.value } : {}),
        };
        if (await this.update({ action: "save", configuration })) dialog.close();
      } catch (failure) {
        error.textContent = failure instanceof SyntaxError ? "Enter valid JSON for arguments and environment." : failure.message;
      } finally { busy = false; }
    };
    if (task) {
      button("Duplicate", () => this.edit({ ...task, id: crypto.randomUUID(), name: `${task.name} copy`, draft: true }));
      if (!task.draft) button("Delete", async () => {
        if (busy) return;
        busy = true;
        try {
          if (await this.update({ action: "remove", id: task.id })) dialog.close();
        } catch (failure) { error.textContent = failure.message; }
        finally { busy = false; }
      });
    }
    button("Cancel", () => dialog.close());
    button("Save", null, "submit").classList.add("execution-dialog-primary");
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void save(task?.id || crypto.randomUUID());
    });
    form.append(error, actions);
    dialog.append(form);
    document.body.append(dialog);
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    dialog.showModal();
  }

  async launch(task = this.selected, { mode = task?.build ? "panel" : task?.mode || "panel", args = [], action = "run" } = {}) {
    const root = this.root;
    const key = this.key(task);
    const manager = this.editor.executionManager;
    if (!root || !key || manager.isPathLive(key)) return false;
    const generation = this.generation;
    const file = this.editor.tabManager?.activeFile?.path;
    manager.claim(key, { mode, args });
    const owner = manager.records.get(key);
    owner.action = action;
    let result;
    try {
      if (mode === "terminal") {
        await this.editor.bottomPanelManager.openPanel("run", { focus: false });
        if (generation !== this.generation) return false;
        const output = this.editor.runPanel;
        const requestId = output.prepareTerminalTask(key, { name: task.name, task: true, language: task.language });
        try {
          result = await this.editor.runTerminalLauncher.launchProgram(
            { workspaceRoot: root, id: task.id, file, args, action, requestId }, task.name,
            this.editor.api.startConfiguredTaskTerminal,
          );
        } finally { output.forgetTerminalTask(requestId); }
        if (result?.success && this.generation === generation) {
          owner.terminalPreparing = false;
          manager.adoptRunId(key, result.sessionId);
          manager.markRunning(key);
        }
      } else {
        await this.editor.bottomPanelManager.openPanel("run", { focus: false });
        if (generation !== this.generation) return false;
        result = await this.editor.runPanel.startTask({
          task, key, request: { workspaceRoot: root, id: task.id, file, args, action, mode },
        });
      }
    } catch (error) {
      result = { success: false, reason: error?.message };
    }
    if (generation !== this.generation) return false;
    if (!result?.success) {
      manager.fail(key, { code: result?.code, message: result?.reason, title: "Cannot start the task" });
      if (mode === "terminal") this.report(result?.reason || "The terminal task could not be started.");
    }
    return result;
  }

  async stop(task = this.selected) {
    const key = this.key(task);
    const manager = this.editor.executionManager;
    const record = manager.records.get(key);
    if (!record?.runId || !manager.isPathLive(key)) return false;
    if (record.mode === "terminal") {
      manager.markStopping(key);
      const runId = record.runId;
      const closed = await this.editor.api.stopRun(runId);
      if (record.terminalPreparing) return closed;
      if (manager.records.get(key)?.runId !== runId) return false;
      if (closed) {
        manager.finishTerminalExit(record, { sessionId: runId });
        await this.editor.terminalPanel?.closeSession?.(runId);
      } else manager.markRunning(key);
      return Boolean(closed);
    }
    return this.editor.runPanel?.stop({ path: key });
  }

  async restart(task = this.selected, overrideMode) {
    if (!task) return false;
    const generation = this.generation;
    const key = this.key(task);
    const manager = this.editor.executionManager;
    const record = manager.records.get(key);
    if (manager.isPathLive(key)) {
      if (!await this.stop(task)) return false;
      if (!await this.editor.executionButton.waitForExit(key, 5000)) return false;
    }
    if (generation !== this.generation) return false;
    return this.launch(task, { mode: overrideMode || record?.mode, args: record?.args, action: record?.action });
  }

  destroy() {
    this.unsubscribe?.();
    this.dialog?.close();
    this.generation++;
    this.request++;
  }
}
