import { spawn, type ChildProcess } from "node:child_process";
import { constants as fsConstants, promises as fs } from "node:fs";
import path from "node:path";
import type { PathAccess } from "./PathAccess";
import type { IpcHandlerRegistrar } from "./IpcRouter";
import { GitTaskQueue } from "./GitTaskQueue";
import { classifyGitFailure, killProcessTree, resolveGitExecutable } from "./GitProcess";
import { isValidGitBranchName } from "./GitBranchName";

const DEFAULT_TIMEOUT_MS = 15_000;
const VERSION_TIMEOUT_MS = 5_000;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_DIFF_OUTPUT_BYTES = 1024 * 1024;
const MAX_DIFF_FILE_BYTES = 1024 * 1024;
const MAX_UNTRACKED_PREVIEW_BYTES = 64 * 1024;
const MAX_COMMIT_MESSAGE_LENGTH = 10_000;
const MAX_DETAIL_LENGTH = 2_000;
const MAX_VERSION_BYTES = 4 * 1024 * 1024;
const MAX_CHECKOUT_CONFLICT_PATHS = 5;
const DEFAULT_LOG_LIMIT = 50;
const MAX_LOG_LIMIT = 200;
const MAX_COMMIT_FILES = 500;
const MAX_COMMIT_BODY_LENGTH = 2_000;
const MAX_DISCARD_ENTRIES = 1000;
const COMMIT_HASH_PATTERN = /^[0-9a-f]{4,64}$/i;
const DEFAULT_NETWORK_TIMEOUT_MS = 120_000;
const MAX_REMOTE_URL_LENGTH = 2048;
const NETWORK_DETAIL_LENGTH = 300;
const REMOTE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const NETWORK_PROGRESS_PATTERN = /^(?:remote:\s*)?([A-Z][A-Za-z ]*?):\s*(\d{1,3})%/;

export type GitErrorCode =
  | "GIT_NOT_FOUND"
  | "NOT_A_REPOSITORY"
  | "REPOSITORY_NOT_FOUND"
  | "PERMISSION_DENIED"
  | "INVALID_PATH"
  | "INVALID_ARGUMENT"
  | "EMPTY_COMMIT_MESSAGE"
  | "NOTHING_TO_COMMIT"
  | "GIT_IDENTITY_MISSING"
  | "GIT_HOOK_FAILED"
  | "GIT_COMMAND_FAILED"
  | "GIT_INDEX_LOCKED"
  | "GIT_OUTPUT_LIMIT"
  | "GIT_TIMEOUT"
  | "OPERATION_CANCELLED"
  | "CONFLICTED_CHANGES"
  | "NOTHING_TO_DISCARD"
  | "NO_OPERATION_IN_PROGRESS"
  | "NO_REMOTE"
  | "REMOTE_NOT_FOUND"
  | "REMOTE_EXISTS"
  | "NO_UPSTREAM"
  | "PUSH_REJECTED"
  | "AUTH_REQUIRED"
  | "PULL_CONFLICTS"
  | "PULL_STRATEGY_REQUIRED"
  | "CLONE_DESTINATION_EXISTS";

export interface GitFailure {
  success: false;
  code: GitErrorCode;
  error: string;
}

export type GitResult<T> = ({ success: true } & T) | GitFailure;

export interface GitRepositoryInfo {
  root: string;
  gitDir: string;
}

export interface GitStatusBranch {
  name: string | null;
  oid: string | null;
  detached: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
}

export interface GitStatusEntry {
  path: string;
  originalPath: string | null;
  index: string | null;
  worktree: string | null;
  conflicted: boolean;
  kind: "untracked" | "added" | "modified" | "deleted" | "renamed" | "copied" | "conflicted";
}

export interface GitStatus {
  branch: GitStatusBranch;
  hasCommits: boolean;
  entries: GitStatusEntry[];
  merging: boolean;
  rebasing: boolean;
}

export interface GitDiffSummaryEntry {
  path: string;
  originalPath: string | null;
  added: number | null;
  deleted: number | null;
  binary: boolean;
}

export interface GitDiff {
  path: string;
  staged: boolean;
  available: boolean;
  reason?: "untracked" | "binary" | "too-large" | "no-changes";
  patch?: string;
  preview?: string;
  added?: number | null;
  deleted?: number | null;
}

export interface GitFileVersions {
  path: string;
  staged: boolean;
  oldContent: string;
  newContent: string;
  binary: boolean;
  tooLarge: boolean;
  untracked: boolean;
  deleted: boolean;
}

export interface GitBranchInfo {
  name: string;
  current: boolean;
}

export interface GitLogEntry {
  hash: string;
  author: string;
  email: string;
  timestamp: number;
  subject: string;
  refs: string[];
}

export interface GitCommitFile {
  path: string;
  originalPath: string | null;
  status: "added" | "modified" | "deleted" | "renamed" | "copied";
}

export interface GitCommitDetail {
  hash: string;
  parents: string[];
  author: string;
  email: string;
  timestamp: number;
  subject: string;
  body: string;
  refs: string[];
}

export interface GitCommitInspection {
  commit: GitCommitDetail;
  files: GitCommitFile[];
  truncated: boolean;
}

export interface GitCommitComparison {
  base: string;
  target: string;
  files: GitCommitFile[];
  truncated: boolean;
}

export interface GitDiscardEntry {
  path: string;
  originalPath?: string | null;
  staged?: boolean;
  untracked?: boolean;
}

export interface GitRemoteInfo {
  name: string;
  fetchUrl: string;
  pushUrl: string | null;
}

export interface GitNetworkProgress {
  operation: "fetch" | "pull" | "push" | "clone";
  phase: string;
  percent: number;
}

export interface GitCloneOptions {
  url?: string;
  destination?: string;
  folderName?: string;
  branch?: string;
}

export interface GitFetchOptions {
  remote?: string;
  all?: boolean;
  tags?: boolean;
  prune?: boolean;
}

export interface GitPullOptions {
  remote?: string;
  branch?: string;
  rebase?: boolean;
}

export interface GitPushOptions {
  remote?: string;
  branch?: string;
  setUpstream?: boolean;
  forceWithLease?: boolean;
}

export interface GitNetworkCallbacks {
  onProgress?: (progress: GitNetworkProgress) => void;
  signal?: AbortSignal;
}

