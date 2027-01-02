/**
 * Run in Terminal asks the main process to resolve and start a program as a
 * direct node-pty child. It never writes a generated command into a shell.
 */
class RunTerminalLauncher {
  constructor(editor) {
    this.editor = editor;
  }

  get terminal() {
    return this.editor.terminalPanel || null;
  }

  async launch({ file = null, args = [], action = "run" } = {}) {
    const target = file || this.editor.tabManager?.activeFile || null;
    if (!target?.path)
      return { success: false, code: "NO_FILE", reason: "Open a file before running it." };

    const described = RunPanel.describeRunTarget(target, { ignoreUnsaved: true });
    if (!described.runnable)
      return { success: false, code: "NOT_RUNNABLE", reason: described.reason };

    const root = this.editor.fileExplorer?.rootPath;
    if (typeof root !== "string" || !root.trim())
      return { success: false, code: "NO_WORKSPACE", reason: "Open a folder before running a file." };

    const api = this.editor.api;
    if (typeof api?.startTerminalRun !== "function")
      return { success: false, code: "UNAVAILABLE", reason: "Running in the terminal is unavailable in this build." };

    const request = {
      strategy: described.strategy,
      projectRoot: root,
      workspaceRoot: root,
      target: target.path,
      language: described.language,
      name: target.name,
      args,
      ...(described.builds ? { action } : {}),
    };
    if (described.builds || !this.editor.runPanel)
      await this.editor.bottomPanelManager?.openPanel?.("run", { focus: false });
    const output = this.editor.runPanel;
    const generation = output?.workspaceGeneration;
    const isCurrent = () => root === this.editor.fileExplorer?.rootPath &&
      generation === output?.workspaceGeneration && target.path === request.target;
    if (target.isSaved === false && (!output ||
        await output.resolveUnsavedChanges(target, isCurrent) === "cancel"))
      return { success: false, code: "CANCELLED", reason: "The run was cancelled." };
    if (!isCurrent())
      return { success: false, code: "WORKSPACE_CHANGED" };
    request.requestId = output?.prepareTerminalTask(target.path, {
      name: target.name, path: target.path, language: described.language, task: true,
    });
    try {
      return await this.launchProgram(request, `Run ${target.name || "program"}`, api.startTerminalRun, isCurrent);
    } finally { if (request.requestId) output.forgetTerminalTask(request.requestId); }
  }

  async launchProgram(request, label, start, isCurrent = () => true) {
    const panelManager = this.editor.bottomPanelManager;
    if (typeof panelManager?.openPanel !== "function")
      return { success: false, code: "TERMINAL_UNAVAILABLE", reason: "The terminal panel is unavailable." };
    try {
      const opened = await panelManager.openPanel("terminal", {
        focus: false,
        createIfEmpty: false,
      });
      if (opened === false)
        return { success: false, code: "TERMINAL_UNAVAILABLE", reason: "The terminal panel could not be opened." };
    } catch (error) {
      return {
        success: false,
        code: "TERMINAL_UNAVAILABLE",
        reason: error?.message || "The terminal panel could not be opened.",
      };
    }

    // The BottomPanelManager owns the loaded view and can return it even when
    // the editor's convenience reference has not been assigned yet.
    const terminal = this.terminal || panelManager.getActivePanel?.()?.view || null;
    if (!terminal || typeof terminal.createTerminal !== "function")
      return { success: false, code: "NO_TERMINAL", reason: "The terminal is unavailable." };

    const record = await terminal.createTerminal({
      customLabel: label,
      focus: false,
      activate: true,
      reportError: false,
      returnRecord: true,
      createSession: async ({ cols, rows, workspaceKey }) => {
        if (!isCurrent())
          return { success: false, error: { code: "CANCELLED", message: "The run was cancelled." } };
        try {
          return await start(request, { cols, rows }, workspaceKey);
        } catch (error) {
          return {
            success: false,
            error: {
              code: "IPC_UNAVAILABLE",
              message: error?.message || "The main process could not start the terminal program.",
            },
          };
        }
      },
    });
    if (!record?.id) {
      const state = terminal.currentState;
      return {
        success: false,
        code: state?.lastErrorCode || "TERMINAL_START_FAILED",
        reason: state?.lastError || "The program could not be started in the terminal.",
      };
    }
    terminal.activateSession?.(record.id, { focus: true });
    return { success: true, sessionId: record.id };
  }
}

if (typeof window !== "undefined") window.RunTerminalLauncher = RunTerminalLauncher;
