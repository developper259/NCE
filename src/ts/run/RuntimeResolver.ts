import { workspaceAncestors } from "./BuildPipeline";
import path from "path";
import { promises as fs, constants as fsConstants } from "fs";
import type { ManagedToolResolver } from "../packages/ManagedToolResolver";
import type { RunRuntime } from "./RunTargets";

/**
 * The one place that answers "which executable runs this language?".
 *
 * Run, Run in Terminal and Run with Arguments all go through here, so they
 * cannot disagree: a file that runs on NCE's embedded Node in the Output panel
 * runs on the same binary in the terminal, with the same arguments.
 *
 * Resolution is ordered, and the order is the product decision:
 *
 *   1. an explicit project runtime (a project virtual environment)
 *   2. a runtime NCE installed and manages (the Version Manager)
 *   3. NCE's own embedded runtime, when the language has one
 *   4. the system PATH, as a last resort
 *
 * The embedded Node comes before PATH on purpose. NCE ships a Node binary, so
 * a user who has never installed Node must still be able to run a `.js` file,
 * and a user who has must not silently get a different one than the app was
 * built and tested against.
 *
 * Nothing here ever returns a bare command name when an absolute path is known,
 * and nothing here guesses: a runtime that cannot be found is reported as an
 * explicit failure with the reason and the path that was expected.
 */

/** Where a resolved runtime came from. */
export type RuntimeSource = "configured" | "project" | "version-manager" | "internal" | "system";

export interface ResolvedRuntime {
  /** Runtime family, e.g. `node`. */
  id: string;
  /** Human name, e.g. `Node.js`. */
  name: string;
  /** Version NCE knows or the runtime reported; null when unknown. */
  version: string | null;
  /** Absolute path to the executable. Never a bare command name. */
  executablePath: string;
  /** Arguments that must precede the script, e.g. `py -3`. */
  prefix: string[];
  source: RuntimeSource;
  /** Package id in the Version Manager, when the runtime came from there. */
  packageId?: string;
}

/** Why a runtime could not be resolved. */
export interface RuntimeResolutionFailure {
  code:
    | "RUNTIME_UNAVAILABLE"
    | "RUNTIME_NOT_EXECUTABLE"
    | "UNSUPPORTED_RUNTIME";
  message: string;
  /** The path NCE looked for, when there is one worth showing. */
  expectedPath?: string;
}

export type RuntimeResolution =
  | { available: true; runtime: ResolvedRuntime }
  | { available: false; error: RuntimeResolutionFailure };

/** What the resolver needs from the rest of the app, injected for tests. */
export interface RuntimeResolverOptions {
  /** Read-only view of NCE's own installations. */
  managedTools?: Pick<ManagedToolResolver, "resolve"> | null;
  /**
   * Resolves NCE's embedded runtime for a language. Returns null when the
   * language has no embedded runtime, and throws when one is expected but
   * missing.
   */
  internalRuntime?: ((runtime: RunRuntime) => Promise<{
    executable: string;
    version: string;
  } | null>) | null;
  /** Explicit per-language executable from settings, keyed by runtime. */
  configuredExecutable?: (runtime: RunRuntime) => string | null;
  configuredCompiler?: (language: "c" | "cpp") => string | null;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  /** Injectable filesystem probes, so tests need no real binaries. */
  pathExists?: (candidate: string) => Promise<boolean>;
  isExecutable?: (candidate: string) => Promise<boolean>;
  /** Injectable PATH lookup, so tests never depend on the host machine. */
  findOnPath?: (name: string) => Promise<string | null>;
}

/** The Version Manager package that provides each runtime family. */
const MANAGED_PACKAGE: Readonly<Record<RunRuntime, string>> = Object.freeze({
  node: "node",
  python: "python",
});

/** Human labels, used in messages the user reads. */
const RUNTIME_LABELS: Readonly<Record<RunRuntime, string>> = Object.freeze({
  node: "Node.js",
  python: "Python",
});

/** Executable file name per runtime and platform. */
function executableName(runtime: RunRuntime, platform: NodeJS.Platform): string {
  if (runtime === "node") return platform === "win32" ? "node.exe" : "node";
  return platform === "win32" ? "python.exe" : "python";
}

/**
 * Where a project keeps its own interpreter.
 *
 * A project virtual environment is the interpreter the project's dependencies
 * were installed into, so it wins over everything else for Python.
 */