interface GitManagerOptions {
  getWorkspaceRoot: () => string | null | undefined;
  pathAccess?: Pick<PathAccess, "isAuthorized">;
  gitPath?: string;
  getGitPath?: () => string | null | undefined;
  getMainBranch?: () => string | null | undefined;
  timeoutMs?: number;
  networkTimeoutMs?: number;
  maxOutputBytes?: number;
  maxConcurrentCommands?: number;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

interface GitCommandOutput {
  code: number;
  stdout: Buffer;
  stderr: Buffer;
}

interface GitRunFailure {
  ok: false;
  failure: GitFailure;
  outputLimit: boolean;
  exitCode?: number;
  stderr?: string;
}

type GitRunOutcome = { ok: true; output: GitCommandOutput } | GitRunFailure;

interface GitRunOptions {
  cwd: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
  allowExitCodes?: readonly number[];
  literalPaths?: boolean;
  signal?: AbortSignal;
  onStderrLine?: (line: string) => void;
}

interface RepositoryContext {
  workspace: string;
  root: string;
}

function failure(code: GitErrorCode, error: string): GitFailure {
  return { success: false, code, error };
}

function parseCheckoutConflicts(detail: string): { untracked: boolean; paths: string[] } | null {
  const untracked = /untracked working tree files would be overwritten by checkout/i.test(detail);
  const modified = /local changes to the following files would be overwritten by checkout/i.test(detail);
  if (!untracked && !modified) return null;
  const paths: string[] = [];
  let collecting = false;
  for (const line of detail.split(/\r?\n/)) {
    if (/would be overwritten by checkout:/i.test(line)) {
      collecting = true;
      continue;
    }
    if (!collecting) continue;
    const trimmed = line.trim();
    if (!trimmed || /^(please|aborting)\b/i.test(trimmed)) break;
    paths.push(trimmed.replace(/^"(.*)"$/, "$1"));
  }
  return { untracked, paths };
}

function isNceStatePath(relativePath: string): boolean {
  const segments = relativePath.split(/[\\/]+/);
  return segments.length >= 2 &&
    segments[0] === ".nce" &&
    segments.every((segment) => Boolean(segment) && segment !== "." && segment !== "..");
}

function checkoutConflictFailure(detail: string): GitFailure | null {
  const conflict = parseCheckoutConflicts(detail);
  if (!conflict) return null;
  const shown = conflict.paths.slice(0, MAX_CHECKOUT_CONFLICT_PATHS);
  const list = shown.length
    ? ` ${shown.join(", ")}${conflict.paths.length > shown.length ? ", …" : ""}`
    : "";
  if (conflict.untracked)
    return failure(
      "GIT_COMMAND_FAILED",
      `Untracked files would be overwritten by checkout:${list}. Move or remove them before switching branches.`,
    );
  return failure(
    "GIT_COMMAND_FAILED",
    `Your local changes would be overwritten by checkout:${list}. Commit or stash them before switching branches.`,
  );
}

function validPathValue(value: unknown): value is string {
  return typeof value === "string" && Boolean(value.trim()) && !value.includes("\0");
}

function comparable(value: string, platform: NodeJS.Platform): string {
  const resolved = path.resolve(value);
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isInside(root: string, candidate: string, platform: NodeJS.Platform): boolean {
  const relative = path.relative(comparable(root, platform), comparable(candidate, platform));
  return relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function trimmedDetail(output: GitCommandOutput): string | undefined {
  const text = output.stderr.toString("utf8").trim() || output.stdout.toString("utf8").trim();
  return text ? redactCredentials(text).slice(0, MAX_DETAIL_LENGTH) : undefined;
}

/** Strip userinfo from URLs so tokens and passwords never reach logs or the UI. */
export function redactCredentials(text: string): string {
  return text
    .replace(/(https?:\/\/[^/\s:@]+):[^/\s@]+@/gi, "$1:<redacted>@")
    .replace(/(https?:\/\/)[^/\s:@]+@/gi, "$1<redacted>@");
}

function validRemoteUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const url = value.trim();
  if (!url || url.length > MAX_REMOTE_URL_LENGTH) return false;
  if (/[\u0000-\u001f\u007f]/.test(url) || url.startsWith("-")) return false;
  return /^(?:(?:https?|ssh|git|file):\/\/|[A-Za-z0-9._-]+@[A-Za-z0-9._-]+:|(?:[A-Za-z]:[\\/]|[\\/]|\.\/|\.\.\/))/.test(url);
}

function networkProgressParser(
  operation: GitNetworkProgress["operation"],
  onProgress?: (progress: GitNetworkProgress) => void,
): (line: string) => void {
  let lastPhase = "";
  let lastPercent = -1;
  return (line) => {
    if (!onProgress) return;
    const match = line.match(NETWORK_PROGRESS_PATTERN);
    if (!match) return;
    const phase = match[1].trim();
    const percent = Math.min(100, Number(match[2]));
    if (phase === lastPhase && percent === lastPercent) return;
    lastPhase = phase;
    lastPercent = percent;
    onProgress({ operation, phase, percent });
  };
}

/** Main-process Git integration for one NCE window. */
export class GitManager {
  private readonly getWorkspaceRoot: () => string | null | undefined;
  private readonly pathAccess?: Pick<PathAccess, "isAuthorized">;
  private readonly explicitGitPath?: string;
  private readonly getGitPath?: () => string | null | undefined;
  private readonly getMainBranch?: () => string | null | undefined;
  private readonly timeoutMs: number;
  private readonly networkTimeoutMs: number;
  private readonly maxOutputBytes: number;
  private readonly extraEnv?: NodeJS.ProcessEnv;
  private readonly platform: NodeJS.Platform;
  private readonly children = new Set<ChildProcess>();
  private readonly commandQueue: GitTaskQueue;
  private readonly mutationQueue = new GitTaskQueue(1);
  private readonly statusRequests = new Map<string, Promise<GitResult<{ status: GitStatus }>>>();
  private gitExecutable: Promise<string> | null = null;
  private gitExecutableSource = "";
  private disposed = false;
  private networkAbort: AbortController | null = null;

  constructor(options: GitManagerOptions) {
    this.getWorkspaceRoot = options.getWorkspaceRoot;
    this.pathAccess = options.pathAccess;
    this.explicitGitPath = options.gitPath || undefined;
    this.getGitPath = options.getGitPath;
    this.getMainBranch = options.getMainBranch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.networkTimeoutMs = options.networkTimeoutMs ?? DEFAULT_NETWORK_TIMEOUT_MS;
    this.maxOutputBytes = options.maxOutputBytes ?? MAX_OUTPUT_BYTES;
    this.extraEnv = options.env;
    this.platform = options.platform ?? process.platform;
    this.commandQueue = new GitTaskQueue(options.maxConcurrentCommands ?? 2);
  }

  handleIPC(ipc: IpcHandlerRegistrar): void {
    ipc.handle("Git:isAvailable", async () => this.isGitAvailable());
    ipc.handle("Git:version", async () => this.getGitVersion());
    ipc.handle("Git:init", async () => this.initializeRepository());
    ipc.handle("Git:repository", async () => this.getRepository());
    ipc.handle("Git:isRepository", async () => this.isRepository());
    ipc.handle("Git:repositoryRoot", async () => this.getRepositoryRoot());
    ipc.handle("Git:status", async () => this.getStatus());
    ipc.handle("Git:diff", async (_event, filePath, options) =>
      this.getDiff(filePath, { staged: options?.staged === true }));
    ipc.handle("Git:fileVersions", async (_event, filePath, options) =>
      this.getFileVersions(filePath, {
        staged: options?.staged === true,
        originalPath: options?.originalPath,
      }));
    ipc.handle("Git:diffSummary", async (_event, options) =>
      this.getDiffSummary({ staged: options?.staged === true }));
    ipc.handle("Git:stage", async (_event, filePath) => this.stageFile(filePath));
    ipc.handle("Git:stageAll", async () => this.stageAll());
    ipc.handle("Git:unstage", async (_event, filePath) => this.unstageFile(filePath));
    ipc.handle("Git:unstageAll", async () => this.unstageAll());
    ipc.handle("Git:commit", async (_event, message) => this.commit(message));
    ipc.handle("Git:discardChanges", async (_event, entries) =>
      this.discardChanges(entries));
    ipc.handle("Git:abortOperation", async (_event, operation) =>
      this.abortOperation(operation));
    ipc.handle("Git:branches", async () => this.getBranches());
    ipc.handle("Git:currentBranch", async () => this.getCurrentBranch());
    ipc.handle("Git:switchBranch", async (_event, name) => this.switchBranch(name));
    ipc.handle("Git:createBranch", async (_event, name) => this.createBranch(name));
    ipc.handle("Git:log", async (_event, options) =>
      this.getLog({ limit: options?.limit, skip: options?.skip }));
    ipc.handle("Git:commitDetail", async (_event, hash) => this.getCommit(hash));
    ipc.handle("Git:commitFileVersions", async (_event, hash, filePath, options) =>
      this.getCommitFileVersions(hash, filePath, {
        baseHash: options?.baseHash,
        originalPath: options?.originalPath,
      }));
    ipc.handle("Git:compareCommits", async (_event, base, target) =>
      this.compareCommits(base, target));
    ipc.handle("Git:remotes", async () => this.getRemotes());
    ipc.handle("Git:addRemote", async (_event, name, url) => this.addRemote(name, url));
    ipc.handle("Git:setRemoteUrl", async (_event, name, url, options) =>
      this.setRemoteUrl(name, url, options?.push === true));
    ipc.handle("Git:removeRemote", async (_event, name) => this.removeRemote(name));
    ipc.handle("Git:fetch", async (event, options) =>
      this.fetch(options, { onProgress: this.networkProgressSender(event) }));
    ipc.handle("Git:pull", async (event, options) =>
      this.pull(options, { onProgress: this.networkProgressSender(event) }));
    ipc.handle("Git:push", async (event, options) =>
      this.push(options, { onProgress: this.networkProgressSender(event) }));
    ipc.handle("Git:clone", async (event, options) =>
      this.clone(options, { onProgress: this.networkProgressSender(event) }));
    ipc.handle("Git:cancelNetworkOperation", async () => this.cancelNetworkOperation());
  }

  private networkProgressSender(event: { sender: { isDestroyed(): boolean; send(channel: string, payload: unknown): void } }) {
    const sender = event.sender;
    return (progress: GitNetworkProgress) => {
      if (!sender.isDestroyed()) sender.send("Git:networkProgress", progress);
    };
  }

  dispose(): void {
    this.disposed = true;
    for (const child of this.children) killProcessTree(child, "SIGKILL", this.platform);
    this.children.clear();
  }

  async isGitAvailable(): Promise<boolean> {
    const result = await this.runGit(["--version"], {
      cwd: process.cwd(),
      timeoutMs: Math.min(VERSION_TIMEOUT_MS, this.timeoutMs),
    });
    return result.ok && result.output.code === 0;
  }

  async getGitVersion(): Promise<GitResult<{ version: string }>> {
    const result = await this.runGit(["--version"], {
      cwd: process.cwd(),
      timeoutMs: Math.min(VERSION_TIMEOUT_MS, this.timeoutMs),
    });
    if (!result.ok) return result.failure;
    const match = result.output.stdout.toString("utf8").match(/git version (\S+)/i);
    if (!match) return failure("GIT_COMMAND_FAILED", "Unable to read the Git version.");
    return { success: true, version: match[1] };
  }

  async getRepository(): Promise<GitResult<{ repository: GitRepositoryInfo }>> {
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    const gitDir = await this.runGit(["rev-parse", "--absolute-git-dir"], {
      cwd: context.root,
    });
    if (!gitDir.ok) return gitDir.failure;
    return {
      success: true,
      repository: {
        root: context.root,
        gitDir: gitDir.output.stdout.toString("utf8").trim(),
      },
    };
  }

  async isRepository(): Promise<boolean> {
    const context = await this.resolveContext();
    return !("failure" in context);
  }

  initializeRepository(): Promise<GitResult<{ root: string }>> {
    return this.mutationQueue.run(() => this.initializeRepositoryNow());
  }

  private async initializeRepositoryNow(): Promise<GitResult<{ root: string }>> {
    const workspace = await this.resolveWorkspace();
    if ("failure" in workspace) return workspace.failure;
    const result = await this.runGit(["init", "-q"], { cwd: workspace.workspace });
    if (!result.ok) return result.failure;
    const configuredBranch = this.getMainBranch?.();
    const mainBranch = isValidGitBranchName(configuredBranch)
      ? configuredBranch.trim()
      : "main";
    const branch = await this.runGit(
      ["symbolic-ref", "HEAD", `refs/heads/${mainBranch}`],
      { cwd: workspace.workspace },
    );
    if (!branch.ok) return branch.failure;
    return { success: true, root: workspace.workspace };
  }

  async getRepositoryRoot(): Promise<GitResult<{ root: string }>> {
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    return { success: true, root: context.root };
  }

  getStatus(): Promise<GitResult<{ status: GitStatus }>> {
    const key = this.getWorkspaceRoot() || "";
    const existing = this.statusRequests.get(key);
    if (existing) return existing;
    let request: Promise<GitResult<{ status: GitStatus }>>;
    request = this.getStatusNow().finally(() => {
      if (this.statusRequests.get(key) === request)
        this.statusRequests.delete(key);
    });
    this.statusRequests.set(key, request);
    return request;
  }

  private async getStatusNow(): Promise<GitResult<{ status: GitStatus }>> {
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    // NCE's own workspace state must never appear as user changes.
    const result = await this.runGit(
      [
        "status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all",
        "--", ...this.scopePathspecs(context),
      ],
      { cwd: context.root },
    );
    if (!result.ok) return result.failure;
    let status: GitStatus;
    try {
      status = this.parseStatus(result.output.stdout);
    } catch (error: any) {
      return failure("GIT_COMMAND_FAILED", "Unable to parse the Git status output.");
    }
    const state = await this.readOperationState(context.root);
    return { success: true, status: { ...status, ...state } };
  }

  async getDiff(
    filePath: unknown,
    options: { staged?: boolean } = {},
  ): Promise<GitResult<GitDiff>> {
    const staged = options.staged === true;
    const target = await this.resolveFile(filePath);
    if ("failure" in target) return target.failure;
    const { root, relativePath, absolutePath } = target;
    const summary = await this.getFileNumstat(root, relativePath, staged);
    if ("failure" in summary) return summary.failure;
    if (summary.untracked) {
      if (staged)
        return { success: true, path: relativePath, staged, available: false, reason: "no-changes" };
      const preview = await this.readUntrackedPreview(absolutePath);
      if (preview.binary)
        return {
          success: true,
          path: relativePath,
          staged,
          available: false,
          reason: "binary",
        };
      return {
        success: true,
        path: relativePath,
        staged,
        available: false,
        reason: "untracked",
        preview: preview.text,
      };
    }
    if (summary.binary)
      return {
        success: true,
        path: relativePath,
        staged,
        available: false,
        reason: "binary",
        added: null,
        deleted: null,
      };
    if (!summary.found)
      return { success: true, path: relativePath, staged, available: false, reason: "no-changes" };
    const stats = await fs.stat(absolutePath).catch(() => null);
    if (stats?.isFile() && stats.size > MAX_DIFF_FILE_BYTES)
      return {
        success: true,
        path: relativePath,
        staged,
        available: false,
        reason: "too-large",
        added: summary.added,
        deleted: summary.deleted,
      };
    const patch = await this.runGit(
      [
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        ...(staged ? ["--cached"] : []),
        "--",
        relativePath,
      ],
      {
        cwd: root,
        maxOutputBytes: MAX_DIFF_OUTPUT_BYTES,
        literalPaths: true,
      },
    );
    if (!patch.ok) {
      if (patch.outputLimit)
        return {
          success: true,
          path: relativePath,
          staged,
          available: false,
          reason: "too-large",
          added: summary.added,
          deleted: summary.deleted,
        };
      return patch.failure;
    }
    const text = patch.output.stdout.toString("utf8");
    if (!text.trim())
      return { success: true, path: relativePath, staged, available: false, reason: "no-changes" };
    return {
      success: true,
      path: relativePath,
      staged,
      available: true,
      patch: text,
      added: summary.added,
      deleted: summary.deleted,
    };
  }

  async getFileVersions(
    filePath: unknown,
    options: { staged?: boolean; originalPath?: unknown } = {},
  ): Promise<GitResult<GitFileVersions>> {
    const staged = options.staged === true;
    const target = await this.resolveFile(filePath);
    if ("failure" in target) return target.failure;
    const { root, relativePath, absolutePath } = target;
    const originalPath = this.sanitizeRepositoryPath(options.originalPath);
    if (options.originalPath != null && !originalPath)
      return failure("INVALID_PATH", "The original file path is invalid.");
    if (originalPath) {
      const originalAbsolute = path.resolve(root, originalPath);
      if (!isInside(target.workspace, originalAbsolute, this.platform))
        return failure("INVALID_PATH", "The original file must remain inside the authorized workspace.");
    }
    const tracked = await this.runGit(
      ["ls-files", "-z", "--", relativePath],
      { cwd: root, literalPaths: true },
    );
    if (!tracked.ok) return tracked.failure;
    const isTracked = tracked.output.stdout.length > 0;
    const empty = { content: "", binary: false, tooLarge: false, missing: false };
    let oldVersion = empty;
    let newVersion = empty;
    let untracked = false;
    let deleted = false;
    if (staged) {
      const reference = await this.readBlobVersion(root, `HEAD:${originalPath || relativePath}`);
      if ("failure" in reference) return reference.failure;
      oldVersion = reference;
      if (isTracked) {
        const index = await this.readBlobVersion(root, `:${relativePath}`);
        if ("failure" in index) return index.failure;
        newVersion = index;
        deleted = index.missing;
      } else {
        untracked = true;
      }
    } else {
      const working = await this.readWorkingVersion(absolutePath);
      if ("failure" in working) return working.failure;
      newVersion = working;
      deleted = working.missing;
      if (isTracked) {
        const index = await this.readBlobVersion(root, `:${relativePath}`);
        if ("failure" in index) return index.failure;
        oldVersion = index;
      } else {
        untracked = true;
      }
    }
    const binary = oldVersion.binary || newVersion.binary;
    const tooLarge = oldVersion.tooLarge || newVersion.tooLarge;
    return {
      success: true,
      path: relativePath,
      staged,
      oldContent: binary || tooLarge ? "" : oldVersion.content,
      newContent: binary || tooLarge ? "" : newVersion.content,
      binary,
      tooLarge,
      untracked,
      deleted,
    };
  }

  private sanitizeRepositoryPath(value: unknown): string | null {
    if (typeof value !== "string" || !value || value.includes("\0")) return null;
    if (value.startsWith("/") || /^[a-zA-Z]:/.test(value)) return null;
    const segments = value.split("/");
    if (segments.some((segment) => !segment || segment === "." || segment === ".."))
      return null;
    if (segments.some((segment) => this.isNceStateSegment(segment)))
      return null;
    return segments.join("/");
  }

  private isNceStateSegment(segment: string): boolean {
    return this.platform === "win32"
      ? segment.toLowerCase() === ".nce"
      : segment === ".nce";
  }

  private async readBlobVersion(
    root: string,
    spec: string,
  ): Promise<{ content: string; binary: boolean; tooLarge: boolean; missing: boolean } | { failure: GitFailure }> {
    const result = await this.runGit(
      ["show", spec],
      { cwd: root, maxOutputBytes: MAX_VERSION_BYTES + 1, allowExitCodes: [0, 128] },
    );
    if (!result.ok) return { failure: result.failure };
    if (result.output.code !== 0)
      return { content: "", binary: false, tooLarge: false, missing: true };
    return this.decodeVersion(result.output.stdout);
  }

  private async readWorkingVersion(
    absolutePath: string,
  ): Promise<{ content: string; binary: boolean; tooLarge: boolean; missing: boolean } | { failure: GitFailure }> {
    const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
    let handle: Awaited<ReturnType<typeof fs.open>> | null = null;
    try {
      handle = await fs.open(absolutePath, flags);
      const stats = await handle.stat();
      if (!stats.isFile()) return { content: "", binary: false, tooLarge: false, missing: true };
      if (stats.size > MAX_VERSION_BYTES)
        return { content: "", binary: false, tooLarge: true, missing: false };
      return this.decodeVersion(await handle.readFile());
    } catch (error: any) {
      if (error?.code === "ENOENT")
        return { content: "", binary: false, tooLarge: false, missing: true };
      if (error?.code === "ELOOP")
        return { failure: failure("INVALID_PATH", "The file changed into a symbolic link.") };
      if (error?.code === "EACCES" || error?.code === "EPERM")
        return { failure: failure("PERMISSION_DENIED", "The file cannot be read.") };
      return { failure: failure("GIT_COMMAND_FAILED", "The file cannot be read.") };
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  private decodeVersion(buffer: Buffer): {
    content: string;
    binary: boolean;
    tooLarge: boolean;
    missing: boolean;
  } {
    if (buffer.length > MAX_VERSION_BYTES)
      return { content: "", binary: false, tooLarge: true, missing: false };
    const binary = buffer.includes(0);
    return {
      content: binary ? "" : buffer.toString("utf8"),
      binary,
      tooLarge: false,
      missing: false,
    };
  }

  async getDiffSummary(
    options: { staged?: boolean } = {},
  ): Promise<GitResult<{ staged: boolean; files: GitDiffSummaryEntry[] }>> {
    const staged = options.staged === true;
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    const result = await this.runGit(
      [
        "diff", "--numstat", "-z", ...(staged ? ["--cached"] : []),
        "--", ...this.scopePathspecs(context),
      ],
      { cwd: context.root, maxOutputBytes: MAX_DIFF_OUTPUT_BYTES },
    );
    if (!result.ok) return result.failure;
    try {
      return {
        success: true,
        staged,
        files: this.parseNumstat(result.output.stdout),
      };
    } catch (error: any) {
      return failure("GIT_COMMAND_FAILED", "Unable to parse the Git diff summary.");
    }
  }

  stageAll(): Promise<GitResult<{ staged: true }>> {
    return this.mutationQueue.run(() => this.stageAllNow());
  }

  private async stageAllNow(): Promise<GitResult<{ staged: true }>> {
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    const result = await this.runGit(
      ["add", "-A", "--", ...this.scopePathspecs(context)],
      { cwd: context.root },
    );
    if (!result.ok) return result.failure;
    return { success: true, staged: true };
  }

  stageFile(filePath: unknown): Promise<GitResult<{ path: string }>> {
    return this.mutationQueue.run(() => this.stageFileNow(filePath));
  }

  private async stageFileNow(filePath: unknown): Promise<GitResult<{ path: string }>> {
    const target = await this.resolveFile(filePath);
    if ("failure" in target) return target.failure;
    const result = await this.runGit(
      ["add", "--", target.relativePath],
      { cwd: target.root, literalPaths: true },
    );
    if (!result.ok) return result.failure;
    return { success: true, path: target.relativePath };
  }

  unstageFile(filePath: unknown): Promise<GitResult<{ path: string }>> {
    return this.mutationQueue.run(() => this.unstageFileNow(filePath));
  }

  private async unstageFileNow(filePath: unknown): Promise<GitResult<{ path: string }>> {
    const target = await this.resolveFile(filePath);
    if ("failure" in target) return target.failure;
    const head = await this.hasHeadCommit(target.root);
    if ("failure" in head) return head.failure;
    if (!head.found) {
      const staged = await this.runGit(
        ["ls-files", "-z", "--", target.relativePath],
        { cwd: target.root, literalPaths: true },
      );
      if (!staged.ok) return staged.failure;
      if (!staged.output.stdout.length)
        return failure("NOTHING_TO_COMMIT", "This file has no staged changes.");
      const removed = await this.runGit(
        ["rm", "--cached", "-q", "--", target.relativePath],
        { cwd: target.root, literalPaths: true },
      );
      if (!removed.ok) return removed.failure;
      return { success: true, path: target.relativePath };
    }
    const result = await this.runGit(
      ["reset", "-q", "--", target.relativePath],
      { cwd: target.root, literalPaths: true },
    );
    if (!result.ok) return result.failure;
    return { success: true, path: target.relativePath };
  }

  unstageAll(): Promise<GitResult<{ unstaged: true }>> {
    return this.mutationQueue.run(() => this.unstageAllNow());
  }

  private async unstageAllNow(): Promise<GitResult<{ unstaged: true }>> {
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    const pathspecs = this.scopePathspecs(context);
    const head = await this.hasHeadCommit(context.root);
    if ("failure" in head) return head.failure;
    if (!head.found) {
      const staged = await this.runGit(
        ["ls-files", "-z", "--", ...pathspecs],
        { cwd: context.root },
      );
      if (!staged.ok) return staged.failure;
      if (!staged.output.stdout.length)
        return failure("NOTHING_TO_COMMIT", "There are no staged changes to unstage.");
      const removed = await this.runGit(
        ["rm", "--cached", "-q", "-r", "--", ...pathspecs],
        { cwd: context.root },
      );
      if (!removed.ok) return removed.failure;
      return { success: true, unstaged: true };
    }
    const staged = await this.runGit(
      ["diff", "--cached", "--quiet", "--", ...pathspecs],
      { cwd: context.root, allowExitCodes: [0, 1] },
    );
    if (!staged.ok) return staged.failure;
    if (staged.output.code === 0)
      return failure("NOTHING_TO_COMMIT", "There are no staged changes to unstage.");
    const result = await this.runGit(
      ["reset", "-q", "--", ...pathspecs],
      { cwd: context.root },
    );
    if (!result.ok) return result.failure;
    return { success: true, unstaged: true };
  }

  commit(message: unknown): Promise<GitResult<{ hash: string; summary: string }>> {
    return this.mutationQueue.run(() => this.commitNow(message));
  }

  private async commitNow(message: unknown): Promise<GitResult<{ hash: string; summary: string }>> {
    if (typeof message !== "string")
      return failure("INVALID_ARGUMENT", "The commit message must be a string.");
    if (!validPathValue(message))
      return failure("EMPTY_COMMIT_MESSAGE", "A commit message is required.");
    if (message.length > MAX_COMMIT_MESSAGE_LENGTH)
      return failure("INVALID_ARGUMENT", "The commit message is too long.");
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    const pathspecs = this.scopePathspecs(context);
    const staged = await this.runGit(
      ["diff", "--cached", "--quiet", "--", ...pathspecs],
      { cwd: context.root, allowExitCodes: [0, 1] },
    );
    if (!staged.ok) return staged.failure;
    if (staged.output.code === 0)
      return failure("NOTHING_TO_COMMIT", "There are no staged changes to commit.");
    const result = await this.runGit(
      ["commit", "-m", message, "--", ...pathspecs],
      { cwd: context.root },
    );
    if (!result.ok) {
      const stderr = result.stderr || "";
      if (/Please tell me who you are|auto-detect email address|empty ident name/i.test(stderr))
        return failure("GIT_IDENTITY_MISSING", "Git needs an author name and email before it can commit.");
      if (result.exitCode === 1 || /hook/i.test(stderr))
        return failure("GIT_HOOK_FAILED", "A Git hook rejected the commit.");
      return result.failure;
    }
    const head = await this.runGit(["rev-parse", "HEAD"], { cwd: context.root });
    if (!head.ok) return head.failure;
    const subject = await this.runGit(
      ["log", "-1", "--format=%s"],
      { cwd: context.root },
    );
    return {
      success: true,
      hash: head.output.stdout.toString("utf8").trim(),
      summary: subject.ok ? subject.output.stdout.toString("utf8").trim() : "",
    };
  }

  discardChanges(entries: unknown): Promise<GitResult<{ discarded: string[] }>> {
    return this.mutationQueue.run(() => this.discardChangesNow(entries));
  }

  private async discardChangesNow(entries: unknown): Promise<GitResult<{ discarded: string[] }>> {
    if (!Array.isArray(entries) || entries.length === 0)
      return failure("INVALID_ARGUMENT", "At least one change to discard is required.");
    if (entries.length > MAX_DISCARD_ENTRIES)
      return failure("INVALID_ARGUMENT", "Too many changes to discard at once.");
    const requests: {
      path: string; originalPath: string | null; staged: boolean; untracked: boolean;
    }[] = [];
    const seen = new Set<string>();
    for (const entry of entries) {
      if (!entry || typeof entry !== "object")
        return failure("INVALID_ARGUMENT", "Each discard entry must be an object.");
      const record = entry as GitDiscardEntry;
      const relativePath = this.sanitizeRepositoryPath(record.path);
      if (!relativePath)
        return failure("INVALID_PATH", "A valid repository file path is required.");
      const originalPath = record.originalPath == null
        ? null
        : this.sanitizeRepositoryPath(record.originalPath);
      if (record.originalPath != null && !originalPath)
        return failure("INVALID_PATH", "The original file path is invalid.");
      const staged = record.staged === true;
      const untracked = record.untracked === true;
      if (staged && untracked)
        return failure("INVALID_ARGUMENT", "A change cannot be staged and untracked.");
      const key = `${untracked ? "u" : staged ? "s" : "w"}:${relativePath}`;
      if (seen.has(key)) continue;
      seen.add(key);
      requests.push({ path: relativePath, originalPath, staged, untracked });
    }
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    // Re-read the live status so only changes that still exist are discarded.
    const live = await this.runGit(
      [
        "status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all",
        "--", ...this.scopePathspecs(context),
      ],
      { cwd: context.root },
    );
    if (!live.ok) return live.failure;
    let status: GitStatus;
    try {
      status = this.parseStatus(live.output.stdout);
    } catch {
      return failure("GIT_COMMAND_FAILED", "Unable to parse the Git status output.");
    }
    const byPath = new Map(status.entries.map((entry) => [entry.path, entry]));
    const stagedPaths: string[] = [];
    const worktreePaths: string[] = [];
    const untrackedPaths: string[] = [];
    const discarded: string[] = [];
    for (const request of requests) {
      const entry = byPath.get(request.path);
      if (!entry) {
        if (request.untracked) {
          const stats = await fs.lstat(path.join(context.root, request.path)).catch(() => null);
          if (stats?.isDirectory())
            return failure("INVALID_PATH", "Folders cannot be discarded from Source Control.");
        }
        continue;
      }
      if (entry.conflicted)
        return failure(
          "CONFLICTED_CHANGES",
          "Conflicted files must be resolved, or the merge/rebase aborted, before discarding.",
        );
      if (request.untracked) {
        if (entry.worktree !== "?") continue;
        untrackedPaths.push(request.path);
      } else if (request.staged) {
        if (!entry.index) continue;
        stagedPaths.push(request.path);
        if (entry.originalPath) stagedPaths.push(entry.originalPath);
      } else {
        if (!entry.worktree || entry.worktree === "?") continue;
        worktreePaths.push(request.path);
        if (entry.originalPath) worktreePaths.push(entry.originalPath);
      }
      discarded.push(request.path);
    }
    if (discarded.length === 0)
      return failure("NOTHING_TO_DISCARD", "None of the requested changes still exist.");
    const head = await this.hasHeadCommit(context.root);
    if ("failure" in head) return head.failure;
    if (stagedPaths.length > 0) {
      if (head.found) {
        const restored = await this.runGit(
          ["restore", "--staged", "--worktree", "--source=HEAD", "--", ...stagedPaths],
          { cwd: context.root, literalPaths: true },
        );
        if (!restored.ok) return restored.failure;
      } else {
        const removed = await this.runGit(
          ["rm", "--cached", "-q", "--", ...stagedPaths],
          { cwd: context.root, literalPaths: true },
        );
        if (!removed.ok) return removed.failure;
        for (const relativePath of stagedPaths) {
          const deleted = await this.deleteUntrackedFile(context.root, relativePath);
          if (deleted) return deleted;
        }
      }
    }
    if (worktreePaths.length > 0) {
      const restored = await this.runGit(
        ["restore", "--worktree", "--", ...worktreePaths],
        { cwd: context.root, literalPaths: true },
      );
      if (!restored.ok) return restored.failure;
    }
    for (const relativePath of untrackedPaths) {
      const deleted = await this.deleteUntrackedFile(context.root, relativePath);
      if (deleted) return deleted;
    }
    return { success: true, discarded };
  }

  // Untracked paths are removed without Git: lstat first so a symbolic link is
  // unlinked itself and never followed, and directories are always refused.
  private async deleteUntrackedFile(root: string, relativePath: string): Promise<GitFailure | null> {
    const absolutePath = path.join(root, relativePath);
    if (!isInside(root, absolutePath, this.platform))
      return failure("INVALID_PATH", "The file must remain inside the authorized workspace.");
    let parentReal: string;
    try {
      parentReal = await fs.realpath(path.dirname(absolutePath));
    } catch {
      return null;
    }
    if (!isInside(root, parentReal, this.platform))
      return failure("INVALID_PATH", "The file must remain inside the authorized workspace.");
    let stats: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      stats = await fs.lstat(absolutePath);
    } catch (error: any) {
      if (error?.code === "ENOENT") return null;
      if (error?.code === "EACCES" || error?.code === "EPERM")
        return failure("PERMISSION_DENIED", "The file cannot be removed.");
      return failure("GIT_COMMAND_FAILED", "The file cannot be removed.");
    }
    if (stats.isDirectory())
      return failure("INVALID_PATH", "Folders cannot be discarded from Source Control.");
    if (!stats.isFile() && !stats.isSymbolicLink())
      return failure("INVALID_PATH", "Only regular files and symbolic links can be discarded.");
    try {
      await fs.unlink(absolutePath);
    } catch (error: any) {
      if (error?.code === "ENOENT") return null;
      if (error?.code === "EACCES" || error?.code === "EPERM")
        return failure("PERMISSION_DENIED", "The file cannot be removed.");
      return failure("GIT_COMMAND_FAILED", "The file cannot be removed.");
    }
    return null;
  }

  abortOperation(operation: unknown): Promise<GitResult<{ aborted: "merge" | "rebase" }>> {
    return this.mutationQueue.run(() => this.abortOperationNow(operation));
  }

  private async abortOperationNow(operation: unknown): Promise<GitResult<{ aborted: "merge" | "rebase" }>> {
    if (operation !== "merge" && operation !== "rebase")
      return failure("INVALID_ARGUMENT", "Only a merge or a rebase can be aborted.");
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    const state = await this.readOperationState(context.root);
    const active = operation === "merge" ? state.merging : state.rebasing;
    if (!active) {
      const other = operation === "merge" ? state.rebasing : state.merging;
      return failure(
        "NO_OPERATION_IN_PROGRESS",
        other
          ? `A ${operation === "merge" ? "rebase" : "merge"} is in progress, not a ${operation}.`
          : `No ${operation} is in progress.`,
      );
    }
    const result = await this.runGit([operation, "--abort"], { cwd: context.root });
    if (!result.ok) return result.failure;
    return { success: true, aborted: operation };
  }

  async getRemotes(): Promise<GitResult<{ remotes: GitRemoteInfo[]; defaultRemote: string | null }>> {
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    const remotes = await this.readRemotes(context.root);
    if ("failure" in remotes) return remotes.failure;
    const defaultRemote = await this.resolveDefaultRemote(context.root, remotes.remotes);
    return { success: true, remotes: remotes.remotes, defaultRemote };
  }

  addRemote(name: unknown, url: unknown): Promise<GitResult<{ remote: string }>> {
    return this.mutationQueue.run(() => this.addRemoteNow(name, url));
  }

  private async addRemoteNow(name: unknown, url: unknown): Promise<GitResult<{ remote: string }>> {
    if (typeof name !== "string" || !REMOTE_NAME_PATTERN.test(name))
      return failure("INVALID_ARGUMENT", "The remote name may only contain letters, digits, dots, dashes and underscores.");
    if (!validRemoteUrl(url))
      return failure("INVALID_ARGUMENT", "A valid remote URL is required (HTTPS, SSH, or a local path).");
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    const remotes = await this.readRemotes(context.root);
    if ("failure" in remotes) return remotes.failure;
    if (remotes.remotes.some((remote) => remote.name === name))
      return failure("REMOTE_EXISTS", `The remote "${name}" already exists.`);
    const result = await this.runGit(["remote", "add", name, url.trim()], { cwd: context.root });
    if (!result.ok) return result.failure;
    return { success: true, remote: name };
  }

  setRemoteUrl(name: unknown, url: unknown, push = false): Promise<GitResult<{ remote: string }>> {
    return this.mutationQueue.run(() => this.setRemoteUrlNow(name, url, push));
  }

  private async setRemoteUrlNow(name: unknown, url: unknown, push: boolean): Promise<GitResult<{ remote: string }>> {
    if (typeof name !== "string" || !REMOTE_NAME_PATTERN.test(name))
      return failure("INVALID_ARGUMENT", "A valid remote name is required.");
    if (!validRemoteUrl(url))
      return failure("INVALID_ARGUMENT", "A valid remote URL is required (HTTPS, SSH, or a local path).");
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    const remotes = await this.readRemotes(context.root);
    if ("failure" in remotes) return remotes.failure;
    if (!remotes.remotes.some((remote) => remote.name === name))
      return failure("REMOTE_NOT_FOUND", `The remote "${name}" does not exist.`);
    const args = ["remote", "set-url"];
    if (push) args.push("--push");
    args.push(name, url.trim());
    const result = await this.runGit(args, { cwd: context.root });
    if (!result.ok) return result.failure;
    return { success: true, remote: name };
  }

  removeRemote(name: unknown): Promise<GitResult<{ remote: string }>> {
    return this.mutationQueue.run(() => this.removeRemoteNow(name));
  }

  private async removeRemoteNow(name: unknown): Promise<GitResult<{ remote: string }>> {
    if (typeof name !== "string" || !REMOTE_NAME_PATTERN.test(name))
      return failure("INVALID_ARGUMENT", "A valid remote name is required.");
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    const remotes = await this.readRemotes(context.root);
    if ("failure" in remotes) return remotes.failure;
    if (!remotes.remotes.some((remote) => remote.name === name))
      return failure("REMOTE_NOT_FOUND", `The remote "${name}" does not exist.`);
    const result = await this.runGit(["remote", "remove", name], { cwd: context.root });
    if (!result.ok) return result.failure;
    return { success: true, remote: name };
  }

  fetch(
    options: GitFetchOptions = {},
    callbacks: GitNetworkCallbacks = {},
  ): Promise<GitResult<{ remote: string | null; all: boolean }>> {
    return this.mutationQueue.run(() => this.fetchNow(options, callbacks));
  }

  private async fetchNow(
    options: GitFetchOptions,
    callbacks: GitNetworkCallbacks,
  ): Promise<GitResult<{ remote: string | null; all: boolean }>> {
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    const settings = options && typeof options === "object" ? options : {};
    const all = settings.all === true;
    const remotes = await this.readRemotes(context.root);
    if ("failure" in remotes) return remotes.failure;
    if (remotes.remotes.length === 0)
      return failure("NO_REMOTE", "This repository has no remotes. Add one first.");
    let remoteName: string | null = null;
    if (!all) {
      const requested = typeof settings.remote === "string" ? settings.remote.trim() : "";
      if (requested) {
        if (!remotes.remotes.some((remote) => remote.name === requested))
          return failure("REMOTE_NOT_FOUND", `The remote "${requested}" does not exist.`);
        remoteName = requested;
      } else {
        remoteName = await this.resolveDefaultRemote(context.root, remotes.remotes);
        if (!remoteName)
          return failure("NO_REMOTE", "Several remotes are configured. Choose which one to fetch from.");
      }
    }
    const args = ["fetch", "--progress"];
    if (settings.tags === true) args.push("--tags");
    if (settings.prune === true) args.push("--prune");
    if (all) args.push("--all");
    else args.push(remoteName!);
    const result = await this.runNetworkOperation("fetch", args, context.root, callbacks);
    if (!result.ok) return this.classifyNetworkFailure(result, "fetch");
    return { success: true, remote: remoteName, all };
  }

  pull(
    options: GitPullOptions = {},
    callbacks: GitNetworkCallbacks = {},
  ): Promise<GitResult<{ summary: string; alreadyUpToDate: boolean }>> {
    return this.mutationQueue.run(() => this.pullNow(options, callbacks));
  }

  private async pullNow(
    options: GitPullOptions,
    callbacks: GitNetworkCallbacks,
  ): Promise<GitResult<{ summary: string; alreadyUpToDate: boolean }>> {
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    const settings = options && typeof options === "object" ? options : {};
    const remote = typeof settings.remote === "string" ? settings.remote.trim() : "";
    const branch = typeof settings.branch === "string" ? settings.branch.trim() : "";
    if (branch && !remote)
      return failure("INVALID_ARGUMENT", "A remote is required when a branch is specified.");
    if (remote && !REMOTE_NAME_PATTERN.test(remote))
      return failure("INVALID_ARGUMENT", "A valid remote name is required.");
    if (branch && !isValidGitBranchName(branch))
      return failure("INVALID_ARGUMENT", "A valid branch name is required.");
    if (remote) {
      const remotes = await this.readRemotes(context.root);
      if ("failure" in remotes) return remotes.failure;
      if (!remotes.remotes.some((entry) => entry.name === remote))
        return failure("REMOTE_NOT_FOUND", `The remote "${remote}" does not exist.`);
    }
    const args = ["pull", "--progress"];
    // Without an explicit choice Git's pull.rebase configuration decides the strategy.
    if (settings.rebase === true) args.push("--rebase");
    else if (settings.rebase === false) args.push("--no-rebase");
    if (remote) {
      args.push(remote);
      if (branch) args.push(branch);
    }
    const result = await this.runNetworkOperation("pull", args, context.root, callbacks);
    if (!result.ok) {
      const state = await this.readOperationState(context.root);
      if (state.merging || state.rebasing) {
        return failure(
          "PULL_CONFLICTS",
          "The pull stopped with conflicts. Resolve them, or abort the operation from Source Control.",
        );
      }
      return this.classifyNetworkFailure(result, "pull");
    }
    const summary = result.output.stdout.toString("utf8").trim();
    return {
      success: true,
      summary: redactCredentials(summary).slice(0, MAX_DETAIL_LENGTH),
      alreadyUpToDate: /already up to date/i.test(summary),
    };
  }

  push(
    options: GitPushOptions = {},
    callbacks: GitNetworkCallbacks = {},
  ): Promise<GitResult<{ remote: string | null; branch: string | null; forced: boolean }>> {
    return this.mutationQueue.run(() => this.pushNow(options, callbacks));
  }

  private async pushNow(
    options: GitPushOptions,
    callbacks: GitNetworkCallbacks,
  ): Promise<GitResult<{ remote: string | null; branch: string | null; forced: boolean }>> {
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    const settings = options && typeof options === "object" ? options : {};
    const forceWithLease = settings.forceWithLease === true;
    const setUpstream = settings.setUpstream === true;
    let remote = typeof settings.remote === "string" ? settings.remote.trim() : "";
    let branch = typeof settings.branch === "string" ? settings.branch.trim() : "";
    if (forceWithLease && (!remote || !branch))
      return failure("INVALID_ARGUMENT", "Force with lease requires an explicit remote and branch.");
    if (remote && !REMOTE_NAME_PATTERN.test(remote))
      return failure("INVALID_ARGUMENT", "A valid remote name is required.");
    if (branch && !isValidGitBranchName(branch))
      return failure("INVALID_ARGUMENT", "A valid branch name is required.");
    const explicit = Boolean(remote || branch || setUpstream || forceWithLease);
    if (explicit) {
      const remotes = await this.readRemotes(context.root);
      if ("failure" in remotes) return remotes.failure;
      if (remotes.remotes.length === 0)
        return failure("NO_REMOTE", "This repository has no remotes. Add one first.");
      if (!remote) {
        const fallback = await this.resolveDefaultRemote(context.root, remotes.remotes);
        if (!fallback)
          return failure("NO_REMOTE", "Several remotes are configured. Choose which one to push to.");
        remote = fallback;
      } else if (!remotes.remotes.some((entry) => entry.name === remote)) {
        return failure("REMOTE_NOT_FOUND", `The remote "${remote}" does not exist.`);
      }
      if (!branch) {
        const current = await this.currentBranchName(context.root);
        if ("failure" in current) return current.failure;
        if (!current.branch)
          return failure("INVALID_ARGUMENT", "Cannot push from a detached HEAD. Choose a branch.");
        branch = current.branch;
      }
    }
    const args = ["push", "--progress"];
    if (setUpstream) args.push("--set-upstream");
    if (forceWithLease) args.push("--force-with-lease");
    if (explicit) args.push(remote, branch);
    const result = await this.runNetworkOperation("push", args, context.root, callbacks);
    if (!result.ok) return this.classifyNetworkFailure(result, "push");
    return {
      success: true,
      remote: explicit ? remote : null,
      branch: explicit ? branch : null,
      forced: forceWithLease,
    };
  }

  cancelNetworkOperation(): boolean {
    if (!this.networkAbort) return false;
    this.networkAbort.abort();
    return true;
  }

  clone(
    options: GitCloneOptions = {},
    callbacks: GitNetworkCallbacks = {},
  ): Promise<GitResult<{ path: string; folderName: string }>> {
    return this.mutationQueue.run(() => this.cloneNow(options, callbacks));
  }

  private async cloneNow(
    options: GitCloneOptions,
    callbacks: GitNetworkCallbacks,
  ): Promise<GitResult<{ path: string; folderName: string }>> {
    if (this.disposed)
      return failure("OPERATION_CANCELLED", "The Git manager was disposed.");
    const settings = options && typeof options === "object" ? options : {};
    const url = typeof settings.url === "string" ? settings.url.trim() : "";
    if (!validRemoteUrl(url))
      return failure("INVALID_ARGUMENT", "Enter a valid repository URL (HTTPS, SSH or a local path).");
    const destinationRaw = typeof settings.destination === "string" ? settings.destination.trim() : "";
    if (!validPathValue(destinationRaw) || !path.isAbsolute(destinationRaw))
      return failure("INVALID_PATH", "Choose an existing destination folder.");
    let destination: string;
    try {
      destination = await fs.realpath(destinationRaw);
      if (!(await fs.stat(destination)).isDirectory())
        return failure("INVALID_PATH", "The destination must be an existing folder.");
    } catch (error: any) {
      if (error?.code === "EACCES" || error?.code === "EPERM")
        return failure("PERMISSION_DENIED", "The destination folder cannot be accessed.");
      return failure("INVALID_PATH", "The destination folder is not available.");
    }
    if (this.pathAccess &&
        !(await this.pathAccess.isAuthorized(destination, { requireDirectory: true })))
      return failure("INVALID_PATH", "The destination folder is not authorized.");
    const folderName = this.resolveCloneFolderName(settings.folderName, url);
    if (!folderName)
      return failure("INVALID_ARGUMENT", "Enter a valid folder name for the clone.");
    const target = path.join(destination, folderName);
    // Only a destination this clone creates may be cleaned up on failure; a
    // pre-existing folder (even empty) must never be deleted.
    let createdDestination = false;
    try {
      const stat = await fs.lstat(target);
      if (!stat.isDirectory())
        return failure("CLONE_DESTINATION_EXISTS", `A file named "${folderName}" already exists at the destination.`);
      if ((await fs.readdir(target)).length > 0)
        return failure("CLONE_DESTINATION_EXISTS", `The folder "${folderName}" already exists and is not empty. Choose another name or destination.`);
    } catch (error: any) {
      if (error?.code === "ENOENT") createdDestination = true;
      else if (error?.code === "EACCES" || error?.code === "EPERM")
        return failure("PERMISSION_DENIED", "The destination folder cannot be accessed.");
      else return failure("INVALID_PATH", "The destination folder cannot be inspected.");
    }
    const args = ["clone", "--progress"];
    const branch = typeof settings.branch === "string" ? settings.branch.trim() : "";
    if (branch) {
      if (!isValidGitBranchName(branch))
        return failure("INVALID_ARGUMENT", "A valid branch name is required.");
      args.push("--branch", branch);
    }
    args.push("--", url, target);
    const result = await this.runNetworkOperation("clone", args, destination, callbacks);
    if (!result.ok) {
      if (createdDestination) await this.removePartialClone(target);
      return this.classifyNetworkFailure(result, "clone");
    }
    let clonedPath = target;
    try {
      clonedPath = await fs.realpath(target);
    } catch {}
    return { success: true, path: clonedPath, folderName };
  }

  private resolveCloneFolderName(folderName: unknown, url: string): string | null {
    if (folderName !== undefined && folderName !== null) {
      if (typeof folderName !== "string") return null;
      const explicit = folderName.trim();
      return this.isValidCloneFolderName(explicit) ? explicit : null;
    }
    const lastSegment = url.replace(/[\\/]+$/, "").split(/[\\/:]/).pop() || "";
    const derived = lastSegment.replace(/\.git$/i, "");
    return this.isValidCloneFolderName(derived) ? derived : null;
  }

  private isValidCloneFolderName(name: string): boolean {
    if (!name || name.length > 255 || name === "." || name === "..") return false;
    if (name.startsWith("-")) return false;
    return !/[\\/:*?"<>|\u0000-\u001f\u007f]/.test(name);
  }

  private async removePartialClone(target: string): Promise<void> {
    try {
      // Git for Windows can briefly hold the destination open after cancellation.
      await fs.rm(target, { recursive: true, force: true, maxRetries: this.platform === "win32" ? 5 : 0 });
    } catch {}
  }

  private async readRemotes(root: string): Promise<{ remotes: GitRemoteInfo[] } | { failure: GitFailure }> {
    const result = await this.runGit(["remote", "-v"], { cwd: root });
    if (!result.ok) return { failure: result.failure };
    const byName = new Map<string, { fetchUrl: string; pushUrl: string | null }>();
    for (const line of result.output.stdout.toString("utf8").split("\n")) {
      const match = line.match(/^(\S+)\t(.*) \((fetch|push)\)$/);
      if (!match) continue;
      const [, name, url, kind] = match;
      const existing = byName.get(name) || { fetchUrl: "", pushUrl: null };
      if (kind === "fetch") existing.fetchUrl = url;
      else existing.pushUrl = url;
      byName.set(name, existing);
    }
    const remotes = [...byName.entries()].map(([name, urls]) => ({
      name,
      fetchUrl: urls.fetchUrl,
      pushUrl: urls.pushUrl && urls.pushUrl !== urls.fetchUrl ? urls.pushUrl : null,
    }));
    return { remotes };
  }

  /** Never assume "origin": prefer the branch's remote, then checkout.defaultRemote. */
  private async resolveDefaultRemote(root: string, remotes: GitRemoteInfo[]): Promise<string | null> {
    if (remotes.length === 0) return null;
    if (remotes.length === 1) return remotes[0].name;
    const known = (value: string) => remotes.some((remote) => remote.name === value);
    const configValue = async (key: string): Promise<string> => {
      const result = await this.runGit(["config", "--get", key], {
        cwd: root,
        allowExitCodes: [0, 1],
      });
      return result.ok && result.output.code === 0
        ? result.output.stdout.toString("utf8").trim()
        : "";
    };
    const current = await this.currentBranchName(root);
    if (!("failure" in current) && current.branch) {
      const branchRemote = await configValue(`branch.${current.branch}.remote`);
      if (branchRemote && known(branchRemote)) return branchRemote;
    }
    const fallback = await configValue("checkout.defaultRemote");
    return fallback && known(fallback) ? fallback : null;
  }

  private async currentBranchName(root: string): Promise<{ branch: string | null } | { failure: GitFailure }> {
    const result = await this.runGit(
      ["symbolic-ref", "--quiet", "--short", "HEAD"],
      { cwd: root, allowExitCodes: [0, 1] },
    );
    if (!result.ok) return { failure: result.failure };
    const branch = result.output.stdout.toString("utf8").trim();
    return { branch: result.output.code === 0 && branch ? branch : null };
  }

  private async runNetworkOperation(
    operation: GitNetworkProgress["operation"],
    args: string[],
    cwd: string,
    callbacks: GitNetworkCallbacks,
  ): Promise<GitRunOutcome> {
    const controller = new AbortController();
    this.networkAbort = controller;
    const external = callbacks.signal;
    const onExternalAbort = () => controller.abort();
    if (external) {
      if (external.aborted) controller.abort();
      else external.addEventListener("abort", onExternalAbort, { once: true });
    }
    try {
      return await this.runGit(args, {
        cwd,
        timeoutMs: this.networkTimeoutMs,
        signal: controller.signal,
        onStderrLine: networkProgressParser(operation, callbacks.onProgress),
      });
    } finally {
      external?.removeEventListener("abort", onExternalAbort);
      if (this.networkAbort === controller) this.networkAbort = null;
    }
  }

  private classifyNetworkFailure(result: GitRunFailure, operation: "fetch" | "pull" | "push" | "clone"): GitFailure {
    const code = result.failure.code;
    if (code !== "GIT_COMMAND_FAILED") return result.failure;
    const detail = result.stderr || "";
    const lines = detail.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const fatal = lines.find((line) => /^(fatal|error):/i.test(line));
    const summary = (fatal || lines[lines.length - 1] || "").slice(0, NETWORK_DETAIL_LENGTH);
    if (/authentication failed|could not read username|could not read password|permission denied \(publickey\)|terminal prompts disabled|access denied/i.test(detail)) {
      return failure(
        "AUTH_REQUIRED",
        `Authentication is required. Set up a credential helper, access token, or SSH key, then retry.${summary ? ` ${summary}` : ""}`,
      );
    }
    if (operation === "clone" && /repository .*not found|does not appear to be a git repository|could not read from remote repository|not found\. did you specify/i.test(detail)) {
      return failure(
        "GIT_COMMAND_FAILED",
        `The repository could not be found. Check the URL and your access rights.${summary ? ` ${summary}` : ""}`,
      );
    }
    if (/no tracking information|no upstream configured|has no upstream branch|not currently on a branch/i.test(detail)) {
      return failure(
        "NO_UPSTREAM",
        "The current branch has no upstream. Publish the branch or choose a remote branch explicitly.",
      );
    }
    if (operation === "pull" && /need to specify how to reconcile divergent branches/i.test(detail)) {
      return failure(
        "PULL_STRATEGY_REQUIRED",
        "The branches have diverged and Git has no configured pull strategy. Choose merge or rebase.",
      );
    }
    if (operation === "push" && /non-fast-forward|fetch first|failed to push some refs/i.test(detail)) {
      return failure(
        "PUSH_REJECTED",
        "The push was rejected because the remote has newer commits. Pull first, or force with lease if you are certain.",
      );
    }
    if (/could not resolve host|connection refused|connection timed out|network is unreachable|unable to access|ssl certificate|certificate verify failed/i.test(detail)) {
      return failure(
        "GIT_COMMAND_FAILED",
        `The remote could not be reached. Check the URL and your network connection.${summary ? ` ${summary}` : ""}`,
      );
    }
    return failure("GIT_COMMAND_FAILED", summary || result.failure.error);
  }

  async getBranches(): Promise<GitResult<{ branches: GitBranchInfo[]; current: string | null }>> {
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    const result = await this.runGit(
      ["for-each-ref", "--format=%(HEAD)%09%(refname:short)", "refs/heads"],
      { cwd: context.root },
    );
    if (!result.ok) return result.failure;
    const branches: GitBranchInfo[] = [];
    for (const line of result.output.stdout.toString("utf8").split("\n")) {
      if (!line) continue;
      const [marker, name] = line.split("\t");
      if (!name) continue;
      branches.push({ name, current: marker === "*" });
    }
    return {
      success: true,
      branches,
      current: branches.find(branch => branch.current)?.name || null,
    };
  }

  async getCurrentBranch(): Promise<GitResult<{ branch: string | null }>> {
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    const result = await this.runGit(
      ["symbolic-ref", "-q", "--short", "HEAD"],
      { cwd: context.root, allowExitCodes: [0, 1] },
    );
    if (!result.ok) return result.failure;
    return {
      success: true,
      branch: result.output.code === 0
        ? result.output.stdout.toString("utf8").trim()
        : null,
    };
  }

  switchBranch(name: unknown): Promise<GitResult<{ branch: string }>> {
    return this.mutationQueue.run(() => this.checkoutBranch(name, false));
  }

  createBranch(name: unknown): Promise<GitResult<{ branch: string }>> {
    return this.mutationQueue.run(() => this.checkoutBranch(name, true));
  }

  private async checkoutBranch(
    name: unknown,
    create: boolean,
  ): Promise<GitResult<{ branch: string }>> {
    const branchName = this.readBranchName(name);
    if (!branchName)
      return failure("INVALID_ARGUMENT", "Enter a valid branch name.");
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    const format = await this.runGit(
      ["check-ref-format", `refs/heads/${branchName}`],
      { cwd: context.root, allowExitCodes: [0, 1] },
    );
    if (!format.ok) return format.failure;
    if (format.output.code !== 0)
      return failure("INVALID_ARGUMENT", "Enter a valid branch name.");
    const branches = await this.getBranches();
    if (!branches.success) return branches;
    const exists = branches.branches.some((branch) => branch.name === branchName);
    if (create && exists)
      return failure("GIT_COMMAND_FAILED", "A branch with that name already exists.");
    if (!create && !exists)
      return failure("GIT_COMMAND_FAILED", "That branch could not be found.");
    if (create) {
      const head = await this.hasHeadCommit(context.root);
      if ("failure" in head) return head.failure;
      if (!head.found) {
        // An unborn branch has no ref to fork from. Materialize the current
        // branch with an empty commit without touching the index so main is
        // preserved when the first branch is created.
        const current = await this.getCurrentBranch();
        if (!current.success) return current;
        const initial = await this.runGit(
          ["commit", "--allow-empty", "--only", "-m", "Initial commit"],
          { cwd: context.root },
        );
        if (!initial.ok) {
          const detail = initial.stderr || "";
          if (/Please tell me who you are|auto-detect email address|empty ident name/i.test(detail))
            return failure(
              "GIT_IDENTITY_MISSING",
              "Git needs an author name and email before it can create the initial commit.",
            );
          if (initial.exitCode === 1 || /hook/i.test(detail))
            return failure("GIT_HOOK_FAILED", "A Git hook rejected the initial commit.");
          return initial.failure;
        }
        if (current.branch && current.branch === branchName)
          return { success: true, branch: branchName };
      }
    }
    const checkoutArgs = create ? ["checkout", "-b", branchName] : ["checkout", branchName];
    let result = await this.runGit(checkoutArgs, { cwd: context.root });
    if (!result.ok) {
      const conflict = parseCheckoutConflicts(result.stderr || "");
      if (
        conflict?.untracked &&
        conflict.paths.length > 0 &&
        conflict.paths.every(isNceStatePath)
      ) {
        // .nce is NCE-owned state excluded from the status view. The target
        // branch may track files there, so clear the local copies and retry.
        const targets: string[] = [];
        for (const relativePath of conflict.paths) {
          const absolutePath = path.resolve(context.root, relativePath);
          if (!isInside(context.root, absolutePath, this.platform)) break;
          let realPath: string;
          try {
            realPath = await fs.realpath(absolutePath);
          } catch {
            break;
          }
          if (!isInside(context.root, realPath, this.platform)) break;
          if (!isNceStatePath(path.relative(context.root, realPath))) break;
          targets.push(realPath);
        }
        if (targets.length === conflict.paths.length) {
          for (const target of targets) await fs.rm(target, { recursive: true, force: true });
          result = await this.runGit(checkoutArgs, { cwd: context.root });
        }
      }
      if (!result.ok) {
        const conflictFailure = checkoutConflictFailure(result.stderr || "");
        if (conflictFailure) return conflictFailure;
        return result.failure;
      }
    }
    return { success: true, branch: branchName };
  }

  private readBranchName(name: unknown): string | null {
    if (typeof name !== "string") return null;
    const trimmed = name.trim();
    if (!trimmed || trimmed.length > 255 || trimmed.startsWith("-")) return null;
    return trimmed;
  }

  async getLog(
    options: { limit?: unknown; skip?: unknown } = {},
  ): Promise<GitResult<{ commits: GitLogEntry[]; limit: number; skip: number; hasMore: boolean }>> {
    const limit = this.readInteger(options?.limit, DEFAULT_LOG_LIMIT, 1, MAX_LOG_LIMIT);
    const skip = this.readInteger(options?.skip, 0, 0, 1_000_000);
    if (limit === null || skip === null)
      return failure("INVALID_ARGUMENT", "Invalid Git log pagination.");
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    const head = await this.hasHeadCommit(context.root);
    if ("failure" in head) return head.failure;
    if (!head.found) return { success: true, commits: [], limit, skip, hasMore: false };
    const result = await this.runGit(
      [
        "log",
        `--max-count=${limit + 1}`,
        `--skip=${skip}`,
        "--format=%H%x00%an%x00%ae%x00%at%x00%D%x00%s",
      ],
      { cwd: context.root },
    );
    if (!result.ok) return result.failure;
    const commits: GitLogEntry[] = [];
    for (const line of result.output.stdout.toString("utf8").split("\n")) {
      if (!line) continue;
      const [hash, author, email, timestamp, refs, subject] = line.split("\0");
      if (!hash || timestamp === undefined) continue;
      commits.push({
        hash,
        author: author || "",
        email: email || "",
        timestamp: Number(timestamp) || 0,
        subject: subject || "",
        refs: (refs || "").split(",").map((ref) => ref.trim()).filter(Boolean),
      });
    }
    // One extra commit is read so the UI can offer more without a second call.
    const hasMore = commits.length > limit;
    return { success: true, commits: commits.slice(0, limit), limit, skip, hasMore };
  }

  async getCommit(hash: unknown): Promise<GitResult<GitCommitInspection>> {
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    const commit = await this.resolveCommit(context.root, hash);
    if ("failure" in commit) return commit.failure;
    const meta = await this.runGit(
      ["log", "-1", "--format=%H%x00%P%x00%an%x00%ae%x00%at%x00%D%x00%s%x00%b", commit.oid],
      { cwd: context.root },
    );
    if (!meta.ok) return meta.failure;
    const fields = meta.output.stdout.toString("utf8").split("\0");
    const [fullHash, parents, author, email, timestamp, refs, subject] = fields;
    const files = await this.readCommitFiles(context.root, commit.oid);
    if ("failure" in files) return files.failure;
    return {
      success: true,
      commit: {
        hash: fullHash || commit.oid,
        parents: (parents || "").split(" ").filter(Boolean),
        author: author || "",
        email: email || "",
        timestamp: Number(timestamp) || 0,
        subject: subject || "",
        body: (fields.slice(7).join("\0") || "")
          .replace(/\n+$/, "")
          .slice(0, MAX_COMMIT_BODY_LENGTH),
        refs: (refs || "").split(",").map((ref) => ref.trim()).filter(Boolean),
      },
      files: files.files,
      truncated: files.truncated,
    };
  }

  async getCommitFileVersions(
    hash: unknown,
    filePath: unknown,
    options: { baseHash?: unknown; originalPath?: unknown } = {},
  ): Promise<GitResult<GitFileVersions>> {
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    const commit = await this.resolveCommit(context.root, hash);
    if ("failure" in commit) return commit.failure;
    const relativePath = this.sanitizeRepositoryPath(filePath);
    if (!relativePath)
      return failure("INVALID_PATH", "A valid repository file path is required.");
    const originalPath = this.sanitizeRepositoryPath(options.originalPath);
    if (options.originalPath != null && !originalPath)
      return failure("INVALID_PATH", "The original file path is invalid.");
    let baseOid: string | null = null;
    if (options.baseHash != null) {
      const base = await this.resolveCommit(context.root, options.baseHash);
      if ("failure" in base) return base.failure;
      baseOid = base.oid;
    } else {
      const parent = await this.runGit(
        ["rev-parse", "--verify", "-q", `${commit.oid}^`],
        { cwd: context.root, allowExitCodes: [0, 1] },
      );
      if (!parent.ok) return parent.failure;
      if (parent.output.code === 0)
        baseOid = parent.output.stdout.toString("utf8").trim();
    }
    const empty = { content: "", binary: false, tooLarge: false, missing: false };
    let oldVersion = empty;
    if (baseOid) {
      const reference = await this.readBlobVersion(
        context.root,
        `${baseOid}:${originalPath || relativePath}`,
      );
      if ("failure" in reference) return reference.failure;
      oldVersion = reference;
    }
    const newVersion = await this.readBlobVersion(context.root, `${commit.oid}:${relativePath}`);
    if ("failure" in newVersion) return newVersion.failure;
    const binary = oldVersion.binary || newVersion.binary;
    const tooLarge = oldVersion.tooLarge || newVersion.tooLarge;
    return {
      success: true,
      path: relativePath,
      staged: false,
      oldContent: binary || tooLarge ? "" : oldVersion.content,
      newContent: binary || tooLarge ? "" : newVersion.content,
      binary,
      tooLarge,
      untracked: false,
      deleted: newVersion.missing,
    };
  }

  async compareCommits(base: unknown, target: unknown): Promise<GitResult<GitCommitComparison>> {
    const context = await this.resolveContext();
    if ("failure" in context) return context.failure;
    const baseCommit = await this.resolveCommit(context.root, base);
    if ("failure" in baseCommit) return baseCommit.failure;
    const targetCommit = await this.resolveCommit(context.root, target);
    if ("failure" in targetCommit) return targetCommit.failure;
    const result = await this.runGit(
      ["diff", "--name-status", "-z", "-M", baseCommit.oid, targetCommit.oid],
      { cwd: context.root, maxOutputBytes: MAX_OUTPUT_BYTES },
    );
    if (!result.ok) return result.failure;
    const parsed = this.parseNameStatus(result.output.stdout);
    return {
      success: true,
      base: baseCommit.oid,
      target: targetCommit.oid,
      files: parsed.files,
      truncated: parsed.truncated,
    };
  }

  private async resolveCommit(
    root: string,
    value: unknown,
  ): Promise<{ oid: string } | { failure: GitFailure }> {
    if (typeof value !== "string" || !COMMIT_HASH_PATTERN.test(value.trim()))
      return { failure: failure("INVALID_ARGUMENT", "A valid commit hash is required.") };
    const result = await this.runGit(
      ["rev-parse", "--verify", "-q", `${value.trim()}^{commit}`],
      { cwd: root, allowExitCodes: [0, 1] },
    );
    if (!result.ok) return { failure: result.failure };
    const oid = result.output.stdout.toString("utf8").trim();
    if (result.output.code !== 0 || !oid)
      return { failure: failure("INVALID_ARGUMENT", "That commit could not be found.") };
    return { oid };
  }

  private async readCommitFiles(
    root: string,
    oid: string,
  ): Promise<{ files: GitCommitFile[]; truncated: boolean } | { failure: GitFailure }> {
    // -m --first-parent keeps merge commits readable; --root covers the initial commit.
    const result = await this.runGit(
      [
        "diff-tree", "--root", "--no-commit-id", "-r", "-M",
        "--name-status", "-z", "-m", "--first-parent", oid,
      ],
      { cwd: root, maxOutputBytes: MAX_OUTPUT_BYTES },
    );
    if (!result.ok) return { failure: result.failure };
    return this.parseNameStatus(result.output.stdout);
  }

  private parseNameStatus(output: Buffer): { files: GitCommitFile[]; truncated: boolean } {
    const chunks = output.toString("utf8").split("\0");
    const files: GitCommitFile[] = [];
    let truncated = false;
    for (let index = 0; index < chunks.length; index++) {
      const record = chunks[index];
      if (!record) continue;
      const letter = record[0].toUpperCase();
      let status: GitCommitFile["status"] = "modified";
      if (letter === "A") status = "added";
      else if (letter === "D") status = "deleted";
      else if (letter === "R") status = "renamed";
      else if (letter === "C") status = "copied";
      let filePath = chunks[index + 1] ?? "";
      let originalPath: string | null = null;
      if (status === "renamed" || status === "copied") {
        originalPath = filePath;
        filePath = chunks[index + 2] ?? "";
        index += 2;
      } else {
        index += 1;
      }
      if (!filePath) continue;
      if (files.length >= MAX_COMMIT_FILES) {
        truncated = true;
        break;
      }
      files.push({ path: filePath, originalPath, status });
    }
    return { files, truncated };
  }

  private scopePathspecs(context: RepositoryContext): string[] {
    const scope = comparable(context.root, this.platform) === comparable(context.workspace, this.platform)
      ? "."
      : path.relative(context.root, context.workspace).split(path.sep).join("/");
    return [`:(literal)${scope}`, ":(exclude,glob)**/.nce/**"];
  }

  private async resolveWorkspace(): Promise<{ workspace: string } | { failure: GitFailure }> {
    if (this.disposed)
      return { failure: failure("OPERATION_CANCELLED", "The Git manager was disposed.") };
    const raw = this.getWorkspaceRoot();
    if (!validPathValue(raw))
      return { failure: failure("NOT_A_REPOSITORY", "No workspace is open.") };
    let workspace: string;
    try {
      workspace = await fs.realpath(raw.trim());
      if (!(await fs.stat(workspace)).isDirectory())
        return { failure: failure("REPOSITORY_NOT_FOUND", "The workspace folder is not available.") };
    } catch (error: any) {
      if (error?.code === "EACCES" || error?.code === "EPERM")
        return { failure: failure("PERMISSION_DENIED", "The workspace folder cannot be accessed.") };
      return { failure: failure("REPOSITORY_NOT_FOUND", "The workspace folder is not available.") };
    }
    if (this.pathAccess &&
        !(await this.pathAccess.isAuthorized(workspace, { requireDirectory: true })))
      return { failure: failure("INVALID_PATH", "The workspace is not authorized.") };
    return { workspace };
  }

  private async resolveContext(): Promise<RepositoryContext | { failure: GitFailure }> {
    const resolved = await this.resolveWorkspace();
    if ("failure" in resolved) return resolved;
    const { workspace } = resolved;
    const toplevel = await this.runGit(
      ["rev-parse", "--show-toplevel"],
      { cwd: workspace, allowExitCodes: [0, 128] },
    );
    if (!toplevel.ok) return { failure: toplevel.failure };
    if (toplevel.output.code !== 0) {
      const stderr = toplevel.output.stderr.toString("utf8");
      if (/dubious ownership/i.test(stderr))
        return { failure: failure("PERMISSION_DENIED", "Git refuses this repository because of its ownership.") };
      return { failure: failure("NOT_A_REPOSITORY", "The workspace is not inside a Git repository.") };
    }
    const root = toplevel.output.stdout.toString("utf8").trim();
    if (!root)
      return { failure: failure("NOT_A_REPOSITORY", "The workspace is not inside a Git repository.") };
    let rootReal: string;
    try {
      rootReal = await fs.realpath(root);
    } catch {
      return { failure: failure("REPOSITORY_NOT_FOUND", "The repository folder is not available.") };
    }
    // Source Control tracks only the opened folder itself. git resolves the
    // enclosing repository by walking up the tree, so a subfolder of a repo
    // would otherwise inherit its parent's branch and changes; reject any root
    // that is not the workspace itself.
    if (comparable(rootReal, this.platform) !== comparable(workspace, this.platform))
      return { failure: failure("NOT_A_REPOSITORY", "The workspace folder is not a Git repository.") };
    return { workspace, root: rootReal };
  }

  private async resolveFile(
    filePath: unknown,
  ): Promise<(RepositoryContext & { absolutePath: string; relativePath: string }) | { failure: GitFailure }> {
    if (!validPathValue(filePath))
      return { failure: failure("INVALID_PATH", "A valid file path is required.") };
    const context = await this.resolveContext();
    if ("failure" in context) return context;
    const resolved = path.resolve(filePath.trim());
    if (!path.isAbsolute(resolved))
      return { failure: failure("INVALID_PATH", "The file path must be absolute.") };
    const absolutePath = await this.canonical(resolved);
    if (!absolutePath)
      return { failure: failure("INVALID_PATH", "The file path cannot be resolved.") };
    if (!isInside(context.workspace, absolutePath, this.platform) ||
        !isInside(context.root, absolutePath, this.platform))
      return { failure: failure("INVALID_PATH", "The file must remain inside the authorized workspace.") };
    const relativePath = path.relative(context.root, absolutePath)
      .split(path.sep)
      .join("/");
    if (!relativePath)
      return { failure: failure("INVALID_PATH", "The repository root is not a file.") };
    if (relativePath.split("/").some((segment) => this.isNceStateSegment(segment)))
      return { failure: failure("INVALID_PATH", "NCE workspace state cannot be used as a file.") };
    return { ...context, absolutePath, relativePath };
  }

  private async canonical(value: string): Promise<string | null> {
    try {
      return await fs.realpath(value);
    } catch (error: any) {
      if (error?.code !== "ENOENT") return null;
      try {
        const parent = await fs.realpath(path.dirname(value));
        return path.join(parent, path.basename(value));
      } catch {
        return null;
      }
    }
  }

  private async hasHeadCommit(cwd: string): Promise<{ found: boolean } | { failure: GitFailure }> {
    const result = await this.runGit(
      ["rev-parse", "--verify", "-q", "HEAD"],
      { cwd, allowExitCodes: [0, 1] },
    );
    if (!result.ok) return { failure: result.failure };
    return { found: result.output.code === 0 };
  }

  private async readOperationState(root: string): Promise<{ merging: boolean; rebasing: boolean }> {
    const result = await this.runGit(
      ["rev-parse", "--git-path", "MERGE_HEAD", "--git-path", "rebase-merge", "--git-path", "rebase-apply"],
      { cwd: root, timeoutMs: Math.min(VERSION_TIMEOUT_MS, this.timeoutMs) },
    );
    if (!result.ok) return { merging: false, rebasing: false };
    const [mergeHead, rebaseMerge, rebaseApply] =
      result.output.stdout.toString("utf8").split("\n");
    const exists = async (value?: string) => {
      if (!value) return false;
      try { await fs.access(path.resolve(root, value)); return true; }
      catch { return false; }
    };
    return {
      merging: await exists(mergeHead),
      rebasing: (await exists(rebaseMerge)) || (await exists(rebaseApply)),
    };
  }

  private parseStatus(output: Buffer): GitStatus {
    const chunks = output.toString("utf8").split("\0");
    const headers: string[] = [];
    const entries: GitStatusEntry[] = [];
    for (let position = 0; position < chunks.length; position++) {
      const record = chunks[position];
      if (!record) continue;
      if (record.startsWith("# ")) {
        headers.push(record.slice(2));
        continue;
      }
      const type = record[0];
      if (type === "1" || type === "u") {
        const parsed = this.parseEntry(record);
        if (parsed) entries.push(parsed);
      } else if (type === "2") {
        const parsed = this.parseEntry(record);
        const originalPath = chunks[position + 1] ?? null;
        position += 1;
        if (parsed) entries.push({ ...parsed, originalPath });
      } else if (type === "?") {
        entries.push({
          path: record.slice(2),
          originalPath: null,
          index: null,
          worktree: "?",
          conflicted: false,
          kind: "untracked",
        });
      }
    }
    const header = (name: string) =>
      headers.find(line => line.startsWith(`${name} `))?.slice(name.length + 1) ?? null;
    const oid = header("branch.oid");
    const head = header("branch.head");
    const upstream = header("branch.upstream");
    const ab = header("branch.ab");
    const aheadBehind = ab?.match(/\+(\d+)\s+-(\d+)/);
    return {
      branch: {
        name: head && head !== "(detached)" ? head : null,
        oid: oid && oid !== "(initial)" ? oid : null,
        detached: head === "(detached)",
        upstream,
        ahead: aheadBehind ? Number(aheadBehind[1]) : 0,
        behind: aheadBehind ? Number(aheadBehind[2]) : 0,
      },
      hasCommits: Boolean(oid && oid !== "(initial)"),
      entries,
      merging: false,
      rebasing: false,
    };
  }

  private parseEntry(record: string): GitStatusEntry | null {
    const type = record[0];
    const fixed = type === "u" ? 9 : type === "2" ? 8 : 7;
    const fields: string[] = [];
    let cursor = 2;
    for (let index = 0; index < fixed; index++) {
      const next = record.indexOf(" ", cursor);
      if (next === -1) return null;
      fields.push(record.slice(cursor, next));
      cursor = next + 1;
    }
    const xy = fields[0] || "..";
    const entryPath = record.slice(cursor);
    if (!entryPath) return null;
    const indexStatus = xy[0] === "." ? null : xy[0];
    const worktreeStatus = xy[1] === "." ? null : xy[1];
    const conflicted = type === "u";
    let kind: GitStatusEntry["kind"] = "modified";
    if (conflicted) kind = "conflicted";
    else if (indexStatus === "R" || worktreeStatus === "R") kind = "renamed";
    else if (indexStatus === "C" || worktreeStatus === "C") kind = "copied";
    else if (indexStatus === "A" || worktreeStatus === "A") kind = "added";
    else if (indexStatus === "D" || worktreeStatus === "D") kind = "deleted";
    return {
      path: entryPath,
      originalPath: null,
      index: indexStatus,
      worktree: worktreeStatus,
      conflicted,
      kind,
    };
  }

  private async getFileNumstat(
    root: string,
    relativePath: string,
    staged: boolean,
  ): Promise<
    | { found: boolean; untracked: boolean; binary: boolean; added: number | null; deleted: number | null }
    | { failure: GitFailure }
  > {
    const tracked = await this.runGit(
      ["ls-files", "-z", "--", relativePath],
      { cwd: root, literalPaths: true },
    );
    if (!tracked.ok) return { failure: tracked.failure };
    if (!tracked.output.stdout.length)
      return { found: false, untracked: true, binary: false, added: null, deleted: null };
    const result = await this.runGit(
      ["diff", "--numstat", "-z", ...(staged ? ["--cached"] : []), "--", relativePath],
      { cwd: root, maxOutputBytes: MAX_DIFF_OUTPUT_BYTES, literalPaths: true },
    );
    if (!result.ok) return { failure: result.failure };
    const entry = this.parseNumstat(result.output.stdout)
      .find(file => file.path === relativePath);
    if (!entry)
      return { found: false, untracked: false, binary: false, added: null, deleted: null };
    return {
      found: true,
      untracked: false,
      binary: entry.binary,
      added: entry.added,
      deleted: entry.deleted,
    };
  }

  private parseNumstat(output: Buffer): GitDiffSummaryEntry[] {
    const chunks = output.toString("utf8").split("\0");
    const files: GitDiffSummaryEntry[] = [];
    for (let index = 0; index < chunks.length; index++) {
      const record = chunks[index];
      if (!record) continue;
      const firstTab = record.indexOf("\t");
      const secondTab = record.indexOf("\t", firstTab + 1);
      if (firstTab < 0 || secondTab < 0) continue;
      const addedRaw = record.slice(0, firstTab);
      const deletedRaw = record.slice(firstTab + 1, secondTab);
      const pathField = record.slice(secondTab + 1);
      const added = addedRaw === "-" ? null : Number(addedRaw);
      const deleted = deletedRaw === "-" ? null : Number(deletedRaw);
      const binary = added === null || deleted === null;
      if (pathField) {
        files.push({ path: pathField, originalPath: null, added, deleted, binary });
        continue;
      }
      const originalPath = chunks[index + 1] ?? null;
      const targetPath = chunks[index + 2] ?? null;
      index += 2;
      if (!targetPath) continue;
      files.push({ path: targetPath, originalPath, added, deleted, binary });
    }
    return files;
  }

  private async readUntrackedPreview(
    absolutePath: string,
  ): Promise<{ text?: string; binary: boolean }> {
    try {
      const handle = await fs.open(absolutePath, "r");
      try {
        const buffer = Buffer.alloc(MAX_UNTRACKED_PREVIEW_BYTES);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        const slice = buffer.subarray(0, bytesRead);
        if (slice.includes(0)) return { binary: true };
        return { text: slice.toString("utf8"), binary: false };
      } finally {
        await handle.close();
      }
    } catch {
      return { binary: false };
    }
  }

  private readInteger(
    value: unknown,
    fallback: number,
    minimum: number,
    maximum: number,
  ): number | null {
    if (value === undefined || value === null) return fallback;
    if (typeof value !== "number" || !Number.isSafeInteger(value)) return null;
    if (value < minimum || value > maximum) return null;
    return value;
  }

  private runGit(args: string[], options: GitRunOptions): Promise<GitRunOutcome> {
    return this.commandQueue.run(() => this.runGitCommand(args, options));
  }

  private resolveGitPath(): Promise<string> {
    const configured = String(this.getGitPath?.() ?? "").trim();
    const explicit = configured || this.explicitGitPath || "";
    if (this.gitExecutable === null || this.gitExecutableSource !== explicit) {
      this.gitExecutableSource = explicit;
      this.gitExecutable = resolveGitExecutable({
        platform: this.platform,
        explicit,
      });
    }
    return this.gitExecutable;
  }

  private buildGitEnvironment(literalPaths: boolean): NodeJS.ProcessEnv {
    // Never inherit repository/object/config redirections from the launch environment.
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (!key.startsWith("GIT_") && value !== undefined) env[key] = value;
    }
    Object.assign(env, this.extraEnv);
    for (const key of [
      "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY",
      "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_NAMESPACE",
      "GIT_CEILING_DIRECTORIES", "GIT_DISCOVERY_ACROSS_FILESYSTEM", "GIT_PREFIX",
    ]) delete env[key];
    env.LC_ALL = "C";
    env.GIT_TERMINAL_PROMPT = "0";
    env.GIT_OPTIONAL_LOCKS = "0";
    if (literalPaths) env.GIT_LITERAL_PATHSPECS = "1";
    else delete env.GIT_LITERAL_PATHSPECS;
    return env;
  }

  private async runGitCommand(args: string[], options: GitRunOptions): Promise<GitRunOutcome> {
    if (this.disposed)
      return {
        ok: false,
        failure: failure("OPERATION_CANCELLED", "The Git manager was disposed."),
        outputLimit: false,
      };
    if (options.signal?.aborted)
      return {
        ok: false,
        failure: failure("OPERATION_CANCELLED", "The operation was cancelled."),
        outputLimit: false,
      };
    const executable = await this.resolveGitPath();
    if (this.disposed)
      return {
        ok: false,
        failure: failure("OPERATION_CANCELLED", "The Git manager was disposed."),
        outputLimit: false,
      };
    const env = this.buildGitEnvironment(options.literalPaths === true);
    let child: ChildProcess;
    try {
      child = spawn(executable, args, {
        cwd: options.cwd,
        env,
        shell: false,
        windowsHide: true,
        detached: this.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      return {
        ok: false,
        failure: failure("GIT_COMMAND_FAILED", "Git could not be started."),
        outputLimit: false,
      };
    }
    this.children.add(child);
    const maxOutputBytes = options.maxOutputBytes ?? this.maxOutputBytes;
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    return await new Promise<GitRunOutcome>((resolve) => {
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let total = 0;
      let settled = false;
      let timedOut = false;
      let cancelled = false;
      let outputLimit = false;
      let stderrLineBuffer = "";
      let forceKillTimer: ReturnType<typeof setTimeout> | null = null;
      const signal = options.signal;
      const onAbort = () => {
        if (settled) return;
        cancelled = true;
        killProcessTree(child, "SIGTERM", this.platform);
        forceKillTimer = setTimeout(() => stopChild("SIGKILL"), 250);
      };
      const finish = (outcome: GitRunOutcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (forceKillTimer) clearTimeout(forceKillTimer);
        signal?.removeEventListener("abort", onAbort);
        this.children.delete(child);
        resolve(outcome);
      };
      const stopChild = (signal: NodeJS.Signals) => {
        killProcessTree(child, signal, this.platform);
        child.stdout?.destroy();
        child.stderr?.destroy();
      };
      const timer = setTimeout(() => {
        timedOut = true;
        killProcessTree(child, "SIGTERM", this.platform);
        forceKillTimer = setTimeout(() => {
          stopChild("SIGKILL");
          finish({
            ok: false,
            failure: failure("GIT_TIMEOUT", "The Git command timed out."),
            outputLimit: false,
          });
        }, 250);
      }, timeoutMs);
      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
      }
      const collect = (target: Buffer[], chunk: Buffer) => {
        if (settled) return;
        total += chunk.length;
        if (total > maxOutputBytes) {
          outputLimit = true;
          stopChild("SIGKILL");
          finish({
            ok: false,
            failure: failure("GIT_OUTPUT_LIMIT", "The Git command produced too much output."),
            outputLimit: true,
          });
          return;
        }
        target.push(chunk);
      };
      child.stdout?.on("data", (chunk: Buffer) => collect(stdout, chunk));
      child.stderr?.on("data", (chunk: Buffer) => {
        collect(stderr, chunk);
        if (!options.onStderrLine || settled) return;
        stderrLineBuffer += chunk.toString("utf8");
        const lines = stderrLineBuffer.split(/\r\n|\n|\r/);
        stderrLineBuffer = lines.pop() || "";
        for (const line of lines) if (line) options.onStderrLine(line);
      });
      child.on("error", (error: NodeJS.ErrnoException) => {
        if (this.disposed) {
          finish({
            ok: false,
            failure: failure("OPERATION_CANCELLED", "The Git manager was disposed."),
            outputLimit: false,
          });
          return;
        }
        if (error.code === "ENOENT") {
          finish({
            ok: false,
            failure: failure("GIT_NOT_FOUND", "Git is not installed or cannot be found."),
            outputLimit: false,
          });
          return;
        }
        finish({
          ok: false,
          failure: failure("GIT_COMMAND_FAILED", "Git could not be started."),
          outputLimit: false,
        });
      });
      child.on("close", (code) => {
        if (this.disposed) {
          finish({
            ok: false,
            failure: failure("OPERATION_CANCELLED", "The Git manager was disposed."),
            outputLimit: false,
          });
          return;
        }
        if (timedOut) {
          finish({
            ok: false,
            failure: failure("GIT_TIMEOUT", "The Git command timed out."),
            outputLimit: false,
          });
          return;
        }
        if (cancelled) {
          finish({
            ok: false,
            failure: failure("OPERATION_CANCELLED", "The operation was cancelled."),
            outputLimit: false,
          });
          return;
        }
        if (outputLimit) {
          finish({
            ok: false,
            failure: failure("GIT_OUTPUT_LIMIT", "The Git command produced too much output."),
            outputLimit: true,
          });
          return;
        }
        const output: GitCommandOutput = {
          code: code ?? 1,
          stdout: Buffer.concat(stdout),
          stderr: Buffer.concat(stderr),
        };
        const allowed = options.allowExitCodes ?? [0];
        if (!allowed.includes(output.code)) {
          const detail = trimmedDetail(output);
          const classified = classifyGitFailure(detail);
          finish({
            ok: false,
            failure: failure(classified.code, classified.message),
            outputLimit: false,
            exitCode: output.code,
            stderr: detail,
          });
          return;
        }
        finish({ ok: true, output });
      });
    });
  }
}
