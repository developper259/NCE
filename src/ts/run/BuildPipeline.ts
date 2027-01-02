import type { CompilerFormat } from "./CompilerDiagnostics";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { TaskError, type TaskCommand, type TaskLifetime } from "./TaskExecution";

export interface BuildArtifact {
  file: string;
  matches(command: TaskCommand): boolean;
  verify(): Promise<void>;
}

export interface ArtifactCheck {
  validate(): Promise<BuildArtifact>;
}

export interface TaskStep {
  name: string;
  phase: "building" | "running";
  command: TaskCommand | (() => Promise<TaskCommand>);
  prepareArtifact?: () => Promise<ArtifactCheck>;
  outputPath?: string;
  lifetime?: TaskLifetime;
  timeoutMs?: number;
  diagnostics?: CompilerFormat;
}

function within(root: string, value: string): boolean {
  const relative = path.relative(root, value);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function stamp(file: string): Promise<string | null> {
  const info = await fs.lstat(file, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!info) return null;
  if (!info.isFile() || info.isSymbolicLink())
    throw new TaskError("INVALID_ARTIFACT", "The expected artifact must be a regular file.");
  return [info.dev, info.ino, info.size, info.mode, info.mtimeNs, info.ctimeNs].join(":");
}

/** Resolve the nearest existing parent without allowing a path outside the output root. */
export async function artifactOutputPath(root: string, expected: string): Promise<string> {
  if (!within(root, expected)) throw new TaskError("INVALID_ARTIFACT", "The artifact must be inside the task output folder.");
  let parent = path.dirname(expected);
  for (;;) {
    const real = await fs.realpath(parent).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (real) {
      if (!within(root, real)) throw new TaskError("INVALID_ARTIFACT", "The artifact directory is outside the task output folder.");
      return path.resolve(real, path.relative(parent, expected));
    }
    const ancestor = path.dirname(parent);
    if (ancestor === parent) throw new TaskError("INVALID_ARTIFACT", "The artifact directory is unavailable.");
    parent = ancestor;
  }
}

export async function captureArtifact(root: string, expected: string, original?: string | null): Promise<BuildArtifact> {
  const resolved = await artifactOutputPath(root, expected);
  const current = await stamp(expected);
  if (!current || current === original)
    throw new TaskError("ARTIFACT_NOT_PRODUCED", "This build did not produce the expected artifact.");
  const real = await fs.realpath(expected);
  if (!within(root, real) || path.relative(resolved, real))
    throw new TaskError("INVALID_ARTIFACT", "The produced artifact is outside the task output folder or was redirected.");
  try {
    await fs.access(real, constants.R_OK);
  } catch {
    throw new TaskError("INVALID_ARTIFACT", "The expected artifact is not readable.");
  }
  return {
    file: real,
    matches({ runtime, args, cwd }) {
      return [runtime.executablePath, ...args].some((value) => {
        if (!value) return false;
        const candidate = path.resolve(cwd, value);
        return !path.relative(expected, candidate) || !path.relative(real, candidate);
      });
    },
    async verify() {
      const actual = await fs.realpath(expected).catch(() => null);
      if (!actual || path.relative(real, actual) || await stamp(expected) !== current ||
          !within(root, actual))
        throw new TaskError("ARTIFACT_CHANGED", "The expected artifact was removed, replaced or moved after the build.");
    },
  };
}

export async function freshArtifact(
  root: string, expected: string, policy: "fresh" | "build-verified" = "fresh",
): Promise<ArtifactCheck> {
  await artifactOutputPath(root, expected);
  const original = await stamp(expected);
  return { validate: () => captureArtifact(root, expected, policy === "fresh" ? original : undefined) };
}

export async function consumedArtifacts(artifacts: Iterable<BuildArtifact>, command: TaskCommand): Promise<string[]> {
  const outputs = [...artifacts];
  const consumed = outputs.filter((artifact) => artifact.matches(command));
  if (outputs.length && !consumed.length)
    throw new TaskError("ARTIFACT_MISMATCH", "Set the run executable or one of its arguments to the expected build artifact.");
  await Promise.all(consumed.map((artifact) => artifact.verify()));
  return consumed.map((artifact) => artifact.file);
}

export function dependencyOrder<T extends { id: string; before: string | null }>(target: T, items: readonly T[]): T[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const chain = [target];
  const visited = new Set([target.id]);
  let next = target.before;
  while (next) {
    if (visited.has(next)) throw new TaskError("TASK_CYCLE", "Task dependencies contain a cycle.");
    const dependency = byId.get(next);
    if (!dependency) throw new TaskError("TASK_NOT_FOUND", "A prerequisite configuration is missing.");
    visited.add(next);
    chain.push(dependency);
    next = dependency.before;
  }
  return chain.reverse();
}

export function* workspaceAncestors(workspace: string, file: string) {
  let directory = path.dirname(file);
  while (true) {
    const relative = path.relative(workspace, directory);
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return;
    yield directory;
    if (!relative) return;
    directory = path.dirname(directory);
  }
}
