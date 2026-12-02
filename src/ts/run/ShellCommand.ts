/**
 * Turning a structured execution command into a line a real shell will accept.
 *
 * A panel run spawns the executable directly with an argv array, so no shell
 * ever parses it. A terminal run is different: the command is typed into an
 * interactive shell, and that shell has its own grammar. The two must not be
 * confused, which is why this module exists and why it is the only place that
 * knows shell syntax.
 *
 * The bug this replaces: NCE used to emit
 *
 *   Set-Location 'C:\dir'; 'node' 'file.js'
 *
 * PowerShell reads `'node'` as a string literal, not as a command, so it fails
 * with a ParserError. The call operator `&` is what makes a quoted path a
 * command. Every shell below gets its own correct form.
 */

/** Shell families NCE can generate a command line for. */
export type ShellFamily = "powershell" | "cmd" | "posix";

export interface ShellCommandInput {
  executable: string;
  args: readonly string[];
  cwd?: string | null;
}

/**
 * Which family a shell belongs to.
 *
 * The name comes from the terminal session, so it is a file name such as
 * `pwsh.exe` or `/bin/zsh`. Anything unrecognised is treated as POSIX, which is
 * the safer default: its quoting is the strictest of the three.
 */
export function shellFamily(shellName: unknown): ShellFamily {
  const name = String(shellName ?? "")
    .trim()
    .toLowerCase()
    .replace(/\.exe$/, "");
  const base = name.split(/[\\/]/).pop() || name;
  if (base === "powershell" || base === "pwsh") return "powershell";
  if (base === "cmd" || base === "cmd.exe") return "cmd";
  return "posix";
}

/**
 * Quote one value for a shell.
 *
 * PowerShell and POSIX single quotes are literal, and an embedded quote is
 * escaped rather than closed: PowerShell doubles it, POSIX splices it. cmd.exe
 * has no literal quoting at all, so a double quote is backslash-escaped for the
 * C runtime the child program uses to parse its own argv.
 */
export function quoteForShell(value: unknown, family: ShellFamily): string {
  const text = String(value ?? "");
  if (family === "powershell") return `'${text.replace(/'/g, "''")}'`;
  if (family === "cmd") return `"${text.replace(/"/g, '\\"')}"`;
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/**
 * Build the line to type into a shell.
 *
 * The working directory is set first and the program is invoked with an
 * absolute path, so the line behaves the same wherever the prompt happens to
 * be. PowerShell needs `-LiteralPath` (a path may contain wildcard characters
 * such as `[` or `*`) and the `&` call operator; cmd needs `cd /d` to cross
 * drives; POSIX shells use `&&`.
 */
export function buildShellCommandLine(
  input: ShellCommandInput,
  shellName: unknown,
): string {
  const family = shellFamily(shellName);
  const quote = (value: unknown) => quoteForShell(value, family);
  const program = [input.executable, ...(input.args || [])]
    .map((part) => quote(part))
    .join(" ");
  const invocation = family === "powershell" ? `& ${program}` : program;

  const cwd = typeof input.cwd === "string" ? input.cwd.trim() : "";
  if (!cwd) return invocation;

  if (family === "powershell") return `Set-Location -LiteralPath ${quote(cwd)}; ${invocation}`;
  if (family === "cmd") return `cd /d ${quote(cwd)} && ${invocation}`;
  return `cd ${quote(cwd)} && ${invocation}`;
}
