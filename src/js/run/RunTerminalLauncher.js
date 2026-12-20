/**
 * Run in Terminal asks the main process to resolve the program and build one
 * command line for the active terminal shell. The renderer never applies its
 * own quoting rules: a missing, failed, or refused main-process build stops
 * the launch before anything is written to the terminal.
 */
class RunTerminalLauncher {
  constructor(editor) {
    this.editor = editor;
  }

  get terminal() {
    return this.editor.terminalPanel || null;
  }

  async launch({ file = null, args = [] } = {}) {
    const target = file || this.editor.tabManager?.activeFile || null;
    if (!target?.path) return { success: false, code: "NO_FILE", reason: "Open a file before running it." };

    const described = RunPanel.describeRunTarget(target, { ignoreUnsaved: true });
    if (!described.runnable)
      return { success: false, code: "NOT_RUNNABLE", reason: described.reason };

    const root = this.editor.fileExplorer?.rootPath;
    if (typeof root !== "string" || !root.trim())
      return { success: false, code: "NO_WORKSPACE", reason: "Open a folder before running a file." };

    const api = this.editor.api;
    if (typeof api?.describeTerminalRun !== "function")
      return { success: false, code: "UNAVAILABLE", reason: "Running in the terminal is unavailable in this build." };

    let resolved;
    try {
      resolved = await api.describeTerminalRun({
        strategy: described.strategy,
        projectRoot: root,
        workspaceRoot: root,
        target: target.path,
        language: described.language,
        name: target.name,
        args,
      });
    } catch (error) {
      return { success: false, code: "LAUNCH_FAILED", reason: error?.message || "The program could not be resolved." };
    }
    if (!resolved?.ok)
      return {
        success: false,
        code: resolved?.error?.code || "LAUNCH_FAILED",
        reason: resolved?.error?.message || "The program could not be resolved.",
      };

    await this.editor.bottomPanelManager?.openPanel?.("terminal", { focus: false });
    const terminal = this.terminal;
    if (!terminal) return { success: false, code: "NO_TERMINAL", reason: "The terminal is unavailable." };

    let sessionId = terminal.activeSessionId;
    if (!sessionId) {
      await terminal.createTerminal?.({ activate: true, focus: false });
      sessionId = terminal.activeSessionId;
    }
    if (!sessionId) return { success: false, code: "NO_SESSION", reason: "A terminal session could not be started." };

    const record = terminal.getSession?.(sessionId);
    const apiBuild = api.buildTerminalCommandLine;
    if (typeof apiBuild !== "function")
      return { success: false, code: "COMMAND_BUILDER_UNAVAILABLE", reason: "The main process cannot safely build a terminal command." };

    let built;
    try {
      built = await apiBuild({
        executable: resolved.executable,
        args: resolved.args,
        cwd: resolved.cwd,
        shell: record?.shell || record?.shellName,
      });
    } catch (error) {
      return { success: false, code: "COMMAND_BUILD_FAILED", reason: error?.message || "The main process could not build a terminal command." };
    }
    if (!built?.ok || typeof built.command !== "string" || !built.command)
      return {
        success: false,
        code: built?.error?.code || "COMMAND_REFUSED",
        reason: built?.error?.message || "The main process refused to build this terminal command.",
      };

    if (typeof api.writeTerminalSession !== "function")
      return { success: false, code: "TERMINAL_WRITE_UNAVAILABLE", reason: "Terminal input is unavailable." };
    let written;
    try {
      written = await api.writeTerminalSession(sessionId, record?.workspaceKey, `${built.command}\r`);
    } catch (error) {
      return { success: false, code: "TERMINAL_WRITE_FAILED", reason: error?.message || "The command could not be sent to the terminal." };
    }
    if (written?.success !== true)
      return {
        success: false,
        code: written?.error?.code || "TERMINAL_WRITE_FAILED",
        reason: written?.error?.message || "The command could not be sent to the terminal.",
      };

    terminal.activateSession?.(sessionId, { focus: true });
    return { success: true, sessionId, command: built.command };
  }
}

if (typeof window !== "undefined") window.RunTerminalLauncher = RunTerminalLauncher;
