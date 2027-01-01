import { app, ipcMain, type IpcMainInvokeEvent, type WebContents } from "electron";
import type { IpcHandlerRegistrar } from "../manager/IpcRouter";
import {
  accessSync,
  constants as nativeFsConstants,
  existsSync,
  statSync,
} from "node:fs";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { TerminalSession } from "./TerminalSession";
import {
  buildTerminalInvocation,
  serializeWindowsNativeArguments,
} from "../run/ShellCommand";
import {
  terminalLimits,
  type TerminalActionResult,
  type TerminalCreateResult,
  type TerminalWorkspaceScope,
} from "./TerminalTypes";

type Shell = { path: string; args: string[]; name: string };
type TerminalSpawn = typeof import("node-pty").spawn;

type TerminalManagerOptions = {
  getWorkspacePath: () => string | null | undefined;
  getShellSetting: () => unknown;
  getShellArgsSetting?: () => unknown;
  owner?: WebContents | null;
  ipc?: IpcHandlerRegistrar;
  spawn?: TerminalSpawn;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  fs?: Pick<typeof fs, "realpath" | "stat" | "access">;
  logger?: Pick<Console, "error">;
};

export type PtySpawnHelperDiagnostics = {
  status: "available" | "not-executable" | "unavailable" | "not-applicable";
  path: string | null;
  permissions: string | null;
};

type NativeFsDiagnostics = Pick<typeof import("node:fs"), "accessSync" | "existsSync" | "statSync">;

function unpackedAsarPath(value: string): string {
  return value
    .replace("app.asar/", "app.asar.unpacked/")
    .replace("node_modules.asar/", "node_modules.asar.unpacked/");
}

export function inspectPtySpawnHelper(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  fsApi: NativeFsDiagnostics = { accessSync, existsSync, statSync },
): PtySpawnHelperDiagnostics {
  if (platform !== "darwin")
    return { status: "not-applicable", path: null, permissions: null };

  try {
    const entry = require.resolve("node-pty");
    const packageRoot = path.resolve(path.dirname(entry), "..");
    const nativeDirectories = [
      "build/Release",
      "build/Debug",
      `prebuilds/${platform}-${arch}`,
    ];
    const nativeDirectory = nativeDirectories.find((directory) =>
      fsApi.existsSync(path.join(packageRoot, directory, "pty.node")),
    );
    if (!nativeDirectory)
      return { status: "unavailable", path: null, permissions: null };

    const helperPath = unpackedAsarPath(
      path.resolve(packageRoot, nativeDirectory, "spawn-helper"),
    );
    let permissions: string | null = null;
    try {
      permissions = (fsApi.statSync(helperPath).mode & 0o777).toString(8).padStart(3, "0");
    } catch {
      return { status: "unavailable", path: helperPath, permissions };
    }
    try {
      fsApi.accessSync(helperPath, nativeFsConstants.X_OK);
    } catch {
      return { status: "not-executable", path: helperPath, permissions };
    }
    if ((Number.parseInt(permissions, 8) & 0o111) === 0)
      return { status: "not-executable", path: helperPath, permissions };
    return { status: "available", path: helperPath, permissions };
  } catch {
    return { status: "unavailable", path: null, permissions: null };
  }
}

export function classifyPtySpawnFailure(
  error: unknown,
  helper: PtySpawnHelperDiagnostics | null,
): string {
  if (isRecord(error) && ["SHELL_NOT_FOUND", "INVALID_CWD"].includes(String(error.code)))
    return String(error.code);
  if (helper?.status === "not-executable") return "PTY_HELPER_NOT_EXECUTABLE";
  if (helper?.status === "unavailable") return "PTY_HELPER_UNAVAILABLE";
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (/too many open files|resource temporarily unavailable|cannot allocate memory|no space left on device/i.test(message))
    return "PTY_RESOURCE_EXHAUSTED";
  return "PTY_SPAWN_FAILED";
}

function spawnFailureMessage(code: string): string {
  switch (code) {
    case "SHELL_NOT_FOUND":
      return "The configured terminal shell could not be found or executed.";
    case "INVALID_CWD":
      return "The terminal working folder is unavailable. Reopen the workspace and try again.";
    case "PTY_HELPER_NOT_EXECUTABLE":
      return "The terminal helper cannot run. Reinstall or rebuild NCE, then try again.";
    case "PTY_HELPER_UNAVAILABLE":
      return "The terminal helper is missing. Reinstall or rebuild NCE, then try again.";
    case "PTY_RESOURCE_EXHAUSTED":
      return "The system cannot allocate another terminal right now. Close unused terminals and retry.";
    case "SHELL_NOT_ALLOWED":
      return "The configured terminal shell cannot be inside the workspace.";
    default:
      return "The terminal process could not be started. Review the diagnostic log and retry.";
  }
}

