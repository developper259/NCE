/**
 * Run in Terminal: launch the active file in NCE's integrated terminal.
 *
 * The command is not built here. The main process resolves the runtime and
 * returns `{ executable, args, cwd }`, exactly as it would for a panel run, and
 * this class writes that command into a terminal session. The renderer never
 * assembles a command line from user text, so nothing typed into an arguments
 * field can become a second command.
 *
 * The command is quoted for the shell the terminal is actually running, because
 * a path with a space in it must survive being typed at a prompt.
 */

class RunTerminalLauncher {
  constructor(editor) {
    this.editor = editor;
  }

  /** The integrated terminal panel, if it has been created. */
  get terminal() {
    return this.editor.terminalPanel || null;
  }

  /**
   * Quote one argument for the active shell.
   *
   * PowerShell and POSIX shells disagree about quoting, and cmd.exe disagrees
   * with both. The shell name comes from the terminal session, so the quoting
   * matches what will actually read the line.
   */
  quoteArgument(value, shellName = "") {
    const text = String(value ?? "");
    const shell = String(shellName || "").toLowerCase();

    if (shell.includes("powershell") || shell === "pwsh") {
      // PowerShell single quotes are literal; an embedded quote is doubled.
      return `'${text.replace(/'/g, "''")}'`;
    }

    if (shell.includes("cmd")) {
      // cmd has no real quoting; double quotes and escape the dangerous ones.
      return `"${text.replace(/"/g, '""')}"`;
    }

    // POSIX shells: single quotes are literal, an embedded quote is spliced.
    return `'${text.replace(/'/g, `'\\''`)}'`;
  }

  /** Build the line to type into the terminal, quoted for its shell. */
  buildCommandLine({ executable, args, cwd }, shellName = "") {
    const parts = [executable, ...(args || [])].map((part) =>
      this.quoteArgument(part, shellName),
    );
    const command = parts.join(" ");
    if (!cwd) return command;
    // Change directory first so relative paths in the program resolve the same
    // way they would for a panel run.
    const quotedCwd = this.quoteArgument(cwd, shellName);
    const shell = String(shellName || "").toLowerCase();
    if (shell.includes("powershell") || shell === "pwsh") return `Set-Location ${quotedCwd}; ${command}`;
    if (shell.includes("cmd")) return `cd /d ${quotedCwd} && ${command}`;
    return `cd ${quotedCwd} && ${command}`;
  }

  /**
   * Launch a file in the integrated terminal.
   *
   * Reuses the active session when there is one, because opening a fresh
   * terminal for every run leaves the panel full of identical shells.
   */
  async launch({ file = null, args = [] } = {}) {
    const target = file || this.editor.tabManager?.activeFile || null;
    if (!target?.path) return { success: false, code: "NO_FILE" };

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
      return { success: false, code: "LAUNCH_FAILED", reason: error?.message || "The program could not be launched." };
    }

    if (!resolved?.ok)
      return {
        success: false,
        code: resolved?.error?.code || "LAUNCH_FAILED",
        reason: resolved?.error?.message || "The program could not be launched.",
      };

    // Open the terminal panel and make sure a session exists.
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
    const shellName = record?.shell || record?.shellName || "";
    const line = this.buildCommandLine(resolved, shellName);

    const written = await api.writeTerminalSession?.(
      sessionId,
      record?.workspaceKey,
      `${line}\r`,
    );
    if (written && written.success === false)
      return { success: false, code: written.error?.code || "WRITE_FAILED", reason: written.error?.message };

    terminal.activateSession?.(sessionId, { focus: true });
    return { success: true, sessionId, command: line };
  }
}

if (typeof window !== "undefined") window.RunTerminalLauncher = RunTerminalLauncher;
