import { workspaceAncestors } from "./BuildPipeline";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RuntimeResolver } from "./RuntimeResolver";
import { TaskError, type TaskCommand, type TaskPlan } from "./TaskExecution";
import { buildTerminalInvocation } from "./ShellCommand";
import { compileTypeScript } from "./TypeScriptWorker";

export interface FileBuildContext {
  workspace: string;
  source: string;
  cwd: string;
  run: boolean;
  args: string[];
  compileArgs: string[];
  resolver: RuntimeResolver;
}

export interface FileBuildStrategy {
  language: string;
  label: string;
  extensions: string[];
  probe(context: FileBuildContext): Promise<{ reason?: string }>;
  prepare(context: FileBuildContext): Promise<Pick<TaskPlan, "command" | "steps" | "cleanup" | "sharedBuild">>;
}

export function checkedCommand(command: TaskCommand): TaskCommand {
  const checked = buildTerminalInvocation({
    executable: command.runtime.executablePath, args: command.args, cwd: command.cwd,
  });
  if (!checked.ok) throw new TaskError(checked.error.code, checked.error.message);
  return command;
}

async function makeOutputFolder() {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "nce-build-")));
  const cleanup = () => fs.rm(scratch, { recursive: true, force: true, maxRetries: 5 });
  return { scratch, cleanup };
}

async function typeScriptTools(context: FileBuildContext) {
  const sdk = await context.resolver.resolveTypeScript(context.workspace, context.source);
  if (!sdk) throw new TaskError("COMPILER_UNAVAILABLE",
    "TypeScript needs a build step. Install the TypeScript SDK in Version Manager or in the project.");
  const node = await context.resolver.resolve("node", context.cwd);
  if (!node.available) throw new TaskError(node.error.code, node.error.message);
  return { sdk, node: node.runtime };
}

async function findTsconfig(context: FileBuildContext): Promise<string | null> {
  for (const directory of workspaceAncestors(context.workspace, context.source)) {
    const candidate = path.join(directory, "tsconfig.json");
    const stat = await fs.lstat(candidate).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (stat?.isFile()) return candidate;
    if (stat) throw new TaskError("INVALID_TSCONFIG", "tsconfig.json must be a regular file in the workspace.");
  }
  return null;
}

const typescript: FileBuildStrategy = {
  language: "typescript", label: "TypeScript", extensions: [".ts"],
  async probe(context) {
    try {
      await typeScriptTools(context);
      return {};
    } catch (error) {
      return { reason: error instanceof Error ? error.message : "TypeScript is unavailable." };
    }
  },
  async prepare(context) {
    if (context.compileArgs.length) throw new TaskError("INVALID_BUILD_ARGUMENTS", "Configure TypeScript compiler options in tsconfig.json.");
    const { sdk, node } = await typeScriptTools(context);
    const config = await findTsconfig(context);
    const { scratch, cleanup } = await makeOutputFolder();
    try {
      if (!config) {
        const dependencies = path.join(context.workspace, "node_modules");
        if ((await fs.stat(dependencies).catch(() => null))?.isDirectory())
          await fs.symlink(dependencies, path.join(scratch, "node_modules"), process.platform === "win32" ? "junction" : "dir");
      }
      const manifest = path.join(scratch, "emitted.json");
      const worker = `(${compileTypeScript.toString()})()`;
      const command = checkedCommand({
        runtime: { ...node, id: "typescript", name: "TypeScript", version: sdk.version, source: sdk.source },
        cwd: config ? path.dirname(config) : context.cwd,
        args: [...node.prefix, "-e", worker, JSON.stringify({
          sdk: sdk.executable, source: context.source, config, scratch, manifest,
          outputRoot: config ? context.workspace : scratch, run: context.run,
        })],
      });
      const readOutputs = async () => {
        const result = JSON.parse(await fs.readFile(manifest, "utf8")) as { program?: string; outputs: string[] };
        return result;
      };
      return {
        command, cleanup, sharedBuild: Boolean(config),
        steps: [
          { name: "TypeScript", phase: "building", command },
          ...(context.run ? [{
            name: path.basename(context.source), phase: "running" as const,
            command: async () => {
              const { program } = await readOutputs();
              if (!program || !(await fs.lstat(program).catch(() => null))?.isFile())
                throw new TaskError("ARTIFACT_NOT_PRODUCED", "The compiler did not produce the JavaScript entry point.");
              return checkedCommand({ runtime: node, cwd: context.cwd, args: [...node.prefix, program, ...context.args] });
            },
          }] : []),
        ],
      };
    } catch (error) {
      await cleanup().catch(() => {});
      throw error;
    }
  },
};

export const fileBuildStrategies: FileBuildStrategy[] = [typescript];

export function fileBuildStrategy(file: string) {
  const extension = path.extname(file).toLowerCase();
  return fileBuildStrategies.find((strategy) => strategy.extensions.includes(extension));
}