function validDimensions(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 2 &&
    (value as number) <= terminalLimits.maxDimension;
}

function validId(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function workspacePathApi(platform: NodeJS.Platform) {
  return platform === "win32" ? path.win32 : path.posix;
}

function workspaceKeyFor(value: string, platform: NodeJS.Platform): string {
  const pathApi = workspacePathApi(platform);
  const normalized = pathApi.normalize(pathApi.resolve(value));
  return platform === "win32" ? normalized.toLowerCase() : normalized;
}

function validWorkspaceKey(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 4096 &&
    !value.includes("\0");
}

function pathIsWithin(root: string, candidate: string, platform: NodeJS.Platform): boolean {
  const pathApi = workspacePathApi(platform);
  const relative = pathApi.relative(root, candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${pathApi.sep}`) && !pathApi.isAbsolute(relative));
}

async function executablePath(
  candidate: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  fsApi: Pick<typeof fs, "access">,
): Promise<string | null> {
  const pathApi = workspacePathApi(platform);
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.includes("\0")) return null;
  const hasPath = pathApi.isAbsolute(trimmed) || trimmed.includes("/") ||
    trimmed.includes("\\");
  const extensions = platform === "win32"
    ? (env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
    : [""];
  const suffixes = platform === "win32" && pathApi.extname(trimmed)
    ? [""]
    : extensions;
  const candidates = hasPath
    ? suffixes.map((extension) => `${trimmed}${extension}`)
    : (env.PATH || "").split(pathApi.delimiter).flatMap((directory) =>
        suffixes.map((extension) => pathApi.join(directory, `${trimmed}${extension}`)),
      );

  for (const file of candidates) {
    try {
      await fsApi.access(file, platform === "win32" ? undefined : fsConstants.X_OK);
      return pathApi.resolve(file);
    } catch {}
  }
  return null;
}

/**
 * Parses the shell argument setting without invoking a shell. Spaces separate
 * arguments; single or double quotes group them, and backslash escapes the
 * next quote, backslash or whitespace character.
 */
export function parseTerminalShellArgs(value: unknown): string[] | null {
  if (value === undefined || value === null || value === "") return [];
  if (typeof value !== "string" || value.includes("\0") ||
      Buffer.byteLength(value, "utf8") > terminalLimits.maxShellArgsBytes) {
    return null;
  }

  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let hasToken = false;

  for (let index = 0; index < value.length; index += 1) {
    const character = value[index];
    if (quote) {
      if (character === quote) {
        quote = null;
        continue;
      }
      if (quote === '"' && character === "\\" && index + 1 < value.length) {
        const next = value[index + 1];
        if (next === '"' || next === "\\") {
          current += next;
          index += 1;
          continue;
        }
      }
      current += character;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      hasToken = true;
      continue;
    }
    if (/\s/.test(character)) {
      if (hasToken) {
        args.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    if (character === "\\" && index + 1 < value.length) {
      const next = value[index + 1];
      if (/\s/.test(next) || next === '"' || next === "'" || next === "\\") {
        current += next;
        hasToken = true;
        index += 1;
        continue;
      }
    }
    current += character;
    hasToken = true;
  }

  if (hasToken) args.push(current);
  return args.length > terminalLimits.maxShellArgs ? null : args;
}

/**
 * Keeps PowerShell's PSReadLine syntax highlighting from overriding the NCE
 * terminal palette. `[39m` restores the theme's default foreground color.
 * The command is failure-tolerant so a missing or unsupported PSReadLine
 * installation still leaves an interactive shell.
 */
export const POWERSHELL_PROMPT_NEUTRALIZE_COMMAND =
  "try { Set-PSReadLineOption -Colors @{ Command = ([char]27 + '[39m'); Default = ([char]27 + '[39m') } } catch {}";

const POWERSHELL_SHELL_NAMES = new Set(["powershell", "pwsh"]);

export function isPowerShellShell(name: unknown): boolean {
  if (typeof name !== "string") return false;
  return POWERSHELL_SHELL_NAMES.has(
    name.trim().toLowerCase().replace(/\.exe$/, ""),
  );
}

function powerShellOptionName(arg: string): string {
  return /^[-/]/.test(arg) ? arg.replace(/^[-/]+/, "").toLowerCase() : "";
}

function requestsPowerShellScript(args: readonly string[]): boolean {
  return args.some((arg) => {
    const option = powerShellOptionName(arg);
    if (!option) return false;
    return ["c", "command", "e", "ec", "encodedcommand", "f", "file"].some(
      (flag) => option === flag || (option.length >= 2 && flag.startsWith(option)),
    );
  });
}

function hasPowerShellNoExit(args: readonly string[]): boolean {
  return args.some((arg) => {
    const option = powerShellOptionName(arg);
    return option.length >= 3 && "noexit".startsWith(option);
  });
}

/**
 * Adds an interactive, palette-neutralizing command to PowerShell launches.
 * A user-provided `-Command`, `-EncodedCommand` or `-File` argument is left
 * untouched because it already owns the shell's startup command.
 */
export function neutralizePowerShellPromptArgs(
  shellName: string,
  args: readonly string[],
): string[] {
  const next = [...args];
  if (!isPowerShellShell(shellName) || requestsPowerShellScript(next))
    return next;
  if (!hasPowerShellNoExit(next)) next.push("-NoExit");
  next.push("-Command", POWERSHELL_PROMPT_NEUTRALIZE_COMMAND);
  return next;
}

const LOGIN_SHELL_NAMES = new Set([
  "zsh", "bash", "sh", "dash", "ash", "ksh", "fish", "pwsh", "powershell",
]);

// GUI-launched apps inherit only launchd's minimal PATH; the system paths
// (/usr/local/bin, Homebrew, ...) are restored by login profiles such as
// macOS /etc/zprofile running path_helper. Without -l, commands like node
// are missing from the integrated terminal even though they work elsewhere.
function loginShellArgs(shellName: string, platform: NodeJS.Platform): string[] {
  if (platform === "win32") return [];
  const base = shellName.toLowerCase().replace(/\.exe$/, "");
  return LOGIN_SHELL_NAMES.has(base) ? ["-l"] : [];
}

export async function resolveTerminalShell(
  configured: unknown,
  options: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    fs?: Pick<typeof fs, "access">;
  } = {},
): Promise<Shell> {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const fsApi = options.fs || fs;
  const pathApi = workspacePathApi(platform);
  const configuredShell = typeof configured === "string" ? configured.trim() : "";
  if (configuredShell) {
    const resolved = await executablePath(configuredShell, platform, env, fsApi);
    if (!resolved) throw Object.assign(
      new Error("The configured terminal shell could not be found or executed."),
      { code: "SHELL_NOT_FOUND" },
    );
    const name = pathApi.basename(resolved);
    return { path: resolved, args: loginShellArgs(name, platform), name };
  }

  const candidates = platform === "win32"
    ? ["pwsh.exe", "powershell.exe", env.ComSpec || "cmd.exe"]
    : [env.SHELL, "/bin/zsh", "/bin/bash", "/bin/sh"];
  for (const candidate of candidates) {
    if (typeof candidate !== "string" || !candidate.trim()) continue;
    const resolved = await executablePath(candidate, platform, env, fsApi);
    if (resolved) {
      const name = pathApi.basename(resolved);
      return { path: resolved, args: loginShellArgs(name, platform), name };
    }
  }
  throw Object.assign(new Error("No usable system shell was found."), { code: "SHELL_NOT_FOUND" });
}

export class TerminalManager {
  private readonly sessions = new Map<string, TerminalSession>();
  private readonly pendingDisposals = new Map<WebContents, Set<TerminalSession>>();
  private readonly pendingCreates = new Map<WebContents, number>();
  private owner: WebContents | null;
  private readonly ipc: IpcHandlerRegistrar;
  private readonly spawnPty?: TerminalSpawn;
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly homeDir: string;
  private readonly fsApi: Pick<typeof fs, "realpath" | "stat" | "access">;
  private readonly logger: Pick<Console, "error">;
  private readonly getWorkspacePath: TerminalManagerOptions["getWorkspacePath"];
  private readonly getShellSetting: TerminalManagerOptions["getShellSetting"];
  private readonly getShellArgsSetting?: TerminalManagerOptions["getShellArgsSetting"];
  private ipcRegistered = false;
  private ownerGeneration = 0;

  constructor(options: TerminalManagerOptions) {
    this.owner = options.owner || null;
    this.ipc = options.ipc || ipcMain as unknown as IpcHandlerRegistrar;
    this.spawnPty = options.spawn;
    this.platform = options.platform || process.platform;
    this.env = options.env || process.env;
    this.homeDir = options.homeDir || os.homedir();
    this.fsApi = options.fs || fs;
    this.logger = options.logger || console;
    this.getWorkspacePath = options.getWorkspacePath;
    this.getShellSetting = options.getShellSetting;
    this.getShellArgsSetting = options.getShellArgsSetting;
  }

  attachOwner(owner: WebContents): void {
    if (this.owner && this.owner !== owner) this.closeForOwner(this.owner);
    this.owner = owner;
  }

  ownsSender(sender: WebContents): boolean {
    return this.isOwner(sender);
  }

  registerIPC(): void {
    if (this.ipcRegistered) return;
    this.ipcRegistered = true;
    this.ipc.handle("Terminal:create", (event, size) => this.create(event, size));
    this.ipc.handle("Terminal:getWorkspaceScope", (event) =>
      this.isOwner(event.sender) ? this.getWorkspaceScope() : null,
    );
    this.ipc.handle("Terminal:write", (event, id, workspaceKey, data) =>
      validWorkspaceKey(workspaceKey)
        ? this.write(event, id, workspaceKey, data)
        : this.actionFailure("INVALID_INPUT", "Invalid terminal workspace."),
    );
    this.ipc.handle("Terminal:resize", (event, id, workspaceKey, cols, rows) =>
      validWorkspaceKey(workspaceKey)
        ? this.resize(event, id, workspaceKey, cols, rows)
        : this.actionFailure("INVALID_INPUT", "Invalid terminal workspace."),
    );
    this.ipc.handle("Terminal:ack", (event, id, workspaceKey, sequence) =>
      validWorkspaceKey(workspaceKey)
        ? this.ack(event, id, workspaceKey, sequence)
        : this.actionFailure("INVALID_INPUT", "Invalid terminal workspace."),
    );
    this.ipc.handle("Terminal:close", (event, id, workspaceKey) =>
      validWorkspaceKey(workspaceKey)
        ? this.close(event, id, workspaceKey)
        : this.actionFailure("INVALID_INPUT", "Invalid terminal workspace."),
    );
  }

  private isOwner(sender: WebContents): boolean {
    return Boolean(this.owner && sender === this.owner && !sender.isDestroyed());
  }

  async create(
    event: IpcMainInvokeEvent | { sender: WebContents },
    size: unknown,
  ): Promise<TerminalCreateResult> {
    if (!this.isOwner(event.sender)) return this.failure("UNAUTHORIZED", "Terminal access is unavailable.");
    const request = isRecord(size) ? size : null;
    const cols = request?.cols;
    const rows = request?.rows;
    if (!validDimensions(cols) || !validDimensions(rows)) return this.failure("INVALID_SIZE", "Invalid terminal dimensions.");
    const workspacePath = this.getWorkspacePath() || null;
    const ownerGeneration = this.ownerGeneration;
    const count = [...this.sessions.values()].filter((session) => session.owner === event.sender).length;
    const pending = this.pendingCreates.get(event.sender) || 0;
    if (count + pending >= terminalLimits.maxSessions) return this.failure("SESSION_LIMIT", `NCE supports up to ${terminalLimits.maxSessions} live terminal sessions across all workspaces.`);
    this.pendingCreates.set(event.sender, pending + 1);

    let cwd: string | null = null;
    let shellPath: string | null = null;
    try {
      // Reserve a session slot before any async filesystem/shell resolution so
      // concurrent create requests cannot exceed the global per-window limit.
      const scope = await this.resolveWorkspaceScope(workspacePath);
      if (!validWorkspaceKey(request?.workspaceKey) || request?.workspaceKey !== scope.workspaceKey)
        return this.failure("WORKSPACE_CHANGED", "The active workspace changed. Reopen the terminal and try again.");
      cwd = scope.cwd;
      if (!await this.isUsableWorkingDirectory(cwd))
        return this.failure("INVALID_CWD", spawnFailureMessage("INVALID_CWD"));
      const shell = await resolveTerminalShell(this.getShellSetting(), {
        platform: this.platform,
        env: this.env,
        fs: this.fsApi,
      });
      shellPath = shell.path;
      const shellArgs = parseTerminalShellArgs(this.getShellArgsSetting?.());
      if (!shellArgs)
        return this.failure("INVALID_SHELL_ARGS", "Invalid terminal shell arguments.");
      const spawnArgs = neutralizePowerShellPromptArgs(shell.name, [
        ...shell.args,
        ...shellArgs,
      ]);
      if (workspacePath) {
        try {
          const [realShell, realWorkspace] = await Promise.all([
            this.fsApi.realpath(shell.path),
            this.fsApi.realpath(workspacePath),
          ]);
          const relative = path.relative(realWorkspace, realShell);
          if (relative && !relative.startsWith(`..${path.sep}`) &&
              !path.isAbsolute(relative))
            return this.failure(
              "SHELL_NOT_ALLOWED",
              spawnFailureMessage("SHELL_NOT_ALLOWED"),
            );
        } catch {}
      }
      if (!this.isOwner(event.sender) || ownerGeneration !== this.ownerGeneration)
        return this.failure("CREATE_CANCELLED", "Terminal creation was cancelled.");
      // `workspacePath` and its canonical key were captured before any await.
      // A renderer can identify the requested scope but cannot provide a CWD.
      const childEnv: Record<string, string> = Object.fromEntries(
        Object.entries(this.env).filter((entry): entry is [string, string] =>
          typeof entry[1] === "string",
        ),
      );
      childEnv.TERM = "xterm-256color";
      childEnv.COLORTERM = "truecolor";
      childEnv.PWD = cwd;
      delete childEnv.ELECTRON_RUN_AS_NODE;
      // Keep node-pty and its native module unloaded until the first terminal is requested.
      const spawnPty = this.spawnPty || require("node-pty").spawn as TerminalSpawn;
      const helper = this.platform === "darwin" && !this.spawnPty
        ? inspectPtySpawnHelper(this.platform, process.arch)
        : null;
      if (helper?.status === "unavailable" || helper?.status === "not-executable") {
        const code = classifyPtySpawnFailure(new Error("The node-pty spawn helper is unavailable."), helper);
        if (!app?.isPackaged) {
          this.logger.error("[Terminal] PTY spawn preflight failed", {
            code,
            platform: this.platform,
            arch: process.arch,
            shellExecutable: shell.path,
            cwd,
            nodePtyVersion: this.nodePtyVersion(),
            helper,
            activeSessions: count,
            pendingCreates: this.pendingCreates.get(event.sender) || 0,
          });
        }
        return this.failure(code, spawnFailureMessage(code));
      }
      const child = spawnPty(shell.path, spawnArgs, {
        name: "xterm-256color",
        cols,
        rows,
        cwd,
        env: childEnv,
        ...(this.platform === "win32" ? { useConpty: true } : {}),
      });
      const id = randomUUID();
      const session = new TerminalSession(id, scope.workspaceKey, event.sender, child, this.logger);
      this.sessions.set(id, session);
      return { success: true, sessionId: id, shell: shell.name, cwd, workspaceKey: scope.workspaceKey };
    } catch (error: unknown) {
      const helper = this.platform === "darwin" && !this.spawnPty
        ? inspectPtySpawnHelper(this.platform, process.arch)
        : null;
      const code = await this.classifySpawnFailure(error, helper, cwd, shellPath);
      if (!app?.isPackaged) {
        const cause = error instanceof Error
          ? {
              name: error.name,
              code: isRecord(error) && typeof error.code === "string" ? error.code : null,
              message: error.message.slice(0, 512),
            }
          : { name: typeof error, message: String(error).slice(0, 512) };
        this.logger.error("[Terminal] Failed to create PTY session", {
          code,
          cause,
          platform: this.platform,
          arch: process.arch,
          shellExecutable: shellPath,
          cwd,
          nodePtyVersion: this.nodePtyVersion(),
          helper,
          activeSessions: [...this.sessions.values()].filter((session) => session.owner === event.sender).length,
          pendingCreates: this.pendingCreates.get(event.sender) || 0,
        });
      }
      return this.failure(code, spawnFailureMessage(code));
    } finally {
      const remaining = (this.pendingCreates.get(event.sender) || 1) - 1;
      if (remaining > 0) this.pendingCreates.set(event.sender, remaining);
      else this.pendingCreates.delete(event.sender);
    }
  }

  /**
   * Start a resolved program directly under node-pty, without a shell.
   *
   * This entry point is called by RunProcessSupervisor in the main process,
   * never by renderer IPC. Its workspace key is checked against the current
   * terminal workspace and its working directory is canonicalized again here
   * to close the gap between runtime resolution and PTY creation.
   */
  async startProgramSession(
    input: unknown,
    size: unknown,
    workspaceKey: unknown,
    options: { env?: NodeJS.ProcessEnv; sensitiveValues?: string[] } = {},
  ): Promise<TerminalCreateResult> {
    const owner = this.owner;
    if (!owner || !this.isOwner(owner)) return this.failure("UNAUTHORIZED", "Terminal access is unavailable.");
    const command = buildTerminalInvocation(input, this.platform);
    if (!command.ok) return this.failure(command.error.code, command.error.message);
    const request = isRecord(size) ? size : null;
    const cols = request?.cols;
    const rows = request?.rows;
    if (!validDimensions(cols) || !validDimensions(rows))
      return this.failure("INVALID_SIZE", "Invalid terminal dimensions.");
    if (!validWorkspaceKey(workspaceKey))
      return this.failure("INVALID_INPUT", "Invalid terminal workspace.");

    const workspacePath = this.getWorkspacePath() || null;
    if (!workspacePath) return this.failure("NO_WORKSPACE", "Open a folder before running a program in the terminal.");
    const ownerGeneration = this.ownerGeneration;
    const count = [...this.sessions.values()].filter((session) => session.owner === owner).length;
    const pending = this.pendingCreates.get(owner) || 0;
    if (count + pending >= terminalLimits.maxSessions)
      return this.failure("SESSION_LIMIT", `NCE supports up to ${terminalLimits.maxSessions} live terminal sessions across all workspaces.`);
    this.pendingCreates.set(owner, pending + 1);

    let cwd: string | null = null;
    try {
      const scope = await this.resolveWorkspaceScope(workspacePath);
      if (workspaceKey !== scope.workspaceKey)
        return this.failure("WORKSPACE_CHANGED", "The active workspace changed. Reopen the terminal and try again.");

      const [realWorkspace, realCwd] = await Promise.all([
        this.fsApi.realpath(workspacePath),
        this.fsApi.realpath(command.invocation.cwd),
      ]);
      cwd = realCwd;
      if (!pathIsWithin(realWorkspace, realCwd, this.platform))
        return this.failure("OUTSIDE_WORKSPACE", "The program working directory is outside the open folder.");
      if (!await this.isUsableWorkingDirectory(realCwd))
        return this.failure("INVALID_CWD", spawnFailureMessage("INVALID_CWD"));

      const executable = await executablePath(
        command.invocation.executable,
        this.platform,
        this.env,
        this.fsApi,
      );
      if (!executable)
        return this.failure("EXECUTABLE_NOT_FOUND", "The resolved program executable is no longer available.");
      const currentScope = await this.resolveWorkspaceScope(this.getWorkspacePath() || null);
      if (!this.isOwner(owner) || ownerGeneration !== this.ownerGeneration ||
          currentScope.workspaceKey !== scope.workspaceKey)
        return this.failure("WORKSPACE_CHANGED", "The active workspace changed. Reopen the terminal and try again.");

      const childEnv: Record<string, string> = Object.fromEntries(
        Object.entries(options.env ?? this.env).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      );
      childEnv.TERM = "xterm-256color";
      childEnv.COLORTERM = "truecolor";
      childEnv.PWD = realCwd;
      for (const key of Object.keys(childEnv))
        if (key.toUpperCase() === "ELECTRON_RUN_AS_NODE") delete childEnv[key];

      const spawnPty = this.spawnPty || require("node-pty").spawn as TerminalSpawn;
      const helper = this.platform === "darwin" && !this.spawnPty
        ? inspectPtySpawnHelper(this.platform, process.arch)
        : null;
      if (helper?.status === "unavailable" || helper?.status === "not-executable") {
        const code = classifyPtySpawnFailure(new Error("The node-pty spawn helper is unavailable."), helper);
        return this.failure(code, spawnFailureMessage(code));
      }

      // On Windows node-pty's string[] helper treats arguments already wrapped
      // in quotes as pre-escaped command-line fragments. Serialize validated
      // argv ourselves so a literal quote at either end remains argument data.
      const spawnArgs = this.platform === "win32"
        ? serializeWindowsNativeArguments(command.invocation.args)
        : command.invocation.args;
      const child = spawnPty(executable, spawnArgs, {
        name: "xterm-256color",
        cols,
        rows,
        cwd: realCwd,
        env: childEnv,
        ...(this.platform === "win32" ? { useConpty: true } : {}),
      });
      const id = randomUUID();
      const session = new TerminalSession(id, scope.workspaceKey, owner, child, this.logger, options.sensitiveValues);
      this.sessions.set(id, session);
      return { success: true, sessionId: id, shell: "Run", cwd: realCwd, workspaceKey: scope.workspaceKey };
    } catch (error) {
      const helper = this.platform === "darwin" && !this.spawnPty
        ? inspectPtySpawnHelper(this.platform, process.arch)
        : null;
      const code = classifyPtySpawnFailure(error, helper);
      if (!app?.isPackaged)
        this.logger.error("[Terminal] Failed to start a direct program session", {
          code,
          message: options.sensitiveValues?.length ? "The program could not be started." :
            error instanceof Error ? error.message.slice(0, 512) : String(error).slice(0, 512),
          platform: this.platform,
          cwd,
        });
      return this.failure(code, spawnFailureMessage(code));
    } finally {
      const remaining = (this.pendingCreates.get(owner) || 1) - 1;
      if (remaining > 0) this.pendingCreates.set(owner, remaining);
      else this.pendingCreates.delete(owner);
    }
  }

  private async isUsableWorkingDirectory(cwd: string): Promise<boolean> {
    try {
      const stat = await this.fsApi.stat(cwd);
      if (!stat.isDirectory()) return false;
      await this.fsApi.access(cwd, this.platform === "win32" ? undefined : fsConstants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  private async classifySpawnFailure(
    error: unknown,
    helper: PtySpawnHelperDiagnostics | null,
    cwd: string | null,
    shellPath: string | null,
  ): Promise<string> {
    if (cwd && !await this.isUsableWorkingDirectory(cwd)) return "INVALID_CWD";
    if (shellPath && !await executablePath(shellPath, this.platform, this.env, this.fsApi))
      return "SHELL_NOT_FOUND";
    return classifyPtySpawnFailure(error, helper);
  }

  private nodePtyVersion(): string | null {
    try { return require("node-pty/package.json").version as string; }
    catch { return null; }
  }

  async getWorkspaceScope(): Promise<TerminalWorkspaceScope> {
    const requested = this.getWorkspacePath() || null;
    return this.resolveWorkspaceScope(requested);
  }

  private async resolveWorkspaceScope(requested: string | null): Promise<TerminalWorkspaceScope> {
    if (typeof requested === "string" && requested.trim() && !requested.includes("\0")) {
      const pathApi = workspacePathApi(this.platform);
      let workspacePath = pathApi.normalize(pathApi.resolve(requested));
      let cwd = workspacePath;
      try {
        const real = await this.fsApi.realpath(workspacePath);
        if ((await this.fsApi.stat(real)).isDirectory()) {
          workspacePath = real;
          cwd = real;
        }
      } catch {}
      return {
        workspaceKey: workspaceKeyFor(workspacePath, this.platform),
        workspacePath: requested,
        cwd,
      };
    }
    return {
      workspaceKey: "no-workspace",
      workspacePath: null,
      cwd: await this.resolveHomeDirectory(),
    };
  }

  private async resolveHomeDirectory(): Promise<string> {
    try {
      const realHome = await this.fsApi.realpath(this.homeDir);
      if ((await this.fsApi.stat(realHome)).isDirectory()) return realHome;
    } catch {}
    return this.homeDir;
  }

  write(event: { sender: WebContents }, id: unknown, workspaceKey: unknown, data: unknown): TerminalActionResult {
    if (!this.isOwner(event.sender)) return this.actionFailure("UNAUTHORIZED", "Terminal access is unavailable.");
    if (!validId(id) || typeof data !== "string" ||
        Buffer.byteLength(data, "utf8") > terminalLimits.maxWriteBytes) return this.actionFailure("INVALID_INPUT", "Invalid terminal input.");
    const session = this.sessions.get(id);
    if (!session || session.owner !== event.sender || session.workspaceKey !== workspaceKey) return this.actionFailure("SESSION_UNAVAILABLE", "Terminal session is unavailable in this workspace.");
    return session.write(data)
      ? { success: true }
      : this.actionFailure("SESSION_EXITED", "Terminal session is no longer running.");
  }

  resize(event: { sender: WebContents }, id: unknown, workspaceKey: unknown, cols: unknown, rows: unknown): TerminalActionResult {
    if (!this.isOwner(event.sender)) return this.actionFailure("UNAUTHORIZED", "Terminal access is unavailable.");
    if (!validId(id) || !validDimensions(cols) || !validDimensions(rows)) return this.actionFailure("INVALID_SIZE", "Invalid terminal dimensions.");
    const session = this.sessions.get(id);
    if (!session || session.owner !== event.sender || session.workspaceKey !== workspaceKey) return this.actionFailure("SESSION_UNAVAILABLE", "Terminal session is unavailable in this workspace.");
    return session.resize(cols, rows)
      ? { success: true }
      : this.actionFailure("SESSION_EXITED", "Terminal session is no longer running.");
  }

  ack(event: { sender: WebContents }, id: unknown, workspaceKey: unknown, sequence: unknown): TerminalActionResult {
    if (!this.isOwner(event.sender)) return this.actionFailure("UNAUTHORIZED", "Terminal access is unavailable.");
    if (!validId(id) || !Number.isSafeInteger(sequence)) return this.actionFailure("INVALID_INPUT", "Invalid terminal acknowledgement.");
    const session = this.sessions.get(id);
    if (!session || session.owner !== event.sender || session.workspaceKey !== workspaceKey) return this.actionFailure("SESSION_UNAVAILABLE", "Terminal session is unavailable in this workspace.");
    return session.acknowledge(sequence as number)
      ? { success: true }
      : this.actionFailure("STALE_ACK", "Terminal output acknowledgement is stale.");
  }

  close(event: { sender: WebContents }, id: unknown, workspaceKey: unknown): TerminalActionResult {
    if (!this.isOwner(event.sender)) return this.actionFailure("UNAUTHORIZED", "Terminal access is unavailable.");
    if (!validId(id)) return this.actionFailure("INVALID_INPUT", "Invalid terminal session identifier.");
    const session = this.sessions.get(id);
    if (!session || session.owner !== event.sender || session.workspaceKey !== workspaceKey) return this.actionFailure("SESSION_UNAVAILABLE", "Terminal session is unavailable in this workspace.");
    this.removeSession(session);
    return { success: true };
  }

  /** Wait for the process behind a tracked program session, including teardown. */
  programResult(id: string) {
    return this.sessions.get(id)?.processResult() ?? Promise.resolve({ exitCode: null, signal: null });
  }

  async stopProgramSession(id: string): Promise<boolean> {
    const session = this.sessions.get(id);
    if (!session) return false;
    this.removeSession(session);
    return session.disposeAndWait();
  }

  closeForOwner(
    owner: WebContents,
    { deferProcessDisposal = false }: { deferProcessDisposal?: boolean } = {},
  ): Promise<void> {
    if (owner === this.owner) this.ownerGeneration += 1;
    const disposals = [...(this.pendingDisposals.get(owner) || [])]
      .map((session) => session.disposeAndWait());
    for (const session of this.sessions.values()) {
      if (session.owner !== owner) continue;
      this.sessions.delete(session.id);
      disposals.push(this.disposeSession(session, deferProcessDisposal));
    }
    return Promise.all(disposals).then((results) => {
      if (results.some((exited) => !exited)) {
        this.logger.error("[Terminal] A PTY did not exit before its window finished closing.");
      }
      const pending = this.pendingDisposals.get(owner);
      for (const session of [...(pending || [])]) pending?.delete(session);
      if (pending?.size === 0) this.pendingDisposals.delete(owner);
    });
  }

  closeAll(): void {
    for (const session of this.sessions.values()) this.removeSession(session);
  }

  private removeSession(session: TerminalSession): void {
    this.sessions.delete(session.id);
    this.trackDisposal(session);
    session.dispose();
  }

  private disposeSession(session: TerminalSession, deferProcessDisposal = false): Promise<boolean> {
    this.trackDisposal(session);
    if (deferProcessDisposal) {
      return new Promise((resolve) => {
        setImmediate(() => { void session.disposeAndWait().then(resolve); });
      });
    }
    return session.disposeAndWait();
  }

  private trackDisposal(session: TerminalSession): void {
    let pending = this.pendingDisposals.get(session.owner);
    if (!pending) {
      pending = new Set();
      this.pendingDisposals.set(session.owner, pending);
    }
    pending.add(session);
    void session.whenProcessExited().then(() => {
      pending?.delete(session);
      if (pending?.size === 0 && this.pendingDisposals.get(session.owner) === pending) {
        this.pendingDisposals.delete(session.owner);
      }
    });
  }

  private failure(code: string, message: string): TerminalCreateResult {
    return { success: false, error: { code, message } };
  }

  private actionFailure(code: string, message: string): TerminalActionResult {
    return { success: false, error: { code, message } };
  }
}