export function projectRuntimeCandidates(
  runtime: RunRuntime,
  projectRoot: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  if (runtime === "node") {
    // A project-local Node is unusual, but a repository that vendors one means
    // it, so it is honoured before the embedded runtime.
    return [
      pathApi.join(projectRoot, "node_modules", ".bin", platform === "win32" ? "node.exe" : "node"),
    ];
  }
  const segments = platform === "win32" ? ["Scripts", "python.exe"] : ["bin", "python"];
  return [
    pathApi.join(projectRoot, ".venv", ...segments),
    pathApi.join(projectRoot, "venv", ...segments),
  ];
}

/** The PATH names to try for a runtime, in order. */
function pathNames(runtime: RunRuntime, platform: NodeJS.Platform): string[] {
  if (runtime === "node") return ["node"];
  return platform === "win32" ? ["python", "python3", "py"] : ["python3", "python"];
}

export class RuntimeResolver {
  private readonly managedTools: Pick<ManagedToolResolver, "resolve"> | null;
  private readonly internalRuntime: RuntimeResolverOptions["internalRuntime"];
  private readonly configuredCompiler: NonNullable<RuntimeResolverOptions["configuredCompiler"]>;
  private readonly configuredExecutable: (runtime: RunRuntime) => string | null;
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly pathExists: (candidate: string) => Promise<boolean>;
  private readonly isExecutable: (candidate: string) => Promise<boolean>;
  private readonly findOnPath: (name: string) => Promise<string | null>;

  constructor(options: RuntimeResolverOptions = {}) {
    this.managedTools = options.managedTools ?? null;
    this.internalRuntime = options.internalRuntime ?? null;
    this.configuredCompiler = options.configuredCompiler ?? (() => null);
    this.configuredExecutable = options.configuredExecutable ?? (() => null);
    this.platform = options.platform ?? process.platform;
    this.env = options.env ?? process.env;
    this.pathExists = options.pathExists ?? ((target) => defaultPathExists(target));
    this.isExecutable =
      options.isExecutable ??
      ((target) => defaultIsExecutable(target, this.platform));
    // `pathExists` is kept for callers that only need existence, but every
    // decision below goes through `isExecutable`, because a file that exists
    // and cannot be launched is a different failure from a missing one.
    void this.pathExists;
    this.findOnPath =
      options.findOnPath ??
      ((name) => this.searchPath(name));
  }

  /**
   * Resolve the runtime for a language inside a project.
   *
   * The project root is used for the virtual-environment lookup only; the
   * executable itself is always absolute in the result.
   */
  async resolve(runtime: RunRuntime, projectRoot: string): Promise<RuntimeResolution> {
    if (runtime !== "node" && runtime !== "python")
      return {
        available: false,
        error: {
          code: "UNSUPPORTED_RUNTIME",
          message: `NCE does not know how to run ${String(runtime)} programs.`,
        },
      };

    const label = RUNTIME_LABELS[runtime];

    // 1. An explicit choice for this runtime beats every heuristic.
    const configured = this.configuredExecutable(runtime);
    if (configured && configured.trim()) {
      const candidate = configured.trim();
      if (await this.isExecutable(candidate))
        return {
          available: true,
          runtime: {
            id: runtime,
            name: label,
            version: null,
            executablePath: candidate,
            prefix: [],
            source: "configured",
          },
        };
      // An explicit choice that no longer exists is an error, not a reason to
      // quietly run something else.
      return {
        available: false,
        error: {
          code: "RUNTIME_UNAVAILABLE",
          message: `${label} runtime not found at the configured path. Check the ${label} setting.`,
          expectedPath: candidate,
        },
      };
    }

    // 2. The project's own runtime.
    for (const candidate of projectRuntimeCandidates(runtime, projectRoot, this.platform))
      if (await this.isExecutable(candidate))
        return {
          available: true,
          runtime: {
            id: runtime,
            name: label,
            version: null,
            executablePath: candidate,
            prefix: [],
            source: "project",
          },
        };

    // 3. A runtime NCE installed and manages.
    const managed = await this.resolveManaged(runtime, label);
    if (managed) return managed;

    // 4. NCE's embedded runtime, before PATH: the app ships it, so it is the
    //    version the app is built against.
    const internal = await this.resolveInternal(runtime, label);
    if (internal) return internal;

    // 5. The system PATH, as a fallback that is reported as such.
    for (const name of pathNames(runtime, this.platform)) {
      const found = await this.findOnPath(name);
      if (found)
        return {
          available: true,
          runtime: {
            id: runtime,
            name: label,
            version: null,
            executablePath: found,
            prefix: name === "py" ? ["-3"] : [],
            source: "system",
          },
        };
    }

    return {
      available: false,
      error: {
        code: "RUNTIME_UNAVAILABLE",
        message:
          runtime === "node"
            ? "Node.js runtime not found. NCE's embedded runtime is missing and no Node.js is on the PATH. Rebuild NCE to restore the embedded runtime."
            : "Python runtime executable not found. Install Python in the Version Manager, or add it to the PATH.",
        expectedPath: this.expectedPath(runtime),
      },
    };
  }

