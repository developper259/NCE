import {
  app,
  dialog,
  shell,
  BrowserWindow,
  ipcMain,
} from "electron";
import { Window } from "../Window";
import type { IpcHandlerRegistrar } from "../manager/IpcRouter";
import { NceWorkspaceStorage } from "./NceWorkspaceStorage";
import { LargeFileStore } from "./LargeFileStore";
import {
  DirtyBufferRecoveryStore,
  type DirtyBufferRecoveryInput,
} from "./DirtyBufferRecovery";
import {
  BINARY_SAMPLE_SIZE,
  IMAGE_MIME_TYPES,
  looksBinary,
  MAX_IMAGE_FILE_SIZE,
} from "./OpenableFile";
import type { Stats } from "fs";
export { MAX_IMAGE_FILE_SIZE } from "./OpenableFile";
const MAX_FILE_CONTENT_BYTES = 16 * 1024 * 1024;
const fs = require("fs").promises;
const fsSync = require("fs");
const path = require("path");
const crypto = require("crypto");

function statOpaqueEntry(filePath: string): Promise<any> {
  try {
    return require("original-fs").promises.stat(filePath);
  } catch {
    return fs.stat(filePath);
  }
}

export type UnsavedCloseChoice = "save" | "dontSave" | "cancel";

export interface FileItem {
  name: string;
  path: string;
  type: "file" | "folder";
}

export interface FileOperationResult {
  success: boolean;
  action?: "trash" | "permanent-delete";
  path?: string;
  type?: "file" | "folder";
  forced?: boolean;
  code?: string;
  error?: string;
  noOp?: boolean;
  skipped?: boolean;
  canceled?: boolean;
}

export interface TransferEntryRequest {
  sourcePath: string;
  destinationPath: string;
  workingCopy?: string;
}

export interface TransferEntryResult extends FileOperationResult {
  sourcePath: string;
  destinationPath: string;
  noOp?: boolean;
}

export const LARGE_FILE_MODE_THRESHOLD = 20 * 1024 * 1024;
// Kept as an alias for older imports. This is a mode threshold, not an open limit.
export const MAX_TEXT_FILE_SIZE = LARGE_FILE_MODE_THRESHOLD;
const RETRYABLE_RENAME_ERRORS = new Set(["EPERM", "EACCES", "EBUSY"]);
const RENAME_RETRY_DELAYS_MS = [0, 20, 50, 100];
const NO_SYMLINK_FINGERPRINT_PREFIX = "nonsymlink:";
const MAX_FOLDER_ENTRY_CLASSIFIERS = 32;

function matchesExpectedDiskFingerprint(stats: Stats, expected: string): boolean {
  const value = expected.startsWith(NO_SYMLINK_FINGERPRINT_PREFIX)
    ? expected.slice(NO_SYMLINK_FINGERPRINT_PREFIX.length)
    : expected;
  const parts = value.split(":");
  if (parts.length === 2) {
    return `${stats.size}:${stats.mtimeMs}` === value;
  }
  if (parts.length === 5) {
    return [stats.dev, stats.ino, stats.size, stats.mtimeMs, stats.ctimeMs]
      .join(":") === value;
  }
  return false;
}

export interface MarkdownImageReadContext {
  sourcePath: string;
  workspaceRoot?: string | null;
}

function pathImplementation(value: string): typeof path {
  return /^[a-z]:[\\/]/i.test(value) || value.startsWith("\\\\")
    ? path.win32
    : path;
}

function isPathInside(basePath: string, targetPath: string, pathApi: typeof path): boolean {
  const relative = pathApi.relative(basePath, targetPath);
  return relative === "" || (
    relative !== ".." &&
    !relative.startsWith(`..${pathApi.sep}`) &&
    !pathApi.isAbsolute(relative)
  );
}

/** Resolve a README image without allowing absolute paths or leaving its root. */
export function resolveMarkdownImagePath(
  sourcePathValue: unknown,
  imageReferenceValue: unknown,
  workspaceRootValue?: unknown,
): { sourcePath: string; workspaceRoot: string; imagePath: string } | null {
  if (!validPath(sourcePathValue) || !validPath(imageReferenceValue)) return null;
  const sourcePath = sourcePathValue.trim();
  const imageReference = imageReferenceValue.trim();
  if (/^[a-z][a-z\d+.-]*:/i.test(imageReference) ||
      /^(?:[\\/]|[a-z]:[\\/]|~)/i.test(imageReference) ||
      /[\u0000-\u001f\u007f?#]/.test(imageReference)) return null;

  const pathApi = pathImplementation(sourcePath);
  if (!pathApi.isAbsolute(sourcePath)) return null;
  const resolvedSourcePath = pathApi.resolve(sourcePath);
  const workspaceRoot = validPath(workspaceRootValue)
    ? pathApi.resolve(workspaceRootValue.trim())
    : pathApi.dirname(resolvedSourcePath);
  if (!pathApi.isAbsolute(workspaceRoot) ||
      !isPathInside(workspaceRoot, resolvedSourcePath, pathApi)) return null;

  const imagePath = pathApi.resolve(pathApi.dirname(resolvedSourcePath), imageReference);
  if (!isPathInside(workspaceRoot, imagePath, pathApi)) return null;
  return { sourcePath: resolvedSourcePath, workspaceRoot, imagePath };
}

function validPath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    !value.includes("\0")
  );
}
function isAsarPath(filePath: string): boolean {
  return path.extname(filePath).toLowerCase() === ".asar";
}
function validName(value: unknown): value is string {
  return (
    validPath(value) &&
    !/^(?:[\\/]|[A-Za-z]:)/.test(value) &&
    value
      .split(/[\\/]/)
      .every(
        (segment) => Boolean(segment) && segment !== "." && segment !== "..",
      )
  );
}

function isProtectedWorkspacePath(rootPath: string, targetPath: string): boolean {
  const relative = path.relative(rootPath, targetPath);
  const firstSegment = relative.split(path.sep)[0]?.toLowerCase();
  return firstSegment === ".git" || firstSegment === ".nce";
}

