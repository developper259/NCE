import type { TaskStep } from "./BuildPipeline";
import type { ResolvedRuntime } from "./RuntimeResolver";

export type TaskKind = "run-file" | "run-project" | "build" | "build-and-run" | "custom";
export type TaskOrigin = "file" | "project" | "workspace";
export type TaskMode = "panel" | "terminal";
export const taskPurposes = ["run", "build", "test", "lint", "check", "custom"] as const;
export type TaskPurpose = typeof taskPurposes[number];
export const taskLifetimes = ["finite", "persistent"] as const;
export type TaskLifetime = typeof taskLifetimes[number];
export type TaskState =
  | "resolving" | "starting" | "building" | "running" | "stopping"
  | "success" | "error" | "cancelled";

export interface TaskIdentity {
  id: string;
  name: string;
  kind: TaskKind;
  origin: TaskOrigin;
  purpose?: TaskPurpose;
  language?: string;
}

export interface TaskCommand {
  runtime: ResolvedRuntime;
  cwd: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  sensitiveValues?: string[];
}

export interface TaskPlan extends TaskIdentity {
  workspace: string;
  targetPath: string;
  mode: TaskMode;
  programArgs: string[];
  command: TaskCommand;
  lifetime?: TaskLifetime;
  steps?: TaskStep[];
  sharedBuild?: boolean;
  cleanup?: () => Promise<void>;
}

export class TaskError extends Error {
  constructor(public readonly code: string, message: string, public readonly title = "Cannot start the task") {
    super(message);
  }
}