  /** The path NCE would have used, for an error message. */
  async resolveCompiler(language: "c" | "cpp"): Promise<ResolvedRuntime | null> {
    const pathApi = this.platform === "win32" ? path.win32 : path.posix;
    const configured = this.configuredCompiler(language)?.trim();
    if (configured) return pathApi.isAbsolute(configured) ? this.resolveExecutable(configured) : null;

    const clang = language === "c" ? "clang" : "clang++";
    const gcc = language === "c" ? "gcc" : "g++";
    for (const [id, executable] of [["clang", clang], ["gcc", gcc]]) {
      const managed = await this.managedTools?.resolve(id);
      if (!managed?.available || !managed.executable) continue;
      const directory = pathApi.dirname(managed.executable);
      const native = await this.resolveExecutable(pathApi.join(directory, executable + (this.platform === "win32" ? ".exe" : "")));
      if (native) return { ...native, id, source: "version-manager", version: managed.version ?? null };
    }
    const names = this.platform === "win32" ? [gcc, clang] : [clang, gcc];
    for (const name of names) {
      const runtime = await this.resolveExecutable(name);
      if (runtime) return runtime;
    }
    return null;
  }

  getCompilerPath(language: "c" | "cpp"): string | null {
    return this.configuredCompiler(language)?.trim() || null;
  }

