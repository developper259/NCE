/**
 * Parsing of user-supplied program arguments.
 *
 * The renderer sends one string from the "Run with Arguments" field. That
 * string is never handed to a shell: it is split into an argv array here, in
 * the main process, and passed to spawn as separate arguments. Nothing in it
 * can become a command, a pipe, a redirect or a second program.
 *
 * The grammar is deliberately small and shell-like only in the ways users
 * expect:
 *
 *   --port 3000 --verbose
 *   --name "Ada Lovelace" --greeting 'hello world'
 *   --path "C:\\Users\\me\\My Files"
 *
 * Rules:
 * - Whitespace separates arguments.
 * - Single or double quotes group a value that contains spaces.
 * - A backslash escapes the next character, except inside single quotes,
 *   where it is literal (so Windows paths survive unquoted).
 * - An empty quoted string is a real, empty argument.
 * - An unterminated quote is an error, not a silent truncation.
 */

/** Arguments are bounded so a paste cannot become a memory problem. */
export const MAX_ARGUMENTS = 256;
export const MAX_ARGUMENT_BYTES = 16 * 1024;

export interface ParsedArguments {
  ok: true;
  args: string[];
}

export interface ArgumentError {
  ok: false;
  code: "TOO_MANY_ARGUMENTS" | "ARGUMENTS_TOO_LONG" | "UNTERMINATED_QUOTE" | "INVALID_ARGUMENTS";
  message: string;
}

/**
 * Split a command-line style string into an argv array.
 *
 * Returns a result object rather than throwing, because the caller is an IPC
 * handler that must answer the renderer with a readable reason.
 */
export function parseProgramArguments(input: unknown): ParsedArguments | ArgumentError {
  if (input === undefined || input === null) return { ok: true, args: [] };
  if (typeof input !== "string")
    return {
      ok: false,
      code: "INVALID_ARGUMENTS",
      message: "Arguments must be text.",
    };

  if (Buffer.byteLength(input, "utf8") > MAX_ARGUMENT_BYTES)
    return {
      ok: false,
      code: "ARGUMENTS_TOO_LONG",
      message: `Arguments are limited to ${MAX_ARGUMENT_BYTES} bytes.`,
    };

  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let hasToken = false;
  let escaped = false;

  for (let index = 0; index < input.length; index += 1) {
    const character = input[index];

    if (escaped) {
      current += character;
      hasToken = true;
      escaped = false;
      continue;
    }

    if (character === "\\" && quote !== "'") {
      escaped = true;
      hasToken = true;
      continue;
    }

    if (quote) {
      if (character === quote) {
        quote = null;
        hasToken = true;
      } else {
        current += character;
        hasToken = true;
      }
      continue;
    }

    if (character === '"' || character === "'") {
      quote = character;
      hasToken = true;
      continue;
    }

    if (character === " " || character === "\t" || character === "\n" || character === "\r") {
      if (hasToken) {
        args.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }

    current += character;
    hasToken = true;
  }

  if (escaped) {
    // A trailing backslash is a literal backslash, not an escape of nothing.
    current += "\\";
  }

  if (quote)
    return {
      ok: false,
      code: "UNTERMINATED_QUOTE",
      message: "A quote is not closed. Close it or remove it.",
    };

  if (hasToken) args.push(current);

  if (args.length > MAX_ARGUMENTS)
    return {
      ok: false,
      code: "TOO_MANY_ARGUMENTS",
      message: `At most ${MAX_ARGUMENTS} arguments are allowed.`,
    };

  // A NUL byte cannot reach a process argument, and accepting one would let a
  // caller truncate the argument at the OS boundary.
  if (args.some((argument) => argument.includes("\0")))
    return {
      ok: false,
      code: "INVALID_ARGUMENTS",
      message: "Arguments cannot contain a null character.",
    };

  return { ok: true, args };
}
