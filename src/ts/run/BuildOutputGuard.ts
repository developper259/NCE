import path from "node:path";
import { TaskError } from "./TaskExecution";

interface BuildAccess {
  beginRun(artifacts: readonly string[]): void;
  release(): void;
}

/** Shared by all windows. A build writes under an exclusive workspace lease.
 * A program retains a read lease only on the outputs it uses. */
export class BuildOutputGuard {
  private readonly builds = new Map<string, symbol>();
  private readonly readers = new Map<string, Map<symbol, Set<string>>>();

  acquire(workspace: string, outputs: readonly (string | undefined)[]): BuildAccess {
    if (this.builds.has(workspace))
      throw new TaskError("BUILD_IN_PROGRESS", "A build in this workspace is already running.");

    const readers = this.readers.get(workspace);
    if (readers && outputs.some((output) => !output ||
        [...readers.values()].some((artifacts) => artifacts.has(this.key(output)))))
      throw new TaskError("ARTIFACT_IN_USE", "Stop the program using the build output before rebuilding it.");

    const owner = Symbol();
    this.builds.set(workspace, owner);
    const releaseBuild = () => {
      if (this.builds.get(workspace) === owner) this.builds.delete(workspace);
    };
    return {
      beginRun: (artifacts) => {
        if (this.builds.get(workspace) !== owner) return;
        if (artifacts.length) {
          const activeReaders = this.readers.get(workspace) ?? new Map();
          activeReaders.set(owner, new Set(artifacts.map((artifact) => this.key(artifact))));
          this.readers.set(workspace, activeReaders);
        }
        releaseBuild();
      },
      release: () => {
        releaseBuild();
        const activeReaders = this.readers.get(workspace);
        activeReaders?.delete(owner);
        if (activeReaders?.size === 0) this.readers.delete(workspace);
      },
    };
  }

  private key(file: string): string {
    const normalized = path.normalize(file);
    return process.platform === "win32" ? normalized.toLowerCase() : normalized;
  }
}
