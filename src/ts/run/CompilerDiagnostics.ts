import path from "node:path";
import { stripVTControlCharacters } from "node:util";

export type CompilerFormat = "typescript" | "clang" | "gcc";

export interface CompilerDiagnostic {
  path: string;
  line: number;
  column: number;
  severity: 1 | 2 | 3;
  message: string;
  source: string;
  code?: string;
}

const sources: Record<CompilerFormat, string> = { typescript: "TypeScript", clang: "Clang", gcc: "GCC" };

export function parseCompilerLine(
  format: CompilerFormat, text: string, cwd: string, platform = process.platform,
): CompilerDiagnostic | null {
  const clean = stripVTControlCharacters(text).trim();
  const match = format === "typescript"
    ? /^(.+)\((\d+),(\d+)\):\s+(error|warning|message)\s+(TS\d+):\s+(.+)$/.exec(clean)
    : /^(.+):(\d+):(\d+):\s+(fatal error|error|warning|note):\s+(.+)$/.exec(clean);
  if (!match) return null;
  const [, file, row, col, level, detail, tsMessage] = match;
  const line = Number(row);
  const column = Number(col);
  if (!Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(column) || column < 1 ||
      file.startsWith("<") || /[\x00-\x1f]/.test(file)) return null;
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  return {
    path: pathApi.resolve(cwd, file), line: line - 1, column: column - 1,
    severity: level.endsWith("error") ? 1 : level === "warning" ? 2 : 3,
    message: format === "typescript" ? tsMessage : detail,
    source: sources[format],
    ...(format === "typescript" ? { code: detail } : {}),
  };
}

/** Compiler streams are independent. Treat a whole line as one parsing unit. */
export class CompilerOutput {
  private partial = "";
  private skip = false;
  private readonly diagnostics: CompilerDiagnostic[] = [];

  constructor(private readonly format: CompilerFormat, private readonly cwd: string) {}

  write(text: string): void {
    if (this.diagnostics.length >= 500) return;
    const lines = text.split("\n");
    if (lines.length === 1) {
      if (!this.skip && this.partial.length + text.length <= 8192) this.partial += text;
      else { this.partial = ""; this.skip = true; }
      return;
    }
    const first = lines.shift()!;
    const last = lines.pop()!;
    if (!this.skip) this.accept(this.partial + first);
    for (const line of lines) this.accept(line);
    this.skip = last.length > 8192;
    this.partial = this.skip ? "" : last;
  }

  finish(): CompilerDiagnostic[] {
    if (!this.skip) this.accept(this.partial);
    this.partial = "";
    return this.diagnostics;
  }

  private accept(line: string): void {
    if (!line || line.length > 8192 || this.diagnostics.length >= 500) return;
    const diagnostic = parseCompilerLine(this.format, line, this.cwd);
    if (diagnostic) this.diagnostics.push(diagnostic);
  }
}
