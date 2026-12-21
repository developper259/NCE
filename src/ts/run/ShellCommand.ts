import path from "node:path";
import { MAX_ARGUMENTS, MAX_ARGUMENT_BYTES } from "./RunArguments";

/**
 * A command prepared for node-pty's direct executable and native argv API.
 *
 * No shell string is produced here. node-pty starts `executable` directly and
 * gives the operating system the arguments; shell metacharacters, variable
 * syntax and quote rules are data rather than commands.
 */
export interface TerminalInvocation {
  executable: string;
  args: string[];
  cwd: string;
}

export type TerminalInvocationResult =
  | { ok: true; invocation: TerminalInvocation }
  | { ok: false; error: { code: string; message: string } };

const MAX_PATH_BYTES = 4096;
const MAX_TOTAL_ARGUMENT_UNITS = 24_000;
const MAX_WINDOWS_COMMAND_LINE_UNITS = 32_766;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/**
 * Serialize argv for CreateProcess consumers that use the standard Windows
 * command-line parser. node-pty accepts a pre-escaped command line on Windows;
 * its array helper treats strings already wrapped in quotes as pre-quoted, so
 * an argv value whose data itself starts and ends with a quote is not
 * round-tripped. Always quoting each argument avoids that ambiguity.
 *
 * This is native argv serialization only. The result is never passed through
 * cmd.exe, PowerShell, or another command interpreter.
 */
export function serializeWindowsNativeArguments(args: readonly string[]): string {
  return args.map((argument) => {
    let output = '"';
    let backslashes = 0;
    for (const character of argument) {
      if (character === "\\") {
        backslashes++;
      } else if (character === '"') {
        output += "\\".repeat(backslashes * 2 + 1) + '"';
        backslashes = 0;
      } else {
        output += "\\".repeat(backslashes) + character;
        backslashes = 0;
      }
    }
    return output + "\\".repeat(backslashes * 2) + '"';
  }).join(" ");
}

function invalid(code: string, message: string): TerminalInvocationResult {
  return { ok: false, error: { code, message } };
}

/**
 * Validate and copy a structured process invocation.
 *
 * Arguments are never trimmed, split, quoted, or otherwise rewritten. A NUL
 * cannot be passed to an OS process API; all other argument characters are
 * retained because they do not pass through a shell or the terminal input
 * stream. Paths are bounded and checked in the selected platform's grammar.
 */
export function buildTerminalInvocation(
  input: unknown,
  platform: NodeJS.Platform = process.platform,
): TerminalInvocationResult {
  if (!input || typeof input !== "object" || Array.isArray(input))
    return invalid("INVALID_REQUEST", "A structured terminal invocation is required.");
  const command = input as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(command, "shell"))
    return invalid("UNSUPPORTED_SHELL", "Run in Terminal launches the resolved program directly and does not accept a shell.");
  const pathApi = platform === "win32" ? path.win32 : path.posix;

  if (typeof command.executable !== "string" || !command.executable ||
      CONTROL_CHARACTERS.test(command.executable) ||
      Buffer.byteLength(command.executable, "utf8") > MAX_PATH_BYTES ||
      !pathApi.isAbsolute(command.executable))
    return invalid("INVALID_EXECUTABLE", "The executable must be a valid absolute path.");

  if (typeof command.cwd !== "string" || !command.cwd ||
      CONTROL_CHARACTERS.test(command.cwd) ||
      Buffer.byteLength(command.cwd, "utf8") > MAX_PATH_BYTES ||
      !pathApi.isAbsolute(command.cwd))
    return invalid("INVALID_CWD", "The working directory must be a valid absolute path.");

  if (!Array.isArray(command.args))
    return invalid("INVALID_ARGUMENTS", "Program arguments must be an array of strings.");
  if (command.args.length > MAX_ARGUMENTS)
    return invalid("TOO_MANY_ARGUMENTS", `At most ${MAX_ARGUMENTS} program arguments are allowed.`);

  const args: string[] = [];
  let totalUnits = command.executable.length + command.cwd.length;
  for (const value of command.args) {
    if (typeof value !== "string" || value.includes("\0"))
      return invalid("INVALID_ARGUMENT", "A program argument is not a valid string.");
    if (Buffer.byteLength(value, "utf8") > MAX_ARGUMENT_BYTES)
      return invalid("ARGUMENT_TOO_LONG", `Each program argument is limited to ${MAX_ARGUMENT_BYTES} bytes.`);
    totalUnits += value.length + 1;
    if (totalUnits > MAX_TOTAL_ARGUMENT_UNITS)
      return invalid("ARGUMENTS_TOO_LONG", "The combined program arguments are too long to start safely.");
    args.push(value);
  }

  if (
    platform === "win32" &&
    command.executable.length + serializeWindowsNativeArguments(args).length + 3 >
      MAX_WINDOWS_COMMAND_LINE_UNITS
  )
    return invalid("ARGUMENTS_TOO_LONG", "The combined program arguments exceed the Windows process command-line limit.");

  return {
    ok: true,
    invocation: {
      executable: command.executable,
      args,
      cwd: command.cwd,
    },
  };
}
