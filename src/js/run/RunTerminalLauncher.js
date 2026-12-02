/**
 * Run in Terminal: launch the active file in NCE's integrated terminal.
 *
 * The command is not built here. The main process resolves the runtime and
 * returns `{ executable, args, cwd }`, exactly as it would for a panel run, and
 * this class writes that command into a terminal session. The renderer never
 * assembles a command line from user text, so nothing typed into an arguments
 * field can become a second command.
 *
 * The quoting itself also lives in the main process (`Run/ShellCommand`), which
 * is the only place that knows shell grammar. This class asks for the finished
 * line and types it. Two copies of the quoting rules is how the PowerShell bug
 * happened in the first place: the renderer quoted a path but never emitted the
 * `&` call operator, so PowerShell read the program name as a string literal.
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
   * Which shell family a session's shell name belongs to.
   *
   * The name is a file name such as `pwsh.exe` or `/bin/zsh`, so it is reduced
   * to its base name first. Matching on the whole string would miss
   * `C:\\Program Files\\PowerShell\\7\\pwsh.exe`.
   */
  shellFamily(shellName = "") {
    const name = String(shellName || "")
      .trim()
      .toLowerCase()
      .replace(/\.exe$/, "");
    const base = name.split(/[\\/]/).pop() || name;
    if (base === "powershell" || base === "pwsh") return "powershell";
    if (base === "cmd") return "cmd";
    return "posix";
  }

  /**
   * Quote one argument for the active shell.
   *
   * Kept for the callers and tests that quote a single value. The rules match
   * the main process: PowerShell doubles a quote, POSIX splices it, cmd.exe
   * backslash-escapes it.
   */
  quoteArgument(value, shellName = "") {
    const text = String(value ?? "");
    const family = this.shellFamily(shellName);

    if (family === "powershell") {
      // PowerShell single quotes are literal; an embedded quote is doubled.
      return `'${text.replace(/'/g, "''")}'`;
    }

    if (family === "cmd") {
      // cmd has no literal quoting; escape the quote the C runtime parses.
      return `"${text.replace(/"/g, '\\"')}"`;
    }

    // POSIX shells: single quotes are literal, an embedded quote is spliced.
    return `'${text.replace(/'/g, `'\\''`)}'`;
  }

  /**
   * Build the line to type into the terminal, quoted for its shell.
   *
   * This mirrors `buildShellCommandLine` in the main process. It exists so the
   * launcher still works if the main process only described the command, and
   * the two must stay in step: the tests assert both forms.
   */
  buildCommandLine({ executable, args, cwd }, shellName = "") {
    const family = this.shellFamily(shellName);

    const parts = [executable, ...(args || [])].map((part) =>
      this.quoteArgument(part, shellName),
    );
    // PowerShell needs the call operator: without it a quoted path is a string
    // literal, and `'node' 'file.js'` is a ParserError, not a command.
    const command = family === "powershell" ? `& ${parts.join(" ")}` : parts.join(" ");
    if (!cwd) return command;

    // Change directory first so relative paths in the program resolve the same
    // way they would for a panel run. `-LiteralPath` keeps a bracket or
    // wildcard in the directory name from being expanded.
    const quotedCwd = this.quoteArgument(cwd, shellName);
    if (family === "powershell") return `Set-Location -LiteralPath ${quotedCwd}; ${command}`;
    if (family === "cmd") return `cd /d ${quotedCwd} && ${command}`;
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

    // The main process is the authority on the line: it knows the shell
    // grammar and it already resolved the runtime. The local builder above is
    // the fallback for a main process that only described the command.
    let commandLine = line;
    if (typeof api.buildTerminalCommandLine === "function") {
      try {
        const built = await api.buildTerminalCommandLine({
          executable: resolved.executable,
          args: resolved.args || [],
          cwd: resolved.cwd,
          shell: shellName,
        });
        if (built?.ok && typeof built.command === "string" && built.command)
          commandLine = built.command;
      } catch {
        // A main process that cannot build the line is not a reason to refuse
        // the run: the local builder produces the same quoting.
      }
    }

    const written = await api.writeTerminalSession?.(
      sessionId,
      record?.workspaceKey,
      `${commandLine}\r`,
    );
    if (written && written.success === false)
      return { success: false, code: written.error?.code || "WRITE_FAILED", reason: written.error?.message };

    terminal.activateSession?.(sessionId, { focus: true });
    return { success: true, sessionId, command: commandLine };
  }
}

if (typeof window !== "undefined") window.RunTerminalLauncher = RunTerminalLauncher;
