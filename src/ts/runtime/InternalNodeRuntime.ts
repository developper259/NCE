import path from "node:path";
import fs from "node:fs";
import { promises as fsp } from "node:fs";

/**
 * The Node.js runtime owned by NCE itself.
 *
 * This is a standalone Node binary staged at build time into the app
 * resources, outside app.asar. It runs NCE internals (language servers and
 * internal tools) and it is the default runtime for running a user's
 * JavaScript, so a machine with no Node installed can still run a `.js` file.
 *
 * Two boundaries are deliberate:
 *
 * - The language server keeps its own resolution. Changing the runtime a
 *   project runs on must never change the runtime a language server runs on.
 * - The version is not written here. The build stages exactly one directory
 *   under `internal-node/`, and that directory is the truth; a version bump in
 *   `scripts/internal-node-config.cjs` must not need an edit in this file.
 *
 * No Electron fuse is involved. In particular RunAsNode stays disabled and
 * utilityProcess is not used, because LSPs need a piped stdin.
 */
export interface InternalNodeRuntimeInfo {
  /** Absolute path to the standalone Node executable. */
  executable: string;
  /** Pinned version of the embedded runtime. */
  version: string;
  /** Where the executable was resolved from, for diagnostics. */
  source: "packaged" | "development";
}

export interface InternalNodeRuntimeOptions {
  /** Override for tests. Takes precedence over every other path option. */
  resourcesPath?: string;
  /**
   * Application root. In development the binary is staged next to the source
   * (`<root>/resources`), not inside Electron's own dist resources.
   */
  appPath?: string;
  /** Whether the app is packaged. Provided by the Electron main process. */
  isPackaged?: boolean;
  /** Override for tests. Defaults to the pinned version. */
  version?: string;
  /** Override for tests. Defaults to `process.platform`. */
  platform?: NodeJS.Platform;
}

/**
 * Pinned version, used only when nothing is staged to read a version from.
 * Keep in sync with scripts/internal-node-config.cjs.
 */
export const INTERNAL_NODE_VERSION = "24.22.3";
const RESOURCE_DIR = "internal-node";

function executableName(platform: NodeJS.Platform): string {
  return platform === "win32" ? "node.exe" : "node";
}

/**
 * The version actually staged under an `internal-node` directory.
 *
 * The build writes exactly one version directory, so reading it is more
 * reliable than a constant: a build that stages a newer Node cannot end up
 * looking for the old one. Versions are compared numerically, so `24.9.0` sorts
 * below `24.22.3` rather than above it as a string would.
 */
function stagedVersion(resourcesDir: string): string | null {
  const root = path.join(resourcesDir, RESOURCE_DIR);
  let entries: string[];
  try {
    entries = fs.readdirSync(root);
  } catch {
    return null;
  }
  const versions = entries
    .filter((entry) => /^\d+\.\d+\.\d+$/.test(entry))
    .sort((left, right) => {
      const a = left.split(".").map(Number);
      const b = right.split(".").map(Number);
      for (let index = 0; index < 3; index += 1) {
        if (a[index] !== b[index]) return b[index] - a[index];
      }
      return 0;
    });
  return versions[0] ?? null;
}

/** The version to look for: an explicit one, the staged one, then the pin. */
function resolveVersion(
  resourcesDir: string,
  options: InternalNodeRuntimeOptions,
): string {
  return options.version || stagedVersion(resourcesDir) || INTERNAL_NODE_VERSION;
}

function resourcesRoot(options: InternalNodeRuntimeOptions): string | null {
  if (options.resourcesPath) return options.resourcesPath;
  const electronResources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  // In a packaged app the runtime is copied by extraResources into
  // process.resourcesPath. In development it is staged at <appPath>/resources
  // by the build script, while process.resourcesPath points inside Electron's
  // own dist folder. Using the latter in dev would never find the binary.
  if (options.isPackaged === false || !electronResources) {
    if (!options.appPath) return null;
    const direct = path.join(options.appPath, "resources");
    // The staged runtime sits at the application root, but getAppPath() does
    // not always point there: `npm start` derives it from dist/main.js and
    // returns <root>/dist, and the Electron smoke driver is launched from
    // tests/electron, so it returns <root>/tests/electron. Walking up a fixed
    // number of levels only ever fixed one of those. Walk up until a staged
    // runtime is found, and stop at the filesystem root.
    for (let current = options.appPath; ; current = path.dirname(current)) {
      const candidate = path.join(current, "resources");
      if (hasStagedRuntime(candidate, options)) return candidate;
      const parent = path.dirname(current);
      if (parent === current) break;
    }
    return direct;
  }
  return electronResources;
}

/** Whether a resources directory already contains the staged runtime. */
function hasStagedRuntime(
  resourcesDir: string,
  options: InternalNodeRuntimeOptions,
): boolean {
  const candidate = path.join(
    resourcesDir,
    RESOURCE_DIR,
    resolveVersion(resourcesDir, options),
    executableName(options.platform || process.platform),
  );
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }}

/**
 * Resolve the embedded runtime without ever falling back to PATH or to a
 * user-managed Node installation. A missing runtime is an explicit error:
 * silently using another Node would break the separation of concerns.
 */
export async function resolveInternalNodeRuntime(
  options: InternalNodeRuntimeOptions = {},
): Promise<InternalNodeRuntimeInfo> {
  const root = resourcesRoot(options);
  if (!root) {
    throw new Error(
      "The internal Node.js runtime is unavailable: no application resources path was found.",
    );
  }
  const version = resolveVersion(root, options);
  const platform = options.platform || process.platform;
  const executable = path.join(
    root,
    RESOURCE_DIR,
    version,
    executableName(platform),
  );

  let stats;
  try {
    stats = await fsp.stat(executable);
  } catch {
    throw new Error(
      `The internal Node.js runtime is unavailable: ${executable} does not exist. ` +
      "It is staged during the build; rebuild NCE to restore it.",
    );
  }
  if (!stats.isFile()) {
    throw new Error(`The internal Node.js runtime is not a file: ${executable}.`);
  }
  if (platform !== "win32" && (stats.mode & 0o111) === 0) {
    throw new Error(`The internal Node.js runtime is not executable: ${executable}.`);
  }

  return {
    executable,
    version,
    source: options.isPackaged === false || options.resourcesPath
      ? "development"
      : "packaged",
  };
}

/** Candidate path for diagnostics and tests; does not touch the filesystem. */
export function internalNodeRuntimePath(
  options: InternalNodeRuntimeOptions = {},
): string | null {
  const root = resourcesRoot(options);
  if (!root) return null;
  return path.join(
    root,
    RESOURCE_DIR,
    resolveVersion(root, options),
    executableName(options.platform || process.platform),
  );
}