async function copyPathExclusive(
  sourcePath: string,
  destinationPath: string,
  rejectSymbolicLinks = false,
): Promise<void> {
  const sourceStats = await fs.lstat(sourcePath);
  if (sourceStats.isSymbolicLink()) {
    if (rejectSymbolicLinks) {
      const error: any = new Error("External imports cannot contain symbolic links.");
      error.code = "SYMLINK_NOT_ALLOWED";
      throw error;
    }
    const target = await fs.readlink(sourcePath);
    await fs.symlink(target, destinationPath,
      process.platform === "win32" ? "junction" : undefined);
    return;
  }
  if (sourceStats.isDirectory()) {
    await fs.mkdir(destinationPath);
    try {
      const children = await fs.readdir(sourcePath, { withFileTypes: true });
      for (const child of children)
        await copyPathExclusive(
          path.join(sourcePath, child.name),
          path.join(destinationPath, child.name),
          rejectSymbolicLinks,
        );
    } catch (error) {
      await fs.rm(destinationPath, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
    return;
  }
  if (!sourceStats.isFile()) {
    const error: any = new Error("Unsupported filesystem entry.");
    error.code = "UNSUPPORTED_ENTRY";
    throw error;
  }
  await fs.copyFile(sourcePath, destinationPath, fsSync.constants.COPYFILE_EXCL);
}

async function movePathWithoutOverwrite(sourcePath: string, destinationPath: string): Promise<void> {
  const sourceStats = await fs.lstat(sourcePath);
  if (sourceStats.isSymbolicLink()) {
    const target = await fs.readlink(sourcePath);
    await fs.symlink(target, destinationPath,
      process.platform === "win32" ? "junction" : undefined);
    await fs.unlink(sourcePath);
    return;
  }
  if (sourceStats.isFile()) {
    try {
      await fs.link(sourcePath, destinationPath);
      await fs.unlink(sourcePath);
      return;
    } catch (error: any) {
      if (error?.code !== "EXDEV" && error?.code !== "EPERM" && error?.code !== "ENOTSUP")
        throw error;
    }
  }
  await copyPathExclusive(sourcePath, destinationPath);
  await fs.rm(sourcePath, { recursive: true, force: false });
}
export function validateEntryName(
  value: unknown,
  platform: NodeJS.Platform = typeof process === "undefined"
    ? "linux"
    : process.platform,
): string | null {
  if (typeof value !== "string" || !value.trim()) return "INVALID_NAME";
  if (value !== value.trim() || value === "." || value === "..")
    return "INVALID_NAME";
  if (/[\\/\0]/.test(value)) return "INVALID_NAME";
  if (platform === "win32") {
    if (/[<>:\"|?*]/.test(value) || /[. ]$/.test(value)) return "INVALID_NAME";
    const stem = value.split(".")[0].toUpperCase();
    if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(stem))
      return "INVALID_NAME";
  }
  return null;
}
const invalidPath = (): FileOperationResult => ({
  success: false,
  code: "INVALID_PATH",
  error: "Invalid file path or arguments.",
});

function decodeUtf8(buffer: Buffer): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
}

export async function atomicWriteFile(
  filePath: string,
  content: string,
  operations: any = fs,
  expectedFingerprint?: string,
): Promise<void> {
  const dir = path.dirname(filePath);
  const basename = path.basename(filePath);
  const makeSiblingTempPath = () => path.join(
    dir,
    `.${basename}.nce-${process.pid}-${crypto.randomBytes(8).toString("hex")}.tmp`,
  );
  let temporaryPath = makeSiblingTempPath();
  let backupPath = "";
  let preserveTemporary = false;
  let preserveBackup = false;
  let targetExisted = false;
  let targetIsSymbolicLink = false;
  let originalMode: number | undefined;
  const rejectSymlinks =
    expectedFingerprint?.startsWith(NO_SYMLINK_FINGERPRINT_PREFIX) === true;
  try {
    try {
      targetIsSymbolicLink = (await operations.lstat(filePath)).isSymbolicLink();
    } catch (error: any) {
      if (error?.code !== "ENOENT") throw error;
    }
    if (rejectSymlinks && targetIsSymbolicLink) {
      throw Object.assign(new Error("File changed on disk"), {
        code: "FILE_CHANGED_ON_DISK",
      });
    }
    try {
      const stats = await operations.stat(filePath);
      targetExisted = true;
      originalMode = stats.mode & 0o7777;
    } catch (error: any) {
      if (error?.code !== "ENOENT") throw error;
    }

    const handle = await operations.open(temporaryPath, "wx", originalMode);
    try {
      await handle.writeFile(content, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (targetExisted && originalMode !== undefined && operations.chmod) {
      await operations.chmod(temporaryPath, originalMode);
    }

    let renameError: any = null;
    for (const delayMs of RENAME_RETRY_DELAYS_MS) {
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
      try {
        if (expectedFingerprint !== undefined) {
          if (rejectSymlinks) {
            let currentLink: any;
            try { currentLink = await operations.lstat(filePath); }
            catch {
              throw Object.assign(new Error("File changed on disk"), {
                code: "FILE_CHANGED_ON_DISK",
              });
            }
            if (currentLink.isSymbolicLink()) {
              throw Object.assign(new Error("File changed on disk"), {
                code: "FILE_CHANGED_ON_DISK",
              });
            }
          }
          let current: any;
          try { current = await operations.stat(filePath); }
          catch {
            throw Object.assign(new Error("File changed on disk"), {
              code: "FILE_CHANGED_ON_DISK",
            });
          }
          if (!matchesExpectedDiskFingerprint(current, expectedFingerprint))
            throw Object.assign(new Error("File changed on disk"), {
              code: "FILE_CHANGED_ON_DISK",
            });
        }
        await operations.rename(temporaryPath, filePath);
        temporaryPath = "";
        renameError = null;
        break;
      } catch (error: any) {
        renameError = error;
        if (!RETRYABLE_RENAME_ERRORS.has(error?.code)) throw error;
      }
    }

    if (temporaryPath && renameError) {
      if (targetIsSymbolicLink) {
        preserveTemporary = true;
        throw Object.assign(
          new Error(`Atomic rename failed (${renameError.code}); copy fallback was skipped because the destination is a symbolic link. Complete recovery file: ${temporaryPath}`),
          { code: "SAVE_REPLACEMENT_FAILED", cause: renameError, renameError, temporaryPath },
        );
      }

      let originalBytes: Buffer | null = null;
      if (targetExisted) {
        backupPath = makeSiblingTempPath();
        try {
          originalBytes = Buffer.from(await operations.readFile(filePath));
          const backupHandle = await operations.open(backupPath, "wx", originalMode);
          try {
            await backupHandle.writeFile(originalBytes);
            await backupHandle.sync();
          } finally {
            await backupHandle.close();
          }
          const backupBytes = Buffer.from(await operations.readFile(backupPath));
          if (!backupBytes.equals(originalBytes)) {
            throw Object.assign(new Error("Backup verification failed"), { code: "SAVE_BACKUP_VERIFY_FAILED" });
          }
        } catch (error: any) {
          try { await operations.unlink(backupPath); } catch {}
          backupPath = "";
          preserveTemporary = true;
          throw Object.assign(
            new Error(`Atomic rename failed (${renameError.code}); could not preserve the original file before copy fallback. Complete recovery file: ${temporaryPath}`),
            { code: "SAVE_REPLACEMENT_FAILED", cause: error, renameError, temporaryPath },
          );
        }
      }

      try {
        await operations.copyFile(temporaryPath, filePath);
        const written = await operations.readFile(filePath, "utf8");
        if (written !== content) {
          throw Object.assign(new Error("Destination verification failed after copy fallback"), { code: "SAVE_VERIFY_FAILED" });
        }
      } catch (fallbackError: any) {
        let restoreError: any = null;
        if (backupPath && originalBytes) {
          try {
            await operations.copyFile(backupPath, filePath);
            const restored = Buffer.from(await operations.readFile(filePath));
            if (!restored.equals(originalBytes)) {
              throw Object.assign(new Error("Original file verification failed after restore"), { code: "SAVE_RESTORE_VERIFY_FAILED" });
            }
          } catch (error: any) {
            restoreError = error;
            preserveBackup = true;
          }
        }

        preserveTemporary = true;
        const recovery = restoreError
          ? ` Original restore also failed; preserve backup: ${backupPath}.`
          : backupPath
            ? " The original file was restored."
            : " The destination may be incomplete; the complete recovery file is preserved.";
        throw Object.assign(
          new Error(`Atomic rename failed (${renameError.code}); copy fallback failed (${fallbackError?.code || "UNKNOWN"}). Complete recovery file: ${temporaryPath}.${recovery}`),
          {
            code: "SAVE_REPLACEMENT_FAILED",
            cause: fallbackError,
            renameError,
            fallbackError,
            restoreError,
            temporaryPath,
            ...(preserveBackup ? { backupPath } : {}),
          },
        );
      }

      console.warn("[NCE Save] Atomic rename failed; verified copy fallback succeeded", {
        path: filePath,
        code: renameError.code,
      });
      try { await operations.unlink(temporaryPath); } catch {}
      temporaryPath = "";
      if (backupPath) {
        try { await operations.unlink(backupPath); } catch {}
        backupPath = "";
      }
    }

    // Persisting the directory entry is supported on POSIX. Some platforms,
    // notably Windows, reject directory handles; that best-effort flush must
    // not turn an otherwise successful replacement into a failed save.
    try {
      const directory = await operations.open(dir, "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    } catch {}
  } finally {
    if (temporaryPath && !preserveTemporary) {
      try {
        await operations.unlink(temporaryPath);
      } catch {}
    }
    if (backupPath && !preserveBackup) {
      try {
        await operations.unlink(backupPath);
      } catch {}
    }
  }
}

export class FileManager {
  window: Window;
  private readonly trashItem: (targetPath: string) => Promise<void>;
  private fileCache: Map<string, string[]> = new Map();
  private largeFileStore = new LargeFileStore();
  private stateSaveQueue: Promise<boolean> = Promise.resolve(true);
  private workspaceStateSaveQueues: Map<string, Promise<boolean>> = new Map();
  private recoveryStores: Map<string, DirtyBufferRecoveryStore> = new Map();
  private recoveryStoreLoads: Map<string, Promise<DirtyBufferRecoveryStore | null>> = new Map();
  // Restoring a workspace validates one path per open tab and per expanded
  // folder. The workspace realpath is the same for all of them and never
  // changes while it is being restored, so it is resolved once instead of
  // once per entry.
  private workspaceRealRootCache: Map<string, string> = new Map();
  private unsavedChangePrompts: Map<string, Promise<UnsavedCloseChoice>> = new Map();
  private unsavedChangeDialogQueue: Promise<void> = Promise.resolve();
  private deletionQueue: Promise<void> = Promise.resolve();
  private pendingDeletionOperations = new Map<string, Promise<FileOperationResult>>();
  private legacyCredentialCopyPreserved = false;
  private readonly ipc: IpcHandlerRegistrar;

  constructor(
    window: Window,
    trashItem: (targetPath: string) => Promise<void> = (targetPath) =>
      shell.trashItem(targetPath),
    ipc: IpcHandlerRegistrar = ipcMain as unknown as IpcHandlerRegistrar,
  ) {
    this.window = window;
    this.trashItem = trashItem;
    this.ipc = ipc;
  }

  async agentFileOperation(root: string, operation: string, args: unknown[]) {
    const methods: Record<
      string,
      { paths: number[]; run: (...values: any[]) => Promise<any> }
    > = {
      saveFile: { paths: [0], run: this.saveFile.bind(this) },
      createFile: { paths: [0], run: this.createFile.bind(this) },
      createFolder: { paths: [0], run: this.createFolder.bind(this) },
      renameEntry: { paths: [0, 1], run: this.renameEntry.bind(this) },
      permanentlyDelete: {
        paths: [0],
        run: this.permanentlyDelete.bind(this),
      },
      copyEntry: { paths: [0, 1], run: this.copyEntry.bind(this) },
      moveEntry: { paths: [0, 1], run: this.moveEntry.bind(this) },
      duplicateEntry: { paths: [0], run: this.duplicateEntry.bind(this) },
    };
    if (
      !validPath(root) ||
      !Array.isArray(args) ||
      !Object.prototype.hasOwnProperty.call(methods, operation)
    )
      return invalidPath();
    const method = methods[operation];
    try {
      const realRoot = await fs.realpath(root);
      if (operation === "permanentlyDelete") {
        const activeRoot = this.window.watcher?.getWatchedPath?.();
        if (!validPath(activeRoot) ||
            path.resolve(await fs.realpath(activeRoot)) !== path.resolve(realRoot)) {
          return {
            success: false,
            code: "WORKSPACE_NOT_ACTIVE",
            error: "The requested workspace is not active.",
          };
        }
      }
      const inside = (base: string, target: string) => {
        const relative = path.relative(base, target);
        return (
          relative !== ".." &&
          !relative.startsWith(`..${path.sep}`) &&
          !path.isAbsolute(relative)
        );
      };
      const targets = method.paths.map((index) => args[index]);
      if (operation === "createFile" || operation === "createFolder") {
        if (!validName(args[1]) || !validPath(args[0])) return invalidPath();
        targets.push(path.join(args[0], args[1]));
      }
      for (const target of targets) {
        if (!validPath(target)) return invalidPath();
        let existing = path.resolve(target);
        while (!fsSync.existsSync(existing)) {
          const parent = path.dirname(existing);
          if (parent === existing) return invalidPath();
          existing = parent;
        }
        if (
          !inside(realRoot, await fs.realpath(existing)) ||
          !inside(path.resolve(root), path.resolve(target))
        ) {
          return {
            success: false,
            code: "OUTSIDE_WORKSPACE",
            error: "Path must remain inside the workspace.",
          };
        }
      }
      return await method.run(...args);
    } catch {
      return invalidPath();
    }
  }

  handleIPC() {
    this.ipc.handle("Agent:fileOperation", (_event, root, operation, args) =>
      this.agentFileOperation(root, operation, args),
    );
    this.ipc.handle("FileManager:selectFile", async () => {
      return await this.selectFile();
    });

    this.ipc.handle("FileManager:selectFiles", async () => {
      return await this.selectFiles();
    });

    this.ipc.handle("FileManager:selectNewFile", async (event, name) => {
      return await this.selectNewFile(name);
    });

    this.ipc.handle("FileManager:getFileContent", async (event, file) => {
      return await this.getFileContent(file);
    });

    this.ipc.handle("FileManager:readFileForMerge", async (_event, filePath) =>
      this.readFileForMerge(filePath),
    );

    this.ipc.handle("FileManager:saveFile", async (event, path, content, expectedFingerprint) => {
      return await this.saveFile(path, content, expectedFingerprint);
    });

    this.ipc.handle(
      "FileManager:saveRecoverySnapshot",
      async (_event, root: string | null, snapshot: unknown) =>
        this.saveRecoverySnapshot(root, snapshot),
    );
    this.ipc.handle(
      "FileManager:listRecoverySnapshots",
      async (_event, root: string | null) =>
        (await this.getRecoveryStore(root))?.list() || [],
    );
    this.ipc.handle(
      "FileManager:readRecoverySnapshot",
      async (_event, root: string | null, id: string) =>
        (await this.getRecoveryStore(root))?.read(id) || null,
    );
    this.ipc.handle(
      "FileManager:deleteRecoverySnapshot",
      async (_event, root: string | null, id: string) =>
        (await this.getRecoveryStore(root))?.delete(id) || false,
    );
    this.ipc.handle(
      "FileManager:markRecoverySnapshotCommitted",
      async (_event, root: string | null, id: string, editVersion: number, diskFingerprint: string | null) =>
        (await this.getRecoveryStore(root))?.markCommitted(id, editVersion, diskFingerprint) || false,
    );
    this.ipc.handle(
      "FileManager:confirmUnsavedChanges",
      async (_event, fileId: string | number, fileName: string) => {
        return await this.confirmUnsavedChanges(fileId, fileName);
      },
    );

    this.ipc.handle(
      "FileManager:getFolderContent",
      async (event, dirPath: string) => {
        return await this.getFolderContent(dirPath);
      },
    );

    this.ipc.handle("FileManager:selectFolder", async () => {
      return await this.selectFolder();
    });

    this.ipc.handle(
      "FileManager:initializeFile",
      async (event, filePath: string) => {
        return await this.initializeFile(filePath);
      },
    );

    this.ipc.handle("FileManager:readImageFile", async (_event, filePath: string, context?: MarkdownImageReadContext) =>
      this.readImageFile(filePath, context),
    );

    this.ipc.handle(
      "FileManager:getFileChunk",
      async (event, filePath: string, startLine: number, lineCount: number) => {
        return await this.getFileChunk(filePath, startLine, lineCount);
      },
    );

    this.ipc.handle("FileManager:releaseFile", async (_event, filePath: string) => {
      return this.releaseFile(filePath);
    });

    this.ipc.handle(
      "FileManager:saveState",
      async (event, stateString: string) => {
        const saved = await this.saveState(stateString);
        if (this.window.forceQuit) {
          this.window.window?.close();
        }
        return saved;
      },
    );

    this.ipc.handle("FileManager:loadState", async () => {
      return (await this.loadState()) ?? null;
    });

    this.ipc.handle(
      "FileManager:saveWorkspaceState",
      async (_event, workspaceRoot: string, state: object) =>
        this.saveWorkspaceState(workspaceRoot, state),
    );

    this.ipc.handle(
      "FileManager:loadWorkspaceState",
      async (_event, workspaceRoot: string) =>
        this.loadWorkspaceState(workspaceRoot),
    );

    this.ipc.handle(
      "FileManager:resolveWorkspaceStatePath",
      async (_event, workspaceRoot: string, relativePath: string) =>
        this.resolveWorkspaceStatePath(workspaceRoot, relativePath),
    );

    this.ipc.handle(
      "FileManager:hasAgentApiKey",
      async (_event, providerId: string) =>
        Boolean(await this.window.app?.agentSecrets?.has?.(providerId)),
    );

    this.ipc.handle(
      "FileManager:setAgentApiKey",
      async (_event, providerId: string, apiKey: string) =>
        this.setAgentApiKey(providerId, apiKey),
    );

    this.ipc.handle(
      "FileManager:rename",
      async (event, oldPath: string, newPath: string) => {
        return await this.renameEntry(oldPath, newPath);
      },
    );

    this.ipc.handle(
      "FileManager:moveToTrash",
      async (_event, targetPath: unknown) => {
        return await this.moveToTrash(targetPath);
      },
    );

    this.ipc.handle(
      "FileManager:permanentlyDelete",
      async (_event, targetPath: unknown) => {
        return await this.permanentlyDelete(targetPath);
      },
    );

    this.ipc.handle(
      "FileManager:removeEntries",
      async (_event, action: unknown, paths: unknown) =>
        this.removeEntries(action, paths),
    );

    this.ipc.handle(
      "FileManager:createFile",
      async (
        event,
        dirPath: string,
        fileName: string,
        content: string = "",
        overwrite: boolean = false,
      ) => {
        return await this.createFile(dirPath, fileName, content, overwrite);
      },
    );

    this.ipc.handle(
      "FileManager:createFolder",
      async (event, dirPath: string, folderName: string) => {
        return await this.createFolder(dirPath, folderName);
      },
    );

    this.ipc.handle(
      "FileManager:copy",
      async (event, sourcePath: string, destPath: string) => {
        return await this.copyEntry(sourcePath, destPath);
      },
    );

    this.ipc.handle(
      "FileManager:move",
      async (event, sourcePath: string, destPath: string) => {
        return await this.moveEntry(sourcePath, destPath);
      },
    );

    this.ipc.handle(
      "FileManager:transferEntries",
      async (_event, mode: unknown, entries: unknown) =>
        this.transferEntries(mode, entries),
    );

    this.ipc.handle(
      "FileManager:duplicate",
      async (event, targetPath: string) => {
        return await this.duplicateEntry(targetPath);
      },
    );

    this.ipc.handle(
      "FileManager:duplicateEntries",
      async (_event, paths: unknown) => this.duplicateEntries(paths),
    );

    this.ipc.handle(
      "FileManager:revealInExplorer",
      async (event, targetPath: string) => {
        if (!validPath(targetPath)) return { success: false, code: "INVALID_PATH" };
        shell.showItemInFolder(targetPath);
        return { success: true };
      },
    );

    this.ipc.handle(
      "FileManager:pathExists",
      async (event, targetPath: string) => {
        if (!validPath(targetPath)) return false;
        return fsSync.existsSync(targetPath);
      },
    );

    this.ipc.handle(
      "FileManager:pathStatus",
      async (_event, targetPath: string) => {
        if (!validPath(targetPath))
          return { exists: false, code: "INVALID_PATH" };
        try {
          const stats = await fs.stat(targetPath);
          const isDirectory = stats.isDirectory();
          if (isDirectory) {
            try {
              await fs.access(targetPath, fsSync.constants.R_OK);
            } catch (error: any) {
              return {
                exists: true,
                isDirectory: true,
                readable: false,
                code: error?.code || "ACCESS_DENIED",
                error: error?.message,
              };
            }
          }
          return {
            exists: true,
            isDirectory,
            readable: true,
            size: isDirectory ? undefined : stats.size,
            mtimeMs: isDirectory ? undefined : stats.mtimeMs,
          };
        } catch (error: any) {
          if (error?.code === "ENOENT")
            return { exists: false, code: "SOURCE_NOT_FOUND" };
          return {
            exists: false,
            code: error?.code || "STAT_FAILED",
            error: error?.message,
          };
        }
      },
    );
  }

  async selectFile(): Promise<string | undefined> {
    if (!this.window.window) return undefined;

    const result = await dialog.showOpenDialog(this.window.window, {
      properties: ["openFile"],
    });
    if (result.canceled) {
      return undefined;
    }

    const filePath = result.filePaths[0];
    await this.window.pathAccess?.authorizeFile?.(filePath);
    return filePath;
  }

  async selectFiles(): Promise<string[] | undefined> {
    if (!this.window.window) return undefined;

    const result = await dialog.showOpenDialog(this.window.window, {
      properties: ["openFile", "multiSelections"],
    });

    if (result.canceled) {
      return undefined;
    }

    await Promise.all(result.filePaths.map((filePath) =>
      this.window.pathAccess?.authorizeFile?.(filePath)));
    return result.filePaths;
  }

  async selectNewFile(name: string): Promise<string | undefined> {
    if (!this.window.window) return undefined;

    const result = await dialog.showSaveDialog(this.window.window, {
      title: "Save File",
      defaultPath: name,
      buttonLabel: "Save",
    });

    if (result.canceled) {
      return undefined;
    }

    const filePath = result.filePath || undefined;
    if (filePath)
      await this.window.pathAccess?.authorizeFile?.(filePath, { allowMissing: true });
    return filePath;
  }

  private async canAccessPath(
    value: unknown,
    options: { allowMissing?: boolean; requireDirectory?: boolean; requireFile?: boolean } = {},
  ): Promise<boolean> {
    const access = this.window?.pathAccess;
    if (!access?.isAuthorized) return true;
    return access.isAuthorized(value, options);
  }

  async getFileContent(file: string[]): Promise<{} | undefined> {
    if (!Array.isArray(file) || !file.every(validPath)) {
      return Promise.resolve(undefined);
    }
    const fileContents: { [key: string]: string } = {};

    for (const filePath of file) {
      if (isAsarPath(filePath)) continue;
      try {
        if (!(await this.canAccessPath(filePath, { requireFile: true }))) continue;
        const stats = await fs.stat(filePath);
        if (!stats.isFile() || stats.size > MAX_FILE_CONTENT_BYTES) {
          console.error(`Refusing to read an oversized or special file: ${filePath}`);
          continue;
        }
        const content = await fs.readFile(filePath, "utf-8");
        fileContents[filePath] = content;
      } catch (error) {
        console.error(`Error reading file ${filePath}:`, error);
      }
    }

    return fileContents;
  }

  async readFileForMerge(filePath: unknown): Promise<{
    success: boolean;
    content?: string;
    fingerprint?: string;
    reason?: string;
  }> {
    const maximumBytes = 1024 * 1024;
    if (!validPath(filePath) || !path.isAbsolute(filePath) || isAsarPath(filePath))
      return { success: false, reason: "invalid-path" };
    if (!(await this.canAccessPath(filePath, { requireFile: true })))
      return { success: false, reason: "outside-workspace" };
    let handle: any = null;
    try {
      handle = await fs.open(filePath, "r");
      const before = await handle.stat();
      if (!before.isFile()) return { success: false, reason: "not-a-file" };
      if (before.size > maximumBytes) return { success: false, reason: "file-too-large" };
      const buffer = Buffer.alloc(maximumBytes + 1);
      let bytesRead = 0;
      while (bytesRead < buffer.length) {
        const part = await handle.read(
          buffer,
          bytesRead,
          buffer.length - bytesRead,
          bytesRead,
        );
        if (part.bytesRead === 0) break;
        bytesRead += part.bytesRead;
      }
      const after = await handle.stat();
      const currentPath = await fs.stat(filePath);
      if (before.dev !== after.dev || before.ino !== after.ino ||
          before.size !== after.size || before.mtimeMs !== after.mtimeMs ||
          after.dev !== currentPath.dev || after.ino !== currentPath.ino ||
          after.size !== currentPath.size || after.mtimeMs !== currentPath.mtimeMs ||
          bytesRead !== after.size)
        return { success: false, reason: "changed-during-read" };
      if (bytesRead > maximumBytes) return { success: false, reason: "file-too-large" };
      const bytes = buffer.subarray(0, bytesRead);
      if (looksBinary(bytes.subarray(0, BINARY_SAMPLE_SIZE)))
        return { success: false, reason: "binary-file" };
      let content: string;
      try { content = decodeUtf8(bytes); }
      catch { return { success: false, reason: "invalid-encoding" }; }
      return {
        success: true,
        content,
        fingerprint: `${after.size}:${after.mtimeMs}`,
      };
    } catch (error: any) {
      if (error?.code === "ENOENT") return { success: false, reason: "missing" };
      return { success: false, reason: "read-failed" };
    } finally {
      await handle?.close().catch(() => {});
    }
  }

  async saveFile(
    filePath: string,
    content: string,
    expectedFingerprint?: unknown,
  ): Promise<string | undefined> {
    if (!validPath(filePath) || typeof content !== "string") {
      return undefined;
    }
    if (!(await this.canAccessPath(filePath, { allowMissing: true }))) {
      console.error("Refusing to save a file outside the authorized workspace.");
      return undefined;
    }
    let ownWriteToken: symbol | null = null;
    try {
      const dir = path.dirname(filePath);

      if (expectedFingerprint !== undefined) {
        if (typeof expectedFingerprint !== "string" || expectedFingerprint.length > 128)
          throw Object.assign(new Error("Invalid expected disk fingerprint"), {
            code: "INVALID_FINGERPRINT",
          });
        try {
          const current = await fs.stat(filePath);
          if (!matchesExpectedDiskFingerprint(current, expectedFingerprint)) {
            throw Object.assign(new Error("File changed on disk"), {
              code: "FILE_CHANGED_ON_DISK",
            });
          }
        } catch {
          throw Object.assign(new Error("File changed on disk"), {
            code: "FILE_CHANGED_ON_DISK",
          });
        }
      } else {
        await fs.mkdir(dir, {
          recursive: true,
        });
      }

      ownWriteToken = this.window.watcher?.beginOwnWrite(filePath) || null;
      await atomicWriteFile(
        filePath,
        content,
        fs,
        typeof expectedFingerprint === "string" ? expectedFingerprint : undefined,
      );
      this.window.watcher?.commitOwnWrite(filePath, ownWriteToken);
      this.clearFileCache(filePath);
      await this.window.reloadSettingsFromDisk?.(filePath);

      return filePath;
    } catch (error) {
      this.window.watcher?.cancelOwnWrite(filePath, ownWriteToken);
      console.error("Error saving file:", error);
      throw error;
    }
  }

  private async getRecoveryStore(
    workspaceRoot: unknown,
  ): Promise<DirtyBufferRecoveryStore | null> {
    let requestedRoot: string;
    if (workspaceRoot === null || workspaceRoot === undefined || workspaceRoot === "") {
      requestedRoot = app.getPath("userData");
    } else if (validPath(workspaceRoot) && path.isAbsolute(workspaceRoot)) {
      requestedRoot = workspaceRoot;
    } else {
      return null;
    }
    const userDataRoot = typeof app?.getPath === "function"
      ? path.resolve(app.getPath("userData"))
      : null;
    if (userDataRoot && path.resolve(requestedRoot) === userDataRoot) {
      // The application's private recovery area is main-controlled.
    } else if (!(await this.canAccessPath(requestedRoot, { requireDirectory: true }))) {
      return null;
    }
    let root: string;
    try {
      root = await fs.realpath(requestedRoot);
    } catch {
      return null;
    }
    let store = this.recoveryStores.get(root);
    if (store) {
      this.recoveryStores.delete(root);
      this.recoveryStores.set(root, store);
      return store;
    }
    const pending = this.recoveryStoreLoads.get(root);
    if (pending) return pending;
    const load = (async () => {
      try {
        if (!(await fs.stat(root)).isDirectory()) return null;
        const created = new DirtyBufferRecoveryStore(root);
        this.recoveryStores.set(root, created);
        while (this.recoveryStores.size > 32)
          this.recoveryStores.delete(this.recoveryStores.keys().next().value as string);
        return created;
      } catch {
        return null;
      }
    })();
    this.recoveryStoreLoads.set(root, load);
    try { return await load; }
    finally {
      if (this.recoveryStoreLoads.get(root) === load)
        this.recoveryStoreLoads.delete(root);
    }
  }

  async saveRecoverySnapshot(
    workspaceRoot: unknown,
    snapshotValue: unknown,
  ): Promise<{ success: boolean; id?: string; reason?: string }> {
    if (!snapshotValue || typeof snapshotValue !== "object" ||
        Array.isArray(snapshotValue))
      return { success: false, reason: "INVALID_SNAPSHOT" };
    const snapshot = snapshotValue as Record<string, unknown>;
    if (typeof snapshot.content !== "string" ||
        typeof snapshot.displayName !== "string" ||
        !Number.isSafeInteger(snapshot.lineCount) ||
        !Number.isSafeInteger(snapshot.editVersion))
      return { success: false, reason: "INVALID_SNAPSHOT" };

    const store = await this.getRecoveryStore(workspaceRoot);
    if (!store) return { success: false, reason: "INVALID_WORKSPACE" };
    let record: DirtyBufferRecoveryInput;
    if (typeof snapshot.filePath === "string" && validPath(snapshot.filePath) &&
        path.isAbsolute(snapshot.filePath)) {
      let filePath = path.resolve(snapshot.filePath);
      try {
        filePath = await fs.realpath(filePath);
      } catch {
        try {
          filePath = path.join(
            await fs.realpath(path.dirname(filePath)),
            path.basename(filePath),
          );
        } catch { /* Keep the normalized path when the original parent is gone. */ }
      }
      const relative = path.relative(store.root, filePath);
      const relativePath = relative === "" || (relative !== ".." &&
        !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
        ? relative.split(path.sep).join("/")
        : null;
      record = {
        identity: `path:${relativePath ?? filePath}`,
        kind: "path",
        filePath,
        relativePath,
        displayName: snapshot.displayName,
        content: snapshot.content,
        lineCount: snapshot.lineCount as number,
        editVersion: snapshot.editVersion as number,
        diskFingerprint: typeof snapshot.diskFingerprint === "string"
          ? snapshot.diskFingerprint : null,
        mergeBaseContent: typeof snapshot.mergeBaseContent === "string"
          ? snapshot.mergeBaseContent : null,
      };
    } else if (typeof snapshot.untitledId === "string" &&
        /^[A-Za-z0-9._-]{1,160}$/.test(snapshot.untitledId)) {
      record = {
        identity: `untitled:${snapshot.untitledId}`,
        kind: "untitled",
        displayName: snapshot.displayName,
        content: snapshot.content,
        lineCount: snapshot.lineCount as number,
        editVersion: snapshot.editVersion as number,
      };
    } else {
      return { success: false, reason: "INVALID_SNAPSHOT" };
    }
    return store.save(record);
  }

  confirmUnsavedChanges(
    fileId: string | number,
    fileName: string,
  ): Promise<UnsavedCloseChoice> {
    const validFileId =
      (typeof fileId === "string" && fileId.length > 0) ||
      (typeof fileId === "number" && Number.isSafeInteger(fileId));
    if (
      !validFileId ||
      typeof fileName !== "string" ||
      !this.window.window
    ) return Promise.resolve("cancel");

    const identity = `${typeof fileId}:${fileId}`;
    const pending = this.unsavedChangePrompts.get(identity);
    if (pending) return pending;

    const queued = this.unsavedChangeDialogQueue.then(async () => {
      if (!this.window.window) return "cancel" as const;
      try {
        const { response } = await dialog.showMessageBox(this.window.window, {
          type: "warning",
          buttons: ["Save", "Don't Save", "Cancel"],
          defaultId: 0,
          cancelId: 2,
          message: `Do you want to save the changes you made to "${fileName}"?`,
          detail: "Your changes will be lost if you don't save them.",
        });

        if (response === 0) return "save" as const;
        if (response === 1) return "dontSave" as const;
        return "cancel" as const;
      } catch {
        return "cancel" as const;
      }
    });
    this.unsavedChangeDialogQueue = queued.then(() => undefined, () => undefined);

    let confirmation: Promise<UnsavedCloseChoice>;
    confirmation = queued.finally(() => {
      if (this.unsavedChangePrompts.get(identity) === confirmation) {
        this.unsavedChangePrompts.delete(identity);
      }
    });
    this.unsavedChangePrompts.set(identity, confirmation);
    return confirmation;
  }

  async getFolderContent(dirPath: string): Promise<FileItem[]> {
    if (!dirPath) return [];
    if (!(await this.canAccessPath(dirPath, { requireDirectory: true })))
      return [];
    try {
      const entries = await fs.readdir(dirPath, { withFileTypes: true });
      const items: Array<FileItem | null> = Array(entries.length).fill(null);
      let nextEntryIndex = 0;
      const workerCount = Math.min(MAX_FOLDER_ENTRY_CLASSIFIERS, entries.length);
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (nextEntryIndex < entries.length) {
            const index = nextEntryIndex++;
            const entry = entries[index];
            const name = typeof entry === "string" ? entry : entry?.name;
            if (typeof name !== "string" || !name) continue;
            const fullPath = path.join(dirPath, name);
            try {
              let isDirectory = entry?.isDirectory?.() === true;
              const isRegularFile = entry?.isFile?.() === true;

              // Dirents classify regular entries without a stat. Symlinks and
              // opaque entries are followed by the existing archive-aware stat.
              if (!isDirectory && !isRegularFile) {
                const stats = await statOpaqueEntry(fullPath);
                isDirectory = stats.isDirectory();
              }

              items[index] = {
                name,
                path: fullPath,
                type: isDirectory ? "folder" : "file",
              };
            } catch (error: any) {
              if (error?.code !== "ENOENT") {
                console.warn("Skipping an unreadable file explorer entry:", {
                  path: fullPath,
                  code: error?.code || "ENTRY_CLASSIFICATION_FAILED",
                  message: error?.message || String(error),
                });
              }
            }
          }
        }),
      );

      return items.filter((item): item is FileItem => item !== null).sort((a, b) => {
        if (a.type === b.type) {
          return a.name.localeCompare(b.name);
        }
        return a.type === "folder" ? -1 : 1;
      });
    } catch (error: any) {
      if (error?.code !== "ENOENT")
        console.error("Erreur lors de la lecture du dossier :", error);
      return [];
    }
  }

  async selectFolder(): Promise<string | undefined> {
    if (!this.window.window) return undefined;

    const { canceled, filePaths } = await dialog.showOpenDialog(
      this.window.window,
      {
        properties: ["openDirectory"],
      },
    );

    if (canceled || filePaths.length === 0) {
      return undefined;
    }

    await this.window.pathAccess?.authorizeRoot?.(filePaths[0]);
    return filePaths[0];
  }

  async renameEntry(
    oldPath: string,
    newPath: string,
  ): Promise<FileOperationResult> {
    try {
      if (
        typeof oldPath !== "string" ||
        typeof newPath !== "string" ||
        !validPath(oldPath) ||
        !validPath(newPath)
      ) {
        return {
          success: false,
          code: "INVALID_PATH",
          error: "Les chemins de renommage sont invalides.",
        };
      }
      const oldResolved = path.resolve(oldPath);
      const newResolved = path.resolve(newPath);
      if (
        path.dirname(oldResolved) !== path.dirname(newResolved) ||
        validateEntryName(path.basename(newResolved))
      ) {
        return {
          success: false,
          code: "INVALID_NAME",
          error: "Invalid file name.",
        };
      }
      if (!(await this.canAccessPath(oldPath)) ||
          !(await this.canAccessPath(newPath, { allowMissing: true }))) {
        return {
          success: false,
          code: "OUTSIDE_WORKSPACE",
          error: "The path must remain inside the authorized workspace.",
        };
      }
      const sourceStats = await fs.stat(oldPath);
      if (oldResolved === newResolved)
        return {
          success: true,
          path: newPath,
          type: sourceStats.isDirectory() ? "folder" : "file",
        };
      let destinationStats: any = null;
      try {
        destinationStats = await fs.stat(newPath);
      } catch (error: any) {
        if (error?.code !== "ENOENT") throw error;
      }
      const sameEntry =
        destinationStats &&
        sourceStats.dev === destinationStats.dev &&
        sourceStats.ino === destinationStats.ino;
      if (destinationStats && !sameEntry) {
        return {
          success: false,
          code: "TARGET_EXISTS",
          error: "A file or folder with this name already exists.",
        };
      }

      if (sameEntry) {
        const temporaryPath = path.join(
          path.dirname(oldResolved),
          `.${path.basename(oldResolved)}.nce-rename-${crypto.randomUUID()}`,
        );
        await fs.rename(oldPath, temporaryPath);
        try {
          await fs.rename(temporaryPath, newPath);
        } catch (error) {
          try {
            await fs.rename(temporaryPath, oldPath);
          } catch (rollbackError) {
            console.error("Case-only rename rollback failed:", rollbackError);
          }
          throw error;
        }
      } else {
        await fs.rename(oldPath, newPath);
      }
      this.clearFileCache(oldPath);
      this.clearFileCache(newPath);
      return {
        success: true,
        path: newPath,
        type: sourceStats.isDirectory() ? "folder" : "file",
      };
    } catch (error: any) {
      if (error?.code !== "ENOENT")
        console.error("Error renaming entry:", error);
      return {
        success: false,
        code:
          error?.code === "ENOENT"
            ? "SOURCE_NOT_FOUND"
            : error?.code === "EEXIST" || error?.code === "ENOTEMPTY"
              ? "TARGET_EXISTS"
              : error?.code === "EACCES" || error?.code === "EPERM"
                ? "PERMISSION_DENIED"
                : "RENAME_FAILED",
        error: error?.message || "Rename failed.",
      };
    }
  }

  private async withDeletionLock<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.deletionQueue;
    let release!: () => void;
    this.deletionQueue = new Promise<void>((resolve) => { release = resolve; });
    await previous.catch(() => {});
    try {
      return await operation();
    } finally {
      release();
    }
  }

  private async validateDeletionTarget(targetValue: unknown): Promise<
    | { path: string; root: string; type: "file" | "folder"; isSymbolicLink: boolean }
    | FileOperationResult
  > {
    if (!validPath(targetValue) || targetValue !== targetValue.trim())
      return invalidPath();
    const targetPath = path.resolve(targetValue);
    if (!path.isAbsolute(targetValue) || targetPath === path.parse(targetPath).root)
      return invalidPath();

    const watchedRoot = this.window.watcher?.getWatchedPath?.();
    if (!validPath(watchedRoot) || !path.isAbsolute(watchedRoot)) {
      return {
        success: false,
        code: "NO_ACTIVE_WORKSPACE",
        error: "Open a workspace before deleting files.",
      };
    }

    const lexicalRoot = path.resolve(watchedRoot);
    if (lexicalRoot === path.parse(lexicalRoot).root) {
      return {
        success: false,
        code: "PROTECTED_PATH",
        error: "A filesystem root cannot be used as an NCE workspace.",
      };
    }
    const lexicalRelative = path.relative(lexicalRoot, targetPath);
    if (targetPath === lexicalRoot) {
      return {
        success: false,
        code: "PROTECTED_PATH",
        error: "The workspace root and NCE internal files cannot be deleted.",
      };
    }
    if (
      lexicalRelative === ".." ||
      lexicalRelative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(lexicalRelative)
    ) {
      return {
        success: false,
        code: "OUTSIDE_WORKSPACE",
        error: "The path must remain inside the active workspace.",
      };
    }
    if (NceWorkspaceStorage.isInternalPath(targetPath, watchedRoot)) {
      return {
        success: false,
        code: "PROTECTED_PATH",
        error: "The workspace root and NCE internal files cannot be deleted.",
      };
    }

    try {
      const [root, stats] = await Promise.all([
        fs.realpath(watchedRoot),
        fs.lstat(targetPath),
      ]);
      if (root === path.parse(root).root) {
        return {
          success: false,
          code: "PROTECTED_PATH",
          error: "A filesystem root cannot be used as an NCE workspace.",
        };
      }
      const relativeTarget = path.relative(path.resolve(watchedRoot), targetPath);
      const relativeRealRoot = path.relative(root, targetPath);
      const insideLexicalRoot = relativeTarget !== ".." &&
        !relativeTarget.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relativeTarget);
      if (
        !insideLexicalRoot ||
        path.resolve(watchedRoot) === targetPath ||
        targetPath === root ||
        relativeRealRoot === "" ||
        NceWorkspaceStorage.isInternalPath(targetPath, watchedRoot)
      ) {
        return {
          success: false,
          code: "PROTECTED_PATH",
          error: "The workspace root and NCE internal files cannot be deleted.",
        };
      }

      const parentRealPath = await fs.realpath(path.dirname(targetPath));
      const relativeParent = path.relative(root, parentRealPath);
      if (
        relativeParent === ".." ||
        relativeParent.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relativeParent)
      ) {
        return {
          success: false,
          code: "OUTSIDE_WORKSPACE",
          error: "The path must remain inside the active workspace.",
        };
      }

      const isSymbolicLink = stats.isSymbolicLink();
      if (!isSymbolicLink) {
        const realTargetPath = await fs.realpath(targetPath);
        const relativeTargetReal = path.relative(root, realTargetPath);
        if (
          relativeTargetReal === ".." ||
          relativeTargetReal.startsWith(`..${path.sep}`) ||
          path.isAbsolute(relativeTargetReal)
        ) {
          return {
            success: false,
            code: "OUTSIDE_WORKSPACE",
            error: "The path must remain inside the active workspace.",
          };
        }
      }

      if (!stats.isFile() && !stats.isDirectory() && !isSymbolicLink) {
        return {
          success: false,
          code: "UNSUPPORTED_ENTRY_TYPE",
          error: "This file system entry type cannot be deleted from NCE.",
        };
      }
      return {
        path: targetPath,
        root,
        type: stats.isDirectory() ? "folder" : "file",
        isSymbolicLink,
      };
    } catch (error: any) {
      const code = error?.code === "ENOENT"
        ? "SOURCE_NOT_FOUND"
        : error?.code === "EACCES" || error?.code === "EPERM"
          ? "PERMISSION_DENIED"
          : "PATH_VALIDATION_FAILED";
      return {
        success: false,
        code,
        error: code === "SOURCE_NOT_FOUND"
          ? "The file or folder no longer exists."
          : code === "PERMISSION_DENIED"
            ? "NCE does not have permission to access this path."
            : "NCE could not safely validate this path.",
      };
    }
  }

  private runDeletionOperation(
    targetValue: unknown,
    operation: () => Promise<FileOperationResult>,
  ): Promise<FileOperationResult> {
    if (!validPath(targetValue) || !path.isAbsolute(targetValue) ||
        targetValue !== targetValue.trim()) return Promise.resolve(invalidPath());
    const key = process.platform === "win32"
      ? path.resolve(targetValue).toLowerCase()
      : path.resolve(targetValue);
    const existing = this.pendingDeletionOperations.get(key);
    if (existing) return existing;
    let pending: Promise<FileOperationResult>;
    pending = this.withDeletionLock(operation).finally(() => {
      if (this.pendingDeletionOperations.get(key) === pending)
        this.pendingDeletionOperations.delete(key);
    });
    this.pendingDeletionOperations.set(key, pending);
    return pending;
  }

  moveToTrash(targetValue: unknown): Promise<FileOperationResult> {
    return this.runDeletionOperation(targetValue, async () => {
      const validated = await this.validateDeletionTarget(targetValue);
      if ("success" in validated) return validated;
      try {
        // Recheck the entry immediately before invoking the OS API. lstat keeps
        // symlinks as links instead of resolving their targets.
        const latestValidation = await this.validateDeletionTarget(validated.path);
        if ("success" in latestValidation) return latestValidation;
        const latest = await fs.lstat(validated.path);
        if (
          latest.isSymbolicLink() !== validated.isSymbolicLink ||
          (latest.isDirectory() ? "folder" : "file") !== validated.type
        ) {
          return {
            success: false,
            action: "trash",
            code: "PATH_CHANGED",
            error: "The file system entry changed before it could be moved.",
          };
        }
        const currentRoot = this.window.watcher?.getWatchedPath?.();
        if (!validPath(currentRoot) || path.resolve(await fs.realpath(currentRoot)) !== path.resolve(validated.root)) {
          return {
            success: false,
            action: "trash",
            code: "WORKSPACE_CHANGED",
            error: "The active workspace changed. Try again.",
          };
        }
        await this.trashItem(validated.path);
        this.clearFileCache(validated.path);
        return {
          success: true,
          action: "trash",
          path: validated.path,
          type: validated.type,
        };
      } catch (error: any) {
        const code = error?.code === "ENOENT"
          ? "SOURCE_NOT_FOUND"
          : error?.code === "EACCES" || error?.code === "EPERM"
            ? "PERMISSION_DENIED"
            : error?.code === "EBUSY" || error?.code === "ETXTBSY"
              ? "ENTRY_BUSY"
              : "TRASH_FAILED";
        console.warn("[FileManager] Move to Trash failed", { code });
        return {
          success: false,
          action: "trash",
          code,
          path: validated.path,
          type: validated.type,
          error: code === "SOURCE_NOT_FOUND"
            ? "The file or folder no longer exists."
            : code === "PERMISSION_DENIED"
              ? "NCE does not have permission to move this item to the Trash."
              : code === "ENTRY_BUSY"
                ? "The file or folder is currently in use."
                : "The system could not move this item to the Trash.",
        };
      }
    });
  }

  permanentlyDelete(targetValue: unknown): Promise<FileOperationResult> {
    return this.runDeletionOperation(targetValue, async () => {
      const validated = await this.validateDeletionTarget(targetValue);
      if ("success" in validated) return validated;
      try {
        const latestValidation = await this.validateDeletionTarget(validated.path);
        if ("success" in latestValidation) return latestValidation;
        const latest = await fs.lstat(validated.path);
        if (
          latest.isSymbolicLink() !== validated.isSymbolicLink ||
          (latest.isDirectory() ? "folder" : "file") !== validated.type
        ) {
          return {
            success: false,
            action: "permanent-delete",
            code: "PATH_CHANGED",
            error: "The file system entry changed before it could be deleted.",
          };
        }
        const currentRoot = this.window.watcher?.getWatchedPath?.();
        if (!validPath(currentRoot) || path.resolve(await fs.realpath(currentRoot)) !== path.resolve(validated.root)) {
          return {
            success: false,
            action: "permanent-delete",
            code: "WORKSPACE_CHANGED",
            error: "The active workspace changed. Try again.",
          };
        }
        await fs.rm(validated.path, { recursive: true, force: false });
        this.clearFileCache(validated.path);
        return {
          success: true,
          action: "permanent-delete",
          path: validated.path,
          type: validated.type,
        };
      } catch (error: any) {
        const code = error?.code === "ENOENT"
          ? "SOURCE_NOT_FOUND"
          : error?.code === "EACCES" || error?.code === "EPERM"
            ? "PERMISSION_DENIED"
            : error?.code === "EBUSY" || error?.code === "ETXTBSY"
              ? "ENTRY_BUSY"
              : "DELETE_FAILED";
        console.warn("[FileManager] Permanent deletion failed", { code });
        return {
          success: false,
          action: "permanent-delete",
          code,
          path: validated.path,
          type: validated.type,
          error: code === "SOURCE_NOT_FOUND"
            ? "The file or folder no longer exists."
            : code === "PERMISSION_DENIED"
              ? "NCE does not have permission to delete this item."
              : code === "ENTRY_BUSY"
                ? "The file or folder is currently in use."
                : "The file or folder could not be permanently deleted.",
        };
      }
    });
  }

  async createFile(
    dirPath: string,
    fileName: string,
    content: string = "",
    overwrite: boolean = false,
  ): Promise<FileOperationResult> {
    if (
      !validPath(dirPath) ||
      !validName(fileName) ||
      typeof content !== "string" ||
      typeof overwrite !== "boolean"
    )
      return invalidPath();
    if (!(await this.canAccessPath(dirPath, { requireDirectory: true })))
      return { success: false, code: "OUTSIDE_WORKSPACE", error: "The folder must remain inside the authorized workspace." };
    const fullPath = path.join(dirPath, fileName);
    try {
      if (fsSync.existsSync(fullPath) && !overwrite) {
        return {
          success: false,
          code: "FILE_ALREADY_EXISTS",
          error: "Ce fichier existe déjà.",
        };
      }
      await fs.mkdir(path.dirname(fullPath), { recursive: true });
      await fs.writeFile(
        fullPath,
        content,
        overwrite ? undefined : { flag: "wx" },
      );
      this.clearFileCache(fullPath);
      return { success: true, path: fullPath };
    } catch (error: any) {
      console.error("Error creating file:", error);
      return {
        success: false,
        code:
          error?.code === "EEXIST"
            ? "FILE_ALREADY_EXISTS"
            : error?.code === "EACCES" || error?.code === "EPERM"
              ? "PERMISSION_DENIED"
              : "CREATE_FAILED",
        error: error?.message || "Create file failed.",
      };
    }
  }

  async createFolder(
    dirPath: string,
    folderName: string,
  ): Promise<FileOperationResult> {
    if (!validPath(dirPath) || !validName(folderName)) return invalidPath();
    if (!(await this.canAccessPath(dirPath, { requireDirectory: true })))
      return { success: false, code: "OUTSIDE_WORKSPACE", error: "The folder must remain inside the authorized workspace." };
    const fullPath = path.join(dirPath, folderName);
    try {
      if (fsSync.existsSync(fullPath)) {
        return { success: false, error: "Ce dossier existe déjà." };
      }
      await fs.mkdir(fullPath, { recursive: true });
      return { success: true, path: fullPath };
    } catch (error: any) {
      console.error("Error creating folder:", error);
      return {
        success: false,
        error: error?.message || "Create folder failed.",
      };
    }
  }

  async copyEntry(
    sourcePath: string,
    destPath: string,
    { rejectSymbolicLinks = false }: { rejectSymbolicLinks?: boolean } = {},
  ): Promise<FileOperationResult> {
    if (!validPath(sourcePath) || !validPath(destPath)) return invalidPath();
    if (!(await this.canAccessPath(sourcePath)) ||
        !(await this.canAccessPath(destPath, { allowMissing: true })))
      return { success: false, code: "OUTSIDE_WORKSPACE", error: "The path must remain inside the authorized workspace." };
    try {
      await copyPathExclusive(sourcePath, destPath, rejectSymbolicLinks);
      this.clearFileCache(destPath);
      return { success: true, path: destPath };
    } catch (error: any) {
      console.error("Error copying entry:", error);
      return {
        success: false,
        code: error?.code === "EEXIST" || error?.code === "ENOTEMPTY"
          ? "DESTINATION_EXISTS"
          : error?.code,
        error: error?.message || "Copy failed.",
      };
    }
  }

  async moveEntry(
    sourcePath: string,
    destPath: string,
  ): Promise<FileOperationResult> {
    if (!validPath(sourcePath) || !validPath(destPath)) return invalidPath();
    if (!(await this.canAccessPath(sourcePath)) ||
        !(await this.canAccessPath(destPath, { allowMissing: true })))
      return { success: false, code: "OUTSIDE_WORKSPACE", error: "The path must remain inside the authorized workspace." };
    try {
      await movePathWithoutOverwrite(sourcePath, destPath);
      this.clearFileCache(sourcePath);
      this.clearFileCache(destPath);
      return { success: true, path: destPath };
    } catch (error: any) {
      console.error("Error moving entry:", error);
      return {
        success: false,
        code: error?.code === "EEXIST" || error?.code === "ENOTEMPTY"
          ? "DESTINATION_EXISTS"
          : error?.code,
        error: error?.message || "Move failed.",
      };
    }
  }

  private async requestTransferConflictDecision(
    sourcePath: string,
    destinationPath: string,
    remainingCount: number,
  ): Promise<{ action: "keep-both" | "skip" | "cancel"; applyToRemaining: boolean }> {
    if (!this.window?.window) return { action: "skip", applyToRemaining: true };
    try {
      const { response, checkboxChecked } = await dialog.showMessageBox(this.window.window, {
        type: "warning",
        title: "Destination already exists",
        message: `An item named “${path.basename(destinationPath)}” already exists.`,
        detail: `NCE keeps existing data safe. “${path.basename(sourcePath)}” will not replace the destination.`,
        buttons: ["Keep Both", "Skip", "Cancel"],
        defaultId: 0,
        cancelId: 2,
        checkboxLabel: remainingCount > 1
          ? "Apply this choice to remaining conflicts"
          : undefined,
        checkboxChecked: false,
        noLink: true,
      });
      return {
        action: response === 0 ? "keep-both" : response === 1 ? "skip" : "cancel",
        applyToRemaining: checkboxChecked === true,
      };
    } catch (error) {
      console.warn("Unable to show transfer conflict dialog:", error);
      return { action: "skip", applyToRemaining: true };
    }
  }

  private async nextKeepBothPath(
    sourcePath: string,
    destinationPath: string,
    reservedPaths: Set<string>,
  ): Promise<string | null> {
    const sourceStats = await fs.lstat(sourcePath);
    const ext = sourceStats.isDirectory() ? "" : path.extname(path.basename(destinationPath));
    const name = path.basename(destinationPath);
    const base = ext ? name.slice(0, -ext.length) : name;
    const dir = path.dirname(destinationPath);
    for (let index = 1; index <= 1000; index++) {
      const suffix = index === 1 ? " copy" : ` copy ${index}`;
      const candidate = path.join(dir, `${base}${suffix}${ext}`);
      const key = process.platform === "win32" ? candidate.toLowerCase() : candidate;
      if (reservedPaths.has(key)) continue;
      try {
        await fs.lstat(candidate);
        continue;
      } catch (error: any) {
        if (error?.code !== "ENOENT") throw error;
      }
      reservedPaths.add(key);
      return candidate;
    }
    return null;
  }

  async transferEntries(
    modeValue: unknown,
    entriesValue: unknown,
  ): Promise<{ success: boolean; results: TransferEntryResult[]; code?: string }> {
    return this.transferEntriesCore(modeValue, entriesValue, false);
  }

  async importExternalEntries(
    sourcePathsValue: unknown,
    destinationFolderValue: unknown,
  ): Promise<{ success: boolean; results: TransferEntryResult[]; code?: string }> {
    if (!Array.isArray(sourcePathsValue) || sourcePathsValue.length === 0 ||
        sourcePathsValue.length > 1000 || !validPath(destinationFolderValue)) {
      return { success: false, code: "INVALID_OPERATION", results: [] };
    }
    const activeRoot = this.window.watcher?.getWatchedPath?.();
    if (!validPath(activeRoot))
      return { success: false, code: "WORKSPACE_NOT_ACTIVE", results: [] };
    const destinationFolder = path.resolve(destinationFolderValue);
    const workspacePath = path.resolve(activeRoot);
    let realRoot: string;
    let realDestination: string;
    try {
      [realRoot, realDestination] = await Promise.all([
        fs.realpath(activeRoot),
        fs.realpath(destinationFolder),
      ]);
    } catch {
      return { success: false, code: "INVALID_DESTINATION", results: [] };
    }
    if (!isPathInside(workspacePath, destinationFolder, path) ||
        !isPathInside(realRoot, realDestination, path) ||
        !(await this.canAccessPath(destinationFolder, { requireDirectory: true }))) {
      return { success: false, code: "INVALID_DESTINATION", results: [] };
    }

    const requests: TransferEntryRequest[] = [];
    const failures: TransferEntryResult[] = [];
    const seen = new Set<string>();
    for (const candidate of sourcePathsValue) {
      if (!validPath(candidate) || candidate.length > 32768) {
        failures.push({
          sourcePath: typeof candidate === "string" ? candidate.slice(0, 32768) : "",
          destinationPath: "",
          success: false,
          code: "INVALID_PATH",
        });
        continue;
      }
      let authorizedPath: string | null = null;
      try {
        authorizedPath = await this.window.pathAccess?.authorizeExternal?.(candidate) || null;
      } catch {}
      if (!authorizedPath) {
        failures.push({
          sourcePath: candidate,
          destinationPath: "",
          success: false,
          code: "SOURCE_NOT_AUTHORIZED",
        });
        continue;
      }
      const sourcePath = path.resolve(authorizedPath);
      const sourceKey = process.platform === "win32" ? sourcePath.toLowerCase() : sourcePath;
      const name = pathImplementation(candidate).basename(candidate);
      if (!name || name === "." || name === "..") {
        failures.push({ sourcePath, destinationPath: "", success: false, code: "INVALID_PATH" });
        continue;
      }
      const destinationPath = path.join(destinationFolder, name);
      const destinationKey = process.platform === "win32"
        ? destinationPath.toLowerCase()
        : destinationPath;
      const importKey = `${sourceKey}\n${destinationKey}`;
      if (seen.has(importKey)) {
        failures.push({
          sourcePath,
          destinationPath,
          success: true,
          noOp: true,
          path: destinationPath,
        });
        continue;
      }
      seen.add(importKey);
      requests.push({
        sourcePath,
        destinationPath,
      });
    }
    const transferred = requests.length
      ? await this.transferEntriesCore("copy", requests, true)
      : { success: true, results: [] as TransferEntryResult[] };
    const results = [...transferred.results, ...failures];
    return { success: results.every((result) => result.success), results };
  }

  private async transferEntriesCore(
    modeValue: unknown,
    entriesValue: unknown,
    allowExternalSources: boolean,
  ): Promise<{ success: boolean; results: TransferEntryResult[]; code?: string }> {
    if ((modeValue !== "copy" && modeValue !== "move") ||
        !Array.isArray(entriesValue) || entriesValue.length === 0 ||
        entriesValue.length > 1000) {
      return { success: false, code: "INVALID_OPERATION", results: [] };
    }
    const activeRoot = this.window.watcher?.getWatchedPath?.();
    if (!validPath(activeRoot))
      return { success: false, code: "WORKSPACE_NOT_ACTIVE", results: [] };
    let realRoot: string;
    try {
      realRoot = await fs.realpath(activeRoot);
    } catch {
      return { success: false, code: "WORKSPACE_NOT_ACTIVE", results: [] };
    }
    const workspacePath = path.resolve(activeRoot);
    const rootResolved = path.resolve(realRoot);

    const results: TransferEntryResult[] = [];
    const destinations = new Set<string>();
    let batchConflictAction: "keep-both" | "skip" | "cancel" | null = null;
    let applyBatchConflictAction = false;
    entryLoop: for (let entryIndex = 0; entryIndex < entriesValue.length; entryIndex++) {
      const value = entriesValue[entryIndex];
      const request = value as Partial<TransferEntryRequest> | null;
      const sourceValue = request?.sourcePath;
      const destinationValue = request?.destinationPath;
      if (!validPath(sourceValue) || !validPath(destinationValue)) {
        results.push({
          sourcePath: typeof sourceValue === "string" ? sourceValue : "",
          destinationPath: typeof destinationValue === "string" ? destinationValue : "",
          success: false,
          code: "INVALID_PATH",
        });
        continue;
      }
      const sourcePath = path.resolve(sourceValue);
      const destinationPath = path.resolve(destinationValue);
      const resultBase = { sourcePath, destinationPath };
      const destinationKey = process.platform === "win32"
        ? destinationPath.toLowerCase()
        : destinationPath;
      let collisionDetected = destinations.has(destinationKey);
      if (!collisionDetected) destinations.add(destinationKey);

      const sourceInsideWorkspace = isPathInside(workspacePath, sourcePath, path);
      if ((!allowExternalSources && !sourceInsideWorkspace) ||
          sourcePath === workspacePath || sourcePath === rootResolved ||
          destinationPath === workspacePath || destinationPath === rootResolved ||
          !isPathInside(workspacePath, destinationPath, path) ||
          (sourceInsideWorkspace && isProtectedWorkspacePath(workspacePath, sourcePath)) ||
          isProtectedWorkspacePath(workspacePath, destinationPath)) {
        results.push({ ...resultBase, success: false, code: "OUTSIDE_WORKSPACE" });
        continue;
      }

      try {
        const [realSource, realDestinationParent, sourceStats] = await Promise.all([
          fs.realpath(sourcePath),
          fs.realpath(path.dirname(destinationPath)),
          fs.lstat(sourcePath),
        ]);
        const sourceAuthorized = allowExternalSources
          ? await this.canAccessPath(realSource)
          : isPathInside(realRoot, realSource, path);
        if (!sourceAuthorized ||
            !isPathInside(realRoot, realDestinationParent, path) ||
            !(await this.canAccessPath(sourcePath)) ||
            !(await this.canAccessPath(destinationPath, { allowMissing: true }))) {
          results.push({ ...resultBase, success: false, code: "OUTSIDE_WORKSPACE" });
          continue;
        }
        const samePath = process.platform === "win32"
          ? sourcePath.toLowerCase() === destinationPath.toLowerCase()
          : sourcePath === destinationPath;
        if (samePath) {
          results.push({ ...resultBase, success: true, noOp: true });
          continue;
        }
        if (sourceStats.isDirectory() && isPathInside(sourcePath, destinationPath, path)) {
          results.push({ ...resultBase, success: false, code: "INVALID_DESTINATION" });
          continue;
        }
        let targetPath = destinationPath;
        for (let attempt = 0; attempt < 1000; attempt++) {
          if (collisionDetected) {
            const decision: {
              action: "keep-both" | "skip" | "cancel";
              applyToRemaining: boolean;
            } = applyBatchConflictAction && batchConflictAction
              ? { action: batchConflictAction, applyToRemaining: true }
              : await this.requestTransferConflictDecision(
                  sourcePath,
                  destinationPath,
                  entriesValue.length - entryIndex,
                );
            if (decision.applyToRemaining) {
              batchConflictAction = decision.action;
              applyBatchConflictAction = true;
            }
            if (decision.action === "skip") {
              results.push({ ...resultBase, success: false, skipped: true, code: "SKIPPED" });
              continue entryLoop;
            }
            if (decision.action === "cancel") {
              results.push({ ...resultBase, success: false, canceled: true, code: "CANCELED" });
              for (let remainingIndex = entryIndex + 1; remainingIndex < entriesValue.length; remainingIndex++) {
                const remaining = entriesValue[remainingIndex] as Partial<TransferEntryRequest> | null;
                results.push({
                  sourcePath: typeof remaining?.sourcePath === "string" ? remaining.sourcePath : "",
                  destinationPath: typeof remaining?.destinationPath === "string" ? remaining.destinationPath : "",
                  success: false,
                  canceled: true,
                  code: "CANCELED",
                });
              }
              break entryLoop;
            }
            const keepBoth = await this.nextKeepBothPath(sourcePath, destinationPath, destinations);
            if (!keepBoth) {
              results.push({ ...resultBase, success: false, code: "NO_AVAILABLE_NAME" });
              continue entryLoop;
            }
            targetPath = keepBoth;
            collisionDetected = false;
          }

          const targetResultBase = { sourcePath, destinationPath: targetPath };
          if (modeValue === "copy" && request?.workingCopy !== undefined) {
            if (typeof request.workingCopy !== "string" ||
                Buffer.byteLength(request.workingCopy, "utf8") > MAX_FILE_CONTENT_BYTES ||
                !sourceStats.isFile()) {
              results.push({ ...targetResultBase, success: false, code: "INVALID_WORKING_COPY" });
              continue entryLoop;
            }
            try {
              const handle = await fs.open(targetPath, "wx");
              try { await handle.writeFile(request.workingCopy, "utf8"); }
              finally { await handle.close(); }
              this.clearFileCache(targetPath);
              results.push({ ...targetResultBase, success: true, path: targetPath });
              continue entryLoop;
            } catch (error: any) {
              if (error?.code === "EEXIST" || error?.code === "ENOTEMPTY") {
                collisionDetected = true;
                continue;
              }
              throw error;
            }
          }
          const transferResult = modeValue === "move"
            ? await this.moveEntry(sourcePath, targetPath)
            : await this.copyEntry(sourcePath, targetPath, {
              rejectSymbolicLinks: allowExternalSources,
            });
          if (transferResult.code === "DESTINATION_EXISTS") {
            collisionDetected = true;
            continue;
          }
          results.push({ ...targetResultBase, ...transferResult });
          continue entryLoop;
        }
        results.push({ ...resultBase, success: false, code: "NO_AVAILABLE_NAME" });
      } catch (error: any) {
        results.push({
          ...resultBase,
          success: false,
          code: error?.code === "ENOENT" ? "SOURCE_NOT_FOUND" : error?.code || "OPERATION_FAILED",
          error: error?.message || "The filesystem operation failed.",
        });
      }
    }
    return { success: results.every((result) => result.success), results };
  }

  async removeEntries(actionValue: unknown, pathsValue: unknown) {
    if ((actionValue !== "trash" && actionValue !== "permanent-delete") ||
        !Array.isArray(pathsValue) || pathsValue.length === 0 || pathsValue.length > 1000)
      return { success: false, code: "INVALID_OPERATION", results: [] };
    const activeRoot = this.window.watcher?.getWatchedPath?.();
    if (!validPath(activeRoot))
      return { success: false, code: "WORKSPACE_NOT_ACTIVE", results: [] };
    let workspacePath: string;
    let realRoot: string;
    try {
      workspacePath = path.resolve(activeRoot);
      realRoot = await fs.realpath(activeRoot);
    } catch {
      return { success: false, code: "WORKSPACE_NOT_ACTIVE", results: [] };
    }
    const results: Array<FileOperationResult & { sourcePath: string }> = [];
    const seen = new Set<string>();
    for (const value of pathsValue) {
      if (!validPath(value)) {
        results.push({ sourcePath: "", success: false, code: "INVALID_PATH" });
        continue;
      }
      const sourcePath = path.resolve(value);
      const key = process.platform === "win32" ? sourcePath.toLowerCase() : sourcePath;
      if (seen.has(key)) {
        results.push({ sourcePath, success: true, noOp: true });
        continue;
      }
      seen.add(key);
      if (sourcePath === workspacePath || sourcePath === path.resolve(realRoot) ||
          !isPathInside(workspacePath, sourcePath, path) ||
          isProtectedWorkspacePath(workspacePath, sourcePath)) {
        results.push({ sourcePath, success: false, code: "OUTSIDE_WORKSPACE" });
        continue;
      }
      try {
        const realSource = await fs.realpath(sourcePath);
        if (!isPathInside(realRoot, realSource, path) ||
            !(await this.canAccessPath(sourcePath))) {
          results.push({ sourcePath, success: false, code: "OUTSIDE_WORKSPACE" });
          continue;
        }
        const result = actionValue === "trash"
          ? await this.moveToTrash(sourcePath)
          : await this.permanentlyDelete(sourcePath);
        results.push({ sourcePath, ...result });
      } catch (error: any) {
        results.push({
          sourcePath,
          success: false,
          code: error?.code === "ENOENT" ? "SOURCE_NOT_FOUND" : error?.code || "OPERATION_FAILED",
          error: error?.message || "The filesystem operation failed.",
        });
      }
    }
    return { success: results.every((result) => result.success), results };
  }

  async duplicateEntries(pathsValue: unknown) {
    if (!Array.isArray(pathsValue) || pathsValue.length === 0 || pathsValue.length > 1000)
      return { success: false, code: "INVALID_OPERATION", results: [] };
    const activeRoot = this.window.watcher?.getWatchedPath?.();
    if (!validPath(activeRoot))
      return { success: false, code: "WORKSPACE_NOT_ACTIVE", results: [] };
    const workspacePath = path.resolve(activeRoot);
    let realRoot: string;
    try { realRoot = await fs.realpath(activeRoot); }
    catch { return { success: false, code: "WORKSPACE_NOT_ACTIVE", results: [] }; }
    const results: Array<FileOperationResult & { sourcePath: string }> = [];
    for (const value of pathsValue) {
      if (!validPath(value)) {
        results.push({ sourcePath: "", success: false, code: "INVALID_PATH" });
        continue;
      }
      const sourcePath = path.resolve(value);
      if (sourcePath === workspacePath || sourcePath === path.resolve(realRoot) ||
          !isPathInside(workspacePath, sourcePath, path) ||
          isProtectedWorkspacePath(workspacePath, sourcePath)) {
        results.push({ sourcePath, success: false, code: "OUTSIDE_WORKSPACE" });
        continue;
      }
      try {
        const realSource = await fs.realpath(sourcePath);
        if (!isPathInside(realRoot, realSource, path) ||
            !(await this.canAccessPath(sourcePath))) {
          results.push({ sourcePath, success: false, code: "OUTSIDE_WORKSPACE" });
          continue;
        }
        results.push({ sourcePath, ...(await this.duplicateEntry(sourcePath)) });
      } catch (error: any) {
        results.push({
          sourcePath,
          success: false,
          code: error?.code === "ENOENT" ? "SOURCE_NOT_FOUND" : error?.code || "OPERATION_FAILED",
          error: error?.message || "The filesystem operation failed.",
        });
      }
    }
    return { success: results.every((result) => result.success), results };
  }

  async duplicateEntry(targetPath: string): Promise<FileOperationResult> {
    if (
      !validPath(targetPath) ||
      path.resolve(targetPath) === path.parse(path.resolve(targetPath)).root
    )
      return invalidPath();
    if (!(await this.canAccessPath(targetPath)))
      return { success: false, code: "OUTSIDE_WORKSPACE", error: "The path must remain inside the authorized workspace." };
    try {
      const dir = path.dirname(targetPath);
      const ext = path.extname(targetPath);
      const base = path.basename(targetPath, ext);

      let candidate = path.join(dir, `${base} copy${ext}`);
      let counter = 2;
      while (fsSync.existsSync(candidate)) {
        candidate = path.join(dir, `${base} copy ${counter}${ext}`);
        counter += 1;
      }

      for (let attempt = 0; attempt < 1000; attempt++) {
        try {
          await copyPathExclusive(targetPath, candidate);
          this.clearFileCache(candidate);
          return { success: true, path: candidate };
        } catch (error: any) {
          if (error?.code !== "EEXIST" && error?.code !== "ENOTEMPTY") throw error;
          candidate = path.join(dir, `${base} copy ${counter}${ext}`);
          counter += 1;
        }
      }
      return { success: false, code: "NO_AVAILABLE_NAME", error: "No duplicate name is available." };
    } catch (error: any) {
      console.error("Error duplicating entry:", error);
      return { success: false, error: error?.message || "Duplicate failed." };
    }
  }

  async initializeFile(filePath: string): Promise<{
    success: boolean;
    totalLines: number;
    errorCode?: string;
    size?: number;
    largeFileMode?: boolean;
    eol?: string;
    hasFinalNewline?: boolean;
    maxLineLength?: number;
    incrementalEligible?: boolean;
    lineEndings?: string[];
  }> {
    try {
      if (!validPath(filePath))
        return { success: false, totalLines: 0, errorCode: "INVALID_PATH" };
      if (isAsarPath(filePath))
        return { success: false, totalLines: 0, errorCode: "BINARY_FILE" };
      if (!(await this.canAccessPath(filePath, { requireFile: true })))
        return { success: false, totalLines: 0, errorCode: "OUTSIDE_WORKSPACE" };
      // Reloads replace the old snapshot and cancel any index still being built.
      this.clearFileCache(filePath);
      const stats = await fs.stat(filePath);
      const sample = await fs.open(filePath, "r");
      let sampleBuffer = Buffer.alloc(0);
      try {
        const buffer = Buffer.alloc(Math.min(BINARY_SAMPLE_SIZE, stats.size));
        const { bytesRead } = await sample.read(buffer, 0, buffer.length, 0);
        sampleBuffer = buffer.subarray(0, bytesRead);
      } finally {
        await sample.close();
      }
      if (looksBinary(sampleBuffer)) {
        return {
          success: false,
          totalLines: 0,
          errorCode: "BINARY_FILE",
          size: stats.size,
        };
      }

      if (stats.size > LARGE_FILE_MODE_THRESHOLD) {
        // Large files keep only offsets and EOL codes in main; text is read on demand.
        const entry = await this.largeFileStore.index(filePath, stats);
        return {
          success: true,
          largeFileMode: true,
          totalLines: entry.totalLines,
          size: entry.size,
          eol: entry.eol,
          hasFinalNewline: entry.hasFinalNewline,
          incrementalEligible: false,
        };
      }

      const content = decodeUtf8(await fs.readFile(filePath));
      const hasFinalNewline = /(?:\r\n|\n)$/.test(content);
      const eol = content.includes("\r\n") ? "\r\n" : "\n";
      const lineEndings = [...content.matchAll(/\r\n|\n/g)].map(
        (match) => match[0],
      );
      const lines = content.split(/\r?\n/);
      if (lines.length > 1 && lines[lines.length - 1] === "") {
        lines.pop();
      }
      this.fileCache.set(filePath, lines);
      const maxLineLength = lines.reduce(
        (maximum, line) => Math.max(maximum, line.length),
        0,
      );

      return {
        success: true,
        largeFileMode: false,
        totalLines: lines.length,
        size: stats.size,
        eol,
        hasFinalNewline,
        maxLineLength,
        incrementalEligible: stats.size <= 1024 * 1024 && maxLineLength <= 1000,
        lineEndings,
      };
    } catch (error: any) {
      console.error("Error initializing file:", error);
      return {
        success: false,
        totalLines: 0,
        errorCode: error?.code || "UNKNOWN",
      };
    }
  }

  async readImageFile(filePath: unknown, context?: MarkdownImageReadContext): Promise<{
    success: boolean; code?: string; mimeType?: string; data?: Uint8Array; size?: number;
  }> {
    if (!validPath(filePath)) return { success: false, code: "INVALID_PATH" };
    let imagePath = filePath;
    if (context !== undefined) {
      const resolved = resolveMarkdownImagePath(
        context?.sourcePath,
        filePath,
        context?.workspaceRoot,
      );
      if (!resolved) return { success: false, code: "OUTSIDE_WORKSPACE" };
      const pathApi = pathImplementation(resolved.sourcePath);
      try {
        const realSource = await fs.realpath(resolved.sourcePath);
        if (!(await this.canAccessPath(realSource, { requireFile: true })))
          return { success: false, code: "OUTSIDE_WORKSPACE" };
        const realImage = await fs.realpath(resolved.imagePath);
        const sourceRoot = pathApi.dirname(realSource);
        const watchedRoot = this.window.watcher?.getWatchedPath?.();
        const contextRoot = resolved.workspaceRoot
          ? await fs.realpath(resolved.workspaceRoot).catch(() => null)
          : null;
        const insideContextRoot = Boolean(
          contextRoot &&
          isPathInside(contextRoot, realImage, pathApi) &&
          await this.canAccessPath(contextRoot, { requireDirectory: true }),
        );
        if (!isPathInside(sourceRoot, realImage, pathApi) &&
            !insideContextRoot &&
            !(typeof watchedRoot === "string" && isPathInside(watchedRoot, realImage, pathApi)))
          return { success: false, code: "OUTSIDE_WORKSPACE" };
        imagePath = realImage;
      } catch (error: any) {
        return {
          success: false,
          code: error?.code === "ENOENT" || error?.code === "ENOTDIR"
            ? "SOURCE_NOT_FOUND" : "IMAGE_READ_FAILED",
        };
      }
    } else if (!(await this.canAccessPath(filePath, { requireFile: true }))) {
      return { success: false, code: "OUTSIDE_WORKSPACE" };
    }
    const mimeType = IMAGE_MIME_TYPES[path.extname(imagePath).toLowerCase()];
    if (!mimeType) return { success: false, code: "UNSUPPORTED_IMAGE" };
    try {
      const stats = await fs.stat(imagePath);
      if (!stats.isFile()) return { success: false, code: "NOT_A_FILE" };
      if (stats.size > MAX_IMAGE_FILE_SIZE)
        return { success: false, code: "IMAGE_TOO_LARGE" };
      const buffer = await fs.readFile(imagePath);
      if (buffer.length > MAX_IMAGE_FILE_SIZE)
        return { success: false, code: "IMAGE_TOO_LARGE" };
      return { success: true, mimeType, data: Uint8Array.from(buffer), size: buffer.length };
    } catch (error: any) {
      return {
        success: false,
        code: error?.code === "ENOENT" || error?.code === "ENOTDIR"
          ? "SOURCE_NOT_FOUND" : "IMAGE_READ_FAILED",
      };
    }
  }

  async getFileChunk(
    filePath: string,
    startLine: number,
    lineCount: number,
  ): Promise<{
    success: boolean;
    lines: string[];
    lineEndings?: string[];
    errorCode?: string;
  }> {
    try {
      if (
        !validPath(filePath) ||
        !Number.isInteger(startLine) ||
        startLine < 0 ||
        !Number.isInteger(lineCount) ||
        lineCount < 0
      )
        return { success: false, lines: [] };
      if (!(await this.canAccessPath(filePath, { requireFile: true })))
        return { success: false, lines: [], errorCode: "OUTSIDE_WORKSPACE" };
      const safeStartLine = startLine;
      const safeLineCount = lineCount;
      if (this.largeFileStore.has(filePath))
        return await this.largeFileStore.getChunk(
          filePath,
          safeStartLine,
          safeLineCount,
        );
      const cachedLines = this.fileCache.get(filePath);
      // Never splice a new disk version into an existing partial load.
      if (!cachedLines) return { success: false, lines: [] };

      const endLine = Math.min(
        safeStartLine + safeLineCount,
        cachedLines.length,
      );
      const lines = cachedLines.slice(safeStartLine, endLine);

      return {
        success: true,
        lines,
      };
    } catch (error) {
      console.error("Error getting file chunk:", error);
      return {
        success: false,
        lines: [],
      };
    }
  }

  clearFileCache(filePath?: string) {
    if (filePath) {
      const normalized = path.normalize(filePath);
      this.largeFileStore.release(normalized, true);
      for (const cachedPath of this.fileCache.keys()) {
        const normalizedCached = path.normalize(cachedPath);
        if (
          normalizedCached === normalized ||
          normalizedCached.startsWith(`${normalized}${path.sep}`)
        ) {
          this.fileCache.delete(cachedPath);
        }
      }
    } else {
      this.fileCache.clear();
      this.largeFileStore.clear();
    }
  }

  releaseFile(filePath: string): boolean {
    if (!validPath(filePath)) return false;
    this.clearFileCache(filePath);
    return true;
  }

  saveState(stateString: string): Promise<boolean> {
    const next = this.stateSaveQueue
      .catch(() => false)
      .then(() => this.writeState(stateString));
    this.stateSaveQueue = next;
    return next;
  }

  private async writeState(stateString: string): Promise<boolean> {
    try {
      if (typeof stateString !== "string") return false;
      const state = JSON.parse(stateString);
      if (!state || typeof state !== "object" || Array.isArray(state))
        return false;
      if (state.agent) delete state.agent.apiKeys;
      const sessionStore = this.window.app?.windowSessionStore;
      if (sessionStore) {
        return sessionStore.saveRendererState(
          this.window.sessionId,
          JSON.stringify(state),
          this.window.pathAccess.getAuthorizedFiles(),
        );
      }
      if (this.legacyCredentialCopyPreserved) return false;
      const filePath = path.join(app.getPath("userData"), "state.json");
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(`${filePath}.tmp`, JSON.stringify(state), "utf-8");
      await fs.rename(`${filePath}.tmp`, filePath);

      return true;
    } catch (error) {
      console.error("Error saving editor state:", error);
      return false;
    }
  }

  async loadState(): Promise<object | null> {
    try {
      const sessionStore = this.window.app?.windowSessionStore;
      if (sessionStore) {
        return sessionStore.get(this.window.sessionId)?.rendererState || null;
      }
      const filePath = path.join(app.getPath("userData"), "state.json");
      const content = await fs.readFile(filePath, "utf-8");
      const trimmed = content.trim();
      if (!trimmed || trimmed === "{}") return null;

      const state = JSON.parse(trimmed);
      if (
        !state ||
        typeof state !== "object" ||
        Object.keys(state).length === 0
      ) {
        return null;
      }

      const legacyKeys = (state as any).agent?.apiKeys;
      if (legacyKeys !== undefined) {
        const migrated = await this.window.app?.agentSecrets?.migrateLegacyApiKeys(legacyKeys);
        if (migrated?.success) {
          delete (state as any).agent.apiKeys;
          try { await this.writeLegacyStateAtomically(filePath, state); }
          catch {
            console.warn("[File Manager] Secure Agent credential migration completed; legacy state cleanup will retry on next startup");
          }
        } else {
          // Keep the original file as the recoverable copy while ensuring keys
          // never cross the renderer boundary during a storage failure.
          this.legacyCredentialCopyPreserved = true;
          delete (state as any).agent.apiKeys;
        }
      }

      return state;
    } catch (error: any) {
      if (error?.code === "ENOENT") return null;
      console.error("Error loading editor state:", error);
      return null;
    }
  }

  async saveWorkspaceState(
    workspaceRoot: string,
    state: object,
  ): Promise<boolean> {
    if (!validPath(workspaceRoot) || !state || typeof state !== "object")
      return false;
    if (!(await this.canAccessPath(workspaceRoot, { requireDirectory: true })))
      return false;
    const key = path.resolve(workspaceRoot);
    const previous =
      this.workspaceStateSaveQueues.get(key) || Promise.resolve(true);
    const next = previous
      .catch(() => false)
      .then(() => this.writeWorkspaceState(workspaceRoot, state));
    this.workspaceStateSaveQueues.set(key, next);
    return next.finally(() => {
      if (this.workspaceStateSaveQueues.get(key) === next)
        this.workspaceStateSaveQueues.delete(key);
    });
  }

  private async writeWorkspaceState(
    workspaceRoot: string,
    state: object,
  ): Promise<boolean> {
    try {
      await new NceWorkspaceStorage(workspaceRoot).writeWorkspaceState(state);
      return true;
    } catch (error) {
      console.error("[NCE Workspace State] Unable to save state", {
        root: workspaceRoot,
        error,
      });
      return false;
    }
  }

  async loadWorkspaceState(workspaceRoot: string): Promise<object | null> {
    if (!validPath(workspaceRoot)) return null;
    if (!(await this.canAccessPath(workspaceRoot, { requireDirectory: true })))
      return null;
    return new NceWorkspaceStorage(workspaceRoot).readWorkspaceState<object>();
  }

  private async realWorkspaceRoot(workspaceRoot: string): Promise<string> {
    const cached = this.workspaceRealRootCache.get(workspaceRoot);
    if (cached) return cached;
    const real = await fs.realpath(workspaceRoot);
    if (this.workspaceRealRootCache.size > 8) this.workspaceRealRootCache.clear();
    this.workspaceRealRootCache.set(workspaceRoot, real);
    return real;
  }

  async resolveWorkspaceStatePath(
    workspaceRoot: string,
    relativePath: string,
  ): Promise<{ path: string; isDirectory: boolean; readable: boolean } | null> {
    if (
      !validPath(workspaceRoot) ||
      !validPath(relativePath) ||
      path.isAbsolute(relativePath) ||
      /^(?:[A-Za-z]:|\\\\|\/|~|file:)/i.test(relativePath) ||
      relativePath.includes("\0")
    )
      return null;
    if (!(await this.canAccessPath(workspaceRoot, { requireDirectory: true })))
      return null;
    try {
      const root = await this.realWorkspaceRoot(workspaceRoot);
      const candidate = path.resolve(
        root,
        relativePath.replace(/[\\/]/g, path.sep),
      );
      const realCandidate = await fs.realpath(candidate);
      const relative = path.relative(root, realCandidate);
      if (
        relative === ".." ||
        relative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relative)
      )
        return null;
      const stats = await fs.stat(realCandidate);
      await fs.access(realCandidate, fsSync.constants.R_OK);
      return {
        path: candidate,
        isDirectory: stats.isDirectory(),
        readable: true,
      };
    } catch {
      return null;
    }
  }

  private async writeLegacyStateAtomically(filePath: string, state: object): Promise<void> {
    const temporaryPath = `${filePath}.${crypto.randomUUID()}.tmp`;
    let handle: any = null;
    try {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      handle = await fs.open(temporaryPath, "wx", 0o600);
      await handle.writeFile(JSON.stringify(state), "utf8");
      await handle.sync();
      await handle.close();
      handle = null;
      await fs.rename(temporaryPath, filePath);
      try {
        const directory = await fs.open(path.dirname(filePath), "r");
        try { await directory.sync(); } finally { await directory.close(); }
      } catch {}
    } finally {
      try { await handle?.close(); } catch {}
      try { await fs.unlink(temporaryPath); } catch {}
    }
  }

  private async setAgentApiKey(
    providerId: string,
    apiKey: string,
  ): Promise<boolean> {
    return this.window.app?.agentSecrets?.set(providerId, apiKey) || false;
  }
}