  async resolveTypeScript(workspace: string, source: string): Promise<{
    executable: string; version: string | null; source: RuntimeSource;
  } | null> {
    for (const directory of workspaceAncestors(workspace, source)) {
      const library = path.join(directory, "node_modules", "typescript", "lib", "typescript.js");
      const real = await fs.realpath(library).catch(() => null);
      if (!real) continue;
      const relative = path.relative(workspace, real);
      if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) ||
          !(await fs.stat(real).catch(() => null))?.isFile()) continue;
      return { executable: real, version: null, source: "project" };
    }
    const sdk = await this.managedTools?.resolve("typescript", "lib/typescript.js");
    return sdk?.available && sdk.executable
      ? { executable: sdk.executable, version: sdk.version ?? null, source: "version-manager" }
      : null;
  }

  async resolveNpm(): Promise<ResolvedRuntime | null> {
    if (this.platform !== "win32") return this.resolveExecutable("npm");

    // npm.cmd is a shell launcher. Use the CLI and Node from the same
    // installation so all arguments go through native argv on Windows.
    const launcher = await this.findOnPath("npm.cmd");
    if (!launcher || !path.win32.isAbsolute(launcher)) return null;
    const directory = path.win32.dirname(launcher);
    const cli = path.win32.join(directory, "node_modules", "npm", "bin", "npm-cli.js");
    if (!await this.pathExists(cli)) return null;
    const node = await this.resolveExecutable(path.win32.join(directory, "node.exe")) ??
      await this.resolveExecutable("node");
    return node && { ...node, id: "npm", name: "npm", prefix: [cli], source: "system" };
  }

  async resolveExecutable(requested: string): Promise<ResolvedRuntime | null> {
    const pathApi = this.platform === "win32" ? path.win32 : path.posix;
    if (!pathApi.isAbsolute(requested) && !/^[a-zA-Z0-9_.+-]+$/.test(requested)) return null;
    const executable = pathApi.isAbsolute(requested) ? requested : await this.findOnPath(requested);
    if (!executable || !pathApi.isAbsolute(executable) ||
        (this.platform === "win32" && !/\.(?:exe|com)$/i.test(executable)) ||
        !(await this.isExecutable(executable))) return null;
    return {
      id: requested, name: pathApi.basename(executable), executablePath: executable,
      version: null, prefix: [], source: pathApi.isAbsolute(requested) ? "configured" : "system",
    };
  }

  private expectedPath(runtime: RunRuntime): string | undefined {
    if (runtime === "node")
      return path.join(
        "resources",
        "internal-node",
        "<version>",
        executableName(runtime, this.platform),
      );
    return executableName(runtime, this.platform);
  }

  /**
   * Ask the Version Manager for a managed runtime.
   *
   * The package id is not the executable name: the Python package installs a
   * `python.exe`, and the Node package (when present) installs a `node.exe`.
   * Both are read from the installation record rather than assumed.
   */
  private async resolveManaged(
    runtime: RunRuntime,
    label: string,
  ): Promise<RuntimeResolution | null> {
    const packageId = MANAGED_PACKAGE[runtime];
    if (!this.managedTools || !packageId) return null;

    let resolution;
    try {
      resolution = await this.managedTools.resolve(packageId);
    } catch {
      // A Version Manager that cannot answer is not proof of absence; fall
      // through to the next source instead of failing the run.
      return null;
    }
    if (!resolution?.available || !resolution.executable) return null;

    // A managed entry point that is a script (a `.js` file) is not a runtime:
    // it needs a runtime to launch it, so it cannot resolve this request.
    if (/\.(?:js|mjs|cjs)$/i.test(resolution.executable)) return null;

    if (!(await this.isExecutable(resolution.executable)))
      return {
        available: false,
        error: {
          code: "RUNTIME_NOT_EXECUTABLE",
          message: `${label} is installed but its executable cannot be launched. Verify it in the Version Manager.`,
          expectedPath: resolution.executable,
        },
      };

    return {
      available: true,
      runtime: {
        id: runtime,
        name: label,
        version: resolution.version ?? null,
        executablePath: resolution.executable,
        prefix: [],
        source: "version-manager",
        packageId,
      },
    };
  }

  /**
   * Ask for NCE's embedded runtime.
   *
   * A thrown error means the runtime is expected but missing. That is reported
   * rather than swallowed, because falling back to PATH there would hide a
   * broken build behind a different Node.
   */
  private async resolveInternal(
    runtime: RunRuntime,
    label: string,
  ): Promise<RuntimeResolution | null> {
    if (!this.internalRuntime) return null;
    let resolved;
    try {
      resolved = await this.internalRuntime(runtime);
    } catch (error) {
      return {
        available: false,
        error: {
          code: "RUNTIME_UNAVAILABLE",
          message:
            error instanceof Error
              ? error.message
              : `The embedded ${label} runtime is unavailable.`,
        },
      };
    }
    if (!resolved?.executable) return null;
    if (!(await this.isExecutable(resolved.executable)))
      return {
        available: false,
        error: {
          code: "RUNTIME_NOT_EXECUTABLE",
          message: `The embedded ${label} runtime cannot be launched: ${resolved.executable}.`,
          expectedPath: resolved.executable,
        },
      };
    return {
      available: true,
      runtime: {
        id: runtime,
        name: label,
        version: resolved.version ?? null,
        executablePath: resolved.executable,
        prefix: [],
        source: "internal",
      },
    };
  }

  /** Resolve a bare name on the PATH to an absolute path. */
  private async searchPath(name: string): Promise<string | null> {
    if (!name || name.includes("\0")) return null;
    const pathApi = this.platform === "win32" ? path.win32 : path.posix;
    if (pathApi.isAbsolute(name) || name.includes("/") || name.includes("\\"))
      return (await this.isExecutable(name)) ? name : null;

    const directories = (this.env.PATH || this.env.Path || "")
      .split(pathApi.delimiter)
      .filter((directory) => pathApi.isAbsolute(directory));
    const extensions =
      this.platform === "win32"
        ? (this.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
        : [""];
    const suffixes =
      this.platform === "win32" && pathApi.extname(name) ? [""] : extensions;

    for (const directory of directories)
      for (const extension of suffixes) {
        const candidate = pathApi.join(directory, `${name}${extension}`);
        if (await this.isExecutable(candidate)) return candidate;
      }
    return null;
  }
}

async function defaultPathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

async function defaultIsExecutable(
  target: string,
  platform: NodeJS.Platform,
): Promise<boolean> {
  try {
    const stats = await fs.stat(target);
    if (!stats.isFile()) return false;
    if (platform === "win32") return true;
    await fs.access(target, fsConstants.X_OK);
    return (stats.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}
